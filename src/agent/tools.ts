// The agent's tools: read and edit the timeline, check it, and look at what it draws.
//
// Plain functions over a Project, with Zod inputs, so they run (and are tested) without any model.
// src/agent/agent.ts serves them to Claude as an in-process MCP server.
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { fileFacts, findMedia, kindOf, mediaFacts } from "../media/facts.ts";
import { stills } from "../media/stills.ts";
import type { Project } from "../project/project.ts";
import { parseTime, Renderer } from "../render/renderer.ts";
import { checkStoryboard, printStoryboard, readStoryboard, saveStoryboard, StoryboardInput, type StoryboardContext } from "../storyboard/storyboard.ts";
import { checkGraphics } from "../graphics/registry.ts";
import { docs } from "./guides.ts";
import { commitText, define, problemsText, projectFile as projectFileIn, type StudioTool, type ToolImage, type ToolOutput } from "./kit.ts";
import { GRAPHICS_PLAN_TOOLS, graphicsTools } from "./graphics-tools.ts";
import { cardLine, MEDIA_PLAN_TOOLS, mediaTools, type MediaToolOptions } from "./media-tools.ts";
import {
  checkSource,
  duration,
  lintTimeline,
  locate,
  OpSchema,
  parseTimeline,
  secs,
  walkItems,
  type Timeline,
} from "../timeline/index.ts";

export type { StudioTool, ToolImage, ToolOutput } from "./kit.ts";

/** Check the input against the tool's schema, then run it. Bad input comes back as an error result. */
export async function callTool(tools: StudioTool[], name: string, args: unknown): Promise<ToolOutput> {
  const t = tools.find((x) => x.name === name);
  if (!t) return { text: `there's no tool called ${name}`, isError: true };
  const parsed = z.object(t.input).strict().safeParse(args ?? {});
  if (!parsed.success) return { text: `bad input for ${name}: ${z.prettifyError(parsed.error)}`, isError: true };
  try {
    return await t.run(parsed.data);
  } catch (e) {
    return { text: `${name} failed: ${(e as Error).message}`, isError: true };
  }
}

// ---------- the workspace: the project, plus Chrome for drawing frames ----------

export type WorkspaceOptions = {
  /** Frames the agent looks at are at most this wide (pixels). Default 960. */
  lookWidth?: number;
  chrome?: string;
} & MediaToolOptions;

/** One agent session's hold on a project. Starts Chrome only when a frame is asked for. */
export class Workspace {
  readonly project: Project;
  private readonly opts: WorkspaceOptions;
  private renderers = new Map<number, { r: Promise<Renderer>; rev: number }>(); // by scale

  constructor(project: Project, opts: WorkspaceOptions = {}) {
    this.project = project;
    this.opts = opts;
  }

  get media(): MediaToolOptions {
    return { stock: this.opts.stock, fetch: this.opts.fetch, by: this.opts.by };
  }

  get lookWidth(): number {
    return this.opts.lookWidth ?? 960;
  }

  /**
   * Draw with the renderer at this scale, showing the latest revision. Calls run one at a time (a
   * renderer is one page), so tools the agent calls in parallel can't interleave their frames.
   */
  draw<T>(scale: number, fn: (r: Renderer, rev: number) => Promise<T>): Promise<T> {
    return this.withRenderer(scale, async (r, entry) => {
      const rev = this.project.revision();
      if (entry.rev !== rev) {
        entry.rev = -1;
        await r.load(this.project.read(rev), this.project.dir);
        entry.rev = rev;
      }
      return fn(r, rev);
    });
  }

  /** Draw a timeline that isn't a revision (a preview), in turn with everything else. */
  drawTimeline<T>(scale: number, timeline: Timeline, fn: (r: Renderer) => Promise<T>): Promise<T> {
    return this.withRenderer(scale, async (r, entry) => {
      entry.rev = -1; // the next draw of the project loads it again
      await r.load(timeline, this.project.dir);
      return fn(r);
    });
  }

  private withRenderer<T>(scale: number, fn: (r: Renderer, entry: { rev: number }) => Promise<T>): Promise<T> {
    const job = this.queue.then(async () => {
      let entry = this.renderers.get(scale);
      if (!entry) {
        entry = { r: Renderer.open({ scale, chrome: this.opts.chrome }), rev: -1 };
        this.renderers.set(scale, entry);
        entry.r.catch(() => this.renderers.delete(scale));
      }
      return fn(await entry.r, entry);
    });
    this.queue = job.catch(() => {});
    return job;
  }
  private queue: Promise<unknown> = Promise.resolve();

  async close(): Promise<void> {
    const all = [...this.renderers.values()];
    this.renderers.clear();
    await Promise.all(all.map((e) => e.r.then((r) => r.close(), () => {})));
  }
}

// ---------- text helpers ----------

const stats = (tl: Timeline) =>
  `${tl.width}x${tl.height} at ${tl.fps} fps, ${secs(duration(tl))} long, ${tl.tracks.length} track(s), ${[...walkItems(tl.tracks)].length} item(s), ${tl.media.length} media`;

const numbered = (text: string) => {
  const lines = text.replace(/\n$/, "").split("\n");
  const w = String(lines.length).length;
  return lines.map((l, i) => `${String(i + 1).padStart(w)}  ${l}`).join("\n");
};

function timeOf(t: number | string, fps: number): number {
  return typeof t === "number" ? t : parseTime(t, fps);
}

// ---------- the tools ----------

export function studioTools(ws: Workspace): StudioTool[] {
  const project = ws.project;

  const readTimeline = define({
    name: "read_timeline",
    description:
      "Read the timeline as timeline.tsx text, with line numbers, plus its size, length and revision. Read it before editing, and again whenever you're unsure what it holds now.",
    input: { rev: z.number().int().positive().optional().describe("an earlier revision to read (default: the latest)") },
    async run({ rev }) {
      const latest = project.revision();
      const r = rev ?? latest;
      const source = project.source(r);
      const parsed = parseTimeline(source);
      const head = `Revision ${r}${r === latest ? " (latest)" : ` (latest is ${latest})`}${parsed.ok ? `: ${stats(parsed.timeline)}` : ""}`;
      return { text: `${head}\n\n${numbered(source)}` };
    },
  });

  const editTimeline = define({
    name: "edit_timeline",
    description: `Change the timeline with structured edits. The whole batch applies as one new revision, or nothing applies and every problem comes back with how to fix it.
Ops:
- {"op":"add","track":"<track id>","item":{"kind":"clip"|"text"|"graphic"|"audio"|"nest", ...fields}}  (id is optional; new ids are reported)
  clip: media, start, end, sourceStart?, volume?, x?, y?, scale?, rotation?, opacity?
  text: content, start, end, font?, size?, weight?, color?, align?, x?, y?, scale?, rotation?, opacity?
  audio: media, start, end, sourceStart?, gain? (dB)
  nest: start, end, transform fields; give it tracks with addTrack {"in": "<nest id>"}
- {"op":"update","id":"<item, track or media id, or \\"timeline\\">","set":{...},"unset":["field"]}
- {"op":"remove","id":"<item id>"}
- {"op":"move","id":"<item id>","start":<seconds>?,"track":"<track id>"?}  (keeps its length)
- {"op":"addTrack","id"?,"name"?,"in":"<nest id>"?,"index":<0 = bottom>?}  (default: on top)
- {"op":"removeTrack","id":"<track id>","force":true?}  (force removes a track that still has items)
- {"op":"addMedia","media":{"id"?,"kind":"video"|"image"|"audio","file":"media/…","duration"?,"width"?,"height"?,"fps"?}}
- {"op":"removeMedia","id":"<media id>"}
Times are seconds from the start of the edit (inside a nest: from the nest's start).`,
    input: { ops: z.array(OpSchema).min(1).max(200).describe("the edits, applied in order") },
    async run({ ops }) {
      return commitText(project.applyOps(ops, "agent"));
    },
  });

  const writeTimeline = define({
    name: "write_timeline",
    description:
      "Replace the whole timeline with new timeline.tsx text. Use it for big restructures; use edit_timeline for targeted changes. It applies as one revision if it passes every check; otherwise nothing changes and the problems come back with line numbers.",
    input: { source: z.string().min(1).describe("the complete timeline.tsx text") },
    async run({ source }) {
      return commitText(project.applySource(source, "agent"));
    },
  });

  const verifyTimeline = define({
    name: "verify_timeline",
    description:
      "Check the latest revision: errors, house-rule warnings (gaps where only the background shows, text too fast to read, flashes, edges between frames, hidden or muted tracks) and the media files themselves (missing, no picture or sound, shorter than what's used). Run it after editing.",
    input: {},
    async run() {
      const rev = project.revision();
      const source = project.source(rev);
      const checked = checkSource(source);
      if (!checked.ok) return { text: `Revision ${rev} has errors:\n${problemsText(checked.problems)}`, isError: true };
      const parsed = parseTimeline(source);
      const locations = parsed.ok ? parsed.locations : new Map();
      const tl = checked.timeline;
      const problems = [...checked.problems, ...locate([...checkGraphics(tl), ...lintTimeline(tl, mediaFacts(tl, project.dir))], locations)];
      const head = `Revision ${rev}: ${stats(tl)}.`;
      return { text: problems.length ? `${head}\n${problems.length} thing(s) to look at:\n${problemsText(problems)}` : `${head}\nNo problems found.` };
    },
  });

  const look = define({
    name: "look",
    description:
      "See frames of the latest revision as images, exactly as export draws them (scaled down). Use it to check framing, text, layering and timing after edits, and to see what's in footage. Pick moments that matter: just after cuts, mid-title, the first and last frames.",
    input: {
      times: z
        .array(z.union([z.number().nonnegative(), z.string()]))
        .min(1)
        .max(8)
        .describe('times to draw: seconds (2.5), "0:02.5", or a frame number "f75"'),
    },
    async run({ times }) {
      const tl = project.read();
      const scale = Math.min(1, ws.lookWidth / tl.width);
      const at = times.map((t) => timeOf(t, tl.fps));
      return ws.draw(Number(scale.toFixed(4)), async (r, rev) => {
        const images: ToolImage[] = [];
        const lines: string[] = [];
        for (const [i, t] of at.entries()) {
          const f = await r.frame(t);
          const label = `frame ${i + 1}: ${secs(t)} (f${Math.round(t * tl.fps)})`;
          images.push({ png: f.png, label });
          lines.push(f.warnings.length ? `${label}. ${f.warnings.join("; ")}` : label);
        }
        return { text: `Revision ${rev}, ${images.length} frame(s) at ${Math.round(tl.width * scale)}x${Math.round(tl.height * scale)}:\n${lines.join("\n")}`, images };
      });
    },
  });

  const grabFrame = define({
    name: "grab_frame",
    description:
      "Save one frame of the latest revision at full size as a PNG in the project's renders folder, for the user to keep. To see a frame yourself, use look.",
    input: { time: z.union([z.number().nonnegative(), z.string()]).describe('seconds (2.5), "0:02.5", or "f75"') },
    async run({ time }) {
      const tl = project.read();
      const t = timeOf(time, tl.fps);
      const [f, rev] = await ws.draw(1, async (r, rev) => [await r.frame(t), rev] as const);
      const dir = path.join(project.dir, "renders");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `r${rev}-${Number(t.toFixed(3))}s.png`);
      fs.writeFileSync(file, f.png);
      return { text: `Saved ${f.width}x${f.height} frame at ${secs(t)} to ${file}${f.warnings.length ? `\n${f.warnings.join("\n")}` : ""}` };
    },
  });

  const listMedia = define({
    name: "list_media",
    description:
      "List the media the timeline uses (with what's really in each file, its card's description, and whether it's transcribed) and the media files in the project's media folder that it doesn't use yet. Use only files listed here; add them with add_media.",
    input: {},
    async run() {
      const tl = project.read();
      const facts = mediaFacts(tl, project.dir);
      const describe = (f: ReturnType<typeof fileFacts>) => {
        if (!f.exists) return "MISSING";
        if (f.error) return `unreadable: ${f.error}`;
        const parts: string[] = [];
        if (f.duration !== undefined) parts.push(`duration ${Number(f.duration.toFixed(3))}`);
        if (f.width) parts.push(`${f.width}x${f.height}`);
        if (f.fps) parts.push(`${Number(f.fps.toFixed(3))} fps`);
        if (f.hasVideo === false && f.hasAudio) parts.push("sound only");
        else if (f.hasAudio === false) parts.push("no sound");
        else if (f.hasAudio) parts.push("with sound");
        return parts.join(", ") || "image";
      };
      const used = tl.media.map((m) => `  ${m.id}  ${m.kind}  ${m.file}  (${describe(facts.get(m.id)!)})${cardLine(project, path.resolve(project.dir, m.file))}`);
      const known = new Set(tl.media.map((m) => path.resolve(project.dir, m.file)));
      const spare = findMedia(path.join(project.dir, "media"), project.dir)
        .filter((f) => !known.has(path.resolve(project.dir, f)))
        .map((f) => `  ${kindOf(f)}  ${f}  (${describe(fileFacts(path.resolve(project.dir, f)))})${cardLine(project, path.resolve(project.dir, f))}`);
      return {
        text: [
          `In the timeline (${used.length}):`,
          ...(used.length ? used : ["  none"]),
          `In ${path.join(project.dir, "media")} but not in the timeline (${spare.length}):`,
          ...(spare.length ? spare : ["  none"]),
        ].join("\n"),
      };
    },
  });

  const history = define({
    name: "history",
    description: "The latest revisions, newest first: who made each and what changed.",
    input: { limit: z.number().int().min(1).max(100).default(10) },
    async run({ limit }) {
      const h = project.history().slice(-limit).reverse();
      return { text: h.map((e) => `${e.rev}  ${e.by}  ${e.summary}`).join("\n") || "no revisions" };
    },
  });

  const undo = define({
    name: "undo",
    description: "Go back to an earlier revision (default: the one before the latest). It becomes a new revision, so it can itself be undone.",
    input: { rev: z.number().int().positive().optional() },
    async run({ rev }) {
      return commitText(project.undo(rev, "agent"));
    },
  });

  // ---------- footage, guides and the plan ----------

  const projectFile = (ref: string) => projectFileIn(project, ref);

  const filmstrip = define({
    name: "filmstrip",
    description:
      "See what's in a piece of footage before using it: stills straight from the file (not the edit), each labelled with its time in the file. Give a media id or a project file (media/x.mp4). Without times, stills are spread evenly through the file.",
    input: {
      media: z.string().min(1).describe("a media id in the timeline, or a file in the project such as media/x.mp4"),
      times: z.array(z.number().nonnegative()).min(1).max(12).optional().describe("seconds into the file"),
      count: z.number().int().min(1).max(12).default(6).describe("how many evenly spread stills, when no times are given"),
    },
    async run({ media, times, count }) {
      const file = projectFile(media);
      const r = await stills(file, { times, count, width: 480 });
      const name = path.relative(project.dir, file);
      return {
        text: `${name}${r.duration !== undefined ? `, ${secs(r.duration)} long` : ""}: ${r.stills.length} still(s)`,
        images: r.stills.map((s) => ({ png: s.png, label: `${name} at ${secs(s.t)}` })),
      };
    },
  });

  const docsTool = define({
    name: "docs",
    description:
      "Our craft guides: house rules, direction, storyboards, editing techniques, text, sound, formats. Call with no topic for the list. Long guides come back as a list of sections first; then ask for the sections you need.",
    input: {
      topic: z.string().optional().describe("a guide's topic, from the list"),
      sections: z.array(z.string()).max(10).optional().describe("section names or numbers"),
      full: z.boolean().optional().describe("the whole guide, however long"),
    },
    async run(req) {
      const r = docs(req);
      return { text: r.text, ...(r.error ? { isError: true } : {}) };
    },
  });

  const storyboardContext = (): StoryboardContext => {
    const tl = project.read();
    return {
      fps: tl.fps,
      mediaIds: new Map(tl.media.map((m) => [m.id, m.file])),
      info: (file) => {
        const f = fileFacts(path.resolve(project.dir, file));
        return { exists: f.exists, duration: f.duration };
      },
      itemIds: new Set([...walkItems(tl.tracks)].map(({ item }) => item.id)),
    };
  };

  const storyboardRead = define({
    name: "storyboard_read",
    description:
      "Read the project's storyboard (the plan): idea, beats, shots and cues, whether it's approved, which shots are built in the timeline, and any problems with it.",
    input: {},
    async run() {
      const sb = readStoryboard(project);
      if (!sb) return { text: "There's no storyboard yet." };
      const problems = checkStoryboard(sb, storyboardContext());
      const text = printStoryboard(sb, project.read());
      return { text: problems.length ? `${text}\n\nProblems:\n${problemsText(problems)}` : text };
    },
  });

  const storyboardWrite = define({
    name: "storyboard_write",
    description: `Save the storyboard (the plan for the edit) as a new version: the whole plan each time. Errors stop it being saved; warnings are reported. Changing an approved plan makes it a draft again, which the user must approve; changing only the shots' items (links to the timeline) keeps it approved. Read the storyboard guide (docs) before writing one.
Shape: {brief, idea: {logline, feeling, audience?, arc?}, length, music?, beats: [{id, name, purpose, shots: [{id, start, end, picture, media?, from?, text?, sound?, notes?, items?}]}], cues?: [{at, what}]}. Times are seconds from the start of the edit.`,
    input: { storyboard: StoryboardInput },
    async run({ storyboard }) {
      const problems = checkStoryboard(storyboard, storyboardContext());
      if (problems.some((p) => p.severity === "error")) return { text: `The storyboard wasn't saved.\n${problemsText(problems)}`, isError: true };
      const r = saveStoryboard(project, storyboard);
      const head = r.changed ? `Saved storyboard v${r.version} (${r.status}).` : `No change: storyboard v${r.version} (${r.status}) is already like that.`;
      return { text: [head, r.note, problems.length ? `Warnings:\n${problemsText(problems)}` : ""].filter(Boolean).join("\n") };
    },
  });

  return [
    readTimeline, editTimeline, writeTimeline, verifyTimeline, look, grabFrame, listMedia, filmstrip,
    ...mediaTools(ws, ws.media),
    ...graphicsTools(ws),
    docsTool, storyboardRead, storyboardWrite, history, undo,
  ];
}

/** While planning, the agent can look and plan but not change the timeline. */
export const PLAN_TOOLS: ReadonlySet<string> = new Set([
  "read_timeline", "verify_timeline", "look", "list_media", "filmstrip", "docs", "storyboard_read", "storyboard_write", "history",
  ...MEDIA_PLAN_TOOLS,
  ...GRAPHICS_PLAN_TOOLS,
]);
