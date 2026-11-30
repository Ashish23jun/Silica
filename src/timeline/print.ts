// Timeline -> timeline.tsx, in one canonical form: fixed attribute order, items sorted by start,
// numbers without float noise. The same timeline always prints the same text, so revisions diff cleanly.
import { ATTR_ORDER, ITEM_ELEMENT, normalize, type ElementName, type Item, type Json, type Timeline, type Track } from "./model.ts";

export const HEADER = "// Studio timeline. Edit it, then run: studio source apply <project>";
const MAX_LINE = 110;
const IND = "  ";

/** Numbers as short decimals: 2, 2.5, 0.333333 (6 decimals at most), never -0 or 1e-7. */
export function num(n: number): string {
  if (Object.is(n, -0)) return "0";
  if (Number.isInteger(n)) return String(n);
  const r = Number(n.toFixed(6));
  return Object.is(r, -0) ? "0" : String(r);
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
/** A JavaScript literal for a plain value. */
function js(v: Json): string {
  if (v === null || typeof v === "boolean") return String(v);
  if (typeof v === "number") return num(v);
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(js).join(", ")}]`;
  const entries = Object.entries(v);
  if (!entries.length) return "{}";
  return `{ ${entries.map(([k, x]) => `${IDENT.test(k) ? k : JSON.stringify(k)}: ${js(x)}`).join(", ")} }`;
}

/** Strings that can sit in "quotes" in JSX as they are (JSX has no escapes there). */
const PLAIN_ATTR = /^[^"\\\n\r&]*$/;
function attr(key: string, v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (v === true) return key;
  if (v === false) return `${key}={false}`;
  if (typeof v === "number") return `${key}={${num(v)}}`;
  if (typeof v === "string") return PLAIN_ATTR.test(v) ? `${key}="${v}"` : `${key}={${JSON.stringify(v)}}`;
  return `${key}={${js(v as Json)}}`;
}

const attrsOf = (name: ElementName, obj: Record<string, unknown>): string[] =>
  ATTR_ORDER[name].map((k) => attr(k, obj[k])).filter((a): a is string => a !== undefined);

/** Opening tag on one line when it fits, else one attribute per line. */
function open(name: string, attrs: string[], indent: string, end: ">" | " />"): string[] {
  const one = `${indent}<${name}${attrs.length ? ` ${attrs.join(" ")}` : ""}${end}`;
  if (one.length <= MAX_LINE || !attrs.length) return [one];
  return [`${indent}<${name}`, ...attrs.map((a) => `${indent}${IND}${a}`), `${indent}${end.trim()}`];
}

/** Words that read back the same when written between the tags: no markup characters, single plain spaces only. */
const PLAIN_TEXT = /^[^{}<>&\s]+(?: [^{}<>&\s]+)*$/;

function printItem(item: Item, indent: string): string[] {
  const name = ITEM_ELEMENT[item.kind];
  const attrs = attrsOf(name, item as Record<string, unknown>);
  if (item.kind === "text") {
    const plain = PLAIN_TEXT.test(item.content);
    const body = plain ? item.content : `{${JSON.stringify(item.content)}}`;
    const one = `${indent}<Text${attrs.length ? ` ${attrs.join(" ")}` : ""}>${body}</Text>`;
    if (one.length <= MAX_LINE) return [one];
    return [...open("Text", attrs, indent, ">"), `${indent}${IND}{${JSON.stringify(item.content)}}`, `${indent}</Text>`];
  }
  if (item.kind === "nest") {
    if (!item.tracks.length) return open(name, attrs, indent, " />");
    return [...open(name, attrs, indent, ">"), ...printTracks(item.tracks, indent + IND), `${indent}</${name}>`];
  }
  return open(name, attrs, indent, " />");
}

function printTracks(tracks: Track[], indent: string): string[] {
  const out: string[] = [];
  tracks.forEach((tr, i) => {
    if (i > 0) out.push("");
    const attrs = attrsOf("Track", tr as unknown as Record<string, unknown>);
    if (!tr.items.length) out.push(...open("Track", attrs, indent, " />"));
    else out.push(...open("Track", attrs, indent, ">"), ...tr.items.flatMap((it) => printItem(it, indent + IND)), `${indent}</Track>`);
  });
  return out;
}

export function printTimeline(input: Timeline): string {
  const tl = normalize(input);
  const attrs = attrsOf("Timeline", tl as unknown as Record<string, unknown>);
  const body: string[] = [];
  for (const m of tl.media) body.push(...open("Media", attrsOf("Media", m as unknown as Record<string, unknown>), IND, " />"));
  if (tl.media.length && tl.tracks.length) body.push("");
  body.push(...printTracks(tl.tracks, IND));
  const lines = body.length ? [...open("Timeline", attrs, "", ">"), ...body, "</Timeline>"] : open("Timeline", attrs, "", " />");
  return `${HEADER}\n${lines.join("\n")}\n`;
}
