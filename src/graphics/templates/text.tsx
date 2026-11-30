// Text on screen: who's speaking, words in rhythm, typing, quotes, lists.
import { z } from "zod";
import { clamp, ease, life, mix, progress, spring, springs, stagger, typed, withAlpha } from "../../motion/index.ts";
import { Fragment, h } from "../jsx.ts";
import { ACCENT, color, defineTemplate, fitSize, font, fontFamily, INK, layout, lift, PANEL, placeY, position } from "../template.ts";

export const lowerThird = defineTemplate({
  name: "lower-third",
  title: "Lower third",
  category: "text",
  description: "A name and a role on a panel that slides in near the bottom, led by an accent bar. For introducing who's speaking.",
  props: z.object({
    name: z.string().min(1).max(40),
    role: z.string().max(60).optional(),
    side: z.enum(["left", "right"]).default("left"),
    accent: color(ACCENT),
    color: color(INK),
    panel: color(PANEL),
    font: font(),
  }),
  example: { name: "Asha Rao", role: "Founder, Studio" },
  defaultDuration: 4,
  minDuration: 1.5,
  render(p, f) {
    const L = layout(f);
    const bar = ease.smooth(progress(f.t, 0, 0.35));
    const slide = ease.smooth(progress(f.t, 0.12, 0.6));
    const roleIn = ease.smooth(progress(f.t, 0.3, 0.75));
    const out = life(f.t, f.duration, 0.01, 0.4).exit;
    const nameSize = fitSize(p.name, (L.portrait ? 64 : 60) * L.u, f.width * 0.7, 1);
    const roleSize = p.role ? fitSize(p.role, (L.portrait ? 38 : 36) * L.u, f.width * 0.7, 1) : 0;
    const bottom = L.portrait ? f.height * 0.24 : L.safeBottom + f.height * 0.04;
    const left = p.side === "left";
    const dir = left ? -1 : 1;
    return (
      <div style={{ position: "absolute", bottom, [left ? "left" : "right"]: L.safeX, display: "flex", flexDirection: left ? "row" : "row-reverse", alignItems: "stretch", opacity: 1 - out, transform: `translateX(${dir * out * 40 * L.u}px)` }}>
        <div style={{ width: 10 * L.u, background: p.accent, borderRadius: 4 * L.u, transform: `scaleY(${bar})`, transformOrigin: "bottom" }} />
        <div style={{ overflow: "hidden" }}>
          <div style={{ background: withAlpha(p.panel, 0.88), padding: `${20 * L.u}px ${32 * L.u}px`, transform: `translateX(${dir * (1 - slide) * 105}%)`, display: "flex", flexDirection: "column", gap: 8 * L.u, alignItems: left ? "flex-start" : "flex-end" }}>
            <div style={{ font: `800 ${nameSize}px/1.1 ${fontFamily(p.font)}`, color: p.color, whiteSpace: "nowrap", letterSpacing: "-0.01em" }}>{p.name}</div>
            {p.role ? <div style={{ font: `500 ${roleSize}px/1.15 ${fontFamily(p.font)}`, color: withAlpha(p.color, 0.78), whiteSpace: "nowrap", opacity: roleIn }}>{p.role}</div> : null}
          </div>
        </div>
      </div>
    );
  },
});

export const kineticWords = defineTemplate({
  name: "kinetic-words",
  title: "Kinetic words",
  category: "text",
  description: "A phrase shown a few words at a time, each group landing big in the centre, emphasised words in the accent colour. For punchy lines over b-roll or a plain background.",
  props: z.object({
    text: z.string().min(1).max(160),
    emphasis: z.array(z.string()).max(10).default([]),
    wordsPerBeat: z.number().int().min(1).max(4).default(2).describe("how many words land at once"),
    position: position(),
    accent: color(ACCENT),
    color: color(INK),
    font: font(),
  }),
  example: { text: "Start with the moment that matters", emphasis: ["moment"], wordsPerBeat: 2 },
  defaultDuration: 3,
  minDuration: 1,
  render(p, f) {
    const L = layout(f);
    const words = p.text.split(/\s+/).filter(Boolean);
    const beats: string[][] = [];
    for (let i = 0; i < words.length; i += p.wordsPerBeat) beats.push(words.slice(i, i + p.wordsPerBeat));
    const each = f.duration / beats.length;
    const i = Math.min(beats.length - 1, Math.floor(f.t / each));
    const local = f.t - i * each;
    const group = beats[i]!;
    const size = fitSize(group.join(" "), (L.portrait ? 150 : 140) * L.u, L.textWidth, 2, 0.62);
    const land = spring(local, 1.35, 1, springs.snappy);
    const fade = clamp(local * 18);
    const last = i === beats.length - 1;
    const out = last ? life(f.t, f.duration, 0.01, Math.min(0.25, each * 0.5)).exit : 0;
    const marked = new Set(p.emphasis.map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "")));
    return (
      <div style={{ position: "absolute", left: 0, right: 0, top: placeY(p.position, f), display: "flex", justifyContent: "center", transform: `translateY(-50%) scale(${land * mix(1, 0.94, out)})`, opacity: fade * (1 - out) }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", columnGap: 0.25 * size, maxWidth: L.textWidth, font: `900 ${size}px/1.02 ${fontFamily(p.font)}`, letterSpacing: "-0.03em", textShadow: lift(L.u, 0.55), textTransform: "uppercase" }}>
          {group.map((w) => (
            <span style={{ color: marked.has(w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "")) ? p.accent : p.color }}>{w}</span>
          ))}
        </div>
      </div>
    );
  },
});

export const typewriter = defineTemplate({
  name: "typewriter",
  title: "Typewriter",
  category: "text",
  description: "Text typed out character by character with a blinking caret, on an optional panel. For searches, prompts, messages, or a line that should feel written live.",
  props: z.object({
    text: z.string().min(1).max(200),
    speed: z.number().min(4).max(80).default(18).describe("characters a second"),
    position: position(),
    panel: z.boolean().default(true),
    mono: z.boolean().default(false).describe("a typewriter/code font"),
    accent: color(ACCENT),
    color: color(INK),
    background: color(PANEL),
    font: font(),
  }),
  example: { text: "how do I keep people watching?", speed: 20 },
  defaultDuration: 3,
  minDuration: 1,
  render(p, f) {
    const L = layout(f);
    const { enter, exit } = life(f.t, f.duration, 0.3, 0.3);
    const start = 0.25;
    const shown = typed(p.text, f.t - start, p.speed);
    const done = shown.length === [...p.text].length;
    const caretOn = !done || Math.floor((f.t - start) * 2.2) % 2 === 0;
    const family = p.mono ? `"SF Mono", Menlo, Consolas, "Courier New", monospace` : fontFamily(p.font);
    const size = fitSize(p.text, (L.portrait ? 64 : 60) * L.u, L.textWidth - 96 * L.u, 3, p.mono ? 0.62 : 0.55);
    return (
      <div style={{ position: "absolute", left: 0, right: 0, top: placeY(p.position, f), display: "flex", justifyContent: "center", transform: `translateY(-50%) translateY(${(1 - enter) * 20 * L.u}px)`, opacity: enter * (1 - exit) }}>
        <div style={{ width: L.textWidth, boxSizing: "border-box", padding: p.panel ? `${36 * L.u}px ${48 * L.u}px` : 0, background: p.panel ? withAlpha(p.background, 0.9) : "transparent", borderRadius: 24 * L.u, boxShadow: p.panel ? `0 ${12 * L.u}px ${48 * L.u}px rgba(0,0,0,0.35)` : "none" }}>
          <div style={{ font: `600 ${size}px/1.3 ${family}`, color: p.color, whiteSpace: "pre-wrap", overflowWrap: "break-word", textShadow: p.panel ? "none" : lift(L.u) }}>
            {shown}
            <span style={{ display: "inline-block", width: 0.08 * size, height: size * 1.05, marginLeft: 0.06 * size, verticalAlign: "text-bottom", background: p.accent, opacity: caretOn ? 1 : 0 }} />
          </div>
        </div>
      </div>
    );
  },
});

export const quoteCard = defineTemplate({
  name: "quote-card",
  title: "Quote card",
  category: "text",
  description: "A quotation with a large accent quote mark and the speaker's name, fading up line by line. For testimonials, sayings, or a line worth holding on screen.",
  props: z.object({
    quote: z.string().min(1).max(240),
    author: z.string().max(60).optional(),
    backdrop: z.enum(["none", "dim", "solid"]).default("dim"),
    accent: color(ACCENT),
    color: color(INK),
    background: color(PANEL),
    font: font(),
  }),
  example: { quote: "Editing is deciding what the audience never has to see.", author: "Someone who cuts a lot" },
  defaultDuration: 5,
  minDuration: 2,
  render(p, f) {
    const L = layout(f);
    const { enter, exit } = life(f.t, f.duration, 0.5, 0.45);
    const size = fitSize(p.quote, (L.portrait ? 72 : 68) * L.u, L.textWidth, 5, 0.52);
    const mark = spring(f.t, 0, 1, springs.bouncy);
    const words = p.quote.split(/\s+/);
    const each = Math.min(0.06, 1.2 / words.length);
    const authorIn = ease.smooth(progress(f.t, 0.25 + words.length * each, 0.7 + words.length * each));
    return (
      <>
        {p.backdrop !== "none" ? <div style={{ position: "absolute", inset: 0, background: p.backdrop === "solid" ? p.background : withAlpha("#000000", 0.55), opacity: (p.backdrop === "solid" ? 1 : enter) * (1 - exit) }} /> : null}
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", opacity: 1 - exit }}>
          <div style={{ width: L.textWidth, display: "flex", flexDirection: "column", gap: 28 * L.u }}>
            <div style={{ font: `900 ${220 * L.u}px/0.6 Georgia, "Times New Roman", serif`, color: p.accent, height: 110 * L.u, transform: `scale(${mark})`, transformOrigin: "left bottom" }}>“</div>
            <div style={{ font: `700 ${size}px/1.22 ${fontFamily(p.font)}`, color: p.color, textWrap: "pretty", letterSpacing: "-0.01em" }}>
              {words.map((w, i) => {
                const a = ease.smooth(progress(stagger(f.t, i, each, 0.2), 0, 0.4));
                return <span style={{ opacity: a, display: "inline-block", transform: `translateY(${(1 - a) * 0.3}em)`, marginRight: "0.25em" }}>{w}</span>;
              })}
            </div>
            {p.author ? (
              <div style={{ display: "flex", alignItems: "center", gap: 18 * L.u, opacity: authorIn, transform: `translateX(${(1 - authorIn) * -20 * L.u}px)` }}>
                <div style={{ width: 48 * L.u, height: 4 * L.u, background: p.accent }} />
                <div style={{ font: `600 ${36 * L.u}px/1.2 ${fontFamily(p.font)}`, color: withAlpha(p.color, 0.8) }}>{p.author}</div>
              </div>
            ) : null}
          </div>
        </div>
      </>
    );
  },
});

export const listReveal = defineTemplate({
  name: "list-reveal",
  title: "List reveal",
  category: "text",
  description: "A short list (up to six points) revealed one point at a time, with numbers or ticks in the accent colour. For steps, tips, or what's coming.",
  props: z.object({
    title: z.string().max(60).optional(),
    items: z.array(z.string().min(1).max(70)).min(1).max(6),
    style: z.enum(["numbers", "ticks", "dots"]).default("numbers"),
    spread: z.boolean().default(true).describe("space the points out across the graphic's length, instead of all at the start"),
    panel: z.boolean().default(true),
    accent: color(ACCENT),
    color: color(INK),
    background: color(PANEL),
    font: font(),
  }),
  example: { title: "Three rules", items: ["Open on the best moment", "Cut every pause", "End before they want you to"] },
  defaultDuration: 5,
  minDuration: 1.5,
  render(p, f) {
    const L = layout(f);
    const { enter, exit } = life(f.t, f.duration, 0.4, 0.4);
    const longest = p.items.reduce((a, b) => (b.length > a.length ? b : a), "");
    const size = fitSize(longest, (L.portrait ? 54 : 50) * L.u, L.textWidth - 190 * L.u, 2);
    const each = p.spread ? Math.max(0.25, (f.duration - 0.8) / (p.items.length + 0.5)) : 0.18;
    const width = Math.min(L.textWidth, 1100 * L.u);
    return (
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", opacity: enter * (1 - exit), transform: `translateY(${(1 - enter) * 24 * L.u}px)` }}>
        <div style={{ width, boxSizing: "border-box", padding: p.panel ? `${48 * L.u}px ${56 * L.u}px` : 0, background: p.panel ? withAlpha(p.background, 0.88) : "transparent", borderRadius: 28 * L.u, display: "flex", flexDirection: "column", gap: 30 * L.u }}>
          {p.title ? <div style={{ font: `800 ${size * 1.25}px/1.1 ${fontFamily(p.font)}`, color: p.color, letterSpacing: "-0.01em", textShadow: p.panel ? "none" : lift(L.u) }}>{p.title}</div> : null}
          {p.items.map((item, i) => {
            const t = stagger(f.t, i, each, 0.3);
            const a = ease.smooth(progress(t, 0, 0.45));
            const tick = spring(t, 0, 1, springs.bouncy);
            const marker = p.style === "numbers" ? String(i + 1) : p.style === "ticks" ? "✓" : "";
            return (
              <div style={{ display: "flex", alignItems: "center", gap: 28 * L.u, opacity: a, transform: `translateX(${(1 - a) * -40 * L.u}px)` }}>
                <div style={{ flex: "none", width: size * 1.3, height: size * 1.3, borderRadius: 999, background: p.style === "dots" ? "transparent" : p.accent, display: "flex", alignItems: "center", justifyContent: "center", transform: `scale(${t <= 0 ? 0 : tick})`, font: `900 ${size * 0.72}px/1 ${fontFamily(p.font)}`, color: "#111111" }}>
                  {p.style === "dots" ? <div style={{ width: size * 0.4, height: size * 0.4, borderRadius: 999, background: p.accent }} /> : marker}
                </div>
                <div style={{ font: `600 ${size}px/1.2 ${fontFamily(p.font)}`, color: p.color, textShadow: p.panel ? "none" : lift(L.u) }}>{item}</div>
              </div>
            );
          })}
        </div>
      </div>
    );
  },
});
