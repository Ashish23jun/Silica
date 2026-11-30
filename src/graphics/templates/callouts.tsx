// Pointing at things in the picture: a labelled pointer, a box drawn round something.
import { z } from "zod";
import { clamp, ease, life, progress, spring, springs, withAlpha } from "../../motion/index.ts";
import { h } from "../jsx.ts";
import { ACCENT, color, defineTemplate, fitSize, font, fontFamily, INK, layout, PANEL } from "../template.ts";

export const callout = defineTemplate({
  name: "callout",
  title: "Callout",
  category: "callouts",
  description: "A pulsing dot on a spot in the picture with a line out to a short label. x and y are the spot, in pixels from the centre of the frame (y down), like item positions.",
  props: z.object({
    text: z.string().min(1).max(50),
    x: z.number().default(0),
    y: z.number().default(0),
    side: z.enum(["auto", "left", "right"]).default("auto").describe("which side the label sits"),
    reach: z.number().min(40).max(800).default(220).describe("how far the label sits from the spot, in pixels at 1080"),
    accent: color(ACCENT),
    color: color(INK),
    panel: color(PANEL),
    font: font(),
  }),
  example: { text: "Start here", x: -200, y: -120 },
  defaultDuration: 3,
  minDuration: 1,
  render(p, f) {
    const L = layout(f);
    const out = life(f.t, f.duration, 0.01, 0.3).exit;
    const cx = f.width / 2 + p.x;
    const cy = f.height / 2 + p.y;
    const right = p.side === "auto" ? p.x < 0 : p.side === "right";
    const dir = right ? 1 : -1;
    const reach = p.reach * L.u;
    const dot = spring(f.t, 0, 1, springs.bouncy);
    const pulse = ((f.t * 1.2) % 1 + 1) % 1;
    const line = ease.smooth(progress(f.t, 0.15, 0.55));
    const card = ease.smooth(progress(f.t, 0.45, 0.85));
    const ex = cx + dir * reach * 0.7;
    const ey = cy - reach * 0.7;
    const size = fitSize(p.text, 42 * L.u, f.width * 0.4, 1);
    const r = 14 * L.u;
    return (
      <div style={{ position: "absolute", inset: 0, opacity: 1 - out }}>
        <svg width={f.width} height={f.height} style={{ position: "absolute", left: 0, top: 0 }}>
          <circle cx={cx} cy={cy} r={r + pulse * 34 * L.u} fill="none" stroke={p.accent} stroke-width={4 * L.u} opacity={(1 - pulse) * 0.8 * clamp(f.t * 3)} />
          <circle cx={cx} cy={cy} r={r * dot} fill={p.accent} stroke={withAlpha("#000000", 0.35)} stroke-width={3 * L.u} />
          <line x1={cx} y1={cy} x2={cx + (ex - cx) * line} y2={cy + (ey - cy) * line} stroke={p.accent} stroke-width={5 * L.u} stroke-linecap="round" />
        </svg>
        <div style={{ position: "absolute", left: ex, top: ey, transform: `translate(${right ? 0 : -100}%, -50%) translateX(${dir * 10 * L.u}px) scale(${0.9 + 0.1 * card})`, transformOrigin: right ? "left center" : "right center", opacity: card, background: withAlpha(p.panel, 0.92), border: `${3 * L.u}px solid ${p.accent}`, borderRadius: 16 * L.u, padding: `${14 * L.u}px ${24 * L.u}px`, font: `700 ${size}px/1.15 ${fontFamily(p.font)}`, color: p.color, whiteSpace: "nowrap" }}>
          {p.text}
        </div>
      </div>
    );
  },
});

export const highlightBox = defineTemplate({
  name: "highlight-box",
  title: "Highlight box",
  category: "callouts",
  description: "A rounded box that draws itself round part of the picture, with an optional tag above it; the rest of the frame can dim. x, y are the box's centre in pixels from the frame's centre; width and height in pixels.",
  props: z.object({
    x: z.number().default(0),
    y: z.number().default(0),
    width: z.number().min(20).default(500),
    height: z.number().min(20).default(300),
    label: z.string().max(40).optional(),
    dim: z.boolean().default(false).describe("darken everything outside the box"),
    radius: z.number().min(0).max(200).default(24),
    accent: color(ACCENT),
    color: color("#111111"),
    font: font(),
  }),
  example: { x: 0, y: 0, width: 620, height: 360, label: "The part that matters", dim: true },
  defaultDuration: 2.5,
  minDuration: 0.8,
  render(p, f) {
    const L = layout(f);
    const out = life(f.t, f.duration, 0.01, 0.3).exit;
    const draw = ease.inOutCubic(progress(f.t, 0, 0.7));
    const tag = spring(f.t - 0.5, 0, 1, springs.snappy);
    const sw = 7 * L.u;
    const left = f.width / 2 + p.x - p.width / 2;
    const top = f.height / 2 + p.y - p.height / 2;
    const r = Math.min(p.radius, p.width / 2, p.height / 2);
    const perimeter = 2 * (p.width + p.height - 4 * r) + 2 * Math.PI * r;
    const dimA = p.dim ? 0.5 * ease.smooth(progress(f.t, 0, 0.5)) : 0;
    return (
      <div style={{ position: "absolute", inset: 0, opacity: 1 - out }}>
        <svg width={f.width} height={f.height} style={{ position: "absolute", left: 0, top: 0 }}>
          {p.dim ? <path d={`M0,0 H${f.width} V${f.height} H0 Z M${left + r},${top} h${p.width - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${p.height - 2 * r} a${r},${r} 0 0 1 -${r},${r} h-${p.width - 2 * r} a${r},${r} 0 0 1 -${r},-${r} v-${p.height - 2 * r} a${r},${r} 0 0 1 ${r},-${r} Z`} fill={`rgba(0,0,0,${dimA})`} fill-rule="evenodd" /> : null}
          <rect x={left} y={top} width={p.width} height={p.height} rx={r} ry={r} fill="none" stroke={p.accent} stroke-width={sw} stroke-dasharray={`${perimeter}`} stroke-dashoffset={`${perimeter * (1 - draw)}`} stroke-linecap="round" />
        </svg>
        {p.label ? (
          <div style={{ position: "absolute", left: left, top: top - 14 * L.u, transform: `translateY(-100%) scale(${clamp(tag, 0, 1.2)})`, transformOrigin: "left bottom", opacity: clamp(tag), background: p.accent, color: p.color, borderRadius: 12 * L.u, padding: `${10 * L.u}px ${20 * L.u}px`, font: `800 ${fitSize(p.label, 36 * L.u, Math.max(p.width, 300 * L.u), 1)}px/1.1 ${fontFamily(p.font)}`, whiteSpace: "nowrap" }}>
            {p.label}
          </div>
        ) : null}
      </div>
    );
  },
});
