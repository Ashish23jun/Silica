// Every graphic template, and the checks that keep Graphic items in a timeline drawable.
import { z } from "zod";
import { closest, secs, walkItems, type Graphic, type Problem, type Timeline } from "../timeline/index.ts";
import type { Child } from "./jsx.ts";
import type { Frame, Template } from "./template.ts";
import { callout, highlightBox } from "./templates/callouts.tsx";
import { barChart, countdown, counter, lineChart, progressBar, statCards } from "./templates/data.tsx";
import { kineticWords, listReveal, lowerThird, quoteCard, typewriter } from "./templates/text.tsx";
import { chapterTitle, endCard, hookTitle, titleCard } from "./templates/titles.tsx";

export const TEMPLATES: readonly Template[] = [
  titleCard, hookTitle, chapterTitle, endCard,
  lowerThird, kineticWords, typewriter, quoteCard, listReveal,
  counter, statCards, barChart, lineChart, progressBar, countdown,
  callout, highlightBox,
] as unknown as Template[];

const BY_NAME = new Map(TEMPLATES.map((t) => [t.name, t]));

export const getTemplate = (name: string): Template | undefined => BY_NAME.get(name);

export type Resolved = { ok: true; template: Template; props: Record<string, unknown> } | { ok: false; error: string; fix?: string };

/** A graphic's template and its props with defaults filled in, or why it can't be drawn. */
export function resolveGraphic(template: string, props: unknown): Resolved {
  const t = getTemplate(template);
  if (!t) {
    const near = closest(template, TEMPLATES.map((x) => x.name));
    return { ok: false, error: `there's no graphic template called "${template}"`, fix: near ? `did you mean "${near}"? (list_graphics lists them)` : "list_graphics lists the templates" };
  }
  const parsed = t.props.safeParse(props ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "props"}: ${i.message}`).join("; ");
    return { ok: false, error: `${template} props aren't right: ${issues}`, fix: `see list_graphics for ${template}'s props` };
  }
  return { ok: true, template: t, props: parsed.data as Record<string, unknown> };
}

/** Draw a template's tree for a moment (no page needed; the compositor turns it into elements). */
export function renderGraphic(r: Extract<Resolved, { ok: true }>, f: Frame): Child {
  return r.template.render(r.props as never, f);
}

/** Problems with the graphics in a timeline: unknown templates and bad props stop a change; too-short ones are warned about. */
export function checkGraphics(tl: Timeline): Problem[] {
  const out: Problem[] = [];
  for (const { item } of walkItems(tl.tracks)) {
    if (item.kind !== "graphic") continue;
    const g = item as Graphic;
    const r = resolveGraphic(g.template, g.props);
    if (!r.ok) {
      out.push({ severity: "error", message: `${g.id}: ${r.error}`, ids: [g.id], fix: r.fix });
      continue;
    }
    const len = g.end - g.start;
    if (len < r.template.minDuration - 1e-6)
      out.push({ severity: "warning", message: `${g.id}: ${g.template} lasts ${secs(len)}, too short to arrive and leave (at least ${secs(r.template.minDuration)})`, ids: [g.id], fix: `make it at least ${secs(r.template.minDuration)}, or use a different template` });
  }
  return out;
}

// ---------- describing templates for the agent ----------

type JsonSchema = { type?: string | string[]; enum?: unknown[]; default?: unknown; description?: string; items?: JsonSchema; properties?: Record<string, JsonSchema>; required?: string[]; minItems?: number; maxItems?: number; minimum?: number; maximum?: number; maxLength?: number; anyOf?: JsonSchema[] };

function typeText(s: JsonSchema): string {
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  if (s.anyOf) return s.anyOf.map(typeText).join(" | ");
  if (s.type === "array" && s.items) {
    const inner = s.items.properties ? `{${Object.entries(s.items.properties).map(([k, v]) => `${k}${s.items!.required?.includes(k) ? "" : "?"}: ${typeText(v)}`).join(", ")}}` : typeText(s.items);
    const n = s.minItems !== undefined || s.maxItems !== undefined ? ` (${s.minItems ?? 0}-${s.maxItems ?? "any"})` : "";
    return `${inner}[]${n}`;
  }
  const range = s.minimum !== undefined || s.maximum !== undefined ? ` ${s.minimum ?? ""}..${s.maximum ?? ""}` : "";
  return `${Array.isArray(s.type) ? s.type.join("|") : (s.type ?? "any")}${range}${s.maxLength ? ` (≤${s.maxLength} chars)` : ""}`;
}

/** A template's props, one per line: name, type, default or required, and what it's for. */
export function describeProps(t: Template): string[] {
  const js = z.toJSONSchema(t.props, { io: "input", unrepresentable: "any" }) as JsonSchema;
  const req = new Set(js.required ?? []);
  return Object.entries(js.properties ?? {}).map(([k, s]) => {
    const tail = s.default !== undefined ? ` = ${JSON.stringify(s.default)}` : req.has(k) ? " (required)" : " (optional)";
    return `${k}: ${typeText(s)}${tail}${s.description ? ` — ${s.description}` : ""}`;
  });
}

/** The catalogue: every template, or those in one category, with or without their props. */
export function describeTemplates(opts: { category?: string; name?: string; props?: boolean } = {}): string {
  const list = TEMPLATES.filter((t) => (!opts.category || t.category === opts.category) && (!opts.name || t.name === opts.name));
  return list
    .map((t) => {
      const head = `${t.name} (${t.category}, ${secs(t.defaultDuration)} by default, at least ${secs(t.minDuration)}): ${t.description}`;
      return opts.props === false ? head : [head, ...describeProps(t).map((l) => `    ${l}`), `    e.g. ${JSON.stringify(t.example)}`].join("\n");
    })
    .join("\n");
}
