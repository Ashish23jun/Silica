// Export: what ends up in the mp4. Exact frames across worker boundaries, sound in the right places.
// Needs Google Chrome (or STUDIO_CHROME) and ffmpeg; skipped without them.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mixGraph } from "../src/render/audio.ts";
import { blocks, exportVideo } from "../src/render/export.ts";
import { parseTimeline, type Timeline } from "../src/timeline/index.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const hasChrome =
  !!process.env.STUDIO_CHROME || fs.existsSync("/Applications/Google Chrome.app") || fs.existsSync("/usr/bin/google-chrome");

const W = 160;
const H = 90;
const STEP = 6;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

let dir: string;

function tl(body: string, media = ""): Timeline {
  const r = parseTimeline(`<Timeline fps={30} width={${W}} height={${H}}>
    <Media id="ramp" kind="video" file="ramp.mp4" duration={2} fps={30} />
    <Media id="tone" kind="audio" file="tone.wav" duration={4} />
    <Media id="talk" kind="video" file="talk.mp4" duration={2} fps={30} />
    ${media}${body}</Timeline>`);
  if (!r.ok) throw new Error(r.problems.map((p) => p.message).join("\n"));
  return r.timeline;
}

/** The source frame number shown in each output frame (read from its grey level). */
function frameNumbers(file: string): number[] {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vf", "crop=8:8:76:41", "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
  const out: number[] = [];
  for (let i = 0; i < raw.length; i += 64) {
    let sum = 0;
    for (let j = 0; j < 64; j++) sum += raw[i + j]!;
    out.push(Math.round(((sum / 64) * 219) / 255 / STEP));
  }
  return out;
}

/** RMS level of the mono mix in [a, b) seconds. */
function rms(file: string, a: number, b: number): number {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"]);
  const s = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
  let sum = 0;
  const i0 = Math.round(a * 48000);
  const i1 = Math.round(b * 48000);
  for (let i = i0; i < i1; i++) sum += s[i]! ** 2;
  return Math.sqrt(sum / (i1 - i0));
}

const probe = (file: string) =>
  JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,nb_frames,duration", "-of", "json", file]).toString(),
  ) as { streams: { codec_type: string; nb_frames: string; duration: string }[] };

describe("blocks", () => {
  it("split frames into even, contiguous blocks", () => {
    expect(blocks(0, 10, 3)).toEqual([
      [0, 3],
      [3, 6],
      [6, 10],
    ]);
    expect(blocks(5, 7, 4)).toEqual([
      [5, 6],
      [6, 7],
    ]);
  });
});

describe("the audio graph", () => {
  it("is exact-length silence when nothing plays", () => {
    const g = mixGraph([], { total: 2.5, loudness: -14, firstInput: 1 });
    expect(g.inputs).toEqual([]);
    expect(g.filter).toContain("anullsrc");
    expect(g.filter).toContain("atrim=end=2.5");
  });
});

describe.skipIf(!hasFfmpeg || !hasChrome)("export", () => {
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-export-"));
    ffmpeg(
      "-f", "lavfi", "-i", `color=c=black:s=${W}x${H}:r=30:d=2`,
      "-vf", `format=yuv420p,geq=lum='16+mod(N\\,30)*${STEP}':cb=128:cr=128`,
      "-c:v", "libx264", "-qp", "2", "-g", "12", "-bf", "2", path.join(dir, "ramp.mp4"),
    );
    // a 1 kHz tone, and a video whose own sound is a 300 Hz tone
    ffmpeg("-f", "lavfi", "-i", "sine=f=1000:d=4:sample_rate=48000", path.join(dir, "tone.wav"));
    ffmpeg(
      "-f", "lavfi", "-i", `color=c=gray:s=${W}x${H}:r=30:d=2`, "-f", "lavfi", "-i", "sine=f=300:d=2:sample_rate=48000",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, "talk.mp4"),
    );
  });
  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("puts every frame in order, exactly, across worker boundaries", async () => {
    const out = path.join(dir, "frames.mp4");
    const t = tl(`<Track id="v"><Clip id="a" media="ramp" start={0} end={1} /><Clip id="b" media="ramp" start={1} end={1.5} sourceStart={0.2} /></Track>`);
    const r = await exportVideo(t, dir, { out, workers: 3, crf: 0, loudness: null });
    expect([r.frames, r.workers, r.seconds]).toEqual([45, 2, 1.5]); // 45 frames are too few for 3 browsers
    const expected = [...Array.from({ length: 30 }, (_, i) => i), ...Array.from({ length: 15 }, (_, i) => (6 + i) % 30)];
    expect(frameNumbers(out)).toEqual(expected);
    const streams = probe(out).streams;
    expect(streams.map((s) => s.codec_type)).toEqual(["video", "audio"]);
    expect(Number(streams[0]!.nb_frames)).toBe(45);
    expect(Number(streams[1]!.duration)).toBeCloseTo(1.5, 1);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith(".studio-export-"))).toEqual([]); // temp files cleaned up
  }, 120_000);

  it("exports a range", async () => {
    const out = path.join(dir, "range.mp4");
    const r = await exportVideo(tl(`<Track id="v"><Clip id="a" media="ramp" start={0} end={1} /></Track>`), dir, {
      out, from: 0.5, to: 0.8, crf: 0, loudness: null, workers: 1,
    });
    expect(r.frames).toBe(9);
    expect(frameNumbers(out)).toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23]);
  }, 60_000);

  it("places sound at the right times and levels, and skips muted tracks", async () => {
    const out = path.join(dir, "sound.mp4");
    const t = tl(`<Track id="v"><Clip id="c" media="ramp" start={0} end={2} /></Track>
      <Track id="music"><Audio id="a1" media="tone" start={0.5} end={1} /><Audio id="a2" media="tone" start={1.5} end={2} gain={-6} /></Track>
      <Track id="off" muted><Audio id="a3" media="tone" start={0} end={2} /></Track>`);
    await exportVideo(t, dir, { out, loudness: null, workers: 1 });
    const full = 1 / 8 / Math.SQRT2; // ffmpeg's sine is 1/8 amplitude
    expect(rms(out, 0.05, 0.45)).toBeLessThan(0.002);
    expect(rms(out, 0.55, 0.95)).toBeCloseTo(full, 2);
    expect(rms(out, 1.05, 1.45)).toBeLessThan(0.002);
    expect(rms(out, 1.55, 1.95) / full).toBeCloseTo(0.5, 1); // -6 dB
  }, 60_000);

  it("plays a video clip's own sound, with nest time and clip volume", async () => {
    const out = path.join(dir, "talk.mp4");
    const t = tl(`<Track id="v"><Nest id="n" start={1} end={2}><Track id="in"><Clip id="c" media="talk" start={0} end={1} volume={0.5} /></Track></Nest></Track>
      <Track id="pad"><Clip id="r" media="ramp" start={0} end={2} hidden={false} /></Track>`.replace(" hidden={false}", ""));
    const r = await exportVideo(t, dir, { out, loudness: null, workers: 1 });
    expect(r.warnings).toEqual([]);
    const full = 1 / 8 / Math.SQRT2;
    expect(rms(out, 0.1, 0.9)).toBeLessThan(0.002);
    expect(rms(out, 1.1, 1.9) / full).toBeCloseTo(0.5, 1);
  }, 60_000);

  it("normalises loudness when asked", async () => {
    const out = path.join(dir, "loud.mp4");
    await exportVideo(tl(`<Track id="m"><Audio id="a" media="tone" start={0} end={3} gain={-20} /></Track>`), dir, { out, loudness: -14, workers: 1 });
    const stats = spawnSync("ffmpeg", ["-hide_banner", "-i", out, "-af", "ebur128", "-f", "null", "-"], { encoding: "utf8" }).stderr;
    const lufs = Number(/I:\s+(-?[\d.]+) LUFS\s*\n\s*Threshold/.exec(stats.split("Summary:")[1] ?? "")?.[1]);
    expect(Math.abs(lufs - -14)).toBeLessThan(1.5);
  }, 60_000);

  it("refuses an empty edit, and leaves nothing behind when it fails", async () => {
    await expect(exportVideo(tl(""), dir, { out: path.join(dir, "empty.mp4") })).rejects.toThrow(/empty/);
    const out = path.join(dir, "fail.mp4");
    await expect(
      exportVideo(tl(`<Track id="v"><Clip id="a" media="ramp" start={0} end={1} /></Track>`), dir, { out, chrome: "/nonexistent/chrome" }),
    ).rejects.toThrow(/Chrome/);
    expect(fs.existsSync(out)).toBe(false);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith(".studio-export-"))).toEqual([]);
  }, 60_000);
});
