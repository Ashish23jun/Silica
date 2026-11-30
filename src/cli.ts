// studio: drive the engine from the terminal: projects, timeline.tsx, edits, media, history, undo, frames, export, the editor.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  createProject,
  defaultLibrary,
  listProjects,
  openProject,
  type CommitResult,
  type Project,
} from "./project/project.ts";
import { checkSource, duration, formatProblem, lintTimeline, locate, parseTimeline, walkItems, type Problem, type Timeline } from "./timeline/index.ts";
import type { AgentEvent } from "./agent/agent.ts";

const USAGE = `studio: an AI video-editing engine

Usage:
  studio project create <name> [--fps 30] [--width 1920] [--height 1080]
  studio app [--port N] [--no-open] [--dev]      the app: projects, timeline, live preview and chat with the
                                              editor, in a window (the desktop shell, if installed) or the
                                              browser. Local only, with a sign-in token per launch.
  studio project list
  studio source print <project> [--rev N]     the timeline as timeline.tsx
  studio source check <project> [file|-]      check a timeline file (default: the working copy); change nothing
  studio source check <file.tsx>              check a file on its own
  studio source apply <project> [file|-]      apply it (default: the working copy) as a new revision
  studio edit <project> <ops.json|->          apply structured edits, all or nothing
  studio verify <project>                     check the current timeline, its house rules and media files
  studio history <project>                    revisions, newest first
  studio undo <project> [rev]                 go back (default: one revision), as a new revision
  studio frame <project> <time>... [--out file.png|dir] [--scale 0.5] [--rev N]
                                              draw frames as PNG (times: 1.5, 0:01.5 or f45);
                                              default: <project>/renders/
  studio export <project> [--out file.mp4] [--scale 0.5] [--workers N] [--from t] [--to t]
                [--crf 18] [--encoder auto|x264|videotoolbox]
                [--loudness -14|off] [--rev N]
                                              render the edit to mp4 (default: <project>/renders/r<rev>.mp4)
  studio media add <project> <file>...         add files to the timeline's media (files outside the
                                              project are copied into its media folder first)
  studio media list <project>                 the media in use and in the media folder, with what's known
  studio analyze <project> <media>            shot changes, quiet stretches and loudness (kept on its card)
  studio transcribe <project> <media> [--language en] [--subs file.srt|.vtt]
                                              the words said in a file, with times (whisper.cpp; or
                                              from subtitles you have)
  studio captions <project> [--preset clean|bold|punchy]
                                              caption the speech heard in the edit (replaces the
                                              captions track)
  studio stock search <project> <words> [--kind video|photo]
  studio stock fetch <project> <id>           stock footage from Pexels or Pixabay (needs
                                              PEXELS_API_KEY or PIXABAY_API_KEY)
  studio setup speech [--model base]          check transcription is ready, and download the speech
                                              model if it isn't there (~142 MB for base)
  studio graphics list [--category titles|text|data|callouts|structure]
                                              the graphic templates and their props
  studio graphics preview <template> [--props json|-] [--size 1920x1080] [--duration s] [--out file.png]
                                              a contact sheet of the template arriving, holding and
                                              leaving (default: renders/ in the current folder)
  studio plan <project> [brief|-] [same options as chat]
                                              plan only: the editor looks at the footage and writes a
                                              storyboard, without touching the timeline
  studio storyboard <project> [approve]       show the storyboard (and what's built), or approve it
  studio build <project> [notes|-] [same options as chat]
                                              approve the storyboard and have the editor build it
  studio chat <project> [message|-] [--new] [--model id] [--effort low|medium|high|xhigh|max]
              [--max-turns N] [--budget usd]
                                              ask the editor (Claude) to change the edit; with no
                                              message, a conversation in the terminal. Carries on the
                                              project's last conversation unless --new. Needs
                                              ANTHROPIC_API_KEY or a Claude sign-in.

Options:
  --root <dir>   the project library (default: $STUDIO_HOME or ~/Movies/Studio)
  --json         machine-readable output
  -h, --help     this help`;

class UsageError extends Error {}

type ChatFlags = { new?: boolean; model?: string; effort?: string; "max-turns"?: string; budget?: string };
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** studio chat: one message, or a conversation in the terminal. */
async function chat(p: Project, words: string[], flags: ChatFlags, out: Out, mode: "edit" | "plan" = "edit"): Promise<number> {
  if (flags.effort && !(EFFORTS as readonly string[]).includes(flags.effort)) throw new UsageError(`--effort must be one of ${EFFORTS.join(", ")}`);
  const maxTurns = flags["max-turns"] === undefined ? undefined : Number(flags["max-turns"]);
  if (maxTurns !== undefined && !(Number.isInteger(maxTurns) && maxTurns > 0)) throw new UsageError("--max-turns must be a whole number above 0");
  const budget = flags.budget === undefined ? undefined : Number(flags.budget);
  if (budget !== undefined && !(budget > 0)) throw new UsageError("--budget must be an amount in USD above 0");
  const { AgentSession, savedSession, saveSession } = await import("./agent/agent.ts");
  const saved = flags.new ? undefined : savedSession(p);
  const session = new AgentSession(p, {
    model: flags.model ?? saved?.model,
    ...(flags.effort ? { effort: flags.effort as (typeof EFFORTS)[number] } : {}),
    maxTurns,
    maxBudgetUsd: budget,
    resume: saved?.sessionId,
  });
  const note = (s: string) => process.stderr.write(`${s}\n`);
  const onEvent = out.json
    ? undefined
    : (e: AgentEvent) => {
        if (e.type === "text") say(`\n${e.text.trim()}`);
        else if (e.type === "error") note(`error: ${e.message}`);
        else if (e.type === "tool") {
          const first = e.output.text.split("\n")[0]!;
          const frames = e.output.images?.length ? ` [${e.output.images.length} frame(s)]` : "";
          note(`  ${e.output.isError ? "x" : "·"} ${e.name} (${(e.ms / 1000).toFixed(1)}s): ${first.slice(0, 110)}${frames}`);
        }
      };
  const one = async (message: string) => {
    const reply = await session.send(message, { onEvent, mode });
    if (reply.sessionId) saveSession(p, reply.sessionId, session.model);
    if (out.json) say(JSON.stringify(reply, null, 1));
    else {
      const [a, b] = reply.revs;
      note(`\n${b !== a ? `revision ${a} -> ${b}` : `still revision ${b}`} · ${reply.turns} turn(s) · $${reply.costUsd.toFixed(3)}${reply.error ? ` · ${reply.error}` : ""}`);
    }
    return reply.ok;
  };
  try {
    const first = words[0] === "-" ? fs.readFileSync(0, "utf8") : words.join(" ");
    if (first.trim()) return (await one(first.trim())) ? 0 : 1;
    if (!process.stdin.isTTY) throw new UsageError("give a message, or - to read it from stdin");
    const readline = await import("node:readline/promises");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    note(`Editing ${p.meta().name} (revision ${p.revision()})${saved ? ", carrying on the last conversation" : ""}. An empty line or Ctrl-D stops.`);
    try {
      for (;;) {
        const line = await rl.question("\n> ").catch(() => "");
        if (!line.trim()) break;
        await one(line.trim());
      }
    } finally {
      rl.close();
    }
    return 0;
  } finally {
    await session.close();
  }
}

/** studio app: the engine server, opened in a window. Runs until stopped. */
async function app(library: string, opts: { port?: number; open: boolean; dev: boolean; json: boolean }): Promise<number> {
  if (opts.port !== undefined && !(opts.port >= 0 && opts.port <= 65535)) throw new UsageError("--port must be 0 to 65535");
  const { startApp } = await import("./app/server.ts");
  const server = await startApp({ library, port: opts.port, dev: opts.dev });
  if (opts.json) say(JSON.stringify({ url: server.url, origin: server.origin, library }));
  else {
    say(`Studio is running at ${server.origin}`);
    say(`Open this link to use it (it holds this launch's sign-in): ${server.url}`);
    say(`Projects: ${library}. Stop with Ctrl-C.`);
  }
  if (opts.open) {
    const { execFile } = await import("node:child_process");
    const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
    execFile(opener, [server.url], () => {});
  }
  await new Promise<void>((resolve) => {
    const stop = () => resolve();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    // the desktop shell runs us with a pipe on stdin: when it goes away, so do we
    if (process.env.STUDIO_DESKTOP === "1") process.stdin.on("end", stop).resume();
  });
  await server.close();
  return 0;
}

type Out = { json: boolean };
const say = (s: string) => process.stdout.write(`${s}\n`);

function readInput(arg: string | undefined): string | undefined {
  if (arg === undefined) return undefined;
  if (arg === "-") return fs.readFileSync(0, "utf8");
  return fs.readFileSync(arg, "utf8");
}

const stats = (tl: Timeline) => {
  const items = [...walkItems(tl.tracks)].length;
  return `${tl.width}x${tl.height} @ ${tl.fps} fps, ${tl.tracks.length} track(s), ${items} item(s), ${Number(duration(tl).toFixed(3))}s`;
};

function showProblems(problems: Problem[], file?: string): void {
  for (const p of problems) say(formatProblem(p, file));
}

function report(result: CommitResult, out: Out, extra: Record<string, unknown> = {}): number {
  if (out.json) {
    say(JSON.stringify({ ...result, ...extra }, null, 1));
    return result.ok ? 0 : 1;
  }
  if (!result.ok) {
    showProblems(result.problems);
    say("nothing was applied");
    return 1;
  }
  showProblems(result.warnings);
  if (result.changed) say(`revision ${result.rev}: ${result.summary}${result.created.length ? ` (new: ${result.created.join(", ")})` : ""}`);
  else say(`no changes (still revision ${result.rev})`);
  return 0;
}

async function run(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    allowNegative: true,
    options: {
      root: { type: "string" },
      json: { type: "boolean", default: false },
      fps: { type: "string" },
      width: { type: "string" },
      height: { type: "string" },
      rev: { type: "string" },
      out: { type: "string", short: "o" },
      scale: { type: "string" },
      workers: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      crf: { type: "string" },
      encoder: { type: "string" },
      loudness: { type: "string" },
      new: { type: "boolean", default: false },
      model: { type: "string" },
      effort: { type: "string" },
      "max-turns": { type: "string" },
      budget: { type: "string" },
      language: { type: "string" },
      subs: { type: "string" },
      preset: { type: "string" },
      kind: { type: "string" },
      props: { type: "string" },
      size: { type: "string" },
      duration: { type: "string" },
      category: { type: "string" },
      port: { type: "string" },
      open: { type: "boolean", default: true },
      dev: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const out: Out = { json: values.json ?? false };
  const library = values.root ?? defaultLibrary();
  const [cmd, sub, ...rest] = positionals;
  if (values.help || !cmd) {
    say(USAGE);
    return cmd || values.help ? 0 : 2;
  }
  const int = (v: string | undefined, name: string) => {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n)) throw new UsageError(`--${name} must be a whole number`);
    return n;
  };
  const project = (ref: string | undefined): Project => {
    if (!ref) throw new UsageError("which project?");
    return openProject(ref, library);
  };

  /** Run one of the agent's media tools as the user, and print what it says. */
  const tool = async (p: Project, name: string, args: Record<string, unknown>): Promise<number> => {
    const { callTool, studioTools, Workspace } = await import("./agent/tools.ts");
    const ws = new Workspace(p, { by: "you" });
    try {
      const r = await callTool(studioTools(ws), name, args);
      if (out.json) say(JSON.stringify({ ok: !r.isError, text: r.text, images: r.images?.map((i) => i.label) }, null, 1));
      else (r.isError ? process.stderr : process.stdout).write(`${r.text}\n`);
      return r.isError ? 1 : 0;
    } finally {
      await ws.close();
    }
  };

  switch (cmd) {
    case "app":
      return app(library, { port: int(values.port, "port"), open: values.open !== false, dev: !!values.dev, json: out.json });
    case "media": {
      const p = project(rest[0]);
      if (sub === "list" || sub === "ls") return tool(p, "list_media", {});
      if (sub !== "add" || rest.length < 2) throw new UsageError("studio media add <project> <file>... | studio media list <project>");
      // files from outside the project are copied into its media folder, keeping their names
      for (const f of rest.slice(1)) if (!fs.existsSync(path.resolve(f))) throw new UsageError(`${f} doesn't exist`);
      const { importFiles } = await import("./media/import.ts");
      const { inside, copied } = importFiles(p, rest.slice(1));
      if (!out.json) for (const c of copied) say(`copied ${c.from} -> ${c.to}`);
      return tool(p, "add_media", { files: inside });
    }
    case "analyze":
      if (!rest[0]) throw new UsageError("studio analyze <project> <media>");
      return tool(project(sub), "analyze_media", { media: rest[0] });
    case "transcribe": {
      const p = project(sub);
      const media = rest[0];
      if (!media) throw new UsageError("studio transcribe <project> <media> [--language en] [--subs file.srt]");
      if (!values.subs) return tool(p, "transcribe_media", { media, ...(values.language ? { language: values.language } : {}), refresh: true });
      const { projectFile } = await import("./agent/kit.ts");
      const { parseSubtitles, saveTranscript } = await import("./media/transcripts.ts");
      const { probe } = await import("./media/ffmpeg.ts");
      const file = projectFile(p, media);
      if (!fs.existsSync(file)) throw new UsageError(`${media} isn't a media id or a file in the project`);
      const words = parseSubtitles(fs.readFileSync(values.subs, "utf8"));
      if (!words.length) throw new UsageError(`no subtitles found in ${values.subs}`);
      const t = saveTranscript(p, file, { engine: `subtitles ${path.basename(values.subs)}`, language: values.language, duration: probe(file).duration, words });
      say(out.json ? JSON.stringify({ file: t.file, words: t.words.length }) : `${t.file}: ${t.words.length} words from ${values.subs} (times within each subtitle are estimated)`);
      return 0;
    }
    case "captions": {
      if (rest.length) throw new UsageError("studio captions <project> [--preset clean|bold|punchy]");
      return tool(project(sub), "add_captions", values.preset ? { preset: values.preset } : {});
    }
    case "stock": {
      const p = project(rest[0]);
      const what = rest.slice(1).join(" ");
      if (sub === "search" && what) return tool(p, "search_media", { query: what, ...(values.kind ? { kind: values.kind } : {}) });
      if (sub === "fetch" && what) return tool(p, "fetch_media", { id: what });
      throw new UsageError("studio stock search <project> <words> | studio stock fetch <project> <id>");
    }
    case "graphics": {
      const reg = await import("./graphics/registry.ts");
      if (sub === "list" || sub === "ls") {
        if (out.json) say(JSON.stringify(reg.TEMPLATES.map((t) => ({ name: t.name, title: t.title, category: t.category, description: t.description, defaultDuration: t.defaultDuration, minDuration: t.minDuration, props: reg.describeProps(t), example: t.example })), null, 1));
        else say(reg.describeTemplates({ category: values.category }) || `no templates in category ${values.category}`);
        return 0;
      }
      if (sub !== "preview" || !rest[0]) throw new UsageError("studio graphics list | studio graphics preview <template> [--props json]");
      const name = rest[0];
      const t = reg.getTemplate(name);
      let props: Record<string, unknown> = (t?.example as Record<string, unknown>) ?? {};
      if (values.props !== undefined) {
        try {
          props = JSON.parse(values.props === "-" ? fs.readFileSync(0, "utf8") : values.props) as Record<string, unknown>;
        } catch (e) {
          throw new UsageError(`--props isn't valid JSON: ${(e as Error).message}`);
        }
      }
      const r = reg.resolveGraphic(name, props);
      if (!r.ok) throw new UsageError(`${r.error}${r.fix ? ` (${r.fix})` : ""}`);
      const [w, h] = (values.size ?? "1920x1080").split("x").map(Number);
      if (!(w! >= 16 && h! >= 16)) throw new UsageError("--size is WIDTHxHEIGHT, e.g. 1080x1920");
      const duration = values.duration === undefined ? r.template.defaultDuration : Number(values.duration);
      if (!(duration > 0)) throw new UsageError("--duration must be seconds above 0");
      const { previewTimeline, previewTimes } = await import("./graphics/preview.ts");
      const { Renderer } = await import("./render/renderer.ts");
      const { ffmpeg } = await import("./media/ffmpeg.ts");
      const os = await import("node:os");
      const tl = previewTimeline(name, props, { width: w!, height: h!, fps: 30, duration });
      const times = previewTimes(duration);
      const scale = Math.min(1, 640 / Math.max(w!, h!));
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-preview-"));
      const renderer = await Renderer.open({ scale });
      const warnings = new Set<string>();
      try {
        await renderer.load(tl, tmp);
        for (const [i, at] of times.entries()) {
          const f = await renderer.frame(at);
          f.warnings.forEach((x) => warnings.add(x));
          fs.writeFileSync(path.join(tmp, `f${String(i).padStart(2, "0")}.png`), f.png);
        }
      } finally {
        await renderer.close();
      }
      const file = path.resolve(values.out ?? path.join("renders", `graphic-${name}-${w}x${h}.png`));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const cols = h! > w! ? times.length : 3;
      await ffmpeg(["-y", "-i", path.join(tmp, "f%02d.png"), "-frames:v", "1", "-vf", `tile=${cols}x${Math.ceil(times.length / cols)}:padding=6:color=white`, file]);
      fs.rmSync(tmp, { recursive: true, force: true });
      for (const x of warnings) say(`warning ${x}`);
      say(out.json ? JSON.stringify({ file, times }) : `${file}\n${times.map((x) => `${x}s`).join(", ")}`);
      return 0;
    }
    case "setup": {
      if (sub !== "speech") throw new UsageError("studio setup speech [--model base]");
      const sp = await import("./media/transcripts.ts");
      const model = values.model ?? sp.defaultModel();
      const bin = sp.findWhisper();
      say(bin ? `whisper.cpp: ${bin}` : "whisper.cpp: not found. Install it (brew install whisper-cpp), or set STUDIO_WHISPER to its whisper-cli.");
      const file = sp.modelFile(model);
      if (fs.existsSync(file)) say(`speech model ${model}: ${file}`);
      else {
        say(`speech model ${model}: downloading ${sp.modelUrl(model)}\n  to ${file}`);
        const tty = process.stderr.isTTY;
        await sp.downloadModel(model, tty ? (done, total) => process.stderr.write(`\r  ${(done / 1e6).toFixed(0)}${total ? ` / ${(total / 1e6).toFixed(0)}` : ""} MB  `) : undefined);
        if (tty) process.stderr.write("\n");
        say(`speech model ${model}: ready`);
      }
      return bin ? 0 : 1;
    }
    case "project": {
      if (sub === "create") {
        const name = rest.join(" ");
        if (!name) throw new UsageError("studio project create <name>");
        const p = createProject(library, name, { fps: int(values.fps, "fps"), width: int(values.width, "width"), height: int(values.height, "height") });
        if (out.json) say(JSON.stringify({ name: p.meta().name, dir: p.dir, rev: p.revision() }));
        else say(`created ${p.meta().name} at ${p.dir}\n${stats(p.read())}`);
        return 0;
      }
      if (sub === "list" || sub === "ls") {
        const all = listProjects(library);
        if (out.json) say(JSON.stringify(all, null, 1));
        else if (!all.length) say(`no projects in ${library}`);
        else for (const p of all) say(`${p.name.padEnd(30)} rev ${String(p.rev).padEnd(5)} ${p.updatedAt}  ${p.dir}`);
        return 0;
      }
      throw new UsageError("studio project create|list");
    }
    case "source": {
      // `studio source check some.tsx` checks a file on its own, no project needed
      if (sub === "check" && rest.length === 1 && rest[0]!.endsWith(".tsx") && fs.existsSync(rest[0]!)) rest.unshift("");
      const p = sub === "check" && rest[0] === "" ? undefined : project(rest[0]);
      if (!p) {
        const r = checkSource(fs.readFileSync(rest[1]!, "utf8"));
        if (out.json) say(JSON.stringify(r, null, 1));
        else {
          showProblems(r.problems, rest[1]);
          if (r.ok) say(`ok: ${stats(r.timeline)}`);
        }
        return r.ok ? 0 : 1;
      }
      if (sub === "print") {
        process.stdout.write(p.source(int(values.rev, "rev")));
        return 0;
      }
      if (sub === "check") {
        const text = readInput(rest[1]) ?? p.workingCopy();
        const r = checkSource(text);
        if (out.json) say(JSON.stringify(r.ok ? { ok: true, problems: r.problems } : r, null, 1));
        else {
          showProblems(r.problems, rest[1] && rest[1] !== "-" ? rest[1] : "timeline.tsx");
          if (r.ok) say(`ok: ${stats(r.timeline)}`);
        }
        return r.ok ? 0 : 1;
      }
      if (sub === "apply") return report(p.applySource(readInput(rest[1]) ?? p.workingCopy(), "you"), out);
      throw new UsageError("studio source print|check|apply <project>");
    }
    case "edit": {
      const p = project(sub);
      const text = readInput(rest[0]);
      if (text === undefined) throw new UsageError("studio edit <project> <ops.json|->");
      let ops: unknown;
      try {
        ops = JSON.parse(text);
      } catch (e) {
        throw new UsageError(`the ops aren't valid JSON: ${(e as Error).message}`);
      }
      return report(p.applyOps(Array.isArray(ops) ? ops : [ops], "you"), out);
    }
    case "verify": {
      const p = project(sub);
      const source = p.source();
      const r = checkSource(source);
      if (r.ok) {
        // the house rules and the media files, on top of the checks
        const { mediaFacts } = await import("./media/facts.ts");
        const parsed = parseTimeline(source);
        const { checkGraphics } = await import("./graphics/registry.ts");
        r.problems.push(...locate([...checkGraphics(r.timeline), ...lintTimeline(r.timeline, mediaFacts(r.timeline, p.dir))], parsed.ok ? parsed.locations : new Map()));
      }
      if (out.json) say(JSON.stringify(r, null, 1));
      else {
        showProblems(r.problems);
        if (r.ok) say(`ok (revision ${p.revision()}): ${stats(r.timeline)}`);
      }
      return r.ok ? 0 : 1;
    }
    case "chat":
      return chat(project(sub), rest, values, out);
    case "plan":
      return chat(project(sub), rest, values, out, "plan");
    case "storyboard": {
      const p = project(sub);
      const sb = await import("./storyboard/storyboard.ts");
      if (rest[0] === "approve") {
        const approved = sb.approveStoryboard(p);
        say(out.json ? JSON.stringify(approved, null, 1) : `storyboard v${approved.version} approved`);
        return 0;
      }
      if (rest.length) throw new UsageError("studio storyboard <project> [approve]");
      const board = sb.readStoryboard(p);
      if (!board) {
        say(out.json ? "null" : `no storyboard yet: studio plan ${sub} "<brief>"`);
        return 0;
      }
      if (out.json) say(JSON.stringify(board, null, 1));
      else say(sb.printStoryboard(board, p.read()));
      return 0;
    }
    case "build": {
      const p = project(sub);
      const { approveStoryboard } = await import("./storyboard/storyboard.ts");
      const board = approveStoryboard(p);
      const notes = rest[0] === "-" ? fs.readFileSync(0, "utf8").trim() : rest.join(" ").trim();
      const message = `I approve storyboard v${board.version}. Build the edit from it, shot by shot, then check it.${notes ? `\n\n${notes}` : ""}`;
      return chat(p, [message], values, out);
    }
    case "history": {
      const p = project(sub);
      const h = [...p.history()].reverse();
      if (out.json) say(JSON.stringify(h, null, 1));
      else for (const e of h) say(`${String(e.rev).padStart(4)}  ${e.at}  ${e.by.padEnd(7)} ${e.summary}`);
      return 0;
    }
    case "undo": {
      const p = project(sub);
      const result = p.undo(int(rest[0], "rev"), "you");
      return report(result, out, { restored: result.restored });
    }
    case "frame": {
      const p = project(sub);
      if (!rest.length) throw new UsageError("studio frame <project> <time>...");
      const rev = int(values.rev, "rev") ?? p.revision();
      const tl = p.read(rev);
      // loaded only here: the browser driver is heavy and other commands don't need it
      const { parseTime, Renderer } = await import("./render/renderer.ts");
      const times = rest.map((x) => parseTime(x, tl.fps));
      const scale = values.scale === undefined ? 1 : Number(values.scale);
      if (!(scale > 0 && scale <= 4)) throw new UsageError("--scale must be above 0 and at most 4");
      const single = times.length === 1 && values.out?.toLowerCase().endsWith(".png");
      const dir = single ? path.dirname(path.resolve(values.out!)) : path.resolve(values.out ?? path.join(p.dir, "renders"));
      fs.mkdirSync(dir, { recursive: true });
      const renderer = await Renderer.open({ scale });
      const written: { t: number; file: string; warnings: string[] }[] = [];
      try {
        await renderer.load(tl, p.dir);
        for (const t of times) {
          const frame = await renderer.frame(t);
          const file = single ? path.resolve(values.out!) : path.join(dir, `r${rev}-${Number(t.toFixed(3))}s.png`);
          fs.writeFileSync(file, frame.png);
          written.push({ t, file, warnings: frame.warnings });
        }
      } finally {
        await renderer.close();
      }
      if (out.json) say(JSON.stringify({ rev, frames: written }, null, 1));
      else {
        for (const w of new Set(written.flatMap((f) => f.warnings))) say(`warning ${w}`);
        for (const f of written) say(`${Number(f.t.toFixed(3))}s -> ${f.file}`);
      }
      return 0;
    }
    case "export": {
      const p = project(sub);
      if (rest.length) throw new UsageError("studio export <project> [options]");
      const rev = int(values.rev, "rev") ?? p.revision();
      const tl = p.read(rev);
      const { parseTime } = await import("./render/renderer.ts");
      const { exportVideo } = await import("./render/export.ts");
      const scale = values.scale === undefined ? undefined : Number(values.scale);
      if (scale !== undefined && !(scale > 0 && scale <= 4)) throw new UsageError("--scale must be above 0 and at most 4");
      const workers = int(values.workers, "workers");
      if (workers !== undefined && !(workers >= 1 && workers <= 16)) throw new UsageError("--workers must be 1 to 16");
      let loudness: number | null | undefined;
      if (values.loudness === "off") loudness = null;
      else if (values.loudness !== undefined) {
        loudness = Number(values.loudness);
        if (!(loudness >= -70 && loudness <= -5)) throw new UsageError("--loudness is LUFS from -70 to -5 (try -14), or off");
      }
      const file = path.resolve(values.out ?? path.join(p.dir, "renders", `r${rev}.mp4`));
      if (!file.toLowerCase().endsWith(".mp4")) throw new UsageError("--out must be an .mp4 file");
      const tty = process.stderr.isTTY && !out.json;
      const t0 = performance.now();
      const result = await exportVideo(tl, p.dir, {
        out: file,
        scale,
        workers,
        from: values.from === undefined ? undefined : parseTime(values.from, tl.fps),
        to: values.to === undefined ? undefined : parseTime(values.to, tl.fps),
        crf: int(values.crf, "crf"),
        encoder: values.encoder as "auto" | "x264" | "videotoolbox" | undefined,
        loudness,
        onProgress: tty
          ? (done, total) => {
              const fps = done / ((performance.now() - t0) / 1000);
              process.stderr.write(`\rdrawing frames ${done}/${total} (${fps.toFixed(1)} fps)  `);
            }
          : undefined,
      });
      if (tty) process.stderr.write("\n");
      if (out.json) say(JSON.stringify({ rev, ...result }, null, 1));
      else {
        for (const w of result.warnings) say(`warning ${w}`);
        const speed = result.frames / (result.timings.frames / 1000);
        say(
          `${result.file}\n${result.frames} frames, ${Number(result.seconds.toFixed(3))}s, ${result.workers} worker(s), ` +
            `${(result.timings.total / 1000).toFixed(1)}s total (${speed.toFixed(1)} frames/s drawing)`,
        );
      }
      return 0;
    }
  }
  throw new UsageError(`unknown command ${cmd}`);
}

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (e) {
  const err = e as Error;
  process.stderr.write(`error: ${err.message}\n`);
  if (e instanceof UsageError) process.stderr.write("run studio --help for usage\n");
  process.exitCode = e instanceof UsageError ? 2 : 1;
}
