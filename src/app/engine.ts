// The app's engine: the projects in a library, each open one with its live state. The HTTP server
// (server.ts) is a thin layer over this, so everything here runs and is tested without a browser.
//
//   Engine
//     projects: list, create
//     host(id) -> ProjectHost
//       revisions   edits from the app, undo and redo; changes from anywhere (the agent, the CLI, another
//                   window) are noticed by watching the history folder and sent to listeners
//       chat        one conversation with the editor per project, kept in chat.jsonl
//       media       the files the preview may load, by token; adding files
//     jobs: one heavy job (an export) at a time, across all projects
import fs from "node:fs";
import path from "node:path";
import { importFiles } from "../media/import.ts";
import { createProject, listProjects, Project, slugify, type CommitResult, type HistoryEntry } from "../project/project.ts";
import { mediaFiles, type Asset } from "../render/renderer.ts";
import { mediaRoutes, type MediaRoutes } from "../render/server.ts";
import { approveStoryboard, printStoryboard, readStoryboard } from "../storyboard/storyboard.ts";
import { duration, type Timeline } from "../timeline/index.ts";
import type { AgentEvent, Mode, Reply } from "../agent/agent.ts";

const EXT = ".studio";

// ---------- the chat transcript ----------

export type ChatEntry = { n: number; at: string } & (
  | { kind: "user"; text: string; mode: Mode }
  | { kind: "reply"; text: string }
  | { kind: "step"; tool: string; ok: boolean; text: string; ms: number; images: { name: string; label: string }[] }
  | { kind: "end"; ok: boolean; revs: [number, number]; costUsd: number; turns: number; error?: string }
  | { kind: "note"; text: string }
  | { kind: "new" }
);
type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type NewEntry = DistOmit<ChatEntry, "n" | "at">;

/** The project's conversation, one JSON entry per line, as it happened. */
export class ChatLog {
  private readonly file: string;
  private count: number;

  constructor(dir: string) {
    this.file = path.join(dir, "chat.jsonl");
    this.count = this.read().length;
  }

  read(): ChatEntry[] {
    let text: string;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch {
      return [];
    }
    const out: ChatEntry[] = [];
    for (const line of text.split("\n"))
      if (line.trim())
        try {
          out.push(JSON.parse(line) as ChatEntry);
        } catch {
          // a half-written last line from a crash: skip it
        }
    return out;
  }

  append(entry: NewEntry): ChatEntry {
    const full = { n: ++this.count, at: new Date().toISOString(), ...entry } as ChatEntry;
    fs.appendFileSync(this.file, `${JSON.stringify(full)}\n`);
    return full;
  }
}

// ---------- undo and redo over the revision history ----------

const BACK = /^back to revision (\d+)/;

/** The revision whose content the latest one has (following "back to revision N" entries). */
export function effectiveRevision(history: HistoryEntry[]): number {
  let rev = history.at(-1)?.rev ?? 0;
  for (let guard = 0; guard < history.length; guard++) {
    const m = BACK.exec(history.find((h) => h.rev === rev)?.summary ?? "");
    if (!m) break;
    rev = Number(m[1]);
  }
  return rev;
}

/** Where undo goes: the revision before the one the edit is now at. */
export function undoTarget(history: HistoryEntry[]): number | undefined {
  const at = effectiveRevision(history);
  return at > 1 ? at - 1 : undefined;
}

// ---------- jobs ----------

export type Job = {
  id: string;
  kind: "export";
  project: string;
  rev: number;
  state: "queued" | "running" | "done" | "failed" | "stopped";
  done: number;
  total: number;
  file?: string;
  error?: string;
  warnings?: string[];
  startedAt?: string;
  ms?: number;
};

class Jobs {
  private readonly list: Job[] = [];
  private readonly stops = new Map<string, AbortController>();
  private chain: Promise<void> = Promise.resolve();
  private seq = 0;

  all(): Job[] {
    return this.list.slice(-50);
  }

  /** Queue `run`; it starts once every job before it has finished. */
  add(job: Omit<Job, "id" | "state" | "done" | "total">, run: (signal: AbortSignal, progress: (done: number, total: number) => void) => Promise<{ file: string; warnings: string[] }>, notify: (j: Job) => void): Job {
    const j: Job = { ...job, id: `j${++this.seq}`, state: "queued", done: 0, total: 0 };
    const stop = new AbortController();
    this.list.push(j);
    this.stops.set(j.id, stop);
    notify({ ...j });
    let last = 0;
    this.chain = this.chain.then(async () => {
      if (stop.signal.aborted) {
        j.state = "stopped";
        notify({ ...j });
        return;
      }
      const t0 = Date.now();
      Object.assign(j, { state: "running", startedAt: new Date().toISOString() });
      notify({ ...j });
      try {
        const r = await run(stop.signal, (done, total) => {
          Object.assign(j, { done, total });
          // progress at most ten times a second
          if (Date.now() - last > 100 || done === total) {
            last = Date.now();
            notify({ ...j });
          }
        });
        Object.assign(j, { state: "done", file: r.file, warnings: r.warnings });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        Object.assign(j, stop.signal.aborted ? { state: "stopped" } : { state: "failed", error: message });
      }
      j.ms = Date.now() - t0;
      this.stops.delete(j.id);
      notify({ ...j });
    });
    return { ...j };
  }

  stop(id: string): boolean {
    const s = this.stops.get(id);
    s?.abort();
    return !!s;
  }

  async idle(): Promise<void> {
    await this.chain;
  }
}

// ---------- the editor (Claude), behind a small interface so tests can stand in for it ----------

export type Agent = {
  send(message: string, hooks: { onEvent: (e: AgentEvent) => void; signal: AbortSignal; mode: Mode }): Promise<Reply>;
  close(): Promise<void>;
  /** Write down the conversation, so the next session carries on from it. */
  save(reply: Reply): void;
};
export type AgentFactory = (project: Project) => Promise<Agent>;

export type AgentSettings = { model?: string; effort?: "low" | "medium" | "high" | "xhigh" | "max"; maxBudgetUsd?: number };

/** The real editor: the Claude Agent SDK, carrying on the project's last conversation. */
export const claudeAgent =
  (settings: AgentSettings = {}): AgentFactory =>
  async (project) => {
    const { AgentSession, savedSession, saveSession } = await import("../agent/agent.ts");
    const saved = savedSession(project);
    const session = new AgentSession(project, {
      model: settings.model ?? saved?.model,
      ...(settings.effort ? { effort: settings.effort } : {}),
      ...(settings.maxBudgetUsd ? { maxBudgetUsd: settings.maxBudgetUsd } : {}),
      resume: saved?.sessionId,
    });
    return {
      send: (message, hooks) => session.send(message, hooks),
      close: () => session.close(),
      save: (reply) => {
        if (reply.sessionId) saveSession(project, reply.sessionId, session.model);
      },
    };
  };

// ---------- one open project ----------

export type HostEvent =
  | { type: "revision"; rev: number; by: string; summary: string }
  | { type: "chat"; entry: ChatEntry }
  | { type: "busy"; busy: boolean }
  | { type: "job"; job: Job };

export class BusyError extends Error {}
export class ConflictError extends Error {}

/** How long an idle editor keeps its Chrome open. */
const AGENT_IDLE_MS = 10 * 60_000;
/** How many pictures the editor looked at to keep for the chat. */
const KEEP_IMAGES = 300;

export type ProjectView = {
  id: string;
  name: string;
  dir: string;
  rev: number;
  /** The revision whose content this one has (differs after undo). */
  at: number;
  timeline: Timeline;
  duration: number;
  history: HistoryEntry[];
  canUndo: boolean;
  canRedo: boolean;
  storyboard: { version: number; approved: boolean; text: string } | null;
};

export class ProjectHost {
  readonly id: string;
  readonly project: Project;
  readonly chat: ChatLog;
  readonly routes: MediaRoutes;
  private readonly listeners = new Set<(e: HostEvent) => void>();
  private readonly watcher: fs.FSWatcher | undefined;
  private lastRev: number;
  private debounce: NodeJS.Timeout | undefined;
  /** Revisions this app made by undo, with where redo goes back to. */
  private readonly redo: { from: number; made: number }[] = [];
  private agent: Promise<Agent> | undefined;
  private running: AbortController | undefined;
  private idle: NodeJS.Timeout | undefined;
  private readonly makeAgent: AgentFactory;
  private readonly jobs: Jobs;

  constructor(id: string, project: Project, makeAgent: AgentFactory, jobs: Jobs) {
    this.id = id;
    this.project = project;
    this.makeAgent = makeAgent;
    this.jobs = jobs;
    this.chat = new ChatLog(project.dir);
    this.routes = mediaRoutes(`/p/${id}`);
    this.lastRev = project.revision();
    try {
      this.watcher = fs.watch(path.join(project.dir, "history"), () => {
        clearTimeout(this.debounce);
        this.debounce = setTimeout(() => this.noticeRevisions(), 30);
      });
    } catch {
      this.watcher = undefined;
    }
  }

  listen(fn: (e: HostEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: HostEvent): void {
    for (const fn of this.listeners) fn(e);
  }

  /** Send listeners every revision since the last one they heard about. */
  noticeRevisions(): void {
    const history = this.project.history();
    const latest = history.at(-1)?.rev ?? 0;
    if (latest === this.lastRev) return;
    for (const h of history) if (h.rev > this.lastRev) this.emit({ type: "revision", rev: h.rev, by: h.by, summary: h.summary });
    // any change that isn't one of our undos ends what redo can go back to
    if (!this.redo.some((r) => r.made === latest)) this.redo.length = 0;
    this.lastRev = latest;
  }

  view(): ProjectView {
    const history = this.project.history();
    const timeline = this.project.read();
    const board = readStoryboard(this.project);
    return {
      id: this.id,
      name: this.project.meta().name,
      dir: this.project.dir,
      rev: history.at(-1)?.rev ?? 0,
      at: effectiveRevision(history),
      timeline,
      duration: duration(timeline),
      history: history.slice(-100),
      canUndo: undoTarget(history) !== undefined,
      canRedo: this.redo.at(-1)?.made === history.at(-1)?.rev,
      storyboard: board ? { version: board.version, approved: !!board.approvedAt, text: printStoryboard(board, timeline) } : null,
    };
  }

  private after(result: CommitResult): CommitResult {
    this.noticeRevisions();
    return result;
  }

  /** Apply edits from the app. With `rev`, they're refused if the project has moved on since. */
  applyOps(ops: unknown, rev?: number): CommitResult {
    if (rev !== undefined && rev !== this.project.revision())
      throw new ConflictError(`the edit changed (revision ${this.project.revision()}, not ${rev}): look again and retry`);
    return this.after(this.project.applyOps(ops, "you"));
  }

  undo(): CommitResult {
    const history = this.project.history();
    const target = undoTarget(history);
    if (target === undefined) return { ok: false, problems: [{ severity: "error", message: "there's nothing to undo" }] };
    const from = effectiveRevision(history);
    const result = this.project.undo(target, "you");
    if (result.ok) this.redo.push({ from, made: result.rev });
    return this.after(result);
  }

  redoLast(): CommitResult {
    const last = this.redo.at(-1);
    if (!last || last.made !== this.project.revision()) return { ok: false, problems: [{ severity: "error", message: "there's nothing to redo" }] };
    this.redo.pop();
    const result = this.project.undo(last.from, "you");
    // a redo is itself undoable, and keeps the rest of the redo stack
    if (result.ok) {
      const next = this.redo.at(-1);
      if (next) next.made = result.rev;
    }
    return this.after(result);
  }

  /** Go back to any earlier revision (from the history list). */
  restore(rev: number): CommitResult {
    return this.after(this.project.undo(rev, "you"));
  }

  /** Let the preview load this timeline's media; returns what the compositor needs for each file. */
  assets(timeline = this.project.read()): { assets: Record<string, Asset>; warnings: string[] } {
    const { files, facts, warnings } = mediaFiles(timeline, this.project.dir);
    const urls = this.routes.allow(files);
    const assets: Record<string, Asset> = {};
    for (const [id, url] of Object.entries(urls)) assets[id] = { url, ...facts.get(id) };
    return { assets, warnings };
  }

  /** Bring files into the project and add them to its media. */
  async addMedia(files: string[]): Promise<{ ok: boolean; text: string }> {
    if (!files.length) return { ok: false, text: "no files" };
    const { inside } = importFiles(this.project, files);
    const { callTool, studioTools, Workspace } = await import("../agent/tools.ts");
    const ws = new Workspace(this.project, { by: "you" });
    try {
      const r = await callTool(studioTools(ws), "add_media", { files: inside });
      this.noticeRevisions();
      return { ok: !r.isError, text: r.text };
    } finally {
      await ws.close();
    }
  }

  // ---------- chat ----------

  get busy(): boolean {
    return !!this.running;
  }

  private log(entry: NewEntry): ChatEntry {
    const e = this.chat.append(entry);
    this.emit({ type: "chat", entry: e });
    return e;
  }

  /** Pictures the editor looked at, kept so the chat can show them. */
  imagePath(name: string): string | undefined {
    if (!/^[\w-]+\.png$/.test(name)) return undefined;
    const file = path.join(this.project.dir, ".cache", "chat", name);
    return fs.existsSync(file) ? file : undefined;
  }

  private keepImages(step: number, images: { png: Buffer; label: string }[]): { name: string; label: string }[] {
    if (!images.length) return [];
    const dir = path.join(this.project.dir, ".cache", "chat");
    fs.mkdirSync(dir, { recursive: true });
    const out = images.map((im, i) => {
      const name = `s${step}-${i}-${Date.now().toString(36)}.png`;
      fs.writeFileSync(path.join(dir, name), im.png);
      return { name, label: im.label };
    });
    const all = fs.readdirSync(dir).sort((a, b) => fs.statSync(path.join(dir, a)).mtimeMs - fs.statSync(path.join(dir, b)).mtimeMs);
    for (const f of all.slice(0, Math.max(0, all.length - KEEP_IMAGES))) fs.rmSync(path.join(dir, f), { force: true });
    return out;
  }

  /**
   * Send the editor a message. Resolves when the editor has finished; everything it does on the way
   * goes to the chat log and to listeners as it happens. One message at a time.
   */
  async send(message: string, mode: Mode = "edit"): Promise<Reply> {
    if (this.running) throw new BusyError("the editor is still working on the last message");
    const text = message.trim();
    if (!text) throw new Error("say what to do");
    const stop = new AbortController();
    this.running = stop;
    clearTimeout(this.idle);
    this.log({ kind: "user", text, mode });
    this.emit({ type: "busy", busy: true });
    let steps = 0;
    try {
      this.agent ??= this.makeAgent(this.project);
      const agent = await this.agent;
      const reply = await agent.send(text, {
        mode,
        signal: stop.signal,
        onEvent: (e) => {
          if (e.type === "text") this.log({ kind: "reply", text: e.text.trim() });
          else if (e.type === "error") this.log({ kind: "note", text: e.message });
          else if (e.type === "tool") {
            const images = this.keepImages(++steps, e.output.images ?? []);
            const first = e.output.text.split("\n").find((l) => l.trim()) ?? "";
            this.log({ kind: "step", tool: e.name, ok: !e.output.isError, text: first.slice(0, 240), ms: e.ms, images });
            this.noticeRevisions();
          }
        },
      });
      agent.save(reply);
      this.noticeRevisions();
      const error = stop.signal.aborted ? "stopped" : reply.error;
      this.log({ kind: "end", ok: reply.ok && !stop.signal.aborted, revs: reply.revs, costUsd: reply.costUsd, turns: reply.turns, ...(error ? { error } : {}) });
      return reply;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.agent = undefined;
      const rev = this.project.revision();
      this.log({ kind: "end", ok: false, revs: [rev, rev], costUsd: 0, turns: 0, error: why });
      throw e;
    } finally {
      this.running = undefined;
      this.emit({ type: "busy", busy: false });
      this.idle = setTimeout(() => void this.closeAgent(), AGENT_IDLE_MS);
      this.idle.unref();
    }
  }

  stop(): boolean {
    this.running?.abort();
    return !!this.running;
  }

  /** Start a new conversation: the editor forgets this one (the log keeps it, after a divider). */
  async newConversation(): Promise<void> {
    if (this.running) throw new BusyError("the editor is working: stop it first");
    await this.closeAgent();
    fs.rmSync(path.join(this.project.dir, "agent.json"), { force: true });
    this.log({ kind: "new" });
  }

  /** Approve the storyboard and ask the editor to build it. */
  build(notes = ""): Promise<Reply> {
    const board = approveStoryboard(this.project);
    return this.send(`I approve storyboard v${board.version}. Build the edit from it, shot by shot, then check it.${notes.trim() ? `\n\n${notes.trim()}` : ""}`, "edit");
  }

  /** Drop the editor's session, so the next message starts one with whatever the environment holds now (a new API key). */
  async resetAgent(): Promise<void> {
    if (!this.running) await this.closeAgent();
  }

  private async closeAgent(): Promise<void> {
    const a = this.agent;
    this.agent = undefined;
    if (a) await (await a.catch(() => undefined))?.close();
  }

  // ---------- export ----------

  export(opts: { scale?: number; rev?: number } = {}): Job {
    const rev = opts.rev ?? this.project.revision();
    const timeline = this.project.read(rev);
    if (duration(timeline) <= 0) throw new Error("the edit is empty: there's nothing to export");
    const out = path.join(this.project.dir, "renders", `r${rev}${opts.scale && opts.scale !== 1 ? `-${opts.scale}x` : ""}.mp4`);
    return this.jobs.add(
      { kind: "export", project: this.id, rev },
      async (signal, onProgress) => {
        const { exportVideo } = await import("../render/export.ts");
        const r = await exportVideo(timeline, this.project.dir, { out, scale: opts.scale, signal, onProgress });
        return { file: r.file, warnings: r.warnings };
      },
      (job) => this.emit({ type: "job", job }),
    );
  }

  async close(): Promise<void> {
    this.running?.abort();
    clearTimeout(this.idle);
    clearTimeout(this.debounce);
    this.watcher?.close();
    this.routes.close();
    this.listeners.clear();
    await this.closeAgent();
  }
}

// ---------- the library ----------

export type EngineOptions = { library: string; agent?: AgentFactory };

export type ProjectListing = { id: string; name: string; rev: number; updatedAt: string; width: number; height: number; duration: number };

export class Engine {
  readonly library: string;
  readonly jobs = new Jobs();
  private readonly hosts = new Map<string, ProjectHost>();
  private readonly makeAgent: AgentFactory;

  constructor(opts: EngineOptions) {
    this.library = path.resolve(opts.library);
    this.makeAgent = opts.agent ?? claudeAgent();
  }

  projects(): ProjectListing[] {
    return listProjects(this.library).map((p) => {
      const tl = new Project(p.dir).read();
      return { id: path.basename(p.dir, EXT), name: p.name, rev: p.rev, updatedAt: p.updatedAt, width: tl.width, height: tl.height, duration: duration(tl) };
    });
  }

  create(name: string, shape: { width?: number; height?: number; fps?: number } = {}): ProjectHost {
    fs.mkdirSync(this.library, { recursive: true });
    const p = createProject(this.library, name, shape);
    return this.host(path.basename(p.dir, EXT));
  }

  /** An open project by its id (its folder name without .studio). */
  host(id: string): ProjectHost {
    const open = this.hosts.get(id);
    if (open) return open;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || slugify(id) !== id) throw new NotFound(`there's no project ${id}`);
    const dir = path.join(this.library, `${id}${EXT}`);
    if (!fs.existsSync(path.join(dir, "project.json"))) throw new NotFound(`there's no project ${id}`);
    const host = new ProjectHost(id, new Project(dir), this.makeAgent, this.jobs);
    this.hosts.set(id, host);
    return host;
  }

  /** Let every project's editor pick up a changed API key (a message in progress keeps the one it started with). */
  async resetAgents(): Promise<void> {
    await Promise.all([...this.hosts.values()].map((h) => h.resetAgent()));
  }

  async close(): Promise<void> {
    await Promise.all([...this.hosts.values()].map((h) => h.close()));
    this.hosts.clear();
  }
}

export class NotFound extends Error {}
