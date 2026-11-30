// The app's local server: the UI, the compositor for the live preview, the project's media, a JSON API
// over the engine, and live updates over server-sent events.
//
// Safety: it listens on 127.0.0.1 only. Every request needs this launch's token: the app opens
// /?token=..., which sets a cookie for this port and drops the token from the address; scripts can
// send `Authorization: Bearer <token>` instead. The Host header must name this server (so a web page
// can't reach it through a DNS trick), and a change (any POST) must be JSON or a file upload from this
// origin (so a page elsewhere can't post a form to it).
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { kindOf } from "../media/facts.ts";
import type { CommitResult } from "../project/project.ts";
import { sendFile, serveCompositor } from "../render/server.ts";
import { BusyError, ConflictError, Engine, NotFound, type AgentFactory, type HostEvent, type ProjectHost } from "./engine.ts";
import { previewAudio, thumbnail } from "./preview.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const VERSION = "0.1.0";

const HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Studio</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css"></head>
<body><div id="app"></div><script src="/app.js"></script></body></html>`;

/** Pages from this server may load only from it (and pictures from data/blob urls). */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // the compositor page and graphics set styles inline
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

let uiBundle: Promise<string> | undefined;
function uiScript(dev: boolean): Promise<string> {
  if (dev || !uiBundle)
    uiBundle = build({
      entryPoints: [path.join(here, "ui/main.ts")],
      bundle: true,
      write: false,
      format: "iife",
      target: "chrome120",
      jsx: "transform",
      jsxFactory: "h",
      jsxFragment: "Fragment",
      sourcemap: dev ? "inline" : false,
      logLevel: "silent",
    }).then((r) => r.outputFiles[0]!.text);
  return uiBundle;
}

class HttpError extends Error {
  readonly status: number;
  readonly extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(text);
}

async function readJson(req: http.IncomingMessage, limit = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, "that's too much to send at once");
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new HttpError(400, "send a JSON object");
}

/** A commit's outcome for the UI: what changed, or why nothing did. */
function commit(res: http.ServerResponse, r: CommitResult): void {
  if (r.ok) json(res, 200, { ok: true, rev: r.rev, changed: r.changed, summary: r.changed ? r.summary : undefined, warnings: r.warnings });
  else json(res, 422, { ok: false, error: r.problems[0]?.message ?? "that didn't work", problems: r.problems });
}

const num = (v: unknown, name: string, check: (n: number) => boolean = Number.isFinite): number => {
  if (typeof v !== "number" || !check(v)) throw new HttpError(400, `${name} must be a number`);
  return v;
};
const optNum = (v: unknown, name: string, check?: (n: number) => boolean) => (v === undefined ? undefined : num(v, name, check));
/** Ask Anthropic whether it takes this key. Only a clear "no" counts: no network doesn't stop you saving it. */
async function keyRejected(key: string): Promise<string | undefined> {
  try {
    const r = await fetch("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(8000) });
    if (r.status === 401 || r.status === 403) return "Anthropic didn't accept that key. Check you copied all of it, and that it's still active.";
  } catch {
    /* offline, or slow: carry on */
  }
  return undefined;
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string") throw new HttpError(400, `${name} must be text`);
  return v;
};

/** Show a file in the system's file browser. */
function reveal(file: string): void {
  if (process.platform === "darwin") execFile("open", ["-R", file]);
  else if (process.platform === "win32") execFile("explorer", [`/select,${file}`]);
  else execFile("xdg-open", [path.dirname(file)]);
}

/** The system's own file chooser (macOS), for adding media when there's no desktop shell. */
function chooseFiles(): Promise<string[]> {
  if (process.platform !== "darwin") return Promise.reject(new HttpError(501, "choosing files needs the desktop app here: drop files on the window instead"));
  const script = 'set fs to choose file with prompt "Add media" with multiple selections allowed\nset out to ""\nrepeat with f in fs\nset out to out & POSIX path of f & linefeed\nend repeat\nreturn out';
  return new Promise((resolve) => {
    execFile("osascript", ["-e", script], { timeout: 10 * 60_000 }, (err, stdout) => {
      // cancelling is an error from osascript: that's no files
      resolve(err ? [] : stdout.split("\n").map((s) => s.trim()).filter(Boolean));
    });
  });
}

export type AppOptions = {
  library: string;
  /** Default: a free port. */
  port?: number;
  /** Default: a new random token. */
  token?: string;
  /** Rebuild the UI on every load (for working on it). */
  dev?: boolean;
  /** Stand-in for Claude, for tests. */
  agent?: AgentFactory;
  engine?: Engine;
};

export type App = {
  /** Open this to sign in (it holds the token). */
  url: string;
  origin: string;
  token: string;
  engine: Engine;
  close(): Promise<void>;
};

export async function startApp(opts: AppOptions): Promise<App> {
  const engine = opts.engine ?? new Engine({ library: opts.library, agent: opts.agent });
  const token = opts.token ?? crypto.randomBytes(24).toString("base64url");
  const tokenBuf = Buffer.from(token);
  const streams = new Set<http.ServerResponse>();
  let port = 0;
  let cookie = "";

  const tokenOk = (given: string | undefined) => {
    if (!given) return false;
    const b = Buffer.from(given);
    return b.length === tokenBuf.length && crypto.timingSafeEqual(b, tokenBuf);
  };
  const cookieToken = (req: http.IncomingMessage) => {
    for (const part of (req.headers.cookie ?? "").split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (k === cookie) return v.join("=");
    }
    return undefined;
  };

  const route = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const p = url.pathname;
    const method = req.method ?? "GET";

    // ---- who may ask ----
    const host = req.headers.host ?? "";
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new HttpError(403, "not this server");
    const queryToken = url.searchParams.get("token");
    if (queryToken !== null && method === "GET") {
      if (!tokenOk(queryToken)) throw new HttpError(401, "that link has expired: open Studio again");
      url.searchParams.delete("token");
      res.writeHead(303, { Location: url.pathname + url.search, "Set-Cookie": `${cookie}=${token}; HttpOnly; SameSite=Strict; Path=/` }).end();
      return;
    }
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!tokenOk(auth) && !tokenOk(cookieToken(req))) throw new HttpError(401, "open Studio from the app or the studio command");
    if (method !== "GET" && method !== "HEAD") {
      const origin = req.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) throw new HttpError(403, "not from this app");
      const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim();
      if (type !== "application/json" && type !== "application/octet-stream") throw new HttpError(415, "send JSON");
    }

    // ---- the UI and the compositor ----
    if (method === "GET" && p === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(HTML);
      return;
    }
    if (method === "GET" && p === "/app.js") {
      const js = await uiScript(!!opts.dev);
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" }).end(js);
      return;
    }
    if (method === "GET" && p === "/app.css") {
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" }).end(fs.readFileSync(path.join(here, "ui/style.css")));
      return;
    }
    if (method === "GET" && serveCompositor(res, p, "/compositor")) return;
    const mediaRoute = /^\/p\/([a-z0-9-]+)\//.exec(p);
    if (mediaRoute && (method === "GET" || method === "HEAD")) {
      if (!engine.host(mediaRoute[1]!).routes.handle(req, res, p)) throw new HttpError(404, "not found");
      return;
    }

    // ---- the API ----
    if (!p.startsWith("/api/")) throw new HttpError(404, "not found");
    const parts = p.slice(5).split("/").map(decodeURIComponent);
    const [a, id, b, c] = parts;
    const is = (m: string, n: number) => method === m && parts.length === n;

    if (a === "info" && is("GET", 1))
      return json(res, 200, { name: "Studio", version: VERSION, library: engine.library, platform: process.platform, apiKey: !!process.env.ANTHROPIC_API_KEY });
    if (a === "key" && is("POST", 1)) {
      // The user's own Anthropic API key, kept in this process's memory only (the desktop shell keeps its
      // own encrypted copy and hands it over at launch). An empty key forgets it.
      const key = str((await readJson(req)).key ?? "", "key").trim();
      if (key) {
        if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) throw new HttpError(400, "that doesn't look like an Anthropic API key (they start with sk-ant-)");
        const bad = await keyRejected(key);
        if (bad) throw new HttpError(400, bad);
        process.env.ANTHROPIC_API_KEY = key;
      } else delete process.env.ANTHROPIC_API_KEY;
      await engine.resetAgents();
      return json(res, 200, { apiKey: !!process.env.ANTHROPIC_API_KEY });
    }
    if (a === "jobs" && is("GET", 1)) return json(res, 200, engine.jobs.all());
    if (a === "jobs" && b === "stop" && is("POST", 3)) return json(res, 200, { ok: engine.jobs.stop(id!) });
    if (a === "choose-files" && is("POST", 1)) return json(res, 200, { files: await chooseFiles() });
    if (a === "reveal" && is("POST", 1)) {
      const file = path.resolve(str((await readJson(req)).path, "path"));
      if (!file.startsWith(engine.library + path.sep) || !fs.existsSync(file)) throw new HttpError(404, "only files in the library can be shown");
      reveal(file);
      return json(res, 200, { ok: true });
    }

    if (a !== "projects") throw new HttpError(404, "not found");
    if (is("GET", 1)) return json(res, 200, engine.projects());
    if (is("POST", 1)) {
      const body = await readJson(req);
      const name = str(body.name, "name").trim();
      if (!name) throw new HttpError(400, "give the project a name");
      const size = (v: unknown, n: string) => optNum(v, n, (x) => Number.isInteger(x) && x >= 16 && x <= 8192 && x % 2 === 0);
      const h = engine.create(name, { width: size(body.width, "width"), height: size(body.height, "height"), fps: optNum(body.fps, "fps", (x) => x > 0 && x <= 120) });
      return json(res, 201, { id: h.id });
    }
    const host2: ProjectHost = engine.host(id!);

    if (is("GET", 2)) return json(res, 200, host2.view());
    if (b === "events" && is("GET", 3)) return events(req, res, host2);
    if (b === "ops" && is("POST", 3)) {
      const body = await readJson(req);
      if (!Array.isArray(body.ops)) throw new HttpError(400, "ops must be a list");
      return commit(res, host2.applyOps(body.ops, optNum(body.rev, "rev", Number.isInteger)));
    }
    if (b === "undo" && is("POST", 3)) return commit(res, host2.undo());
    if (b === "redo" && is("POST", 3)) return commit(res, host2.redoLast());
    if (b === "restore" && is("POST", 3)) return commit(res, host2.restore(num((await readJson(req)).rev, "rev", Number.isInteger)));
    if (b === "assets" && is("GET", 3)) {
      const rev = url.searchParams.get("rev");
      return json(res, 200, host2.assets(rev ? host2.project.read(Number(rev)) : undefined));
    }
    if (b === "audio" && is("GET", 3)) {
      const rev = Number(url.searchParams.get("rev") ?? host2.project.revision());
      if (!Number.isInteger(rev)) throw new HttpError(400, "rev must be a revision number");
      const file = await previewAudio(host2.project, rev);
      if (!file) return void res.writeHead(204, { "Cache-Control": "no-store" }).end();
      return sendFile(req, res, file);
    }
    if (b === "thumb" && c && is("GET", 4)) {
      const file = await thumbnail(host2.project, c);
      if (!file) throw new HttpError(404, "no picture for that");
      return sendFile(req, res, file);
    }
    if (b === "media" && is("POST", 3)) {
      const files = (await readJson(req)).files;
      if (!Array.isArray(files) || !files.every((f) => typeof f === "string")) throw new HttpError(400, "files must be a list of paths");
      for (const f of files) if (!kindOf(f)) throw new HttpError(400, `${path.basename(f)} isn't a kind of file Studio can use`);
      const r = await host2.addMedia(files);
      return json(res, r.ok ? 200 : 422, r);
    }
    if (b === "upload" && is("POST", 3)) return upload(req, res, host2, url.searchParams.get("name") ?? "");
    if (b === "renders" && c && is("GET", 4)) {
      if (!/^[\w.-]+\.mp4$/.test(c)) throw new HttpError(404, "not found");
      return sendFile(req, res, path.join(host2.project.dir, "renders", c));
    }
    if (b === "export" && is("POST", 3)) {
      const body = await readJson(req);
      return json(res, 202, host2.export({ scale: optNum(body.scale, "scale", (x) => x > 0 && x <= 4) }));
    }

    // chat
    if (b === "chat" && is("GET", 3)) return json(res, 200, { busy: host2.busy, entries: host2.chat.read() });
    if (b === "chat" && is("POST", 3)) {
      const body = await readJson(req);
      const mode = body.mode === "plan" ? "plan" : "edit";
      const message = str(body.message, "message");
      if (!message.trim()) throw new HttpError(400, "say what to do");
      if (host2.busy) throw new HttpError(409, "the editor is still working on the last message");
      // the reply comes over the event stream; the request returns at once
      host2.send(message, mode).catch(() => {});
      return json(res, 202, { ok: true });
    }
    if (b === "chat" && c === "stop" && is("POST", 4)) return json(res, 200, { ok: host2.stop() });
    if (b === "chat" && c === "new" && is("POST", 4)) {
      await host2.newConversation();
      return json(res, 200, { ok: true });
    }
    if (b === "chat-image" && c && is("GET", 4)) {
      const file = host2.imagePath(c);
      if (!file) throw new HttpError(404, "that picture is gone");
      return sendFile(req, res, file);
    }
    if (b === "build" && is("POST", 3)) {
      if (host2.busy) throw new HttpError(409, "the editor is still working on the last message");
      if (!host2.view().storyboard) throw new HttpError(422, "there's no storyboard to build yet: ask for a plan first");
      const notes = (await readJson(req)).notes;
      host2.build(typeof notes === "string" ? notes : "").catch(() => {});
      return json(res, 202, { ok: true });
    }
    throw new HttpError(404, "not found");
  };

  /** Live updates for one project: revisions, chat, jobs. */
  const events = (req: http.IncomingMessage, res: http.ServerResponse, host: ProjectHost) => {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    const send = (e: HostEvent | { type: "hello"; rev: number; busy: boolean }) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    send({ type: "hello", rev: host.project.revision(), busy: host.busy });
    host.noticeRevisions();
    const off = host.listen(send);
    const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
    streams.add(res);
    req.on("close", () => {
      off();
      clearInterval(ping);
      streams.delete(res);
    });
  };

  /** A file dropped on the window: its bytes, saved into the project's media folder, then added. */
  const upload = async (req: http.IncomingMessage, res: http.ServerResponse, host: ProjectHost, name: string) => {
    const base = path.basename(name).replace(/[^\w.\- ]/g, "_");
    if (!base || !kindOf(base)) throw new HttpError(400, `${name || "that file"} isn't a kind of file Studio can use`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-upload-"));
    const tmp = path.join(dir, base);
    try {
      await new Promise<void>((resolve, reject) => {
        const out = fs.createWriteStream(tmp);
        req.pipe(out);
        out.on("finish", resolve);
        out.on("error", reject);
        req.on("error", reject);
      });
      const r = await host.addMedia([tmp]);
      json(res, r.ok ? 200 : 422, r);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  const server = http.createServer((req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("Referrer-Policy", "no-referrer");
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.end();
      if (e instanceof HttpError) return json(res, e.status, { error: e.message, ...e.extra });
      if (e instanceof NotFound) return json(res, 404, { error: e.message });
      if (e instanceof BusyError || e instanceof ConflictError) return json(res, 409, { error: e.message });
      json(res, 500, { error: e instanceof Error ? e.message : String(e) });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, "127.0.0.1", resolve);
  });
  port = (server.address() as { port: number }).port;
  cookie = `studio-${port}`;
  const origin = `http://127.0.0.1:${port}`;
  return {
    url: `${origin}/?token=${token}`,
    origin,
    token,
    engine,
    close: async () => {
      for (const s of streams) s.end();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (!opts.engine) await engine.close();
    },
  };
}
