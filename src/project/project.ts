// Projects on disk, with every applied change kept as a revision.
//
//   <library>/<slug>.studio/
//     project.json            name, format version, when it was made
//     timeline.tsx            the working copy: edit it, then apply it
//     history/000001.tsx      every applied revision, in canonical form
//     history/index.json      [{ rev, at, by, summary }]
//
// The latest revision is the truth. The working copy can be edited (by hand or by the agent) and only
// becomes the truth when it is applied and passes every check, so a broken edit never breaks the project.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyOps,
  checkSource,
  describeChange,
  diffTimelines,
  hasErrors,
  locate,
  parseTimeline,
  printTimeline,
  type Problem,
  type Timeline,
} from "../timeline/index.ts";
import { checkGraphics } from "../graphics/registry.ts";

export const FORMAT_VERSION = 1;
const EXT = ".studio";

export type ProjectMeta = { name: string; formatVersion: number; createdAt: string };
export type HistoryEntry = { rev: number; at: string; by: string; summary: string };
export type CommitResult =
  | { ok: true; changed: true; rev: number; summary: string; created: string[]; warnings: Problem[] }
  | { ok: true; changed: false; rev: number; created: string[]; warnings: Problem[] }
  | { ok: false; problems: Problem[] };

export const defaultLibrary = (env: NodeJS.ProcessEnv = process.env): string =>
  path.resolve(env.STUDIO_HOME || path.join(os.homedir(), "Movies", "Studio"));

export const slugify = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

export function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** One change at a time per project, across processes (the app, the CLI and the agent). */
export function withLock<T>(dir: string, fn: () => T, waitMs = 5000): T {
  const lock = path.join(dir, ".lock");
  const started = Date.now();
  for (;;) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 30_000) fs.rmSync(lock, { force: true }); // left behind by a crash
      else if (Date.now() - started > waitMs) throw new Error("the project is busy with another change; try again");
      else sleep(25);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

const revFile = (rev: number) => `${String(rev).padStart(6, "0")}.tsx`;

export class Project {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  get timelinePath(): string {
    return path.join(this.dir, "timeline.tsx");
  }
  private get historyDir(): string {
    return path.join(this.dir, "history");
  }
  private get indexPath(): string {
    return path.join(this.historyDir, "index.json");
  }

  meta(): ProjectMeta {
    return JSON.parse(fs.readFileSync(path.join(this.dir, "project.json"), "utf8")) as ProjectMeta;
  }

  /** Revisions, oldest first. */
  history(): HistoryEntry[] {
    try {
      return JSON.parse(fs.readFileSync(this.indexPath, "utf8")) as HistoryEntry[];
    } catch {
      return [];
    }
  }

  revision(): number {
    return this.history().at(-1)?.rev ?? 0;
  }

  /** The text of a revision (default: the latest). */
  source(rev = this.revision()): string {
    if (!this.history().some((h) => h.rev === rev)) throw new Error(`there's no revision ${rev}`);
    return fs.readFileSync(path.join(this.historyDir, revFile(rev)), "utf8");
  }

  /** The timeline as of a revision (default: the latest). */
  read(rev = this.revision()): Timeline {
    const parsed = parseTimeline(this.source(rev));
    if (!parsed.ok) throw new Error(`revision ${rev} can't be read: ${parsed.problems[0]?.message}`);
    return parsed.timeline;
  }

  /** The working copy as it is on disk (it may hold edits that aren't applied yet). */
  workingCopy(): string {
    return fs.readFileSync(this.timelinePath, "utf8");
  }

  /** Apply timeline.tsx text (default: the working copy). Nothing changes unless it passes every check. */
  applySource(text = this.workingCopy(), by = "you"): CommitResult {
    return withLock(this.dir, () => {
      const checked = checkSource(text);
      if (!checked.ok) return { ok: false, problems: checked.problems };
      const parsed = parseTimeline(text);
      const graphics = locate(checkGraphics(checked.timeline), parsed.ok ? parsed.locations : new Map());
      if (hasErrors(graphics)) return { ok: false, problems: graphics.filter((p) => p.severity === "error") };
      return this.commit(checked.timeline, by, [], [...checked.problems, ...graphics]);
    });
  }

  /** Apply structured edits (see timeline/ops.ts), all or nothing. */
  applyOps(ops: unknown, by = "agent"): CommitResult {
    return withLock(this.dir, () => {
      const result = applyOps(this.read(), ops);
      if (!result.ok) return { ok: false, problems: result.problems };
      const graphics = checkGraphics(result.timeline);
      if (hasErrors(graphics)) return { ok: false, problems: graphics.filter((p) => p.severity === "error") };
      return this.commit(result.timeline, by, result.created, [...result.problems, ...graphics]);
    });
  }

  /** Go back to an earlier revision (default: the one before the latest). It becomes a new revision, so undo can be undone. */
  undo(toRev?: number, by = "you"): CommitResult & { restored?: number } {
    return withLock(this.dir, () => {
      const revs = this.history();
      const target = toRev ?? revs.at(-2)?.rev;
      if (target === undefined) return { ok: false, problems: [{ severity: "error", message: "there's nothing to undo yet" }] };
      if (target === this.revision()) return { ok: false, problems: [{ severity: "error", message: `revision ${target} is already the latest` }] };
      const result = this.commit(this.read(target), by, [], [], `back to revision ${target}`);
      return { ...result, restored: target };
    });
  }

  /** Must be called with the lock held. */
  private commit(timeline: Timeline, by: string, created: string[], warnings: Problem[], note?: string): CommitResult {
    const text = printTimeline(timeline);
    const revs = this.history();
    const latest = revs.at(-1);
    const before = latest ? this.read(latest.rev) : undefined;
    if (latest && text === this.source(latest.rev)) {
      writeAtomic(this.timelinePath, text); // tidy the working copy into canonical form
      return { ok: true, changed: false, rev: latest.rev, created, warnings };
    }
    const rev = (latest?.rev ?? 0) + 1;
    const change = describeChange(diffTimelines(before, timeline));
    const summary = note ? `${note}: ${change}` : change;
    fs.mkdirSync(this.historyDir, { recursive: true });
    writeAtomic(path.join(this.historyDir, revFile(rev)), text);
    writeAtomic(this.indexPath, `${JSON.stringify([...revs, { rev, at: new Date().toISOString(), by, summary }], null, 1)}\n`);
    writeAtomic(this.timelinePath, text);
    return { ok: true, changed: true, rev, summary, created, warnings };
  }
}

export type NewProjectOptions = { fps?: number; width?: number; height?: number };

export function createProject(library: string, name: string, opts: NewProjectOptions = {}): Project {
  const slug = slugify(name);
  if (!slug) throw new Error("give the project a name with some letters or digits");
  const dir = path.join(library, `${slug}${EXT}`);
  if (fs.existsSync(dir)) throw new Error(`a project called ${slug} already exists at ${dir}`);
  fs.mkdirSync(path.join(dir, "history"), { recursive: true });
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  const meta: ProjectMeta = { name: name.trim(), formatVersion: FORMAT_VERSION, createdAt: new Date().toISOString() };
  writeAtomic(path.join(dir, "project.json"), `${JSON.stringify(meta, null, 1)}\n`);
  const project = new Project(dir);
  const timeline: Timeline = {
    fps: opts.fps ?? 30,
    width: opts.width ?? 1920,
    height: opts.height ?? 1080,
    media: [],
    tracks: [
      { id: "video", items: [] },
      { id: "audio", items: [] },
    ],
  };
  const created = project.applySource(printTimeline(timeline), "create");
  if (!created.ok) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error(`couldn't create the project: ${created.problems.map((p) => p.message).join("; ")}`);
  }
  return project;
}

export type ProjectSummary = { name: string; dir: string; rev: number; updatedAt: string };

export function listProjects(library: string): ProjectSummary[] {
  if (!fs.existsSync(library)) return [];
  const out: ProjectSummary[] = [];
  for (const entry of fs.readdirSync(library, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.endsWith(EXT)) continue;
    const dir = path.join(library, entry.name);
    if (!fs.existsSync(path.join(dir, "project.json"))) continue;
    const p = new Project(dir);
    const last = p.history().at(-1);
    out.push({ name: p.meta().name, dir, rev: last?.rev ?? 0, updatedAt: last?.at ?? p.meta().createdAt });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** A project by its bundle path, its folder name or its name. */
export function openProject(ref: string, library: string): Project {
  const candidates = [ref.endsWith(EXT) ? path.resolve(ref) : undefined, path.join(library, `${slugify(ref)}${EXT}`)];
  for (const dir of candidates) if (dir && fs.existsSync(path.join(dir, "project.json"))) return new Project(dir);
  const all = listProjects(library);
  const byName = all.find((p) => p.name === ref);
  if (byName) return new Project(byName.dir);
  throw new Error(`there's no project "${ref}" in ${library}${all.length ? ` (projects: ${all.map((p) => p.name).join(", ")})` : ""}`);
}
