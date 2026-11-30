// The agent's tools and house rules, without a model: every tool is called directly, and once more
// through a real MCP connection to check what Claude would receive.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { studioServer } from "../src/agent/agent.ts";
import { callTool, studioTools, Workspace, type StudioTool } from "../src/agent/tools.ts";
import { createProject, type Project } from "../src/project/project.ts";
import { lintTimeline, parseTimeline, type Timeline } from "../src/timeline/index.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const hasChrome =
  !!process.env.STUDIO_CHROME || fs.existsSync("/Applications/Google Chrome.app") || fs.existsSync("/usr/bin/google-chrome");

const tl = (body: string, attrs = 'fps={30} width={320} height={180}'): Timeline => {
  const r = parseTimeline(`<Timeline ${attrs}>\n${body}\n</Timeline>`);
  if (!r.ok) throw new Error(r.problems.map((p) => p.message).join("; "));
  return r.timeline;
};
const messages = (t: Timeline, files?: Parameters<typeof lintTimeline>[1]) => lintTimeline(t, files).map((p) => p.message);

describe("house rules", () => {
  it("says an empty timeline is empty", () => {
    expect(messages(tl('<Track id="v" />'))).toEqual(["the timeline is empty"]);
  });

  it("finds gaps where only the background shows, but not under text", () => {
    const t = tl(`<Media id="m" kind="image" file="a.png" />
      <Track id="v"><Clip id="c1" media="m" start={0} end={1} /><Clip id="c2" media="m" start={2} end={3} /></Track>
      <Track id="t"><Text id="t1" start={2.5} end={4}>Hi</Text></Track>`);
    expect(messages(t)).toEqual(["nothing is drawn from 1s to 2s: only the background shows"]);
  });

  it("finds edges between frames, flashes and text too fast to read", () => {
    const t = tl(`<Track id="v">
      <Text id="t1" start={0} end={1.01}>Hi</Text>
      <Text id="t2" start={1.01} end={1.05}>x</Text>
      <Text id="t3" start={2} end={3}>This sentence has far too many characters to read in one second</Text>
    </Track>`);
    const m = messages(t);
    expect(m).toContain("t1 has an edge at 1.01s, between frames at 30 fps");
    expect(m).toContain("t2 is on screen for only 1 frame(s)");
    expect(m.some((x) => x.startsWith("t3 shows 52 characters for 1s"))).toBe(true);
    expect(m).toContain("nothing is drawn from 1.05s to 2s: only the background shows");
    const fix = lintTimeline(t).find((p) => p.ids?.[0] === "t1")!.fix;
    expect(fix).toBe("snap it to 1s or 1.033s");
  });

  it("says when tracks are hidden or muted", () => {
    const t = tl(`<Media id="m" kind="audio" file="a.mp3" />
      <Track id="v" hidden><Text id="t1" start={0} end={2}>Hi</Text></Track>
      <Track id="a" muted><Audio id="a1" media="m" start={0} end={2} /></Track>`);
    expect(messages(t)).toEqual(["track v is hidden, so nothing on it is drawn", "track a is muted, so nothing on it plays sound"]);
  });

  it("checks the files: missing, no sound, shorter than used, wrong declared length", () => {
    const t = tl(`<Media id="gone" kind="video" file="gone.mp4" />
      <Media id="v" kind="video" file="v.mp4" duration={5} />
      <Track id="a"><Clip id="c1" media="gone" start={0} end={1} /><Clip id="c2" media="v" start={1} end={4} sourceStart={1} /></Track>
      <Track id="b"><Audio id="a1" media="v" start={0} end={2} /></Track>`);
    const files = new Map([
      ["gone", { exists: false }],
      ["v", { exists: true, duration: 2, hasVideo: true, hasAudio: false }],
    ]);
    expect(messages(t, files)).toEqual([
      "gone.mp4 (media gone) isn't there, so nothing that uses it draws or plays",
      "c2 plays v.mp4 up to 4s, but the file is 2s long: the end freezes on the last frame",
      "media v says it's 5s long, but v.mp4 is 2s",
      "a1 plays v.mp4, which has no sound",
    ]);
  });
});

describe.skipIf(!hasFfmpeg)("the agent's tools", () => {
  let library: string;
  let project: Project;
  let ws: Workspace;
  let tools: StudioTool[];
  const call = (name: string, args: unknown = {}) => callTool(tools, name, args);

  beforeAll(() => {
    library = fs.mkdtempSync(path.join(os.tmpdir(), "studio-agent-"));
    project = createProject(library, "Agent test", { fps: 30, width: 320, height: 180 });
    const media = path.join(project.dir, "media");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=30:d=2", "-f", "lavfi", "-i", "sine=f=440:d=2",
      "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(media, "blue.mp4")]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=220:d=3", path.join(media, "tone.m4a")]);
    ws = new Workspace(project, { lookWidth: 160 });
    tools = studioTools(ws);
  });
  afterAll(async () => {
    await ws.close();
    fs.rmSync(library, { recursive: true, force: true });
  });

  it("reads the timeline with line numbers", async () => {
    const r = await call("read_timeline");
    expect(r.isError).toBeFalsy();
    expect(r.text).toMatch(/^Revision 1 \(latest\): 320x180 at 30 fps, 0s long/);
    expect(r.text).toContain('2  <Timeline fps={30} width={320} height={180}>');
  });

  it("lists media files the timeline doesn't use yet, with what's in them", async () => {
    const r = await call("list_media");
    expect(r.text).toContain("In the timeline (0):");
    expect(r.text).toContain("video  media/blue.mp4  (duration 2, 320x180, 30 fps, with sound)");
    expect(r.text).toContain("audio  media/tone.m4a  (duration 3, sound only)");
  });

  it("applies a batch of edits as one revision, and reports new ids", async () => {
    const r = await call("edit_timeline", {
      ops: [
        { op: "addMedia", media: { id: "blue", kind: "video", file: "media/blue.mp4", duration: 2 } },
        { op: "add", track: "video", item: { kind: "clip", id: "c1", media: "blue", start: 0, end: 2 } },
        { op: "addTrack", id: "titles" },
        { op: "add", track: "titles", item: { kind: "text", content: "Hello", start: 0.5, end: 1.5, color: "yellow" } },
      ],
    });
    expect(r.isError).toBeFalsy();
    expect(r.text).toMatch(/^Applied as revision 2: /);
    expect(r.text).toMatch(/New ids: .*t1/);
    expect(project.revision()).toBe(2);
  });

  it("applies nothing when one edit is wrong, and says how to fix it", async () => {
    const r = await call("edit_timeline", {
      ops: [
        { op: "update", id: "c1", set: { end: 1 } },
        { op: "add", track: "video", item: { kind: "clip", media: "blu", start: 1, end: 2 } },
      ],
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^Nothing was applied\./);
    expect(r.text).toContain("did you mean blue?");
    expect(project.revision()).toBe(2);
  });

  it("rejects input that doesn't fit the schema before running anything", async () => {
    const r = await call("edit_timeline", { ops: [{ op: "explode", id: "c1" }] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^bad input for edit_timeline/);
    expect((await call("nope")).text).toBe("there's no tool called nope");
  });

  it("refuses broken timeline.tsx with line numbers", async () => {
    const source = project.source().replace('end={2} />', 'end={2} sourceStrat={1} />');
    const r = await call("write_timeline", { source });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/line \d+:\d+ .*sourceStrat/);
    expect(project.revision()).toBe(2);
  });

  it("verifies: checks, house rules and the files", async () => {
    let r = await call("verify_timeline");
    expect(r.text).toMatch(/^Revision 2: 320x180 at 30 fps, 2s long/);
    expect(r.text).toContain("No problems found.");
    await call("edit_timeline", { ops: [{ op: "move", id: "c1", start: 1 }, { op: "update", id: "blue", unset: ["duration"] }, { op: "update", id: "c1", set: { sourceStart: 1 } }] });
    r = await call("verify_timeline");
    expect(r.text).toContain("nothing is drawn from 0s to 0.5s: only the background shows");
    expect(r.text).toContain("c1 plays media/blue.mp4 up to 3s, but the file is 2s long");
    expect(r.text).toMatch(/line \d+:\d+/);
  });

  it("undoes, as a new revision, and shows the history", async () => {
    const r = await call("undo");
    expect(r.text).toMatch(/^Applied as revision 4: back to revision 2/);
    const h = await call("history", { limit: 2 });
    expect(h.text.split("\n")).toHaveLength(2);
    expect(h.text).toMatch(/^4  agent  back to revision 2/);
  });

  describe.skipIf(!hasChrome)("with frames", { timeout: 60_000 }, () => {
    const pixel = (png: Buffer, w: number, x: number, y: number) => {
      const raw = execFileSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png });
      const i = (y * w + x) * 3;
      return [raw[i]!, raw[i + 1]!, raw[i + 2]!];
    };

    it("looks at frames, scaled down, as images", async () => {
      const r = await call("look", { times: [0.25, "f30", "0:03"] });
      expect(r.isError).toBeFalsy();
      expect(r.images).toHaveLength(3);
      expect(r.text).toContain("Revision 4, 3 frame(s) at 160x90:");
      expect(r.text).toContain("frame 2: 1s (f30)");
      expect(r.text).toContain("3s is after the end of the edit (2s)");
      const [a, , c] = r.images!.map((im) => im.png);
      expect(a!.readUInt32BE(16)).toBe(160); // PNG width
      expect(pixel(a!, 160, 10, 10)[2]).toBeGreaterThan(200); // the blue clip
      expect(pixel(c!, 160, 10, 10)).toEqual([0, 0, 0]); // past the end: background
    });

    it("sees the latest revision after an edit", async () => {
      await call("edit_timeline", { ops: [{ op: "update", id: "c1", set: { opacity: 0 } }, { op: "update", id: "timeline", set: { background: "#ff0000" } }] });
      const r = await call("look", { times: [0.25] });
      expect(pixel(r.images![0]!.png, 160, 10, 10)).toEqual([255, 0, 0]);
    });

    it("grabs a full-size frame into the renders folder", async () => {
      const r = await call("grab_frame", { time: 1 });
      const file = /to (\S+\.png)/.exec(r.text)![1]!;
      expect(r.text).toContain("Saved 320x180 frame at 1s");
      expect(fs.readFileSync(file).readUInt32BE(16)).toBe(320);
    });

    it("serves the same tools over MCP, with frames as images", async () => {
      const server = studioServer(tools);
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.instance.connect(a);
      const client = new Client({ name: "test", version: "0" });
      await client.connect(b);
      try {
        const listed = await client.listTools();
        expect(listed.tools.map((t) => t.name).sort()).toEqual(tools.map((t) => t.name).sort());
        const edit = listed.tools.find((t) => t.name === "edit_timeline")!;
        expect(edit.inputSchema.required).toEqual(["ops"]);
        const r = (await client.callTool({ name: "look", arguments: { times: [0.5] } })) as { content: { type: string; mimeType?: string; text?: string }[] };
        expect(r.content.map((c) => c.type)).toEqual(["text", "text", "image"]);
        expect(r.content[1]!.text).toBe("frame 1: 0.5s (f15)");
        expect(r.content[2]!.mimeType).toBe("image/png");
        const bad = (await client.callTool({ name: "undo", arguments: { rev: 999 } })) as { isError?: boolean };
        expect(bad.isError).toBe(true);
      } finally {
        await client.close();
      }
    });
  });
});
