// The side panels: the project's media, the selected item's settings, the history of revisions, and the
// storyboard the editor wrote in Plan mode.
import type { Item, Op, ProjectView, Timeline } from "./api.ts";
import { ago, el, icon, secs, toast } from "./dom.ts";
import { placeMedia } from "./place.ts";

export type PanelHost = {
  onOps(ops: Op[]): Promise<boolean>;
  onAddFiles(): void;
  onRestore(rev: number): void;
  onBuild(): void;
  onSeek(t: number): void;
  time(): number;
  thumbUrl(mediaId: string): string;
};

// ---------- media ----------

export function mediaPanel(view: ProjectView, host: PanelHost): HTMLElement {
  const tl = view.timeline;
  const uses = new Map<string, number>();
  const count = (tracks: Timeline["tracks"]) => {
    for (const t of tracks)
      for (const i of t.items) {
        if (i.kind === "clip" || i.kind === "audio") uses.set(i.media, (uses.get(i.media) ?? 0) + 1);
        if (i.kind === "nest") count(i.tracks);
      }
  };
  count(tl.tracks);
  const list = tl.media.map((m) =>
    el(
      "div",
      { class: "media-row" },
      m.kind === "audio" ? el("div", { class: "media-thumb audio" }, icon("sound")) : el("img", { class: "media-thumb", src: host.thumbUrl(m.id), alt: "", loading: "lazy" }),
      el(
        "div",
        { class: "media-info" },
        el("div", { class: "media-name", title: m.file }, m.file.split("/").pop()!),
        el("div", { class: "muted" }, [m.kind, m.duration ? secs(m.duration) : null, m.width && m.height ? `${m.width}×${m.height}` : null, uses.get(m.id) ? `in the edit ×${uses.get(m.id)}` : null].filter(Boolean).join(" · ")),
      ),
      el(
        "button",
        {
          class: "ghost icon-only",
          title: "Put it in the edit at the playhead",
          "aria-label": `Add ${m.file} to the edit`,
          onclick: () => void host.onOps(placeMedia(tl, m.id, host.time())),
        },
        icon("plus"),
      ),
    ),
  );
  return el(
    "div",
    { class: "panel media" },
    el("button", { class: "primary wide", onclick: () => host.onAddFiles() }, icon("folder"), "Add files"),
    el("p", { class: "hint" }, "Or drop video, pictures and sound on the window."),
    list.length ? el("div", { class: "media-list" }, ...list) : el("p", { class: "empty" }, "No media yet."),
  );
}

// ---------- the selected item ----------

type Field = { key: string; label: string; type: "number" | "text" | "textarea" | "json" | "select"; options?: string[]; step?: number; hint?: string };
const TRANSFORM: Field[] = [
  { key: "x", label: "Move x", type: "number", hint: "px" },
  { key: "y", label: "Move y", type: "number", hint: "px" },
  { key: "scale", label: "Scale", type: "number", step: 0.05 },
  { key: "rotation", label: "Rotate", type: "number", hint: "°" },
  { key: "opacity", label: "Opacity", type: "number", step: 0.05, hint: "0–1" },
];
const TIME: Field[] = [
  { key: "start", label: "Start", type: "number", hint: "s" },
  { key: "end", label: "End", type: "number", hint: "s" },
];
const FIELDS: Record<Item["kind"], Field[]> = {
  clip: [...TIME, { key: "sourceStart", label: "From", type: "number", hint: "s into the file" }, { key: "volume", label: "Volume", type: "number", step: 0.1, hint: "1 = as recorded" }, ...TRANSFORM],
  text: [
    { key: "content", label: "Text", type: "textarea" },
    ...TIME,
    { key: "size", label: "Size", type: "number", hint: "px" },
    { key: "weight", label: "Weight", type: "number", step: 100, hint: "100–1000" },
    { key: "color", label: "Colour", type: "text", hint: "#fff" },
    { key: "outline", label: "Outline", type: "text", hint: "colour" },
    { key: "font", label: "Font", type: "text" },
    { key: "align", label: "Align", type: "select", options: ["", "left", "center", "right"] },
    ...TRANSFORM,
  ],
  graphic: [...TIME, { key: "props", label: "Props", type: "json" }, ...TRANSFORM],
  audio: [...TIME, { key: "sourceStart", label: "From", type: "number", hint: "s into the file" }, { key: "gain", label: "Gain", type: "number", hint: "dB" }],
  nest: [...TIME, ...TRANSFORM],
};

function findItem(tl: Timeline, id: string): Item | undefined {
  const walk = (tracks: Timeline["tracks"]): Item | undefined => {
    for (const t of tracks)
      for (const i of t.items) {
        if (i.id === id) return i;
        if (i.kind === "nest") {
          const f = walk(i.tracks);
          if (f) return f;
        }
      }
    return undefined;
  };
  return walk(tl.tracks);
}

export function itemPanel(view: ProjectView, sel: string | null, host: PanelHost): HTMLElement {
  const item = sel ? findItem(view.timeline, sel) : undefined;
  if (!item) return el("div", { class: "panel item" }, el("p", { class: "empty" }, "Select something in the timeline to change it here."));
  const values = item as unknown as Record<string, unknown>;
  const apply = (f: Field, raw: string) => {
    let value: unknown;
    if (raw.trim() === "") value = undefined;
    else if (f.type === "number") {
      value = Number(raw);
      if (!Number.isFinite(value)) return toast(`${f.label} must be a number`, "error");
    } else if (f.type === "json") {
      try {
        value = JSON.parse(raw);
      } catch {
        return toast("Props must be JSON, like {\"title\": \"Hello\"}", "error");
      }
    } else value = raw;
    if (JSON.stringify(value) === JSON.stringify(values[f.key])) return;
    if (value === undefined && (f.key === "start" || f.key === "end" || f.key === "content")) return toast(`${f.label} can't be empty`, "error");
    void host.onOps([value === undefined ? { op: "update", id: item.id, unset: [f.key] } : { op: "update", id: item.id, set: { [f.key]: value } }]);
  };
  const field = (f: Field) => {
    const current = values[f.key];
    const text = current === undefined ? "" : f.type === "json" ? JSON.stringify(current, null, 1) : String(current);
    let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    if (f.type === "textarea" || f.type === "json") {
      input = el("textarea", { value: text, rows: f.type === "json" ? 8 : 3, spellcheck: f.type !== "json", class: f.type === "json" ? "code" : "" });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.target as HTMLElement).blur();
      });
    } else if (f.type === "select") input = el("select", {}, ...f.options!.map((o) => el("option", { value: o, selected: o === text }, o || "default")));
    else input = el("input", { type: f.type === "number" ? "number" : "text", value: text, step: f.step ?? (f.key === "start" || f.key === "end" ? 1 / view.timeline.fps : "any"), placeholder: f.hint ?? "" });
    input.addEventListener("change", () => apply(f, input.value));
    input.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Enter" && input.tagName === "INPUT") input.blur();
      e.stopPropagation(); // typing here isn't a shortcut
    });
    return el("label", { class: `field ${f.type}` }, el("span", {}, f.label), input);
  };
  const what = item.kind === "graphic" ? item.template : item.kind === "clip" || item.kind === "audio" ? view.timeline.media.find((m) => m.id === item.media)?.file.split("/").pop() : undefined;
  return el(
    "div",
    { class: "panel item" },
    el("div", { class: "item-head" }, el("span", { class: `kind-dot kind-${item.kind}` }), el("strong", {}, item.kind), el("span", { class: "muted" }, item.id), what ? el("span", { class: "muted ellipsis", title: what }, what) : null),
    el("div", { class: "fields" }, ...FIELDS[item.kind].map(field)),
    el(
      "div",
      { class: "row" },
      el("button", { class: "ghost", onclick: () => host.onSeek(item.start) }, "Go to start"),
      el("button", { class: "ghost danger", onclick: () => void host.onOps([{ op: "remove", id: item.id }]) }, icon("trash"), "Delete"),
    ),
  );
}

// ---------- history ----------

export function historyPanel(view: ProjectView, host: PanelHost): HTMLElement {
  const rows = [...view.history].reverse().map((h) =>
    el(
      "div",
      { class: `history-row${h.rev === view.rev ? " current" : ""}` },
      el("div", { class: "history-top" }, el("strong", {}, `${h.rev}`), el("span", { class: `by by-${h.by}` }, h.by === "agent" ? "editor" : h.by), el("span", { class: "muted" }, ago(h.at))),
      el("div", { class: "history-summary" }, h.summary),
      h.rev !== view.rev ? el("button", { class: "ghost small", onclick: () => host.onRestore(h.rev) }, "Go back to this") : el("span", { class: "muted small" }, "now"),
    ),
  );
  return el("div", { class: "panel history" }, ...rows);
}

// ---------- the storyboard ----------

export function planPanel(view: ProjectView, host: PanelHost): HTMLElement {
  const sb = view.storyboard;
  if (!sb)
    return el(
      "div",
      { class: "panel plan" },
      el("p", { class: "empty" }, "No storyboard yet. Switch the chat to Plan and describe the video you want: the editor looks at your media and writes one for you to approve."),
    );
  return el(
    "div",
    { class: "panel plan" },
    el("div", { class: "row" }, el("strong", {}, `Storyboard v${sb.version}`), el("span", { class: `pill${sb.approved ? " ok" : ""}` }, sb.approved ? "approved" : "draft")),
    el("pre", { class: "storyboard" }, sb.text),
    el("button", { class: "primary wide", onclick: () => host.onBuild() }, icon("film"), sb.approved ? "Build it again" : "Approve and build"),
  );
}
