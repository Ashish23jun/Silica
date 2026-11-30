// Problems found in a timeline: errors stop a change, warnings don't.
// Messages are written for whoever fixes them, which is often the agent: say what is wrong and how to fix it.

export type Severity = "error" | "warning";
export type Problem = {
  severity: Severity;
  message: string;
  /** 1-based position in timeline.tsx, when known. */
  line?: number;
  column?: number;
  /** The ids the problem is about (items, tracks, media). */
  ids?: string[];
  fix?: string;
};
export type Location = { line: number; column: number };
/** Where each id is declared in timeline.tsx. */
export type Locations = Map<string, Location>;

export const hasErrors = (problems: Problem[]): boolean => problems.some((p) => p.severity === "error");

/** Give problems that name an id the position of that id in the source. */
export const locate = (problems: Problem[], locations: Locations): Problem[] =>
  problems.map((p) => {
    if (p.line !== undefined || !p.ids?.length) return p;
    const loc = p.ids.map((id) => locations.get(id)).find(Boolean);
    return loc ? { ...p, ...loc } : p;
  });

export function formatProblem(p: Problem, file?: string): string {
  const where = p.line !== undefined ? `${file ? `${file}:` : "line "}${p.line}:${p.column ?? 1}  ` : "";
  return `${p.severity.padEnd(7)} ${where}${p.message}${p.fix ? `\n        fix: ${p.fix}` : ""}`;
}

/** Edit distance, for "did you mean" suggestions. */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1]!.toLowerCase() === b[j - 1]!.toLowerCase() ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length]!;
}

/** The closest option to a misspelt word, if one is close enough. */
export function closest(word: string, options: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestD = Infinity;
  for (const o of options) {
    const d = distance(word, o);
    if (d < bestD) [best, bestD] = [o, d];
  }
  return best !== undefined && (bestD <= Math.max(1, Math.floor(word.length / 3)) || best.toLowerCase().startsWith(word.toLowerCase()))
    ? best
    : undefined;
}

/** Seconds, printed short: 2, 2.5, 2.333. */
export const secs = (n: number): string => `${Number(n.toFixed(3))}s`;
