// The timeline model: the single source of truth for an edit.
// `timeline.tsx` is its text form (see parse.ts / print.ts); everything else reads and writes this model.
import { z } from "zod";

// ---------- types ----------

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** Placement on the canvas. x/y are pixels from the canvas centre, rotation in degrees, opacity 0..1. */
export type Transform = { x?: number; y?: number; scale?: number; rotation?: number; opacity?: number };

export type MediaKind = "video" | "image" | "audio";
export type Media = { id: string; kind: MediaKind; file: string; duration?: number; width?: number; height?: number; fps?: number };

/** Times are seconds on the timeline. `sourceStart` is where playback starts inside the media (default 0). */
export type Clip = Transform & { kind: "clip"; id: string; media: string; start: number; end: number; sourceStart?: number; volume?: number };
export type Text = Transform & {
  kind: "text"; id: string; start: number; end: number; content: string;
  font?: string; size?: number; weight?: number; color?: string; outline?: string; align?: "left" | "center" | "right";
};
export type Graphic = Transform & { kind: "graphic"; id: string; template: string; start: number; end: number; props?: { [key: string]: Json } };
export type Audio = { kind: "audio"; id: string; media: string; start: number; end: number; sourceStart?: number; gain?: number };
/** A group that moves as one. Times of everything inside count from the nest's own start. */
export type Nest = Transform & { kind: "nest"; id: string; start: number; end: number; tracks: Track[] };

export type Item = Clip | Text | Graphic | Audio | Nest;
export type ItemKind = Item["kind"];

/** Tracks draw in order: a later track draws on top of an earlier one. */
export type Track = { id: string; name?: string; muted?: boolean; hidden?: boolean; items: Item[] };

export type Timeline = { fps: number; width: number; height: number; background?: string; media: Media[]; tracks: Track[] };

// ---------- attribute schemas, one per element ----------

export const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const id = z.string().regex(ID_PATTERN, "ids start with a letter, then letters, digits, _ or - (at most 64)");
const seconds = z.number().finite().nonnegative();
/** CSS colour names (the compositor is a browser, so they render exactly as written). */
export const COLOR_NAMES: ReadonlySet<string> = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato transparent turquoise violet wheat white whitesmoke yellow yellowgreen".split(" "),
);
const color = z
  .string()
  .refine(
    (s) => /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s) || COLOR_NAMES.has(s),
    "colours are hex (#fff, #ffffff, #ffffffaa) or a CSS colour name (white, tomato)",
  );
const transform = {
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  scale: z.number().positive().max(100).optional(),
  rotation: z.number().finite().optional(),
  opacity: z.number().min(0).max(1).optional(),
};
export const JsonSchema: z.ZodType<Json> = z.lazy(() =>
  z.union([z.string(), z.number().finite(), z.boolean(), z.null(), z.array(JsonSchema), z.record(z.string(), JsonSchema)]),
);

/** What each element in timeline.tsx may carry as attributes (children are separate). */
export const ATTRS = {
  Timeline: z
    .object({
      fps: z.number().int().min(1).max(120),
      width: z.number().int().min(16).max(8192),
      height: z.number().int().min(16).max(8192),
      background: color.optional(),
    })
    .strict(),
  Media: z
    .object({
      id,
      kind: z.enum(["video", "image", "audio"]),
      file: z.string().min(1),
      duration: z.number().positive().optional(),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
      fps: z.number().positive().optional(),
    })
    .strict(),
  Track: z
    .object({ id, name: z.string().min(1).max(60).optional(), muted: z.boolean().optional(), hidden: z.boolean().optional() })
    .strict(),
  Clip: z
    .object({
      id,
      media: id,
      start: seconds,
      end: seconds,
      sourceStart: seconds.optional(),
      volume: z.number().min(0).max(4).optional(),
      ...transform,
    })
    .strict(),
  Text: z
    .object({
      id,
      start: seconds,
      end: seconds,
      font: z.string().min(1).optional(),
      size: z.number().positive().max(2000).optional(),
      weight: z.number().int().min(100).max(1000).optional(),
      color: color.optional(),
      /** A ring of this colour around the letters, so they read over any picture. */
      outline: color.optional(),
      align: z.enum(["left", "center", "right"]).optional(),
      ...transform,
    })
    .strict(),
  Graphic: z
    .object({
      id,
      template: z.string().regex(/^[a-z][a-z0-9-]*$/, "template names are lowercase words joined by -"),
      start: seconds,
      end: seconds,
      props: z.record(z.string(), JsonSchema).optional(),
      ...transform,
    })
    .strict(),
  Audio: z
    .object({
      id,
      media: id,
      start: seconds,
      end: seconds,
      sourceStart: seconds.optional(),
      gain: z.number().min(-60).max(24).optional(),
    })
    .strict(),
  Nest: z.object({ id, start: seconds, end: seconds, ...transform }).strict(),
} as const;

export type ElementName = keyof typeof ATTRS;
export const ELEMENTS = Object.keys(ATTRS) as ElementName[];

/** Which elements may appear inside which; "text" means words, not elements. */
export const CHILDREN: Record<ElementName, readonly ElementName[] | "text"> = {
  Timeline: ["Media", "Track"],
  Track: ["Clip", "Text", "Graphic", "Audio", "Nest"],
  Nest: ["Track"],
  Text: "text",
  Media: [],
  Clip: [],
  Graphic: [],
  Audio: [],
};

export const ITEM_ELEMENT: Record<ItemKind, ElementName> = {
  clip: "Clip",
  text: "Text",
  graphic: "Graphic",
  audio: "Audio",
  nest: "Nest",
};
export const ELEMENT_KIND: Partial<Record<ElementName, ItemKind>> = {
  Clip: "clip",
  Text: "text",
  Graphic: "graphic",
  Audio: "audio",
  Nest: "nest",
};

/** Canonical attribute order when printing. Every attribute of every element is listed. */
const T = ["x", "y", "scale", "rotation", "opacity"] as const;
export const ATTR_ORDER: Record<ElementName, readonly string[]> = {
  Timeline: ["fps", "width", "height", "background"],
  Media: ["id", "kind", "file", "duration", "width", "height", "fps"],
  Track: ["id", "name", "muted", "hidden"],
  Clip: ["id", "media", "start", "end", "sourceStart", "volume", ...T],
  Text: ["id", "start", "end", "font", "size", "weight", "color", "outline", "align", ...T],
  Graphic: ["id", "template", "start", "end", ...T, "props"],
  Audio: ["id", "media", "start", "end", "sourceStart", "gain"],
  Nest: ["id", "start", "end", ...T],
};

// ---------- whole-model schemas ----------

const clipSchema = z.object({ kind: z.literal("clip"), ...ATTRS.Clip.shape }).strict();
const textSchema = z
  .object({ kind: z.literal("text"), ...ATTRS.Text.shape, content: z.string().min(1, "a <Text> needs words between its tags") })
  .strict();
const graphicSchema = z.object({ kind: z.literal("graphic"), ...ATTRS.Graphic.shape }).strict();
const audioSchema = z.object({ kind: z.literal("audio"), ...ATTRS.Audio.shape }).strict();
const nestSchema = z
  .object({ kind: z.literal("nest"), ...ATTRS.Nest.shape, tracks: z.array(z.lazy(() => TrackSchema)) })
  .strict();

export const ITEM_SCHEMAS = {
  clip: clipSchema,
  text: textSchema,
  graphic: graphicSchema,
  audio: audioSchema,
  nest: nestSchema,
} as const;
export const ItemSchema = z.discriminatedUnion("kind", [clipSchema, textSchema, graphicSchema, audioSchema, nestSchema]);
export const TrackSchema: z.ZodType<Track> = z.object({ ...ATTRS.Track.shape, items: z.array(ItemSchema) }).strict();
export const MediaSchema = ATTRS.Media;
export const TimelineSchema: z.ZodType<Timeline> = z
  .object({ ...ATTRS.Timeline.shape, media: z.array(MediaSchema), tracks: z.array(TrackSchema) })
  .strict();

/** Fields an edit may set on each kind of thing (everything but its identity and its children). */
export const EDITABLE: Record<ItemKind | "track" | "media" | "timeline", readonly string[]> = {
  clip: Object.keys(ATTRS.Clip.shape).filter((k) => k !== "id"),
  text: [...Object.keys(ATTRS.Text.shape).filter((k) => k !== "id"), "content"],
  graphic: Object.keys(ATTRS.Graphic.shape).filter((k) => k !== "id"),
  audio: Object.keys(ATTRS.Audio.shape).filter((k) => k !== "id"),
  nest: Object.keys(ATTRS.Nest.shape).filter((k) => k !== "id"),
  track: Object.keys(ATTRS.Track.shape).filter((k) => k !== "id"),
  media: Object.keys(ATTRS.Media.shape).filter((k) => k !== "id"),
  timeline: Object.keys(ATTRS.Timeline.shape),
};

// ---------- helpers ----------

/** Canonical order: items in each track sorted by start (stable), recursively. Tracks and media keep their order. */
export function normalize(tl: Timeline): Timeline {
  const sortTracks = (tracks: Track[]): Track[] =>
    tracks.map((tr) => ({
      ...tr,
      items: tr.items
        .map((item, i) => ({ item, i }))
        .sort((a, b) => a.item.start - b.item.start || a.i - b.i)
        .map(({ item }) => (item.kind === "nest" ? { ...item, tracks: sortTracks(item.tracks) } : item)),
    }));
  return { ...tl, tracks: sortTracks(tl.tracks) };
}

/** Length of the edit in seconds: where the last top-level item ends. */
export const duration = (tl: Timeline): number =>
  tl.tracks.reduce((max, tr) => tr.items.reduce((m, it) => Math.max(m, it.end), max), 0);

/** Every item, including those inside nests, with the track that holds it. */
export function* walkItems(tracks: Track[]): Generator<{ item: Item; track: Track }> {
  for (const track of tracks)
    for (const item of track.items) {
      yield { item, track };
      if (item.kind === "nest") yield* walkItems(item.tracks);
    }
}

/** Every track, including tracks inside nests. */
export function* walkTracks(tracks: Track[]): Generator<Track> {
  for (const track of tracks) {
    yield track;
    for (const item of track.items) if (item.kind === "nest") yield* walkTracks(item.tracks);
  }
}
