// What a graphic template is: a name, what it's for, its props (a Zod schema with defaults), how long
// it usually lasts, and a render function from props and the moment to a tree of elements.
//
// Templates draw across the whole frame (the item's x, y, scale, rotation and opacity then move the
// whole graphic), sized from the frame's short side so one template suits every shape.
import { z } from "zod";
import type { Child } from "./jsx.ts";

export type Frame = {
  /** Seconds since the graphic started. */
  t: number;
  /** How long the graphic lasts (its end - start). */
  duration: number;
  fps: number;
  width: number;
  height: number;
};

export const CATEGORIES = ["titles", "text", "data", "callouts", "structure"] as const;
export type Category = (typeof CATEGORIES)[number];

export type Template<S extends z.ZodObject = z.ZodObject> = {
  name: string;
  title: string;
  category: Category;
  /** What it draws and when to use it, in a sentence or two. */
  description: string;
  props: S;
  /** Props that show it off, for previews and tests. */
  example: z.input<S>;
  /** Seconds. */
  defaultDuration: number;
  /** Shorter than this and it can't finish arriving and leaving. */
  minDuration: number;
  render(props: z.output<S>, f: Frame): Child;
};

export function defineTemplate<S extends z.ZodObject>(t: Template<S>): Template<S> {
  return t;
}

// ---------- shared props ----------

const COLOR = /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\([^)]*\))$/;
export const color = (fallback: string) => z.string().regex(COLOR, "a colour like #ffcc00 or rgb(255, 204, 0)").default(fallback).describe("a colour: #rrggbb or rgb(…)");

/** The house look: a warm accent, white type, a near-black panel. */
export const ACCENT = "#ffc531";
export const INK = "#ffffff";
export const PANEL = "#0d1017";
export const FONT = "Inter, 'SF Pro Display', 'Helvetica Neue', system-ui, -apple-system, 'Segoe UI', sans-serif";

export const font = () => z.string().min(1).max(120).optional().describe("a font family installed on this machine");
export const fontFamily = (f?: string) => (f ? `"${f.replace(/"/g, "")}", ${FONT}` : FONT);

// ---------- layout ----------

/** Sizes for this frame: u is one pixel at a 1080 px short side; safe area margins. */
export function layout(f: Pick<Frame, "width" | "height">) {
  const u = Math.min(f.width, f.height) / 1080;
  const portrait = f.height > f.width * 1.1;
  return {
    u,
    portrait,
    w: f.width,
    h: f.height,
    /** Margins that keep things clear of edges (and, on portrait, app buttons). */
    safeX: f.width * (portrait ? 0.07 : 0.05),
    safeTop: f.height * (portrait ? 0.1 : 0.06),
    safeBottom: f.height * (portrait ? 0.2 : 0.08),
    /** The widest a block of text should be. */
    textWidth: f.width * (portrait ? 0.86 : 0.8),
  };
}

/**
 * A font size that fits `text` in at most `lines` lines of `maxWidth`, starting from `size` (both px).
 * An estimate from average glyph width; long words decide the floor.
 */
export function fitSize(text: string, size: number, maxWidth: number, lines = 2, glyph = 0.56): number {
  const chars = Math.max(1, [...text].length);
  const longest = Math.max(1, ...text.split(/\s+/).map((w) => [...w].length));
  const byLines = (maxWidth * lines) / (chars * glyph * 1.08);
  const byWord = maxWidth / (longest * glyph);
  return Math.max(8, Math.min(size, byLines, byWord));
}

/** A soft shadow that lifts light text off busy pictures. */
export const lift = (u: number, strength = 0.5) => `0 ${3 * u}px ${18 * u}px rgba(0, 0, 0, ${strength})`;

/** The vertical centre for a block placed upper, centre or lower in the frame. */
export function placeY(where: "upper" | "center" | "lower", f: Pick<Frame, "width" | "height">): number {
  const L = layout(f);
  if (where === "upper") return L.safeTop + f.height * 0.16;
  if (where === "lower") return f.height - L.safeBottom - f.height * 0.1;
  return f.height / 2;
}

export const position = () => z.enum(["upper", "center", "lower"]).default("center");
