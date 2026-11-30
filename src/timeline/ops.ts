// Structured edits: the verbs the agent's tools use. A batch applies all-or-nothing: if any op or the
// result is invalid, nothing changes and every problem is reported.
import { z } from "zod";
import {
  EDITABLE,
  ITEM_SCHEMAS,
  MediaSchema,
  TimelineSchema,
  ATTRS,
  normalize,
  walkItems,
  walkTracks,
  type Item,
  type ItemKind,
  type Media,
  type Timeline,
  type Track,
} from "./model.ts";
import { closest, hasErrors, type Problem } from "./problems.ts";
import { validateTimeline } from "./validate.ts";

const fields = z.record(z.string(), z.unknown());
export const OpSchema = z.discriminatedUnion("op", [
  /** Add an item to a track. `item.kind` is clip | text | graphic | audio | nest; `item.id` is optional. */
  z.object({ op: z.literal("add"), track: z.string(), item: fields }).strict(),
  /** Change fields of an item, track, media, or the timeline itself (id "timeline"). */
  z.object({ op: z.literal("update"), id: z.string(), set: fields.optional(), unset: z.array(z.string()).optional() }).strict(),
  z.object({ op: z.literal("remove"), id: z.string() }).strict(),
  /** Move an item in time (keeping its length) and/or onto another track. */
  z.object({ op: z.literal("move"), id: z.string(), start: z.number().finite().nonnegative().optional(), track: z.string().optional() }).strict(),
  /** Add a track: at the top by default, or at `index` (0 = bottom); `in` puts it inside a nest. */
  z.object({ op: z.literal("addTrack"), id: z.string().optional(), name: z.string().optional(), in: z.string().optional(), index: z.number().int().nonnegative().optional() }).strict(),
  z.object({ op: z.literal("removeTrack"), id: z.string(), force: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("addMedia"), media: fields }).strict(),
  z.object({ op: z.literal("removeMedia"), id: z.string() }).strict(),
]);
export type Op = z.infer<typeof OpSchema>;

export type OpsResult =
  | { ok: true; timeline: Timeline; created: string[]; problems: Problem[] }
  | { ok: false; problems: Problem[] };

class OpError extends Error {
  ids: string[] | undefined;
  fix: string | undefined;
  constructor(message: string, opts: { ids?: string[]; fix?: string } = {}) {
    super(message);
    this.ids = opts.ids;
    this.fix = opts.fix;
  }
}

const PREFIX: Record<ItemKind | "track" | "media", string> = { clip: "c", text: "t", graphic: "g", audio: "a", nest: "n", track: "tr", media: "m" };

function allIds(tl: Timeline): Set<string> {
  const ids = new Set<string>(tl.media.map((m) => m.id));
  for (const tr of walkTracks(tl.tracks)) ids.add(tr.id);
  for (const { item } of walkItems(tl.tracks)) ids.add(item.id);
  return ids;
}

function nextId(tl: Timeline, prefix: string): string {
  const ids = allIds(tl);
  for (let n = 1; ; n++) if (!ids.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

function findItem(tracks: Track[], id: string): { track: Track; index: number; item: Item } | undefined {
  for (const track of tracks) {
    const index = track.items.findIndex((it) => it.id === id);
    if (index >= 0) return { track, index, item: track.items[index]! };
    for (const it of track.items) if (it.kind === "nest") {
      const found = findItem(it.tracks, id);
      if (found) return found;
    }
  }
  return undefined;
}

function findTrack(tracks: Track[], id: string): { list: Track[]; index: number; track: Track } | undefined {
  const index = tracks.findIndex((t) => t.id === id);
  if (index >= 0) return { list: tracks, index, track: tracks[index]! };
  for (const t of tracks) for (const it of t.items) if (it.kind === "nest") {
    const found = findTrack(it.tracks, id);
    if (found) return found;
  }
  return undefined;
}

const trackList = (tl: Timeline) => [...walkTracks(tl.tracks)].map((t) => t.id).join(", ") || "none";

/** Problems from a zod check of one thing, named by its id. */
function check(schema: z.ZodType, value: unknown, label: string): void {
  const r = schema.safeParse(value);
  if (r.success) return;
  const issue = r.error.issues[0]!;
  const key = String(issue.path[0] ?? "");
  if (issue.code === "unrecognized_keys") throw new OpError(`${label} has no field ${issue.keys.join(", ")}`, { ids: [label] });
  throw new OpError(key ? `${label} ${key}: ${issue.message}` : `${label}: ${issue.message}`, { ids: [label] });
}

function ensureFields(keys: string[], allowed: readonly string[], label: string) {
  for (const k of keys) {
    if (allowed.includes(k)) continue;
    if (k === "id" || k === "kind") throw new OpError(`${label}: ${k} can't be changed`, { fix: k === "kind" ? "remove it and add a new item" : undefined });
    const s = closest(k, allowed);
    throw new OpError(`${label} has no field ${k}`, { ids: [label], fix: s ? `did you mean ${s}?` : `fields: ${allowed.join(", ")}` });
  }
}

function applyOne(tl: Timeline, op: Op, created: string[]): void {
  switch (op.op) {
    case "add": {
      const dest = findTrack(tl.tracks, op.track);
      if (!dest) throw new OpError(`there's no track ${op.track}`, { fix: `tracks: ${trackList(tl)}` });
      const kind = op.item.kind as ItemKind;
      if (!(kind in ITEM_SCHEMAS)) throw new OpError(`item.kind must be one of: ${Object.keys(ITEM_SCHEMAS).join(", ")}`);
      const { kind: _k, id: givenId, ...rest } = op.item;
      ensureFields(Object.keys(rest), EDITABLE[kind], `new ${kind}`);
      const id = givenId === undefined ? nextId(tl, PREFIX[kind]) : String(givenId);
      if (allIds(tl).has(id)) throw new OpError(`the id ${id} is taken`, { ids: [id], fix: "leave id out to get a fresh one" });
      const item = { kind, id, ...rest, ...(kind === "nest" ? { tracks: [] } : {}) };
      check(ITEM_SCHEMAS[kind], item, id);
      dest.track.items.push(item as Item);
      created.push(id);
      return;
    }
    case "update": {
      const set = op.set ?? {};
      const unset = op.unset ?? [];
      if (!Object.keys(set).length && !unset.length) throw new OpError(`nothing to change on ${op.id}`, { fix: "give set and/or unset" });
      let target: Record<string, unknown>;
      let schema: z.ZodType;
      let allowed: readonly string[];
      if (op.id === "timeline") [target, schema, allowed] = [tl as unknown as Record<string, unknown>, ATTRS.Timeline, EDITABLE.timeline];
      else {
        const item = findItem(tl.tracks, op.id)?.item;
        const track = item ? undefined : findTrack(tl.tracks, op.id)?.track;
        const media = item || track ? undefined : tl.media.find((m) => m.id === op.id);
        if (item) [target, schema, allowed] = [item as Record<string, unknown>, ITEM_SCHEMAS[item.kind], EDITABLE[item.kind]];
        else if (track) [target, schema, allowed] = [track as unknown as Record<string, unknown>, ATTRS.Track, EDITABLE.track];
        else if (media) [target, schema, allowed] = [media as unknown as Record<string, unknown>, MediaSchema, EDITABLE.media];
        else throw new OpError(`there's no item, track or media ${op.id}`, { fix: closestIdFix(tl, op.id) });
      }
      ensureFields([...Object.keys(set), ...unset], allowed, op.id);
      for (const [k, v] of Object.entries(set)) target[k] = v;
      for (const k of unset) delete target[k];
      // check the thing itself; its children (items, tracks, media) are checked with the whole timeline
      // (a clip's media is its reference, so only the timeline's media list counts as children)
      const plain = { ...target };
      delete plain.items;
      delete plain.tracks;
      if (op.id === "timeline") delete plain.media;
      check(schema, target.kind === "nest" ? { ...plain, tracks: [] } : plain, op.id);
      return;
    }
    case "remove": {
      const found = findItem(tl.tracks, op.id);
      if (found) {
        found.track.items.splice(found.index, 1);
        return;
      }
      if (findTrack(tl.tracks, op.id)) throw new OpError(`${op.id} is a track`, { fix: "use removeTrack" });
      if (tl.media.some((m) => m.id === op.id)) throw new OpError(`${op.id} is media`, { fix: "use removeMedia" });
      throw new OpError(`there's no item ${op.id}`, { fix: closestIdFix(tl, op.id) });
    }
    case "move": {
      const found = findItem(tl.tracks, op.id);
      if (!found) throw new OpError(`there's no item ${op.id}`, { fix: closestIdFix(tl, op.id) });
      if (op.start === undefined && op.track === undefined) throw new OpError(`move needs start and/or track`);
      const { item } = found;
      if (op.start !== undefined) {
        const length = item.end - item.start;
        item.start = op.start;
        item.end = Number((op.start + length).toFixed(6));
      }
      if (op.track !== undefined && op.track !== found.track.id) {
        const dest = findTrack(tl.tracks, op.track);
        if (!dest) throw new OpError(`there's no track ${op.track}`, { fix: `tracks: ${trackList(tl)}` });
        if (item.kind === "nest" && [...walkTracks(item.tracks)].some((t) => t.id === op.track))
          throw new OpError(`can't move ${op.id} into one of its own tracks`);
        found.track.items.splice(found.index, 1);
        dest.track.items.push(item);
      }
      return;
    }
    case "addTrack": {
      const id = op.id ?? nextId(tl, PREFIX.track);
      if (allIds(tl).has(id)) throw new OpError(`the id ${id} is taken`, { ids: [id], fix: "leave id out to get a fresh one" });
      let list = tl.tracks;
      if (op.in !== undefined) {
        const nest = findItem(tl.tracks, op.in)?.item;
        if (!nest || nest.kind !== "nest") throw new OpError(`${op.in} isn't a nest`, { fix: "in must be the id of a nest item" });
        list = nest.tracks;
      }
      const track: Track = { id, ...(op.name ? { name: op.name } : {}), items: [] };
      check(ATTRS.Track, { id, ...(op.name ? { name: op.name } : {}) }, id);
      list.splice(Math.min(op.index ?? list.length, list.length), 0, track);
      created.push(id);
      return;
    }
    case "removeTrack": {
      const found = findTrack(tl.tracks, op.id);
      if (!found) throw new OpError(`there's no track ${op.id}`, { fix: `tracks: ${trackList(tl)}` });
      if (found.track.items.length && !op.force)
        throw new OpError(`track ${op.id} still holds ${found.track.items.length} item(s)`, { ids: [op.id], fix: "remove or move them first, or pass force: true" });
      found.list.splice(found.index, 1);
      return;
    }
    case "addMedia": {
      const id = op.media.id === undefined ? nextId(tl, PREFIX.media) : String(op.media.id);
      if (allIds(tl).has(id)) throw new OpError(`the id ${id} is taken`, { ids: [id] });
      const media = { ...op.media, id };
      check(MediaSchema, media, id);
      tl.media.push(media as Media);
      created.push(id);
      return;
    }
    case "removeMedia": {
      const index = tl.media.findIndex((m) => m.id === op.id);
      if (index < 0) throw new OpError(`there's no media ${op.id}`, { fix: closestIdFix(tl, op.id) });
      const users = [...walkItems(tl.tracks)].filter(({ item }) => "media" in item && item.media === op.id).map(({ item }) => item.id);
      if (users.length) throw new OpError(`media ${op.id} is still used by ${users.join(", ")}`, { ids: users, fix: "remove those items first" });
      tl.media.splice(index, 1);
      return;
    }
  }
}

function closestIdFix(tl: Timeline, id: string): string | undefined {
  const s = closest(id, [...allIds(tl)]);
  return s ? `did you mean ${s}?` : undefined;
}

export function applyOps(input: Timeline, rawOps: unknown): OpsResult {
  const parsed = z.array(OpSchema).min(1, "give at least one op").safeParse(rawOps);
  if (!parsed.success)
    return {
      ok: false,
      problems: parsed.error.issues.map((i) => ({
        severity: "error" as const,
        message: `ops${i.path.map((p) => `[${String(p)}]`).join("")}: ${i.message}`,
      })),
    };
  const tl = structuredClone(input);
  const problems: Problem[] = [];
  const created: string[] = [];
  parsed.data.forEach((op, i) => {
    try {
      applyOne(tl, op, created);
    } catch (e) {
      if (!(e instanceof OpError)) throw e;
      problems.push({
        severity: "error",
        message: `op ${i + 1} (${op.op}): ${e.message}`,
        ...(e.ids ? { ids: e.ids } : {}),
        ...(e.fix ? { fix: e.fix } : {}),
      });
    }
  });
  if (hasErrors(problems)) return { ok: false, problems };

  const shaped = TimelineSchema.safeParse(tl);
  if (!shaped.success)
    return { ok: false, problems: shaped.error.issues.map((i) => ({ severity: "error", message: `${i.path.join(".")}: ${i.message}` })) };
  const out = normalize(shaped.data);
  const found = validateTimeline(out);
  if (hasErrors(found)) return { ok: false, problems: found };
  return { ok: true, timeline: out, created, problems: found };
}
