// What every agent tool is made of: its shape, how results read, and how files are found.
import path from "node:path";
import type { z } from "zod";
import type { CommitResult, Project } from "../project/project.ts";
import { formatProblem, type Problem } from "../timeline/index.ts";

export type ToolImage = { png: Buffer; label: string };
export type ToolOutput = { text: string; images?: ToolImage[]; isError?: boolean };

export type StudioTool = {
  name: string;
  description: string;
  input: z.ZodRawShape;
  /** Takes input already checked against `input` (see callTool). */
  run(args: unknown): Promise<ToolOutput>;
};

export function define<S extends z.ZodRawShape>(t: {
  name: string;
  description: string;
  input: S;
  run(args: z.output<z.ZodObject<S>>): Promise<ToolOutput>;
}): StudioTool {
  return t as unknown as StudioTool;
}

export const problemsText = (problems: Problem[]) => problems.map((p) => formatProblem(p)).join("\n");

export function commitText(r: CommitResult): ToolOutput {
  if (!r.ok) return { text: `Nothing was applied.\n${problemsText(r.problems)}`, isError: true };
  const head = r.changed
    ? `Applied as revision ${r.rev}: ${r.summary}${r.created.length ? `\nNew ids: ${r.created.join(", ")}` : ""}`
    : `No change: the timeline is already like that (revision ${r.rev}).`;
  return { text: r.warnings.length ? `${head}\nWarnings:\n${problemsText(r.warnings)}` : head };
}

/** A media id or a project file, as a path inside the project (never outside it). */
export function projectFile(project: Project, ref: string): string {
  const m = project.read().media.find((x) => x.id === ref);
  const file = path.resolve(project.dir, m?.file ?? ref);
  if (file !== project.dir && !file.startsWith(project.dir + path.sep)) throw new Error(`${ref} is outside the project: use files listed by list_media`);
  return file;
}

/** A file's path as the project writes it: relative, with forward slashes. */
export const relPath = (project: Project, file: string) => path.relative(project.dir, file).split(path.sep).join("/");
