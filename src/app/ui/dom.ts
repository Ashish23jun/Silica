// A few lines for building the UI's elements, and small shared bits (times, toasts).

type Child = Node | string | number | false | null | undefined | Child[];
type Attrs = {
  class?: string | false | null;
  style?: Partial<CSSStyleDeclaration> | string;
  dataset?: Record<string, string>;
  [key: string]: unknown;
};

/** el("button", { class: "x", onclick }, "Save"): attributes, properties for on* and value-like keys. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = String(v);
    else if (k === "style") typeof v === "string" ? (node.style.cssText = v) : Object.assign(node.style, v);
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v as EventListener);
    else if (k in node && k !== "list" && k !== "form") (node as unknown as Record<string, unknown>)[k] = v;
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  append(node, children);
  return node;
}

export function append(node: Node, children: Child[]): void {
  for (const c of children) {
    if (c === undefined || c === null || c === false) continue;
    if (Array.isArray(c)) append(node, c);
    else node.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
  }
}

/** An inline icon from a small set (strokes, 16 x 16). */
const ICONS: Record<string, string> = {
  play: "M5 3.5v9l7-4.5z",
  pause: "M5 3.5h2v9H5zM9 3.5h2v9H9z",
  undo: "M6 4 3 7l3 3M3.5 7H10a3 3 0 0 1 0 6H7",
  redo: "m10 4 3 3-3 3M12.5 7H6a3 3 0 0 0 0 6h3",
  back: "M10 3 5 8l5 5",
  plus: "M8 3v10M3 8h10",
  stop: "M4.5 4.5h7v7h-7z",
  start: "M4 3.5v9M12 3.5v9l-6-4.5z",
  end: "M12 3.5v9M4 3.5v9l6-4.5z",
  split: "M8 2v12M5 5 3 8l2 3M11 5l2 3-2 3",
  trash: "M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5",
  send: "M3 8h9M8.5 4 12.5 8l-4 4",
  film: "M3 3h10v10H3zM3 6h10M3 10h10M6 3v10M10 3v10",
  folder: "M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z",
  eye: "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  mute: "M2.5 6h2.5L8 3.5v9L5 10H2.5zM11 6l3 4M14 6l-3 4",
  sound: "M2.5 6h2.5L8 3.5v9L5 10H2.5zM10.5 5.5a3.5 3.5 0 0 1 0 5M12.5 3.5a6.5 6.5 0 0 1 0 9",
  fit: "M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10",
  gear: "M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4",
  spark: "M8 2v3M8 11v3M2 8h3M11 8h3M4 4l2 2M10 10l2 2M12 4l-2 2M6 10l-2 2",
};
export function icon(name: keyof typeof ICONS | string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name] ?? "");
  if (name === "play" || name === "pause" || name === "stop") path.setAttribute("class", "solid");
  svg.append(path);
  return svg;
}

/** 75.4 -> "1:15.4"; with frames: "1:15:12" (minutes:seconds:frames). */
export function timecode(t: number, fps?: number): string {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  if (fps) {
    const whole = Math.floor(s + 1e-6);
    const f = Math.floor((s - whole) * fps + 1e-6);
    return `${m}:${String(whole % 60).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
  }
  return `${m}:${(s % 60).toFixed(1).padStart(4, "0")}`;
}

/** A time to show next to a field: "2.5s". */
export const secs = (t: number) => `${Number(t.toFixed(3))}s`;

export function ago(iso: string): string {
  const d = (Date.now() - Date.parse(iso)) / 1000;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  if (d < 86400 * 7) return `${Math.floor(d / 86400)} days ago`;
  return new Date(iso).toLocaleDateString();
}

let toasts: HTMLElement | undefined;
/** A short message in the corner. Problems stay longer than news. */
export function toast(text: string, kind: "info" | "error" = "info"): void {
  toasts ??= document.body.appendChild(el("div", { class: "toasts", role: "status", "aria-live": "polite" }));
  const t = el("div", { class: `toast ${kind}` }, text);
  toasts.append(t);
  setTimeout(() => t.classList.add("leaving"), kind === "error" ? 6000 : 2800);
  setTimeout(() => t.remove(), kind === "error" ? 6400 : 3200);
}

/** True while the user is typing somewhere (so shortcut keys leave the keystroke alone). */
export const typing = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
};
