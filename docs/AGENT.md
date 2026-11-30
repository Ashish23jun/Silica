# The editor agent

`studio chat` gives a request to Claude, which edits the project with our tools, checks its work by
looking at the frames, and answers in a few sentences. Every change is a normal revision, so
`studio history` shows what it did and `studio undo` takes it back.

```mermaid
flowchart LR
  U[studio chat] --> S[AgentSession]
  S -->|query| SDK[Claude Agent SDK]
  SDK <--> C[Claude]
  SDK -->|tool calls| M[in-process MCP server: studio]
  M --> T[tools.ts]
  T --> P[Project: revisions]
  T --> W[Workspace: Chrome renderers]
  W -->|frames as PNG| M
```

## Pieces

| File | What it does |
|---|---|
| `src/agent/media-tools.ts` | The media tools: adding, cards, analysis, transcripts, captions, stock. See [MEDIA.md](MEDIA.md). |
| `src/agent/tools.ts` | The tools, as plain functions over a `Project` with Zod inputs. No model needed to run or test them. `Workspace` holds the Chrome renderers and draws one request at a time. |
| `src/agent/prompt.ts` | The editor's instructions: how the timeline plays, when to plan, which guide to read when, and how to work (read, edit, verify, look, fix, then answer). Plus the plan-mode addition and a status line (revision, storyboard) added to each message. |
| `src/agent/guides.ts` | Loads `guides/*.md` and answers the `docs` tool: a list, a whole guide, or sections. |
| `src/storyboard/storyboard.ts` | The storyboard: schema, checks, text form, versions on disk, approval. |
| `src/media/stills.ts` | Stills straight from a media file, for `filmstrip`. |
| `src/agent/agent.ts` | `AgentSession`: serves the tools as an in-process MCP server, runs the Agent SDK's `query()`, reports events, keeps the conversation going. |
| `src/timeline/lint.ts` | House rules: allowed but usually wrong. Used by `verify_timeline` and `studio verify`. |
| `src/media/facts.ts` | What's really in the media files (ffprobe), and the files in a project's `media/` folder. |

## Tools

| Tool | What it does |
|---|---|
| `read_timeline` | timeline.tsx with line numbers, plus size, length and revision (any revision). |
| `edit_timeline` | A batch of structured ops (add, update, remove, move, addTrack, removeTrack, addMedia, removeMedia), all or nothing. |
| `write_timeline` | Replace the whole timeline.tsx; problems come back with line numbers. |
| `verify_timeline` | The checks, the house rules and the files. |
| `look` | Up to 8 frames as images, drawn exactly as export draws them, at most 960 px wide. |
| `grab_frame` | One full-size frame saved to `renders/` for the user. |
| `list_media` | Media in the timeline and unused files in `media/`, with duration, size, frame rate and sound. |
| `filmstrip` | Stills straight from a file (not the edit), evenly spread or at given times, 480 px wide. Only files inside the project. |
| `docs` | Our craft guides: the list, a guide, or chosen sections. |
| `storyboard_read`, `storyboard_write` | The plan: read it (with what's built and its problems), or save a new version. |
| `history`, `undo` | Revisions, and going back (as a new revision). |
| `add_media`, `media_card`, `describe_media`, `analyze_media` | Bring files in with their facts; what's known about a file; write what was seen; shots, quiet and loudness. |
| `transcribe_media`, `read_transcript`, `search_transcript` | Speech to words (whisper.cpp), read it by sentence, find a phrase and where it plays in the edit. |
| `add_captions` | Caption what's heard in the edit, through the cuts. |
| `search_media`, `fetch_media` | Stock from Pexels or Pixabay: search with previews, download with a credit. |
| `list_graphics`, `preview_graphic`, `add_graphic` | Motion templates and their props; see one arriving, holding and leaving (alone, or over the edit without changing it); put one on the graphics track. |

A refused edit comes back as a tool error saying that nothing changed, with every problem and its
fix, so the agent corrects and tries again. Frames come back as an image block after a text block
naming each one (`frame 2: 1s (f30)`), plus any drawing warnings.

## House rules (`verify_timeline`, `studio verify`)

All warnings; none of them stop a change.

- Stretches where nothing is drawn and only the background shows.
- Edges between frames (frame i is drawn at i / fps), with the two nearest frame times to snap to.
- Items on screen for under 2 frames.
- Text shown too briefly to read (over 20 characters a second), with how long it needs.
- Hidden tracks with pictures on them, muted tracks.
- Missing files, video files with no picture, audio that has no sound, items that play past the real
  end of a file, and declared durations that don't match the file.

## What the agent can and can't do

The Agent SDK runs Claude Code as the loop. The editor is locked down to our tools:

- `tools: []` turns off every built-in tool (files, shell, web, subagents).
- Only `mcp__studio__*` tools are allowed, with `permissionMode: "dontAsk"`, so anything else is
  refused without asking.
- `settingSources: []`, `strictMcpConfig`, `skills: []` and `disableClaudeAiConnectors`: none of
  the user's Claude Code settings, hooks, CLAUDE.md files, other MCP servers, skills or claude.ai
  connectors reach the editor. Without the connectors switch, a claude.ai sign-in loaded the
  account's connectors (Drive, Figma and so on) into the editor's context. It couldn't call them,
  but listing them cost about 25 times more per request.
- When `studio` itself runs inside a Claude Code session, that session's environment variables are
  left out of the editor's.

It reaches media only through the timeline and the project's `media/` folder, and writes only
revisions, `renders/`, media cards, `transcripts/` and `media/stock/`. Its only way out to the
network (besides Claude) is stock: searches and downloads from the providers' own hosts, and only
when the user has set a key.

## Conversations

Each project remembers its last conversation in `agent.json` (the session id and model), and the next
`studio chat` carries on from it, so "undo that last title move" works. `--new` starts over. With no
message, `studio chat` is a conversation in the terminal.

## Models, cost and sign-in

- Default model `claude-opus-5-5` with adaptive thinking; `--model` and `--effort` change it.
  `--max-turns` (default 40) and `--budget <usd>` cap a request.
- Sign-in: `ANTHROPIC_API_KEY`, or the user's sign-in with the `claude` command.
- Measured on the demo below, with the editor locked down: about $0.04-0.07 a request with Opus 5.5
  for small edits (4 to 6 turns, mostly cached).

## First edit by chat

A new 1080p project with two test clips and a music file in `media/`:

```
$ studio chat "Chat demo" "Make a short opener from my footage: street first, then zoom, back to back.
  Put a big title 'Studio' over the first two seconds, and the music under everything, quietly."
  · read_timeline   · list_media   · write_timeline: revision 2
  · verify_timeline: no problems   · look: 6 frames (start, the cut, the end)
I made the 9-second opener; it's revision 2. ...

$ studio chat "Chat demo" "Turn the street clip's own sound down to about a quarter, and move the
  title into the upper third of the frame."
  · edit_timeline: revision 3 (c_street volume, t_title y)   · verify_timeline   · look: 2 frames

$ studio chat "Chat demo" "Hmm, undo that last title move but keep the quieter street sound."
  · edit_timeline: revision 4 (t_title y)   · look: 1 frame
The "Studio" title is back in the centre ... I didn't use undo because it would have reverted the
volume change too.
```

## Tests

`test/agent.test.ts` and `test/plan.test.ts` run without a model. The first covers: the house rules; every tool against a real project with
real media (edits applied and refused, line numbers, verify, undo, frames with pixel checks,
re-loading after an edit, a full-size grab); and the same tools over a real MCP connection, checking
the tool list, the input schema and that frames arrive as images. The second covers storyboard
checks, versions and approval, printing, the guides and the docs tool, filmstrips with pixel checks,
refusing files outside the project, the plan-mode tool set, and the plan, storyboard and build
commands.

## The plan step (phase 5)

```
studio plan <project> "<brief>"   the editor looks at the footage, reads the guides it needs and
                                  writes a storyboard; the timeline can't change (plan mode)
studio storyboard <project>       read the plan, and which shots are built
studio build <project> [notes]    approve the plan, and have the editor build it
```

- **Storyboard:** brief, idea (logline, feeling, audience, arc), target length, music, beats (each
  with a purpose) made of shots (start, end, what we see, footage and where from, words on screen,
  sound, notes, and the timeline items that build it), and cues timed to the frame. Saved in
  `storyboard.json`; every version in `storyboard-history/`.
- **Checks** (errors stop a save; warnings are reported): unique ids, end after start, edges between
  frames, too much text to read, footage missing or too short, gaps, the planned length against the
  target, links to items that aren't in the timeline.
- **Approval is the user's.** A plan is a draft until `studio build` or `studio storyboard <project>
  approve`. Any change to an approved plan makes it a draft again, except changing which items build
  each shot, so the agent can link its work without losing the approval.
- **Plan mode** serves only the tools that can't change the timeline (read_timeline, verify_timeline,
  look, list_media, filmstrip, docs, storyboard_read, storyboard_write, history), and adds a short
  instruction to plan and stop.
- In ordinary `studio chat`, the editor plans first for a new video or a big restructure and waits for
  a go-ahead; small changes need no plan.

## Craft guides (`guides/`)

Our own, short, and limited to what the engine can do now, saying plainly what it can't (transitions,
animation, speed changes, grading) so the agent offers the closest thing instead of promising it.

| Guide | Covers |
|---|---|
| `rulebook` | Openings, pacing, shot choice, on-screen text, colour, sound, delivery. |
| `direction` | Audience, the one message, logline, feeling, arc, length. |
| `storyboard` | How to plan beats, shots and cues; timing; building from a plan and linking it. |
| `editing` | Cuts and trims, jump cuts, B-roll, picture-in-picture, punch-ins, reframing maths, montage, nests. |
| `text` | Sizes and weights, placement maths, safe areas, reading time, contrast. |
| `sound` | Levels in our units, music under speech without ducking, endings, what export does. |
| `formats` | Shapes, frame rates and lengths per destination; changing shape; export. |
| `captions` | When to caption, presets, placement clear of app buttons, reading speed, checking. |
| `graphics` | When a graphic earns its place, choosing a template, timing to speech, placement with captions, one look, numbers. |

Guides over 3,500 characters come back as a list of sections first. Each has a small header (title,
summary) that the list shows.

## First plan and build

A portrait (1080x1920) project with three landscape test clips and a music file:

```
$ studio plan "Teaser" "A 10 second Reels teaser for our editing app, Studio. Use my footage,
  keep it punchy, end on the name."
  · read_timeline · list_media · docs storyboard · docs rulebook · filmstrip x3 · storyboard_write: v1 (draft)
Hook 0-2 s fractal zoom + "Edit like this."; build 2-6.4 s quick cuts tagged "Cut." "Layer." "Ship.";
the name over dimmed particles 6.4-10 s. Notes: street.mp4 is really a colour-bar test pattern with a
burnt-in timecode (the crop will hide it); none of the footage shows the app.     49 s, $0.21

$ studio build "Teaser"
  · docs text · docs sound · write_timeline: revision 2 · verify_timeline · look: 8 frames
  · edit_timeline: revision 3 (moved the colour bars so "Layer." sits on one bar, in dark text)
  · look: 4 frames · storyboard_write: v2 (still approved: links only)
Built shot by shot; used the music's last 10 s so it ends with the video.     66 s, $0.64
```

Every shot ended up linked to its items, `studio verify` reported no problems, and the frames were
checked by eye.

## Next

- A cheaper model for small edits; a sourcer and a motion designer as subagents.
- An `export_video` tool (with a confirmation, since it's slow).
