// A graphic on its own, for looking at before it goes in an edit.
import type { Timeline } from "../timeline/index.ts";
import { getTemplate } from "./registry.ts";

/** A one-graphic timeline: the template with these props, over a plain background. */
export function previewTimeline(template: string, props: Record<string, unknown>, opts: { width: number; height: number; fps: number; duration?: number; background?: string }): Timeline {
  const t = getTemplate(template);
  const duration = opts.duration ?? t?.defaultDuration ?? 3;
  return {
    fps: opts.fps,
    width: opts.width,
    height: opts.height,
    background: opts.background ?? "#39404f",
    media: [],
    tracks: [{ id: "graphics", items: [{ kind: "graphic", id: "preview", template, start: 0, end: duration, props: props as never }] }],
  };
}

/** Moments that show a graphic arriving, holding and leaving. */
export function previewTimes(duration: number, count = 6): number[] {
  const marks = [0.12, 0.3, 0.6, duration / 2, duration - 0.3, duration - 0.06];
  const out = (count === 6 ? marks : Array.from({ length: count }, (_, i) => ((i + 0.5) / count) * duration)).map((t) => Math.min(Math.max(0, t), duration - 1 / 120));
  return [...new Set(out.map((t) => Number(t.toFixed(3))))].sort((a, b) => a - b);
}
