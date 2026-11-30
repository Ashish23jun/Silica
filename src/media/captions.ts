// Captions from transcripts: the words heard in the edit, grouped into short readable captions,
// timed to the frame, as Text items on a captions track.
//
// Words are mapped from file time to edit time through the clips and audio items that play them, so
// captions follow the cuts: a word cut out of the edit isn't captioned.
import type { Op } from "../timeline/ops.ts";
import { walkItems, walkTracks, type Item, type Timeline, type Track } from "../timeline/model.ts";
import type { Word } from "./transcripts.ts";

export type Cue = { start: number; end: number; text: string };

export type CaptionStyle = {
  /** Most characters on one line, and how many lines. */
  maxChars: number;
  lines: 1 | 2;
  size: number;
  weight: number;
  color: string;
  /** A dark ring around the letters, so captions read over bright footage. */
  outline?: string;
  font?: string;
  /** Pixels from the centre of the frame to the centre of the caption (down is positive). */
  y: number;
};

export const PRESETS = ["clean", "bold", "punchy"] as const;
export type Preset = (typeof PRESETS)[number];

/** A preset's style for a frame size. Sizes scale with the frame's short side. */
export function presetStyle(preset: Preset, width: number, height: number): CaptionStyle {
  const short = Math.min(width, height);
  const portrait = height > width;
  // the caption's centre: well above the bottom (higher on portrait, where app buttons sit)
  const y = Math.round(height * (portrait ? 0.17 : 0.3));
  if (preset === "punchy") return { maxChars: 16, lines: 1, size: Math.round(short * 0.095), weight: 900, color: "#ffffff", outline: "#000000", y: portrait ? Math.round(height * 0.1) : y };
  if (preset === "bold") return { maxChars: portrait ? 20 : 30, lines: 2, size: Math.round(short * 0.072), weight: 800, color: "#ffffff", outline: "#000000", y };
  return { maxChars: portrait ? 24 : 36, lines: 2, size: Math.round(short * 0.058), weight: 600, color: "#ffffff", outline: "#000000", y };
}

// ---------- words heard in the edit ----------

type Source = (mediaId: string) => Word[] | undefined;

/** The words heard in the edit, in edit time. `only` limits it to these item ids (clips, audio, nests). */
export function heardWords(tl: Timeline, wordsOf: Source, only?: Set<string>): Word[] {
  const out: Word[] = [];
  const visit = (tracks: Track[], offset: number, inside: boolean) => {
    for (const tr of tracks) {
      if (tr.muted) continue;
      for (const it of tr.items) {
        const picked = inside || !only || only.has(it.id);
        if (it.kind === "nest") {
          visit(it.tracks, offset + it.start, picked);
          continue;
        }
        if (!picked || (it.kind !== "clip" && it.kind !== "audio")) continue;
        if (it.kind === "clip" && it.volume === 0) continue;
        if (it.kind === "audio" && (it.gain ?? 0) <= -60) continue;
        const words = wordsOf(it.media);
        if (!words) continue;
        const from = it.sourceStart ?? 0;
        const to = from + (it.end - it.start);
        for (const w of words) {
          const mid = (w.start + w.end) / 2;
          if (mid < from || mid >= to) continue; // most of the word was cut away
          const shift = offset + it.start - from;
          out.push({ text: w.text, start: Math.max(offset + it.start, w.start + shift), end: Math.min(offset + it.end, w.end + shift) });
        }
      }
    }
  };
  visit(tl.tracks, 0, false);
  return out.sort((a, b) => a.start - b.start);
}

export type Placement = { item: string; at: number; from: number; to: number };

/** Where a media file plays in the edit: each clip or audio item, its edit time, and the stretch of the file it plays. */
export function placements(tl: Timeline, mediaId: string): Placement[] {
  const out: Placement[] = [];
  const visit = (tracks: Track[], offset: number) => {
    for (const tr of tracks)
      for (const it of tr.items) {
        if (it.kind === "nest") visit(it.tracks, offset + it.start);
        else if ((it.kind === "clip" || it.kind === "audio") && it.media === mediaId) {
          const from = it.sourceStart ?? 0;
          out.push({ item: it.id, at: offset + it.start, from, to: from + (it.end - it.start) });
        }
      }
  };
  visit(tl.tracks, 0);
  return out.sort((a, b) => a.at - b.at);
}

// ---------- grouping into captions ----------

/** Break a caption into two lines of similar length, at a space. */
function balance(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let best = -1;
  for (let i = text.indexOf(" "); i >= 0; i = text.indexOf(" ", i + 1)) if (best < 0 || Math.abs(text.length / 2 - i) < Math.abs(text.length / 2 - best)) best = i;
  return best < 0 ? text : `${text.slice(0, best)}\n${text.slice(best + 1)}`;
}

const textLength = (ws: Word[]) => ws.reduce((n, w) => n + w.text.length, 0) + Math.max(0, ws.length - 1);

/**
 * Split one thought into the fewest pieces that fit `limit`, as even as possible (so no word is left
 * on its own). A word longer than the limit gets a piece to itself.
 */
function evenSplit(ws: Word[], limit: number): Word[][] {
  const n = ws.length;
  if (textLength(ws) <= limit) return [ws];
  const pre = [0];
  for (const w of ws) pre.push(pre.at(-1)! + w.text.length);
  const size = (i: number, j: number) => pre[j]! - pre[i]! + (j - i - 1); // ws[i, j) with spaces
  const fits = (i: number, j: number) => j - i === 1 || size(i, j) <= limit;
  // the fewest pieces that could possibly fit, then more until a split exists
  for (let k = Math.max(2, Math.ceil(size(0, n) / limit)); k <= n; k++) {
    // best[p][j]: least sum of squared sizes splitting ws[0, j) into p pieces; from[p][j]: where piece p starts
    const best = Array.from({ length: k + 1 }, () => new Float64Array(n + 1).fill(Infinity));
    const from = Array.from({ length: k + 1 }, () => new Int32Array(n + 1).fill(-1));
    best[0]![0] = 0;
    for (let p = 1; p <= k; p++)
      for (let j = p; j <= n; j++)
        for (let i = j - 1; i >= p - 1; i--) {
          if (!fits(i, j)) break; // longer pieces fit even less
          if (best[p - 1]![i] === Infinity) continue;
          const cost = best[p - 1]![i]! + size(i, j) ** 2;
          if (cost < best[p]![j]!) {
            best[p]![j] = cost;
            from[p]![j] = i;
          }
        }
    if (best[k]![n] === Infinity) continue;
    const pieces: Word[][] = [];
    for (let p = k, j = n; p > 0; p--) {
      const i = from[p]![j]!;
      pieces.unshift(ws.slice(i, j));
      j = i;
    }
    return pieces;
  }
  return ws.map((w) => [w]);
}

/**
 * Words into captions: thoughts first (broken at sentence ends, pauses, and clause ends once there's
 * enough), then each thought into the fewest captions of at most `maxChars` × `lines` characters,
 * evenly. Each caption stays up at least 1 s (less when the next one starts sooner), and nothing runs
 * past `until` (the end of the edit).
 */
export function groupCaptions(words: Word[], style: Pick<CaptionStyle, "maxChars" | "lines">, fps: number, until?: number): Cue[] {
  const limit = style.maxChars * style.lines;
  const thoughts: Word[][] = [];
  let cur: Word[] = [];
  for (const w of words) {
    const prev = cur.at(-1);
    const breakBefore =
      prev &&
      (w.start - prev.end > 0.5 || // a pause
        /[.!?]["')\]]*$/.test(prev.text) || // a sentence ended
        (/[,;:]$/.test(prev.text) && textLength(cur) >= limit * 0.4)); // a clause ended, and there's enough to show
    if (breakBefore) {
      thoughts.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length) thoughts.push(cur);
  const groups = thoughts.flatMap((t) => evenSplit(t, limit));

  const frame = 1 / fps;
  const snapDown = (t: number) => Math.floor(t * fps + 1e-6) / fps;
  const snapUp = (t: number) => Math.ceil(t * fps - 1e-6) / fps;
  const cues: Cue[] = groups.map((g) => ({ start: snapDown(g[0]!.start), end: snapUp(g.at(-1)!.end), text: g.map((w) => w.text).join(" ") }));
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]!;
    const next = cues[i + 1];
    // hold short captions longer, and close small gaps so captions don't flicker off and on
    const want = Math.max(c.end, c.start + 1); // the house rule: text stays up at least 1 s
    c.end = next ? (next.start - want < 0.3 ? next.start : want) : want;
    if (next && c.end > next.start) c.end = next.start;
    if (until !== undefined) c.end = Math.min(c.end, snapDown(until));
    if (c.end - c.start < frame) c.end = c.start + frame;
    c.start = Number(c.start.toFixed(6));
    c.end = Number(c.end.toFixed(6));
    if (style.lines === 2) c.text = balance(c.text, style.maxChars);
  }
  return cues;
}

// ---------- into the timeline ----------

/**
 * Edits that put the captions on `track` (made on top if it isn't there). With `replace`, the text
 * already on that track is removed first. Caption ids are cap1, cap2... (skipping ids in use).
 */
export function captionOps(tl: Timeline, cues: Cue[], style: CaptionStyle, opts: { track?: string; replace?: boolean } = {}): Op[] {
  const track = opts.track ?? "captions";
  const ops: Op[] = [];
  const existing = [...walkTracks(tl.tracks)].find((t) => t.id === track);
  if (!existing) ops.push({ op: "addTrack", id: track, name: "Captions" });
  else if (opts.replace) for (const it of existing.items as Item[]) ops.push({ op: "remove", id: it.id });
  const used = new Set<string>([...walkItems(tl.tracks)].map(({ item }) => item.id));
  for (const t of walkTracks(tl.tracks)) used.add(t.id);
  for (const m of tl.media) used.add(m.id);
  if (existing && opts.replace) for (const it of existing.items) used.delete(it.id); // their ids are free again
  let n = 0;
  const nextId = () => {
    let id: string;
    do id = `cap${++n}`;
    while (used.has(id));
    used.add(id);
    return id;
  };
  for (const c of cues)
    ops.push({
      op: "add",
      track,
      item: {
        kind: "text",
        id: nextId(),
        start: c.start,
        end: c.end,
        content: c.text,
        size: style.size,
        weight: style.weight,
        color: style.color,
        ...(style.outline ? { outline: style.outline } : {}),
        ...(style.font ? { font: style.font } : {}),
        ...(style.y ? { y: style.y } : {}),
      },
    });
  return ops;
}
