// Studio's desktop shell (Electron): one window on the local engine.
//
// The engine runs as its own Node process (`studio app --json`), as in docs/ARCHITECTURE.md: the
// shell starts it, reads the address and sign-in link it prints, and shows that in a window. The page
// gets no Node access; the preload script offers it three things only (choose files, show a file in
// the folder, the path of a dropped file). Closing the window stops the engine.
"use strict";
const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");

const root = path.resolve(__dirname, "../../..");
const MEDIA = ["mp4", "m4v", "mov", "webm", "mkv", "avi", "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "mp3", "m4a", "aac", "wav", "ogg", "flac", "opus"];

let engine;
let origin;
let quitting = false;

/** Start the engine and wait for the line saying where it is. */
function startEngine() {
  // opened from the Finder, the PATH is bare: add the usual places for node and ffmpeg
  const PATH = [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(path.delimiter);
  const node = process.env.STUDIO_NODE || "node";
  const args = ["--disable-warning=ExperimentalWarning", "--import", path.join(root, "src/tsx-hooks.ts"), path.join(root, "src/cli.ts"), "app", "--no-open", "--json"];
  return new Promise((resolve, reject) => {
    engine = spawn(node, args, { cwd: root, env: { ...process.env, PATH, STUDIO_DESKTOP: "1" }, stdio: ["pipe", "pipe", "inherit"] });
    engine.once("error", (e) => reject(new Error(`couldn't start the engine with ${node}: ${e.message}. Install Node 24, or set STUDIO_NODE.`)));
    engine.once("exit", (code) => {
      if (!origin) reject(new Error(`the engine stopped before it started (exit ${code})`));
      else if (!quitting) {
        dialog.showErrorBox("Studio stopped", `The engine stopped unexpectedly (exit ${code}). Open Studio again.`);
        app.quit();
      }
    });
    readline.createInterface({ input: engine.stdout }).once("line", (line) => {
      try {
        const info = JSON.parse(line);
        origin = info.origin;
        resolve(info);
      } catch (e) {
        reject(new Error(`the engine said something unexpected: ${line.slice(0, 200)}`));
      }
    });
  });
}

function stopEngine() {
  quitting = true;
  if (!engine || engine.exitCode !== null) return;
  engine.stdin.end(); // the engine stops when its stdin closes
  setTimeout(() => engine.exitCode === null && engine.kill("SIGTERM"), 3000).unref();
}

/** Only our own page may use the shell's offers. */
const fromUs = (event) => {
  try {
    return new URL(event.senderFrame.url).origin === origin;
  } catch {
    return false;
  }
};

function createWindow(url) {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    title: "Studio",
    backgroundColor: "#111214",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  win.once("ready-to-show", () => win.show());
  // the window shows our engine only: links elsewhere open in the browser, nothing else opens here
  win.webContents.setWindowOpenHandler(({ url: to }) => {
    if (/^https?:\/\//.test(to) && new URL(to).origin !== origin) void shell.openExternal(to);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, to) => {
    if (new URL(to).origin !== origin) {
      e.preventDefault();
      if (/^https?:\/\//.test(to)) void shell.openExternal(to);
    }
  });
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  void win.loadURL(url);
  if (process.env.STUDIO_DESKTOP_CHECK) selfCheck(win, process.env.STUDIO_DESKTOP_CHECK);
  return win;
}

/**
 * STUDIO_DESKTOP_CHECK=out.png[,project]: open the project, report what the page can reach, save a
 * picture of the window and quit. For checking the shell without anyone at the screen.
 */
function selfCheck(win, spec) {
  const [out, project] = spec.split(",");
  win.webContents.once("did-finish-load", async () => {
    try {
      if (project) await win.webContents.executeJavaScript(`location.hash = "#/p/${project.replace(/[^a-z0-9-]/g, "")}"`);
      await new Promise((r) => setTimeout(r, 4000));
      const report = await win.webContents.executeJavaScript(
        `({ title: document.title, desktop: typeof window.studioDesktop === "object" ? Object.keys(window.studioDesktop) : null,
            node: typeof require !== "undefined" || typeof process !== "undefined",
            items: document.querySelectorAll(".tl-item").length, preview: !!document.querySelector("iframe.compositor") })`,
      );
      // how fast the preview plays: frames drawn in two seconds of playing
      report.playFps = await win.webContents.executeJavaScript(`(async () => {
        const s = document.querySelector("iframe.compositor").contentWindow.studio;
        const draw = s.renderFrame; let n = 0;
        s.renderFrame = (t) => { n++; return draw(t); };
        document.querySelector(".transport .play").click();
        await new Promise((r) => setTimeout(r, 2500));
        n = 0; await new Promise((r) => setTimeout(r, 2000));
        document.querySelector(".transport .play").click();
        s.renderFrame = draw;
        return n / 2;
      })()`);
      const image = await win.webContents.capturePage();
      require("node:fs").writeFileSync(out, image.toPNG());
      process.stdout.write(`desktop check: ${JSON.stringify(report)}\n`);
    } catch (e) {
      process.stdout.write(`desktop check failed: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 1;
    }
    app.quit();
  });
}

ipcMain.handle("studio:choose-files", async (event) => {
  if (!fromUs(event)) return [];
  const win = BrowserWindow.fromWebContents(event.sender);
  const r = await dialog.showOpenDialog(win, {
    title: "Add media",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "Video, pictures and sound", extensions: MEDIA }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle("studio:reveal", (event, file) => {
  if (fromUs(event) && typeof file === "string") shell.showItemInFolder(file);
});

// one Studio at a time: a second launch brings the first forward
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(async () => {
    app.setName("Studio");
    try {
      const { url } = await startEngine();
      createWindow(url);
    } catch (e) {
      dialog.showErrorBox("Studio couldn't start", e instanceof Error ? e.message : String(e));
      stopEngine();
      app.quit();
    }
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", stopEngine);
}
