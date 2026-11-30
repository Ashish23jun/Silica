// Titles: the opening line, a hook, a chapter break, the end card.
import { z } from "zod";
import { clamp, ease, life, mix, progress, spring, springs, stagger, withAlpha } from "../../motion/index.ts";
import { Fragment, h } from "../jsx.ts";
import { ACCENT, color, defineTemplate, fitSize, font, fontFamily, INK, layout, lift, PANEL, placeY, position } from "../template.ts";

export const titleCard = defineTemplate({
  name: "title-card",
  title: "Title card",
  category: "titles",
  description: "A title with an optional subtitle and an accent line, rising in and fading out. For the opening, or naming what comes next.",
  props: z.object({
    title: z.string().min(1).max(80),
    subtitle: z.string().max(120).optional(),
    position: position(),
    backdrop: z.enum(["none", "dim", "panel"]).default("none").describe("none over footage, dim darkens the frame, panel puts a card behind"),
    accent: color(ACCENT),
    color: color(INK),
    font: font(),
  }),
  example: { title: "Why we built this", subtitle: "Three years, one idea" },
  defaultDuration: 3,
  minDuration: 1.2,
  render(p, f) {
    const L = layout(f);
    const { enter, exit } = life(f.t, f.duration, 0.6, 0.4);
    const size = fitSize(p.title, (L.portrait ? 104 : 112) * L.u, L.textWidth, 2);
    const sub = p.subtitle ? fitSize(p.subtitle, 44 * L.u, L.textWidth, 2) : 0;
    const rise = spring(f.t, 1, 0, springs.gentle);
    const subIn = ease.smooth(progress(f.t, 0.18, 0.75));
    const line = ease.smooth(progress(f.t, 0.25, 0.85));
    const shown = 1 - exit;
    return (
      <>
        {p.backdrop === "dim" ? <div style={{ position: "absolute", inset: 0, background: withAlpha("#000000", 0.45 * enter * shown) }} /> : null}
        <div
          style={{
            position: "absolute", left: 0, right: 0, top: placeY(p.position, f), display: "flex", justifyContent: "center",
            transform: `translateY(-50%) translateY(${(rise * 40 - exit * 24) * L.u}px)`, opacity: enter * shown,
          }}
        >
          <div
            style={{
              display: "flex", flexDirection: "column", alignItems: "center", gap: 22 * L.u, maxWidth: L.textWidth,
              padding: p.backdrop === "panel" ? `${48 * L.u}px ${64 * L.u}px` : 0, borderRadius: 28 * L.u,
              background: p.backdrop === "panel" ? withAlpha(PANEL, 0.86) : "transparent",
            }}
          >
            <div style={{ font: `800 ${size}px/1.04 ${fontFamily(p.font)}`, color: p.color, textAlign: "center", letterSpacing: "-0.02em", textWrap: "balance", textShadow: p.backdrop === "panel" ? "none" : lift(L.u) }}>
              {p.title}
            </div>
            <div style={{ height: 8 * L.u, width: 180 * L.u * line, background: p.accent, borderRadius: 8 * L.u }} />
            {p.subtitle ? (
              <div style={{ font: `500 ${sub}px/1.25 ${fontFamily(p.font)}`, color: withAlpha(p.color, 0.86), textAlign: "center", textWrap: "balance", opacity: subIn, transform: `translateY(${(1 - subIn) * 16 * L.u}px)`, textShadow: p.backdrop === "panel" ? "none" : lift(L.u, 0.4) }}>
                {p.subtitle}
              </div>
            ) : null}
          </div>
        </div>
      </>
    );
  },
});

export const hookTitle = defineTemplate({
  name: "hook-title",
  title: "Hook title",
  category: "titles",
  description: "Big, heavy words that pop in one after another, with chosen words in the accent colour. For the first second of a short video.",
  props: z.object({
    text: z.string().min(1).max(60),
    emphasis: z.array(z.string()).max(6).default([]).describe("words to colour with the accent"),
    position: position(),
    accent: color(ACCENT),
    color: color(INK),
    font: font(),
  }),
  example: { text: "Most videos lose you in one second", emphasis: ["one", "second"] },
  defaultDuration: 2.5,
  minDuration: 1,
  render(p, f) {
    const L = layout(f);
    const words = p.text.split(/\s+/).filter(Boolean);
    const size = fitSize(p.text, (L.portrait ? 132 : 128) * L.u, L.textWidth, 3, 0.6);
    const each = Math.min(0.09, (f.duration * 0.35) / Math.max(1, words.length));
    const out = life(f.t, f.duration, 0.01, 0.28).exit;
    const marked = new Set(p.emphasis.map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "")));
    return (
      <div
        style={{
          position: "absolute", left: 0, right: 0, top: placeY(p.position, f), display: "flex", justifyContent: "center",
          transform: `translateY(-50%) scale(${mix(1, 0.92, out)})`, opacity: 1 - out,
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", columnGap: 0.26 * size, rowGap: 0.02 * size, maxWidth: L.textWidth }}>
          {words.map((w, i) => {
            const t = stagger(f.t, i, each);
            const s = spring(t, 0.7, 1, springs.snappy);
            const hot = marked.has(w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ""));
            return (
              <span
                style={{
                  display: "inline-block", font: `900 ${size}px/1.02 ${fontFamily(p.font)}`, letterSpacing: "-0.025em",
                  color: hot ? p.accent : p.color, opacity: clamp(t * 14), transform: `scale(${t <= 0 ? 0.7 : s})`, transformOrigin: "50% 80%",
                  textShadow: lift(L.u, 0.55), WebkitTextStroke: `${3 * L.u}px rgba(0,0,0,0.35)`, paintOrder: "stroke fill",
                }}
              >
                {w}
              </span>
            );
          })}
        </div>
      </div>
    );
  },
});

export const chapterTitle = defineTemplate({
  name: "chapter-title",
  title: "Chapter title",
  category: "structure",
  description: "A chapter or section break: a number, a line that sweeps across, and the chapter's name rising from behind it.",
  props: z.object({
    title: z.string().min(1).max(60),
    number: z.string().max(6).optional().describe('e.g. "01" or "Part 2"'),
    backdrop: z.enum(["none", "dim", "solid"]).default("dim"),
    accent: color(ACCENT),
    color: color(INK),
    background: color(PANEL),
    font: font(),
  }),
  example: { number: "02", title: "Start with the moment that matters" },
  defaultDuration: 2.5,
  minDuration: 1.2,
  render(p, f) {
    const L = layout(f);
    const { enter, exit } = life(f.t, f.duration, 0.4, 0.35);
    const size = fitSize(p.title, (L.portrait ? 92 : 96) * L.u, Math.min(L.textWidth, 900 * L.u), 2, 0.6);
    const sweep = ease.smooth(progress(f.t, 0.05, 0.6));
    const rise = ease.smooth(progress(f.t, 0.25, 0.9));
    const num = ease.smooth(progress(f.t, 0, 0.5));
    const width = Math.min(L.textWidth, 900 * L.u);
    return (
      <>
        {p.backdrop !== "none" ? (
          <div style={{ position: "absolute", inset: 0, background: p.backdrop === "solid" ? p.background : withAlpha("#000000", 0.55), opacity: enter * (1 - exit) }} />
        ) : null}
        <div style={{ position: "absolute", left: (f.width - width) / 2, width, top: f.height / 2, opacity: 1 - exit, transform: `translateY(${-exit * 30 * L.u}px)` }}>
          {p.number ? (
            <div style={{ position: "absolute", top: -72 * L.u, left: 0, font: `700 ${46 * L.u}px/1 ${fontFamily(p.font)}`, color: p.accent, letterSpacing: "0.12em", opacity: num, transform: `translateX(${(1 - num) * -30 * L.u}px)` }}>
              {p.number}
            </div>
          ) : null}
          <div style={{ height: 6 * L.u, width: width * sweep, background: p.accent, borderRadius: 6 * L.u }} />
          <div style={{ overflow: "hidden", paddingTop: 22 * L.u }}>
            <div style={{ font: `800 ${size}px/1.06 ${fontFamily(p.font)}`, color: p.color, letterSpacing: "-0.02em", textWrap: "balance", transform: `translateY(${(1 - rise) * 110}%)`, opacity: rise }}>
              {p.title}
            </div>
          </div>
        </div>
      </>
    );
  },
});

export const endCard = defineTemplate({
  name: "end-card",
  title: "End card",
  category: "structure",
  description: "The closing card: a line of thanks or a takeaway, a call to action on a gently pulsing button, and an optional handle.",
  props: z.object({
    title: z.string().min(1).max(60),
    action: z.string().max(40).optional().describe('the button, e.g. "Follow for more"'),
    handle: z.string().max(40).optional().describe('e.g. "@studio"'),
    backdrop: z.enum(["none", "dim", "solid"]).default("solid"),
    accent: color(ACCENT),
    color: color(INK),
    background: color(PANEL),
    font: font(),
  }),
  example: { title: "Cut what doesn't earn its place", action: "Follow for more", handle: "@yourname" },
  defaultDuration: 4,
  minDuration: 1.5,
  render(p, f) {
    const L = layout(f);
    const { enter, exit } = life(f.t, f.duration, 0.5, 0.5);
    const size = fitSize(p.title, (L.portrait ? 96 : 92) * L.u, L.textWidth, 3);
    const rise = spring(f.t, 1, 0, springs.gentle);
    const btnT = f.t - 0.35;
    const pop = btnT <= 0 ? 0 : spring(btnT, 0, 1, springs.bouncy);
    const pulse = btnT > 1 ? 1 + 0.035 * Math.sin((btnT - 1) * Math.PI * 1.6) : 1;
    const handleIn = ease.smooth(progress(f.t, 0.6, 1.1));
    const dark = p.accent;
    return (
      <>
        {p.backdrop !== "none" ? <div style={{ position: "absolute", inset: 0, background: p.backdrop === "solid" ? p.background : withAlpha("#000000", 0.6), opacity: p.backdrop === "solid" ? 1 - exit : enter * (1 - exit) }} /> : null}
        <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 48 * L.u, opacity: 1 - exit }}>
          <div style={{ font: `800 ${size}px/1.06 ${fontFamily(p.font)}`, color: p.color, textAlign: "center", maxWidth: L.textWidth, textWrap: "balance", letterSpacing: "-0.02em", opacity: enter, transform: `translateY(${rise * 40 * L.u}px)` }}>
            {p.title}
          </div>
          {p.action ? (
            <div style={{ font: `800 ${44 * L.u}px/1 ${fontFamily(p.font)}`, color: "#111111", background: dark, padding: `${28 * L.u}px ${56 * L.u}px`, borderRadius: 999, transform: `scale(${pop * pulse})`, boxShadow: `0 ${10 * L.u}px ${40 * L.u}px ${withAlpha(dark, 0.35)}` }}>
              {p.action}
            </div>
          ) : null}
          {p.handle ? (
            <div style={{ font: `600 ${38 * L.u}px/1 ${fontFamily(p.font)}`, color: withAlpha(p.color, 0.75), opacity: handleIn, letterSpacing: "0.02em" }}>{p.handle}</div>
          ) : null}
        </div>
      </>
    );
  },
});
