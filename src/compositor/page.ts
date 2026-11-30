// The compositor: runs in the browser and draws the timeline at any moment.
//
//   await window.studio.load(timeline, assets)   // assets: media id -> url and facts, from the engine
//   await window.studio.renderFrame(t)   // resolves once the frame at t is on screen
//
// The same page runs live in the app's preview player (src/app/ui/player.ts), so it never depends on
// the driver.
// Drawing rules (kept in step with docs/RENDERING.md):
//   - the canvas is width x height, filled with the background (default black)
//   - tracks draw in order, later tracks on top; hidden tracks don't draw; audio never draws
//   - an item shows while start <= t < end; inside a nest, times count from the nest's start
//   - clips are fitted inside the canvas (contain), centred; text is centred; graphics draw across
//     the whole canvas from their template, at the time since they started; then each item's
//     transform applies about its own centre: move by x/y px, rotate, scale, opacity
import { renderGraphic, resolveGraphic, type Resolved } from "../graphics/registry.ts";
import type { Graphic, Item, Media, Text, Timeline, Track, Transform } from "../timeline/model.ts";
import { render } from "./dom.ts";

export type FrameResult = { t: number; warnings: string[] };
/** How to reach a media file, from the engine (kept in step with src/render/renderer.ts). */
export type Asset = { url: string; width?: number; height?: number; fps?: number; frames?: number };

type Visual = Exclude<Item, { kind: "audio" }>;

const DEFAULT_TEXT = { font: "system-ui, -apple-system, 'Segoe UI', sans-serif", size: 64, weight: 600, color: "#ffffff", align: "center" };
const EPS = 1e-9;

let timeline: Timeline | undefined;
let assets: Record<string, Asset> = {};
let media = new Map<string, Media>();
let pixelRatio: number | undefined; // canvas pixels per CSS pixel; default: the screen's
const stage = document.createElement("div");
const elements = new Map<string, HTMLElement>(); // item id -> its element, reused across frames
const loading = new Map<string, Promise<void>>(); // media element id -> ready
const broken = new Map<string, string>(); // item id -> why it can't draw

stage.id = "stage";
document.body.append(stage);

function transform(t: Transform): string {
  const parts: string[] = [];
  if (t.x || t.y) parts.push(`translate(${t.x ?? 0}px, ${t.y ?? 0}px)`);
  if (t.rotation) parts.push(`rotate(${t.rotation}deg)`);
  if (t.scale !== undefined && t.scale !== 1) parts.push(`scale(${t.scale})`);
  return parts.join(" ");
}

function applyTransform(el: HTMLElement, t: Transform): void {
  el.style.transform = transform(t);
  el.style.opacity = t.opacity === undefined ? "" : String(t.opacity);
}

/** Fit w x h inside the canvas (contain) and centre it. */
function fit(el: HTMLElement, w: number, h: number): void {
  const tl = timeline!;
  const k = Math.min(tl.width / w, tl.height / h);
  const fw = w * k;
  const fh = h * k;
  Object.assign(el.style, { width: `${fw}px`, height: `${fh}px`, left: `${(tl.width - fw) / 2}px`, top: `${(tl.height - fh) / 2}px` });
}

// ---------- items ----------

function clipElement(item: Extract<Item, { kind: "clip" }>, m: Media): HTMLElement {
  let el = elements.get(item.id);
  if (el) return el;
  const asset = assets[m.id]!;
  if (m.kind === "image") {
    const img = document.createElement("img");
    img.decoding = "sync";
    img.src = asset.url;
    loading.set(item.id, img.decode().then(() => fit(img, m.width ?? img.naturalWidth, m.height ?? img.naturalHeight)));
    el = img;
  } else {
    // Video frames come from the engine, decoded by ffmpeg at the size they're drawn, and are painted
    // onto a canvas. Exact frames, every time, with no dependence on the browser's media pipeline.
    const canvas = document.createElement("canvas");
    const w = m.width ?? asset.width!;
    const h = m.height ?? asset.height!;
    fit(canvas, w, h);
    const dpr = pixelRatio ?? (window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(parseFloat(canvas.style.width) * dpr));
    canvas.height = Math.max(1, Math.round(parseFloat(canvas.style.height) * dpr));
    loading.set(item.id, Promise.resolve());
    el = canvas;
  }
  el.className = "item clip";
  elements.set(item.id, el);
  return el;
}

/** Paint the source frame for timeline time `local` (relative to the clip's parent) onto the clip's canvas. */
async function seek(canvas: HTMLCanvasElement, item: Extract<Item, { kind: "clip" }>, m: Media, local: number): Promise<void> {
  const asset = assets[m.id]!;
  const fps = asset.fps ?? m.fps ?? timeline!.fps;
  const source = (item.sourceStart ?? 0) + (local - item.start);
  const last = (asset.frames ?? Infinity) - 1;
  const n = Math.max(0, Math.min(Math.floor(source * fps + 1e-6), last));
  if (canvas.dataset.frame === String(n)) return;
  const res = await fetch(`${asset.url}/${n}?w=${canvas.width}&h=${canvas.height}`);
  if (!res.ok) throw new Error(`couldn't get frame ${n} of ${m.file}: ${await res.text()}`);
  const rgba = new Uint8ClampedArray(await res.arrayBuffer());
  // a CPU-backed canvas: its pixels are part of the page the moment they're written, so a capture
  // can't catch it half-updated (GPU-backed canvases reach the screen later, and not always)
  canvas.getContext("2d", { willReadFrequently: true })!.putImageData(new ImageData(rgba, canvas.width, canvas.height), 0, 0);
  canvas.dataset.frame = String(n);
}

/** A full-canvas box that centres its content, so transforms turn and scale about the content's centre. */
function centred(id: string, kind: string): { box: HTMLElement; inner: HTMLElement } {
  let box = elements.get(id);
  if (!box) {
    box = document.createElement("div");
    box.className = `item centred ${kind}`;
    box.append(document.createElement("span"));
    elements.set(id, box);
  }
  return { box, inner: box.firstElementChild as HTMLElement };
}

function textElement(item: Text): HTMLElement {
  const { box, inner } = centred(item.id, "text");
  const tl = timeline!;
  inner.textContent = item.content;
  Object.assign(inner.style, {
    fontFamily: item.font ? `"${item.font.replace(/"/g, "")}", ${DEFAULT_TEXT.font}` : DEFAULT_TEXT.font,
    fontSize: `${item.size ?? DEFAULT_TEXT.size}px`,
    fontWeight: String(item.weight ?? DEFAULT_TEXT.weight),
    color: item.color ?? DEFAULT_TEXT.color,
    // the outline is drawn under the letters (paint-order), so it thickens the edge without eating the
    // fill; half of it spills outwards, so letters and words are opened up to keep their gaps
    webkitTextStroke: item.outline ? `${Math.max(1, (item.size ?? DEFAULT_TEXT.size) * 0.12)}px ${item.outline}` : "",
    paintOrder: item.outline ? "stroke fill" : "",
    letterSpacing: item.outline ? "0.03em" : "",
    wordSpacing: item.outline ? "0.12em" : "",
    textAlign: item.align ?? DEFAULT_TEXT.align,
    maxWidth: `${tl.width * 0.9}px`,
  });
  return box;
}

const resolved = new Map<string, { key: string; r: Resolved }>(); // item id -> its template and props

/** A graphic drawn from its template at `local` (time in its parent); a labelled box if it can't be. */
function graphicElement(item: Graphic, local: number, warnings: string[]): HTMLElement {
  const key = `${item.template}\u0000${JSON.stringify(item.props ?? {})}`;
  let entry = resolved.get(item.id);
  if (!entry || entry.key !== key) {
    entry = { key, r: resolveGraphic(item.template, item.props) };
    resolved.set(item.id, entry);
  }
  const r = entry.r;
  if (!r.ok) {
    warnings.push(`${item.id}: ${r.error}`);
    const { box, inner } = centred(item.id, "graphic missing");
    inner.textContent = item.template;
    return box;
  }
  let box = elements.get(item.id);
  if (!box || box.classList.contains("missing")) {
    box = document.createElement("div");
    box.className = "item graphic";
    elements.set(item.id, box);
  }
  const tl = timeline!;
  try {
    render(renderGraphic(r, { t: local - item.start, duration: item.end - item.start, fps: tl.fps, width: tl.width, height: tl.height }), box);
  } catch (e) {
    warnings.push(`${item.id}: ${item.template} failed to draw: ${e instanceof Error ? e.message : String(e)}`);
    box.replaceChildren();
  }
  return box;
}

// ---------- the scene ----------

type Pending = Promise<void>[];

function drawTracks(tracks: Track[], local: number, into: ParentNode, pending: Pending, warnings: string[]): void {
  for (const track of tracks) {
    if (track.hidden) continue;
    for (const item of track.items) {
      if (item.kind === "audio" || local < item.start - EPS || local >= item.end - EPS) continue;
      drawItem(item, local, into, pending, warnings);
    }
  }
}

function drawItem(item: Visual, local: number, into: ParentNode, pending: Pending, warnings: string[]): void {
  if (item.kind === "nest") {
    let group = elements.get(item.id);
    if (!group) {
      group = document.createElement("div");
      group.className = "nest";
      elements.set(item.id, group);
    }
    group.replaceChildren();
    applyTransform(group, item);
    into.append(group);
    drawTracks(item.tracks, local - item.start, group, pending, warnings);
    return;
  }
  if (item.kind === "text") {
    const el = textElement(item);
    applyTransform(el, item);
    into.append(el);
    return;
  }
  if (item.kind === "graphic") {
    const el = graphicElement(item, local, warnings);
    applyTransform(el, item);
    into.append(el);
    return;
  }
  const m = media.get(item.media);
  if (!m || !assets[m.id]) {
    warnings.push(`${item.id}: media ${item.media} isn't available`);
    return;
  }
  if (broken.has(item.id)) {
    warnings.push(`${item.id}: ${broken.get(item.id)}`);
    return;
  }
  const el = clipElement(item, m);
  applyTransform(el, item);
  into.append(el);
  const ready = loading.get(item.id)!;
  pending.push(
    ready
      .then(() => (el instanceof HTMLCanvasElement ? seek(el, item, m, local) : undefined))
      .catch((e: unknown) => {
        const why = e instanceof Error ? e.message : String(e);
        broken.set(item.id, why);
        warnings.push(`${item.id}: ${why}`);
        el.remove();
      }),
  );
}

async function renderFrame(t: number): Promise<FrameResult> {
  if (!timeline) throw new Error("load a timeline first");
  const warnings: string[] = [];
  const pending: Pending = [];
  const layer = document.createDocumentFragment();
  drawTracks(timeline.tracks, t, layer, pending, warnings);
  stage.replaceChildren(layer);
  await Promise.all(pending);
  await document.fonts.ready;
  // No wait for paint: the driver's screenshot waits for a fresh frame of the page as it is now.
  return { t, warnings: [...new Set(warnings)] };
}

/**
 * Show a timeline. `opts.pixelRatio` sets how many pixels video is decoded at per CSS pixel: the app's
 * preview shows the stage scaled down, so it asks for fewer pixels than the screen has.
 */
async function load(tl: Timeline, mediaAssets: Record<string, Asset>, opts: { pixelRatio?: number } = {}): Promise<void> {
  elements.clear();
  resolved.clear();
  loading.clear();
  broken.clear();
  timeline = tl;
  assets = mediaAssets;
  pixelRatio = opts.pixelRatio && opts.pixelRatio > 0 ? opts.pixelRatio : undefined;
  media = new Map(tl.media.map((m) => [m.id, m]));
  Object.assign(stage.style, { width: `${tl.width}px`, height: `${tl.height}px`, background: tl.background ?? "#000000" });
  stage.replaceChildren();
}

declare global {
  interface Window {
    studio: { load: typeof load; renderFrame: typeof renderFrame; ready: true };
  }
}
window.studio = { load, renderFrame, ready: true };
