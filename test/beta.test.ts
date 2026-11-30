// What the packaged app relies on: Electron's Chromium drawing frames when there's no Chrome, the choice
// of H.264 encoder, and the API key the user brings.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApp, type App } from "../src/app/server.ts";
import { encoderArgs } from "../src/render/export.ts";
import { Renderer } from "../src/render/renderer.ts";
import { parseTimeline } from "../src/timeline/index.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const electron = path.resolve(import.meta.dirname, "../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const hasElectron = process.platform === "darwin" && fs.existsSync(electron);

describe.skipIf(!hasFfmpeg)("the H.264 encoder", () => {
  // ask the ffmpeg the engine will use (STUDIO_FFMPEG), not just the one on the PATH
  const have = spawnSync(process.env.STUDIO_FFMPEG || "ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout;
  const x264 = /\blibx264\b/.test(have);
  const vt = /\bh264_videotoolbox\b/.test(have);

  it.skipIf(!x264)("uses x264 with a crf where the ffmpeg has it", () => {
    expect(encoderArgs("auto", 20, 1920, 1080, 30)).toEqual(["-c:v", "libx264", "-preset", "medium", "-crf", "20"]);
    expect(encoderArgs("x264", 18, 640, 360, 30)).toContain("libx264");
  });

  it.skipIf(!vt)("asks VideoToolbox for a bitrate that follows the crf", () => {
    const rate = (crf: number) => Number(encoderArgs("videotoolbox", crf, 1920, 1080, 30)[3]);
    expect(encoderArgs("videotoolbox", 18, 1920, 1080, 30)).toContain("h264_videotoolbox");
    expect(rate(18)).toBeCloseTo(1920 * 1080 * 30 * 0.1, -3); // 0.1 bits per pixel per frame at crf 18
    expect(rate(12)).toBeCloseTo(rate(18) * 2, -3); // six crf steps lower: twice the rate
    expect(rate(30)).toBeLessThan(rate(18));
    expect(Number(encoderArgs("videotoolbox", 51, 64, 36, 30)[3])).toBe(1_000_000); // never starved
  });

  it("refuses a made-up encoder", () => {
    expect(() => encoderArgs("nvenc" as never, 18, 640, 360, 30)).toThrow(/auto, x264 or videotoolbox/);
  });
});

describe.skipIf(!hasFfmpeg || !hasElectron)("drawing frames with Electron's Chromium", { timeout: 60_000 }, () => {
  let dir: string;
  const saved = { renderer: process.env.STUDIO_RENDERER, electron: process.env.STUDIO_ELECTRON };
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-electron-"));
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x3a7d1e:s=64x64,format=rgb24", "-frames:v", "1", "-pix_fmt", "rgb24", path.join(dir, "green.png")]);
    process.env.STUDIO_RENDERER = "electron";
    process.env.STUDIO_ELECTRON = electron;
  });
  afterAll(() => {
    for (const [k, v] of [["STUDIO_RENDERER", saved.renderer], ["STUDIO_ELECTRON", saved.electron]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const timeline = () => {
    const r = parseTimeline(`<Timeline fps={30} width={320} height={180} background="#3a7d1e"><Media id="g" kind="image" file="green.png" />
      <Track id="t"><Clip id="c" media="g" start={0} end={1} scale={0.5} /></Track></Timeline>`);
    if (!r.ok) throw new Error(r.problems.map((p) => p.message).join("\n"));
    return r.timeline;
  };
  const rgb = (png: Buffer, x: number, y: number, width: number) => {
    const raw = execFileSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png });
    return [...raw.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)];
  };

  it("draws the exact colours (not the screen's), at the size asked for", async () => {
    for (const scale of [1, 0.5, 2]) {
      const r = await Renderer.open({ scale });
      try {
        await r.load(timeline(), dir);
        const f = await r.frame(0.5);
        expect([f.width, f.height]).toEqual([Math.round(320 * scale), Math.round(180 * scale)]);
        const w = Math.round(320 * scale);
        expect(rgb(f.png, 2, 2, w), `background at scale ${scale}`).toEqual([0x3a, 0x7d, 0x1e]);
        // the clip's picture is a flat patch of the same green; the point is no colour shift anywhere
        expect(rgb(f.png, Math.floor(w / 2), Math.floor((180 * scale) / 2), w), `centre at scale ${scale}`).toEqual([0x3a, 0x7d, 0x1e]);
      } finally {
        await r.close();
      }
    }
  });

  it("runs several at once without fighting over a profile, and leaves no folders behind", async () => {
    const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("studio-draw-")).length;
    const rs = await Promise.all([Renderer.open(), Renderer.open(), Renderer.open()]);
    await Promise.all(rs.map((r) => r.load(timeline(), dir)));
    const frames = await Promise.all(rs.map((r) => r.frame(0)));
    expect(frames.every((f) => f.png.length > 100)).toBe(true);
    await Promise.all(rs.map((r) => r.close()));
    expect(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("studio-draw-")).length).toBe(before);
  });
});

describe("the API key", () => {
  let lib: string;
  let app: App;
  const saved = process.env.ANTHROPIC_API_KEY;
  const post = async (key: unknown) => {
    const res = await fetch(`${app.origin}/api/key`, { method: "POST", headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  };
  beforeAll(async () => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), "studio-key-"));
    app = await startApp({ library: lib });
  });
  afterAll(async () => {
    saved === undefined ? delete process.env.ANTHROPIC_API_KEY : (process.env.ANTHROPIC_API_KEY = saved);
    await app?.close();
    fs.rmSync(lib, { recursive: true, force: true });
  });

  it("turns away what isn't a key, and forgets one when sent an empty one", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-existing-key-that-stays-until-cleared-0000";
    for (const bad of ["hello", "sk-ant-short", "sk-ant-has spaces in it xxxxxxxxxxxxxxxx", 42]) {
      const r = await post(bad);
      expect(r.status, String(bad)).toBe(400);
    }
    expect(process.env.ANTHROPIC_API_KEY).toBe("sk-ant-existing-key-that-stays-until-cleared-0000");
    const cleared = await post("");
    expect(cleared).toEqual({ status: 200, data: { apiKey: false } });
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
    const info = await (await fetch(`${app.origin}/api/info`, { headers: { Authorization: `Bearer ${app.token}` } })).json();
    expect((info as { apiKey: boolean }).apiKey).toBe(false);
  });
});
