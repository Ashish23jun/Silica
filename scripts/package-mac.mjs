// Build dist/Studio.app: Electron's app shell with our source and production dependencies inside, and
// (if given) the ffmpeg to ship. Nothing is downloaded: it uses what `npm install` already put here.
//
//   node scripts/package-mac.mjs [--ffmpeg <dir with ffmpeg and ffprobe>, default vendor/ffmpeg] [--sign "Developer ID Application: …"]
//                                [--id com.example.studio] [--zip]
//
// Without --sign the app is signed ad hoc: it runs on this Mac, and on others only after the person
// right-clicks it and chooses Open. A Developer ID signature plus notarization (docs/PACKAGING.md) is
// what lets anyone open it with a double click.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const { values: opt } = parseArgs({
  options: { ffmpeg: { type: "string" }, sign: { type: "string" }, id: { type: "string", default: "app.studio.editor" }, zip: { type: "boolean", default: false }, out: { type: "string", default: path.join(root, "dist") } },
});
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { stdio: "inherit", ...o });
const say = (m) => process.stdout.write(`${m}\n`);

if (process.platform !== "darwin") throw new Error("this builds the Mac app, so it runs on a Mac");
const electronApp = path.join(root, "node_modules/electron/dist/Electron.app");
if (!fs.existsSync(electronApp)) throw new Error("Electron isn't installed: run npm install");

const out = path.resolve(opt.out);
const app = path.join(out, "Studio.app");
fs.rmSync(app, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// ---- 1. the shell: a copy of Electron's app, renamed ----
say("copying Electron…");
run("ditto", [electronApp, app]);
const contents = path.join(app, "Contents");
fs.renameSync(path.join(contents, "MacOS/Electron"), path.join(contents, "MacOS/Studio"));
const plist = path.join(contents, "Info.plist");
const setPlist = (key, value) => spawnSync("/usr/libexec/PlistBuddy", ["-c", `Set :${key} ${value}`, plist]);
const addPlist = (key, type, value) => spawnSync("/usr/libexec/PlistBuddy", ["-c", `Add :${key} ${type} ${value}`, plist]);
for (const [k, v] of [["CFBundleExecutable", "Studio"], ["CFBundleName", "Studio"], ["CFBundleDisplayName", "Studio"], ["CFBundleIdentifier", opt.id], ["CFBundleShortVersionString", pkg.version], ["CFBundleVersion", pkg.version]]) {
  if (setPlist(k, v).status !== 0) addPlist(k, "string", v);
}
// the app's own icon, if there is one (build/icon.icns); otherwise Electron's stays
const icon = path.join(root, "build/icon.icns");
if (fs.existsSync(icon)) fs.copyFileSync(icon, path.join(contents, "Resources/electron.icns"));
// no Electron-specific debugging switches in a shipped app
fs.rmSync(path.join(contents, "Resources/default_app.asar"), { force: true });

// ---- 2. our code and its production dependencies ----
say("copying the app…");
const resources = path.join(contents, "Resources");
const home = path.join(resources, "app");
fs.mkdirSync(home, { recursive: true });
for (const dir of ["src", "guides"]) fs.cpSync(path.join(root, dir), path.join(home, dir), { recursive: true, filter: (f) => !/\.(test|spec)\.ts$/.test(f) });
fs.writeFileSync(path.join(home, "package.json"), JSON.stringify({ name: "studio", productName: "Studio", version: pkg.version, type: "module", main: "src/app/desktop/main.cjs" }, null, 2));
// exactly the production dependency tree, from what's installed (Electron and the dev tools stay out)
const tree = execFileSync("npm", ["ls", "--omit=dev", "--all", "--parseable", "--long=false"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  .split("\n").map((l) => l.trim()).filter((l) => l && l !== root && l.startsWith(path.join(root, "node_modules")));
// optional platform packages (the editor's own binary, esbuild) are in the tree only when npm installed them for this Mac
const wanted = new Set(tree);
for (const dir of fs.readdirSync(path.join(root, "node_modules/@anthropic-ai"))) if (dir.startsWith("claude-agent-sdk-darwin")) wanted.add(path.join(root, "node_modules/@anthropic-ai", dir));
for (const dir of fs.readdirSync(path.join(root, "node_modules/@esbuild"))) if (dir.startsWith("darwin")) wanted.add(path.join(root, "node_modules/@esbuild", dir));
for (const from of wanted) {
  const rel = path.relative(root, from);
  fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
  fs.cpSync(from, path.join(home, rel), { recursive: true, filter: (f) => !f.includes(`${path.sep}node_modules${path.sep}`) || f === from || !path.relative(from, f).startsWith(`node_modules${path.sep}`) });
}
say(`  ${wanted.size} packages`);

// ---- 3. ffmpeg ----
// default: the LGPL build from scripts/build-ffmpeg-lgpl.sh, if it has been made
const ffmpegDir = opt.ffmpeg ?? (fs.existsSync(path.join(root, "vendor/ffmpeg/ffmpeg")) ? path.join(root, "vendor/ffmpeg") : undefined);
if (ffmpegDir) {
  const bin = path.join(resources, "bin");
  fs.mkdirSync(bin, { recursive: true });
  for (const name of ["ffmpeg", "ffprobe"]) {
    const from = path.join(path.resolve(ffmpegDir), name);
    if (!fs.existsSync(from)) throw new Error(`${from} isn't there`);
    fs.copyFileSync(from, path.join(bin, name));
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  // the LGPL asks that the licence and where to get the source travel with the program
  for (const name of ["LICENSE-ffmpeg.txt", "COPYING.LGPLv2.1"]) {
    const from = path.join(path.resolve(ffmpegDir), name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(bin, name));
    else say(`  warning: ${name} isn't next to the ffmpeg, so the app ships without it. If this ffmpeg is LGPL or GPL, the licence has to go with it`);
  }
  say(`  ffmpeg from ${ffmpegDir}`);
  const links = execFileSync("otool", ["-L", path.join(bin, "ffmpeg")], { encoding: "utf8" }).split("\n").slice(1).filter((l) => /\/(opt|usr\/local)\//.test(l));
  if (links.length) say(`  warning: ffmpeg needs libraries from outside the app, so it won't run on other Macs:\n${links.join("\n")}`);
} else say("  no ffmpeg to ship (run scripts/build-ffmpeg-lgpl.sh, or give --ffmpeg): the app will use ffmpeg from the Mac it runs on (Homebrew), if there is one");

// ---- 4. sign ----
const identity = opt.sign ?? "-";
say(`signing (${identity === "-" ? "ad hoc" : identity})…`);
const entitlements = path.join(out, "entitlements.plist");
fs.writeFileSync(entitlements, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.security.cs.allow-jit</key><true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
  <key>com.apple.security.cs.disable-library-validation</key><true/>
</dict></plist>
`);
const sign = (file) => run("codesign", ["--force", "--sign", identity, "--options", "runtime", "--entitlements", entitlements, ...(identity === "-" ? [] : ["--timestamp"]), file]);
// every program and library of ours first (they're not inside a bundle codesign would find), then Electron's own parts, then the app
const machO = execFileSync("find", [home, path.join(resources, "bin")].filter(fs.existsSync).concat(["-type", "f", "(", "-perm", "-u+x", "-o", "-name", "*.node", "-o", "-name", "*.dylib", ")"]), { encoding: "utf8" })
  .split("\n").filter(Boolean).filter((f) => /Mach-O/.test(spawnSync("file", ["-b", f], { encoding: "utf8" }).stdout));
for (const f of machO) sign(f);
say(`  ${machO.length} programs and libraries`);
run("codesign", ["--force", "--deep", "--sign", identity, "--options", "runtime", "--entitlements", entitlements, ...(identity === "-" ? [] : ["--timestamp"]), app]);
run("codesign", ["--verify", "--deep", "--strict", app]);
fs.rmSync(entitlements);

const size = execFileSync("du", ["-sh", app], { encoding: "utf8" }).split("\t")[0];
say(`\nbuilt ${app} (${size})`);
if (opt.zip) {
  const zip = path.join(out, `Studio-${pkg.version}-${os.arch()}.zip`);
  fs.rmSync(zip, { force: true });
  run("ditto", ["-c", "-k", "--keepParent", app, zip]);
  say(`zipped ${zip}`);
}
