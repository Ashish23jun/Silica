// The plan step without a model: storyboard checks, versions and approval, the guides and the docs
// tool, filmstrips, the plan-mode tool set, and the CLI commands around them.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docs, LONG, loadGuides } from "../src/agent/guides.ts";
import { situation } from "../src/agent/prompt.ts";
import { callTool, PLAN_TOOLS, studioTools, Workspace, type StudioTool } from "../src/agent/tools.ts";
import { createProject, type Project } from "../src/project/project.ts";
import {
  approveStoryboard,
  checkStoryboard,
  printStoryboard,
  readStoryboard,
  saveStoryboard,
  type StoryboardDraft,
} from "../src/storyboard/storyboard.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

const plan = (): StoryboardDraft => ({
  brief: "a 6 second teaser",
  idea: { logline: "Blue becomes red.", feeling: "fast, bold" },
  length: 6,
  beats: [
    { id: "hook", name: "Hook", purpose: "grab attention", shots: [{ id: "s1", start: 0, end: 2, picture: "blue field", media: "media/blue.mp4", text: "Watch" }] },
    { id: "pay", name: "Payoff", purpose: "the change", shots: [{ id: "s2", start: 2, end: 6, picture: "red field", media: "media/red.mp4", from: 0.5 }] },
  ],
  cues: [{ at: 2, what: "cut on the beat" }],
});
const files = new Map([
  ["media/blue.mp4", { exists: true, duration: 3 }],
  ["media/red.mp4", { exists: true, duration: 4.5 }],
]);
const ctx = { fps: 30, info: (f: string) => files.get(f) ?? { exists: false }, itemIds: new Set(["c1"]) };
const msgs = (sb: StoryboardDraft) => checkStoryboard(sb, ctx).map((p) => `${p.severity}: ${p.message}`);

describe("storyboard checks", () => {
  it("passes a sound plan", () => {
    expect(msgs(plan())).toEqual([]);
  });

  it("finds broken ids and times", () => {
    const sb = plan();
    sb.beats[1]!.shots[0]!.id = "s1";
    sb.beats[0]!.shots[0]!.end = 0;
    expect(msgs(sb)).toEqual(expect.arrayContaining(["error: the id s1 is used twice", "error: shot s1 ends at 0s, not after its start (0s)"]));
  });

  it("warns about frames, gaps, length, text, footage and links", () => {
    const sb = plan();
    const [s1, s2] = [sb.beats[0]!.shots[0]!, sb.beats[1]!.shots[0]!];
    s1.end = 1.01;
    s1.text = "Far too many words to read in one second flat";
    s2.from = 1;
    s2.items = ["c1", "gone"];
    sb.beats[0]!.shots.push({ id: "s3", start: 6, end: 9, picture: "nothing", media: "media/none.mp4" });
    expect(msgs(sb)).toEqual([
      "warning: shot s1 has an edge at 1.01s, between frames at 30 fps",
      "warning: shot s1 has more on-screen text than can be read in 1.01s",
      "warning: shot s3 uses media/none.mp4, which isn't in the project",
      "warning: shot s2 needs media/red.mp4 up to 5s, but it's 4.5s long",
      "warning: shot s2 links to gone, which isn't in the timeline",
      "warning: nothing is planned from 1.01s to 2s",
      "warning: the shots run 9s, but the target length is 6s",
    ]);
  });
});

describe("storyboard versions and approval", () => {
  let lib: string;
  let p: Project;
  beforeAll(() => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), "studio-plan-"));
    p = createProject(lib, "Plan test", { fps: 30, width: 320, height: 180 });
  });
  afterAll(() => fs.rmSync(lib, { recursive: true, force: true }));

  it("keeps every version, and approval survives only link changes", () => {
    expect(readStoryboard(p)).toBeUndefined();
    expect(() => approveStoryboard(p)).toThrow(/no storyboard yet/);
    expect(saveStoryboard(p, plan())).toEqual({ version: 1, status: "draft", changed: true });
    expect(saveStoryboard(p, plan())).toEqual({ version: 1, status: "draft", changed: false });
    expect(approveStoryboard(p).status).toBe("approved");

    const linked = plan();
    linked.beats[0]!.shots[0]!.items = ["c1"];
    expect(saveStoryboard(p, linked)).toEqual({ version: 2, status: "approved", changed: true });

    const changed = structuredClone(linked);
    changed.length = 7;
    const r = saveStoryboard(p, changed);
    expect(r).toMatchObject({ version: 3, status: "draft", changed: true });
    expect(r.note).toMatch(/draft again/);
    expect(fs.readdirSync(path.join(p.dir, "storyboard-history"))).toEqual(["0001.json", "0002.json", "0003.json"]);
  });

  it("prints the plan with what's built", () => {
    const text = printStoryboard(readStoryboard(p)!, { fps: 30, width: 320, height: 180, media: [], tracks: [{ id: "v", items: [{ kind: "text", id: "c1", start: 0, end: 2, content: "x" }] }] });
    expect(text).toMatch(/^Storyboard v3 \(draft\): target 7s, planned 6s, 2 beat\(s\), 2 shot\(s\)/);
    expect(text).toContain("1. Hook [hook] 0s-2s: grab attention");
    expect(text).toContain("s1  0s-2s  blue field  (media/blue.mp4)  [built: c1]");
    expect(text).toContain("s2  2s-6s  red field  (media/red.mp4 from 0.5s)  [not built]");
    expect(text).toContain('text: "Watch"');
    expect(text).toContain("2s  cut on the beat");
  });
});

describe("guides and the docs tool", () => {
  const guides = loadGuides();

  it("has our guides, each with a title, a summary and sections", () => {
    expect(guides.map((g) => g.topic)).toEqual(["captions", "direction", "editing", "formats", "graphics", "rulebook", "sound", "storyboard", "text"]);
    for (const g of guides) {
      expect(g.title, g.topic).not.toBe(g.topic);
      expect(g.summary.length, g.topic).toBeGreaterThan(40);
      expect(g.sections.length, g.topic).toBeGreaterThanOrEqual(3);
    }
  });

  it("lists the guides, and what has none yet", () => {
    const r = docs({}, guides);
    expect(r.text).toContain("- rulebook: The rules every Studio edit follows");
    expect(r.text).toMatch(/Not in the engine yet, so no guides: custom graphics/);
  });

  it("gives short guides whole and long ones as sections first", () => {
    const short = guides.find((g) => g.body.length <= LONG)!;
    expect(docs({ topic: short.topic }, guides).text).toBe(`# ${short.title}\n\n${short.body}`);
    const long = guides.find((g) => g.body.length > LONG)!;
    const listed = docs({ topic: long.topic }, guides).text;
    expect(listed).toContain("Sections (ask for the ones you need");
    expect(listed).toContain(`1. ${long.sections[0]!.name} (`);
    expect(docs({ topic: long.topic, full: true }, guides).text).toContain(long.sections.at(-1)!.text);
  });

  it("gives sections by name, part of a name, or number", () => {
    const r = docs({ topic: "storyboard", sections: ["timing", "3", "nope"] }, guides);
    expect(r.error).toBeUndefined();
    expect(r.text).toMatch(/^# Storyboards\n\n## Timing/);
    expect(r.text).toContain("## Timing");
    expect(r.text).toContain('(No section "nope".)');
    expect(docs({ topic: "storyboard", sections: ["nope"] }, guides).error).toBe(true);
  });

  it("suggests the topic meant", () => {
    const r = docs({ topic: "storybord" }, guides);
    expect(r.error).toBe(true);
    expect(r.text).toContain("Did you mean storyboard?");
  });
});

describe("the plan-mode tool set and the status line", () => {
  it("leaves out everything that changes the timeline", () => {
    const names = studioTools(new Workspace(null as unknown as Project)).map((t) => t.name);
    for (const n of PLAN_TOOLS) expect(names).toContain(n);
    for (const n of ["edit_timeline", "write_timeline", "undo", "grab_frame"]) expect(PLAN_TOOLS.has(n)).toBe(false);
  });

  it("tells the agent where things stand", () => {
    expect(situation(4, { version: 2, status: "approved" })).toBe("\n\n(Studio: timeline revision 4; storyboard v2, approved.)");
    expect(situation(1)).toBe("\n\n(Studio: timeline revision 1; no storyboard.)");
  });
});

describe.skipIf(!hasFfmpeg)("footage and storyboard tools", { timeout: 60_000 }, () => {
  let lib: string;
  let p: Project;
  let tools: StudioTool[];
  const call = (name: string, args: unknown = {}) => callTool(tools, name, args);
  beforeAll(() => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), "studio-plan-tools-"));
    p = createProject(lib, "Footage", { fps: 30, width: 320, height: 180 });
    const media = path.join(p.dir, "media");
    // 3 s: blue for the first half, red after
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=640x360:r=30:d=1.5", "-f", "lavfi", "-i", "color=c=red:s=640x360:r=30:d=1.5",
      "-filter_complex", "[0][1]concat=n=2:v=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", path.join(media, "blue.mp4")]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=640x360:r=30:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", path.join(media, "red.mp4")]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=d=1", path.join(media, "beep.m4a")]);
    tools = studioTools(new Workspace(p));
  });
  afterAll(() => fs.rmSync(lib, { recursive: true, force: true }));

  const rgb = (png: Buffer, w: number, x: number, y: number) => {
    const raw = execFileSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png });
    const i = (y * w + x) * 3;
    return [raw[i]!, raw[i + 1]!, raw[i + 2]!];
  };

  it("shows stills from footage, evenly spread or at given times", async () => {
    let r = await call("filmstrip", { media: "media/blue.mp4", count: 3 });
    expect(r.isError).toBeFalsy();
    expect(r.text).toBe("media/blue.mp4, 3s long: 3 still(s)");
    expect(r.images!.map((im) => im.label)).toEqual(["media/blue.mp4 at 0.5s", "media/blue.mp4 at 1.5s", "media/blue.mp4 at 2.5s"]);
    expect(r.images![0]!.png.readUInt32BE(16)).toBe(480);
    r = await call("filmstrip", { media: "media/blue.mp4", times: [0.2, 2.8] });
    const [a, b] = r.images!.map((im) => rgb(im.png, 480, 240, 135));
    expect(a![2]).toBeGreaterThan(200);
    expect(b![0]).toBeGreaterThan(200);
  });

  it("refuses files outside the project and sound-only files", async () => {
    expect((await call("filmstrip", { media: "../../etc/hosts" })).text).toMatch(/outside the project/);
    expect((await call("filmstrip", { media: "media/beep.m4a" })).text).toMatch(/has no picture/);
  });

  it("writes and reads the storyboard, refusing errors", async () => {
    expect((await call("storyboard_read")).text).toBe("There's no storyboard yet.");
    const bad = plan();
    bad.beats[0]!.shots[0]!.end = 0;
    const refused = await call("storyboard_write", { storyboard: bad });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/^The storyboard wasn't saved\./);
    expect(readStoryboard(p)).toBeUndefined();

    const sb = plan();
    sb.beats[1]!.shots[0]!.from = 1;
    const saved = await call("storyboard_write", { storyboard: sb });
    expect(saved.text).toMatch(/^Saved storyboard v1 \(draft\)\.\nWarnings:\n.*s2 needs media\/red\.mp4 up to 5s, but it's 4s long/);
    const read = await call("storyboard_read");
    expect(read.text).toContain("s1  0s-2s  blue field  (media/blue.mp4)  [not built]");
    expect(read.text).toContain("Problems:");
  });

  it("reads the guides", async () => {
    expect((await call("docs", { topic: "sound", sections: ["roles"] })).text).toContain("Music under speech");
  });

  it("shows, approves and builds from the command line", () => {
    const studio = (args: string[]) => {
      const r = spawnSync(path.resolve("bin/studio"), [...args, "--root", lib], { encoding: "utf8" });
      return { code: r.status, out: r.stdout + r.stderr };
    };
    expect(studio(["storyboard", "footage"]).out).toMatch(/^Storyboard v1 \(draft\)/);
    expect(studio(["storyboard", "footage", "approve"]).out.trim()).toBe("storyboard v1 approved");
    expect(studio(["storyboard", "footage", "--json"]).out).toContain('"status": "approved"');
    const other = createProject(lib, "Empty");
    expect(other).toBeTruthy();
    expect(studio(["build", "empty"])).toMatchObject({ code: 1, out: expect.stringMatching(/no storyboard yet/) });
    expect(studio(["storyboard", "empty"]).out).toMatch(/no storyboard yet/);
  });
});
