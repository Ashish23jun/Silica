// The timeline: tracks as rows (the top row draws on top, as in the edit), items as blocks you can
// select, drag to move (in time or onto another track) and trim by their edges. Edges snap to other
// items, the playhead and the start. Every change goes to the engine as one batch of edits, which
// checks it; if it's refused, the blocks go back to where they were.
import type { Item, Op, ProjectView, Timeline } from "./api.ts";
import { el, icon, secs, timecode } from "./dom.ts";

export type TimelineHost = {
  onSeek(t: number): void;
  onSelect(id: string | null): void;
  /** Send edits; resolves true if they were applied. */
  onOps(ops: Op[]): Promise<boolean>;
  thumbUrl(mediaId: string): string;
};

const HEAD = 132; // px: the track names column
const SNAP_PX = 8;
const MIN_PPS = 2;
const MAX_PPS = 600;
const LABEL: Record<Item["kind"], string> = { clip: "clip", text: "text", graphic: "graphic", audio: "audio", nest: "nest" };

type Drag = {
  item: Item;
  el: HTMLElement;
  mode: "move" | "start" | "end";
  x0: number;
  y0: number;
  track: string;
  toTrack: string;
  start: number;
  end: number;
  moved: boolean;
  /** Where the source can go to, for clips and sound: [earliest start, latest end]. */
  limits: [number, number];
  snaps: number[];
};

/** On the nearest frame, written as timeline.tsx writes it (6 decimals, within the lint's tolerance). */
const round = (t: number, fps: number) => Number((Math.round(t * fps) / fps).toFixed(6));

export class TimelineView {
  readonly root: HTMLElement;
  private readonly scroll: HTMLElement;
  private readonly content: HTMLElement;
  private readonly playhead: HTMLElement;
  private readonly zoomInput: HTMLInputElement;
  private readonly tip: HTMLElement;
  private readonly host: TimelineHost;
  private view: ProjectView | undefined;
  private sel: string | null = null;
  private pps = 60; // pixels per second
  private t = 0;
  private drag: Drag | undefined;
  private fitted = false;

  constructor(host: TimelineHost) {
    this.host = host;
    this.zoomInput = el("input", {
      type: "range",
      min: "0",
      max: "1000",
      class: "zoom",
      title: "Zoom (⌘ + scroll)",
      "aria-label": "Zoom",
      oninput: () => this.setZoom(this.sliderToPps(Number(this.zoomInput.value))),
    });
    this.playhead = el("div", { class: "tl-playhead" }, el("div", { class: "tl-playhead-cap" }));
    this.content = el("div", { class: "tl-content" });
    this.tip = el("div", { class: "tl-tip" });
    this.scroll = el("div", { class: "tl-scroll" }, this.content, this.tip);
    this.root = el(
      "section",
      { class: "timeline", "aria-label": "Timeline" },
      el(
        "div",
        { class: "tl-toolbar" },
        el("button", { class: "ghost", title: "Split at the playhead (S)", onclick: () => this.split() }, icon("split"), "Split"),
        el("button", { class: "ghost", title: "Delete (⌫)", onclick: () => this.remove() }, icon("trash"), "Delete"),
        el("button", { class: "ghost", title: "Add a track on top", onclick: () => void this.host.onOps([{ op: "addTrack" }]) }, icon("plus"), "Track"),
        el("span", { class: "spacer" }),
        el("button", { class: "ghost icon-only", title: "Fit the edit", "aria-label": "Fit the edit", onclick: () => this.fit() }, icon("fit")),
        this.zoomInput,
      ),
      this.scroll,
    );
    this.scroll.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    new ResizeObserver(() => {
      if (!this.fitted && this.view) this.fit();
    }).observe(this.scroll);
  }

  // ---------- zoom ----------

  private sliderToPps(v: number): number {
    return MIN_PPS * (MAX_PPS / MIN_PPS) ** (v / 1000);
  }
  private ppsToSlider(p: number): number {
    return (Math.log(p / MIN_PPS) / Math.log(MAX_PPS / MIN_PPS)) * 1000;
  }

  /** Zoom keeping the time under `anchorX` (px in the scroll box) where it is. */
  setZoom(pps: number, anchorX = this.scroll.clientWidth / 2): void {
    const next = Math.max(MIN_PPS, Math.min(MAX_PPS, pps));
    const at = (this.scroll.scrollLeft + anchorX - HEAD) / this.pps;
    this.pps = next;
    this.zoomInput.value = String(this.ppsToSlider(next));
    this.draw();
    this.scroll.scrollLeft = Math.max(0, at * this.pps + HEAD - anchorX);
  }

  zoomBy(factor: number): void {
    this.setZoom(this.pps * factor, this.xOf(this.t) - this.scroll.scrollLeft);
  }

  fit(): void {
    const w = this.scroll.clientWidth - HEAD - 24;
    if (w <= 0 || !this.view) return;
    this.fitted = true;
    this.setZoom(w / Math.max(this.view.duration, 5), 0);
    this.scroll.scrollLeft = 0;
  }

  private wheel(e: WheelEvent): void {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const box = this.scroll.getBoundingClientRect();
    this.setZoom(this.pps * Math.exp(-e.deltaY * 0.01), e.clientX - box.left);
  }

  // ---------- drawing ----------

  private xOf(t: number): number {
    return HEAD + t * this.pps;
  }
  private timeAt(clientX: number): number {
    const box = this.scroll.getBoundingClientRect();
    return Math.max(0, (clientX - box.left + this.scroll.scrollLeft - HEAD) / this.pps);
  }

  update(view: ProjectView, sel: string | null): void {
    const first = !this.view;
    this.view = view;
    this.sel = sel;
    if (this.drag) return; // drawn when the drag ends
    this.draw();
    if (first) this.fit();
  }

  select(sel: string | null): void {
    this.sel = sel;
    for (const b of this.content.querySelectorAll<HTMLElement>(".tl-item")) b.classList.toggle("selected", b.dataset.id === sel);
  }

  setTime(t: number, follow = false): void {
    this.t = t;
    const x = this.xOf(t);
    this.playhead.style.transform = `translateX(${x}px)`;
    if (follow) {
      const left = this.scroll.scrollLeft;
      const right = left + this.scroll.clientWidth;
      if (x > right - 40 || x < left + HEAD) this.scroll.scrollLeft = x - HEAD - 40;
    }
  }

  private draw(): void {
    const view = this.view;
    if (!view) return;
    const tl = view.timeline;
    const total = Math.max(view.duration + 10, 30);
    const width = this.xOf(total);
    this.content.style.width = `${width}px`;
    const rows = [...tl.tracks].reverse().map((track) => this.row(tl, track));
    this.content.replaceChildren(this.ruler(total), ...rows, this.playhead);
    if (!tl.tracks.length) this.content.append(el("div", { class: "tl-empty" }, "No tracks yet"));
    this.setTime(this.t);
  }

  private ruler(total: number): HTMLElement {
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    const step = steps.find((s) => s * this.pps >= 70) ?? 600;
    const ticks: HTMLElement[] = [];
    for (let t = 0; t <= total; t += step) {
      const label = step < 1 ? timecode(t) : timecode(t).replace(/\.0$/, "");
      ticks.push(el("div", { class: "tl-tick", style: { left: `${this.xOf(t)}px` } }, el("span", {}, label)));
    }
    const ruler = el("div", { class: "tl-ruler" }, el("div", { class: "tl-head tl-corner" }), ...ticks);
    ruler.addEventListener("pointerdown", (e) => this.scrub(e));
    return ruler;
  }

  private scrub(e: PointerEvent): void {
    if ((e.target as HTMLElement).closest(".tl-head")) return;
    e.preventDefault();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const go = (ev: PointerEvent) => this.host.onSeek(this.timeAt(ev.clientX));
    go(e);
    const move = (ev: PointerEvent) => go(ev);
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  }

  private row(tl: Timeline, track: Timeline["tracks"][number]): HTMLElement {
    const toggle = (field: "hidden" | "muted", on: boolean) =>
      void this.host.onOps([on ? { op: "update", id: track.id, set: { [field]: true } } : { op: "update", id: track.id, unset: [field] }]);
    const head = el(
      "div",
      { class: "tl-head" },
      el("span", { class: "tl-name", title: track.id }, track.name ?? track.id),
      el(
        "button",
        { class: `ghost icon-only small${track.hidden ? " off" : ""}`, title: track.hidden ? "Show this track" : "Hide this track's pictures", "aria-pressed": String(!!track.hidden), onclick: () => toggle("hidden", !track.hidden) },
        icon("eye"),
      ),
      el(
        "button",
        { class: `ghost icon-only small${track.muted ? " off" : ""}`, title: track.muted ? "Unmute" : "Mute this track", "aria-pressed": String(!!track.muted), onclick: () => toggle("muted", !track.muted) },
        icon(track.muted ? "mute" : "sound"),
      ),
    );
    const lane = el("div", { class: `tl-lane${track.hidden ? " hidden" : ""}${track.muted ? " muted" : ""}`, dataset: { track: track.id } });
    for (const item of track.items) lane.append(this.block(tl, item, track.id));
    lane.addEventListener("pointerdown", (e) => {
      if (e.target !== lane) return;
      this.host.onSelect(null);
      this.host.onSeek(this.timeAt(e.clientX));
    });
    return el("div", { class: "tl-row" }, head, lane);
  }

  private label(tl: Timeline, item: Item): string {
    if (item.kind === "text") return item.content || "text";
    if (item.kind === "graphic") return item.template;
    if (item.kind === "nest") return `nest (${item.tracks.length} tracks)`;
    const m = tl.media.find((x) => x.id === item.media);
    return m ? m.file.split("/").pop()! : item.media;
  }

  private block(tl: Timeline, item: Item, track: string): HTMLElement {
    const m = item.kind === "clip" ? tl.media.find((x) => x.id === item.media) : undefined;
    const b = el(
      "div",
      {
        class: `tl-item kind-${item.kind}${item.id === this.sel ? " selected" : ""}`,
        dataset: { id: item.id, track },
        title: `${LABEL[item.kind]} ${item.id}: ${secs(item.start)} to ${secs(item.end)}`,
        style: { left: `${item.start * this.pps}px`, width: `${Math.max(2, (item.end - item.start) * this.pps)}px` },
      },
      m && m.kind !== "audio" ? el("div", { class: "tl-thumbs", style: { backgroundImage: `url("${this.host.thumbUrl(m.id)}")` } }) : null,
      el("span", { class: "tl-label" }, this.label(tl, item)),
      el("div", { class: "tl-edge start" }),
      el("div", { class: "tl-edge end" }),
    );
    b.addEventListener("pointerdown", (e) => this.startDrag(e, item, b, track));
    b.addEventListener("dblclick", () => this.host.onSeek(item.start));
    return b;
  }

  // ---------- dragging ----------

  private startDrag(e: PointerEvent, item: Item, b: HTMLElement, track: string): void {
    if (e.button !== 0 || !this.view) return;
    e.preventDefault();
    e.stopPropagation();
    this.host.onSelect(item.id);
    const box = b.getBoundingClientRect();
    const x = e.clientX - box.left;
    const edge = Math.min(8, box.width / 3);
    const mode = item.kind === "nest" ? "move" : x < edge ? "start" : x > box.width - edge ? "end" : "move";
    const tl = this.view.timeline;
    // how far a clip or sound can stretch: not before the start of its file, nor past its end
    let limits: [number, number] = [0, Infinity];
    if (item.kind === "clip" || item.kind === "audio") {
      const from = item.sourceStart ?? 0;
      const media = tl.media.find((m) => m.id === item.media);
      limits = [item.start - from, media?.duration && media.kind !== "image" ? item.start + (media.duration - from) : Infinity];
    }
    const snaps = [0, this.t];
    for (const tr of tl.tracks) for (const it of tr.items) if (it.id !== item.id) snaps.push(it.start, it.end);
    this.drag = { item, el: b, mode, x0: e.clientX, y0: e.clientY, track, toTrack: track, start: item.start, end: item.end, moved: false, limits, snaps };
    b.setPointerCapture(e.pointerId);
    b.classList.add("dragging");
    const move = (ev: PointerEvent) => this.dragMove(ev);
    const up = (ev: PointerEvent) => {
      b.removeEventListener("pointermove", move);
      b.removeEventListener("pointerup", up);
      b.removeEventListener("pointercancel", up);
      void this.dragEnd(ev.type === "pointercancel");
    };
    b.addEventListener("pointermove", move);
    b.addEventListener("pointerup", up);
    b.addEventListener("pointercancel", up);
  }

  /** The nearest snap point to any of `times`, as a shift in seconds, if one is close enough. */
  private snap(times: number[], snaps: number[]): number {
    let best = 0;
    let bestPx = SNAP_PX;
    for (const t of times)
      for (const s of snaps) {
        const px = Math.abs(s - t) * this.pps;
        if (px < bestPx) {
          bestPx = px;
          best = s - t;
        }
      }
    return best;
  }

  private dragMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d || !this.view) return;
    const fps = this.view.timeline.fps;
    const dx = e.clientX - d.x0;
    if (!d.moved && Math.abs(dx) < 3 && Math.abs(e.clientY - d.y0) < 3) return;
    d.moved = true;
    const dt = dx / this.pps;
    const { item } = d;
    const len = item.end - item.start;
    if (d.mode === "move") {
      let s = Math.max(0, item.start + dt);
      s += this.snap([s, s + len], d.snaps);
      d.start = round(Math.max(0, s), fps);
      d.end = round(d.start + len, fps);
      const lane = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>(".tl-lane");
      if (lane?.dataset.track && lane.dataset.track !== d.toTrack) {
        d.toTrack = lane.dataset.track;
        lane.append(d.el);
      }
    } else if (d.mode === "start") {
      let s = item.start + dt;
      s += this.snap([s], d.snaps);
      d.start = round(Math.max(d.limits[0], 0, Math.min(s, item.end - 1 / fps)), fps);
    } else {
      let end = item.end + dt;
      end += this.snap([end], d.snaps);
      d.end = round(Math.min(d.limits[1], Math.max(end, item.start + 1 / fps)), fps);
    }
    Object.assign(d.el.style, { left: `${d.start * this.pps}px`, width: `${Math.max(2, (d.end - d.start) * this.pps)}px` });
    this.tip.textContent = d.mode === "move" ? timecode(d.start) : d.mode === "start" ? `start ${timecode(d.start)}` : `end ${timecode(d.end)}`;
    const box = this.scroll.getBoundingClientRect();
    Object.assign(this.tip.style, { display: "block", left: `${e.clientX - box.left + this.scroll.scrollLeft + 12}px`, top: `${e.clientY - box.top + this.scroll.scrollTop - 28}px` });
  }

  private async dragEnd(cancelled: boolean): Promise<void> {
    const d = this.drag;
    this.tip.style.display = "none";
    if (!d) return;
    d.el.classList.remove("dragging");
    const { item } = d;
    const ops: Op[] = [];
    if (!cancelled && d.moved) {
      if (d.mode === "move" && (d.start !== item.start || d.toTrack !== d.track))
        ops.push({ op: "move", id: item.id, ...(d.start !== item.start ? { start: d.start } : {}), ...(d.toTrack !== d.track ? { track: d.toTrack } : {}) });
      if (d.mode === "start" && d.start !== item.start) {
        const set: Record<string, number> = { start: d.start };
        if (item.kind === "clip" || item.kind === "audio") set.sourceStart = Math.max(0, Number(((item.sourceStart ?? 0) + (d.start - item.start)).toFixed(6)));
        ops.push({ op: "update", id: item.id, set });
      }
      if (d.mode === "end" && d.end !== item.end) ops.push({ op: "update", id: item.id, set: { end: d.end } });
    }
    if (ops.length) await this.host.onOps(ops);
    this.drag = undefined;
    this.draw(); // from the latest view: the edit as applied, or as it was if refused
  }

  // ---------- actions on the selection ----------

  private selected(): { item: Item; track: string } | undefined {
    if (!this.view || !this.sel) return undefined;
    for (const track of this.view.timeline.tracks) {
      const item = track.items.find((i) => i.id === this.sel);
      if (item) return { item, track: track.id };
    }
    return undefined;
  }

  /** Cut the selected item in two at the playhead. */
  split(): string | undefined {
    const found = this.selected();
    if (!found || !this.view) return "select something to split";
    const { item, track } = found;
    const t = round(this.t, this.view.timeline.fps);
    if (!(t > item.start && t < item.end)) return "put the playhead inside the selected item to split it";
    if (item.kind === "nest" || item.kind === "graphic") return `a ${item.kind} can't be split: shorten it, or add another`;
    const { id: _id, ...rest } = item;
    const second: Record<string, unknown> = { ...rest, start: t };
    if (item.kind === "clip" || item.kind === "audio") second.sourceStart = Number(((item.sourceStart ?? 0) + (t - item.start)).toFixed(6));
    void this.host.onOps([
      { op: "update", id: item.id, set: { end: t } },
      { op: "add", track, item: second },
    ]);
    return undefined;
  }

  remove(): string | undefined {
    const found = this.selected();
    if (!found) return "select something to delete";
    void this.host.onOps([{ op: "remove", id: found.item.id }]).then((ok) => ok && this.host.onSelect(null));
    return undefined;
  }
}
