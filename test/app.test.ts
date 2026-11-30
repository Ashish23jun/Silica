// The app: undo/redo over history, the local server's sign-in and safety rules, its API over the engine,
// live updates, chat (with a stand-in for Claude), media, preview sound, export, and the page itself
// in Chrome. Media and export need ffmpeg; the page and export need Chrome.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentEvent, Reply } from "../src/agent/agent.ts";
import { effectiveRevision, undoTarget, type AgentFactory } from "../src/app/engine.ts";
import { startApp, type App } from "../src/app/server.ts";
import { placeMedia } from "../src/app/ui/place.ts";
import { Project, type HistoryEntry } from "../src/project/project.ts";
import type { Timeline } from "../src/timeline/index.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const hasChrome = !!process.env.STUDIO_CHROME || fs.existsSync("/Applications/Google Chrome.app") || fs.existsSync("/usr/bin/google-chrome");

/** The bit of the page the browser checks below use (they run in the page, not here). */
type Page = { document: { querySelector(s: string): { textContent: string | null } | null } };

const h = (rev: number, summary: string): HistoryEntry => ({ rev, at: "", by: "you", summary });

describe("undo over history", () => {
  it("follows 'back to revision' entries to the content the edit has", () => {
    const hist = [h(1, "created"), h(2, "a"), h(3, "b"), h(4, "back to revision 2: x"), h(5, "back to revision 1: y")];
    expect(effectiveRevision(hist)).toBe(1);
    expect(undoTarget(hist)).toBeUndefined();
    expect(undoTarget(hist.slice(0, 4))).toBe(1);
    expect(undoTarget(hist.slice(0, 3))).toBe(2);
    // a new edit after an undo: undo goes to the state just before it
    expect(undoTarget([...hist.slice(0, 4), h(5, "c")])).toBe(4);
  });
});

describe("placing media", () => {
  const tl: Timeline = {
    fps: 30,
    width: 1920,
    height: 1080,
    media: [
      { id: "v", kind: "video", file: "a.mp4", duration: 4 },
      { id: "s", kind: "audio", file: "b.wav", duration: 10 },
    ],
    tracks: [
      { id: "video", items: [{ kind: "clip", id: "c1", media: "v", start: 0, end: 3 }] },
      { id: "audio", items: [] },
    ],
  };
  it("goes on a track of its kind, at the playhead or after what's there", () => {
    expect(placeMedia(tl, "v", 1)).toEqual([{ op: "add", track: "video", item: { kind: "clip", media: "v", start: 3, end: 7 } }]);
    expect(placeMedia(tl, "v", 5)).toEqual([{ op: "add", track: "video", item: { kind: "clip", media: "v", start: 5, end: 9 } }]);
    expect(placeMedia(tl, "s", 0)).toEqual([{ op: "add", track: "audio", item: { kind: "audio", media: "s", start: 0, end: 10 } }]);
  });
  it("lands on whole frames", () => {
    const odd = { ...tl, media: [...tl.media, { id: "o", kind: "video" as const, file: "o.mp4", duration: 2.345 }] };
    expect(placeMedia(odd, "o", 5.01)).toEqual([{ op: "add", track: "video", item: { kind: "clip", media: "o", start: 5, end: 7.333333 } }]);
  });
  it("makes a track when there's none for it", () => {
    const bare = { ...tl, tracks: [{ id: "titles", items: [{ kind: "text" as const, id: "t", start: 0, end: 1, content: "x" }] }] };
    expect(placeMedia(bare, "s", 0)[0]).toEqual({ op: "addTrack", id: "audio", index: 0 });
  });
});

// ---------- the server ----------

const PNG = Buffer.from("89504e470d0a1a0a", "hex");

/** A stand-in for Claude: says something, edits, shows a frame, replies. */
function fakeAgent(log: string[]): AgentFactory {
  return async (project) => ({
    async send(message, { onEvent, signal }) {
      log.push(message);
      const before = project.revision();
      onEvent({ type: "text", text: "Looking at it." });
      if (message.includes("slow")) await new Promise((r) => setTimeout(r, 400));
      if (signal.aborted) return { ok: false, text: "", sessionId: "s1", revs: [before, before], costUsd: 0, turns: 1, error: "stopped" } satisfies Reply;
      // on its own track, after anything else, so it never overlaps
      const r = project.applyOps([{ op: "addTrack", id: `agent${before}` }, { op: "add", track: `agent${before}`, item: { kind: "text", start: 0, end: 1, content: message.slice(0, 40) } }], "agent");
      onEvent({ type: "tool", name: "edit_timeline", input: {}, output: { text: r.ok ? `revision ${project.revision()}` : "refused", images: [{ png: PNG, label: "frame at 0s" }] }, ms: 12 } satisfies AgentEvent);
      return { ok: true, text: "Done.", sessionId: "s1", revs: [before, project.revision()], costUsd: 0.01, turns: 2 };
    },
    close: async () => {},
    save: () => log.push("saved"),
  });
}

/** A request with whatever headers we like (fetch won't let us set Host). */
function raw(url: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      let body = "";
      res.on("data", (d: Buffer) => (body += d.toString()));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end(opts.body);
  });
}

/** Events from a project's stream, collected as they come. */
function stream(app: App, id: string) {
  const events: Record<string, unknown>[] = [];
  const abort = new AbortController();
  const ready = fetch(`${app.origin}/api/projects/${id}/events`, { headers: { Authorization: `Bearer ${app.token}` }, signal: abort.signal }).then(async (res) => {
    const reader = res.body!.getReader();
    let buf = "";
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buf += new TextDecoder().decode(value);
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = chunk.split("\n").find((l) => l.startsWith("data: "));
            if (data) events.push(JSON.parse(data.slice(6)) as Record<string, unknown>);
          }
        }
      } catch {
        // closed
      }
    })();
  });
  const until = async (pred: (e: Record<string, unknown>) => boolean, ms = 5000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const e = events.find(pred);
      if (e) return e;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`no such event in ${JSON.stringify(events.map((e) => e.type))}`);
  };
  return { events, ready, until, close: () => abort.abort() };
}

describe("the app server", () => {
  let lib: string;
  let app: App;
  const said: string[] = [];
  let api: <T = Record<string, unknown>>(p: string, body?: unknown) => Promise<{ status: number; data: T }>;

  beforeAll(async () => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), "studio-app-"));
    app = await startApp({ library: lib, agent: fakeAgent(said) });
    api = async (p, body) => {
      const res = await fetch(`${app.origin}${p}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${app.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, data: (text ? JSON.parse(text) : {}) as never };
    };
  });
  afterAll(async () => {
    await app?.close();
    fs.rmSync(lib, { recursive: true, force: true });
  });

  it("needs the launch's token, from this host only", async () => {
    expect((await raw(`${app.origin}/api/projects`)).status).toBe(401);
    expect((await raw(`${app.origin}/api/projects`, { headers: { Authorization: "Bearer nope" } })).status).toBe(401);
    // a page on another name that points at 127.0.0.1 (DNS rebinding) is turned away even with the token
    expect((await raw(`${app.origin}/api/projects`, { headers: { Host: "evil.example:80", Authorization: `Bearer ${app.token}` } })).status).toBe(403);
    // the launch link sets a cookie for this port and drops the token from the address
    const signin = await raw(app.url);
    expect(signin.status).toBe(303);
    expect(signin.headers.location).toBe("/");
    const cookie = String(signin.headers["set-cookie"]).split(";")[0]!;
    expect(String(signin.headers["set-cookie"])).toMatch(/HttpOnly; SameSite=Strict/);
    expect((await raw(`${app.origin}/api/projects`, { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await raw(`${app.origin}/?token=wrong`)).status).toBe(401);
    // pages are told to load nothing from elsewhere
    expect((await raw(`${app.origin}/`, { headers: { Cookie: cookie } })).headers["content-security-policy"]).toMatch(/default-src 'self'/);
  });

  it("only takes changes as JSON from its own pages", async () => {
    const auth = { Authorization: `Bearer ${app.token}` };
    // a form posted from anywhere has a type that needs no permission to send: refused
    expect((await raw(`${app.origin}/api/projects`, { method: "POST", headers: { ...auth, "Content-Type": "application/x-www-form-urlencoded" }, body: "name=x" })).status).toBe(415);
    expect(
      (await raw(`${app.origin}/api/projects`, { method: "POST", headers: { ...auth, "Content-Type": "application/json", Origin: "https://evil.example" }, body: '{"name":"x"}' })).status,
    ).toBe(403);
  });

  it("makes, lists and shows projects", async () => {
    const made = await api<{ id: string }>("/api/projects", { name: "My Film", width: 320, height: 180 });
    expect(made).toEqual({ status: 201, data: { id: "my-film" } });
    expect((await api<unknown[]>("/api/projects")).data).toEqual([expect.objectContaining({ id: "my-film", name: "My Film", width: 320, height: 180, rev: 1 })]);
    const view = (await api<{ rev: number; timeline: Timeline; canUndo: boolean; canRedo: boolean }>("/api/projects/my-film")).data;
    expect(view).toMatchObject({ rev: 1, canUndo: false, canRedo: false });
    expect(view.timeline.tracks.map((t) => t.id)).toEqual(["video", "audio"]);
    expect((await api("/api/projects/nope")).status).toBe(404);
    expect((await api("/api/projects/..%2F..%2Fetc")).status).toBe(404);
    expect((await api("/api/projects", { name: "   " })).status).toBe(400);
  });

  it("applies edits against the revision on screen, and refuses bad ones with the reason", async () => {
    const add = { op: "add", track: "video", item: { kind: "text", start: 0, end: 2, content: "Hello" } };
    const ok = await api<{ ok: boolean; rev: number; summary: string }>("/api/projects/my-film/ops", { ops: [add], rev: 1 });
    expect(ok.data).toMatchObject({ ok: true, rev: 2 });
    // the edit moved on since revision 1: nothing changes
    expect((await api("/api/projects/my-film/ops", { ops: [add], rev: 1 })).status).toBe(409);
    const bad = await api<{ ok: boolean; error: string }>("/api/projects/my-film/ops", { ops: [{ op: "update", id: "t1", set: { end: -1 } }] });
    expect(bad.status).toBe(422);
    expect(bad.data.error).toMatch(/t1/);
    expect(new Project(path.join(lib, "my-film.studio")).revision()).toBe(2);
  });

  it("undoes and redoes, step by step", async () => {
    await api("/api/projects/my-film/ops", { ops: [{ op: "update", id: "t1", set: { content: "Two" } }] }); // rev 3
    expect((await api("/api/projects/my-film/undo", {})).data).toMatchObject({ ok: true, rev: 4 }); // = 2
    expect((await api("/api/projects/my-film/undo", {})).data).toMatchObject({ ok: true, rev: 5 }); // = 1
    let view = (await api<{ at: number; canUndo: boolean; canRedo: boolean }>("/api/projects/my-film")).data;
    expect(view).toMatchObject({ at: 1, canUndo: false, canRedo: true });
    expect((await api("/api/projects/my-film/redo", {})).data).toMatchObject({ ok: true, rev: 6 }); // = 2
    expect((await api("/api/projects/my-film/redo", {})).data).toMatchObject({ ok: true, rev: 7 }); // = 3
    view = (await api<{ at: number; canUndo: boolean; canRedo: boolean; timeline: Timeline }>("/api/projects/my-film")).data;
    expect(view).toMatchObject({ at: 3, canRedo: false });
    expect(JSON.stringify((view as unknown as { timeline: Timeline }).timeline)).toContain('"Two"');
    expect((await api("/api/projects/my-film/redo", {})).status).toBe(422);
    // a new change after undo ends redo
    await api("/api/projects/my-film/undo", {});
    await api("/api/projects/my-film/ops", { ops: [{ op: "update", id: "t1", set: { content: "Three" } }] });
    expect((await api<{ canRedo: boolean }>("/api/projects/my-film")).data.canRedo).toBe(false);
  });

  it("sends live updates, including changes made elsewhere", async () => {
    const s = stream(app, "my-film");
    await s.ready;
    await s.until((e) => e.type === "hello");
    // another process (the CLI, the agent) changes the project on disk
    const p = new Project(path.join(lib, "my-film.studio"));
    const r = p.applyOps([{ op: "update", id: "t1", set: { content: "From elsewhere" } }], "cli");
    expect(r.ok).toBe(true);
    const e = await s.until((x) => x.type === "revision" && x.by === "cli");
    expect(e).toMatchObject({ rev: p.revision() });
    s.close();
  });

  it("chats: the message, each step, the reply and the result arrive live and stay in the log", async () => {
    const s = stream(app, "my-film");
    await s.ready;
    await s.until((e) => e.type === "hello");
    expect((await api("/api/projects/my-film/chat", { message: "add a title", mode: "edit" })).status).toBe(202);
    await s.until((e) => e.type === "busy" && e.busy === false);
    const chat = s.events.filter((e) => e.type === "chat").map((e) => (e.entry as { kind: string }).kind);
    expect(chat).toEqual(["user", "reply", "step", "end"]);
    expect(s.events.some((e) => e.type === "revision" && e.by === "agent")).toBe(true);
    const log = (await api<{ busy: boolean; entries: { kind: string; images?: { name: string }[]; costUsd?: number }[] }>("/api/projects/my-film/chat")).data;
    expect(log.busy).toBe(false);
    expect(log.entries.map((e) => e.kind)).toEqual(["user", "reply", "step", "end"]);
    expect(said).toEqual(["add a title", "saved"]);
    // the frame the editor looked at is kept for the chat
    const img = log.entries[2]!.images![0]!.name;
    const res = await fetch(`${app.origin}/api/projects/my-film/chat-image/${img}`, { headers: { Authorization: `Bearer ${app.token}` } });
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    expect((await api(`/api/projects/my-film/chat-image/..%2Fproject.json`)).status).toBe(404);
    s.close();
  });

  it("does one message at a time, and can be stopped", async () => {
    expect((await api("/api/projects/my-film/chat", { message: "slow one" })).status).toBe(202);
    expect((await api("/api/projects/my-film/chat", { message: "another" })).status).toBe(409);
    expect((await api("/api/projects/my-film/chat/stop", {})).data).toEqual({ ok: true });
    for (let i = 0; i < 100 && (await api<{ busy: boolean }>("/api/projects/my-film/chat")).data.busy; i++) await new Promise((r) => setTimeout(r, 20));
    const last = (await api<{ entries: { kind: string; error?: string }[] }>("/api/projects/my-film/chat")).data.entries.at(-1);
    expect(last).toMatchObject({ kind: "end", error: "stopped" });
    expect((await api("/api/projects/my-film/chat/new", {})).status).toBe(200);
    expect((await api<{ entries: { kind: string }[] }>("/api/projects/my-film/chat")).data.entries.at(-1)?.kind).toBe("new");
    expect((await api("/api/projects/my-film/build", {})).status).toBe(422); // no storyboard yet
  });

  describe.skipIf(!hasFfmpeg)("media", () => {
    let src: string;
    beforeAll(() => {
      src = fs.mkdtempSync(path.join(os.tmpdir(), "studio-app-media-"));
      const ff = (...a: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...a]);
      ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=2", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(src, "clip.mp4"));
      ff("-f", "lavfi", "-i", "color=c=red:size=64x64", "-frames:v", "1", path.join(src, "dot.png"));
    });
    afterAll(() => fs.rmSync(src, { recursive: true, force: true }));

    it("adds files (copied in), shows thumbnails, serves exact frames and the mixed sound", async () => {
      await api("/api/projects", { name: "Media", width: 320, height: 180 });
      const added = await api<{ ok: boolean; text: string }>("/api/projects/media/media", { files: [path.join(src, "clip.mp4")] });
      expect(added.data.ok).toBe(true);
      expect(fs.existsSync(path.join(lib, "media.studio", "media", "clip.mp4"))).toBe(true);
      const view = (await api<{ timeline: Timeline }>("/api/projects/media")).data;
      const m = view.timeline.media[0]!;
      expect(m).toMatchObject({ kind: "video", file: "media/clip.mp4" });
      expect((await api("/api/projects/media/media", { files: ["/etc/passwd"] })).status).toBe(400);

      const thumb = await fetch(`${app.origin}/api/projects/media/thumb/${m.id}`, { headers: { Authorization: `Bearer ${app.token}` } });
      expect(thumb.headers.get("content-type")).toBe("image/png");

      // nothing in the edit yet: silent
      const silent = await fetch(`${app.origin}/api/projects/media/audio`, { headers: { Authorization: `Bearer ${app.token}` } });
      expect(silent.status).toBe(204);
      await api("/api/projects/media/ops", { ops: [{ op: "add", track: "video", item: { kind: "clip", media: m.id, start: 0, end: 2 } }] });

      const { assets } = (await api<{ assets: Record<string, { url: string; width: number; height: number; frames: number }> }>("/api/projects/media/assets")).data;
      const a = assets[m.id]!;
      expect(a).toMatchObject({ width: 320, height: 180, frames: 60 });
      const frame = await fetch(`${app.origin}${a.url}/10?w=32&h=18`, { headers: { Authorization: `Bearer ${app.token}` } });
      expect((await frame.arrayBuffer()).byteLength).toBe(32 * 18 * 4);
      // media urls work only with the sign-in, like everything else
      expect((await fetch(`${app.origin}${a.url}/10?w=32&h=18`)).status).toBe(401);

      const sound = await fetch(`${app.origin}/api/projects/media/audio`, { headers: { Authorization: `Bearer ${app.token}` } });
      expect(sound.status).toBe(200);
      expect(sound.headers.get("content-type")).toBe("audio/mp4");
      expect((await sound.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    });

    it("takes a dropped file's bytes", async () => {
      const res = await fetch(`${app.origin}/api/projects/media/upload?name=dot.png`, {
        method: "POST",
        headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/octet-stream" },
        body: fs.readFileSync(path.join(src, "dot.png")),
      });
      expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
      expect(fs.existsSync(path.join(lib, "media.studio", "media", "dot.png"))).toBe(true);
      const bad = await fetch(`${app.origin}/api/projects/media/upload?name=run.sh`, {
        method: "POST",
        headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/octet-stream" },
        body: "echo hi",
      });
      expect(bad.status).toBe(400);
    });

    it.skipIf(!hasChrome)("exports as a job, with progress, one at a time", async () => {
      const s = stream(app, "media");
      await s.ready;
      const job = (await api<{ id: string; state: string }>("/api/projects/media/export", {})).data;
      expect(job.state).toBe("queued");
      const done = await s.until((e) => e.type === "job" && ["done", "failed"].includes((e.job as { state: string }).state), 60_000);
      const j = done.job as { state: string; file: string; done: number; total: number };
      expect(j).toMatchObject({ state: "done", done: 60, total: 60 });
      expect(fs.statSync(j.file).size).toBeGreaterThan(1000);
      const file = await fetch(`${app.origin}/api/projects/media/renders/${path.basename(j.file)}`, { headers: { Authorization: `Bearer ${app.token}` } });
      expect(file.headers.get("content-type")).toBe("video/mp4");
      s.close();
    }, 90_000);

    it.skipIf(!hasChrome)("the page: opens a project, draws the timeline and the preview, edits and plays", async () => {
      const browser = await chromium.launch({ channel: process.env.STUDIO_CHROME ? undefined : "chrome", executablePath: process.env.STUDIO_CHROME, args: ["--autoplay-policy=no-user-gesture-required"] });
      try {
        const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto(app.url);
        await page.waitForSelector(".project-card");
        expect(await page.locator(".project-card").count()).toBe(2);
        await page.goto(`${app.origin}/#/p/media`);
        await page.waitForSelector(".tl-item.kind-clip");
        // the preview is the compositor, drawing the clip
        const frame = page.frameLocator("iframe.compositor");
        await frame.locator("canvas").waitFor();
        await page.waitForFunction(() => (globalThis as unknown as Page).document.querySelector(".clock")?.textContent?.endsWith("0:02:00"));
        // drag the clip later; the engine applies it as a revision and the page redraws from it
        const rev = await page.locator(".topbar .pill").textContent();
        const block = page.locator(".tl-item.kind-clip");
        const box = (await block.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 6 });
        await page.mouse.up();
        await page.waitForFunction((r) => (globalThis as unknown as Page).document.querySelector(".topbar .pill")?.textContent !== r, rev);
        const start = new Project(path.join(lib, "media.studio")).read().tracks[0]!.items[0]!.start;
        expect(start).toBeGreaterThan(0);
        // undo from the keyboard: back to the content before the drag
        await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
        await page.waitForFunction((r) => (globalThis as unknown as Page).document.querySelector(".topbar .pill")?.textContent?.endsWith(`(= ${r!.replace("rev ", "")})`), rev);
        // play: time moves on
        await page.locator(".transport .play").click();
        await page.waitForFunction(() => !(globalThis as unknown as Page).document.querySelector(".clock")?.textContent?.startsWith("0:00:00"), undefined, { timeout: 10_000 });
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }, 60_000);
  });
});
