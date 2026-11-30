// House rules: things that are allowed but are usually mistakes. Lint never stops a change (every
// problem here is a warning); it's what verify_timeline and `studio verify` report on top of the checks.
import { walkItems, walkTracks, type Item, type Timeline, type Track } from "./model.ts";
import { secs, type Problem } from "./problems.ts";

/** What's known about a media file on disk (see src/media/facts.ts). Lint stays free of file access. */
export type FileFacts = { exists: boolean; duration?: number; hasVideo?: boolean; hasAudio?: boolean };

const EPS = 1e-6;
/** Most people read about 15-20 characters a second; more than this and a caption flashes by. */
const READ_RATE = 20;
/** After this many off-grid items, one summary instead of a problem each. */
const MAX_GRID = 8;

const visual = (it: Item) => it.kind !== "audio";
const onGrid = (t: number, fps: number) => Math.abs(t * fps - Math.round(t * fps)) < 1e-4;

/** Ranges of [0, end) not covered by any of the spans, at least `min` long. */
function uncovered(spans: [number, number][], end: number, min: number): [number, number][] {
  const out: [number, number][] = [];
  let at = 0;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (a - at >= min - EPS) out.push([at, a]);
    at = Math.max(at, b);
  }
  if (end - at >= min - EPS) out.push([at, end]);
  return out;
}

export function lintTimeline(tl: Timeline, files: Map<string, FileFacts> = new Map()): Problem[] {
  const problems: Problem[] = [];
  const warn = (message: string, ids: string[], fix?: string) => problems.push({ severity: "warning", message, ids, ...(fix ? { fix } : {}) });
  const frame = 1 / tl.fps;
  const all = [...walkItems(tl.tracks)];
  if (!all.length) {
    warn("the timeline is empty", [], "add media with an addMedia op, then clips, text or audio on its tracks");
    return problems;
  }

  // tracks that are switched off
  for (const tr of walkTracks(tl.tracks)) {
    if (!tr.items.length) continue;
    if (tr.hidden && tr.items.some(visual)) warn(`track ${tr.id} is hidden, so nothing on it is drawn`, [tr.id], "remove hidden from the track if it should show");
    if (tr.muted) warn(`track ${tr.id} is muted, so nothing on it plays sound`, [tr.id], "remove muted from the track if it should be heard");
  }

  // times between frames: frame i is drawn at i / fps, so an edge between frames lands on the next one
  const offGrid: { id: string; t: number }[] = [];
  const grid = (tracks: Track[], base: number) => {
    for (const tr of tracks)
      for (const it of tr.items) {
        for (const t of [it.start, it.end]) if (!onGrid(base + t, tl.fps)) offGrid.push({ id: it.id, t: base + t });
        if (it.kind === "nest") grid(it.tracks, base + it.start);
      }
  };
  grid(tl.tracks, 0);
  const seen = new Set<string>();
  for (const { id, t } of offGrid) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (seen.size > MAX_GRID) continue;
    const before = Math.floor(t * tl.fps + EPS) / tl.fps;
    warn(`${id} has an edge at ${secs(t)}, between frames at ${tl.fps} fps`, [id], `snap it to ${secs(before)} or ${secs(before + frame)}`);
  }
  if (seen.size > MAX_GRID) warn(`${seen.size - MAX_GRID} more items have edges between frames`, [], `use multiples of 1/${tl.fps}s`);

  for (const { item: it } of all) {
    const len = it.end - it.start;
    // flashes
    if (visual(it) && len < 2 * frame - EPS)
      warn(`${it.id} is on screen for only ${Math.round(len * tl.fps)} frame(s)`, [it.id], "make it longer, or remove it if it's left over from a cut");
    // text nobody can read in time
    if (it.kind === "text") {
      const chars = it.content.replace(/\s+/g, "").length;
      if (chars / len > READ_RATE)
        warn(`${it.id} shows ${chars} characters for ${secs(len)}: too fast to read`, [it.id], `show it for at least ${secs(Math.ceil((chars / READ_RATE) * 10) / 10)}, or shorten it`);
    }
  }

  // stretches where only the background shows (black, unless set), at the top level
  const end = tl.tracks.reduce((m, tr) => tr.items.reduce((n, it) => Math.max(n, it.end), m), 0);
  const spans: [number, number][] = [];
  for (const tr of tl.tracks) if (!tr.hidden) for (const it of tr.items) if (visual(it)) spans.push([it.start, it.end]);
  if (spans.length)
    for (const [a, b] of uncovered(spans, end, frame))
      warn(`nothing is drawn from ${secs(a)} to ${secs(b)}: only the background shows`, [], "fill the gap, close it up by moving later items earlier, or add a title or graphic");

  // the files themselves
  const media = new Map(tl.media.map((m) => [m.id, m]));
  const reported = new Set<string>();
  for (const { item: it } of all) {
    if (it.kind !== "clip" && it.kind !== "audio") continue;
    const m = media.get(it.media);
    const f = m && files.get(m.id);
    if (!m || !f) continue;
    if (!f.exists) {
      if (!reported.has(m.id)) warn(`${m.file} (media ${m.id}) isn't there, so nothing that uses it draws or plays`, [m.id], "fix the file path, or remove the media and what uses it");
      reported.add(m.id);
      continue;
    }
    if (it.kind === "clip" && m.kind === "video" && f.hasVideo === false && !reported.has(m.id)) {
      warn(`${m.file} (media ${m.id}) has no picture`, [m.id], `use it with <Audio> instead`);
      reported.add(m.id);
    }
    if (it.kind === "audio" && f.hasAudio === false) warn(`${it.id} plays ${m.file}, which has no sound`, [it.id], "remove it or pick a file with sound");
    // past the real end of the file (the declared duration, if any, is checked as an error elsewhere)
    if (f.duration !== undefined && m.kind !== "image" && (m.duration === undefined || Math.abs(m.duration - f.duration) > frame)) {
      const need = (it.sourceStart ?? 0) + (it.end - it.start);
      if (need > f.duration + frame)
        warn(
          `${it.id} plays ${m.file} up to ${secs(need)}, but the file is ${secs(f.duration)} long: the end ${it.kind === "clip" ? "freezes on the last frame" : "is silent"}`,
          [it.id],
          `end it at ${secs(it.end - (need - f.duration))} or start earlier in the source`,
        );
    }
    if (m.duration !== undefined && f.duration !== undefined && Math.abs(m.duration - f.duration) > frame && !reported.has(`d:${m.id}`)) {
      warn(`media ${m.id} says it's ${secs(m.duration)} long, but ${m.file} is ${secs(f.duration)}`, [m.id], `set duration={${Number(f.duration.toFixed(3))}}`);
      reported.add(`d:${m.id}`);
    }
  }
  return problems;
}
