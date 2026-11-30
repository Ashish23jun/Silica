// Phase 6: media. Analysis, cards, transcripts, captions and stock, all without a model or the network:
// speech comes from a fake whisper-cli script, stock from a fake fetch.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mediaIdFor } from "../src/agent/media-tools.ts";
import { callTool, PLAN_TOOLS, studioTools, Workspace, type StudioTool } from "../src/agent/tools.ts";
import { detectScenes, detectSilence, measureLoudness } from "../src/media/analyze.ts";
import { captionOps, groupCaptions, heardWords, placements, presetStyle } from "../src/media/captions.ts";
import { cardFor, fingerprint, updateCard } from "../src/media/cards.ts";
import { download, pickFile, providers, type StockItem } from "../src/media/stock.ts";
import { parseSubtitles, searchWords, segments, speechSetup, tightenWords, wordsFromWhisper, type Word } from "../src/media/transcripts.ts";
import { createProject, type Project } from "../src/project/project.ts";
import { applyOps, type Timeline } from "../src/timeline/index.ts";

const w = (text: string, start: number, end: number): Word => ({ text, start, end });

// what the fake whisper says about talk.mp4: speech, a second of nothing, speech
const WHISPER_JSON = {
  result: { language: "en" },
  transcription: [
    { offsets: { from: 100, to: 400 }, text: " Hello" },
    { offsets: { from: 400, to: 800 }, text: " there," },
    { offsets: { from: 1000, to: 2000 }, text: " [BLANK_AUDIO]" },
    { offsets: { from: 2050, to: 2300 }, text: " this" },
    { offsets: { from: 2300, to: 2450 }, text: " is" },
    { offsets: { from: 2450, to: 2800 }, text: " Studio" },
    { offsets: { from: 2800, to: 2850 }, text: "." },
  ],
};

describe("transcripts", () => {
  it("reads whisper.cpp's word JSON: skips tags, joins punctuation to its word", () => {
    const words = wordsFromWhisper(WHISPER_JSON);
    expect(words.map((x) => x.text)).toEqual(["Hello", "there,", "this", "is", "Studio."]);
    expect(words[4]).toEqual({ text: "Studio.", start: 2.45, end: 2.85 });
    const lower = wordsFromWhisper({ transcription: [" most", " people.", " then", " leave", " iPhone."].map((text, i) => ({ offsets: { from: i * 300, to: i * 300 + 250 }, text })) });
    expect(lower.map((x) => x.text)).toEqual(["Most", "people.", "Then", "leave", "iPhone."]);
  });

  it("pulls word edges back to the quiet stretches around them", () => {
    const words = [w("first", 1.68, 2.12), w("second.", 2.12, 4.08), w("so", 4.08, 4.24), w("um", 5, 6)];
    const tight = tightenWords(words, [[2.629, 4.063], [4.5, 5.2], [5.3, 5.98]]);
    expect(tight.map((x) => [x.text, x.start, x.end])).toEqual([["first", 1.68, 2.12], ["second.", 2.12, 2.629], ["so", 4.08, 4.24], ["um", 5.2, 5.3]]);
    expect(tightenWords([w("hm", 1, 1.04)], [[1.02, 2]])[0]).toEqual(w("hm", 1, 1.04)); // too little left, nothing before: kept
    // whisper put "most." wholly in the pause after it: it shares "matters"'s sound instead
    const moved = tightenWords([w("matters", 8.2, 8.98), w("most.", 8.98, 9.96), w("then", 9.96, 10.34)], [[8.905, 9.939]]);
    expect(moved.map((x) => [x.text, x.start, x.end])).toEqual([["matters", 8.2, 8.603], ["most.", 8.603, 8.905], ["then", 9.96, 10.34]]);
  });

  it("groups words into sentences at full stops, pauses and a length limit", () => {
    const words = [w("One", 0, 0.3), w("two.", 0.3, 0.6), w("Three", 0.7, 1), w("four", 2, 2.3)];
    expect(segments(words).map((s) => s.text)).toEqual(["One two.", "Three", "four"]);
    const long = Array.from({ length: 30 }, (_, i) => w(`w${i}`, i, i + 0.9));
    expect(segments(long, { maxLength: 5 }).every((s) => s.end - s.start <= 5)).toBe(true);
  });

  it("finds a phrase ignoring case and punctuation, with its sentence", () => {
    const words = wordsFromWhisper(WHISPER_JSON);
    const m = searchWords(words, "THIS is studio");
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ start: 2.05, end: 2.85, words: "this is Studio." });
    expect(searchWords(words, "there")[0]!.context).toBe("Hello there,");
    expect(searchWords(words, "nowhere")).toEqual([]);
  });

  it("reads .srt and .vtt subtitles, sharing each one's time among its words", () => {
    const srt = "1\n00:00:01,000 --> 00:00:03,000\nHello <i>big</i> world\n\n2\n00:00:04,500 --> 00:00:05,000\nBye\n";
    const words = parseSubtitles(srt);
    expect(words.map((x) => x.text)).toEqual(["Hello", "big", "world", "Bye"]);
    expect(words[0]!.start).toBe(1);
    expect(words[2]!.end).toBeCloseTo(3, 2);
    expect(words[3]).toEqual({ text: "Bye", start: 4.5, end: 5 });
    const vtt = "WEBVTT\n\n00:01.000 --> 00:02.000 align:start\nHi\n";
    expect(parseSubtitles(vtt)).toEqual([{ text: "Hi", start: 1, end: 2 }]);
  });
});

describe("captions", () => {
  const tl = (): Timeline => ({
    fps: 30, width: 1080, height: 1920, media: [{ id: "talk", kind: "video", file: "media/talk.mp4", duration: 10 }],
    tracks: [{ id: "video", items: [
      { kind: "clip", id: "c1", media: "talk", start: 0, end: 1, sourceStart: 0 },
      { kind: "clip", id: "c2", media: "talk", start: 1, end: 2, sourceStart: 2 },
    ] }],
  });
  const words = wordsFromWhisper(WHISPER_JSON);

  it("maps words through the cuts: words cut out aren't heard", () => {
    const heard = heardWords(tl(), (id) => (id === "talk" ? words : undefined));
    expect(heard.map((x) => x.text)).toEqual(["Hello", "there,", "this", "is", "Studio."]);
    expect(heard[2]!.start).toBeCloseTo(1.05, 6); // file 2.05, played by c2 from 1.0
    const cut = tl();
    (cut.tracks[0]!.items[1] as { sourceStart: number }).sourceStart = 3; // c2 now plays 3-4: after the words
    expect(heardWords(cut, () => words).map((x) => x.text)).toEqual(["Hello", "there,"]);
  });

  it("follows nests, skips muted tracks and silent clips, and can be limited to some items", () => {
    const t = tl();
    const r = applyOps(t, [
      { op: "add", track: "video", item: { kind: "nest", id: "n1", start: 5, end: 7 } },
      { op: "addTrack", id: "inner", in: "n1" },
      { op: "add", track: "inner", item: { kind: "clip", id: "c3", media: "talk", start: 0, end: 1, sourceStart: 2 } },
    ]);
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    const heard = heardWords(r.timeline, () => words, new Set(["n1"]));
    expect(heard.map((x) => x.text)).toEqual(["this", "is", "Studio."]);
    expect(heard[0]!.start).toBeCloseTo(5.05, 6);
    expect(placements(r.timeline, "talk").map((p) => [p.item, p.at, p.from])).toEqual([["c1", 0, 0], ["c2", 1, 2], ["c3", 5, 2]]);
    const muted = tl();
    muted.tracks[0]!.muted = true;
    expect(heardWords(muted, () => words)).toEqual([]);
    const quiet = tl();
    (quiet.tracks[0]!.items[0] as { volume: number }).volume = 0;
    expect(heardWords(quiet, () => words).map((x) => x.text)).toEqual(["this", "is", "Studio."]);
  });

  it("groups into short captions on frame edges, held at least a second, without overlaps", () => {
    const many = "So the thing about editing is that nobody notices it when it works, and everybody notices when it doesn't."
      .split(" ")
      .map((x, i) => w(x, 0.3 * i + 0.013, 0.3 * i + 0.28));
    const style = presetStyle("clean", 1080, 1920);
    const cues = groupCaptions(many, style, 30);
    expect(cues.length).toBeGreaterThan(2);
    for (const [i, c] of cues.entries()) {
      expect(Math.abs(c.start * 30 - Math.round(c.start * 30))).toBeLessThan(1e-6);
      expect(Math.abs(c.end * 30 - Math.round(c.end * 30))).toBeLessThan(1e-6);
      for (const line of c.text.split("\n")) expect(line.length).toBeLessThanOrEqual(style.maxChars + 8);
      expect(c.text.split("\n").length).toBeLessThanOrEqual(2);
      if (cues[i + 1]) expect(c.end).toBeLessThanOrEqual(cues[i + 1]!.start + 1e-9);
    }
    expect(cues.map((c) => c.text.replace(/\n/g, " ")).join(" ")).toBe(many.map((x) => x.text).join(" "));
    expect(cues.find((c) => c.text.includes("works,"))!.text.replace(/\n/g, " ")).toMatch(/works,$/); // a clause ends a caption
    const one = groupCaptions([w("Hi.", 0, 0.2)], style, 30);
    expect(one[0]!.end - one[0]!.start).toBeCloseTo(1, 6);
    expect(groupCaptions(many, presetStyle("punchy", 1080, 1920), 30).every((c) => !c.text.includes("\n"))).toBe(true);
  });

  it("doesn't leave a sentence's last word alone, and ends with the edit", () => {
    const said = "without a single trick.".split(" ").map((x, i) => w(x, 4.4 + 0.25 * i, 4.6 + 0.25 * i));
    const cues = groupCaptions(said, { maxChars: 16, lines: 1 }, 30, 5.4);
    expect(cues.map((c) => c.text)).toEqual(["without a", "single trick."]);
    expect(cues.at(-1)!.end).toBeLessThanOrEqual(5.4);
  });

  it("puts captions on their own track, and a re-run replaces them", () => {
    const style = presetStyle("bold", 1080, 1920);
    expect(style.y).toBeGreaterThan(0);
    const cues = groupCaptions(heardWords(tl(), () => words), style, 30);
    const first = applyOps(tl(), captionOps(tl(), cues, style));
    if (!first.ok) throw new Error(JSON.stringify(first.problems));
    const track = first.timeline.tracks.find((t) => t.id === "captions")!;
    expect(first.timeline.tracks.at(-1)!.id).toBe("captions");
    expect(track.items.map((i) => i.id)).toEqual(cues.map((_, i) => `cap${i + 1}`));
    expect(track.items[0]).toMatchObject({ kind: "text", outline: "#000000", y: style.y });
    const again = applyOps(first.timeline, captionOps(first.timeline, cues, style, { replace: true }));
    if (!again.ok) throw new Error(JSON.stringify(again.problems));
    expect(again.timeline.tracks.find((t) => t.id === "captions")!.items.map((i) => i.id)).toEqual(track.items.map((i) => i.id));
  });
});

describe("stock (offline)", () => {
  const item = (files: [string, number, number][]): StockItem => ({
    id: "pexels:video:1", provider: "Pexels", kind: "video", title: "t", width: 1920, height: 1080, author: "a", page: "p",
    files: files.map(([url, width, height]) => ({ url, width, height, type: "mp4" })),
  });

  it("picks the smallest file that covers the frame, else the biggest", () => {
    const it = item([["https://videos.pexels.com/a.mp4", 3840, 2160], ["https://videos.pexels.com/b.mp4", 1280, 720], ["https://videos.pexels.com/c.mp4", 640, 360]]);
    expect(pickFile(it, 720).url).toMatch(/b\.mp4$/);
    expect(pickFile(it, 4000).url).toMatch(/a\.mp4$/);
  });

  it("only downloads over https from the provider's hosts", async () => {
    const never = (async () => {
      throw new Error("fetched");
    }) as unknown as typeof fetch;
    const to = path.join(os.tmpdir(), "studio-never.mp4");
    await expect(download("https://evil.example/x.mp4", ["videos.pexels.com"], to, never)).rejects.toThrow(/provider's hosts/);
    await expect(download("http://videos.pexels.com/x.mp4", ["videos.pexels.com"], to, never)).rejects.toThrow(/provider's hosts/);
    await expect(download("https://videos.pexels.com.evil.example/x.mp4", ["videos.pexels.com"], to, never)).rejects.toThrow(/provider's hosts/);
  });

  it("switches providers on by API key", () => {
    expect(providers({})).toEqual([]);
    expect(providers({ PEXELS_API_KEY: "k", PIXABAY_API_KEY: "k" }).map((p) => p.name)).toEqual(["pexels", "pixabay"]);
  });

  it("makes media ids from file names", () => {
    const taken = new Set(["beach-day-2"]);
    expect(mediaIdFor("media/Beach Day (2).mp4", taken)).toBe("beach-day-2-2");
    expect(mediaIdFor("2024 trip.MOV", taken)).toBe("m-2024-trip");
  });
});

describe("media tools on a project", { timeout: 60_000 }, () => {
  let lib: string;
  let project: Project;
  let ws: Workspace;
  let tools: StudioTool[];
  let talk: string;
  let pngBytes: Buffer;
  let clipBytes: Buffer;
  const env = { STUDIO_WHISPER: process.env.STUDIO_WHISPER, STUDIO_MODELS: process.env.STUDIO_MODELS };
  const fetched: string[] = [];

  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    fetched.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    const video = {
      id: 123, width: 1920, height: 1080, duration: 3, url: "https://www.pexels.com/video/rain-on-glass-123/",
      image: "https://images.pexels.com/videos/123/pic.jpeg", user: { name: "A Maker", url: "https://www.pexels.com/@maker" },
      video_files: [
        { link: "https://videos.pexels.com/video-files/123/hd.mp4", width: 1920, height: 1080, fps: 30, file_type: "video/mp4" },
        { link: "https://videos.pexels.com/video-files/123/sd.mp4", width: 640, height: 360, fps: 30, file_type: "video/mp4" },
      ],
    };
    if (url.startsWith("https://api.pexels.com/videos/search")) return json({ videos: [video] });
    if (url === "https://api.pexels.com/videos/videos/123") return json(video);
    if (url === "https://images.pexels.com/videos/123/pic.jpeg") return new Response(new Uint8Array(pngBytes));
    if (url === "https://videos.pexels.com/video-files/123/sd.mp4") return new Response(new Uint8Array(clipBytes), { headers: { "content-length": String(clipBytes.length) } });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const call = (name: string, args: unknown = {}) => callTool(tools, name, args);

  beforeAll(() => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), "studio-media-"));
    project = createProject(lib, "Media test", { fps: 30, width: 320, height: 180 });
    const media = path.join(project.dir, "media");
    fs.mkdirSync(media, { recursive: true });
    talk = path.join(media, "talk.mp4");
    // red, blue, green seconds; a tone, a second of silence, a tone
    execFileSync("ffmpeg", [
      "-v", "error",
      "-f", "lavfi", "-i", "color=c=red:s=320x180:r=30:d=1",
      "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=30:d=1",
      "-f", "lavfi", "-i", "color=c=green:s=320x180:r=30:d=1",
      "-f", "lavfi", "-i", "aevalsrc='if(between(t,1,2),0,0.4*sin(2*PI*440*t))':s=48000:d=3",
      "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
      "-map", "[v]", "-map", "3:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", talk,
    ]);
    const png = path.join(lib, "pic.png");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=64x36:d=1", "-frames:v", "1", png]);
    pngBytes = fs.readFileSync(png);
    const clip = path.join(lib, "clip.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=purple:s=640x360:r=30:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", clip]);
    clipBytes = fs.readFileSync(clip);

    // a stand-in for whisper-cli: answers --help, and writes the fixture JSON where -of says
    const bin = path.join(lib, "fake-whisper");
    fs.writeFileSync(path.join(lib, "words.json"), JSON.stringify(WHISPER_JSON));
    fs.writeFileSync(bin, `#!/bin/sh\nprefix=""\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = "-of" ]; then prefix="$2"; fi\n  shift\ndone\n[ -z "$prefix" ] && exit 0\ncp "${path.join(lib, "words.json")}" "$prefix.json"\n`, { mode: 0o755 });
    fs.mkdirSync(path.join(lib, "models"));
    fs.writeFileSync(path.join(lib, "models", "ggml-base.bin"), "not a real model");
    process.env.STUDIO_WHISPER = bin;
    process.env.STUDIO_MODELS = path.join(lib, "models");

    ws = new Workspace(project, { stock: providers({ PEXELS_API_KEY: "test-key" }), fetch: fakeFetch });
    tools = studioTools(ws);
  });

  afterAll(async () => {
    await ws?.close();
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
    fs.rmSync(lib, { recursive: true, force: true });
  });

  it("finds shot changes, quiet stretches and loudness with ffmpeg", async () => {
    const scenes = await detectScenes(talk);
    expect(scenes).toHaveLength(2);
    expect(scenes[0]).toBeCloseTo(1, 1);
    expect(scenes[1]).toBeCloseTo(2, 1);
    const quiet = await detectSilence(talk);
    expect(quiet).toHaveLength(1);
    expect(quiet[0]![0]).toBeCloseTo(1, 1);
    expect(quiet[0]![1]).toBeCloseTo(2, 1);
    const loud = await measureLoudness(talk);
    expect(loud!.integrated).toBeLessThan(0);
    expect(loud!.integrated).toBeGreaterThan(-40);
  });

  it("keeps cards by content: same file, same card; changed file, new card", () => {
    const copy = path.join(lib, "copy.mp4");
    fs.copyFileSync(talk, copy);
    expect(fingerprint(copy)).toBe(fingerprint(talk));
    fs.appendFileSync(copy, "x");
    expect(fingerprint(copy)).not.toBe(fingerprint(talk));
    updateCard(project, talk, { tags: ["test"] });
    updateCard(project, talk, { description: "Three colours" });
    expect(cardFor(project, talk)).toMatchObject({ file: "media/talk.mp4", tags: ["test"], description: "Three colours" });
  });

  it("adds media with its facts, and knows what's already there", async () => {
    const r = await call("add_media", { files: ["media/talk.mp4"] });
    expect(r.isError).toBeFalsy();
    expect(project.read().media).toEqual([{ id: "talk", kind: "video", file: "media/talk.mp4", duration: expect.closeTo(3, 1), width: 320, height: 180, fps: 30 }]);
    expect((await call("add_media", { files: ["media/talk.mp4"] })).text).toMatch(/already media "talk"/);
    expect((await call("add_media", { files: ["../outside.mp4"] })).isError).toBe(true);
    project.applyOps([{ op: "add", track: "video", item: { kind: "clip", id: "c1", media: "talk", start: 0, end: 1 } }, { op: "add", track: "video", item: { kind: "clip", id: "c2", media: "talk", start: 1, end: 2, sourceStart: 2 } }], "test");
  });

  it("analyzes once, then answers from the card", async () => {
    const first = await call("analyze_media", { media: "talk" });
    expect(first.text).toMatch(/Shot changes \(2\)/);
    expect(first.text).toMatch(/Quiet stretches \(1\)/);
    const again = await call("analyze_media", { media: "talk", what: ["scenes"] });
    expect(again.text).toMatch(/from its card/);
    const card = await call("media_card", { media: "talk" });
    expect(card.text).toMatch(/Three colours/);
    expect(card.text).toMatch(/Loudness/);
    await call("describe_media", { media: "talk", description: "Red, blue and green, with a tone", moments: [{ at: 2, what: "green starts" }] });
    expect((await call("list_media")).text).toMatch(/talk .*"Red, blue and green, with a tone"/);
  });

  it("explains what's missing when speech isn't set up", async () => {
    const saved = process.env.STUDIO_MODELS;
    process.env.STUDIO_MODELS = path.join(lib, "no-models");
    const setup = speechSetup();
    expect(setup.ok).toBe(false);
    const r = await call("transcribe_media", { media: "talk" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/studio setup speech/);
    process.env.STUDIO_MODELS = saved;
  });

  it("transcribes with whisper.cpp (here, a stand-in), once", async () => {
    const r = await call("transcribe_media", { media: "talk" });
    expect(r.isError).toBeFalsy();
    expect(r.text).toMatch(/5 words in 2 sentence\(s\), language en/);
    expect((await call("transcribe_media", { media: "talk" })).text).toMatch(/already transcribed/);
    const read = await call("read_transcript", { media: "talk" });
    expect(read.text).toMatch(/\[0:00.10-0:00.80\] Hello there,/);
    expect(read.text).toMatch(/\[0:02.05-0:02.85\] this is Studio\./);
    expect((await call("read_transcript", { media: "talk", from: 2 })).text).not.toMatch(/Hello/);
    const found = await call("search_transcript", { query: "is studio" });
    expect(found.text).toMatch(/talk 0:02.30-0:02.85, 1.3s in the edit \(c2\): "is Studio\."/);
    expect((await call("list_media")).text).toMatch(/transcribed/);
  });

  it("captions what's heard in the edit, on its own track", async () => {
    const r = await call("add_captions", { preset: "bold" });
    expect(r.isError).toBeFalsy();
    const tl = project.read();
    const caps = tl.tracks.find((t) => t.id === "captions")!.items;
    expect(caps.map((c) => (c as { content: string }).content.replace(/\n/g, " ")).join(" ")).toBe("Hello there, this is Studio.");
    expect(caps[0]).toMatchObject({ kind: "text", start: expect.closeTo(0.1, 1), weight: 800, outline: "#000000" });
    const n = caps.length;
    expect((await call("add_captions", { preset: "punchy", style: { y: 40 } })).isError).toBeFalsy();
    const redone = project.read().tracks.find((t) => t.id === "captions")!.items;
    expect(redone.length).toBeGreaterThanOrEqual(n);
    expect(redone.every((c) => (c as { y: number }).y === 40)).toBe(true);
    const verify = await call("verify_timeline");
    expect(verify.isError).toBeFalsy();
  });

  it("searches stock with previews, and fetches a pick sized for the frame, with its credit", async () => {
    const s = await call("search_media", { query: "rain on glass" });
    expect(s.isError).toBeFalsy();
    expect(s.text).toMatch(/pexels:video:123 {2}1920x1080, 3s {2}"rain on glass" by A Maker/);
    expect(s.images?.map((i) => i.label)).toEqual(["pexels:video:123"]);
    expect(fetched.find((u) => u.includes("api.pexels.com/videos/search"))).toMatch(/orientation=landscape/);
    const f = await call("fetch_media", { id: "pexels:video:123" });
    expect(f.isError).toBeFalsy();
    expect(fetched).toContain("https://videos.pexels.com/video-files/123/sd.mp4"); // 360 tall covers 180; hd isn't needed
    const added = project.read().media.find((m) => m.file === "media/stock/pexels-video-123.mp4")!;
    expect(added).toMatchObject({ kind: "video", width: 640, height: 360 });
    const credits = JSON.parse(fs.readFileSync(path.join(project.dir, "media/stock/credits.json"), "utf8"));
    expect(credits[0]).toMatchObject({ id: "pexels:video:123", author: "A Maker", provider: "Pexels" });
    const before = fetched.length;
    expect((await call("fetch_media", { id: "pexels:video:123" })).text).toMatch(/Already fetched.*It's media/s);
    expect(fetched.length).toBe(before);
  });

  it("says how to switch stock on when there are no keys", async () => {
    const bare = studioTools(new Workspace(project, { stock: [] }));
    const r = await callTool(bare, "search_media", { query: "sea" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/PEXELS_API_KEY/);
  });

  it("lets planning read and note media, but not change the timeline", () => {
    for (const t of ["media_card", "describe_media", "analyze_media", "transcribe_media", "read_transcript", "search_transcript", "search_media"]) expect(PLAN_TOOLS.has(t)).toBe(true);
    for (const t of ["add_media", "add_captions", "fetch_media"]) expect(PLAN_TOOLS.has(t)).toBe(false);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
  });
});
