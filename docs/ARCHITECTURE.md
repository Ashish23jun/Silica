# Studio Engine — Architecture (v1 design)

An AI video-editing agent: the user describes what they want, an LLM plans the video, edits a
timeline by calling tools, checks its own work, and the engine renders it to video.

We follow the same proven **techniques** as the leading products in this space (timeline as code,
plan-before-edit, an agent that looks at its own output, headless-browser rendering into ffmpeg).
Those are ideas and patterns. **All code, prompts, guides, templates and schemas are written by us**
(see §11).

Working name "Studio" throughout — rename freely.

---

## 1. Timeline as code: the source of truth

The whole edit lives in one file per project, **`timeline.tsx`**: a JSX-style document that
describes every track and item. LLMs are very good at reading and editing code, so describing the
edit as code plays to the model's strengths.

```tsx
// timeline.tsx (illustrative — our own format)
<Timeline fps={30} size="1080x1920">
  <Track name="video">
    <Clip id="c1" src="interview.mp4" start={0} end={6.2} in={12.4} />
    <Clip id="c2" src="broll-city.mp4" start={6.2} end={9} transform={{ scale: 1.1 }} />
  </Track>
  <Track name="titles">
    <Graphic id="t1" template="hook-title" start={0} end={2.5} props={{ text: "Why we built this" }} />
  </Track>
  <Track name="music">
    <Audio id="m1" src="bed.m4a" start={0} end={9} gain={-18} />
  </Track>
</Timeline>
```

- The file is **parsed and validated** (our parser + Zod) into an in-memory model. Nothing invalid
  is ever applied; errors come back to the agent with line numbers and a suggested fix.
- Every applied change saves a **revision** (history + undo + "what changed").
- The agent can edit two ways: structured ops through `edit_timeline` (add / update / remove / move),
  or rewriting a section of `timeline.tsx` and applying it. Both go through the same validator.
- **Times are seconds**, ids are **stable** across turns, and the same timeline always renders the
  same video (determinism).

### In-memory model (first cut)

```ts
type Timeline = { version: 1; fps: number; size: { w: number; h: number }; tracks: Track[]; media: MediaRef[] };
type Track = { id: string; name: string; items: Item[] };
type Item =
  | { kind: "clip";    id: string; mediaId: string; start: number; end: number; in: number; transform?: Transform; effects?: Effect[] }
  | { kind: "text";    id: string; start: number; end: number; content: string; style: TextStyle; transform?: Transform }
  | { kind: "graphic"; id: string; start: number; end: number; template: string; props: Record<string, unknown> }
  | { kind: "audio";   id: string; mediaId: string; start: number; end: number; in: number; gain?: number }
  | { kind: "nest";    id: string; start: number; end: number; items: Item[] };   // group that moves as one
```

---

## 2. The agent: plan, edit, look, fix

```mermaid
flowchart LR
  U[User brief + footage] --> P[Plan: storyboard]
  P --> E[Edit: tools change timeline.tsx]
  E --> L[Look: render frames, lint, measure sound]
  L -->|problems| E
  L -->|clean| D[Reply + preview]
```

- **Model:** Claude through the **Claude Agent SDK**. Best model for planning ("director"), a cheaper
  one for quick edits. Prompt caching on; a turn cap per run.
- **Plan before editing.** A `storyboard` step turns the brief and footage into beats → shots → cues
  (moments timed to the frame) before the timeline is touched. Edits then follow the plan.
- **Tools are the only way to change anything.** No shell, no free file writes. Each tool has a Zod
  input schema and does one job.
- **The agent checks its own work.** `render_frame` / `look` return stills, `verify_timeline` lints
  (overlaps, gaps, missing media, our house rules), and sound tools report loudness. The agent fixes
  what it finds. This loop is what makes output good.
- **A permission gate** stops runaway behaviour: e.g. limit repeated checking rounds, confirm costly
  actions (full export, paid API calls).
- **Subagents:** a **sourcer** (finds and fetches media) and a **motion designer** (builds graphics),
  each with a scoped tool set. Depth 1, a few at a time.

---

## 3. Craft guides the agent reads on demand

Instead of one giant system prompt, the agent gets a short core prompt plus a `docs` tool that
returns **our own** topic guides when it needs them. Topics we'll write:

| Guide | Covers |
|---|---|
| `rulebook` | our house rules: hooks, pacing, shot choice, typography, colour, sound, delivery |
| `direction` | find the idea, feeling and arc before planning |
| `storyboard` | how to plan beats, shots and cues |
| `editing` | jump cuts, reframing, beat cuts, speed ramps, layouts, keying |
| `captions` | word-timed captions and caption styles |
| `sound` | roles, ducking, loudness targets, music beds |
| `graphics` | using and writing graphic templates |
| `motion` | easing, springs, stagger, motion blur |
| `effects` / `finishes` | layer effects and high-end looks |
| `export` | formats, transparency, hand-off |

Long guides come back as a section list first; the agent asks for the sections it needs.

---

## 4. Tools (our catalogue)

| Group | Tools (first set) |
|---|---|
| Docs | `docs` |
| Project | `create_project`, `list_projects`, `print_timeline`, `timeline_history`, `undo_timeline` |
| Timeline | `edit_timeline`, `show_item`, `verify_timeline` |
| Storyboard | `storyboard_read`, `storyboard_write` |
| Media | `add_media`, `list_media`, `probe_media`, `media_card` (describe a picture once, cache it) |
| Sourcing | `search_media`, `fetch_media` |
| Analysis | `transcribe_media`, `search_transcript`, `detect_scenes`, `detect_silence`, `music_beats`, `faces` |
| Captions | `caption_edit` |
| Graphics | `list_graphics`, `add_graphic`, `check_graphic` |
| Sound | `add_music`, `add_sfx`, `mix_levels`, `measure_loudness` |
| Render | `grab_frame`, `look`, `filmstrip`, `preview_video`, `export_video` |

- Served as an **in-process MCP server** for our agent, and over **stdio** (`studio mcp`) so Claude
  Desktop, Claude Code and Cursor can drive the same tools.
- Results are compact and model-friendly (ids + short summaries; images for frames).

---

## 5. Rendering: our compositor in headless Chrome, piped into ffmpeg

```mermaid
flowchart LR
  TL[(timeline)] --> PG[Render page: our React compositor]
  PG -->|renderFrame t + screenshot| W1[Worker 1]
  PG --> W2[Worker 2]
  PG --> WN[Worker N]
  W1 & W2 & WN -->|frames| FF[ffmpeg encode per segment]
  FF --> CAT[concat segments]
  AM[Audio mix + loudness normalise] --> MUX[mux]
  CAT --> MUX --> OUT[mp4 / mov / webm / gif / png]
```

- **Compositor:** our own React + Canvas/WebGL page exposing `window.studio.renderFrame(t)`. It draws
  every item active at time `t` (clips via video frames, text, graphics, effects, 3D with three.js).
- **Driver:** Playwright with Chrome for Testing. For each frame: call `renderFrame(t)`, wait for it
  to settle, screenshot.
- **Parallel workers:** 1–8 browsers depending on free memory and cores; each renders a contiguous
  block of frames, encoded as its own segment, then concatenated.
- **Audio:** mixed separately with ffmpeg (roles, ducking, gain), loudness-normalised, then muxed.
- **Preview vs export:** same compositor. Preview is 720p and capped fps, cached per revision; export
  is full quality.
- The **same compositor runs live in the app** for the preview player — one renderer, two uses.

---

## 6. Graphics and motion

- **Templates are React components** (`.tsx`): titles, lower thirds, counters, charts, callouts,
  maps. Each declares its props, default length and what it draws. A registry lists them for the
  `list_graphics` tool.
- **Our motion library** (`@studio/motion`): keyframes, easing curves, springs, stagger, noise and
  motion blur, used by every template and by graphics the agent writes.
- **The agent can write its own graphic** as a small component when no template fits; it is checked
  (`check_graphic`) in a sandbox before use.

---

## 7. Media analysis (local first)

| Capability | How |
|---|---|
| Speech → words | whisper.cpp locally (models downloaded on first use); Deepgram / OpenAI optional with keys |
| Faces | macOS Vision through a small Swift helper; a cross-platform model later |
| Cut-outs / matting | ONNX models (e.g. background matting) via onnxruntime |
| Scenes, silence, loudness, beats | ffmpeg filters + our analysis |
| Media cards | describe each picture once (contents, text, style), cache by file hash |

Every external service sits behind a small adapter so it can be swapped or moved behind our cloud.

---

## 8. Process and product shape

```mermaid
flowchart TB
  subgraph Desktop["Desktop app (Electron)"]
    UI[UI: timeline, preview, chat]
  end
  UI -->|HTTP + SSE on 127.0.0.1, per-launch token| ENG[Local engine server]
  ENG --> TOOLS[Tools / MCP]
  ENG --> JOBS[Job queue: export, transcribe, make]
  ENG --> REND[Render workers]
  TOOLS --> AGENT[Claude Agent SDK]
  AGENT -->|v0: user's own key| ANTHROPIC[Anthropic API]
  AGENT -.->|later: metered| CLOUD[Our cloud: accounts, AI proxy, billing]
```

- **Electron**, because we already ship Chrome for rendering; one browser engine for shell, preview
  and export.
- **Local engine** as a separate Node process: HTTP server bound to `127.0.0.1`, per-launch token on
  every request, Host-header allowlist, live updates over SSE. The UI is a thin client.
- **Job queue** for heavy work (export, transcription, full "make a video" runs): one heavy job at a
  time, progress streamed to the UI.
- **CLI** (`studio ...`) over the same engine for scripting and testing.
- **Cloud is last.** v0 runs fully local on the user's own Anthropic key with no accounts. Our own
  auth, AI proxy and billing come when we go hosted.

---

## 9. Stack

| Layer | Choice |
|---|---|
| Language | TypeScript everywhere |
| Agent | Claude Agent SDK (Opus for planning, Sonnet for edits) |
| Tool protocol | MCP (in-process + stdio) |
| Schemas | Zod (tools, timeline validation) |
| Timeline parser | Babel parser for `timeline.tsx` → our model |
| Compositor | our React + Canvas/WebGL renderer, three.js for 3D |
| Browser driver | Playwright + Chrome for Testing |
| Media | ffmpeg, whisper.cpp, onnxruntime (bundled builds) |
| Desktop | Electron |
| Bundling | esbuild |

---

## 10. Build order

1. **Timeline:** `timeline.tsx` format, parser, validator, revisions. Drive by hand.
2. **One frame:** the compositor page + `renderFrame(t)` + screenshot → PNG.
3. **Export:** parallel workers → ffmpeg segments → concat; audio mix; mp4.
4. **The agent:** Agent SDK + core tools + `grab_frame`/`look` + `verify_timeline`. First "edit by chat".
5. **Plan step:** storyboard tools + our `docs` guides.
6. **Media:** add/probe, transcription, captions, sourcing, media cards.
7. **Graphics:** `@studio/motion` + first ~15 templates.
8. **App:** Electron shell, local server + SSE, timeline UI, live preview, chat. (Done: see
   docs/APP.md. The UI is plain TypeScript and DOM, not React. Packaging for a private beta is in docs/PACKAGING.md.)
9. **(Later) Cloud:** our accounts, AI proxy, billing.

Phases 1–4 prove the whole idea. Everything after is breadth and polish.

---

## 11. Same techniques, our own work

We use the same *techniques*; we do not reuse anyone's *work*:
- No siaive code, renamed or otherwise; nothing copied from the `work/` reverse-engineering folder.
- No siaive prompts, tool descriptions, guides or graphic templates — we write ours.
- Our own `timeline.tsx` format and schema, designed from scratch for our model.
- No dependency on siaive.com or its sign-in.
