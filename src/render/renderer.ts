// Draw frames of a timeline: our compositor page in headless Chrome, one screenshot per frame.
//
//   const r = await Renderer.open({ scale: 0.5 });
//   await r.load(timeline, projectDir);
//   const { png, warnings } = await r.frame(1.5);
//   await r.close();
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron, chromium, type CDPSession, type Page } from "playwright-core";
import { probe } from "../media/ffmpeg.ts";
import { duration, type Timeline } from "../timeline/index.ts";
import { startServer, type Allowed, type MediaServer } from "./server.ts";

export type RenderOptions = {
  /** Output size relative to the timeline (0.5 = half width and height). Default 1. */
  scale?: number;
  /**
   * A Chrome or Chromium binary. Default: $STUDIO_CHROME, else the installed Google Chrome, else (if
   * there's one to use, as in the packaged app) Electron's own Chromium. $STUDIO_RENDERER=electron
   * prefers Electron; $STUDIO_ELECTRON names its binary.
   */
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

/** A page to draw on, and how to take its picture and shut it down. */
type Drawing = {
  page: Page;
  /** a PNG of the top left `width` x `height` (CSS pixels) of the page, at the scale it was opened with */
  shoot(width: number, height: number): Promise<Buffer>;
  /** make the page `width` x `height` */
  resize(width: number, height: number): Promise<void>;
  close(): Promise<void>;
};

/** The Electron binary to draw with, when there is one: $STUDIO_ELECTRON, or the one this process is. */
function electronBinary(): string | undefined {
  if (process.env.STUDIO_ELECTRON) return process.env.STUDIO_ELECTRON;
  if (process.versions.electron) return process.execPath;
  return undefined;
}

async function launchChrome(scale: number, executablePath: string | undefined): Promise<Drawing> {
  const browser = await chromium.launch(executablePath ? { executablePath, args: ARGS } : { channel: "chrome", args: ARGS });
  try {
    const context = await browser.newContext({ deviceScaleFactor: scale, viewport: { width: 640, height: 360 } });
    const page = await context.newPage();
    return {
      page,
      resize: (width, height) => page.setViewportSize({ width, height }),
      // Playwright's screenshot, not a raw Page.captureScreenshot call: the raw call was quicker, but it
      // returned all-black images for pages with canvases on them (found by the export tests).
      shoot: (width, height) => page.screenshot({ type: "png", clip: { x: 0, y: 0, width, height }, animations: "disabled", caret: "hide", scale: "device" }),
      close: async () => {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
      },
    };
  } catch (e) {
    await browser.close().catch(() => {});
    throw e;
  }
}

/**
 * Electron's Chromium, in a hidden window (src/render/electron-host.cjs). The window's own pixel density
 * is the screen's, so the density is set on the page and the picture asked for through the DevTools
 * protocol, which hands back what the page drew at that density.
 */
async function launchElectron(scale: number, binary: string): Promise<Drawing> {
  // (the colour switch must be on the command line: set from inside the helper it comes too late, and the
  // frames come out in the screen's colours, duller than Chrome's)
  const host = fileURLToPath(new URL("./electron-host.cjs", import.meta.url));
  const env = { ...process.env } as Record<string, string>;
  env.STUDIO_DRAW_HELPER = "1"; // a packaged Electron runs its own app, whatever file it is given: this makes that app the helper
  delete env.ELECTRON_RUN_AS_NODE; // this process may be Electron running as plain Node; the helper must be the app
  // its own profile folder: the app (and the other drawing helpers of an export) hold the shared one's lock
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "studio-draw-"));
  const app = await _electron.launch({ executablePath: binary, args: [...ARGS, `--user-data-dir=${profile}`, host], env }).catch((e: unknown) => {
    fs.rmSync(profile, { recursive: true, force: true });
    throw e;
  });
  try {
    const page = await app.firstWindow();
    const cdp: CDPSession = await page.context().newCDPSession(page);
    return {
      page,
      resize: async (width, height) => {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false });
      },
      shoot: async (width, height) => {
        const { data } = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
        return Buffer.from(data, "base64");
      },
      close: async () => {
        await app.close().catch(() => {});
        fs.rmSync(profile, { recursive: true, force: true });
      },
    };
  } catch (e) {
    await app.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
    throw e;
  }
}

async function launch(scale: number, chrome?: string): Promise<Drawing> {
  const executablePath = chrome ?? process.env.STUDIO_CHROME;
  const electron = electronBinary();
  if (!executablePath && electron && process.env.STUDIO_RENDERER === "electron") return await launchElectron(scale, electron);
  try {
    return await launchChrome(scale, executablePath);
  } catch (e) {
    const why = (e as Error).message.split("\n")[0];
    // no Chrome here: use Electron's, if we have it, unless a Chrome was asked for by name
    if (!executablePath && electron) {
      try {
        return await launchElectron(scale, electron);
      } catch (e2) {
        throw new Error(`couldn't start a browser to draw frames (Chrome: ${why}; Electron: ${(e2 as Error).message.split("\n")[0]})`);
      }
    }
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

  private readonly drawing: Drawing;
  private readonly page: Page;
  private readonly server: MediaServer;
  readonly scale: number;

  private constructor(drawing: Drawing, server: MediaServer, scale: number) {
    this.drawing = drawing;
    this.page = drawing.page;
    this.server = server;
    this.scale = scale;
  }

  static async open(opts: RenderOptions = {}): Promise<Renderer> {
    const scale = opts.scale ?? 1;
    if (!(scale > 0 && scale <= 4)) throw new Error("scale must be above 0 and at most 4");
    const server = await startServer();
    let drawing: Drawing | undefined;
    try {
      drawing = await launch(scale, opts.chrome);
      const page = drawing.page;
      await drawing.resize(640, 360);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(server.url);
      await page.waitForFunction(() => (globalThis as unknown as PageApi).studio?.ready === true, undefined, { timeout: 15_000 }).catch(() => {
        throw new Error(`the compositor page didn't start${errors.length ? `: ${errors.join("; ")}` : ""}`);
      });
      return new Renderer(drawing, server, scale);
    } catch (e) {
      await drawing?.close();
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
    await this.drawing.resize(timeline.width, timeline.height);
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
    const png = await this.drawing.shoot(tl.width, tl.height);
    const warnings = [...this.loadWarnings, ...result.warnings];
    const end = duration(tl);
    if (t >= end && end > 0) warnings.push(`${t}s is after the end of the edit (${Number(end.toFixed(3))}s)`);
    return { t, png, width: Math.round(tl.width * this.scale), height: Math.round(tl.height * this.scale), warnings };
  }

  async close(): Promise<void> {
    await this.drawing.close();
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
