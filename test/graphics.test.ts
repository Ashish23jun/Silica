// Phase 7: graphics. The motion maths, the template registry, checks on graphic items, the agent's
// graphics tools, and (with Chrome) graphics drawn frame-exact by the compositor.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callTool, PLAN_TOOLS, studioTools, Workspace, type StudioTool } from "../src/agent/tools.ts";
import { h, toHtml } from "../src/graphics/jsx.ts";
import { previewTimeline, previewTimes } from "../src/graphics/preview.ts";
import { checkGraphics, describeTemplates, getTemplate, renderGraphic, resolveGraphic, TEMPLATES } from "../src/graphics/registry.ts";
import { fitSize, layout } from "../src/graphics/template.ts";
import {
  clamp, cubicBezier, ease, formatNumber, interpolate, keyframes, life, mixColor, noise, parseColor, spring, springDuration, springs, stagger, typed, withAlpha,
} from "../src/motion/index.ts";
import { createProject, type Project } from "../src/project/project.ts";
import { Renderer } from "../src/render/renderer.ts";
import type { Timeline } from "../src/timeline/index.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const hasChrome = !!process.env.STUDIO_CHROME || fs.existsSync("/Applications/Google Chrome.app") || fs.existsSync("/usr/bin/google-chrome");

describe("motion", () => {
  it("eases from 0 to 1, and the bezier matches its ends and midpoint", () => {
    for (const [name, f] of Object.entries(ease)) {
      expect(f(0), name).toBeCloseTo(0, 5);
      expect(f(1), name).toBeCloseTo(1, 5);
    }
    const linear = cubicBezier(0.25, 0.25, 0.75, 0.75);
    for (const p of [0.1, 0.5, 0.9]) expect(linear(p)).toBeCloseTo(p, 4);
    expect(ease.outQuad(0.5)).toBeGreaterThan(0.5);
    expect(ease.inQuad(0.5)).toBeLessThan(0.5);
  });

  it("interpolates, holds at the ends, and runs through keyframes", () => {
    expect(interpolate(5, [0, 10], [100, 200])).toBe(150);
    expect(interpolate(-5, [0, 10], [100, 200])).toBe(100);
    expect(interpolate(15, [0, 10], [100, 200])).toBe(200);
    expect(interpolate(15, [0, 10], [100, 200], { clamp: false })).toBe(250);
    expect(interpolate(15, [0, 10, 20], [0, 1, 0])).toBeCloseTo(0.5);
    const k = [{ at: 0, value: 0 }, { at: 1, value: 10 }, { at: 2, value: 4 }];
    expect(keyframes(-1, k)).toBe(0);
    expect(keyframes(0.5, k)).toBeCloseTo(5);
    expect(keyframes(1.5, k)).toBeCloseTo(7);
    expect(keyframes(9, k)).toBe(4);
  });

  it("springs start where asked, settle on the target, and overshoot only when underdamped", () => {
    for (const [name, cfg] of Object.entries(springs)) {
      expect(spring(0, 0, 1, cfg), name).toBeCloseTo(0, 6);
      expect(spring(springDuration(cfg) + 0.5, 0, 1, cfg), name).toBeCloseTo(1, 2);
      expect(spring(-1, 3, 7, cfg)).toBe(3);
    }
    const peak = (cfg: object) => Math.max(...Array.from({ length: 300 }, (_, i) => spring(i / 100, 0, 1, cfg)));
    expect(peak(springs.bouncy)).toBeGreaterThan(1.1);
    expect(peak(springs.stiff)).toBeLessThan(1.02);
    expect(peak({ stiffness: 100, damping: 40 })).toBeLessThanOrEqual(1 + 1e-9); // overdamped
    expect(peak({ stiffness: 100, damping: 20 })).toBeLessThanOrEqual(1 + 1e-9); // critically damped
  });

  it("life goes in, holds and goes out within the duration", () => {
    expect(life(0, 3).enter).toBe(0);
    expect(life(1.5, 3)).toMatchObject({ enter: 1, exit: 0 });
    expect(life(3, 3).exit).toBeCloseTo(1);
    expect(stagger(1, 2, 0.1, 0.2)).toBeCloseTo(0.6);
  });

  it("colours, noise, typing and numbers", () => {
    expect(parseColor("#ff8000")).toEqual([255, 128, 0, 1]);
    expect(parseColor("#f80")).toEqual([255, 136, 0, 1]);
    expect(parseColor("rgba(1, 2, 3, 0.5)")).toEqual([1, 2, 3, 0.5]);
    expect(mixColor("#000000", "#ffffff", 0.5)).toBe("rgba(128, 128, 128, 1)");
    expect(withAlpha("#ffffff", 0.25)).toBe("rgba(255, 255, 255, 0.25)");
    expect(noise(1.3, 4)).toBe(noise(1.3, 4));
    for (let x = 0; x < 20; x += 0.37) expect(Math.abs(noise(x))).toBeLessThanOrEqual(1);
    expect(typed("hello", 0.25, 10)).toBe("he");
    expect(typed("héllo 🎬", 10, 10)).toBe("héllo 🎬");
    expect(formatNumber(2400000)).toBe("2,400,000");
    expect(formatNumber(-1234.567, 2)).toBe("-1,234.57");
    expect(clamp(5)).toBe(1);
  });
});

describe("our JSX", () => {
  it("builds trees, calls components, flattens fragments, and prints HTML with units", () => {
    const Box = (p: { n: number }) => h("b", null, `n=${p.n}`);
    const tree = h("div", { style: { width: 10, opacity: 0.5, lineHeight: 1.2, fontSize: "2em" }, className: "x" }, h(Box as never, { n: 3 }), [null, false, "a", 1], "<&>");
    expect(toHtml(tree)).toBe('<div style="width:10px;opacity:0.5;line-height:1.2;font-size:2em" class="x"><b>n=3</b>a1&lt;&amp;&gt;</div>');
  });
});

describe("templates", () => {
  const sizes: [number, number][] = [[1920, 1080], [1080, 1920], [1080, 1080], [640, 360]];

  it("have unique names, examples that pass their own props, and sensible lengths", () => {
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(15);
    expect(new Set(TEMPLATES.map((t) => t.name)).size).toBe(TEMPLATES.length);
    for (const t of TEMPLATES) {
      expect(t.name, t.name).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(t.props.safeParse(t.example).success, t.name).toBe(true);
      expect(t.minDuration, t.name).toBeLessThanOrEqual(t.defaultDuration);
      expect(t.description.length, t.name).toBeGreaterThan(30);
    }
  });

  it("draw at every size and moment without NaN or undefined, and the same input draws the same", () => {
    for (const t of TEMPLATES) {
      const r = resolveGraphic(t.name, t.example);
      if (!r.ok) throw new Error(r.error);
      for (const [width, height] of sizes) {
        const d = t.defaultDuration;
        for (const at of [0, 0.01, 0.2, d / 3, d / 2, d - 0.2, d - 0.001, d]) {
          const html = toHtml(renderGraphic(r, { t: at, duration: d, fps: 30, width, height }));
          expect(html, `${t.name} ${width}x${height} at ${at}`).not.toMatch(/NaN|undefined|Infinity/);
          expect(html).toBe(toHtml(renderGraphic(r, { t: at, duration: d, fps: 30, width, height })));
        }
      }
    }
  });

  it("show their text once arrived", () => {
    const r = resolveGraphic("lower-third", { name: "Asha Rao", role: "Founder" });
    if (!r.ok) throw new Error(r.error);
    const html = toHtml(renderGraphic(r, { t: 2, duration: 4, fps: 30, width: 1920, height: 1080 }));
    expect(html).toContain("Asha Rao");
    expect(html).toContain("Founder");
  });

  it("fit text to its width, and lay out by the frame's short side", () => {
    expect(fitSize("short", 100, 1000, 1)).toBe(100);
    expect(fitSize("a much longer line of text than fits", 100, 400, 1)).toBeLessThan(100);
    expect(layout({ width: 1080, height: 1920 })).toMatchObject({ u: 1, portrait: true });
    expect(layout({ width: 3840, height: 2160 }).u).toBe(2);
  });

  it("refuse bad props and unknown names with a way to fix them", () => {
    const bad = resolveGraphic("lower-third", { name: 5 });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toMatch(/name/);
    const typo = resolveGraphic("titel-card", {});
    expect(!typo.ok && typo.fix).toMatch(/title-card/);
    expect(resolveGraphic("counter", { to: 5, accent: "not a colour" }).ok).toBe(false);
    expect(resolveGraphic("counter", { to: 5, accent: "rgb(1, 2, 3)" }).ok).toBe(true);
  });

  it("are described with their props, defaults and an example", () => {
    const text = describeTemplates({ name: "bar-chart" });
    expect(text).toMatch(/^bar-chart \(data/);
    expect(text).toMatch(/bars: \{label: string.*\}\[\] \(1-8\) \(required\)/);
    expect(text).toMatch(/e\.g\. \{/);
    expect(describeTemplates({ category: "callouts", props: false }).split("\n")).toHaveLength(2);
    expect(getTemplate("nope")).toBeUndefined();
  });

  it("preview over a plain background at moments that show arriving, holding and leaving", () => {
    const tl = previewTimeline("counter", { to: 9 }, { width: 640, height: 360, fps: 30 });
    expect(tl.tracks[0]!.items[0]).toMatchObject({ kind: "graphic", template: "counter", start: 0, end: 3 });
    const times = previewTimes(3);
    expect(times[0]).toBeGreaterThan(0);
    expect(times.at(-1)).toBeLessThan(3);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

const timeline = (items: object[]): Timeline => ({
  fps: 30, width: 640, height: 360, media: [], tracks: [{ id: "graphics", items: items as never }],
});

describe("graphic items in the timeline", () => {
  it("are checked: unknown templates and bad props are errors, too short is a warning", () => {
    const problems = checkGraphics(timeline([
      { kind: "graphic", id: "g1", template: "nope", start: 0, end: 2 },
      { kind: "graphic", id: "g2", template: "counter", start: 2, end: 4, props: { to: "lots" } },
      { kind: "graphic", id: "g3", template: "title-card", start: 4, end: 4.5, props: { title: "Hi" } },
      { kind: "graphic", id: "g4", template: "title-card", start: 5, end: 8, props: { title: "Fine" } },
    ]));
    expect(problems.map((p) => [p.ids?.[0], p.severity])).toEqual([["g1", "error"], ["g2", "error"], ["g3", "warning"]]);
  });

  let lib: string;
  let project: Project;
  beforeAll(() => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), "studio-gfx-"));
    project = createProject(lib, "Graphics");
  });
  afterAll(() => fs.rmSync(lib, { recursive: true, force: true }));

  it("refuse to apply with a bad graphic, and apply good ones with warnings", () => {
    const before = project.revision();
    const bad = project.applyOps([{ op: "addTrack", id: "graphics" }, { op: "add", track: "graphics", item: { kind: "graphic", template: "counter", start: 0, end: 2, props: {} } }]);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.problems[0]!.message).toMatch(/counter props/);
    expect(project.revision()).toBe(before);
    const src = project.workingCopy().replace('<Track id="audio" />', '<Track id="audio" />\n  <Track id="g"><Graphic id="g1" template="countr" start={0} end={2} /></Track>');
    const refused = project.applySource(src);
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.problems[0]).toMatchObject({ fix: expect.stringMatching(/counter/), line: expect.any(Number) });
    const short = project.applyOps([{ op: "addTrack", id: "graphics" }, { op: "add", track: "graphics", item: { kind: "graphic", template: "counter", start: 0, end: 0.5, props: { to: 3 } } }]);
    expect(short.ok && short.warnings.map((w) => w.message).join()).toMatch(/too short/);
  });
});

describe("graphics tools", () => {
  let lib: string;
  let project: Project;
  let ws: Workspace;
  let tools: StudioTool[];
  beforeAll(() => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), "studio-gfx-tools-"));
    project = createProject(lib, "Tools", { width: 640, height: 360 });
    project.applyOps([{ op: "add", track: "video", item: { kind: "text", content: "hello", start: 0, end: 6 } }], "you");
    ws = new Workspace(project);
    tools = studioTools(ws);
  });
  afterAll(async () => {
    await ws.close();
    fs.rmSync(lib, { recursive: true, force: true });
  });

  it("list templates, and can look at only part of them while planning", async () => {
    const all = await callTool(tools, "list_graphics", { brief: true });
    expect(all.text.split("\n")).toHaveLength(TEMPLATES.length);
    const one = await callTool(tools, "list_graphics", { name: "lower-thrid" });
    expect(one.isError).toBe(true);
    expect(one.text).toMatch(/lower-third/);
    expect(PLAN_TOOLS.has("list_graphics") && PLAN_TOOLS.has("preview_graphic")).toBe(true);
    expect(PLAN_TOOLS.has("add_graphic")).toBe(false);
  });

  it("add a graphic on a graphics track made for it, with the template's length by default", async () => {
    const bad = await callTool(tools, "add_graphic", { template: "lower-third", start: 1 });
    expect(bad.isError).toBe(true);
    const ok = await callTool(tools, "add_graphic", { template: "lower-third", start: 1, props: { name: "Asha" }, y: -40 });
    expect(ok.isError).toBeFalsy();
    const tl = project.read();
    expect(tl.tracks.at(-1)!.id).toBe("graphics");
    expect(tl.tracks.at(-1)!.items[0]).toMatchObject({ kind: "graphic", template: "lower-third", start: 1, end: 5, y: -40, props: { name: "Asha" } });
    const long = await callTool(tools, "add_graphic", { template: "end-card", start: 5, props: { title: "Bye" } });
    expect(long.text).toMatch(/makes the edit longer/);
    const clash = await callTool(tools, "add_graphic", { template: "counter", start: 2, props: { to: 1 } });
    expect(clash.isError).toBe(true); // overlaps the lower third on the same track
    expect((await callTool(tools, "add_graphic", { template: "counter", start: 2, props: { to: 1 }, track: "numbers" })).isError).toBeFalsy();
  });

  it.skipIf(!hasChrome)("preview on its own or over the edit, without changing it", { timeout: 60_000 }, async () => {
    const rev = project.revision();
    const alone = await callTool(tools, "preview_graphic", { template: "hook-title", props: { text: "Wait for it" } });
    expect(alone.images).toHaveLength(6);
    const over = await callTool(tools, "preview_graphic", { template: "counter", props: { to: 7 }, at: 0.5, times: [1, 9] });
    expect(over.images).toHaveLength(1);
    expect(over.text).toMatch(/over the edit from 0\.5s/);
    expect(project.revision()).toBe(rev);
    const look = await callTool(tools, "look", { times: [1] });
    expect(look.text).toMatch(new RegExp(`Revision ${rev}`));
  });
});

/** RGB at (x, y) in a PNG. */
function pixel(png: Buffer, width: number, x: number, y: number): [number, number, number] {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png });
  const i = (y * width + x) * 3;
  return [raw[i]!, raw[i + 1]!, raw[i + 2]!];
}
const isRed = ([r, g, b]: number[]) => r > 200 && g < 60 && b < 60;

describe.skipIf(!hasChrome || !hasFfmpeg)("graphics in the compositor", { timeout: 60_000 }, () => {
  let r: Renderer;
  const dir = os.tmpdir();
  beforeAll(async () => {
    r = await Renderer.open();
  }, 60_000);
  afterAll(async () => r?.close());

  const W = 640;
  const H = 360;
  const tl = (items: object[]): Timeline => ({ fps: 30, width: W, height: H, background: "#000000", media: [], tracks: [{ id: "g", items: items as never }] });

  it("draws the frame the time asks for: a progress bar is half full halfway", async () => {
    await r.load(tl([{ kind: "graphic", id: "p", template: "progress-bar", start: 1, end: 5, props: { accent: "#ff0000", thickness: 40 } }]), dir);
    const half = await r.frame(3);
    expect(isRed(pixel(half.png, W, W * 0.25, 2))).toBe(true);
    expect(isRed(pixel(half.png, W, W * 0.75, 2))).toBe(false);
    const nearEnd = await r.frame(4.9);
    expect(isRed(pixel(nearEnd.png, W, W * 0.9, 2))).toBe(true);
    const before = await r.frame(0.5);
    expect(isRed(pixel(before.png, W, 10, 2))).toBe(false);
  });

  it("draws the same frame the same way whatever was drawn before", async () => {
    await r.load(tl([{ kind: "graphic", id: "h", template: "hook-title", start: 0, end: 2.5, props: { text: "Same every time" } }]), dir);
    const a = await r.frame(0.4);
    await r.frame(2.2);
    await r.frame(0.1);
    const b = await r.frame(0.4);
    expect(b.png.equals(a.png)).toBe(true);
  });

  it("moves the whole graphic with the item transform, and warns about a missing template", async () => {
    const box = { kind: "graphic", id: "b", template: "highlight-box", start: 0, end: 3, props: { width: 200, height: 120, accent: "#ff0000" } };
    await r.load(tl([box]), dir);
    const centred = await r.frame(1.5);
    await r.load(tl([{ ...box, x: 150 }]), dir);
    const moved = await r.frame(1.5);
    expect(centred.png.equals(moved.png)).toBe(false);
    await r.load(tl([{ kind: "graphic", id: "x", template: "nope", start: 0, end: 2 }]), dir);
    const missing = await r.frame(1);
    expect(missing.warnings.join()).toMatch(/nope/);
  });
});
