// Media cards: what's known about a file, kept so nobody has to work it out twice.
//
// A card holds the analysis (scenes, silences, loudness) and a description the agent writes after
// looking (what's in it, good moments, tags). Cards are keyed by a fingerprint of the file's content,
// so renaming or moving a file keeps its card, and changing the file drops it.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { withLock, writeAtomic, type Project } from "../project/project.ts";
import type { Analysis } from "./analyze.ts";

const CHUNK = 1 << 20;

/** A quick content fingerprint: the size and the first and last MB. */
export function fingerprint(file: string): string {
  const size = fs.statSync(file).size;
  const h = crypto.createHash("sha256").update(String(size));
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(Math.min(CHUNK, size));
    fs.readSync(fd, buf, 0, buf.length, 0);
    h.update(buf);
    if (size > CHUNK) {
      const tail = Buffer.alloc(Math.min(CHUNK, size - CHUNK));
      fs.readSync(fd, tail, 0, tail.length, size - tail.length);
      h.update(tail);
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex").slice(0, 24);
}

export type Moment = { at: number; what: string };
export type Card = {
  /** Where the file was last seen, relative to the project. */
  file: string;
  description?: string;
  moments?: Moment[];
  tags?: string[];
  analysis?: Analysis;
  updatedAt: string;
};

const cardsPath = (p: Project) => path.join(p.dir, "media-cards.json");

export function readCards(p: Project): Record<string, Card> {
  try {
    return JSON.parse(fs.readFileSync(cardsPath(p), "utf8")) as Record<string, Card>;
  } catch {
    return {};
  }
}

export function cardFor(p: Project, file: string): Card | undefined {
  return readCards(p)[fingerprint(file)];
}

/** Add to a file's card (fields given replace the old ones). */
export function updateCard(p: Project, file: string, patch: Partial<Omit<Card, "file" | "updatedAt">>): Card {
  const key = fingerprint(file);
  return withLock(p.dir, () => {
    const all = readCards(p);
    const card: Card = { ...all[key], ...patch, file: path.relative(p.dir, file).split(path.sep).join("/"), updatedAt: new Date().toISOString() };
    all[key] = card;
    writeAtomic(cardsPath(p), `${JSON.stringify(all, null, 1)}\n`);
    return card;
  });
}
