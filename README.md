# Studio engine

Our own AI video-editing engine. The edit lives in one readable file, `timeline.tsx`, that a person or
an agent can edit; the engine checks every change and keeps each one as a revision. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the whole design and the build order.

**Done so far:**
- **Phase 1:** the timeline format, parser, printer, checks, structured edits, projects with history
  and undo, and the `studio` command.
- **Phase 2:** our compositor draws any moment as a PNG (`studio frame`), frame-exact for video.
- **Phase 3:** `studio export` renders the whole edit to mp4 with several Chrome workers in parallel,
  mixes the sound, and normalises loudness. 1080p exports at about real time with 4 workers.
- **Phase 4:** the editor agent. `studio chat` hands a request to Claude (through the Claude Agent
  SDK), which edits the timeline with our tools, checks it, looks at the frames it drew, and fixes
  what's wrong before it answers.
- **Phase 5:** the plan step. `studio plan` has the editor look at the footage and write a storyboard
  (beats, shots, cues) without touching the timeline; `studio build` approves it and has the editor
  build it, linking each shot to the items that make it. The editor reads our own craft guides
  (`guides/`) through a `docs` tool when it needs them.
- **Phase 6:** media. Adding footage with its facts; shot changes, quiet stretches and loudness;
  media cards that remember what's in each file; speech to words with whisper.cpp (or subtitles);
  captions placed through the cuts; and stock footage from Pexels and Pixabay. All as editor tools
  and `studio` commands.
- **Phase 7:** graphics. Our motion library (easing, springs, keyframes) and 17 motion templates
  (titles, lower thirds, kinetic text, counters, charts, callouts), drawn frame-exact as pure
  functions of time; `studio graphics list|preview`, and editor tools to preview and add them.
- **Phase 8:** the app. `studio app` starts a local engine (127.0.0.1, a sign-in token per launch)
  and opens the editing screen: a live preview drawn by the export's own compositor with the mixed
  sound, a timeline to move, trim and split on, media, item settings, history with undo and redo,
  the storyboard, export with progress, and a chat with the editor that shows each step and the
  frames it looked at. Changes from anywhere (the editor, the CLI) show up live. `npm run desktop`
  opens it in its own window (Electron).

See [docs/RENDERING.md](docs/RENDERING.md), [docs/AGENT.md](docs/AGENT.md),
[docs/MEDIA.md](docs/MEDIA.md), [docs/GRAPHICS.md](docs/GRAPHICS.md) and [docs/APP.md](docs/APP.md).
Next is phase 9: the cloud (accounts, an AI proxy, billing).

Needs Node 24+, Google Chrome (for drawing frames) and ffmpeg (for video frames, sound and export).
`studio chat` also needs Claude: `ANTHROPIC_API_KEY`, or a sign-in with the `claude` command.
Transcription needs whisper.cpp and a model (`studio setup speech`); stock needs `PEXELS_API_KEY` or
`PIXABAY_API_KEY`. Both are optional.
TypeScript runs directly, so there is no build step.

```bash
npm install
npm run check          # typecheck + tests
bin/studio --help
bin/studio app         # the app, in your browser
npm run desktop        # the app in its own window
node scripts/package-mac.mjs   # dist/Studio.app for a private beta (docs/PACKAGING.md)
```

## Try it

```bash
export STUDIO_HOME=/tmp/studio-try
bin/studio project create "Launch Teaser" --fps 25
bin/studio source apply launch-teaser examples/launch-teaser.tsx
echo '[{"op":"update","id":"t1","set":{"content":"Launch week"}}]' | bin/studio edit launch-teaser -
bin/studio history launch-teaser
bin/studio undo launch-teaser
bin/studio frame launch-teaser 1 2.5 --scale 0.5   # PNGs in the project's renders/ folder
bin/studio export launch-teaser                     # renders/r<rev>.mp4
```

`studio export` takes `--out file.mp4`, `--scale 0.5` for a quick preview, `--from` / `--to` for part
of the edit, `--workers N`, `--crf 18` and `--loudness -14` (or `off`).

`studio frame` takes seconds (`1.5`), clock times (`0:01.5`) or frame numbers (`f45`), and `-o` for
a file or folder. Missing media, graphics that aren't drawn yet and times past the end come back as
warnings; the frame is still drawn.

Or ask the editor (copy footage into the project's `media/` folder first):

```bash
bin/studio chat launch-teaser "Make the title bigger and end it a second later"
bin/studio chat launch-teaser          # a conversation in the terminal; it carries on next time
bin/studio chat launch-teaser --new "Start over: ..."   # a fresh conversation
bin/studio plan launch-teaser "A 15 s teaser for the launch, portrait"   # plan only
bin/studio storyboard launch-teaser                     # read the plan
bin/studio build launch-teaser                          # approve it and build
```

Or edit `$STUDIO_HOME/launch-teaser.studio/timeline.tsx` by hand, then
`bin/studio source check launch-teaser` and `bin/studio source apply launch-teaser`.

## The format

```tsx
<Timeline fps={25} width={1920} height={1080} background="#101010">
  <Media id="m1" kind="video" file="media/intro.mp4" duration={12} />
  <Track id="video">
    <Clip id="c1" media="m1" start={0} end={4} />
  </Track>
  <Track id="titles">
    <Text id="t1" start={0.5} end={3} size={96} color="white">Launch day</Text>
  </Track>
</Timeline>
```

- Elements: `Timeline`, `Media`, `Track`, and items `Clip`, `Text`, `Graphic`, `Audio`, `Nest`.
- Times are seconds. Inside a `Nest`, times count from the nest's start.
- Values must be plain: numbers, strings, booleans, arrays, objects. No code ever runs.
- Later tracks draw on top. Items on one track may touch but not overlap.
- Every id is unique across the timeline.

## Edits (`studio edit`)

A JSON array of ops, applied all or nothing:
`add`, `update` (`set` / `unset`, or id `"timeline"`), `remove`, `move` (`start` / `track`),
`addTrack`, `removeTrack` (`force` to drop its items), `addMedia`, `removeMedia`.
Ids are made up for you when you leave them out, and reported back.

## Layout

```
src/timeline/   model (Zod schemas), parse, print, validate, lint (house rules), ops, diff
src/project/    projects on disk, revisions, undo, locking
src/compositor/ the page that draws frames, running in Chrome
src/media/      ffmpeg and ffprobe, exact video frame decoding, analysis, media cards, transcripts,
                captions, stock
src/render/     local media server, the Chrome driver, export and the sound mix
src/agent/      the editor: its tools (timeline and media), its instructions, the guides loader,
                and the Agent SDK loop
src/storyboard/ the plan: schema, checks, versions, approval
src/app/        the app: the engine (projects, chat, jobs), its local server, the page (ui/), and the
                desktop shell (desktop/)
guides/         our craft guides, read by the editor on demand
src/cli.ts      the studio command
test/           unit tests, a 500-timeline random round trip, frame-exact render and export tests,
                sound placement and loudness checks, house rules, the agent's tools (directly and
                over MCP), media analysis, transcripts, captions and stock (offline), CLI tests
```
