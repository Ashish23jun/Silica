// Our craft guides (guides/*.md), served to the agent on demand by the docs tool.
// Each guide starts with a small header (title, summary) and is split into sections by "## " headings.
// Long guides come back as a list of sections first, so the agent reads only what it needs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closest } from "../timeline/problems.ts";

export const GUIDES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../guides");
/** Longer than this, a guide comes back as its list of sections unless asked for in full. */
export const LONG = 3500;
/** Topics the engine can't do yet; named so the agent knows not to look for them. */
const LATER = ["custom graphics beyond the templates", "keyframed motion on clips and text", "effects and looks", "transitions"];

export type Guide = { topic: string; title: string; summary: string; body: string; sections: { name: string; text: string }[] };

function parse(topic: string, text: string): Guide {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  const head = new Map<string, string>();
  for (const line of (m?.[1] ?? "").split("\n")) {
    const kv = /^(\w+):\s*(.*)$/.exec(line);
    if (kv) head.set(kv[1]!, kv[2]!.trim());
  }
  const body = (m ? text.slice(m[0].length) : text).trim();
  const sections: Guide["sections"] = [];
  for (const part of body.split(/^(?=## )/m)) {
    const h = /^## (.+)\n/.exec(part);
    if (h) sections.push({ name: h[1]!.trim(), text: part.trim() });
  }
  return { topic, title: head.get("title") ?? topic, summary: head.get("summary") ?? "", body, sections };
}

export function loadGuides(dir = GUIDES_DIR): Guide[] {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => parse(path.basename(f, ".md"), fs.readFileSync(path.join(dir, f), "utf8")));
}

export type DocsRequest = { topic?: string; sections?: string[]; full?: boolean };

/** What the docs tool returns. `error` when the topic or a section doesn't exist. */
export function docs(req: DocsRequest, guides = loadGuides()): { text: string; error?: boolean } {
  if (!req.topic) {
    return {
      text: [
        "Guides (ask for one with its topic):",
        ...guides.map((g) => `- ${g.topic}: ${g.summary}`),
        `Not in the engine yet, so no guides: ${LATER.join(", ")}.`,
      ].join("\n"),
    };
  }
  const topic = req.topic.trim().toLowerCase();
  const g = guides.find((x) => x.topic === topic);
  if (!g) {
    const near = closest(topic, guides.map((x) => x.topic));
    return { text: `There's no guide called ${req.topic}.${near ? ` Did you mean ${near}?` : ""} Topics: ${guides.map((x) => x.topic).join(", ")}`, error: true };
  }
  if (req.sections?.length) {
    const out: string[] = [];
    const missing: string[] = [];
    for (const want of req.sections) {
      const w = want.trim().toLowerCase();
      const byNumber = /^\d+$/.test(w) ? g.sections[Number(w) - 1] : undefined;
      const s = byNumber ?? g.sections.find((x) => x.name.toLowerCase() === w) ?? g.sections.find((x) => x.name.toLowerCase().includes(w));
      if (s) {
        if (!out.includes(s.text)) out.push(s.text);
      } else missing.push(want);
    }
    if (missing.length && !out.length)
      return { text: `${g.title} has no section ${missing.map((x) => `"${x}"`).join(", ")}. Sections: ${g.sections.map((s) => s.name).join("; ")}`, error: true };
    return { text: `# ${g.title}\n\n${out.join("\n\n")}${missing.length ? `\n\n(No section ${missing.map((x) => `"${x}"`).join(", ")}.)` : ""}` };
  }
  if (req.full || g.body.length <= LONG) return { text: `# ${g.title}\n\n${g.body}` };
  return {
    text: [
      `# ${g.title}`,
      g.summary,
      "",
      "Sections (ask for the ones you need, by name or number, or full: true for all):",
      ...g.sections.map((s, i) => `${i + 1}. ${s.name} (${s.text.length} characters)`),
    ].join("\n"),
  };
}
