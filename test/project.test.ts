// Projects on disk: revisions, the working copy, undo, and the CLI on top.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProject, listProjects, openProject, slugify } from "../src/project/project.ts";
import { SAMPLE } from "./helpers.ts";

let lib: string;
beforeEach(() => {
  lib = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-"));
});
afterEach(() => {
  fs.rmSync(lib, { recursive: true, force: true });
});

describe("projects", () => {
  it("are created with an empty first revision", () => {
    const p = createProject(lib, "Launch Teaser", { fps: 25 });
    expect(path.basename(p.dir)).toBe("launch-teaser.studio");
    expect(p.revision()).toBe(1);
    expect(p.read()).toMatchObject({ fps: 25, width: 1920, height: 1080, media: [] });
    expect(p.workingCopy()).toBe(p.source());
    expect(() => createProject(lib, "launch teaser")).toThrow(/already exists/);
  });

  it("are found by name, slug or path", () => {
    const p = createProject(lib, "Ünïcode Trip!");
    expect(slugify("Ünïcode Trip!")).toBe("unicode-trip");
    for (const ref of ["Ünïcode Trip!", "unicode-trip", p.dir]) expect(openProject(ref, lib).dir).toBe(p.dir);
    expect(() => openProject("nope", lib)).toThrow(/no project/);
    expect(listProjects(lib).map((x) => x.name)).toEqual(["Ünïcode Trip!"]);
  });

  it("keep every applied change as a revision, and skip no-op changes", () => {
    const p = createProject(lib, "demo");
    const a = p.applySource(SAMPLE);
    expect(a).toMatchObject({ ok: true, changed: true, rev: 2 });
    expect(p.applySource(SAMPLE)).toMatchObject({ ok: true, changed: false, rev: 2 });
    const b = p.applyOps([{ op: "update", id: "t1", set: { content: "Hi" } }], "agent");
    expect(b).toMatchObject({ ok: true, rev: 3, summary: "changed t1 (content)" });
    expect(p.history().map((h) => [h.rev, h.by])).toEqual([
      [1, "create"],
      [2, "you"],
      [3, "agent"],
    ]);
    expect(p.read(2).tracks[1]!.items[0]).toMatchObject({ content: "Launch day" });
  });

  it("never take a broken change, and leave the working copy for fixing", () => {
    const p = createProject(lib, "demo");
    p.applySource(SAMPLE);
    const broken = SAMPLE.replace('media="m1" start={0}', 'media="m9" start={0}');
    fs.writeFileSync(p.timelinePath, broken);
    const r = p.applySource();
    expect(r.ok).toBe(false);
    expect(p.revision()).toBe(2);
    expect(p.workingCopy()).toBe(broken);
  });

  it("undo as a new revision, which can itself be undone", () => {
    const p = createProject(lib, "demo");
    p.applySource(SAMPLE);
    p.applyOps([{ op: "remove", id: "t1" }]);
    const u = p.undo();
    expect(u).toMatchObject({ ok: true, rev: 4, restored: 2 });
    expect(p.read().tracks[1]!.items).toHaveLength(1);
    expect(p.undo(3)).toMatchObject({ ok: true, rev: 5 });
    expect(p.read().tracks[1]!.items).toHaveLength(0);
    expect(p.undo(5).ok).toBe(false);
    expect(p.history()).toHaveLength(5);
  });

  it("wait for a change in progress, and clear a lock left by a crash", () => {
    const p = createProject(lib, "demo");
    const lock = path.join(p.dir, ".lock");
    fs.writeFileSync(lock, "99999");
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    expect(p.applySource(SAMPLE).ok).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });
});

// each command is its own Node process, and these run alongside the Chrome tests, so allow time
describe("the studio command", { timeout: 30_000 }, () => {
  const studio = (args: string[], input?: string) => {
    const r = spawnSync(path.resolve("bin/studio"), [...args, "--root", lib], { input, encoding: "utf8" });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  it("creates, applies, edits, undoes and reports", () => {
    expect(studio(["project", "create", "My Edit"]).code).toBe(0);
    expect(studio(["source", "apply", "my-edit", "-"], SAMPLE)).toMatchObject({ code: 0 });
    const edit = studio(["edit", "my-edit", "-"], JSON.stringify({ op: "update", id: "c1", set: { end: 3 } }));
    expect(edit).toMatchObject({ code: 0 });
    expect(edit.out).toMatch(/revision 3: changed c1 \(end\)/);
    expect(studio(["undo", "my-edit"]).out).toMatch(/revision 4: back to revision 2/);
    expect(studio(["verify", "my-edit"]).code).toBe(0);
    expect(studio(["source", "print", "my-edit"]).out).toContain('<Clip id="c1" media="m1" start={0} end={4} />');
    const history = JSON.parse(studio(["history", "my-edit", "--json"]).out) as unknown[];
    expect(history).toHaveLength(4);
  });

  it("exits 1 on problems and 2 on misuse", () => {
    studio(["project", "create", "x"]);
    const bad = studio(["source", "check", "x", "-"], "<Timeline fps={30} width={1} height={1} />");
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/width/);
    expect(studio(["frob"]).code).toBe(2);
    expect(studio(["edit", "x", "-"], "not json").code).toBe(2);
    expect(studio(["--help"]).out).toMatch(/Usage/);
  });
});
