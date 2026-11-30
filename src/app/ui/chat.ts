// Chat with the editor (Claude): what you asked, what it said, and each step it took on the way
// (with the frames it looked at). In Plan mode it only looks and writes a storyboard; in Edit mode it
// changes the edit. Everything comes from the project's chat log, live over the event stream.
import type { ChatEntry, Mode } from "./api.ts";
import { el, icon } from "./dom.ts";

export type ChatHost = {
  onSend(message: string, mode: Mode): Promise<void>;
  onStop(): void;
  onNew(): void;
  imageUrl(name: string): string;
};

const SUGGESTIONS: Record<Mode, string[]> = {
  edit: ["Cut the long pauses", "Add captions", "Introduce the speaker with a lower third", "Tighten the first ten seconds"],
  plan: ["Plan a 30-second highlight from this footage", "Plan a vertical short with a strong hook", "Plan a tutorial with chapter titles"],
};

const TOOL_NAMES: Record<string, string> = {
  read_timeline: "read the edit",
  edit_timeline: "changed the edit",
  write_timeline: "rewrote the edit",
  verify_timeline: "checked the edit",
  grab_frame: "looked at a frame",
  look: "looked at the edit",
  filmstrip: "looked along the edit",
  list_media: "listed the media",
  add_media: "added media",
  media_card: "read about the media",
  describe_media: "described the media",
  analyze_media: "analysed the media",
  transcribe_media: "transcribed",
  read_transcript: "read the transcript",
  search_transcript: "searched the transcript",
  add_captions: "added captions",
  search_media: "searched stock media",
  fetch_media: "fetched stock media",
  list_graphics: "looked at graphics",
  preview_graphic: "previewed a graphic",
  add_graphic: "added a graphic",
  docs: "read a guide",
  storyboard_write: "wrote the storyboard",
  storyboard_read: "read the storyboard",
  undo: "undid",
  history: "read the history",
};

/** Paragraphs, lists, **bold** and `code`, built as elements (never as HTML). */
export function richText(text: string): HTMLElement {
  const box = el("div", { class: "rich" });
  const inline = (line: string): (Node | string)[] => {
    const out: (Node | string)[] = [];
    const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    for (const m of line.matchAll(re)) {
      out.push(line.slice(last, m.index));
      const s = m[0];
      out.push(s.startsWith("**") ? el("strong", {}, s.slice(2, -2)) : el("code", {}, s.slice(1, -1)));
      last = m.index + s.length;
    }
    out.push(line.slice(last));
    return out;
  };
  for (const block of text.trim().split(/\n\s*\n/)) {
    const lines = block.split("\n");
    if (lines.every((l) => /^\s*([-*]|\d+\.)\s+/.test(l))) {
      const ordered = /^\s*\d+\./.test(lines[0]!);
      const list = el(ordered ? "ol" : "ul", {});
      for (const l of lines) list.append(el("li", {}, ...inline(l.replace(/^\s*([-*]|\d+\.)\s+/, ""))));
      box.append(list);
    } else if (/^#{1,4}\s/.test(lines[0]!)) {
      box.append(el("p", { class: "heading" }, ...inline(lines[0]!.replace(/^#+\s*/, ""))));
      if (lines.length > 1) box.append(el("p", {}, ...lines.slice(1).flatMap((l, i) => [...(i ? [el("br")] : []), ...inline(l)])));
    } else box.append(el("p", {}, ...lines.flatMap((l, i) => [...(i ? [el("br")] : []), ...inline(l)])));
  }
  return box;
}

export class ChatPanel {
  readonly root: HTMLElement;
  private readonly log: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly sendButton: HTMLButtonElement;
  private readonly modeButtons: Record<Mode, HTMLButtonElement>;
  private readonly host: ChatHost;
  private mode: Mode = "edit";
  private busy = false;
  private steps: { box: HTMLDetailsElement; list: HTMLElement; count: number } | undefined;
  /** This turn's groups of steps, folded away when it ends. */
  private turnSteps: HTMLDetailsElement[] = [];
  private entries: ChatEntry[] = [];

  constructor(host: ChatHost) {
    this.host = host;
    const modeButton = (m: Mode, label: string, title: string) =>
      el("button", { class: "seg", title, "aria-pressed": String(m === this.mode), onclick: () => this.setMode(m) }, label);
    this.modeButtons = { edit: modeButton("edit", "Edit", "The editor changes the edit"), plan: modeButton("plan", "Plan", "The editor looks at your media and writes a storyboard first, changing nothing") };
    this.log = el("div", { class: "chat-log", "aria-live": "polite" });
    this.input = el("textarea", {
      rows: 2,
      placeholder: "Tell the editor what to change…",
      "aria-label": "Message to the editor",
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          void this.send();
        }
      },
      oninput: () => this.grow(),
    });
    this.sendButton = el("button", { class: "primary send", title: "Send (Enter)", onclick: () => (this.busy ? this.host.onStop() : void this.send()) }, icon("send"));
    this.root = el(
      "section",
      { class: "chat", "aria-label": "Chat with the editor" },
      el(
        "header",
        { class: "chat-head" },
        el("div", { class: "chat-title" }, icon("spark"), "Editor"),
        el("div", { class: "segmented", role: "group", "aria-label": "Mode" }, this.modeButtons.edit, this.modeButtons.plan),
        el("button", { class: "ghost small", title: "Start a new conversation (the editor forgets this one)", onclick: () => this.host.onNew() }, "New"),
      ),
      this.log,
      el("div", { class: "composer" }, this.input, this.sendButton),
    );
  }

  private grow(): void {
    this.input.style.height = "auto";
    this.input.style.height = `${Math.min(this.input.scrollHeight, 200)}px`;
  }

  setMode(m: Mode): void {
    this.mode = m;
    for (const [k, b] of Object.entries(this.modeButtons)) b.setAttribute("aria-pressed", String(k === m));
    this.input.placeholder = m === "plan" ? "Describe the video you want: the editor plans it first…" : "Tell the editor what to change…";
    if (!this.entries.length) this.empty();
  }

  private async send(text = this.input.value): Promise<void> {
    const message = text.trim();
    if (!message || this.busy) return;
    this.input.value = "";
    this.grow();
    try {
      await this.host.onSend(message, this.mode);
    } catch {
      this.input.value = message; // give it back to try again
    }
  }

  focus(): void {
    this.input.focus();
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.root.classList.toggle("busy", busy);
    this.sendButton.replaceChildren(icon(busy ? "stop" : "send"));
    this.sendButton.title = busy ? "Stop" : "Send (Enter)";
    this.sendButton.classList.toggle("danger", busy);
    if (busy) this.thinking();
    else {
      this.log.querySelector(".thinking")?.remove();
      this.foldSteps();
    }
  }

  /** Close the last turn's steps once it's done (they stay a click away). */
  private foldSteps(): void {
    for (const box of this.turnSteps) box.open = false;
    this.turnSteps = [];
  }

  private thinking(): void {
    if (this.log.querySelector(".thinking")) return;
    this.log.append(el("div", { class: "thinking" }, el("span", { class: "dots" }, el("i"), el("i"), el("i")), "Working"));
    this.scrollDown();
  }

  setEntries(entries: ChatEntry[]): void {
    this.entries = [];
    this.steps = undefined;
    this.turnSteps = [];
    this.log.replaceChildren();
    for (const e of entries) this.add(e, false);
    if (!entries.length) this.empty();
    this.foldSteps();
    if (this.busy) this.thinking();
    this.scrollDown();
  }

  private empty(): void {
    this.log.replaceChildren(
      el(
        "div",
        { class: "chat-empty" },
        el("p", {}, this.mode === "plan" ? "Describe the video. The editor looks at your media and writes a storyboard for you to approve." : "Ask for a change in your own words. The editor looks at the edit, makes the change, and checks it."),
        el("div", { class: "chips" }, ...SUGGESTIONS[this.mode].map((s) => el("button", { class: "chip", onclick: () => void this.send(s) }, s))),
      ),
    );
  }

  add(e: ChatEntry, live = true): void {
    if (this.entries.some((x) => x.n === e.n)) return;
    if (!this.entries.length) this.log.replaceChildren();
    this.entries.push(e);
    const atBottom = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 80;
    const thinking = this.log.querySelector(".thinking");
    thinking?.remove();
    if (e.kind !== "step") this.steps = undefined;
    switch (e.kind) {
      case "user":
        this.log.append(el("div", { class: "msg user" }, e.mode === "plan" ? el("span", { class: "tag" }, "Plan") : null, richText(e.text)));
        break;
      case "reply":
        this.log.append(el("div", { class: "msg reply" }, richText(e.text)));
        break;
      case "step": {
        if (!this.steps) {
          const list = el("div", { class: "steps-list" });
          const box = el("details", { class: "steps", open: true }, el("summary", {}, "1 step"), list);
          this.steps = { box, list, count: 0 };
          this.turnSteps.push(box);
          this.log.append(box);
        }
        this.steps.count++;
        this.steps.box.querySelector("summary")!.textContent = `${this.steps.count} step${this.steps.count === 1 ? "" : "s"}`;
        const name = TOOL_NAMES[e.tool] ?? e.tool.replace(/_/g, " ");
        this.steps.list.append(
          el(
            "div",
            { class: `step${e.ok ? "" : " failed"}` },
            el("div", { class: "step-line" }, el("span", { class: "step-mark" }, e.ok ? "✓" : "✕"), el("span", { class: "step-name" }, name), el("span", { class: "step-text", title: e.text }, e.text), el("span", { class: "step-ms" }, `${(e.ms / 1000).toFixed(1)}s`)),
            e.images.length
              ? el(
                  "div",
                  { class: "step-frames" },
                  ...e.images.map((im) =>
                    el("img", { src: this.host.imageUrl(im.name), alt: im.label, title: im.label, loading: "lazy", onclick: () => lightbox(this.host.imageUrl(im.name), im.label) }),
                  ),
                )
              : null,
          ),
        );
        break;
      }
      case "end": {
        const [a, b] = e.revs;
        const what = b !== a ? `revision ${a} → ${b}` : "no change to the edit";
        this.log.append(el("div", { class: `msg end${e.ok ? "" : " failed"}` }, `${what} · ${e.turns} turn${e.turns === 1 ? "" : "s"} · $${e.costUsd.toFixed(2)}${e.error ? ` · ${e.error}` : ""}`));
        this.foldSteps();
        break;
      }
      case "note":
        this.log.append(el("div", { class: "msg note" }, e.text));
        break;
      case "new":
        this.log.append(el("div", { class: "divider" }, el("span", {}, "New conversation")));
        break;
    }
    if (this.busy && live) this.thinking();
    if (atBottom || !live || e.kind === "user") this.scrollDown();
  }

  private scrollDown(): void {
    this.log.scrollTop = this.log.scrollHeight;
  }
}

/** A picture over everything, closed by a click or Escape. */
export function lightbox(src: string, label: string): void {
  const close = () => {
    box.remove();
    document.removeEventListener("keydown", key);
  };
  const key = (e: KeyboardEvent) => e.key === "Escape" && close();
  const box = el("div", { class: "lightbox", onclick: close, role: "dialog", "aria-label": label }, el("figure", {}, el("img", { src, alt: label }), el("figcaption", {}, label)));
  document.addEventListener("keydown", key);
  document.body.append(box);
}
