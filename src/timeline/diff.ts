// What changed between two timelines, by id: for revision summaries and for telling the agent
// exactly what its edit did.
import { walkItems, walkTracks, type Timeline } from "./model.ts";

export type Change = { added: string[]; removed: string[]; changed: { id: string; fields: string[] }[] };

function entities(tl: Timeline | undefined): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  if (!tl) return out;
  const { media, tracks, ...settings } = tl;
  out.set("timeline", settings);
  for (const m of media) out.set(m.id, m);
  for (const { items, ...t } of walkTracks(tracks)) out.set(t.id, t);
  for (const { item, track } of walkItems(tracks)) {
    const { ...rest } = item as Record<string, unknown>;
    if (item.kind === "nest") delete rest.tracks;
    out.set(item.id, { ...rest, track: track.id });
  }
  return out;
}

export function diffTimelines(before: Timeline | undefined, after: Timeline): Change {
  const a = entities(before);
  const b = entities(after);
  const change: Change = { added: [], removed: [], changed: [] };
  for (const [id, x] of b) {
    const y = a.get(id);
    if (!y) {
      if (id !== "timeline") change.added.push(id);
      continue;
    }
    const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
    const fields = [...keys].filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]));
    if (fields.length) change.changed.push({ id, fields });
  }
  for (const id of a.keys()) if (!b.has(id)) change.removed.push(id);
  return change;
}

const list = (xs: string[], max = 8) => (xs.length > max ? `${xs.slice(0, max).join(", ")} +${xs.length - max} more` : xs.join(", "));

export function describeChange(c: Change): string {
  const parts: string[] = [];
  if (c.added.length) parts.push(`added ${list(c.added)}`);
  if (c.changed.length) parts.push(`changed ${list(c.changed.map((x) => `${x.id} (${x.fields.join(", ")})`), 6)}`);
  if (c.removed.length) parts.push(`removed ${list(c.removed)}`);
  return parts.join("; ") || "no changes";
}
