// The agent's graphics tools: find a motion template, look at it on its own or over the edit, and put
// it in the timeline. Templates live in src/graphics/templates; their props are checked here and again
// whenever the timeline is applied.
import { z } from "zod";
import { describeTemplates, resolveGraphic } from "../graphics/registry.ts";
import { CATEGORIES } from "../graphics/template.ts";
import { previewTimeline, previewTimes } from "../graphics/preview.ts";
import type { Project } from "../project/project.ts";
import type { Renderer } from "../render/renderer.ts";
import { duration, secs, type Timeline } from "../timeline/index.ts";
import { commitText, define, type StudioTool, type ToolImage } from "./kit.ts";

/** What these tools need from the session's Workspace (src/agent/tools.ts). */
export type GraphicsWorkspace = {
  project: Project;
  lookWidth: number;
  drawTimeline<T>(scale: number, timeline: Timeline, fn: (r: Renderer) => Promise<T>): Promise<T>;
};

const Props = z.record(z.string(), z.unknown()).default({}).describe("the template's props (list_graphics shows them); left-out props take their defaults");

function refused(template: string, props: unknown): { text: string; isError: true } | undefined {
  const r = resolveGraphic(template, props);
  return r.ok ? undefined : { text: `${r.error}${r.fix ? `\nFix: ${r.fix}` : ""}`, isError: true };
}

export function graphicsTools(ws: GraphicsWorkspace): StudioTool[] {
  const project = ws.project;

  const listGraphics = define({
    name: "list_graphics",
    description:
      "The motion graphics templates: titles, lower thirds, kinetic text, numbers and charts, callouts and more. Each has a description, its length by default and at the least, and its props with an example. Filter by category, or name one template.",
    input: {
      category: z.enum(CATEGORIES).optional(),
      name: z.string().optional().describe("one template, by name"),
      brief: z.boolean().optional().describe("names and descriptions only, without props"),
    },
    async run({ category, name, brief }) {
      const text = describeTemplates({ category, name, props: !brief });
      if (!text) return { text: name ? (refused(name, {})?.text ?? `no template ${name}`) : "no templates in that category", isError: true };
      return { text };
    },
  });

  const previewGraphic = define({
    name: "preview_graphic",
    description:
      "See a graphic before it goes in the edit: frames as it arrives, holds and leaves. On its own over a plain background by default; give `at` to see it over the edit from that time (nothing is changed). Use it to choose a template and check text fits, then add_graphic.",
    input: {
      template: z.string().min(1),
      props: Props,
      duration: z.number().positive().max(60).optional().describe("seconds (default: the template's)"),
      at: z.number().nonnegative().optional().describe("draw it over the edit, starting at this time (seconds)"),
      times: z.array(z.number().nonnegative()).min(1).max(8).optional().describe("seconds into the graphic to draw (default: six moments from arriving to leaving)"),
    },
    async run({ template, props, duration: len, at, times }) {
      const bad = refused(template, props);
      if (bad) return bad;
      const tl = project.read();
      const r = resolveGraphic(template, props);
      const d = len ?? (r.ok ? r.template.defaultDuration : 3);
      let preview = previewTimeline(template, props, { width: tl.width, height: tl.height, fps: tl.fps, duration: d });
      let offset = 0;
      if (at !== undefined) {
        offset = at;
        const item = { ...preview.tracks[0]!.items[0]!, start: at, end: at + d };
        preview = { ...tl, tracks: [...tl.tracks, { id: "graphic-preview", items: [item] }] };
      }
      const moments = (times ?? previewTimes(d)).filter((t) => t < d);
      if (!moments.length) return { text: `every time asked for is past the graphic's end (${secs(d)})`, isError: true };
      const scale = Number(Math.min(1, Math.min(ws.lookWidth, 640) / tl.width).toFixed(4));
      return ws.drawTimeline(scale, preview, async (rd) => {
        const images: ToolImage[] = [];
        const notes: string[] = [];
        for (const t of moments) {
          const f = await rd.frame(offset + t);
          const label = `${template} at ${secs(t)}${at !== undefined ? ` (edit ${secs(offset + t)})` : ""}`;
          images.push({ png: f.png, label });
          if (f.warnings.length) notes.push(`${label}: ${f.warnings.join("; ")}`);
        }
        const where = at !== undefined ? `over the edit from ${secs(at)}` : "on its own";
        return { text: [`${template}, ${secs(d)} long, ${where}: ${images.length} frame(s)`, ...notes].join("\n"), images };
      });
    },
  });

  const addGraphic = define({
    name: "add_graphic",
    description:
      "Put a motion graphic in the edit, on a graphics track above the picture (made if it isn't there). It applies as one revision, or nothing changes and the problem comes back. The graphic fills the frame and places itself; x, y and scale move the whole of it. Change it later with edit_timeline (update its props, start or end).",
    input: {
      template: z.string().min(1),
      props: Props,
      start: z.number().nonnegative().describe("seconds from the start of the edit"),
      end: z.number().positive().optional().describe("default: start plus the template's length"),
      track: z.string().default("graphics").describe("the track to put it on (made on top if it doesn't exist)"),
      id: z.string().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      scale: z.number().positive().optional(),
      opacity: z.number().min(0).max(1).optional(),
    },
    async run({ template, props, start, end, track, id, x, y, scale, opacity }) {
      const bad = refused(template, props);
      if (bad) return bad;
      const r = resolveGraphic(template, props);
      const stop = end ?? start + (r.ok ? r.template.defaultDuration : 3);
      if (stop <= start) return { text: `end (${secs(stop)}) must be after start (${secs(start)})`, isError: true };
      const tl = project.read();
      const ops: unknown[] = [];
      if (!tl.tracks.some((t) => t.id === track)) ops.push({ op: "addTrack", id: track });
      const item: Record<string, unknown> = { kind: "graphic", template, start, end: stop };
      if (Object.keys(props).length) item.props = props;
      for (const [k, v] of Object.entries({ id, x, y, scale, opacity })) if (v !== undefined) item[k] = v;
      ops.push({ op: "add", track, item });
      const length = duration(tl);
      const out = commitText(project.applyOps(ops, "agent"));
      return !out.isError && length > 0 && stop > length + 1e-6
        ? { ...out, text: `${out.text}\nNote: the edit was ${secs(length)} long and this graphic runs to ${secs(stop)}, so it now makes the edit longer.` }
        : out;
    },
  });

  return [listGraphics, previewGraphic, addGraphic];
}

export const GRAPHICS_PLAN_TOOLS = ["list_graphics", "preview_graphic"];
