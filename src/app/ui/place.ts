// Where media goes when it's put in the edit from the media list. No page code here, so the tests can
// use it in Node.
import type { Timeline } from "../../timeline/model.ts";

type Op = Record<string, unknown> & { op: string };

/** Where a new clip of this media goes: a track that already holds that kind, at the playhead (or after what's there). */
export function placeMedia(tl: Timeline, mediaId: string, at: number): Op[] {
  const m = tl.media.find((x) => x.id === mediaId);
  if (!m) return [];
  const sound = m.kind === "audio";
  const kind = sound ? "audio" : "clip";
  const length = m.kind === "image" ? 5 : (m.duration ?? 5);
  const fits = (t: Timeline["tracks"][number]) => t.items.some((i) => i.kind === kind) || t.id === (sound ? "audio" : "video") || t.name?.toLowerCase() === (sound ? "audio" : "video");
  const track = tl.tracks.find(fits) ?? tl.tracks.find((t) => !t.items.length);
  const ops: Op[] = [];
  let trackId = track?.id;
  if (!trackId) {
    trackId = sound ? "audio" : "video";
    for (let n = 2; tl.tracks.some((t) => t.id === trackId); n++) trackId = `${sound ? "audio" : "video"}${n}`;
    ops.push({ op: "addTrack", id: trackId, ...(sound ? { index: 0 } : {}) });
  }
  // on whole frames: the start on the nearest, the end on the last whole frame of the file
  const frame = (t: number, how: (x: number) => number) => Number((how(t * tl.fps - 1e-6) / tl.fps).toFixed(6));
  let start = frame(at, Math.round);
  const items = track?.items ?? [];
  const overlaps = items.some((i) => i.start < start + length - 1e-6 && i.end > start + 1e-6);
  if (overlaps) start = Math.max(...items.map((i) => i.end));
  const end = Math.max(frame(start + length + 1e-6, Math.floor), start + 1 / tl.fps);
  ops.push({ op: "add", track: trackId, item: { kind, media: m.id, start, end: Number(end.toFixed(6)) } });
  return ops;
}
