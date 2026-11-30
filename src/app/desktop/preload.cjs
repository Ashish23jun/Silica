// What the desktop shell offers the page (see src/app/ui/api.ts, `desktop`): nothing else of Node or
// Electron is reachable from it.
"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("studioDesktop", {
  /** The system's file chooser; resolves to the chosen paths ([] if cancelled). */
  chooseFiles: () => ipcRenderer.invoke("studio:choose-files"),
  /** Show a file in Finder / Explorer. */
  reveal: (file) => ipcRenderer.invoke("studio:reveal", String(file)),
  /** Where a file dropped on the window is on disk. */
  pathFor: (file) => webUtils.getPathForFile(file),
});
