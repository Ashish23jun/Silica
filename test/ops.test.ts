// Structured edits: each batch applies completely or not at all.
import { describe, expect, it } from "vitest";
import { applyOps, describeChange, diffTimelines, parseTimeline, type Timeline } from "../src/timeline/index.ts";
import { SAMPLE } from "./helpers.ts";

const sample = (): Timeline => {
  const r = parseTimeline(SAMPLE);
  if (!r.ok) throw new Error("sample doesn't parse");
  return r.timeline;
};
const ok = (tl: Timeline, ops: unknown) => {
  const r = applyOps(tl, ops);
  if (!r.ok) throw new Error(r.problems.map((p) => p.message).join("\n"));
  return r;
};
const fails = (tl: Timeline, ops: unknown) => {
  const r = applyOps(tl, ops);
  expect(r.ok).toBe(false);
  return r.ok ? [] : r.problems.map((p) => `${p.message} ${p.fix ?? ""}`);
};
const item = (tl: Timeline, id: string) => {
  for (const t of tl.tracks) for (const i of t.items) if (i.id === id) return i;
  return undefined;
};

describe("ops", () => {
  it("add, with a fresh id and items kept in order", () => {
    const tl = sample();
    const r = ok(tl, [{ op: "add", track: "titles", item: { kind: "text", start: 4, end: 6, content: "More" } }]);
    expect(r.created).toEqual(["t2"]);
    expect(r.timeline.tracks[1]!.items.map((i) => i.id)).toEqual(["t1", "t2"]);
    expect(item(tl, "t2")).toBeUndefined(); // the input is never changed
  });

  it("update fields, including partial updates of a clip", () => {
    const r = ok(sample(), [
      { op: "update", id: "c2", set: { sourceStart: 2, opacity: 0.5 } },
      { op: "update", id: "t1", set: { content: "Hello" }, unset: ["color"] },
      { op: "update", id: "timeline", set: { fps: 30 } },
      { op: "update", id: "m1", set: { duration: 20 } },
      { op: "update", id: "titles", set: { name: "Titles" } },
    ]);
    expect(item(r.timeline, "c2")).toMatchObject({ sourceStart: 2, opacity: 0.5 });
    expect(item(r.timeline, "t1")).not.toHaveProperty("color");
    expect(r.timeline.fps).toBe(30);
    expect(describeChange(diffTimelines(sample(), r.timeline))).toBe(
      "changed timeline (fps), m1 (duration), titles (name), c2 (sourceStart, opacity), t1 (content, color)",
    );
  });

  it("refuse fields that don't exist, with a suggestion", () => {
    expect(fails(sample(), [{ op: "update", id: "c1", set: { opacty: 1 } }]).join()).toMatch(/opacity/);
    expect(fails(sample(), [{ op: "update", id: "c1", set: { kind: "text" } }]).join()).toMatch(/can't be changed/);
  });

  it("move in time and between tracks", () => {
    const r = ok(sample(), [
      { op: "addTrack", id: "broll" },
      { op: "move", id: "c2", track: "broll", start: 10 },
    ]);
    expect(r.timeline.tracks.map((t) => t.id)).toEqual(["video", "titles", "audio", "broll"]);
    expect(r.timeline.tracks[3]!.items[0]).toMatchObject({ id: "c2", start: 10, end: 14 });
  });

  it("are all or nothing: one bad op cancels the batch", () => {
    const tl = sample();
    const problems = fails(tl, [
      { op: "remove", id: "t1" },
      { op: "remove", id: "nope" },
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^op 2 \(remove\)/);
    expect(item(tl, "t1")).toBeDefined();
  });

  it("check the result as a whole", () => {
    expect(fails(sample(), [{ op: "move", id: "c2", start: 2 }]).join()).toMatch(/overlaps/);
    expect(fails(sample(), [{ op: "update", id: "c2", set: { sourceStart: 9 } }]).join()).toMatch(/only 12s/);
  });

  it("protect media and tracks still in use", () => {
    expect(fails(sample(), [{ op: "removeMedia", id: "m1" }]).join()).toMatch(/c1/);
    expect(fails(sample(), [{ op: "removeTrack", id: "video" }]).length).toBe(1);
    const r = ok(sample(), [{ op: "removeTrack", id: "video", force: true }]);
    expect(r.timeline.tracks.map((t) => t.id)).toEqual(["titles", "audio"]);
  });

  it("nest items, with times inside counted from the nest", () => {
    const r = ok(sample(), [
      { op: "add", track: "titles", item: { kind: "nest", id: "n1", start: 4, end: 8 } },
      { op: "addTrack", id: "inner", in: "n1" },
      { op: "add", track: "inner", item: { kind: "text", start: 0, end: 4, content: "Inside" } },
    ]);
    expect(r.created).toEqual(["n1", "inner", "t2"]);
    expect(fails(r.timeline, [{ op: "update", id: "t2", set: { end: 5 } }]).length).toBe(1);
    expect(fails(r.timeline, [{ op: "move", id: "n1", track: "inner" }]).join()).toMatch(/own tracks/);
  });

  it("refuse malformed ops", () => {
    expect(fails(sample(), []).join()).toMatch(/at least one/);
    expect(fails(sample(), [{ op: "explode" }]).length).toBeGreaterThan(0);
  });
});
