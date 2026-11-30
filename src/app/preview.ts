// What the app's preview needs besides the compositor: the edit's sound, mixed as export mixes it, and
// small pictures of the media for the media list and the timeline. Both are cached in the project's
// .cache folder; a revision never changes, so its sound is made once.
import fs from "node:fs";
import path from "node:path";
import { ffmpeg } from "../media/ffmpeg.ts";
import { kindOf } from "../media/facts.ts";
import { stills } from "../media/stills.ts";
import type { Project } from "../project/project.ts";
import { mixGraph, planAudio } from "../render/audio.ts";
import { duration } from "../timeline/index.ts";

/** How many revisions' sound to keep. */
const KEEP_AUDIO = 6;
const building = new Map<string, Promise<string | undefined>>();

const cacheDir = (project: Project, kind: string) => path.join(project.dir, ".cache", kind);

/**
 * The edit's sound at a revision, as an .m4a the length of the edit; undefined when it's silent.
 * Mixed with the same graph and loudness as export, so the preview sounds like the result.
 */
export function previewAudio(project: Project, rev: number): Promise<string | undefined> {
  const dir = cacheDir(project, "audio");
  const file = path.join(dir, `r${rev}.m4a`);
  if (fs.existsSync(file)) return Promise.resolve(file);
  if (fs.existsSync(`${file}.silent`)) return Promise.resolve(undefined);
  let job = building.get(file);
  if (job) return job;
  job = (async () => {
    const tl = project.read(rev);
    const total = duration(tl);
    fs.mkdirSync(dir, { recursive: true });
    const plan = total > 0 ? planAudio(tl, project.dir, { from: 0, to: total }) : { sources: [] };
    if (!plan.sources.length) {
      fs.writeFileSync(`${file}.silent`, "");
      return undefined;
    }
    const mix = mixGraph(plan.sources, { total, loudness: -14, firstInput: 0 });
    const tmp = `${file}.${process.pid}.tmp`;
    await ffmpeg([...mix.inputs, "-filter_complex", mix.filter, "-map", "[aout]", "-c:a", "aac", "-b:a", "160k", "-f", "mp4", tmp]);
    fs.renameSync(tmp, file);
    prune(dir, KEEP_AUDIO);
    return file;
  })().finally(() => building.delete(file));
  building.set(file, job);
  return job;
}

/** Keep the newest `keep` files in a folder. */
function prune(dir: string, keep: number): void {
  const files = fs
    .readdirSync(dir)
    .filter((f) => !f.endsWith(".tmp"))
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const { f } of files.slice(keep)) fs.rmSync(path.join(dir, f), { force: true });
}

/** A small picture of a media file (a still from a video, the image itself made small), as PNG. */
export async function thumbnail(project: Project, mediaId: string, width = 240): Promise<string | undefined> {
  const m = project.read().media.find((x) => x.id === mediaId);
  if (!m || m.kind === "audio") return undefined;
  const src = path.resolve(project.dir, m.file);
  if (!fs.existsSync(src) || !kindOf(src)) return undefined;
  const stat = fs.statSync(src);
  const dir = cacheDir(project, "thumbs");
  // named by what's in the file (its path, size and time), so a replaced file gets a new picture
  const key = `${mediaId}-${Math.round(stat.mtimeMs)}-${stat.size}-${width}.png`.replace(/[^\w.-]/g, "_");
  const file = path.join(dir, key);
  if (fs.existsSync(file)) return file;
  let job = building.get(file);
  if (!job) {
    job = (async () => {
      const length = m.duration ?? 0;
      const { stills: shots } = await stills(src, { times: [Math.min(1, length / 2)], width });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, shots[0]!.png);
      return file;
    })().finally(() => building.delete(file));
    building.set(file, job);
  }
  return job;
}
