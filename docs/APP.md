# The app (phase 8)

Studio as something you use: a project list, and an editing screen with the live preview, the
timeline, side panels and a chat with the editor.

![The editing screen](phase8-app.png)

```bash
bin/studio app                 # starts the engine and opens the app in your browser
npm run desktop                # the same, in its own window
```

`studio app` prints a link holding this launch's sign-in and opens it. `--port N` picks the port,
`--no-open` only prints the link, `--dev` rebuilds the page on every load (for working on it).
Projects come from `$STUDIO_HOME` (or `~/Movies/Studio`), as for every other command.

## How it fits together

```
 window (browser or Electron) ── HTTP + server-sent events on 127.0.0.1 ──  engine (Node)
   project list                                                        src/app/server.ts
   preview  = the compositor page, in a frame                          src/app/engine.ts
   timeline, panels, chat                                                projects, chat, jobs
```

- **One engine process** (`src/app/server.ts` over `src/app/engine.ts`). The page is a thin client:
  every change goes to the engine as a batch of edits, the engine checks and applies it as a
  revision, and the page redraws from the latest revision. There's nothing to merge and one truth.
- **Live updates.** Each open project has an event stream: new revisions, chat entries, the editor
  being busy, and export progress. Revisions are noticed by watching the project's history folder,
  so a change from anywhere shows up at once (the editor, `studio edit` in a terminal, another
  window).
- **The preview is the export's compositor** (`src/compositor/page.ts`), loaded in a frame and scaled
  to fit. Video frames come from the engine exactly as for export, decoded at the size they're shown
  (`load(..., { pixelRatio })`). Playing draws the frame for the current time as fast as the page
  can and skips frames it can't keep up with, so it stays in time; the clock is the sound when there
  is any. The sound is the edit's mix at that revision, made with the export's mix graph and loudness
  and cached per revision (`src/app/preview.ts`). What you see is what export makes.
- **Chat** goes to the same editor as `studio chat` (`AgentSession`), one message at a time per
  project, carrying on the project's conversation. Each step it takes is kept in `chat.jsonl` in the
  project with the frames it looked at (in `.cache/chat/`), so the chat shows what the editor saw. In
  Plan mode it can only look and write the storyboard; the Plan tab shows the storyboard with
  "Approve and build".
- **Jobs.** An export runs as a job, one heavy job at a time, with progress on the stream, and can be
  stopped. The finished file plays in the app and can be shown in its folder.

## The editing screen

| Part | What it does |
|---|---|
| Top bar | the project, the revision on screen, undo and redo, job progress, Export |
| Preview | the edit at the playhead; click to play or pause |
| Timeline | tracks (the top row draws on top) with hide and mute; drag items to move them in time or to another track, drag their edges to trim; edges snap to other items, the playhead and the start; Split and Delete; zoom with the slider or ⌘ + scroll |
| Media | the project's media with thumbnails; "Add files" (the system chooser), or drop files on the window; + puts one in the edit at the playhead, on a track of its kind |
| Item | the selected item's settings (times, text and its look, a graphic's props as JSON, transform, volume or gain) |
| History | every revision, who made it (you, the editor, the CLI) and what changed; go back to any |
| Plan | the storyboard from Plan mode, to approve and build |
| Chat | Edit or Plan mode, the editor's steps and frames, its reply and what it cost; Stop; New conversation |

Keys: space plays, ← / → step a frame (with shift, a second), Home / End, S splits the selected
item at the playhead, ⌫ deletes it, ⌘Z / ⇧⌘Z undo and redo, + / − zoom, / goes to the chat, Esc
clears the selection.

Times from the timeline land on whole frames. An edit that's refused (an overlap, an end before its
start) comes back with the engine's reason and nothing changes. Edits are sent with the revision they
were made on; if the project moved on in between (say, the editor changed it), they're refused and
the screen shows the latest.

**Undo and redo** are revisions too ("back to revision N"), so nothing is lost: undo steps back
through the states you've seen, redo goes forward again until you make a new change.

## Safety

The engine can read and copy files on this machine, so only this app may talk to it:

- It listens on `127.0.0.1` only, on a fresh port each launch unless you pick one.
- **A sign-in token per launch.** The link `studio app` opens carries it once; the engine swaps it
  for a cookie (HttpOnly, SameSite=Strict, named for the port) and drops it from the address.
  Scripts can send `Authorization: Bearer <token>`. Media and frame addresses need it too.
- **Host check.** The Host header must be `127.0.0.1:<port>` or `localhost:<port>`, so a web page
  on another name that points at this machine (DNS rebinding) is turned away.
- **Changes only as JSON from this app.** POSTs must be JSON (or a file upload as
  `application/octet-stream`), which another site's page can't send without asking first, and their
  Origin, if any, must be this server's.
- The page's content security policy allows loading from this server only. Media is served by token
  from an allow-list of the files the timeline names, never by path. "Show in folder" only shows
  files inside the project library.
- The desktop shell gives the page no Node access: three calls through the preload script (choose
  files, show a file in its folder, the path of a dropped file), checked to come from the engine's
  page. Links elsewhere open in the browser, and permission requests (camera and so on) are refused.

## The desktop shell

`src/app/desktop/main.cjs` (Electron) starts the engine as its own Node process
(`studio app --json`), reads where it is, and opens one window on it. Closing the window stops the
engine. It finds `node` and `ffmpeg` in the usual Homebrew places when opened from the Finder;
`STUDIO_NODE` picks another Node.

Electron 45 is a dev dependency (about 260 MB in `node_modules`). `studio app` gives the same app in
the browser.

**Self-check:** `STUDIO_DESKTOP_CHECK=out.png,<project> npm run desktop` opens the project, prints what
the page can reach and how fast the preview plays, saves a picture of the window and quits. First run:
`{"desktop":["chooseFiles","reveal","pathFor"],"node":false,"items":6,"preview":true,"playFps":60}`:
the three offers and no Node in the page, the timeline and preview drawn, and playback drawing 60
frames a second (the display's rate) with full-HD video; the engine stopped when the window closed.

## API

All JSON, all under the sign-in. `:id` is the project's folder name without `.studio`.

| | |
|---|---|
| `GET /api/projects`, `POST /api/projects {name, width, height, fps}` | list, create |
| `GET /api/projects/:id` | name, revision, timeline, length, history, undo/redo, storyboard |
| `GET /api/projects/:id/events` | the event stream |
| `POST …/ops {ops, rev}` | apply edits (409 if `rev` isn't the latest, 422 with the problems if refused) |
| `POST …/undo`, `…/redo`, `…/restore {rev}` | |
| `GET …/assets`, `GET /p/:id/frame/…`, `GET /p/:id/media/…` | what the preview loads |
| `GET …/audio?rev=N` | the mixed sound (204 if silent); `GET …/thumb/:media` |
| `POST …/media {files}`, `POST …/upload?name=` | add files by path, or by their bytes |
| `GET …/chat`, `POST …/chat {message, mode}`, `…/chat/stop`, `…/chat/new`, `…/build` | the editor |
| `POST …/export {scale}`, `GET /api/jobs`, `POST /api/jobs/:job/stop`, `GET …/renders/:file` | export |

## First run

On the phase 7 test project: the project list; the editing screen with the preview, three tracks
and thumbnails; play (the lower third arriving over the video, in time with the sound); drag the
counter later (revision 7), ⌘Z and ⇧⌘Z; a change made with `studio edit` in a terminal appearing in
the open window within a second; split the clip at the playhead; trim the bar chart by its edge; a
refused end time explained in a toast; and an export from the app (546 frames in 42 s, with live
progress, then played in the app).

Then one message to the editor in the chat: "Replace the plain text 'Live from the CLI' with a
chapter title that says 'The results', timed so it ends just as the bar chart starts." It looked at
the templates, read the graphics guide, made the change (revision 13, 12.1–14.6 s, ending on the
frame where the chart starts), checked it, looked at four frames, which the chat shows, and
answered. 6 turns, $0.20. It also pointed out that times from the timeline's drags sat a hair
between frames (they were rounded to 4 decimals); they're now on whole frames.

Drawing speed: a full-HD frame with video takes about 16 ms in the preview, and in the desktop window
playback draws 60 frames a second. (A browser in a hidden window slows animation to about one frame a
second; that isn't the app.)

## Settings and your own key

The gear (on the project list and in the editor) opens Settings: your Anthropic API key. The editor
runs on your account, so its cost is billed to you and nothing passes through us. The key is checked
with Anthropic when saved, held in the engine's memory, and (desktop) kept encrypted with the Mac's
keychain-backed `safeStorage` and handed to the engine at the next launch. The project list says so
when there's no key; everything but the chat works without one.

## Tests

`test/app.test.ts`: undo and redo over history; where added media goes (and that it lands on
frames); the server's sign-in, host check, and JSON-only changes; projects; edits against a
revision, conflicts and refusals; undo and redo through the API; live updates for a change made by
another process; chat with a stand-in for Claude (events in order, the log, the frames kept, one
message at a time, stop, new conversation); media (adding, thumbnails, exact frames, the mixed sound,
a dropped file); an export job with progress; and the page in Chrome: open a project, see the
timeline and the preview, drag a clip, undo with the keyboard, play.

## Not yet

- Auto-update, an icon, and a Developer ID signature with notarization. The app is packaged
  (`node scripts/package-mac.mjs`, see PACKAGING.md) with Node and Chromium inside; the ffmpeg to ship
  is still to be chosen.
- Waveforms on sound items; thumbnails along clips are one still repeated.
- Editing inside nests from the timeline (they move and trim as one block).
- Keyboard focus on timeline items (the timeline is mouse-first; every action also has a key or a
  panel field).
- Settings beyond the API key (model, effort, spending limit per message); the engine takes them already.
