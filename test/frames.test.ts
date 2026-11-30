// FrameReader: exact frames from ffmpeg, whatever order they're asked for in.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FrameReader } from "../src/media/frames.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

describe.skipIf(!hasFfmpeg)("FrameReader", () => {
  let dir: string;
  let file: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-frames-"));
    file = path.join(dir, "ramp.mp4");
    // 10 s at 30 fps; frame n has grey level 16 + 6 * (n % 30) and a second band showing n / 30
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=32x16:r=30:d=10",
      "-vf", "format=yuv420p,geq=lum='if(lt(X\\,16)\\,16+mod(N\\,30)*6\\,16+floor(N/30)*20)':cb=128:cr=128",
      "-c:v", "libx264", "-qp", "0", "-g", "48", "-bf", "3", file,
    ]);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const frameOf = (rgba: Buffer) => {
    const grey = (x: number) => (rgba[(8 * 32 + x) * 4]! * 219) / 255;
    return Math.round(grey(24) / 20) * 30 + Math.round(grey(4) / 6);
  };

  it("returns the exact frame in order, backwards, after long jumps and past the end", async () => {
    const r = new FrameReader(file, 30, 300, 32, 16);
    try {
      const asks = [0, 1, 2, 3, 29, 30, 31, 5, 4, 200, 201, 150, 299, 120, 121, 260];
      const got: number[] = [];
      for (const n of asks) got.push(frameOf(await r.read(n)));
      expect(got).toEqual(asks);
      expect(frameOf(await r.read(400))).toBe(299);
      expect(frameOf(await r.read(-3))).toBe(0);
    } finally {
      r.close();
    }
  });

  it("answers overlapping requests in order", async () => {
    const r = new FrameReader(file, 30, 300, 32, 16);
    try {
      const got = await Promise.all([10, 11, 12, 100, 13].map((n) => r.read(n)));
      expect(got.map(frameOf)).toEqual([10, 11, 12, 100, 13]);
    } finally {
      r.close();
    }
  });
});
