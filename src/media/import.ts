// Bringing files into a project: anything from outside is copied into its media folder, keeping its
// name (with -2, -3... if taken), so a project folder carries everything it uses.
import fs from "node:fs";
import path from "node:path";
import type { Project } from "../project/project.ts";

/** Paths relative to the project for each file, copying in those from outside. */
export function importFiles(project: Project, files: string[]): { inside: string[]; copied: { from: string; to: string }[] } {
  const inside: string[] = [];
  const copied: { from: string; to: string }[] = [];
  for (const f of files) {
    const src = path.resolve(f);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error(`${f} isn't a file`);
    if (src.startsWith(project.dir + path.sep)) {
      inside.push(path.relative(project.dir, src));
      continue;
    }
    const dir = path.join(project.dir, "media");
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(src);
    let to = path.join(dir, path.basename(src));
    for (let n = 2; fs.existsSync(to); n++) to = path.join(dir, `${path.basename(src, ext)}-${n}${ext}`);
    fs.copyFileSync(src, to);
    const rel = path.relative(project.dir, to);
    copied.push({ from: f, to: rel });
    inside.push(rel);
  }
  return { inside, copied };
}
