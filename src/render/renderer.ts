// Draw frames of a timeline: our compositor page in headless Chrome, one screenshot per frame.
//
//   const r = await Renderer.open({ scale: 0.5 });
//   await r.load(timeline, projectDir);
//   const { png, warnings } = await r.frame(1.5);
//   await r.close();
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { probe } from "../media/ffmpeg.ts";
import { duration, type Timeline } from "../timeline/index.ts";
import { startServer, type Allowed, type MediaServer } from "./server.ts";

export type RenderOptions = {
  /** Output size relative to the timeline (0.5 = half width and height). Default 1. */
  scale?: number;
  /** A Chrome or Chromium binary. Default: $STUDIO_CHROME, else the installed Google Chrome. */
  chrome?: string;
};

/** What the compositor page exposes (see src/compositor/page.ts). */
type PageApi = {
  studio?: {
    ready: true;
    load(timeline: Timeline, assets: Record<string, Asset>): Promise<void>;
    renderFrame(t: number): Promise<{ t: number; warnings: string[] }>;
  };
};
/** What the page needs to draw a media file (kept in step with src/compositor/page.ts). */
export type Asset = { url: string; width?: number; height?: number; fps?: number; frames?: number };

export type Frame = { t: number; png: Buffer; width: number; height: number; warnings: string[] };

const ARGS = [
  "--force-color-profile=srgb", // the same colours on every machine
  "--hide-scrollbars",
  "--mute-audio",
  "--autoplay-policy=no-user-gesture-required",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
];

async function launch(chrome?: string): Promise<Browser> {
  const executablePath = chrome ?? process.env.STUDIO_CHROME;
  try {
    return await chromium.launch(executablePath ? { executablePath, args: ARGS } : { channel: "chrome", args: ARGS });
  } catch (e) {
    const why = (e as Error).message.split("\n")[0];
    throw new Error(`couldn't start Chrome to draw frames (${why}). Install Google Chrome, or set STUDIO_CHROME to a Chrome or Chromium binary.`);
  }
}

/** The files a timeline's pictures come from, with what the compositor needs to know about each video. */
export function mediaFiles(timeline: Timeline, baseDir: string): { files: Map<string, Allowed>; facts: Map<string, Omit<Asset, "url">>; warnings: string[] } {
  const files = new Map<string, Allowed>();
  const facts = new Map<string, Omit<Asset, "url">>();
  const warnings: string[] = [];
  for (const m of timeline.media) {
    if (m.kind === "audio") continue;
    const file = path.resolve(baseDir, m.file);
    if (!fs.existsSync(file)) {
      warnings.push(`${m.id}: ${m.file} isn't there (looked in ${file})`);
      continue;
    }
    if (m.kind === "image") {
      files.set(m.id, { file });
      continue;
    }
    // video frames come from ffmpeg, so they're exact; that needs the file's real size and frame rate
    try {
      const info = probe(file);
      if (!info.hasVideo || !info.width || !info.height) throw new Error(`${m.file} has no picture`);
      const fps = info.fps ?? m.fps ?? timeline.fps;
      const length = info.duration ?? m.duration ?? 0;
      const frames = Math.max(1, Math.round(length * fps));
      files.set(m.id, { file, video: { fps, frames } });
      facts.set(m.id, { width: info.width, height: info.height, fps, frames });
    } catch (e) {
      warnings.push(`${m.id}: ${(e as Error).message}`);
    }
  }
  return { files, facts, warnings };
}

export class Renderer {
  private timeline: Timeline | undefined;
  private loadWarnings: string[] = [];

  private readonly browser: Browser;
  private readonly context: BrowserContext;
  private readonly page: Page;
  private readonly server: MediaServer;
  readonly scale: number;

  private constructor(browser: Browser, context: BrowserContext, page: Page, server: MediaServer, scale: number) {
    this.browser = browser;
    this.context = context;
    this.page = page;
    this.server = server;
    this.scale = scale;
  }

  static async open(opts: RenderOptions = {}): Promise<Renderer> {
    const scale = opts.scale ?? 1;
    if (!(scale > 0 && scale <= 4)) throw new Error("scale must be above 0 and at most 4");
    const server = await startServer();
    let browser: Browser | undefined;
    try {
      browser = await launch(opts.chrome);
      const context = await browser.newContext({ deviceScaleFactor: scale, viewport: { width: 640, height: 360 } });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(server.url);
      await page.waitForFunction(() => (globalThis as unknown as PageApi).studio?.ready === true, undefined, { timeout: 15_000 }).catch(() => {
        throw new Error(`the compositor page didn't start${errors.length ? `: ${errors.join("; ")}` : ""}`);
      });
      return new Renderer(browser, context, page, server, scale);
    } catch (e) {
      await browser?.close();
      await server.close();
      throw e;
    }
  }

  /** Show this timeline. Media files are resolved against `baseDir` (the project folder). */
  async load(timeline: Timeline, baseDir: string): Promise<string[]> {
    const { files, facts, warnings } = mediaFiles(timeline, baseDir);
    const urls = this.server.allow(files);
    const assets: Record<string, Asset> = {};
    for (const [id, url] of Object.entries(urls)) assets[id] = { url, ...facts.get(id) };
    await this.page.setViewportSize({ width: timeline.width, height: timeline.height });
    // (the timeline goes over as plain JSON; typed loosely here because its recursive type is too deep for Playwright's)
    const arg: [unknown, Record<string, Asset>] = [timeline, assets];
    await this.page.evaluate(([tl, u]) => (globalThis as unknown as PageApi).studio!.load(tl as Timeline, u), arg);
    this.timeline = timeline;
    this.loadWarnings = warnings;
    return warnings;
  }

  /** The frame at time t (seconds), as PNG. */
  async frame(t: number): Promise<Frame> {
    const tl = this.timeline;
    if (!tl) throw new Error("load a timeline first");
    if (!Number.isFinite(t) || t < 0) throw new Error(`can't draw a frame at ${t}s`);
    const result = await this.page.evaluate((at) => (globalThis as unknown as PageApi).studio!.renderFrame(at), t);
    // Playwright's screenshot, not a raw Page.captureScreenshot call: the raw call was quicker, but it
    // returned all-black images for pages with canvases on them (found by the export tests).
    const png = await this.page.screenshot({
      type: "png",
      clip: { x: 0, y: 0, width: tl.width, height: tl.height },
      animations: "disabled",
      caret: "hide",
      scale: "device",
    });
    const warnings = [...this.loadWarnings, ...result.warnings];
    const end = duration(tl);
    if (t >= end && end > 0) warnings.push(`${t}s is after the end of the edit (${Number(end.toFixed(3))}s)`);
    return { t, png, width: Math.round(tl.width * this.scale), height: Math.round(tl.height * this.scale), warnings };
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => {});
    await this.browser.close().catch(() => {});
    await this.server.close();
  }
}

/** Seconds from "1.5", "1.5s", "1:02.5", "00:01:02.5" or a frame number "f45" (at the timeline's fps). */
export function parseTime(text: string, fps: number): number {
  const s = text.trim();
  let m = /^f(\d+)$/i.exec(s);
  if (m) return Number(m[1]) / fps;
  m = /^(\d+(?:\.\d+)?)s?$/.exec(s);
  if (m) return Number(m[1]);
  m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s);
  if (m) return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  throw new Error(`"${text}" isn't a time: use seconds (1.5), mm:ss (0:01.5) or a frame (f45)`);
}
