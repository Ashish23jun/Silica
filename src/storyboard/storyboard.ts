// The storyboard: the plan for an edit, made before the timeline is touched.
//
// A storyboard is a brief and an idea, then beats (the parts of the story, in order), each made of
// shots (what we see and hear, when), with cues (moments that must land on a frame). Shots link to
// the timeline items that build them, so the plan and the edit can be compared.
//
// It lives in <project>/storyboard.json. Every version is kept in storyboard-history/. A storyboard is
// a draft until the user approves it (studio storyboard approve, or studio build).
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { withLock, writeAtomic, type Project } from "../project/project.ts";
import { ID_PATTERN, walkItems, type Timeline } from "../timeline/model.ts";
import { secs, type Problem } from "../timeline/problems.ts";

const id = z.string().regex(ID_PATTERN, "ids start with a letter, then letters, digits, _ or - (at most 64)");
const seconds = z.number().finite().nonnegative();
const words = (max: number) => z.string().trim().min(1).max(max);

export const CueSchema = z
  .object({
    at: seconds.describe("seconds from the start of the edit"),
    what: words(200).describe('what happens exactly then, e.g. "title lands on the drum hit"'),
  })
  .strict();

export const ShotSchema = z
  .object({
    id,
    start: seconds.describe("seconds from the start of the edit"),
    end: seconds,
    picture: words(500).describe("what we see"),
    media: z.string().min(1).optional().describe('the footage: a file in the project ("media/x.mp4") or a media id in the timeline'),
    from: seconds.optional().describe("where in the footage the shot starts (seconds)"),
    text: z.string().max(300).optional().describe("words on screen, exactly"),
    sound: z.string().max(300).optional().describe("what we hear: speech, music, effects"),
    notes: z.string().max(500).optional(),
    items: z.array(id).optional().describe("the timeline items that build this shot, once it's built"),
  })
  .strict();

export const BeatSchema = z
  .object({
    id,
    name: words(80),
    purpose: words(300).describe("what this part does for the viewer"),
    shots: z.array(ShotSchema).min(1),
  })
  .strict();

/** What the agent writes. Status and version are the store's business. */
export const StoryboardInput = z
  .object({
    brief: words(4000).describe("what the user asked for, in their words where possible"),
    idea: z
      .object({
        logline: words(300).describe("the video in one sentence"),
        audience: z.string().max(300).optional(),
        feeling: words(200).describe("how it should feel"),
        arc: z.string().max(500).optional().describe("how attention is caught, built and paid off"),
      })
      .strict(),
    length: seconds.positive().describe("target length in seconds"),
    music: z.string().max(300).optional().describe("the music plan, if any"),
    beats: z.array(BeatSchema).min(1),
    cues: z.array(CueSchema).max(200).optional(),
  })
  .strict();

export type StoryboardDraft = z.infer<typeof StoryboardInput>;
export type Shot = z.infer<typeof ShotSchema>;
export type Storyboard = StoryboardDraft & {
  version: number;
  status: "draft" | "approved";
  updatedAt: string;
  approvedAt?: string;
};

// ---------- checks ----------

/** What the checks need to know about a media file (see src/media/facts.ts). */
export type MediaInfo = { exists: boolean; duration?: number };

export type StoryboardContext = {
  fps: number;
  /** Media ids in the timeline -> their file. */
  mediaIds?: Map<string, string>;
  /** Looks up a project file (or a media id's file). */
  info?: (file: string) => MediaInfo;
  /** Item ids in the timeline, to check links. */
  itemIds?: Set<string>;
};

const EPS = 1e-6;
const onGrid = (t: number, fps: number) => Math.abs(t * fps - Math.round(t * fps)) < 1e-4;

export function checkStoryboard(sb: StoryboardDraft, ctx: StoryboardContext): Problem[] {
  const problems: Problem[] = [];
  const error = (message: string, ids: string[], fix?: string) => problems.push({ severity: "error", message, ids, ...(fix ? { fix } : {}) });
  const warn = (message: string, ids: string[], fix?: string) => problems.push({ severity: "warning", message, ids, ...(fix ? { fix } : {}) });

  const seen = new Set<string>();
  const claim = (x: string) => {
    if (seen.has(x)) error(`the id ${x} is used twice`, [x], "give each beat and shot its own id");
    seen.add(x);
  };
  const shots: Shot[] = [];
  let lastBeatStart = -Infinity;
  for (const beat of sb.beats) {
    claim(beat.id);
    const start = Math.min(...beat.shots.map((s) => s.start));
    if (start < lastBeatStart - EPS) warn(`beat ${beat.id} starts before the beat above it`, [beat.id], "list beats in the order they play");
    lastBeatStart = start;
    for (const s of beat.shots) {
      claim(s.id);
      shots.push(s);
      if (s.end <= s.start + EPS) error(`shot ${s.id} ends at ${secs(s.end)}, not after its start (${secs(s.start)})`, [s.id], "make end greater than start");
      for (const t of [s.start, s.end])
        if (!onGrid(t, ctx.fps)) {
          const before = Math.floor(t * ctx.fps + EPS) / ctx.fps;
          warn(`shot ${s.id} has an edge at ${secs(t)}, between frames at ${ctx.fps} fps`, [s.id], `use ${secs(before)} or ${secs(before + 1 / ctx.fps)}`);
          break;
        }
      if (s.text && s.text.replace(/\s+/g, "").length / (s.end - s.start) > 20)
        warn(`shot ${s.id} has more on-screen text than can be read in ${secs(s.end - s.start)}`, [s.id], "shorten the words or hold the shot longer");
      if (s.media) {
        const file = ctx.mediaIds?.get(s.media) ?? s.media;
        const info = ctx.info?.(file);
        if (info && !info.exists)
          warn(`shot ${s.id} uses ${s.media}, which isn't in the project`, [s.id], "pick footage from list_media, or describe what's needed and leave media out");
        else if (info?.duration !== undefined) {
          const need = (s.from ?? 0) + (s.end - s.start);
          if (need > info.duration + EPS)
            warn(`shot ${s.id} needs ${s.media} up to ${secs(need)}, but it's ${secs(info.duration)} long`, [s.id], "start earlier in the footage or shorten the shot");
        }
      }
      for (const item of s.items ?? [])
        if (ctx.itemIds && !ctx.itemIds.has(item)) warn(`shot ${s.id} links to ${item}, which isn't in the timeline`, [s.id], "update items after editing the timeline");
    }
  }

  // the planned span: gaps, and how it compares with the target length
  const sorted = [...shots].sort((a, b) => a.start - b.start);
  let reach = 0;
  for (const s of sorted) {
    if (s.start > reach + EPS) warn(`nothing is planned from ${secs(reach)} to ${secs(s.start)}`, [s.id], "close the gap or add a shot");
    reach = Math.max(reach, s.end);
  }
  if (Math.abs(reach - sb.length) > Math.max(0.5, sb.length * 0.1))
    warn(`the shots run ${secs(reach)}, but the target length is ${secs(sb.length)}`, [], "change the shots or the target");
  for (const c of sb.cues ?? []) if (c.at > reach + EPS) warn(`the cue "${c.what}" at ${secs(c.at)} is after the last shot ends (${secs(reach)})`, []);
  return problems;
}

// ---------- reading it ----------

/** The storyboard as text for a person or the agent. `built` says which shots are in the timeline. */
export function printStoryboard(sb: Storyboard, timeline?: Timeline): string {
  const items = timeline ? new Set([...walkItems(timeline.tracks)].map(({ item }) => item.id)) : undefined;
  const shots = sb.beats.flatMap((b) => b.shots);
  const span = shots.reduce((m, s) => Math.max(m, s.end), 0);
  const lines: string[] = [];
  lines.push(`Storyboard v${sb.version} (${sb.status}${sb.approvedAt && sb.status === "approved" ? ` ${sb.approvedAt.slice(0, 10)}` : ""}): target ${secs(sb.length)}, planned ${secs(span)}, ${sb.beats.length} beat(s), ${shots.length} shot(s)`);
  lines.push(`Brief: ${sb.brief}`);
  lines.push(`Idea: ${sb.idea.logline}`);
  lines.push(`Feeling: ${sb.idea.feeling}`);
  if (sb.idea.audience) lines.push(`For: ${sb.idea.audience}`);
  if (sb.idea.arc) lines.push(`Arc: ${sb.idea.arc}`);
  if (sb.music) lines.push(`Music: ${sb.music}`);
  for (const [i, b] of sb.beats.entries()) {
    const a = Math.min(...b.shots.map((s) => s.start));
    const z = Math.max(...b.shots.map((s) => s.end));
    lines.push("", `${i + 1}. ${b.name} [${b.id}] ${secs(a)}-${secs(z)}: ${b.purpose}`);
    for (const s of b.shots) {
      const src = s.media ? `  (${s.media}${s.from !== undefined ? ` from ${secs(s.from)}` : ""})` : "";
      let built = "";
      if (items) {
        const linked = s.items ?? [];
        built = !linked.length ? "  [not built]" : linked.every((x) => items.has(x)) ? `  [built: ${linked.join(", ")}]` : `  [missing: ${linked.filter((x) => !items.has(x)).join(", ")}]`;
      }
      lines.push(`   ${s.id}  ${secs(s.start)}-${secs(s.end)}  ${s.picture}${src}${built}`);
      if (s.text) lines.push(`        text: "${s.text}"`);
      if (s.sound) lines.push(`        sound: ${s.sound}`);
      if (s.notes) lines.push(`        notes: ${s.notes}`);
    }
  }
  if (sb.cues?.length) {
    lines.push("", "Cues:");
    for (const c of [...sb.cues].sort((x, y) => x.at - y.at)) lines.push(`   ${secs(c.at)}  ${c.what}`);
  }
  return lines.join("\n");
}

// ---------- on disk ----------

const file = (p: Project) => path.join(p.dir, "storyboard.json");
const historyDir = (p: Project) => path.join(p.dir, "storyboard-history");

export function readStoryboard(p: Project): Storyboard | undefined {
  try {
    return JSON.parse(fs.readFileSync(file(p), "utf8")) as Storyboard;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`storyboard.json can't be read: ${(e as Error).message}`);
  }
}

/** Only the shots' links to the timeline differ. */
function onlyLinksChanged(a: StoryboardDraft, b: StoryboardDraft): boolean {
  const strip = (sb: StoryboardDraft) => JSON.stringify({ ...sb, beats: sb.beats.map((bt) => ({ ...bt, shots: bt.shots.map(({ items: _, ...s }) => s) })) });
  return strip(a) === strip(b);
}

const draftOf = (sb: Storyboard): StoryboardDraft => {
  const { version: _v, status: _s, updatedAt: _u, approvedAt: _a, ...draft } = sb;
  return draft;
};

export type SaveResult = { version: number; status: Storyboard["status"]; changed: boolean; note?: string };

/**
 * Save a new version. Changing an approved storyboard makes it a draft again, unless all that changed
 * is which timeline items build each shot.
 */
export function saveStoryboard(p: Project, draft: StoryboardDraft): SaveResult {
  return withLock(p.dir, () => {
    const prev = readStoryboard(p);
    if (prev && JSON.stringify(draftOf(prev)) === JSON.stringify(draft)) return { version: prev.version, status: prev.status, changed: false };
    const keepApproval = prev?.status === "approved" && onlyLinksChanged(draftOf(prev), draft);
    const next: Storyboard = {
      ...draft,
      version: (prev?.version ?? 0) + 1,
      status: keepApproval ? "approved" : "draft",
      updatedAt: new Date().toISOString(),
      ...(keepApproval && prev?.approvedAt ? { approvedAt: prev.approvedAt } : {}),
    };
    fs.mkdirSync(historyDir(p), { recursive: true });
    const text = `${JSON.stringify(next, null, 1)}\n`;
    writeAtomic(path.join(historyDir(p), `${String(next.version).padStart(4, "0")}.json`), text);
    writeAtomic(file(p), text);
    return {
      version: next.version,
      status: next.status,
      changed: true,
      ...(prev?.status === "approved" && !keepApproval ? { note: "the plan changed, so it's a draft again: the user has to approve it" } : {}),
    };
  });
}

/** The user's go-ahead. */
export function approveStoryboard(p: Project): Storyboard {
  return withLock(p.dir, () => {
    const sb = readStoryboard(p);
    if (!sb) throw new Error("there's no storyboard yet: make one with studio plan");
    if (sb.status === "approved") return sb;
    const next: Storyboard = { ...sb, status: "approved", approvedAt: new Date().toISOString() };
    writeAtomic(file(p), `${JSON.stringify(next, null, 1)}\n`);
    return next;
  });
}
