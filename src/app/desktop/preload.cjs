// What the desktop shell offers the page (see src/app/ui/api.ts, `desktop`): nothing else of Node or
// Electron is reachable from it.
"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("studioDesktop", {
  /** The system's file chooser; resolves to the chosen paths ([] if cancelled). */
  chooseFiles: () => ipcRenderer.invoke("studio:choose-files"),
  /** Show a file in Finder / Explorer. */
  reveal: (file) => ipcRenderer.invoke("studio:reveal", String(file)),
  /** Keep the API key (encrypted, in this Mac's keychain-backed store) so it's there at the next launch; "" forgets it. */
  rememberKey: (key) => ipcRenderer.invoke("studio:remember-key", String(key)),
  /** Where a file dropped on the window is on disk. */
  pathFor: (file) => webUtils.getPathForFile(file),
});
