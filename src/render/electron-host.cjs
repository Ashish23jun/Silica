// A window with nothing in it, for drawing frames with Electron's own Chromium when Google Chrome
// isn't installed (the packaged app). Playwright drives it; see launchElectron in renderer.ts.
"use strict";
const { app, BrowserWindow } = require("electron");

if (app.dock) app.dock.hide(); // a helper, not an app in the Dock
// (the Chromium switches that matter, such as the colour profile, come on the command line: see
// launchElectron in renderer.ts)

app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    width: 640,
    height: 360,
    paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  void win.loadURL("about:blank");
});
app.on("window-all-closed", () => app.quit());
