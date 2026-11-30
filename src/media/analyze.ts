// What's in a media file beyond its format: where the shots change, where it's quiet, how loud it is.
// All with ffmpeg's own filters, read back from its log.
import { spawn } from "node:child_process";
import { FFMPEG, probe } from "./ffmpeg.ts";

export type Analysis = {
  /** Times (seconds) where the picture changes to a new shot. */
  scenes?: number[];
  /** Quiet stretches, [start, end] in seconds. */
  silences?: [number, number][];
  /** EBU R128: integrated loudness (LUFS), loudness range (LU), true peak (dBFS). */
  loudness?: { integrated: number; range: number; truePeak: number };
};
export type AnalysisKind = keyof Analysis;

/** Run ffmpeg to a null output and return its log (info level). */
function ffmpegLog(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG, ["-hide_banner", "-nostats", "-nostdin", "-loglevel", "info", ...args, "-f", "null", "-"], { stdio: ["ignore", "ignore", "pipe"] });
    const chunks: Buffer[] = [];
    proc.stderr.on("data", (d: Buffer) => chunks.push(d));
    proc.on("error", reject);
    proc.on("close", (code) => {
      const log = Buffer.concat(chunks).toString();
      if (code === 0) resolve(log);
      else reject(new Error(`ffmpeg failed (exit ${code}): ${log.trim().split("\n").slice(-2).join(" | ")}`));
    });
  });
}

const round = (n: number) => Number(n.toFixed(3));

/** Shot changes. `threshold` 0-1: how different two frames must be (0.3 suits most footage). */
export async function detectScenes(file: string, threshold = 0.3): Promise<number[]> {
  const log = await ffmpegLog(["-i", file, "-an", "-sn", "-vf", `scale=320:-2,select='gt(scene,${threshold})',showinfo`]);
  return [...log.matchAll(/Parsed_showinfo.*?pts_time:\s*([\d.]+)/g)].map((m) => round(Number(m[1])));
}

/** Quiet stretches at least `minLength` seconds long, quieter than `noiseDb`. */
export async function detectSilence(file: string, noiseDb = -35, minLength = 0.4): Promise<[number, number][]> {
  const log = await ffmpegLog(["-i", file, "-vn", "-sn", "-af", `silencedetect=noise=${noiseDb}dB:d=${minLength}`]);
  const out: [number, number][] = [];
  let start: number | undefined;
  for (const m of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const t = Math.max(0, Number(m[2]));
    if (m[1] === "start") start = t;
    else if (start !== undefined) {
      out.push([round(start), round(t)]);
      start = undefined;
    }
  }
  if (start !== undefined) {
    const end = probe(file).duration;
    if (end !== undefined && end > start) out.push([round(start), round(end)]);
  }
  return out;
}

export async function measureLoudness(file: string): Promise<Analysis["loudness"]> {
  const log = await ffmpegLog(["-i", file, "-vn", "-sn", "-af", "ebur128=peak=true"]);
  const summary = log.slice(log.lastIndexOf("Integrated loudness:"));
  // silence measures as -inf; it's kept as -70 (quieter than anything that counts) so it stays a number in JSON
  const num = (re: RegExp) => {
    const m = re.exec(summary);
    return !m || m[1] === "-inf" ? -70 : Math.max(-70, Number(m[1]));
  };
  const integrated = num(/I:\s+(-?[\d.]+|-inf) LUFS/);
  return { integrated, range: num(/LRA:\s+(-?[\d.]+) LU/), truePeak: num(/Peak:\s+(-?[\d.]+|-inf) dBFS/) };
}

/** The analyses that make sense for this file (no scenes without a picture, nothing else without sound). */
export async function analyze(file: string, what: AnalysisKind[] = ["scenes", "silences", "loudness"]): Promise<Analysis> {
  const p = probe(file);
  const out: Analysis = {};
  if (what.includes("scenes") && p.hasVideo) out.scenes = await detectScenes(file);
  if (what.includes("silences") && p.hasAudio) out.silences = await detectSilence(file);
  if (what.includes("loudness") && p.hasAudio) out.loudness = await measureLoudness(file);
  return out;
}
