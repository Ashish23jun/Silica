// Transcripts: the words spoken in a file, each with its time in the file.
//
// Speech is turned into words by whisper.cpp on this machine (its `whisper-cli` and a model file),
// or read from a subtitle file the user already has (.srt or .vtt; word times are then estimated
// within each subtitle). Transcripts are kept in <project>/transcripts/, by file fingerprint.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withLock, writeAtomic, type Project } from "../project/project.ts";
import { detectSilence } from "./analyze.ts";
import { fingerprint } from "./cards.ts";
import { ffmpeg, probe } from "./ffmpeg.ts";

export type Word = { text: string; start: number; end: number };
export type Transcript = { file: string; engine: string; language?: string; duration?: number; words: Word[]; createdAt: string };
export type Segment = { start: number; end: number; text: string; first: number; last: number };

const r3 = (n: number) => Number(n.toFixed(3));

// ---------- grouping and search ----------

/** Words grouped into sentences: a break after . ! ? or a pause, and at most `maxLength` seconds. */
export function segments(words: Word[], opts: { pause?: number; maxLength?: number } = {}): Segment[] {
  const pause = opts.pause ?? 0.7;
  const maxLength = opts.maxLength ?? 12;
  const out: Segment[] = [];
  let first = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const next = words[i + 1];
    const brk =
      !next || /[.!?]["')\]]*$/.test(w.text) || next.start - w.end >= pause || next.end - words[first]!.start > maxLength;
    if (brk) {
      const group = words.slice(first, i + 1);
      out.push({ start: group[0]!.start, end: w.end, text: group.map((x) => x.text).join(" "), first, last: i });
      first = i + 1;
    }
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}']+/gu, "").replace(/^'+|'+$/g, "");

export type Match = { start: number; end: number; words: string; context: string };

/** Where a phrase is said: exact word-for-word matches (ignoring case and punctuation), with the sentence around each. */
export function searchWords(words: Word[], query: string): Match[] {
  const q = query.split(/\s+/).map(norm).filter(Boolean);
  if (!q.length) return [];
  const w = words.map((x) => norm(x.text));
  const segs = segments(words);
  const out: Match[] = [];
  for (let i = 0; i + q.length <= w.length; i++) {
    if (!q.every((t, k) => w[i + k] === t)) continue;
    const last = i + q.length - 1;
    const seg = segs.find((s) => s.first <= i && i <= s.last);
    out.push({ start: words[i]!.start, end: words[last]!.end, words: words.slice(i, last + 1).map((x) => x.text).join(" "), context: seg?.text ?? "" });
  }
  return out;
}

// ---------- subtitles ----------

const clock = (s: string) => {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/.exec(s.trim());
  if (!m) throw new Error(`"${s}" isn't a subtitle time`);
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]!.padEnd(3, "0")) / 1000;
};

/** Words from an .srt or .vtt file. Times within each cue are shared out by the words' lengths. */
export function parseSubtitles(text: string): Word[] {
  const words: Word[] = [];
  for (const block of text.replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const [a, b] = lines[at]!.split("-->");
    const start = clock(a!);
    const end = clock(b!.trim().split(/\s+/)[0]!);
    const said = lines
      .slice(at + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .split(/\s+/)
      .filter(Boolean);
    const total = said.reduce((n, x) => n + x.length + 1, 0);
    let t = start;
    for (const x of said) {
      const len = ((x.length + 1) / total) * (end - start);
      words.push({ text: x, start: r3(t), end: r3(t + len) });
      t += len;
    }
  }
  return words.sort((x, y) => x.start - y.start);
}

// ---------- whisper.cpp ----------

/** Where speech models live: $STUDIO_MODELS, or ~/.studio/models. */
export const modelsDir = () => process.env.STUDIO_MODELS || path.join(os.homedir(), ".studio", "models");
/** The default speech model: multilingual, about 142 MB, quick on a laptop. */
export const defaultModel = () => process.env.STUDIO_WHISPER_MODEL || "base";
export const modelFile = (name = defaultModel()) => path.join(modelsDir(), `ggml-${name}.bin`);
export const modelUrl = (name = defaultModel()) => `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${name}.bin`;

/** The whisper.cpp command: $STUDIO_WHISPER, or whisper-cli (or its older name) on the PATH. */
export function findWhisper(): string | undefined {
  const candidates = [process.env.STUDIO_WHISPER, "whisper-cli", "whisper-cpp"].filter(Boolean) as string[];
  return candidates.find((c) => {
    const r = spawnSync(c, ["--help"], { stdio: "ignore" });
    return !r.error;
  });
}

export type SpeechSetup = { ok: true; bin: string; model: string } | { ok: false; why: string; fix: string };

/** Whether transcription can run here, and if not, what the user has to do. */
export function speechSetup(model = defaultModel()): SpeechSetup {
  const bin = findWhisper();
  if (!bin) return { ok: false, why: "whisper.cpp isn't installed", fix: "install it (brew install whisper-cpp), or set STUDIO_WHISPER to its whisper-cli" };
  const file = modelFile(model);
  if (!fs.existsSync(file)) return { ok: false, why: `the speech model ${model} isn't downloaded`, fix: `run: studio setup speech${model === "base" ? "" : ` --model ${model}`}` };
  return { ok: true, bin, model: file };
}

/** Download a whisper.cpp model into modelsDir() (the user starts this; it's a large file). */
export async function downloadModel(name = defaultModel(), onProgress?: (done: number, total: number) => void): Promise<string> {
  if (!/^[a-z0-9.-]+$/.test(name)) throw new Error(`"${name}" isn't a model name (try base, base.en, small)`);
  fs.mkdirSync(modelsDir(), { recursive: true });
  const target = modelFile(name);
  const part = `${target}.part`;
  const res = await fetch(modelUrl(name));
  if (!res.ok || !res.body) throw new Error(`couldn't download the ${name} model (HTTP ${res.status})`);
  const total = Number(res.headers.get("content-length") ?? 0);
  const out = fs.createWriteStream(part);
  let done = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      done += chunk.length;
      if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
      onProgress?.(done, total);
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw e;
  }
  if (done < 1_000_000 || (total && done !== total)) {
    fs.rmSync(part, { force: true });
    throw new Error(`the ${name} model download was incomplete (${done} bytes)`);
  }
  fs.renameSync(part, target);
  return target;
}

type WhisperJson = { result?: { language?: string }; transcription?: { offsets: { from: number; to: number }; text: string }[] };

/** Words from whisper.cpp's JSON output (one entry per word, from --max-len 1 --split-on-word). */
export function wordsFromWhisper(json: WhisperJson): Word[] {
  const words: Word[] = [];
  for (const e of json.transcription ?? []) {
    const text = e.text.trim();
    if (!text || /^[[(].*[\])]$/.test(text)) continue; // [BLANK_AUDIO], (music) and the like
    const w = { text, start: r3(e.offsets.from / 1000), end: r3(e.offsets.to / 1000) };
    const prev = words.at(-1);
    // punctuation on its own belongs to the word before it
    if (prev && /^[^\p{L}\p{N}]+$/u.test(text)) {
      prev.text += text;
      prev.end = Math.max(prev.end, w.end);
    } else if (w.end > w.start || !prev) words.push(w);
  }
  // smaller models sometimes leave sentences uncapitalised; start each one with a capital
  words.forEach((x, i) => {
    if (i === 0 || /[.!?]["')\]]*$/.test(words[i - 1]!.text)) x.text = x.text.replace(/^(["'(]*)(\p{Ll})/u, (_, q: string, c: string) => q + c.toUpperCase());
  });
  return words;
}

/**
 * whisper.cpp stretches a word over the quiet after it (or before it), and sometimes places the last
 * word of a sentence wholly in the quiet that follows. Pull each word's edges back to the quiet
 * stretches ffmpeg found, so a word ends when the speaker stops, which is where cuts go; a word left
 * with no sound at all was said just before the quiet, so it shares the previous word's time.
 */
export function tightenWords(words: Word[], silences: [number, number][]): Word[] {
  const out = words.map((w) => ({ ...w }));
  const lost = out.map((w) => {
    let { start, end } = w;
    for (const [s, e] of silences) {
      if (e <= start || s >= end) continue; // no overlap
      if (s <= start) start = Math.max(start, e); // quiet at the word's start
      else end = Math.min(end, s); // quiet at its end, or inside it: speech stopped at s
    }
    if (end - start < 0.05) return true;
    w.start = r3(start);
    w.end = r3(end);
    return false;
  });
  for (let i = 0; i < out.length; i++) {
    if (!lost[i]) continue;
    let j = i;
    while (j + 1 < out.length && lost[j + 1]) j++;
    const prev = out[i - 1];
    if (prev && !lost[i - 1] && words[i]!.start - prev.end < 0.5) {
      // share the previous word's sound among it and the lost words, by length
      const run = out.slice(i - 1, j + 1);
      const from = prev.start;
      const span = prev.end - prev.start;
      const total = run.reduce((n, w) => n + w.text.length + 1, 0);
      let t = from;
      for (const w of run) {
        const d = ((w.text.length + 1) / total) * span;
        w.start = r3(t);
        w.end = r3(t + d);
        t += d;
      }
    }
    i = j;
  }
  return out;
}

/** Transcribe a file with whisper.cpp. `language` is a code like "en", or "auto". */
export async function transcribeWithWhisper(file: string, setup: Extract<SpeechSetup, { ok: true }>, language = "auto"): Promise<Omit<Transcript, "file" | "createdAt">> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-speech-"));
  try {
    const wav = path.join(tmp, "audio.wav");
    await ffmpeg(["-i", file, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
    const prefix = path.join(tmp, "out");
    const threads = String(Math.max(1, Math.min(8, os.availableParallelism() - 1)));
    await new Promise<void>((resolve, reject) => {
      const args = ["-m", setup.model, "-f", wav, "-l", language, "-oj", "-of", prefix, "-ml", "1", "-sow", "-np", "-t", threads];
      const proc = spawn(setup.bin, args, { stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      proc.stderr.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
      proc.on("error", reject);
      proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`whisper.cpp failed (exit ${code}): ${err.trim().split("\n").slice(-2).join(" | ")}`))));
    });
    const json = JSON.parse(fs.readFileSync(`${prefix}.json`, "utf8")) as WhisperJson;
    const quiet = await detectSilence(file, -35, 0.3);
    return { engine: `whisper.cpp ${path.basename(setup.model)}`, language: json.result?.language, duration: probe(file).duration, words: tightenWords(wordsFromWhisper(json), quiet) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- on disk ----------

const dir = (p: Project) => path.join(p.dir, "transcripts");

export function readTranscript(p: Project, file: string): Transcript | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir(p), `${fingerprint(file)}.json`), "utf8")) as Transcript;
  } catch {
    return undefined;
  }
}

export function saveTranscript(p: Project, file: string, t: Omit<Transcript, "file" | "createdAt">): Transcript {
  const full: Transcript = { ...t, file: path.relative(p.dir, file).split(path.sep).join("/"), createdAt: new Date().toISOString() };
  withLock(p.dir, () => {
    fs.mkdirSync(dir(p), { recursive: true });
    writeAtomic(path.join(dir(p), `${fingerprint(file)}.json`), `${JSON.stringify(full)}\n`);
  });
  return full;
}

/** Clock time for transcripts: 1:02.35 */
export const clockOf = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, "0")}`;
