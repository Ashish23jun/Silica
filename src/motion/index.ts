// Our motion library: everything that moves is a pure function of time.
//
// No clocks, no state, no randomness: the same time gives the same value, so any frame can be drawn
// on its own, in any order, by any worker, and come out the same. Times are seconds.

// ---------- numbers ----------

export const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
/** a at p = 0, b at p = 1. */
export const mix = (a: number, b: number, p: number) => a + (b - a) * p;
/** Where x lies between a and b, 0 to 1 (clamped). */
export const progress = (x: number, a: number, b: number) => (b === a ? (x >= b ? 1 : 0) : clamp((x - a) / (b - a)));

// ---------- easing ----------

export type Easing = (p: number) => number;

/** A CSS-style cubic Bézier easing curve through (0,0), (x1,y1), (x2,y2), (1,1). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): Easing {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const x = (s: number) => ((ax * s + bx) * s + cx) * s;
  const dx = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  const y = (s: number) => ((ay * s + by) * s + cy) * s;
  return (p) => {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    // Newton's method, then bisection if it wanders
    let s = p;
    for (let i = 0; i < 8; i++) {
      const err = x(s) - p;
      if (Math.abs(err) < 1e-7) return y(s);
      const d = dx(s);
      if (Math.abs(d) < 1e-6) break;
      s -= err / d;
    }
    let lo = 0;
    let hi = 1;
    s = p;
    for (let i = 0; i < 40; i++) {
      const v = x(s);
      if (Math.abs(v - p) < 1e-7) break;
      if (v < p) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return y(s);
  };
}

const outOf = (f: Easing): Easing => (p) => 1 - f(1 - p);
const inOutOf = (f: Easing): Easing => (p) => (p < 0.5 ? f(2 * p) / 2 : 1 - f(2 - 2 * p) / 2);
const power = (n: number): Easing => (p) => p ** n;
const backIn = (k = 1.70158): Easing => (p) => p * p * ((k + 1) * p - k);

/** Easing curves: in starts slow, out ends slow, inOut both. All map 0 to 0 and 1 to 1. */
export const ease = {
  linear: ((p) => p) as Easing,
  inQuad: power(2),
  outQuad: outOf(power(2)),
  inOutQuad: inOutOf(power(2)),
  inCubic: power(3),
  outCubic: outOf(power(3)),
  inOutCubic: inOutOf(power(3)),
  inQuart: power(4),
  outQuart: outOf(power(4)),
  inOutQuart: inOutOf(power(4)),
  inExpo: ((p) => (p <= 0 ? 0 : 2 ** (10 * p - 10))) as Easing,
  outExpo: ((p) => (p >= 1 ? 1 : 1 - 2 ** (-10 * p))) as Easing,
  inOutExpo: inOutOf((p) => (p <= 0 ? 0 : 2 ** (10 * p - 10))),
  inSine: ((p) => 1 - Math.cos((p * Math.PI) / 2)) as Easing,
  outSine: ((p) => Math.sin((p * Math.PI) / 2)) as Easing,
  inOutSine: ((p) => -(Math.cos(Math.PI * p) - 1) / 2) as Easing,
  inCirc: ((p) => 1 - Math.sqrt(1 - p * p)) as Easing,
  outCirc: outOf((p) => 1 - Math.sqrt(1 - p * p)),
  inBack: backIn(),
  /** Overshoots a little, then settles. */
  outBack: outOf(backIn()),
  inOutBack: inOutOf(backIn(1.70158 * 1.525)),
  /** The house curve for things arriving: quick, then a long gentle settle. */
  smooth: cubicBezier(0.22, 1, 0.36, 1),
  /** For things leaving: gentle start, then away. */
  exit: cubicBezier(0.55, 0, 0.78, 0.25),
};
export type EaseName = keyof typeof ease;

// ---------- interpolation ----------

/**
 * Map x through matching ranges: interpolate(t, [0, 1, 2], [0, 100, 50]). Clamped at the ends unless
 * clamp is false. One easing for every segment, or one per segment.
 */
export function interpolate(x: number, input: readonly number[], output: readonly number[], opts: { easing?: Easing | Easing[]; clamp?: boolean } = {}): number {
  if (input.length !== output.length || input.length < 2) throw new Error("interpolate needs matching ranges of at least two values");
  const doClamp = opts.clamp ?? true;
  let i = 0;
  while (i < input.length - 2 && x > input[i + 1]!) i++;
  const a = input[i]!;
  const b = input[i + 1]!;
  let p = b === a ? 1 : (x - a) / (b - a);
  if (doClamp) p = clamp(p);
  const e = Array.isArray(opts.easing) ? opts.easing[i] : opts.easing;
  return mix(output[i]!, output[i + 1]!, e && p >= 0 && p <= 1 ? e(p) : p);
}

export type Keyframe = { at: number; value: number; ease?: Easing };

/** A value through keyframes; each keyframe's ease shapes the way into it. Held before the first and after the last. */
export function keyframes(t: number, frames: readonly Keyframe[]): number {
  if (!frames.length) throw new Error("keyframes needs at least one keyframe");
  const sorted = [...frames].sort((a, b) => a.at - b.at);
  if (t <= sorted[0]!.at) return sorted[0]!.value;
  for (let i = 1; i < sorted.length; i++) {
    const k = sorted[i]!;
    if (t <= k.at) {
      const prev = sorted[i - 1]!;
      return mix(prev.value, k.value, (k.ease ?? ease.linear)(progress(t, prev.at, k.at)));
    }
  }
  return sorted.at(-1)!.value;
}

// ---------- colour ----------

type RGBA = [number, number, number, number];

/** #rgb, #rrggbb, #rrggbbaa or rgb()/rgba(). */
export function parseColor(c: string): RGBA {
  const s = c.trim();
  const hex = /^#([0-9a-f]{3,8})$/i.exec(s)?.[1];
  if (hex && [3, 4, 6, 8].includes(hex.length)) {
    const full = hex.length <= 4 ? [...hex].map((h) => h + h).join("") : hex;
    const n = (i: number) => parseInt(full.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), full.length === 8 ? n(6) / 255 : 1];
  }
  const fn = /^rgba?\(([^)]+)\)$/i.exec(s)?.[1];
  if (fn) {
    const [r, g, b, a] = fn.split(/[\s,/]+/).filter(Boolean).map(Number);
    return [r ?? 0, g ?? 0, b ?? 0, a ?? 1];
  }
  throw new Error(`"${c}" isn't a colour this library reads (use #rrggbb or rgb())`);
}

export const rgba = ([r, g, b, a]: RGBA) => `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Number(a.toFixed(3))})`;

/** Blend two colours: a at p = 0, b at p = 1. */
export function mixColor(a: string, b: string, p: number): string {
  const x = parseColor(a);
  const y = parseColor(b);
  return rgba([mix(x[0], y[0], p), mix(x[1], y[1], p), mix(x[2], y[2], p), mix(x[3], y[3], p)]);
}

/** A colour with its opacity multiplied by `alpha`. */
export function withAlpha(c: string, alpha: number): string {
  const x = parseColor(c);
  return rgba([x[0], x[1], x[2], x[3] * clamp(alpha)]);
}

/** Perceived brightness 0-1, for choosing dark or light text on a colour. */
export function luminance(c: string): number {
  const [r, g, b] = parseColor(c);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

// ---------- springs ----------

export type Spring = { stiffness?: number; damping?: number; mass?: number; velocity?: number };

/** Spring feels: gentle drifts in, snappy arrives fast with a hint of bounce, bouncy overshoots. */
export const springs = {
  gentle: { stiffness: 120, damping: 20 },
  snappy: { stiffness: 320, damping: 24 },
  bouncy: { stiffness: 220, damping: 12 },
  stiff: { stiffness: 500, damping: 45 },
} satisfies Record<string, Spring>;

/**
 * A damped spring released at time 0 from `from` towards `to`, solved exactly (not simulated), so
 * any moment can be asked for directly. Before 0 it's at `from`.
 */
export function spring(t: number, from = 0, to = 1, cfg: Spring = springs.snappy): number {
  if (t <= 0) return from;
  const k = cfg.stiffness ?? 320;
  const c = cfg.damping ?? 24;
  const m = cfg.mass ?? 1;
  const v0 = cfg.velocity ?? 0;
  const w0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  const x0 = from - to;
  let d: number;
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    d = Math.exp(-zeta * w0 * t) * (x0 * Math.cos(wd * t) + ((v0 + zeta * w0 * x0) / wd) * Math.sin(wd * t));
  } else if (zeta === 1) {
    d = Math.exp(-w0 * t) * (x0 + (v0 + w0 * x0) * t);
  } else {
    const s = Math.sqrt(zeta * zeta - 1);
    const r1 = -w0 * (zeta - s);
    const r2 = -w0 * (zeta + s);
    const a = (v0 - r2 * x0) / (r1 - r2);
    d = a * Math.exp(r1 * t) + (x0 - a) * Math.exp(r2 * t);
  }
  return to + d;
}

/** How long a spring takes to settle within `tolerance` of the way (for timing what follows it). */
export function springDuration(cfg: Spring = springs.snappy, tolerance = 0.002): number {
  let last = 0;
  for (let t = 0; t < 10; t += 1 / 240) if (Math.abs(spring(t, 0, 1, cfg) - 1) > tolerance) last = t;
  return Number((last + 1 / 240).toFixed(3));
}

// ---------- timing ----------

/** The time for the `index`th of several things that start `each` seconds apart. */
export const stagger = (t: number, index: number, each: number, delay = 0) => t - delay - index * each;

export type Life = {
  /** 0 to 1 while arriving (eased), then 1. */
  enter: number;
  /** 0 until leaving begins, then 0 to 1 (eased). */
  exit: number;
  /** enter × (1 − exit): a handy opacity. */
  shown: number;
};

/**
 * Arrive over `inTime` from the start, leave over `outTime` before the end. If the item is too short
 * for both, they're shortened so they meet in the middle.
 */
export function life(t: number, duration: number, inTime = 0.5, outTime = 0.35, easeIn: Easing = ease.smooth, easeOut: Easing = ease.exit): Life {
  const k = Math.min(1, duration / Math.max(1e-6, inTime + outTime));
  const i = inTime * k;
  const o = outTime * k;
  const enter = easeIn(progress(t, 0, i));
  const exit = easeOut(progress(t, duration - o, duration));
  return { enter, exit, shown: enter * (1 - exit) };
}

// ---------- noise ----------

function hash(n: number, seed: number): number {
  let h = Math.imul(n | 0, 0x27d4eb2d) ^ Math.imul(seed | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 1D noise, -1 to 1, the same for the same x and seed. */
export function noise(x: number, seed = 0): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * f * (f * (f * 6 - 15) + 10); // smootherstep
  return mix(hash(i, seed), hash(i + 1, seed), u) * 2 - 1;
}

/** A gentle wander: `amount` at most, changing about `speed` times a second. */
export const wiggle = (t: number, amount: number, speed = 1, seed = 0) => amount * (0.65 * noise(t * speed, seed) + 0.35 * noise(t * speed * 2.3 + 17, seed + 1));

// ---------- text and numbers ----------

/** The first characters of `text` typed at `cps` characters a second. */
export const typed = (text: string, t: number, cps: number) => [...text].slice(0, Math.max(0, Math.floor(t * cps + 1e-9))).join("");

/** A number for display: fixed decimals, with thousands separators. */
export function formatNumber(n: number, decimals = 0, separator = ","): string {
  const fixed = Math.abs(n).toFixed(decimals);
  const [whole, frac] = fixed.split(".");
  const grouped = separator ? whole!.replace(/\B(?=(\d{3})+(?!\d))/g, separator) : whole!;
  return `${n < 0 && Number(fixed) !== 0 ? "-" : ""}${grouped}${frac ? `.${frac}` : ""}`;
}
