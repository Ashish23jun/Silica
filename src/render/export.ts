// Export: draw every frame with several Chrome workers at once, encode each worker's block as its own
// segment, join the segments without re-encoding, then mix the sound and put it all in one mp4.
//
//   frames [0 ......... N)
//   worker 1: [0, a)  -> seg0.mp4 ┐
//   worker 2: [a, b)  -> seg1.mp4 ├─ concat (copy) ─┐
//   worker 3: [b, N)  -> seg2.mp4 ┘                 ├─ mux -> out.mp4
//   audio sources -> mix (+ loudness) ─────────────┘
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ffmpeg, h264Encoders, requireFfmpeg, startFfmpeg } from "../media/ffmpeg.ts";
import { duration, type Timeline } from "../timeline/index.ts";
import { mixGraph, planAudio } from "./audio.ts";
import { Renderer } from "./renderer.ts";

export type ExportOptions = {
  /** The .mp4 to write. */
  out: string;
  /** Output size relative to the timeline. Default 1. */
  scale?: number;
  /** Chrome workers drawing at once. Default: from the machine's cores and memory, at most 4. */
  workers?: number;
  /** Export only [from, to) seconds. Default: the whole edit. */
  from?: number;
  to?: number;
  /** Quality, lower is better (0–51); x264's scale, and VideoToolbox is given a matching bitrate. Default 18. */
  crf?: number;
  /**
   * The H.264 encoder: "x264" (best quality for its size; GPL, so not in builds we ship), "videotoolbox"
   * (Apple's, in the Mac's hardware; in every ffmpeg build for the Mac), or "auto": x264 where the
   * ffmpeg has it, else VideoToolbox. $STUDIO_ENCODER sets the default.
   */
  encoder?: "auto" | "x264" | "videotoolbox";
  /** Target loudness in LUFS, or null to leave levels as mixed. Default -14. */
  loudness?: number | null;
  chrome?: string;
  onProgress?: (done: number, total: number) => void;
  /** Stop part way: the export fails with "stopped" and leaves no file. */
  signal?: AbortSignal;
};

export type ExportResult = {
  file: string;
  frames: number;
  seconds: number;
  workers: number;
  warnings: string[];
  timings: { frames: number; mux: number; total: number };
};

/**
 * How many browsers to run: half the cores, and one per 2 GB of memory, 1–4. (Total memory, not free:
 * macOS reports only untouched pages as free, which is usually a small fraction of what's available.)
 */
export function autoWorkers(): number {
  const byCpu = Math.floor(os.availableParallelism() / 2);
  const byMemory = Math.floor(os.totalmem() / (2 * 1024 ** 3));
  return Math.max(1, Math.min(4, byCpu, byMemory));
}

/** Split [first, last) into `n` contiguous blocks, as even as possible. */
export function blocks(first: number, last: number, n: number): [number, number][] {
  const count = last - first;
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = first + Math.floor((count * i) / n);
    const b = first + Math.floor((count * (i + 1)) / n);
    if (b > a) out.push([a, b]);
  }
  return out;
}

/** The encoder arguments for one segment: the codec, and its quality or bitrate. */
export function encoderArgs(choice: ExportOptions["encoder"], crf: number, width: number, height: number, fps: number): string[] {
  const have = h264Encoders();
  const want = choice ?? (process.env.STUDIO_ENCODER as ExportOptions["encoder"]) ?? "auto";
  if (want !== "auto" && want !== "x264" && want !== "videotoolbox") throw new Error(`encoder must be auto, x264 or videotoolbox, not "${String(want)}"`);
  const use = want === "auto" ? (have.x264 ? "x264" : "videotoolbox") : want;
  if (use === "x264") {
    if (!have.x264) throw new Error("this ffmpeg has no x264; use encoder \"videotoolbox\", or an ffmpeg with libx264");
    return ["-c:v", "libx264", "-preset", "medium", "-crf", String(crf)];
  }
  if (!have.videotoolbox) throw new Error("this ffmpeg has no VideoToolbox encoder (it's for Macs); use encoder \"x264\"");
  // VideoToolbox takes a bitrate, not a quality: bits per pixel per frame, 0.1 at crf 18, doubling every 6 crf
  // steps down (as x264's rate does), so the same crf asks for about the same quality
  const bpp = 0.1 * 2 ** ((18 - crf) / 6);
  const rate = Math.max(1_000_000, Math.round(width * height * fps * bpp));
  return ["-c:v", "h264_videotoolbox", "-b:v", String(rate), "-maxrate", String(Math.round(rate * 1.5)), "-bufsize", String(rate * 2), "-profile:v", "high", "-allow_sw", "1"];
}

export async function exportVideo(tl: Timeline, baseDir: string, opts: ExportOptions): Promise<ExportResult> {
  requireFfmpeg();
  const started = performance.now();
  const fps = tl.fps;
  const from = opts.from ?? 0;
  const to = opts.to ?? duration(tl);
  if (!(to > from)) throw new Error(to <= 0 ? "the edit is empty: there's nothing to export" : `nothing to export between ${from}s and ${to}s`);
  const crf = opts.crf ?? 18;
  if (!(Number.isInteger(crf) && crf >= 0 && crf <= 51)) throw new Error("crf must be a whole number from 0 to 51");
  const first = Math.round(from * fps);
  const last = Math.ceil(to * fps - 1e-6);
  const frames = last - first;
  // no point in a browser per handful of frames
  const vcodec = encoderArgs(opts.encoder, crf, Math.round(tl.width * (opts.scale ?? 1)), Math.round(tl.height * (opts.scale ?? 1)), fps);
  const workers = Math.max(1, Math.min(opts.workers ?? autoWorkers(), Math.ceil(frames / 30)));

  const out = path.resolve(opts.out);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = fs.mkdtempSync(path.join(path.dirname(out), ".studio-export-"));
  const warnings = new Set<string>();
  let done = 0;
  const stop = new AbortController();
  if (opts.signal?.aborted) stop.abort();
  opts.signal?.addEventListener("abort", () => stop.abort(), { once: true });

  try {
    // ---- frames: each worker draws its block straight into its own ffmpeg ----
    const segments = blocks(first, last, workers).map(([a, b], i) => ({ a, b, file: path.join(tmp, `seg${i}.mp4`) }));
    const renderOne = async (seg: { a: number; b: number; file: string }) => {
      const renderer = await Renderer.open({ scale: opts.scale, chrome: opts.chrome });
      const { proc, done: encoded } = startFfmpeg([
        "-f", "image2pipe", "-framerate", String(fps), "-c:v", "png", "-i", "-",
        // even sizes for 4:2:0, and BT.709 colour, tagged so players show what Chrome drew
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2:out_color_matrix=bt709:out_range=tv,format=yuv420p",
        ...vcodec, "-pix_fmt", "yuv420p",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
        "-r", String(fps), seg.file,
      ]);
      encoded.catch(() => {}); // a failure is reported below, where it's awaited
      try {
        for (const w of await renderer.load(tl, baseDir)) warnings.add(w);
        for (let f = seg.a; f < seg.b; f++) {
          if (stop.signal.aborted) throw new Error("stopped");
          const frame = await renderer.frame(f / fps);
          for (const w of frame.warnings) if (!w.includes("after the end")) warnings.add(w);
          if (!proc.stdin.write(frame.png)) await Promise.race([once(proc.stdin, "drain"), encoded]);
          opts.onProgress?.(++done, frames);
        }
        proc.stdin.end();
        await encoded;
      } catch (e) {
        proc.kill("SIGKILL");
        await encoded.catch(() => {});
        throw e;
      } finally {
        await renderer.close();
      }
    };
    await Promise.all(
      segments.map((seg) =>
        renderOne(seg).catch((e: unknown) => {
          stop.abort();
          throw e;
        }),
      ),
    );
    const framesDone = performance.now();
    if (stop.signal.aborted) throw new Error("stopped");

    // ---- join, add sound, write the file ----
    const list = path.join(tmp, "segments.txt");
    fs.writeFileSync(list, segments.map((s) => `file '${s.file.replace(/'/g, "'\\''")}'\n`).join(""));
    const audio = planAudio(tl, baseDir, { from, to: last / fps });
    for (const w of audio.warnings) warnings.add(w);
    const seconds = frames / fps;
    const mix = mixGraph(audio.sources, { total: seconds, loudness: opts.loudness === undefined ? -14 : opts.loudness, firstInput: 1 });
    const partial = path.join(tmp, "out.mp4");
    await ffmpeg([
      "-f", "concat", "-safe", "0", "-i", list,
      ...mix.inputs,
      "-filter_complex", mix.filter,
      "-map", "0:v", "-map", "[aout]",
      "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
      "-t", String(seconds), "-movflags", "+faststart", "-f", "mp4", partial,
    ]);
    fs.renameSync(partial, out);
    const finished = performance.now();
    return {
      file: out,
      frames,
      seconds,
      workers: segments.length,
      warnings: [...warnings],
      timings: { frames: Math.round(framesDone - started), mux: Math.round(finished - framesDone), total: Math.round(finished - started) },
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
