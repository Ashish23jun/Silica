// The timeline module: model, text form, checks and edits.
import { parseTimeline } from "./parse.ts";
import { hasErrors, locate, type Problem } from "./problems.ts";
import { validateTimeline } from "./validate.ts";
import type { Timeline } from "./model.ts";

export * from "./model.ts";
export * from "./problems.ts";
export { parseTimeline } from "./parse.ts";
export { printTimeline, HEADER } from "./print.ts";
export { validateTimeline } from "./validate.ts";
export { lintTimeline, type FileFacts } from "./lint.ts";
export { applyOps, OpSchema, type Op, type OpsResult } from "./ops.ts";
export { diffTimelines, describeChange, type Change } from "./diff.ts";

export type CheckResult = { ok: true; timeline: Timeline; problems: Problem[] } | { ok: false; problems: Problem[] };

/** Read timeline.tsx and run every check. ok means no errors (warnings may remain). */
export function checkSource(source: string): CheckResult {
  const parsed = parseTimeline(source);
  if (!parsed.ok) return { ok: false, problems: parsed.problems };
  const problems = locate(validateTimeline(parsed.timeline), parsed.locations);
  return hasErrors(problems) ? { ok: false, problems } : { ok: true, timeline: parsed.timeline, problems };
}
