// The editing screen: preview, timeline, side panels and chat, kept in step with the engine. Any
// change, from here, the editor, the CLI or another window, arrives as a revision event and the whole
// screen redraws from the latest revision, so there's one truth and nothing to merge.
import { loadInfo, settingsDialog } from "./settings.ts";
import { api, ApiError, desktop, listen, type Asset, type ChatEntry, type CommitReply, type HostEvent, type Job, type Mode, type Op, type ProjectView } from "./api.ts";
import { ChatPanel } from "./chat.ts";
import { el, icon, timecode, toast, typing } from "./dom.ts";
import { historyPanel, itemPanel, mediaPanel, planPanel, type PanelHost } from "./panels.ts";
import { Player } from "./player.ts";
import { TimelineView } from "./timeline.ts";

type Tab = "media" | "item" | "history" | "plan";

export class Editor {
  readonly root: HTMLElement;
  private readonly id: string;
  private view: ProjectView | undefined;
  private sel: string | null = null;
  private tab: Tab = "media";
  private mediaKey = "";
  private assets: Record<string, Asset> = {};
  private readonly player: Player;
  private readonly timeline: TimelineView;
  private readonly chat: ChatPanel;
  private readonly side: HTMLElement;
  private readonly tabs: Record<Tab, HTMLButtonElement>;
  private readonly title: HTMLElement;
  private readonly revPill: HTMLElement;
  private readonly undoButton: HTMLButtonElement;
  private readonly redoButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly clock: HTMLElement;
  private readonly playButton: HTMLButtonElement;
  private readonly warnings: HTMLElement;
  private readonly unlisten: () => void;
  private reloading: Promise<void> | undefined;
  private again = false;
  private job: Job | undefined;
  private readonly onKey = (e: KeyboardEvent) => this.key(e);
  private readonly onDrop = (e: DragEvent) => this.drop(e);
  private readonly onDragOver = (e: DragEvent) => {
    if (e.dataTransfer?.types.includes("Files")) {
      e.preventDefault();
      this.root.classList.add("dropping");
    }
  };
  private readonly onDragLeave = (e: DragEvent) => {
    if (!e.relatedTarget) this.root.classList.remove("dropping");
  };

  constructor(id: string) {
    this.id = id;
    const panelHost: PanelHost = {
      onOps: (ops) => this.apply(ops),
      onAddFiles: () => void this.addFiles(),
      onRestore: (rev) => void this.commit(api.post<CommitReply>(`/api/projects/${id}/restore`, { rev }), `back to revision ${rev}`),
      onBuild: () => void this.build(),
      onSeek: (t) => this.player.seek(t),
      time: () => this.player.time,
      thumbUrl: (m) => this.thumbUrl(m),
    };
    this.panelHost = panelHost;
    this.player = new Player({
      onTime: (t) => {
        this.timeline.setTime(t, this.player.isPlaying);
        this.clock.textContent = `${timecode(t, this.view?.timeline.fps)} / ${timecode(this.view?.duration ?? 0, this.view?.timeline.fps)}`;
      },
      onPlaying: (p) => this.playButton.replaceChildren(icon(p ? "pause" : "play")),
      onWarnings: (w) => {
        this.warnings.hidden = !w.length;
        this.warnings.title = w.join("\n");
        this.warnings.textContent = `${w.length} warning${w.length === 1 ? "" : "s"}`;
      },
      onStatus: (s) => (this.status.textContent = s),
    });
    this.timeline = new TimelineView({
      onSeek: (t) => this.player.seek(t),
      onSelect: (s) => this.select(s),
      onOps: (ops) => this.apply(ops),
      thumbUrl: (m) => this.thumbUrl(m),
    });
    this.chat = new ChatPanel({
      onSend: (message, mode) => this.send(message, mode),
      onStop: () => void api.post(`/api/projects/${id}/chat/stop`).catch((e: unknown) => this.fail(e)),
      onNew: () =>
        void api
          .post(`/api/projects/${id}/chat/new`)
          .then(() => toast("New conversation: the editor starts fresh"))
          .catch((e: unknown) => this.fail(e)),
      imageUrl: (name) => `/api/projects/${id}/chat-image/${encodeURIComponent(name)}`,
    });

    const tab = (t: Tab, label: string) => el("button", { class: "tab", role: "tab", "aria-selected": String(t === this.tab), onclick: () => this.showTab(t) }, label);
    this.tabs = { media: tab("media", "Media"), item: tab("item", "Item"), history: tab("history", "History"), plan: tab("plan", "Plan") };
    this.side = el("div", { class: "side-body" });
    this.title = el("h1", { class: "project-name" }, "…");
    this.revPill = el("span", { class: "pill", title: "The revision you're looking at" }, "");
    this.undoButton = el("button", { class: "ghost icon-only", title: "Undo (⌘Z)", "aria-label": "Undo", onclick: () => void this.undo() }, icon("undo"));
    this.redoButton = el("button", { class: "ghost icon-only", title: "Redo (⇧⌘Z)", "aria-label": "Redo", onclick: () => void this.redo() }, icon("redo"));
    this.status = el("span", { class: "status", role: "status" });
    this.clock = el("span", { class: "clock" }, "0:00:00 / 0:00:00");
    this.playButton = el("button", { class: "play", title: "Play / pause (space)", "aria-label": "Play or pause", onclick: () => this.player.toggle() }, icon("play"));
    this.warnings = el("span", { class: "warnings", hidden: true });

    this.root = el(
      "div",
      { class: "editor" },
      el(
        "header",
        { class: "topbar" },
        el("button", { class: "ghost icon-only", title: "All projects", "aria-label": "All projects", onclick: () => (location.hash = "#/") }, icon("back")),
        this.title,
        this.revPill,
        this.undoButton,
        this.redoButton,
        el("span", { class: "spacer" }),
        this.status,
        el("button", { class: "ghost icon-only", title: "Settings", "aria-label": "Settings", onclick: () => void loadInfo().then((i) => settingsDialog(i, () => {})) }, icon("gear")),
        el("button", { class: "primary", onclick: () => void this.export() }, icon("film"), "Export"),
      ),
      el("aside", { class: "side" }, el("div", { class: "tabs", role: "tablist" }, ...Object.values(this.tabs)), this.side),
      el(
        "section",
        { class: "viewer", "aria-label": "Preview" },
        this.player.root,
        el(
          "div",
          { class: "transport" },
          el("button", { class: "ghost icon-only", title: "To the start (Home)", "aria-label": "To the start", onclick: () => this.player.seek(0) }, icon("start")),
          this.playButton,
          el("button", { class: "ghost icon-only", title: "To the end (End)", "aria-label": "To the end", onclick: () => this.player.seek(this.view?.duration ?? 0) }, icon("end")),
          this.clock,
          el("span", { class: "spacer" }),
          this.warnings,
        ),
      ),
      this.timeline.root,
      el("aside", { class: "chat-col" }, this.chat.root),
      el("div", { class: "drop-hint" }, "Drop to add to the project's media"),
    );

    document.addEventListener("keydown", this.onKey);
    window.addEventListener("dragover", this.onDragOver);
    window.addEventListener("dragleave", this.onDragLeave);
    window.addEventListener("drop", this.onDrop);
    this.unlisten = listen(
      id,
      (e) => this.event(e),
      () => void this.reload(),
    );
    void this.loadChat();
  }

  private readonly panelHost: PanelHost;

  private thumbUrl(mediaId: string): string {
    return `/api/projects/${this.id}/thumb/${encodeURIComponent(mediaId)}`;
  }

  destroy(): void {
    this.unlisten();
    this.player.destroy();
    document.removeEventListener("keydown", this.onKey);
    window.removeEventListener("dragover", this.onDragOver);
    window.removeEventListener("dragleave", this.onDragLeave);
    window.removeEventListener("drop", this.onDrop);
  }

  private fail(e: unknown): void {
    toast(e instanceof Error ? e.message : String(e), "error");
  }

  // ---------- keeping up with the engine ----------

  private event(e: HostEvent): void {
    if (e.type === "revision" || (e.type === "hello" && e.rev !== this.view?.rev)) void this.reload();
    else if (e.type === "chat") this.chat.add(e.entry);
    else if (e.type === "busy" || e.type === "hello") this.chat.setBusy(e.busy);
    else if (e.type === "job") this.jobChanged(e.job);
  }

  /** Load the latest revision (once at a time; asked again while loading, it loads once more after). */
  private reload(): Promise<void> {
    if (this.reloading) {
      this.again = true;
      return this.reloading;
    }
    this.reloading = (async () => {
      try {
        do {
          this.again = false;
          const view = await api.get<ProjectView>(`/api/projects/${this.id}`);
          if (this.view && view.rev === this.view.rev) continue;
          await this.show(view);
        } while (this.again);
      } catch (e) {
        this.fail(e);
      } finally {
        this.reloading = undefined;
      }
    })();
    return this.reloading;
  }

  private async show(view: ProjectView): Promise<void> {
    const first = !this.view;
    this.view = view;
    document.title = `${view.name} · Studio`;
    this.title.textContent = view.name;
    this.revPill.textContent = view.at === view.rev ? `rev ${view.rev}` : `rev ${view.rev} (= ${view.at})`;
    this.undoButton.disabled = !view.canUndo;
    this.redoButton.disabled = !view.canRedo;
    if (this.sel && !JSON.stringify(view.timeline.tracks).includes(`"id":${JSON.stringify(this.sel)}`)) this.sel = null;
    // the media urls change only when the media do
    const key = JSON.stringify(view.timeline.media);
    if (key !== this.mediaKey || first) {
      const r = await api.get<{ assets: Record<string, Asset>; warnings: string[] }>(`/api/projects/${this.id}/assets`);
      this.assets = r.assets;
      this.mediaKey = key;
    }
    this.timeline.update(view, this.sel);
    this.renderSide();
    await this.player.load(this.id, view.rev, view.timeline, this.assets, view.duration);
    if (first && !view.timeline.media.length) this.chat.focus();
  }

  private async loadChat(): Promise<void> {
    try {
      const r = await api.get<{ busy: boolean; entries: ChatEntry[] }>(`/api/projects/${this.id}/chat`);
      this.chat.setBusy(r.busy);
      this.chat.setEntries(r.entries);
    } catch (e) {
      this.fail(e);
    }
  }

  // ---------- panels ----------

  private showTab(t: Tab): void {
    this.tab = t;
    for (const [k, b] of Object.entries(this.tabs)) b.setAttribute("aria-selected", String(k === t));
    this.renderSide();
  }

  private renderSide(): void {
    const v = this.view;
    if (!v) return;
    this.tabs.plan.classList.toggle("has", !!v.storyboard);
    const body =
      this.tab === "media" ? mediaPanel(v, this.panelHost) : this.tab === "item" ? itemPanel(v, this.sel, this.panelHost) : this.tab === "history" ? historyPanel(v, this.panelHost) : planPanel(v, this.panelHost);
    this.side.replaceChildren(body);
  }

  private select(id: string | null): void {
    if (id === this.sel) return;
    this.sel = id;
    this.timeline.select(id);
    if (id) this.showTab("item");
    else if (this.tab === "item") this.renderSide();
  }

  // ---------- changes ----------

  /** Apply edits against the revision on screen; if the edit has moved on, nothing changes. */
  private apply(ops: Op[]): Promise<boolean> {
    if (!ops.length || !this.view) return Promise.resolve(false);
    return this.commit(api.post<CommitReply>(`/api/projects/${this.id}/ops`, { ops, rev: this.view.rev }));
  }

  private async commit(req: Promise<CommitReply>, done?: string): Promise<boolean> {
    try {
      const r = await req;
      const warnings = r.warnings.filter((w) => w.severity === "warning");
      if (warnings.length) toast(warnings[0]!.message);
      else if (done) toast(done);
      await this.reload();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        toast("The edit changed while you were working: here's the latest. Try again.", "error");
        await this.reload();
      } else {
        this.fail(e);
        this.renderSide(); // put back what a refused change left in the fields
      }
      return false;
    }
  }

  private undo(): Promise<boolean> {
    return this.commit(api.post<CommitReply>(`/api/projects/${this.id}/undo`));
  }
  private redo(): Promise<boolean> {
    return this.commit(api.post<CommitReply>(`/api/projects/${this.id}/redo`));
  }

  private async send(message: string, mode: Mode): Promise<void> {
    try {
      await api.post(`/api/projects/${this.id}/chat`, { message, mode });
    } catch (e) {
      this.fail(e);
      throw e;
    }
  }

  private async build(): Promise<void> {
    try {
      await api.post(`/api/projects/${this.id}/build`, {});
      this.chat.setMode("edit");
    } catch (e) {
      this.fail(e);
    }
  }

  // ---------- media ----------

  private async addFiles(): Promise<void> {
    try {
      const files = desktop ? await desktop.chooseFiles() : (await api.post<{ files: string[] }>("/api/choose-files", {})).files;
      if (!files.length) return;
      this.status.textContent = `adding ${files.length} file${files.length === 1 ? "" : "s"}…`;
      const r = await api.post<{ ok: boolean; text: string }>(`/api/projects/${this.id}/media`, { files });
      toast(r.text.split("\n")[0]!);
    } catch (e) {
      this.fail(e);
    } finally {
      this.status.textContent = "";
    }
  }

  private async drop(e: DragEvent): Promise<void> {
    this.root.classList.remove("dropping");
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    try {
      // the desktop shell knows where a dropped file is, so it's copied, not sent
      const paths = desktop ? files.map((f) => desktop!.pathFor(f)).filter(Boolean) : [];
      if (paths.length === files.length) {
        this.status.textContent = `adding ${files.length} file${files.length === 1 ? "" : "s"}…`;
        const r = await api.post<{ ok: boolean; text: string }>(`/api/projects/${this.id}/media`, { files: paths });
        toast(r.text.split("\n")[0]!);
      } else
        for (const [i, f] of files.entries()) {
          this.status.textContent = `adding ${f.name} (${i + 1} of ${files.length})…`;
          const r = await api.upload(this.id, f);
          toast(r.text.split("\n")[0]!);
        }
      this.showTab("media");
    } catch (err) {
      this.fail(err);
    } finally {
      this.status.textContent = "";
    }
  }

  // ---------- export ----------

  private async export(): Promise<void> {
    if (this.job && (this.job.state === "running" || this.job.state === "queued")) {
      if (confirm("Stop the export?")) await api.post(`/api/jobs/${this.job.id}/stop`).catch((e: unknown) => this.fail(e));
      return;
    }
    try {
      this.jobChanged(await api.post<Job>(`/api/projects/${this.id}/export`, {}));
    } catch (e) {
      this.fail(e);
    }
  }

  private jobChanged(job: Job): void {
    this.job = job;
    if (job.state === "queued") this.status.textContent = "export waiting…";
    else if (job.state === "running") this.status.textContent = job.total ? `exporting ${Math.round((job.done / job.total) * 100)}% (${job.done}/${job.total} frames)` : "exporting…";
    else {
      this.status.textContent = "";
      if (job.state === "done" && job.file) exported(this.id, job);
      else if (job.state === "failed") toast(`The export failed: ${job.error}`, "error");
      else if (job.state === "stopped") toast("Export stopped");
    }
  }

  // ---------- keys ----------

  private key(e: KeyboardEvent): void {
    if (typing(e) || document.querySelector(".lightbox, .dialog")) return;
    const mod = e.metaKey || e.ctrlKey;
    const say = (problem: string | undefined) => problem && toast(problem);
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      void (e.shiftKey ? this.redo() : this.undo());
    } else if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      void this.redo();
    } else if (mod) return;
    else if (e.key === " ") {
      e.preventDefault();
      this.player.toggle();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const dir = e.key === "ArrowLeft" ? -1 : 1;
      if (e.shiftKey) this.player.seek(this.player.time + dir);
      else this.player.step(dir);
    } else if (e.key === "Home") this.player.seek(0);
    else if (e.key === "End") this.player.seek(this.view?.duration ?? 0);
    else if (e.key === "Delete" || e.key === "Backspace") say(this.timeline.remove());
    else if (e.key === "s" || e.key === "S") say(this.timeline.split());
    else if (e.key === "=" || e.key === "+") this.timeline.zoomBy(1.5);
    else if (e.key === "-") this.timeline.zoomBy(1 / 1.5);
    else if (e.key === "Escape") this.select(null);
    else if (e.key === "/") {
      e.preventDefault();
      this.chat.focus();
    }
  }
}

/** The finished file: watch it here, or show it in the file browser. */
function exported(projectId: string, job: Job): void {
  const name = job.file!.split(/[\\/]/).pop()!;
  const src = `/api/projects/${projectId}/renders/${encodeURIComponent(name)}`;
  const close = () => box.remove();
  const box = el(
    "div",
    { class: "dialog-backdrop", onclick: (e: MouseEvent) => e.target === box && close() },
    el(
      "div",
      { class: "dialog", role: "dialog", "aria-label": "Export finished" },
      el("h2", {}, "Exported"),
      el("video", { src, controls: true, autoplay: true, class: "exported" }),
      el("p", { class: "muted" }, `${name} · ${job.total} frames in ${((job.ms ?? 0) / 1000).toFixed(1)}s`),
      job.warnings?.length ? el("p", { class: "muted small" }, `${job.warnings.length} warning(s): ${job.warnings.slice(0, 3).join("; ")}`) : null,
      el(
        "div",
        { class: "row end" },
        el(
          "button",
          { class: "ghost", onclick: () => void (desktop ? desktop.reveal(job.file!) : api.post("/api/reveal", { path: job.file })).catch((e: unknown) => toast(String(e), "error")) },
          icon("folder"),
          "Show in folder",
        ),
        el("button", { class: "primary", onclick: close }, "Done"),
      ),
    ),
  );
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      close();
      document.removeEventListener("keydown", key);
    }
  };
  document.addEventListener("keydown", key);
  document.body.append(box);
}
