// The agent's media tools: bring files in, learn what's in them (shots, quiet, loudness, words),
// remember it on media cards, caption speech, and source stock footage.
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { analyze, type Analysis, type AnalysisKind } from "../media/analyze.ts";
import { captionOps, groupCaptions, heardWords, placements, presetStyle, PRESETS, type CaptionStyle } from "../media/captions.ts";
import { cardFor, fingerprint, updateCard, type Card } from "../media/cards.ts";
import { fileFacts, kindOf } from "../media/facts.ts";
import { fetchStock, NO_PROVIDERS, previews, providers, searchStock, type Provider } from "../media/stock.ts";
import {
  clockOf,
  readTranscript,
  saveTranscript,
  searchWords,
  segments,
  speechSetup,
  transcribeWithWhisper,
  type Transcript,
  type Word,
} from "../media/transcripts.ts";
import type { Project } from "../project/project.ts";
import { duration, ID_PATTERN, secs, walkItems, type Media, type Op, type Timeline } from "../timeline/index.ts";
import { commitText, define, projectFile, relPath, type StudioTool, type ToolImage } from "./kit.ts";

export type MediaToolOptions = {
  /** Stock providers (default: those switched on by API keys in the environment). */
  stock?: Provider[];
  /** For stock requests (tests pass a fake). */
  fetch?: typeof fetch;
  /** Who the history credits with changes (default: agent). */
  by?: string;
};

const r3 = (n: number) => Number(n.toFixed(3));

/** A media id from a file name, unique in the timeline: "Beach Day (2).mp4" -> beach-day-2. */
export function mediaIdFor(file: string, taken: Set<string>): string {
  let base = path
    .basename(file, path.extname(file))
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (!/^[a-z]/.test(base)) base = `m-${base}`.replace(/-+$/, "");
  let id = base;
  for (let n = 2; taken.has(id) || !ID_PATTERN.test(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/** The addMedia op for a file, with what's really in it. */
export function addMediaOp(project: Project, file: string, id: string): { op: "addMedia"; media: Media } {
  const kind = kindOf(file);
  if (!kind) throw new Error(`${relPath(project, file)} isn't a picture, video or sound file Studio knows`);
  const f = fileFacts(file);
  if (!f.exists) throw new Error(`${relPath(project, file)} doesn't exist`);
  if (f.error) throw new Error(`${relPath(project, file)} can't be read: ${f.error}`);
  const media: Media = { id, kind: kind === "video" && f.hasVideo === false ? "audio" : kind, file: relPath(project, file) };
  if (f.duration !== undefined && kind !== "image") media.duration = r3(f.duration);
  if (f.width && f.height) Object.assign(media, { width: f.width, height: f.height });
  if (f.fps && media.kind === "video") media.fps = r3(f.fps);
  return { op: "addMedia", media };
}

function analysisText(a: Analysis): string[] {
  const out: string[] = [];
  if (a.scenes) out.push(a.scenes.length ? `Shot changes (${a.scenes.length}): ${a.scenes.slice(0, 60).map(secs).join(", ")}${a.scenes.length > 60 ? ", ..." : ""}` : "Shot changes: none (one continuous shot)");
  if (a.silences)
    out.push(
      a.silences.length
        ? `Quiet stretches (${a.silences.length}): ${a.silences.slice(0, 60).map(([s, e]) => `${secs(s)}-${secs(e)}`).join(", ")}${a.silences.length > 60 ? ", ..." : ""}`
        : "Quiet stretches: none",
    );
  if (a.loudness) out.push(`Loudness: ${a.loudness.integrated} LUFS integrated, range ${a.loudness.range} LU, true peak ${a.loudness.truePeak} dBFS`);
  return out;
}

function cardText(card: Card | undefined, transcript: Transcript | undefined): string[] {
  const out: string[] = [];
  if (card?.description) out.push(`Description: ${card.description}`);
  if (card?.moments?.length) out.push("Moments:", ...card.moments.map((m) => `  ${secs(m.at)}  ${m.what}`));
  if (card?.tags?.length) out.push(`Tags: ${card.tags.join(", ")}`);
  if (card?.analysis) out.push(...analysisText(card.analysis));
  if (transcript) out.push(`Transcript: ${transcript.words.length} words${transcript.language ? `, language ${transcript.language}` : ""} (${transcript.engine})`);
  return out;
}

/** One line about a file for list_media: its description, and whether its words are known. */
export function cardLine(project: Project, file: string): string {
  if (!fs.existsSync(file)) return "";
  let card: Card | undefined;
  let transcribed = false;
  try {
    card = cardFor(project, file);
    transcribed = fs.existsSync(path.join(project.dir, "transcripts", `${fingerprint(file)}.json`));
  } catch {
    return "";
  }
  const bits = [card?.description ? `"${card.description.length > 90 ? `${card.description.slice(0, 87)}...` : card.description}"` : "", transcribed ? "transcribed" : ""].filter(Boolean);
  return bits.length ? `  — ${bits.join("; ")}` : "";
}

export function mediaTools(ws: { project: Project }, opts: MediaToolOptions = {}): StudioTool[] {
  const project = ws.project;
  const file = (ref: string) => projectFile(project, ref);
  const name = (f: string) => relPath(project, f);
  const stock = () => opts.stock ?? providers();
  const fetcher = () => opts.fetch ?? fetch;
  const by = opts.by ?? "agent";

  const addMedia = define({
    name: "add_media",
    description:
      "Add files from the project's media folder to the timeline's media list, with their real duration, size and frame rate filled in. Ids come from the file names unless you give them. Files already in the list are reported with their ids.",
    input: {
      files: z.array(z.string().min(1)).min(1).max(50).describe("project files, such as media/interview.mp4"),
      ids: z.array(z.string().regex(ID_PATTERN)).optional().describe("ids for the files, in the same order (optional)"),
    },
    async run({ files, ids }) {
      const tl = project.read();
      const taken = new Set<string>([...tl.media.map((m) => m.id), ...[...walkItems(tl.tracks)].map(({ item }) => item.id)]);
      const ops: Op[] = [];
      const lines: string[] = [];
      for (const [i, ref] of files.entries()) {
        const f = file(ref);
        const known = tl.media.find((m) => path.resolve(project.dir, m.file) === f);
        if (known) {
          lines.push(`${name(f)} is already media "${known.id}"`);
          continue;
        }
        const wanted = ids?.[i];
        if (wanted && taken.has(wanted)) throw new Error(`the id ${wanted} is already used`);
        const id = wanted ?? mediaIdFor(f, taken);
        taken.add(id);
        const op = addMediaOp(project, f, id);
        ops.push(op);
        const m = op.media;
        lines.push(`${m.id}: ${m.kind} ${m.file}${m.duration !== undefined ? `, ${secs(m.duration)}` : ""}${m.width ? `, ${m.width}x${m.height}` : ""}`);
      }
      if (!ops.length) return { text: lines.join("\n") };
      const r = commitText(project.applyOps(ops, by));
      return { ...r, text: `${r.text}\n${lines.join("\n")}` };
    },
  });

  const mediaCard = define({
    name: "media_card",
    description:
      "What's known about a file: the description and moments written after looking at it, tags, analysis (shot changes, quiet stretches, loudness) and whether it's transcribed. Cards are kept by file content, so they're never worked out twice.",
    input: { media: z.string().min(1).describe("a media id, or a project file such as media/x.mp4") },
    async run({ media }) {
      const f = file(media);
      const facts = fileFacts(f);
      if (!facts.exists) return { text: `${name(f)} doesn't exist`, isError: true };
      const lines = cardText(cardFor(project, f), readTranscript(project, f));
      return { text: `${name(f)}${facts.duration !== undefined ? `, ${secs(facts.duration)} long` : ""}\n${lines.length ? lines.join("\n") : "No card yet: look at it (filmstrip), then describe_media; analyze_media for shots, quiet and loudness."}` };
    },
  });

  const describeMedia = define({
    name: "describe_media",
    description:
      "Write what you saw in a file onto its media card, so it doesn't have to be looked at again: a one or two sentence description, moments worth using (seconds into the file), and tags. Fields you give replace the old ones.",
    input: {
      media: z.string().min(1),
      description: z.string().min(1).max(600).optional(),
      moments: z.array(z.object({ at: z.number().nonnegative(), what: z.string().min(1).max(200) })).max(40).optional(),
      tags: z.array(z.string().min(1).max(40)).max(20).optional(),
    },
    async run({ media, description, moments, tags }) {
      const f = file(media);
      if (!fs.existsSync(f)) return { text: `${name(f)} doesn't exist`, isError: true };
      if (description === undefined && moments === undefined && tags === undefined) return { text: "Give a description, moments or tags to write.", isError: true };
      updateCard(project, f, { ...(description !== undefined ? { description } : {}), ...(moments ? { moments: [...moments].sort((a, b) => a.at - b.at) } : {}), ...(tags ? { tags } : {}) });
      return { text: `Card for ${name(f)} updated.` };
    },
  });

  const analyzeMedia = define({
    name: "analyze_media",
    description:
      "Measure a file: where the shots change (scenes), where it's quiet (silences: pauses to cut, or gaps between lines), and how loud it is (EBU R128). Results are kept on the media card. Times are seconds into the file.",
    input: {
      media: z.string().min(1),
      what: z.array(z.enum(["scenes", "silences", "loudness"])).min(1).optional().describe("default: all that apply"),
      refresh: z.boolean().optional().describe("measure again even if the card has it"),
    },
    async run({ media, what, refresh }) {
      const f = file(media);
      const facts = fileFacts(f);
      if (!facts.exists) return { text: `${name(f)} doesn't exist`, isError: true };
      if (kindOf(f) === "image") return { text: `${name(f)} is a still image: there's nothing to measure over time.`, isError: true };
      const want: AnalysisKind[] = what ?? ["scenes", "silences", "loudness"];
      const cached = cardFor(project, f)?.analysis ?? {};
      const missing = refresh ? want : want.filter((k) => cached[k] === undefined);
      const fresh = missing.length ? await analyze(f, missing) : {};
      const merged: Analysis = { ...cached, ...fresh };
      if (missing.length) updateCard(project, f, { analysis: merged });
      const shown: Analysis = Object.fromEntries(want.filter((k) => merged[k] !== undefined).map((k) => [k, merged[k]]));
      const skipped = want.filter((k) => merged[k] === undefined);
      const lines = analysisText(shown);
      if (skipped.length) lines.push(`(${skipped.join(", ")}: not applicable, the file has no ${facts.hasVideo ? "sound" : "picture"})`);
      return { text: `${name(f)}${missing.length ? "" : " (from its card)"}:\n${lines.join("\n")}` };
    },
  });

  const transcribe = define({
    name: "transcribe_media",
    description:
      "Turn the speech in a file into words with times (on this machine, with whisper.cpp). Needed before read_transcript, search_transcript and add_captions. Kept by file content, so each file is transcribed once. Long files take a while (roughly a tenth of their length).",
    input: {
      media: z.string().min(1),
      language: z.string().regex(/^(auto|[a-z]{2,3})$/).optional().describe('a language code like "en", or "auto" (default)'),
      refresh: z.boolean().optional().describe("transcribe again even if it's done"),
    },
    async run({ media, language, refresh }) {
      const f = file(media);
      const facts = fileFacts(f);
      if (!facts.exists) return { text: `${name(f)} doesn't exist`, isError: true };
      if (facts.hasAudio === false || kindOf(f) === "image") return { text: `${name(f)} has no sound to transcribe.`, isError: true };
      const have = refresh ? undefined : readTranscript(project, f);
      if (have) return { text: `${name(f)} is already transcribed: ${have.words.length} words${have.language ? ` (${have.language})` : ""}. Use read_transcript or search_transcript.` };
      const setup = speechSetup();
      if (!setup.ok)
        return {
          text: `Can't transcribe here: ${setup.why}. The user can fix it: ${setup.fix}. Or they can give subtitles they already have: studio transcribe <project> ${media} --subs subs.srt`,
          isError: true,
        };
      const t = saveTranscript(project, f, await transcribeWithWhisper(f, setup, language ?? "auto"));
      const segs = segments(t.words);
      const preview = segs.slice(0, 3).map((s) => `  [${clockOf(s.start)}] ${s.text}`);
      return { text: [`Transcribed ${name(f)}: ${t.words.length} words in ${segs.length} sentence(s)${t.language ? `, language ${t.language}` : ""}.`, ...preview, segs.length > 3 ? "  ..." : ""].filter(Boolean).join("\n") };
    },
  });

  const transcriptOf = (ref: string): { f: string; t: Transcript } => {
    const f = file(ref);
    if (!fs.existsSync(f)) throw new Error(`${name(f)} doesn't exist`);
    const t = readTranscript(project, f);
    if (!t) throw new Error(`${name(f)} isn't transcribed yet: use transcribe_media first`);
    return { f, t };
  };

  const readTranscriptTool = define({
    name: "read_transcript",
    description:
      "Read what's said in a file, sentence by sentence, each with its time in the file (minutes:seconds). Give from/to (seconds into the file) to read part of a long one.",
    input: {
      media: z.string().min(1),
      from: z.number().nonnegative().optional(),
      to: z.number().positive().optional(),
    },
    async run({ media, from, to }) {
      const { f, t } = transcriptOf(media);
      const all = segments(t.words).filter((s) => s.end > (from ?? 0) && s.start < (to ?? Infinity));
      const lines: string[] = [];
      let size = 0;
      let shown = 0;
      for (const s of all) {
        const line = `[${clockOf(s.start)}-${clockOf(s.end)}] ${s.text}`;
        if (size + line.length > 20_000) break;
        lines.push(line);
        size += line.length + 1;
        shown++;
      }
      const more = all.length - shown;
      const head = `${name(f)}: ${t.words.length} words${t.language ? ` (${t.language})` : ""}${from !== undefined || to !== undefined ? `, from ${secs(from ?? 0)} to ${to !== undefined ? secs(to) : "the end"}` : ""}`;
      return { text: `${head}\n${lines.join("\n") || "(nothing said here)"}${more ? `\n... ${more} more sentence(s): read from ${secs(all[shown]!.start)}` : ""}` };
    },
  });

  const searchTranscript = define({
    name: "search_transcript",
    description:
      "Find where words or a phrase are said (ignoring case and punctuation), in one file or in every transcribed file in the timeline. Each match gives its time in the file and, when the file is in the edit, where it plays in the edit.",
    input: {
      query: z.string().min(1).max(200),
      media: z.string().min(1).optional().describe("one media id or file (default: every transcribed media in the timeline)"),
    },
    async run({ query, media }) {
      const tl = project.read();
      const targets: { id?: string; f: string }[] = media
        ? [{ id: tl.media.find((m) => m.id === media)?.id, f: file(media) }]
        : tl.media.filter((m) => m.kind !== "image").map((m) => ({ id: m.id, f: path.resolve(project.dir, m.file) }));
      const lines: string[] = [];
      let searched = 0;
      for (const { id, f } of targets) {
        const t = fs.existsSync(f) ? readTranscript(project, f) : undefined;
        if (!t) continue;
        searched++;
        const where = id ? placements(tl, id) : [];
        for (const m of searchWords(t.words, query)) {
          const inEdit = where.filter((p) => m.start >= p.from && m.end <= p.to).map((p) => `${secs(p.at + (m.start - p.from))} in the edit (${p.item})`);
          lines.push(`${id ?? name(f)} ${clockOf(m.start)}-${clockOf(m.end)}${inEdit.length ? `, ${inEdit.join(", ")}` : ""}: "${m.words}" — ${m.context}`);
        }
      }
      if (!searched) return { text: media ? `${media} isn't transcribed yet: use transcribe_media first` : "No media in the timeline is transcribed yet: use transcribe_media first.", isError: true };
      return { text: lines.length ? `${lines.length} match(es):\n${lines.slice(0, 100).join("\n")}${lines.length > 100 ? "\n..." : ""}` : `"${query}" isn't said in ${searched} transcribed file(s).` };
    },
  });

  const addCaptions = define({
    name: "add_captions",
    description: `Caption the speech heard in the edit: words from transcripts, placed through your cuts (words cut out aren't captioned), grouped into short readable captions timed to the frame, as text items on a captions track (made on top if needed). Run it after the cut is settled; run it again with replace to redo them.
Presets: clean (two calm lines), bold (two heavier lines), punchy (one short line of a few words, big). Each is sized for the frame and sits clear of the bottom edge; override any part.`,
    input: {
      preset: z.enum(PRESETS).default("clean"),
      items: z.array(z.string()).optional().describe("caption only these clips, audio or nests (default: everything heard)"),
      track: z.string().regex(ID_PATTERN).default("captions"),
      replace: z.boolean().default(true).describe("remove the captions already on that track first"),
      style: z
        .object({
          maxChars: z.number().int().min(6).max(60),
          lines: z.union([z.literal(1), z.literal(2)]),
          size: z.number().positive().max(400),
          weight: z.number().int().min(100).max(1000),
          color: z.string(),
          outline: z.string(),
          font: z.string(),
          y: z.number(),
        })
        .partial()
        .optional()
        .describe("overrides: maxChars per line, lines, size, weight, color, outline, font, y (pixels below centre)"),
    },
    async run({ preset, items, track, replace, style }) {
      const tl = project.read();
      const wanted = items ? new Set(items) : undefined;
      const missing: string[] = [];
      const cache = new Map<string, Word[] | undefined>();
      const wordsOf = (id: string) => {
        if (cache.has(id)) return cache.get(id);
        const m = tl.media.find((x) => x.id === id);
        const f = m && path.resolve(project.dir, m.file);
        const t = f && fs.existsSync(f) ? readTranscript(project, f) : undefined;
        if (m && !t && m.kind !== "image" && fileFacts(f!).hasAudio !== false) missing.push(id);
        cache.set(id, t?.words);
        return t?.words;
      };
      const words = heardWords(tl, wordsOf, wanted);
      const note = missing.length ? `Not transcribed, so not captioned: ${[...new Set(missing)].join(", ")} (use transcribe_media).` : "";
      if (!words.length) return { text: `No words to caption.${note ? ` ${note}` : " Nothing transcribed is heard in the edit."}`, isError: true };
      const s: CaptionStyle = { ...presetStyle(preset, tl.width, tl.height), ...style };
      // captions end with the edit: its length without the captions track itself
      const rest: Timeline = { ...tl, tracks: tl.tracks.filter((t) => t.id !== track) };
      const cues = groupCaptions(words, s, tl.fps, duration(rest));
      const r = commitText(project.applyOps(captionOps(tl, cues, s, { track, replace }), by));
      const sample = cues.slice(0, 4).map((c) => `  ${secs(c.start)}-${secs(c.end)}  ${c.text.replace(/\n/g, " / ")}`);
      return { ...r, text: [r.text, `${cues.length} caption(s) from ${words.length} words on track ${track}:`, ...sample, cues.length > 4 ? "  ..." : "", note, r.isError ? "" : "Look at a few of them to check they read clearly over the picture."].filter(Boolean).join("\n") };
    },
  });

  const searchMedia = define({
    name: "search_media",
    description:
      "Search stock footage or photos (Pexels, Pixabay: free to use) for shots the project doesn't have. Results come with a preview image each, labelled with its id; fetch one with fetch_media. Describe what's in the shot, in plain words (\"rain on a window at night\").",
    input: {
      query: z.string().min(2).max(100),
      kind: z.enum(["video", "photo"]).default("video"),
      orientation: z.enum(["landscape", "portrait", "square"]).optional().describe("default: the timeline's shape"),
      count: z.number().int().min(1).max(12).default(6),
    },
    async run({ query, kind, orientation, count }) {
      const ps = stock();
      if (!ps.length) return { text: `${NO_PROVIDERS}. Ask the user to set one, or to put footage in the project's media folder.`, isError: true };
      const tl = project.read();
      const shape = orientation ?? (tl.width > tl.height * 1.1 ? "landscape" : tl.height > tl.width * 1.1 ? "portrait" : "square");
      const { items, errors } = await searchStock(ps, { query, kind, orientation: shape, count }, fetcher());
      const pics = await previews(ps, items, fetcher());
      const images: ToolImage[] = items.filter((it) => pics.has(it.id)).map((it) => ({ png: pics.get(it.id)!, label: it.id }));
      const lines = items.map((it) => `${it.id}  ${it.width}x${it.height}${it.duration ? `, ${secs(it.duration)}` : ""}  "${it.title}" by ${it.author}`);
      return {
        text: [`${items.length} ${kind} result(s) for "${query}" (${shape}):`, ...lines, ...errors.map((e) => `(${e})`)].join("\n"),
        images,
        ...(items.length || !errors.length ? {} : { isError: true }),
      };
    },
  });

  const fetchMedia = define({
    name: "fetch_media",
    description:
      "Download a stock result (an id from search_media) into the project's media/stock folder, sized for this timeline, record its credit, and add it to the timeline's media list. Fetching the same id again reuses the file.",
    input: {
      id: z.string().min(3).describe("e.g. pexels:video:123"),
      mediaId: z.string().regex(ID_PATTERN).optional().describe("the media id to add it as (default: from the stock id)"),
    },
    async run({ id, mediaId }) {
      const ps = stock();
      if (!ps.length) return { text: NO_PROVIDERS, isError: true };
      const tl = project.read();
      const got = await fetchStock(ps, id, project.dir, Math.min(tl.width, tl.height), fetcher());
      const f = path.resolve(project.dir, got.file);
      const known = tl.media.find((m) => path.resolve(project.dir, m.file) === f);
      const head = `${got.reused ? "Already fetched" : `Fetched ${(got.bytes / 1e6).toFixed(1)} MB`}: ${got.file} — "${got.credit.title}" by ${got.credit.author} (${got.credit.provider}).`;
      if (known) return { text: `${head}\nIt's media "${known.id}".` };
      const taken = new Set<string>([...tl.media.map((m) => m.id), ...[...walkItems(tl.tracks)].map(({ item }) => item.id)]);
      if (mediaId && taken.has(mediaId)) throw new Error(`the id ${mediaId} is already used`);
      const op = addMediaOp(project, f, mediaId ?? mediaIdFor(id.replace(/:/g, "-"), taken));
      const r = commitText(project.applyOps([op], by));
      const m = op.media;
      return { ...r, text: `${head}\n${r.text}\nMedia "${m.id}": ${m.kind}${m.duration !== undefined ? `, ${secs(m.duration)}` : ""}${m.width ? `, ${m.width}x${m.height}` : ""}. Look at it (filmstrip) before using it.` };
    },
  });

  return [addMedia, mediaCard, describeMedia, analyzeMedia, transcribe, readTranscriptTool, searchTranscript, addCaptions, searchMedia, fetchMedia];
}

/** Media tools that only read, or write notes (never the timeline): allowed while planning. */
export const MEDIA_PLAN_TOOLS = ["media_card", "describe_media", "analyze_media", "transcribe_media", "read_transcript", "search_transcript", "search_media"];

