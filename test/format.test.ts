// timeline.tsx: parse, print and check.
import { describe, expect, it } from "vitest";
import {
  ATTR_ORDER,
  ATTRS,
  checkSource,
  normalize,
  parseTimeline,
  printTimeline,
  type Problem,
  type Timeline,
} from "../src/timeline/index.ts";
import { randomTimeline, SAMPLE } from "./helpers.ts";

const parsed = (src: string): Timeline => {
  const r = parseTimeline(src);
  if (!r.ok) throw new Error(r.problems.map((p) => p.message).join("\n"));
  return r.timeline;
};
const errors = (src: string): Problem[] => checkSource(src).problems.filter((p) => p.severity === "error");
const messages = (src: string) => errors(src).map((p) => p.message);

describe("round trip", () => {
  it("lists every attribute in the print order", () => {
    for (const [name, schema] of Object.entries(ATTRS)) {
      expect([...ATTR_ORDER[name as keyof typeof ATTRS]].sort(), name).toEqual(Object.keys(schema.shape).sort());
    }
  });

  it("reads back exactly what it printed, for 500 random timelines", () => {
    for (let seed = 1; seed <= 500; seed++) {
      const tl = randomTimeline(seed);
      const text = printTimeline(tl);
      const back = parseTimeline(text);
      if (!back.ok) throw new Error(`seed ${seed}: ${back.problems[0]?.message}\n${text}`);
      expect(back.timeline, `seed ${seed}`).toEqual(normalize(tl));
      expect(printTimeline(back.timeline), `seed ${seed}: printing is stable`).toBe(text);
    }
  });

  it("prints the sample in canonical form", () => {
    const text = printTimeline(parsed(SAMPLE));
    expect(text.startsWith("// Studio timeline.")).toBe(true);
    expect(text).toContain('<Clip id="c2" media="m1" start={4} end={8} sourceStart={6} />');
    expect(text).toContain('<Text id="t1" start={0.5} end={3} size={96} color="white">Launch day</Text>');
    expect(printTimeline(parsed(text))).toBe(text);
  });

  it("accepts export default and hand formatting", () => {
    const tl = parsed(`export default (
      <Timeline   fps={30} width={1280} height={720}>
        <Track id="v"><Text id="t" start={0} end={1.5}
          size={40}>
            Hello
            world
        </Text></Track>
      </Timeline>
    );`);
    expect(tl.tracks[0]!.items[0]).toMatchObject({ kind: "text", content: "Hello world", size: 40, end: 1.5 });
  });

  it("keeps meaningful whitespace and quotes via a string child", () => {
    const tl = parsed(
      `<Timeline fps={30} width={1280} height={720}><Track id="v"><Text id="t" start={0} end={1}>{"  two\\nlines \\"quoted\\" "}</Text></Track></Timeline>`,
    );
    expect(tl.tracks[0]!.items[0]).toMatchObject({ content: '  two\nlines "quoted" ' });
  });

  it("sorts items by start, keeping ties in order", () => {
    const tl = parsed(`<Timeline fps={30} width={1280} height={720}><Track id="v">
      <Text id="b" start={2} end={3}>b</Text><Text id="a" start={0} end={1}>a</Text><Text id="c" start={2} end={2.5}>c</Text>
    </Track></Timeline>`);
    expect(tl.tracks[0]!.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });
});

describe("the parser refuses", () => {
  const wrap = (inner: string) =>
    `<Timeline fps={30} width={1280} height={720}><Media id="m" kind="video" file="a.mp4" duration={10} /><Track id="v">${inner}</Track></Timeline>`;

  it("unknown elements, with a suggestion", () => {
    const p = errors(wrap(`<Clipp id="c" media="m" start={0} end={1} />`));
    expect(p[0]?.message).toMatch(/Clipp/);
    expect(`${p[0]?.message} ${p[0]?.fix}`).toMatch(/Clip\b/);
  });

  it("unknown attributes, with a suggestion", () => {
    const p = errors(wrap(`<Clip id="c" media="m" start={0} end={1} opacty={0.5} />`));
    expect(p[0]?.message).toMatch(/opacty/);
    expect(`${p[0]?.message} ${p[0]?.fix}`).toMatch(/opacity/);
    expect(p[0]?.line).toBe(1);
  });

  it("code in values", () => {
    for (const v of ["{Math.PI}", "{1 + 2}", "{x}", "{f()}"]) {
      expect(messages(wrap(`<Clip id="c" media="m" start={0} end=${v} />`)).join(), v).toMatch(/plain values/);
    }
  });

  it("spread attributes and other statements", () => {
    expect(messages(wrap(`<Clip {...x} />`)).length).toBeGreaterThan(0);
    expect(messages(`import x from "y";\n<Timeline fps={30} width={1280} height={720} />`).length).toBeGreaterThan(0);
  });

  it("two timelines, or none", () => {
    expect(messages(`<Timeline fps={30} width={1280} height={720} />;\n<Timeline fps={30} width={1280} height={720} />`).length).toBeGreaterThan(0);
    expect(messages(`const a = 1;`).length).toBeGreaterThan(0);
  });

  it("syntax errors, with a line number", () => {
    const p = errors(`<Timeline fps={30} width={1280} height={720}>\n  <Track id="v">\n</Timeline>`);
    expect(p).toHaveLength(1);
    expect(p[0]?.line).toBeGreaterThan(0);
  });

  it("elements in the wrong place", () => {
    expect(messages(`<Timeline fps={30} width={1280} height={720}><Clip id="c" media="m" start={0} end={1} /></Timeline>`).length).toBeGreaterThan(0);
    expect(messages(wrap(`<Media id="m2" kind="video" file="b.mp4" />`)).length).toBeGreaterThan(0);
  });

  it("bad values", () => {
    expect(messages(wrap(`<Text id="t" start={0} end={1} color="not-a-colour">x</Text>`)).join()).toMatch(/colour/);
    expect(messages(wrap(`<Text id="t" start={-1} end={1}>x</Text>`)).length).toBeGreaterThan(0);
    expect(messages(wrap(`<Text id="9t" start={0} end={1}>x</Text>`)).join()).toMatch(/ids start with a letter/);
    expect(messages(wrap(`<Text id="t" start={0} end={1}></Text>`)).join()).toMatch(/needs words/);
  });
});

describe("the checks", () => {
  const wrap = (inner: string) =>
    `<Timeline fps={30} width={1280} height={720}><Media id="m" kind="video" file="a.mp4" duration={10} /><Media id="s" kind="audio" file="s.mp3" /><Track id="v">${inner}</Track></Timeline>`;

  it("pass the sample", () => {
    expect(checkSource(SAMPLE)).toMatchObject({ ok: true, problems: [] });
  });

  it("find duplicate ids, across items and tracks", () => {
    expect(messages(wrap(`<Clip id="c" media="m" start={0} end={1} /><Clip id="c" media="m" start={1} end={2} />`)).length).toBeGreaterThan(0);
    expect(messages(wrap(`<Clip id="v" media="m" start={0} end={1} />`)).length).toBeGreaterThan(0);
  });

  it("find items that end before they start", () => {
    expect(messages(wrap(`<Clip id="c" media="m" start={2} end={2} />`))).toHaveLength(1);
  });

  it("find overlaps on a track, but allow touching", () => {
    expect(messages(wrap(`<Clip id="c" media="m" start={0} end={2} /><Clip id="d" media="m" start={1.5} end={3} />`)).join()).toMatch(/overlaps/);
    expect(messages(wrap(`<Clip id="c" media="m" start={0} end={2} /><Clip id="d" media="m" start={2} end={3} />`))).toEqual([]);
  });

  it("find missing media and the wrong kind", () => {
    expect(messages(wrap(`<Clip id="c" media="nope" start={0} end={1} />`)).join()).toMatch(/nope/);
    expect(messages(wrap(`<Clip id="c" media="s" start={0} end={1} />`))).toHaveLength(1);
    expect(messages(wrap(`<Audio id="a" media="m" start={0} end={1} />`))).toEqual([]);
  });

  it("find clips that play past the end of their media", () => {
    expect(messages(wrap(`<Clip id="c" media="m" start={0} end={6} sourceStart={5} />`)).join()).toMatch(/only 10s/);
    expect(messages(wrap(`<Clip id="c" media="m" start={0} end={5} sourceStart={5} />`))).toEqual([]);
  });

  it("find nest children outside the nest", () => {
    const nest = (end: number) =>
      wrap(`<Nest id="n" start={5} end={8}><Track id="in"><Clip id="c" media="m" start={0} end={${end}} /></Track></Nest>`);
    expect(messages(nest(3))).toEqual([]);
    expect(messages(nest(4))).toHaveLength(1);
  });

  it("locate problems on their line", () => {
    const p = errors(`<Timeline fps={30} width={1280} height={720}>\n<Track id="v">\n<Clip id="c" media="nope" start={0} end={1} />\n</Track>\n</Timeline>`);
    expect(p[0]?.line).toBe(3);
  });

  it("warn (not fail) about unused media", () => {
    const r = checkSource(wrap(""));
    expect(r.ok).toBe(true);
    expect(r.problems.length).toBeGreaterThan(0);
    expect(r.problems.every((p) => p.severity === "warning")).toBe(true);
  });
});

it("refuses ${…} in template strings", () => {
  expect(
    checkSource(`<Timeline fps={30} width={1280} height={720}><Track id="v"><Text id="t" start={0} end={1}>{\`a\${1}\`}</Text></Track></Timeline>`).ok,
  ).toBe(false);
});
