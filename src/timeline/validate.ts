// Rules the schema alone can't express: unique ids, timing, overlaps, media references.
import type { Item, Media, Timeline, Track } from "./model.ts";
import { closest, secs, type Problem } from "./problems.ts";

const EPS = 1e-6;

export function validateTimeline(tl: Timeline): Problem[] {
  const problems: Problem[] = [];
  const error = (message: string, ids: string[], fix?: string) =>
    problems.push({ severity: "error", message, ids, ...(fix ? { fix } : {}) });
  const warn = (message: string, ids: string[], fix?: string) =>
    problems.push({ severity: "warning", message, ids, ...(fix ? { fix } : {}) });

  // one namespace for every id, so "c3" always means one thing
  const owner = new Map<string, string>();
  const claim = (id: string, what: string) => {
    const prev = owner.get(id);
    if (prev) error(`the id ${id} is used twice (a ${prev} and a ${what})`, [id], `give the ${what} another id`);
    else owner.set(id, what);
  };

  const media = new Map<string, Media>();
  for (const m of tl.media) {
    claim(m.id, "media");
    media.set(m.id, m);
  }
  const used = new Set<string>();

  const checkMedia = (it: Extract<Item, { media: string }>) => {
    used.add(it.media);
    const m = media.get(it.media);
    if (!m) {
      const s = closest(it.media, [...media.keys()]);
      error(`${it.id} uses media ${it.media}, which the timeline doesn't list`, [it.id], s ? `did you mean ${s}?` : `add <Media id="${it.media}" kind="…" file="…" />`);
      return;
    }
    if (it.kind === "clip" && m.kind === "audio")
      error(`${it.id} is a <Clip> but ${m.id} is audio`, [it.id], "use <Audio> for sound");
    if (it.kind === "audio" && m.kind === "image")
      error(`${it.id} is <Audio> but ${m.id} is an image, which has no sound`, [it.id], "use a video or audio file");
    if (m.duration !== undefined && m.kind !== "image") {
      const from = it.sourceStart ?? 0;
      const need = from + (it.end - it.start);
      if (need > m.duration + EPS)
        error(
          `${it.id} plays ${secs(it.end - it.start)} of ${m.id} from ${secs(from)}, but ${m.id} is only ${secs(m.duration)} long`,
          [it.id],
          from >= m.duration
            ? `set sourceStart below ${secs(m.duration)}`
            : `end it at ${secs(it.start + m.duration - from)} or start earlier in the source`,
        );
    }
  };

  /** `span` is the length of the nest the tracks sit in (undefined at the top level). */
  const walk = (tracks: Track[], span: number | undefined, nestId?: string) => {
    for (const tr of tracks) {
      claim(tr.id, "track");
      const sorted = [...tr.items].sort((a, b) => a.start - b.start);
      let latest: Item | undefined; // the item reaching furthest so far
      for (const it of sorted) {
        claim(it.id, it.kind);
        if (!(it.end > it.start + EPS))
          error(`${it.id} ends at ${secs(it.end)}, which isn't after its start (${secs(it.start)})`, [it.id], "make end greater than start");
        if (span !== undefined && it.end > span + EPS)
          error(
            `${it.id} ends at ${secs(it.end)}, past the end of nest ${nestId} (${secs(span)} long; times in a nest count from its start)`,
            [it.id],
            `end it by ${secs(span)}, or lengthen ${nestId}`,
          );
        if (latest && it.start < latest.end - EPS)
          error(
            `${it.id} (from ${secs(it.start)}) overlaps ${latest.id} (until ${secs(latest.end)}) on track ${tr.id}`,
            [it.id, latest.id],
            `start ${it.id} at ${secs(latest.end)}, or put one of them on another track`,
          );
        if (it.kind === "clip" || it.kind === "audio") checkMedia(it);
        if (it.kind === "nest") {
          if (!it.tracks.length) warn(`nest ${it.id} is empty`, [it.id], "add a track with items to it, or remove it");
          walk(it.tracks, it.end - it.start, it.id);
        }
        if (!latest || it.end > latest.end) latest = it;
      }
    }
  };
  walk(tl.tracks, undefined);

  for (const m of tl.media)
    if (!used.has(m.id)) warn(`media ${m.id} (${m.file}) isn't used`, [m.id], "use it in a <Clip> or <Audio>, or remove it");
  return problems;
}
