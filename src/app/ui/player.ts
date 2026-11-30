// The live preview: the same compositor page export uses (src/compositor/page.ts), in a frame, scaled
// to fit. Playing draws the frame for the current time as fast as the page can, skipping frames it
// can't keep up with, so it stays in time with the sound. The sound is the edit's mix from the engine.
import type { Asset, Timeline } from "./api.ts";
import { el } from "./dom.ts";

type Compositor = {
  ready: true;
  load(tl: Timeline, assets: Record<string, Asset>, opts?: { pixelRatio?: number }): Promise<void>;
  renderFrame(t: number): Promise<{ t: number; warnings: string[] }>;
};

export type PlayerEvents = {
  /** The time shown changed (playing, or a seek). */
  onTime(t: number): void;
  onPlaying(playing: boolean): void;
  onWarnings(warnings: string[]): void;
  /** Sound is being mixed, or ready. */
  onStatus(text: string): void;
};

export class Player {
  readonly root: HTMLElement;
  private readonly frame: HTMLIFrameElement;
  private readonly stage: HTMLElement;
  private readonly events: PlayerEvents;
  private timeline: Timeline | undefined;
  private duration = 0;
  private ready: Promise<Compositor>;
  private loaded: Promise<void> = Promise.resolve();
  private pixelRatio = 1;
  private t = 0;
  // drawing: one frame at a time; the newest asked-for time waits
  private drawing = false;
  private wanted: number | undefined;
  // playing
  private playing = false;
  private clockStart = 0; // performance.now() at t = 0 of the clock
  private raf = 0;
  private readonly audio = new Audio();
  private audioRev = -1;
  private audioUrl: string | undefined;
  private audioJob: Promise<void> | undefined;
  private projectId = "";
  private rev = 0;
  private lastWarnings = "";
  private lastAssets: Record<string, Asset> | undefined;

  constructor(events: PlayerEvents) {
    this.events = events;
    this.frame = el("iframe", { class: "compositor", src: "/compositor", title: "preview", tabIndex: -1 });
    this.stage = el("div", { class: "stage" }, this.frame);
    this.root = el("div", { class: "player", onclick: () => this.toggle() }, this.stage);
    this.audio.preload = "auto";
    this.ready = new Promise((resolve) => {
      this.frame.addEventListener("load", () => {
        const wait = () => {
          const api = (this.frame.contentWindow as unknown as { studio?: Compositor } | null)?.studio;
          if (api?.ready) resolve(api);
          else setTimeout(wait, 20);
        };
        wait();
      });
    });
    new ResizeObserver(() => this.layout()).observe(this.root);
  }

  get time(): number {
    return this.t;
  }
  get isPlaying(): boolean {
    return this.playing;
  }

  /** Show a revision of the edit. Keeps the time where it was. */
  async load(projectId: string, rev: number, tl: Timeline, assets: Record<string, Asset>, duration: number): Promise<void> {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.projectId = projectId;
    this.rev = rev;
    this.timeline = tl;
    this.duration = duration;
    this.lastAssets = assets;
    this.layout();
    this.loaded = this.ready.then((c) => c.load(tl, assets, { pixelRatio: this.pixelRatio }));
    await this.loaded;
    this.t = Math.min(this.t, Math.max(0, duration - 1 / tl.fps));
    this.draw(this.t);
    this.events.onTime(this.t);
    this.prepareSound();
    if (wasPlaying) void this.play();
  }

  /** Fit the stage in the space, keeping the edit's shape. */
  private layout(): void {
    const tl = this.timeline;
    if (!tl) return;
    const box = this.root.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const k = Math.min(box.width / tl.width, box.height / tl.height);
    Object.assign(this.frame.style, { width: `${tl.width}px`, height: `${tl.height}px`, transform: `scale(${k})` });
    Object.assign(this.stage.style, { width: `${tl.width * k}px`, height: `${tl.height * k}px` });
    // video is decoded at the size it's shown, not the edit's full size
    const ratio = Math.min(2, Math.max(0.1, k * (window.devicePixelRatio || 1)));
    if (Math.abs(ratio - this.pixelRatio) / this.pixelRatio > 0.25) {
      this.pixelRatio = ratio;
      if (this.lastAssets) this.reloadSoon();
    }
  }

  private reloadTimer = 0;
  private reloadSoon(): void {
    clearTimeout(this.reloadTimer);
    this.reloadTimer = window.setTimeout(() => {
      const tl = this.timeline;
      if (!tl) return;
      // the assets are the same; only the size video is drawn at changes
      void this.ready.then(async (c) => {
        const assets = this.lastAssets;
        if (!assets) return;
        await c.load(tl, assets, { pixelRatio: this.pixelRatio });
        this.draw(this.t);
      });
    }, 250);
  }

  /** Draw the frame at t (the newest request wins if frames are still being drawn). */
  draw(t: number): void {
    this.wanted = t;
    if (this.drawing) return;
    this.drawing = true;
    void (async () => {
      try {
        const c = await this.ready;
        await this.loaded;
        while (this.wanted !== undefined) {
          const at = this.wanted;
          this.wanted = undefined;
          const r = await c.renderFrame(at);
          const w = r.warnings.join("\n");
          if (w !== this.lastWarnings) {
            this.lastWarnings = w;
            this.events.onWarnings(r.warnings);
          }
        }
      } catch (e) {
        this.events.onWarnings([e instanceof Error ? e.message : String(e)]);
      } finally {
        this.drawing = false;
      }
    })();
  }

  seek(t: number): void {
    const fps = this.timeline?.fps ?? 30;
    this.t = Math.max(0, Math.min(t, Math.max(0, this.duration - 1 / fps)));
    if (this.playing) {
      this.clockStart = performance.now() - this.t * 1000;
      if (this.audioUrl) this.audio.currentTime = this.t;
    }
    this.draw(this.t);
    this.events.onTime(this.t);
  }

  /** Step by whole frames. */
  step(frames: number): void {
    const fps = this.timeline?.fps ?? 30;
    this.seek((Math.round(this.t * fps) + frames) / fps);
  }

  toggle(): void {
    if (this.playing) this.pause();
    else void this.play();
  }

  /** Mix the sound for this revision in the background, so pressing play doesn't wait. */
  private prepareSound(): Promise<void> {
    if (this.audioRev === this.rev && this.audioJob) return this.audioJob;
    const rev = this.rev;
    this.audioRev = rev;
    this.audioJob = (async () => {
      const res = await fetch(`/api/projects/${this.projectId}/audio?rev=${rev}`);
      if (rev !== this.rev) return;
      if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
      this.audioUrl = undefined;
      if (res.status === 204) return; // a silent edit
      if (!res.ok) throw new Error(`the sound couldn't be mixed (${res.status})`);
      this.audioUrl = URL.createObjectURL(await res.blob());
      this.audio.src = this.audioUrl;
    })().catch((e: unknown) => this.events.onStatus(e instanceof Error ? e.message : String(e)));
    return this.audioJob;
  }

  async play(): Promise<void> {
    if (!this.timeline || this.duration <= 0 || this.playing) return;
    if (this.t >= this.duration - 1 / this.timeline.fps) this.t = 0;
    this.playing = true;
    this.events.onPlaying(true);
    let mixing = true;
    const note = setTimeout(() => mixing && this.events.onStatus("mixing the sound…"), 300);
    await this.prepareSound();
    mixing = false;
    clearTimeout(note);
    this.events.onStatus("");
    if (!this.playing) return;
    this.clockStart = performance.now() - this.t * 1000;
    if (this.audioUrl) {
      this.audio.currentTime = this.t;
      await this.audio.play().catch(() => {});
    }
    const tick = () => {
      if (!this.playing) return;
      // the sound is the clock when there is sound: it can't be held up, the pictures can
      const now = this.audioUrl && !this.audio.paused ? this.audio.currentTime : (performance.now() - this.clockStart) / 1000;
      if (now >= this.duration) {
        this.pause();
        this.seek(this.duration);
        return;
      }
      this.t = now;
      this.draw(now);
      this.events.onTime(now);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.audio.pause();
    this.events.onPlaying(false);
  }

  destroy(): void {
    this.pause();
    if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
  }
}
