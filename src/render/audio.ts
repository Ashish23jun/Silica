// The sound of an edit: which pieces of which files play when, and the ffmpeg graph that mixes them.
//
// Rules (docs/RENDERING.md): Audio items always play; video clips play their own sound if the file has
// any. Muted tracks are silent, including everything in nests on them. Hidden tracks still play:
// hidden is about pictures, muted is about sound. Audio gain is in dB; a clip's volume is a multiplier.
import fs from "node:fs";
import path from "node:path";
import { probe } from "../media/ffmpeg.ts";
import type { Media, Timeline, Track } from "../timeline/index.ts";

export type AudioSource = {
  id: string;
  file: string;
  /** Where it starts in the output, seconds. */
  at: number;
  /** Where it starts in the file, seconds. */
  from: number;
  length: number;
  /** Linear gain (1 = as recorded). */
  gain: number;
};

export type Window = { from: number; to: number };

const EPS = 1e-9;
const round = (n: number) => Number(n.toFixed(6));

/** Every piece of sound in the window [from, to), placed relative to `from`. */
export function planAudio(tl: Timeline, baseDir: string, window: Window): { sources: AudioSource[]; warnings: string[] } {
  const media = new Map<string, Media>(tl.media.map((m) => [m.id, m]));
  const sources: AudioSource[] = [];
  const warnings: string[] = [];

  const visit = (tracks: Track[], offset: number) => {
    for (const track of tracks) {
      if (track.muted) continue;
      for (const item of track.items) {
        if (item.kind === "nest") {
          visit(item.tracks, offset + item.start);
          continue;
        }
        if (item.kind !== "clip" && item.kind !== "audio") continue;
        const m = media.get(item.media);
        if (!m || (item.kind === "clip" && m.kind !== "video")) continue;
        const gain = item.kind === "audio" ? 10 ** ((item.gain ?? 0) / 20) : (item.volume ?? 1);
        if (gain <= 0) continue;
        const a = offset + item.start;
        const b = offset + item.end;
        const start = Math.max(a, window.from);
        const end = Math.min(b, window.to);
        if (end - start <= EPS) continue;
        const file = path.resolve(baseDir, m.file);
        if (!fs.existsSync(file)) {
          warnings.push(`${item.id}: ${m.file} isn't there, so it's silent`);
          continue;
        }
        let hasAudio: boolean;
        try {
          hasAudio = probe(file).hasAudio;
        } catch (e) {
          warnings.push(`${item.id}: ${(e as Error).message}`);
          continue;
        }
        if (!hasAudio) {
          if (item.kind === "audio") warnings.push(`${item.id}: ${m.file} has no sound`);
          continue;
        }
        sources.push({
          id: item.id,
          file,
          at: round(start - window.from),
          from: round((item.sourceStart ?? 0) + (start - a)),
          length: round(end - start),
          gain,
        });
      }
    }
  };
  visit(tl.tracks, 0);
  return { sources, warnings };
}

export type MixOptions = {
  /** Total length of the output, seconds. */
  total: number;
  /** Target loudness in LUFS, or null to leave levels as mixed. */
  loudness: number | null;
  /** Index the first source gets as an ffmpeg input (inputs before it are the video). */
  firstInput: number;
};

/** ffmpeg input args and a filter graph whose output [aout] is 48 kHz stereo, exactly `total` seconds. */
export function mixGraph(sources: AudioSource[], opts: MixOptions): { inputs: string[]; filter: string } {
  const inputs: string[] = [];
  const parts: string[] = [];
  const total = round(opts.total);
  sources.forEach((s, i) => {
    // seek on the input (fast, and accurate for audio), then place it with a delay
    inputs.push("-ss", String(s.from), "-t", String(s.length), "-i", s.file);
    const delay = Math.round(s.at * 1000);
    parts.push(
      `[${opts.firstInput + i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${s.gain.toFixed(6)},adelay=${delay}:all=1[s${i}]`,
    );
  });
  let mixed: string;
  if (!sources.length) {
    parts.push(`anullsrc=r=48000:cl=stereo[mix]`);
    mixed = "[mix]";
  } else {
    const ins = sources.map((_, i) => `[s${i}]`).join("");
    const level = opts.loudness === null ? "" : `,loudnorm=I=${opts.loudness}:TP=-1.5:LRA=11,aresample=48000`;
    parts.push(`${ins}amix=inputs=${sources.length}:normalize=0:duration=longest${level}[mix]`);
    mixed = "[mix]";
  }
  parts.push(`${mixed}apad,atrim=end=${total},asetpts=N/SR/TB[aout]`);
  return { inputs, filter: parts.join(";") };
}
