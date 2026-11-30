// Shared test helpers: a seeded random timeline generator and small builders.
import type { Item, Json, Media, Timeline, Track } from "../src/timeline/index.ts";

/** mulberry32: small, fast, deterministic. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)]!;
  const chance = (p = 0.5) => next() < p;
  /** A number with at most `places` decimals, never -0. */
  const num = (lo: number, hi: number, places = 3) => Math.round((lo + next() * (hi - lo)) * 10 ** places) / 10 ** places || 0;
  return { next, int, pick, chance, num };
}

const WORDS = [
  "Launch day",
  'He said "hi"',
  "two\nlines",
  "  padded  ",
  "{braces} and <tags>",
  "emoji 🎬 and ünïcödé",
  "tab\there",
  "back\\slash",
  "&amp; entities",
  "it's",
  "`ticks` ${not code}",
  "x",
];
const KEYS = ["title", "two words", "a-b", "_x", "9lives", "colour", "items", "π"];

/** A random timeline that passes the schema (it may not pass validation: overlaps etc. are fine here). */
export function randomTimeline(seed: number): Timeline {
  const r = rng(seed);
  let n = 0;
  const id = (p: string) => `${p}${++n}`;
  const json = (depth: number): Json => {
    const k = r.int(0, depth > 0 ? 6 : 4);
    if (k === 0) return r.pick(WORDS);
    if (k === 1) return r.num(-1000, 1000, r.int(0, 6));
    if (k === 2) return r.chance();
    if (k === 3) return null;
    if (k === 4) return r.int(-5, 5);
    if (k === 5) return Array.from({ length: r.int(0, 3) }, () => json(depth - 1));
    return Object.fromEntries(Array.from({ length: r.int(0, 3) }, () => [r.pick(KEYS), json(depth - 1)]));
  };
  const media: Media[] = Array.from({ length: r.int(0, 4) }, () => {
    const m: Media = { id: id("m"), kind: r.pick(["video", "image", "audio"] as const), file: `media/${r.pick(WORDS).replace(/\W+/g, "_")}.mp4` };
    if (r.chance()) m.duration = r.num(0.5, 600);
    if (r.chance(0.3)) m.width = r.int(16, 4096);
    if (r.chance(0.3)) m.height = r.int(16, 4096);
    if (r.chance(0.3)) m.fps = r.pick([23.976, 24, 25, 29.97, 30, 60]);
    return m;
  });
  const mediaId = () => (media.length ? r.pick(media).id : "m0");
  const transform = (o: Record<string, unknown>) => {
    if (r.chance(0.3)) o.x = r.num(-2000, 2000);
    if (r.chance(0.3)) o.y = r.num(-2000, 2000);
    if (r.chance(0.2)) o.scale = r.num(0.01, 10);
    if (r.chance(0.2)) o.rotation = r.num(-720, 720);
    if (r.chance(0.2)) o.opacity = r.num(0, 1, 2);
  };
  const item = (depth: number): Item => {
    const start = r.num(0, 120);
    const end = start + r.num(0.001, 30);
    const kind = r.pick(depth > 0 ? (["clip", "text", "graphic", "audio", "nest"] as const) : (["clip", "text", "graphic", "audio"] as const));
    const base = { start, end: Math.round(end * 1000) / 1000 };
    switch (kind) {
      case "clip": {
        const o: Record<string, unknown> = { kind, id: id("c"), media: mediaId(), ...base };
        if (r.chance(0.3)) o.sourceStart = r.num(0, 60);
        if (r.chance(0.2)) o.volume = r.num(0, 4, 2);
        transform(o);
        return o as Item;
      }
      case "text": {
        const o: Record<string, unknown> = { kind, id: id("t"), ...base, content: r.pick(WORDS) };
        if (r.chance(0.3)) o.font = r.pick(["Inter", "Noto Sans Devanagari", 'a "quoted" font']);
        if (r.chance(0.3)) o.size = r.num(1, 400, 1);
        if (r.chance(0.2)) o.weight = r.pick([100, 400, 700, 900]);
        if (r.chance(0.3)) o.color = r.pick(["#fff", "#ff8800", "#00000080", "white", "tomato"]);
        if (r.chance(0.2)) o.align = r.pick(["left", "center", "right"]);
        transform(o);
        return o as Item;
      }
      case "graphic": {
        const o: Record<string, unknown> = { kind, id: id("g"), template: r.pick(["lower-third", "counter", "x"]), ...base };
        if (r.chance(0.6)) o.props = Object.fromEntries(Array.from({ length: r.int(0, 4) }, () => [r.pick(KEYS), json(2)]));
        transform(o);
        return o as Item;
      }
      case "audio": {
        const o: Record<string, unknown> = { kind, id: id("a"), media: mediaId(), ...base };
        if (r.chance(0.3)) o.sourceStart = r.num(0, 60);
        if (r.chance(0.3)) o.gain = r.num(-60, 24, 1);
        return o as Item;
      }
      case "nest": {
        const o: Record<string, unknown> = { kind, id: id("n"), ...base, tracks: tracks(depth - 1, r.int(0, 2)) };
        transform(o);
        return o as Item;
      }
    }
  };
  const tracks = (depth: number, count: number): Track[] =>
    Array.from({ length: count }, () => {
      const t: Track = { id: id("tr"), items: Array.from({ length: r.int(0, 5) }, () => item(depth)) };
      if (r.chance(0.3)) t.name = r.pick(["Main", "B-roll", 'the "good" takes', "टाइटल"]);
      if (r.chance(0.2)) t.muted = r.chance();
      if (r.chance(0.2)) t.hidden = r.chance();
      return t;
    });
  const tl: Timeline = {
    fps: r.pick([24, 25, 30, 60]),
    width: r.pick([1920, 1080, 3840, 720]),
    height: r.pick([1080, 1920, 2160, 1280]),
    media,
    tracks: tracks(2, r.int(0, 4)),
  };
  if (r.chance(0.4)) tl.background = r.pick(["#000", "#101010", "black", "#11223344"]);
  return tl;
}

/** A small, valid timeline to edit in tests. */
export const SAMPLE = `<Timeline fps={25} width={1920} height={1080} background="#101010">
  <Media id="m1" kind="video" file="media/intro.mp4" duration={12} />
  <Media id="m2" kind="audio" file="media/music.mp3" duration={60} />
  <Track id="video">
    <Clip id="c1" media="m1" start={0} end={4} />
    <Clip id="c2" media="m1" start={4} end={8} sourceStart={6} />
  </Track>
  <Track id="titles">
    <Text id="t1" start={0.5} end={3} size={96} color="white">Launch day</Text>
  </Track>
  <Track id="audio">
    <Audio id="a1" media="m2" start={0} end={8} gain={0.6} />
  </Track>
</Timeline>
`;
