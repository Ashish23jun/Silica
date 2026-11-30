# Packaging the Mac app (private beta)

```bash
node scripts/package-mac.mjs                      # dist/Studio.app, signed ad hoc
scripts/build-ffmpeg-lgpl.sh                     # once: the LGPL ffmpeg, into vendor/
node scripts/package-mac.mjs --zip                # and dist/Studio-<version>-arm64.zip to send to testers
node scripts/package-mac.mjs --sign "Developer ID Application: Your Name (TEAMID)"
```

The packaging script downloads nothing (`build-ffmpeg-lgpl.sh` fetches the ffmpeg source, once). It copies Electron's app, renames it, puts our source, the guides and the
production dependencies in `Contents/Resources/app`, optionally an ffmpeg in `Contents/Resources/bin`,
and signs every program inside, then the app. About 730 MB (the editor's own binary is 366 MB of it).

## What runs where

| | From source | Packaged |
|---|---|---|
| Engine | `node` on the machine | Electron's own Node (`ELECTRON_RUN_AS_NODE`), nothing to install |
| Frames | Google Chrome | Electron's Chromium, in a hidden helper window (`src/render/electron-host.cjs`); Chrome is used if `STUDIO_CHROME` is set |
| Colours | `--force-color-profile=srgb` | the same, on the helper's command line: frames match Chrome's (checked: identical pixels on a test frame) |
| ffmpeg | the one on the PATH | `Resources/bin/ffmpeg` (the LGPL build below), else Homebrew's |
| H.264 | x264 if the ffmpeg has it | VideoToolbox (Apple's encoder) when the ffmpeg has no x264: `--encoder auto` |
| Claude | `ANTHROPIC_API_KEY`, or `claude` signed in | the user's own key from Settings, kept encrypted (Electron `safeStorage`, the Mac's keychain) and given to the engine at launch |

Each drawing helper gets its own temporary profile folder, so the open app and an export's four workers
don't fight over one (the first packaged run failed exactly that way; `test/beta.test.ts` covers it).

## Before it can go to other people

1. ~~ffmpeg with no GPL parts~~ **Done.** `scripts/build-ffmpeg-lgpl.sh` builds FFmpeg 8.0.1 from
   ffmpeg.org (the tarball's SHA-256 is pinned in the script) with `--disable-gpl --disable-nonfree
   --disable-autodetect`: LGPL 2.1+, static, linked only against macOS's own libraries, no x264 or x265
   (the script fails if either gets in). Output: `vendor/ffmpeg/` (git-ignored, 43 MB for both
   programs); `package-mac.mjs` ships it by default, with the licence and the source's address in
   `Resources/bin/`, as the LGPL asks. Exports use VideoToolbox (checked: a 6 s clip at 960×540, 41 dB
   against x264's picture and a third smaller). The whole test suite passes with the engine on this
   build (`STUDIO_FFMPEG=vendor/ffmpeg/ffmpeg STUDIO_FFPROBE=vendor/ffmpeg/ffprobe npm test`; the tests
   still make their sample videos with Homebrew's x264).
   What this ffmpeg can't do, from leaving out the GPL and third-party libraries: decode AV1 in
   software (it uses the Mac's hardware where there is some: M3 and later), and write MP3, Opus or
   WebM; none of which Studio needs today. Everything the editor reads (H.264, HEVC, ProRes, VP9, AAC,
   MP3, Opus, FLAC, PNG, JPEG, GIF, WebP) decodes. Only the signature of the tarball wasn't checked
   (no `gpg` here); the SHA-256 is of the file that came from ffmpeg.org over https.
2. **A Developer ID.** Without one the app is signed ad hoc and other Macs will say it "can't be
   opened": testers must right-click, Open. With an Apple Developer account (99 USD a year) sign with
   `--sign "Developer ID Application: …"`, then notarize and staple:
   ```bash
   ditto -c -k --keepParent dist/Studio.app dist/Studio.zip
   xcrun notarytool submit dist/Studio.zip --apple-id <id> --team-id <team> --keychain-profile studio --wait
   xcrun stapler staple dist/Studio.app
   ```
3. **Other Macs and real footage.** So far tested on one Apple-silicon Mac, with one project. Needs: an
   Intel Mac (the script builds for the machine it runs on, so an Intel build is a second run there), a Mac
   without Homebrew or Chrome, phone footage (HEVC, variable frame rate, rotated), long recordings, and a
   16 GB machine exporting 4K.
4. **The key's costs.** Each message to the editor costs real money on the tester's account ($0.10–0.30
   so far). Settings has no spending limit yet; the engine takes one already (`maxBudgetUsd`).
5. **Product basics:** an icon (`build/icon.icns` is used if present), first-run guidance, crash
   reports, auto-update, a privacy note (nothing leaves the Mac except what the editor sends to
   Anthropic: frames and text from the project), terms, and a legal read of the clean-room approach.

## Checked

- The packaged app starts with a bare PATH (as from the Finder): window titled with the project, no Node
  in the page, the timeline and preview drawn, playback at 60 fps.
- An export from inside the package, on its own Node and Chromium, with the app open: 180 frames,
  4 workers, 7 s.
- Frames from Electron's Chromium against Chrome's: identical on one test frame, 46 dB on another
  (video decode and text edges); colours exact for flat fills at scales 0.5, 1 and 2.
