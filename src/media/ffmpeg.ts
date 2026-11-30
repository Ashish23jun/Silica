// ffmpeg and ffprobe: finding them, running them, and reading media facts.
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";

export const FFMPEG = process.env.STUDIO_FFMPEG || "ffmpeg";
export const FFPROBE = process.env.STUDIO_FFPROBE || "ffprobe";

export function requireFfmpeg(): void {
  for (const bin of [FFMPEG, FFPROBE]) {
    if (spawnSync(bin, ["-version"]).status !== 0)
      throw new Error(`${bin} isn't installed (brew install ffmpeg), or set STUDIO_FFMPEG and STUDIO_FFPROBE`);
  }
}

/** Start ffmpeg. Its stderr is kept (last 4 KB) so a failure can say why. */
export function startFfmpeg(args: string[]): { proc: ChildProcessWithoutNullStreams; done: Promise<void> } {
  const proc = spawn(FFMPEG, ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args], { stdio: "pipe" });
  let err = "";
  proc.stderr.on("data", (d: Buffer) => {
    err = (err + d.toString()).slice(-4096);
  });
  const done = new Promise<void>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed (${signal ?? `exit ${code}`}): ${err.trim().split("\n").slice(-3).join(" | ") || "no message"}`));
    });
  });
  return { proc, done };
}

export async function ffmpeg(args: string[]): Promise<void> {
  const { proc, done } = startFfmpeg(args);
  proc.stdin.end();
  await done;
}

/** Run ffmpeg and collect what it writes to stdout (for small outputs like one still). */
export async function ffmpegOutput(args: string[]): Promise<Buffer> {
  const { proc, done } = startFfmpeg(args);
  proc.stdin.end();
  const chunks: Buffer[] = [];
  proc.stdout.on("data", (d: Buffer) => chunks.push(d));
  await done;
  return Buffer.concat(chunks);
}

export type Probe = {
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasVideo: boolean;
  hasAudio: boolean;
};

type Stream = { codec_type?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; disposition?: { attached_pic?: number } };

const rate = (r?: string) => {
  const [n, d] = (r ?? "").split("/").map(Number);
  return n && d ? n / d : undefined;
};

const cache = new Map<string, Probe>();

/** What's in a media file (cached per path, size and modification time). */
export function probe(file: string): Probe {
  const st = fs.statSync(file);
  const key = `${file}:${st.size}:${st.mtimeMs}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const r = spawnSync(FFPROBE, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate:stream_disposition=attached_pic", "-of", "json", file], {
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`can't read ${file}: ${(r.stderr || "ffprobe failed").trim()}`);
  const info = JSON.parse(r.stdout) as { format?: { duration?: string }; streams?: Stream[] };
  const streams = info.streams ?? [];
  // cover art in audio files shows up as a one-frame video stream; it isn't video
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const out: Probe = {
    duration: info.format?.duration ? Number(info.format.duration) : undefined,
    width: video?.width,
    height: video?.height,
    fps: video ? rate(video.avg_frame_rate) ?? rate(video.r_frame_rate) : undefined,
    hasVideo: !!video,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
  };
  cache.set(key, out);
  return out;
}

/** What an ffmpeg build can encode H.264 with (asked once). */
let encoders: { x264: boolean; videotoolbox: boolean } | undefined;
export function h264Encoders(): { x264: boolean; videotoolbox: boolean } {
  if (!encoders) {
    const r = spawnSync(FFMPEG, ["-hide_banner", "-encoders"], { encoding: "utf8" });
    const text = r.status === 0 ? r.stdout : "";
    encoders = { x264: /\blibx264\b/.test(text), videotoolbox: /\bh264_videotoolbox\b/.test(text) };
  }
  return encoders;
}
