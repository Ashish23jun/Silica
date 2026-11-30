// A small local web server for the compositor: the page, its script, and the project's media.
// It listens on 127.0.0.1 only, on a random port, and serves media by id from an allow-list
// (never by path), so the page can reach exactly the files the timeline names and nothing else.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { FrameReader } from "../media/frames.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

const TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
};

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Studio compositor</title>
<style>
  html, body { margin: 0; padding: 0; background: #000; overflow: hidden; }
  #stage { position: relative; overflow: hidden; }
  .item, .nest { position: absolute; }
  .nest, .centred { inset: 0; }
  .centred { display: flex; align-items: center; justify-content: center; }
  .centred > span { display: block; white-space: pre-wrap; line-height: 1.2; overflow-wrap: break-word; }
  canvas.item, img.item { display: block; }
  .graphic { inset: 0; overflow: hidden; }
  .graphic.missing > span { font: 600 32px system-ui, sans-serif; color: #fff; padding: 12px 20px;
    border: 3px dashed rgba(255,255,255,.7); border-radius: 8px; background: rgba(0,0,0,.35); }
</style></head>
<body><script src="/compositor.js"></script></body></html>`;

let bundle: Promise<string> | undefined;
/** The compositor page's script, bundled from TypeScript once per process. */
export function compositorScript(): Promise<string> {
  bundle ??= build({
    entryPoints: [path.join(here, "../compositor/page.ts")],
    bundle: true,
    write: false,
    format: "iife",
    target: "chrome120",
    jsx: "transform",
    jsxFactory: "h",
    jsxFragment: "Fragment",
    logLevel: "silent",
  }).then((r) => r.outputFiles[0]!.text);
  return bundle;
}

/** A file the page may load. Videos are served as exact decoded frames, not as files. */
export type Allowed = { file: string; video?: { fps: number; frames: number } };

export type MediaServer = {
  url: string;
  /**
   * Replace the files the page may load (media id -> file). Returns id -> url. For a video the url is
   * a frame endpoint: GET <url>/<n>?w=&h= gives frame n as raw RGBA, w x h.
   */
  allow(files: Map<string, Allowed>): Record<string, string>;
  close(): Promise<void>;
};

export function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string): void {
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    res.writeHead(404).end();
    return;
  }
  const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && (range[1] || range[2])) {
    // bytes=a-b, bytes=a- or bytes=-n (the last n bytes)
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    end = Math.min(end, size - 1);
    if (start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return;
    }
    start = Math.max(0, start);
    res.writeHead(206, {
      "Content-Type": type,
      "Content-Length": end - start + 1,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    });
    if (req.method === "HEAD") res.end();
    else fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
  if (req.method === "HEAD") res.end();
  else fs.createReadStream(file).pipe(res);
}

/** Media routes that can be mounted in any server: frames and files by token, under `prefix`. */
export type MediaRoutes = {
  /** Serve the request if it's one of ours (true), else leave it (false). */
  handle(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): boolean;
  allow: MediaServer["allow"];
  close(): void;
};

export function mediaRoutes(prefix = ""): MediaRoutes {
  let allowed = new Map<string, Allowed>(); // token -> file
  let generation = 0;
  const readers = new Map<string, FrameReader>(); // token and size -> decoder
  const closeReaders = () => {
    for (const r of readers.values()) r.close();
    readers.clear();
  };
  const base = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const framePath = new RegExp(`^${base}/frame/([^/]+)/(\\d+)$`);
  const filePath = new RegExp(`^${base}/media/([^/]+)$`);
  return {
    handle(req, res, pathname) {
      const url = new URL(req.url ?? "/", "http://localhost");
      const f = framePath.exec(pathname);
      if (f) {
        const entry = allowed.get(f[1]!);
        const w = Number(url.searchParams.get("w"));
        const h = Number(url.searchParams.get("h"));
        const ok = (x: number) => Number.isInteger(x) && x >= 1 && x <= 16384;
        if (!entry?.video || !ok(w) || !ok(h)) {
          res.writeHead(404).end();
          return true;
        }
        const key = `${f[1]}:${w}x${h}`;
        let reader = readers.get(key);
        if (!reader) {
          reader = new FrameReader(entry.file, entry.video.fps, entry.video.frames, w, h);
          readers.set(key, reader);
        }
        reader.read(Number(f[2])).then(
          (rgba) => res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": rgba.length, "Cache-Control": "no-store" }).end(rgba),
          (e: unknown) => res.writeHead(500, { "Content-Type": "text/plain" }).end(e instanceof Error ? e.message : String(e)),
        );
        return true;
      }
      const m = filePath.exec(pathname);
      if (!m) return false;
      const entry = allowed.get(m[1]!);
      if (!entry || entry.video) res.writeHead(404).end();
      else sendFile(req, res, entry.file);
      return true;
    },
    allow(files) {
      generation++;
      allowed = new Map();
      closeReaders();
      const urls: Record<string, string> = {};
      for (const [id, entry] of files) {
        // a fresh token per load, so the browser never shows a cached copy of a replaced file
        const token = `${generation}-${encodeURIComponent(id)}${path.extname(entry.file).toLowerCase()}`;
        allowed.set(token, entry);
        urls[id] = entry.video ? `${prefix}/frame/${token}` : `${prefix}/media/${token}`;
      }
      return urls;
    },
    close: closeReaders,
  };
}

/** Send the compositor page or its script, if that's what was asked for. */
export function serveCompositor(res: http.ServerResponse, pathname: string, pagePath = "/"): boolean {
  if (pathname === pagePath) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(PAGE);
    return true;
  }
  if (pathname === "/compositor.js") {
    compositorScript().then(
      (js) => res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" }).end(js),
      (e: unknown) => res.writeHead(500).end(String(e)),
    );
    return true;
  }
  return false;
}

export async function startServer(): Promise<MediaServer> {
  const routes = mediaRoutes();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405).end();
    if (serveCompositor(res, url.pathname) || routes.handle(req, res, url.pathname)) return;
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/`,
    allow: routes.allow,
    close: () =>
      new Promise<void>((resolve) => {
        routes.close();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
