// Talking to the engine (src/app/server.ts): JSON over HTTP, live updates over server-sent events.
// The sign-in cookie goes with every request on its own.
import type { Item, Timeline } from "../../timeline/model.ts";

// ---- the shapes the engine sends (kept in step with src/app/engine.ts) ----

export type Problem = { severity: "error" | "warning"; message: string; fix?: string; ids?: string[]; line?: number };
export type HistoryEntry = { rev: number; at: string; by: string; summary: string };
export type Mode = "edit" | "plan";
export type ChatEntry = { n: number; at: string } & (
  | { kind: "user"; text: string; mode: Mode }
  | { kind: "reply"; text: string }
  | { kind: "step"; tool: string; ok: boolean; text: string; ms: number; images: { name: string; label: string }[] }
  | { kind: "end"; ok: boolean; revs: [number, number]; costUsd: number; turns: number; error?: string }
  | { kind: "note"; text: string }
  | { kind: "new" }
);
export type Job = {
  id: string;
  kind: "export";
  project: string;
  rev: number;
  state: "queued" | "running" | "done" | "failed" | "stopped";
  done: number;
  total: number;
  file?: string;
  error?: string;
  warnings?: string[];
  ms?: number;
};
export type ProjectView = {
  id: string;
  name: string;
  dir: string;
  rev: number;
  at: number;
  timeline: Timeline;
  duration: number;
  history: HistoryEntry[];
  canUndo: boolean;
  canRedo: boolean;
  storyboard: { version: number; approved: boolean; text: string } | null;
};
export type ProjectListing = { id: string; name: string; rev: number; updatedAt: string; width: number; height: number; duration: number };
export type Asset = { url: string; width?: number; height?: number; fps?: number; frames?: number };
export type HostEvent =
  | { type: "hello"; rev: number; busy: boolean }
  | { type: "revision"; rev: number; by: string; summary: string }
  | { type: "chat"; entry: ChatEntry }
  | { type: "busy"; busy: boolean }
  | { type: "job"; job: Job };
export type CommitReply = { ok: true; rev: number; changed: boolean; summary?: string; warnings: Problem[] };
export type Op = Record<string, unknown> & { op: string };
export type { Item, Timeline };

export class ApiError extends Error {
  readonly status: number;
  readonly problems: Problem[];
  constructor(status: number, message: string, problems: Problem[] = []) {
    super(message);
    this.status = status;
    this.problems = problems;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    const problems = (data.problems as Problem[] | undefined) ?? [];
    const first = problems[0];
    const message = first ? `${first.message}${first.fix ? ` (${first.fix})` : ""}` : String(data.error ?? `${res.status} ${res.statusText}`);
    throw new ApiError(res.status, message, problems);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => call<T>("GET", path),
  post: <T>(path: string, body: unknown = {}) => call<T>("POST", path, body),
  /** Send a file's bytes (a file dropped on the window). */
  async upload(projectId: string, file: File): Promise<{ ok: boolean; text: string }> {
    const res = await fetch(`/api/projects/${projectId}/upload?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    });
    const data = (await res.json()) as { ok?: boolean; text?: string; error?: string };
    if (!res.ok) throw new ApiError(res.status, data.error ?? data.text ?? "that file couldn't be added");
    return { ok: !!data.ok, text: data.text ?? "" };
  },
};

/** Live updates for a project. Reconnects on its own; `onOpen` runs on every (re)connect. */
export function listen(projectId: string, onEvent: (e: HostEvent) => void, onOpen: () => void = () => {}): () => void {
  let source: EventSource | undefined;
  let closed = false;
  let retry: number | undefined;
  const open = () => {
    source = new EventSource(`/api/projects/${projectId}/events`);
    source.onmessage = (m) => onEvent(JSON.parse(m.data as string) as HostEvent);
    source.onopen = onOpen;
    source.onerror = () => {
      source?.close();
      if (!closed) retry = window.setTimeout(open, 1500);
    };
  };
  open();
  return () => {
    closed = true;
    clearTimeout(retry);
    source?.close();
  };
}

/** What the desktop shell offers, when there is one (src/app/desktop/preload.cjs). */
export type Desktop = { chooseFiles(): Promise<string[]>; reveal(path: string): Promise<void>; rememberKey(key: string): Promise<void>; pathFor(file: File): string };
export const desktop = (window as unknown as { studioDesktop?: Desktop }).studioDesktop;
