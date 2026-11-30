// The compositor in headless Chrome: exact video frames, layering, transforms, and the media server.
// Needs Google Chrome (or STUDIO_CHROME) and ffmpeg; skipped without them.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseTime, Renderer } from "../src/render/renderer.ts";
import { startServer } from "../src/render/server.ts";
import { parseTimeline, type Timeline } from "../src/timeline/index.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const hasChrome =
  !!process.env.STUDIO_CHROME || fs.existsSync("/Applications/Google Chrome.app") || fs.existsSync("/usr/bin/google-chrome");

const W = 320;
const H = 180;
/** Grey level of source frame n in ramp.mp4 (limited-range luma 16 + 6n, shown as full-range RGB). */
const STEP = 6;
const frameOf = (grey: number) => Math.round(((grey * 219) / 255) / STEP);

let dir: string;
let r: Renderer;

const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

/** RGB at (x, y) in a PNG. */
function pixel(png: Buffer, width: number, x: number, y: number): [number, number, number] {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png });
  const i = (y * width + x) * 3;
  return [raw[i]!, raw[i + 1]!, raw[i + 2]!];
}
const near = (a: number[], b: number[], tol = 6) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);

function tl(body: string, extra = ""): Timeline {
  const res = parseTimeline(`<Timeline fps={30} width={${W}} height={${H}} ${extra || `background="#000000"`}>
    <Media id="ramp" kind="video" file="ramp.mp4" duration={2} fps={30} />
    <Media id="yellow" kind="image" file="yellow.png" />
    <Media id="gone" kind="image" file="nope.png" />
    ${body}
  </Timeline>`);
  if (!res.ok) throw new Error(res.problems.map((p) => p.message).join("\n"));
  return res.timeline;
}

async function frameAt(timeline: Timeline, t: number) {
  await r.load(timeline, dir);
  return r.frame(t);
}

describe.skipIf(!hasFfmpeg || !hasChrome)("the compositor", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-render-"));
    // 60 frames, each a different grey; small GOP and B-frames so seeks land on frames that need decoding
    ffmpeg(
      "-f", "lavfi", "-i", `color=c=black:s=${W}x${H}:r=30:d=2`,
      "-vf", `format=yuv420p,geq=lum='16+mod(N\\,30)*${STEP}':cb=128:cr=128`,
      "-c:v", "libx264", "-qp", "2", "-g", "12", "-bf", "2", "-pix_fmt", "yuv420p", path.join(dir, "ramp.mp4"),
    );
    ffmpeg("-f", "lavfi", "-i", "color=c=yellow:s=160x90", "-frames:v", "1", path.join(dir, "yellow.png"));
    r = await Renderer.open();
  }, 60_000);

  afterAll(async () => {
    await r?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("draws the exact source frame, in any seek order", async () => {
    const t = tl(`<Track id="v"><Clip id="c" media="ramp" start={0} end={1} /></Track>`);
    await r.load(t, dir);
    for (const n of [0, 1, 2, 29, 3, 15, 14, 16, 7, 7, 28]) {
      const f = await r.frame(n / 30);
      expect(frameOf(pixel(f.png, W, W / 2, H / 2)[0]), `timeline frame ${n}`).toBe(n);
    }
  });

  it("starts inside the source at sourceStart, and counts nest time from the nest", async () => {
    let f = await frameAt(tl(`<Track id="v"><Clip id="c" media="ramp" start={1} end={1.5} sourceStart={0.2} /></Track>`), 1 + 5 / 30);
    expect(frameOf(pixel(f.png, W, 10, 10)[0])).toBe(11);
    f = await frameAt(
      tl(`<Track id="v"><Nest id="n" start={1} end={2}><Track id="in"><Clip id="c" media="ramp" start={0} end={1} /></Track></Nest></Track>`),
      1 + 10 / 30,
    );
    expect(frameOf(pixel(f.png, W, 10, 10)[0])).toBe(10);
  });

  it("shows items only while start <= t < end", async () => {
    const t = tl(`<Track id="v"><Clip id="c" media="yellow" start={1} end={2} /></Track>`);
    await r.load(t, dir);
    expect(near(pixel((await r.frame(0.99)).png, W, 160, 90), [0, 0, 0])).toBe(true);
    expect(near(pixel((await r.frame(1)).png, W, 160, 90), [255, 255, 0])).toBe(true);
    expect(near(pixel((await r.frame(2)).png, W, 160, 90), [0, 0, 0])).toBe(true);
  });

  it("layers later tracks on top, skips hidden tracks, and fills with the background", async () => {
    const body = `<Track id="v"><Clip id="c" media="ramp" start={0} end={1} /></Track>
      <Track id="o"><Clip id="y" media="yellow" start={0} end={1} scale={0.5} /></Track>
      <Track id="h" hidden><Clip id="y2" media="yellow" start={0} end={1} x={-120} /></Track>`;
    const f = await frameAt(tl(body, `background="#ff00ff"`), 0);
    expect(near(pixel(f.png, W, 160, 90), [255, 255, 0])).toBe(true); // the scaled image, on top
    expect(frameOf(pixel(f.png, W, 20, 90)[0])).toBe(0); // the video beside it; the hidden track isn't drawn
    const empty = await frameAt(tl("", `background="#ff00ff"`), 0);
    expect(near(pixel(empty.png, W, 5, 5), [255, 0, 255])).toBe(true);
  });

  it("moves, scales and fades about the item's centre", async () => {
    // a 160x90 image fits the 320x180 canvas exactly; at scale 0.25 it is 80x45, centred, then moved right 100px
    const f = await frameAt(tl(`<Track id="v"><Clip id="y" media="yellow" start={0} end={1} scale={0.25} x={100} opacity={0.5} /></Track>`), 0);
    expect(near(pixel(f.png, W, 260, 90), [128, 128, 0], 8)).toBe(true);
    expect(near(pixel(f.png, W, 160, 90), [0, 0, 0])).toBe(true);
    expect(near(pixel(f.png, W, 260, 60), [0, 0, 0])).toBe(true);
  });

  it("draws text", async () => {
    const f = await frameAt(tl(`<Track id="v"><Text id="t" start={0} end={1} size={60} color="#00ff00">IIII</Text></Track>`), 0.5);
    const raw = execFileSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: f.png });
    let green = 0;
    for (let i = 0; i < raw.length; i += 3) if (raw[i + 1]! > 200 && raw[i]! < 60) green++;
    expect(green).toBeGreaterThan(200);
  });

  it("warns about missing media, graphics and times past the end, and still draws", async () => {
    const f = await frameAt(
      tl(`<Track id="v"><Clip id="c" media="gone" start={0} end={1} /><Graphic id="g" template="lower-third" start={1} end={2} /></Track>`),
      1.5,
    );
    expect(f.warnings.join("\n")).toMatch(/nope\.png isn't there/);
    expect(f.warnings.join("\n")).toMatch(/g: lower-third props aren.t right/);
    expect((await r.frame(5)).warnings.join()).toMatch(/after the end/);
  });

  it("works from the studio command", () => {
    const lib = fs.mkdtempSync(path.join(os.tmpdir(), "studio-cli-"));
    const studio = (...args: string[]) =>
      spawnSync(path.resolve("bin/studio"), [...args, "--root", lib], { encoding: "utf8" });
    try {
      expect(studio("project", "create", "clip").status).toBe(0);
      const proj = path.join(lib, "clip.studio");
      fs.copyFileSync(path.join(dir, "ramp.mp4"), path.join(proj, "media", "ramp.mp4"));
      const src = path.join(lib, "t.tsx");
      fs.writeFileSync(
        src,
        `<Timeline fps={30} width={${W}} height={${H}}><Media id="ramp" kind="video" file="media/ramp.mp4" duration={2} fps={30} /><Track id="v"><Clip id="c" media="ramp" start={0} end={1} /></Track></Timeline>`,
      );
      expect(studio("source", "apply", "clip", src).status).toBe(0);
      const out = studio("frame", "clip", "f12", "0:00.5", "--json");
      expect(out.status, out.stderr).toBe(0);
      const { rev, frames } = JSON.parse(out.stdout) as { rev: number; frames: { t: number; file: string }[] };
      expect(rev).toBe(2);
      expect(frames.map((f) => path.basename(f.file))).toEqual(["r2-0.4s.png", "r2-0.5s.png"]);
      expect(frameOf(pixel(fs.readFileSync(frames[0]!.file), W, 50, 50)[0])).toBe(12);
      const one = path.join(lib, "one.png");
      expect(studio("frame", "clip", "0.1", "-o", one).status).toBe(0);
      expect(fs.existsSync(one)).toBe(true);
    } finally {
      fs.rmSync(lib, { recursive: true, force: true });
    }
  }, 60_000);

  it("draws at a smaller scale", async () => {
    const small = await Renderer.open({ scale: 0.5 });
    try {
      await small.load(tl(`<Track id="v"><Clip id="c" media="ramp" start={0} end={1} /></Track>`), dir);
      const f = await small.frame(20 / 30);
      expect([f.width, f.height]).toEqual([W / 2, H / 2]);
      const size = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", "-"], { input: f.png });
      expect(size.toString().trim()).toBe(`${W / 2},${H / 2}`);
      expect(frameOf(pixel(f.png, W / 2, 40, 40)[0])).toBe(20);
    } finally {
      await small.close();
    }
  }, 30_000);
});

describe("the media server", () => {
  it("serves only allowed files, with byte ranges", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-serve-"));
    const file = path.join(tmp, "a.mp4");
    fs.writeFileSync(file, Buffer.from("0123456789"));
    const s = await startServer();
    try {
      const urls = s.allow(new Map([["m1", { file }]]));
      const base = s.url.replace(/\/$/, "");
      expect(await (await fetch(base + urls.m1)).text()).toBe("0123456789");
      const part = await fetch(base + urls.m1, { headers: { Range: "bytes=2-4" } });
      expect([part.status, await part.text(), part.headers.get("content-range")]).toEqual([206, "234", "bytes 2-4/10"]);
      const tail = await fetch(base + urls.m1, { headers: { Range: "bytes=-3" } });
      expect(await tail.text()).toBe("789");
      expect((await fetch(base + urls.m1, { headers: { Range: "bytes=20-" } })).status).toBe(416);
      expect((await fetch(`${base}/media/..%2F..%2Fetc%2Fpasswd`)).status).toBe(404);
      expect((await fetch(`${base}/media/1-m2.mp4`)).status).toBe(404);
      const next = s.allow(new Map());
      expect(next).toEqual({});
      expect((await fetch(base + urls.m1)).status).toBe(404); // a new load forgets old files
      expect((await fetch(`${base}/compositor.js`)).status).toBe(200);
    } finally {
      await s.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("times", () => {
  it("read seconds, clock times and frames", () => {
    expect(parseTime("1.5", 30)).toBe(1.5);
    expect(parseTime("2s", 30)).toBe(2);
    expect(parseTime("0:01.5", 30)).toBe(1.5);
    expect(parseTime("1:02:03", 30)).toBe(3723);
    expect(parseTime("f45", 30)).toBe(1.5);
    expect(() => parseTime("soon", 30)).toThrow(/isn't a time/);
  });
});
