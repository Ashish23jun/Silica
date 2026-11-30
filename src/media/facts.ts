// Facts about the media files a project uses or could use: whether they're there, and what's in them.
import fs from "node:fs";
import path from "node:path";
import type { FileFacts } from "../timeline/lint.ts";
import type { MediaKind, Timeline } from "../timeline/model.ts";
import { probe, type Probe } from "./ffmpeg.ts";

const KINDS: Record<string, MediaKind> = {
  ".mp4": "video", ".m4v": "video", ".mov": "video", ".webm": "video", ".mkv": "video", ".avi": "video",
  ".png": "image", ".jpg": "image", ".jpeg": "image", ".gif": "image", ".webp": "image", ".avif": "image", ".svg": "image",
  ".mp3": "audio", ".m4a": "audio", ".aac": "audio", ".wav": "audio", ".ogg": "audio", ".flac": "audio", ".opus": "audio",
};

/** The kind of media a file name suggests, if any. */
export const kindOf = (file: string): MediaKind | undefined => KINDS[path.extname(file).toLowerCase()];

export type Facts = FileFacts & Partial<Pick<Probe, "width" | "height" | "fps">> & { path: string; error?: string };

export function fileFacts(file: string): Facts {
  if (!fs.existsSync(file)) return { exists: false, path: file };
  if (kindOf(file) === "image") return { exists: true, path: file };
  try {
    const p = probe(file);
    return { exists: true, path: file, duration: p.duration, width: p.width, height: p.height, fps: p.fps, hasVideo: p.hasVideo, hasAudio: p.hasAudio };
  } catch (e) {
    return { exists: true, path: file, error: (e as Error).message.split("\n")[0] };
  }
}

/** Facts for every media entry in a timeline, by media id. Files resolve against the project folder. */
export function mediaFacts(tl: Timeline, baseDir: string): Map<string, Facts> {
  return new Map(tl.media.map((m) => [m.id, fileFacts(path.resolve(baseDir, m.file))]));
}

/** Media files in a folder (recursively, skipping dot-files), as paths relative to `baseDir`. */
export function findMedia(dir: string, baseDir: string, limit = 500): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= limit || e.name.startsWith(".")) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (kindOf(e.name)) out.push(path.relative(baseDir, full).split(path.sep).join("/"));
    }
  };
  walk(dir);
  return out;
}
