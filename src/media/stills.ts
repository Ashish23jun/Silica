// Stills from a media file, straight from ffmpeg: for seeing what's in footage before it's in an edit.
import { ffmpegOutput } from "./ffmpeg.ts";
import { fileFacts, kindOf } from "./facts.ts";

export type Still = { t: number; png: Buffer };

/**
 * PNG stills at the given times (seconds into the file), at most `width` pixels wide. With no times,
 * `count` stills spread evenly through the file. Images give one still of themselves.
 */
export async function stills(file: string, opts: { times?: number[]; count?: number; width?: number } = {}): Promise<{ stills: Still[]; duration?: number }> {
  const width = opts.width ?? 480;
  const scale = `scale='min(${width},iw)':-2:flags=bicubic`;
  const facts = fileFacts(file);
  if (!facts.exists) throw new Error(`${file} isn't there`);
  if (kindOf(file) === "image") {
    const png = await ffmpegOutput(["-i", file, "-frames:v", "1", "-vf", scale, "-f", "image2pipe", "-c:v", "png", "-"]);
    return { stills: [{ t: 0, png }] };
  }
  if (facts.hasVideo === false) throw new Error(`${file} has no picture (it's sound only)`);
  const length = facts.duration ?? 0;
  const count = Math.max(1, Math.min(opts.count ?? 6, 12));
  // evenly spread: the middle of each of `count` equal parts, so neither the first nor the last frame
  const times = opts.times ?? Array.from({ length: count }, (_, i) => ((i + 0.5) * length) / count);
  const out: Still[] = [];
  for (const t of times) {
    const at = Math.max(0, Math.min(t, Math.max(0, length - 0.05)));
    const png = await ffmpegOutput(["-ss", at.toFixed(3), "-i", file, "-frames:v", "1", "-vf", scale, "-f", "image2pipe", "-c:v", "png", "-"]);
    if (!png.length) throw new Error(`couldn't get a still at ${at}s from ${file}`);
    out.push({ t: Number(at.toFixed(3)), png });
  }
  return { stills: out, duration: facts.duration };
}
