// Numbers: counting up, stats, progress, countdowns, bar and line charts.
import { z } from "zod";
import { clamp, ease, formatNumber, life, mix, progress, spring, springs, stagger, withAlpha } from "../../motion/index.ts";
import { h } from "../jsx.ts";
import { ACCENT, color, defineTemplate, fitSize, font, fontFamily, INK, layout, lift, PANEL, placeY, position } from "../template.ts";

/** Count from a to b over `over` seconds with a settle at the end. */
const count = (t: number, from: number, to: number, over: number) => mix(from, to, ease.outExpo(clamp(t / over)));

export const counter = defineTemplate({
  name: "counter",
  title: "Counter",
  category: "data",
  description: "One big number counting up (or down) to its value, with an optional prefix, suffix and label. For a figure that should land with weight.",
  props: z.object({
    to: z.number(),
    from: z.number().default(0),
    decimals: z.number().int().min(0).max(3).default(0),
    prefix: z.string().max(6).default(""),
    suffix: z.string().max(10).default(""),
    label: z.string().max(60).optional(),
    countFor: z.number().min(0.2).max(10).default(1.6).describe("seconds the counting takes"),
    position: position(),
    accent: color(ACCENT),
    color: color(INK),
    font: font(),
  }),
  example: { to: 2400000, prefix: "", suffix: "+", label: "views in the first week" },
  defaultDuration: 3,
  minDuration: 1,
  render(p, f) {
    const L = layout(f);
    const { enter, exit } = life(f.t, f.duration, 0.35, 0.35);
    const value = count(f.t - 0.1, p.from, p.to, Math.min(p.countFor, f.duration * 0.7));
    const finalText = `${p.prefix}${formatNumber(p.to, p.decimals)}${p.suffix}`;
    const size = fitSize(finalText, (L.portrait ? 200 : 210) * L.u, L.textWidth, 1, 0.62);
    const done = f.t - 0.1 >= Math.min(p.countFor, f.duration * 0.7);
    const thump = done ? spring(f.t - 0.1 - Math.min(p.countFor, f.duration * 0.7), 1.06, 1, springs.bouncy) : 1;
    const labelIn = ease.smooth(progress(f.t, 0.3, 0.8));
    return (
      <div style={{ position: "absolute", left: 0, right: 0, top: placeY(p.position, f), display: "flex", flexDirection: "column", alignItems: "center", gap: 10 * L.u, transform: `translateY(-50%) translateY(${(1 - enter) * 30 * L.u}px)`, opacity: enter * (1 - exit) }}>
        <div style={{ font: `900 ${size}px/1 ${fontFamily(p.font)}`, color: p.color, letterSpacing: "-0.03em", fontVariantNumeric: "tabular-nums", textShadow: lift(L.u, 0.5), transform: `scale(${thump})` }}>
          <span style={{ color: p.accent }}>{p.prefix}</span>
          {formatNumber(value, p.decimals)}
          <span style={{ color: p.accent }}>{p.suffix}</span>
        </div>
        {p.label ? <div style={{ font: `600 ${fitSize(p.label, 48 * L.u, L.textWidth, 2)}px/1.2 ${fontFamily(p.font)}`, color: withAlpha(p.color, 0.85), textAlign: "center", maxWidth: L.textWidth, opacity: labelIn, textShadow: lift(L.u, 0.4) }}>{p.label}</div> : null}
      </div>
    );
  },
});

const numeric = (s: string) => /^([^\d-]*)(-?[\d,]*\.?\d+)(.*)$/.exec(s.trim());

export const statCards = defineTemplate({
  name: "stat-cards",
  title: "Stat cards",
  category: "data",
  description: "One to three cards side by side (stacked on portrait), each a value and a label; values that are numbers count up. For key results or a before and after.",
  props: z.object({
    stats: z.array(z.object({ value: z.string().min(1).max(12).describe('e.g. "3x", "$12k", "98%"'), label: z.string().min(1).max(40) })).min(1).max(3),
    accent: color(ACCENT),
    color: color(INK),
    panel: color(PANEL),
    font: font(),
  }),
  example: { stats: [{ value: "3x", label: "more watch time" }, { value: "41%", label: "fewer drop-offs" }, { value: "8s", label: "saved per cut" }] },
  defaultDuration: 4,
  minDuration: 1.5,
  render(p, f) {
    const L = layout(f);
    const out = life(f.t, f.duration, 0.01, 0.35).exit;
    const stacked = L.portrait;
    const cardW = stacked ? L.textWidth : Math.min((L.textWidth - 40 * L.u * (p.stats.length - 1)) / p.stats.length, 520 * L.u);
    const longest = p.stats.reduce((a, b) => (b.value.length > a.length ? b.value : a), "");
    const vSize = fitSize(longest, 120 * L.u, cardW - 80 * L.u, 1, 0.62);
    return (
      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: stacked ? "column" : "row", alignItems: "center", justifyContent: "center", gap: (stacked ? 32 : 40) * L.u, opacity: 1 - out }}>
        {p.stats.map((s, i) => {
          const t = stagger(f.t, i, 0.14);
          const pop = t <= 0 ? 0 : spring(t, 0, 1, springs.snappy);
          const m = numeric(s.value);
          const shown = m ? `${m[1]}${formatNumber(count(t - 0.1, 0, Number(m[2]!.replace(/,/g, "")), 1.2), (m[2]!.split(".")[1] ?? "").length)}${m[3]}` : s.value;
          return (
            <div style={{ width: cardW, boxSizing: "border-box", padding: `${40 * L.u}px ${40 * L.u}px`, borderRadius: 28 * L.u, background: withAlpha(p.panel, 0.9), borderTop: `${8 * L.u}px solid ${p.accent}`, display: "flex", flexDirection: "column", gap: 12 * L.u, opacity: clamp(pop), transform: `translateY(${(1 - pop) * 60 * L.u}px)` }}>
              <div style={{ font: `900 ${vSize}px/1 ${fontFamily(p.font)}`, color: p.color, letterSpacing: "-0.03em", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{shown}</div>
              <div style={{ font: `600 ${36 * L.u}px/1.2 ${fontFamily(p.font)}`, color: withAlpha(p.color, 0.75) }}>{s.label}</div>
            </div>
          );
        })}
      </div>
    );
  },
});

export const progressBar = defineTemplate({
  name: "progress-bar",
  title: "Progress bar",
  category: "structure",
  description: "A thin bar along the top or bottom edge that fills as the graphic plays. Put it across the whole video to show how far along it is, or across one section.",
  props: z.object({
    edge: z.enum(["top", "bottom"]).default("top"),
    thickness: z.number().min(2).max(40).default(10).describe("pixels at a 1080 px short side"),
    from: z.number().min(0).max(1).default(0),
    to: z.number().min(0).max(1).default(1),
    accent: color(ACCENT),
    track: color("rgba(255,255,255,0.18)"),
  }),
  example: {},
  defaultDuration: 10,
  minDuration: 0.5,
  render(p, f) {
    const L = layout(f);
    const fill = mix(p.from, p.to, clamp(f.t / f.duration));
    const th = p.thickness * L.u;
    return (
      <div style={{ position: "absolute", left: 0, right: 0, [p.edge]: 0, height: th, background: p.track }}>
        <div style={{ height: "100%", width: `${fill * 100}%`, background: p.accent, borderRadius: `0 ${th}px ${th}px 0` }} />
      </div>
    );
  },
});

export const countdown = defineTemplate({
  name: "countdown",
  title: "Countdown",
  category: "structure",
  description: "Numbers counting down a second at a time inside a ring that drains, then an optional word. Its length is set by `from` (3 counts 3, 2, 1).",
  props: z.object({
    from: z.number().int().min(1).max(10).default(3),
    then: z.string().max(20).optional().describe('shown after 1, e.g. "Go"'),
    accent: color(ACCENT),
    color: color(INK),
    font: font(),
  }),
  example: { from: 3, then: "Go" },
  defaultDuration: 3,
  minDuration: 1,
  render(p, f) {
    const L = layout(f);
    const per = f.duration / (p.from + (p.then ? 1 : 0));
    const k = Math.min(p.from + (p.then ? 1 : 0) - 1, Math.floor(f.t / per));
    const local = f.t - k * per;
    const label = k < p.from ? String(p.from - k) : p.then!;
    const pop = spring(local, 0.6, 1, springs.bouncy);
    const r = 210 * L.u;
    const sw = 18 * L.u;
    const circ = 2 * Math.PI * r;
    const left = k < p.from ? 1 - clamp(local / per) : 0;
    const out = life(f.t, f.duration, 0.01, 0.2).exit;
    return (
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", opacity: 1 - out }}>
        <svg width={2 * r + sw * 2} height={2 * r + sw * 2} style={{ position: "absolute" }}>
          <circle cx={r + sw} cy={r + sw} r={r} fill="none" stroke="rgba(255,255,255,0.18)" stroke-width={sw} />
          <circle cx={r + sw} cy={r + sw} r={r} fill="none" stroke={p.accent} stroke-width={sw} stroke-linecap="round" stroke-dasharray={`${circ}`} stroke-dashoffset={`${circ * (1 - left)}`} transform={`rotate(-90 ${r + sw} ${r + sw})`} />
        </svg>
        <div style={{ font: `900 ${fitSize(label, 240 * L.u, r * 1.6, 1, 0.62)}px/1 ${fontFamily(p.font)}`, color: k < p.from ? p.color : p.accent, transform: `scale(${pop})`, opacity: mix(0.35, 1, clamp(local * 12)), textShadow: lift(L.u, 0.5) }}>{label}</div>
      </div>
    );
  },
});

export const barChart = defineTemplate({
  name: "bar-chart",
  title: "Bar chart",
  category: "data",
  description: "Up to eight labelled bars growing one after another to their values, the largest (or chosen) bar in the accent colour. For comparing a few amounts.",
  props: z.object({
    title: z.string().max(60).optional(),
    bars: z.array(z.object({ label: z.string().min(1).max(24), value: z.number().min(0) })).min(1).max(8),
    unit: z.string().max(8).default("").describe('shown after each value, e.g. "%"'),
    highlight: z.string().optional().describe("the label of the bar to pick out (default: the largest)"),
    decimals: z.number().int().min(0).max(2).default(0),
    accent: color(ACCENT),
    color: color(INK),
    panel: color(PANEL),
    font: font(),
  }),
  example: { title: "Viewers still watching", bars: [{ label: "0s", value: 100 }, { label: "3s", value: 62 }, { label: "10s", value: 41 }, { label: "30s", value: 24 }], unit: "%" },
  defaultDuration: 4,
  minDuration: 1.5,
  render(p, f) {
    const L = layout(f);
    const { enter, exit } = life(f.t, f.duration, 0.35, 0.35);
    const max = Math.max(...p.bars.map((b) => b.value), 1e-9);
    const pick = p.highlight ?? p.bars.reduce((a, b) => (b.value > a.value ? b : a)).label;
    const W = Math.min(L.textWidth, 1400 * L.u);
    const H = Math.min(f.height * (L.portrait ? 0.38 : 0.5), 640 * L.u);
    const gap = 26 * L.u;
    const bw = (W - gap * (p.bars.length - 1)) / p.bars.length;
    const labelSize = Math.min(34 * L.u, bw / 4);
    return (
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", opacity: enter * (1 - exit) }}>
        <div style={{ padding: `${44 * L.u}px ${48 * L.u}px`, borderRadius: 28 * L.u, background: withAlpha(p.panel, 0.88), display: "flex", flexDirection: "column", gap: 30 * L.u }}>
          {p.title ? <div style={{ font: `800 ${fitSize(p.title, 56 * L.u, W, 1)}px/1.1 ${fontFamily(p.font)}`, color: p.color }}>{p.title}</div> : null}
          <div style={{ position: "relative", width: W, height: H, display: "flex", alignItems: "flex-end", gap, borderBottom: `${3 * L.u}px solid ${withAlpha(p.color, 0.3)}` }}>
            {p.bars.map((b, i) => {
              const t = stagger(f.t, i, 0.12, 0.2);
              const g = t <= 0 ? 0 : clamp(spring(t, 0, 1, springs.snappy), 0, 1.04);
              const hgt = (b.value / max) * (H - 70 * L.u) * g;
              return (
                <div style={{ flex: "none", width: bw, height: "100%", display: "flex", flexDirection: "column", justifyContent: "flex-end", alignItems: "center", gap: 10 * L.u }}>
                  <div style={{ font: `800 ${labelSize * 1.15}px/1 ${fontFamily(p.font)}`, color: p.color, opacity: clamp(t * 4), fontVariantNumeric: "tabular-nums" }}>
                    {formatNumber(b.value * clamp(g), p.decimals)}
                    {p.unit}
                  </div>
                  <div style={{ width: "100%", height: hgt, borderRadius: `${12 * L.u}px ${12 * L.u}px 0 0`, background: b.label === pick ? p.accent : withAlpha(p.color, 0.35) }} />
                </div>
              );
            })}
          </div>
          <div style={{ display: "flex", gap }}>
            {p.bars.map((b) => (
              <div style={{ width: bw, textAlign: "center", font: `600 ${labelSize}px/1.15 ${fontFamily(p.font)}`, color: withAlpha(p.color, 0.78) }}>{b.label}</div>
            ))}
          </div>
        </div>
      </div>
    );
  },
});

export const lineChart = defineTemplate({
  name: "line-chart",
  title: "Line chart",
  category: "data",
  description: "A line drawn from left to right through a series of values, with the last value called out at its end. For a trend over time.",
  props: z.object({
    title: z.string().max(60).optional(),
    values: z.array(z.number()).min(2).max(60),
    labels: z.array(z.string().max(12)).max(12).default([]).describe("a few labels spread along the bottom, first to last"),
    unit: z.string().max(8).default(""),
    decimals: z.number().int().min(0).max(2).default(0),
    accent: color(ACCENT),
    color: color(INK),
    panel: color(PANEL),
    font: font(),
  }),
  example: { title: "Weekly views", values: [12, 15, 14, 22, 30, 29, 41, 55, 72], labels: ["Jan", "Feb", "Mar"], unit: "k" },
  defaultDuration: 4,
  minDuration: 1.5,
  render(p, f) {
    const L = layout(f);
    const { enter, exit } = life(f.t, f.duration, 0.35, 0.35);
    const W = Math.min(L.textWidth, 1400 * L.u);
    const H = Math.min(f.height * (L.portrait ? 0.32 : 0.45), 560 * L.u);
    const lo = Math.min(...p.values);
    const hi = Math.max(...p.values);
    const pad = (hi - lo) * 0.12 || 1;
    const x = (i: number) => (i / (p.values.length - 1)) * W;
    const y = (v: number) => H - ((v - (lo - pad)) / (hi - lo + 2 * pad)) * H;
    const pts = p.values.map((v, i) => [x(i), y(v)] as const);
    const draw = ease.inOutCubic(progress(f.t, 0.25, Math.max(0.9, Math.min(2.2, f.duration * 0.6))));
    // the line so far, ending partway along a segment
    const pos = draw * (pts.length - 1);
    const k = Math.min(pts.length - 2, Math.floor(pos));
    const frac = pos - k;
    const head = [mix(pts[k]![0], pts[k + 1]![0], frac), mix(pts[k]![1], pts[k + 1]![1], frac)] as const;
    const shown = [...pts.slice(0, k + 1), head];
    const d = shown.map(([a, b], i) => `${i ? "L" : "M"}${a.toFixed(1)},${b.toFixed(1)}`).join(" ");
    const area = `${d} L${head[0].toFixed(1)},${H} L0,${H} Z`;
    const headValue = mix(p.values[k]!, p.values[k + 1]!, frac);
    const sw = 7 * L.u;
    return (
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", opacity: enter * (1 - exit) }}>
        <div style={{ padding: `${44 * L.u}px ${56 * L.u}px`, borderRadius: 28 * L.u, background: withAlpha(p.panel, 0.88), display: "flex", flexDirection: "column", gap: 28 * L.u }}>
          {p.title ? <div style={{ font: `800 ${fitSize(p.title, 56 * L.u, W, 1)}px/1.1 ${fontFamily(p.font)}`, color: p.color }}>{p.title}</div> : null}
          <div style={{ position: "relative", width: W, height: H }}>
            <svg width={W} height={H} style={{ position: "absolute", overflow: "visible" }}>
              {[0.25, 0.5, 0.75, 1].map((g) => <line x1={0} x2={W} y1={H * g} y2={H * g} stroke={withAlpha(p.color, 0.12)} stroke-width={2 * L.u} />)}
              <path d={area} fill={withAlpha(p.accent, 0.16)} />
              <path d={d} fill="none" stroke={p.accent} stroke-width={sw} stroke-linejoin="round" stroke-linecap="round" />
              <circle cx={head[0]} cy={head[1]} r={sw * 1.6} fill={p.accent} />
            </svg>
            <div style={{ position: "absolute", left: head[0], top: head[1] - 30 * L.u, transform: `translate(${head[0] > W * 0.8 ? "-100%" : "-50%"}, -100%)`, font: `800 ${40 * L.u}px/1 ${fontFamily(p.font)}`, color: p.color, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", textShadow: lift(L.u, 0.5) }}>
              {formatNumber(headValue, p.decimals)}
              {p.unit}
            </div>
          </div>
          {p.labels.length ? (
            <div style={{ display: "flex", justifyContent: "space-between", width: W, font: `600 ${30 * L.u}px/1 ${fontFamily(p.font)}`, color: withAlpha(p.color, 0.7) }}>
              {p.labels.map((l) => <span>{l}</span>)}
            </div>
          ) : null}
        </div>
      </div>
    );
  },
});
