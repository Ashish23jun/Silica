# Media (phase 6)

Footage in, and what's in it worked out once: shot changes, quiet stretches, loudness, the words
spoken, and what the editor saw. Then captions from the words, and stock footage when the project
lacks a shot.

## Pieces

| File | What it does |
|---|---|
| `src/media/analyze.ts` | ffmpeg filters read back from its log: `select='gt(scene,T)',showinfo` for shot changes, `silencedetect` for quiet stretches, `ebur128` for integrated loudness, range and true peak. |
| `src/media/cards.ts` | Media cards in `<project>/media-cards.json`, keyed by a content fingerprint (size + first and last MB, SHA-256), so a renamed or moved file keeps its card and a changed file gets a new one. A card holds the analysis and what the editor wrote after looking: description, moments, tags. |
| `src/media/transcripts.ts` | Words with times. whisper.cpp on this machine (`whisper-cli`, one entry per word with `-ml 1 -sow`), with each word's edges then pulled back to the quiet stretches ffmpeg finds (below), or `.srt`/`.vtt` subtitles with word times shared out within each subtitle. Kept in `<project>/transcripts/<fingerprint>.json`. Sentences (`segments`) and exact phrase search. |
| `src/media/captions.ts` | Captions: the words heard in the edit (mapped from file time through clips, audio and nests; muted tracks, silent clips and cut-out words left out), grouped into captions on frame edges, and the edits that put them on a `captions` track. Three presets sized from the frame. |
| `src/media/stock.ts` | Pexels and Pixabay behind one interface, switched on by `PEXELS_API_KEY` / `PIXABAY_API_KEY`. Search, preview images, and fetch: the smallest file that covers the frame, downloaded only over https from the provider's own hosts, at most 400 MB, into `media/stock/` with a credit in `media/stock/credits.json`. |
| `src/agent/media-tools.ts` | The editor's media tools (below), as plain functions like the others. |
| `src/agent/kit.ts` | What every tool is made of (`define`, results, `projectFile`), shared by both tool modules. |

Text items gained `outline`: a ring of that colour round the letters (`-webkit-text-stroke` with
`paint-order: stroke fill`, an eighth of the size, letters spaced slightly wider so the stroke
doesn't close the gaps). Captions use a black outline, so white captions read over any picture.

## Tools

| Tool | What it does | While planning |
|---|---|---|
| `add_media` | Adds project files to the timeline's media with their probed duration, size and frame rate; ids from file names. | no |
| `media_card` | The card: description, moments, tags, analysis, transcript status. | yes |
| `describe_media` | Writes the description, moments and tags after looking. | yes |
| `analyze_media` | Shot changes, quiet stretches, loudness; cached on the card. | yes |
| `transcribe_media` | Speech to words with whisper.cpp; once per file. Explains the fix when speech isn't set up. | yes |
| `read_transcript` | Sentences with times in the file; a window with from/to. | yes |
| `search_transcript` | A phrase in one file or every transcribed file in the timeline, with where it plays in the edit. | yes |
| `add_captions` | Captions what's heard in the edit; preset plus overrides; replaces the captions track. | no |
| `search_media` | Stock search shaped like the timeline, with a preview image per result. | yes |
| `fetch_media` | Downloads a result, records the credit, adds it to the media. | no |

`list_media` now shows each file's description and whether it's transcribed. The editor's
instructions gained a "Footage" section (look once and write it down; transcribe once; caption after
the cut settles; prefer the user's footage; say which stock was used; never guess what's said), and
the guides a new `captions` guide, word-level cutting in `editing`, and outlines in `text`.

## Commands

```bash
bin/studio media add <project> ~/Footage/talk.mp4      # copies it into media/, then adds it
bin/studio media list <project>
bin/studio analyze <project> talk
bin/studio transcribe <project> talk [--language en]   # whisper.cpp
bin/studio transcribe <project> talk --subs talk.srt   # or subtitles you have
bin/studio captions <project> --preset bold
bin/studio stock search <project> rain on a window --kind video
bin/studio stock fetch <project> pexels:video:123
bin/studio setup speech [--model base]                 # checks whisper.cpp; downloads the model
```

## Setting up speech

Transcription runs on this machine and needs two things, both the user's to install:

- whisper.cpp: `brew install whisper-cpp` (or set `STUDIO_WHISPER` to a `whisper-cli`).
- A model: `studio setup speech` downloads `ggml-base.bin` (about 142 MB, multilingual) from
  huggingface.co/ggerganov/whisper.cpp into `~/.studio/models` (`STUDIO_MODELS` moves it;
  `STUDIO_WHISPER_MODEL` or `--model` picks another, such as `small` or `base.en`).

Until both are there, `transcribe_media` says what's missing and how to fix it, and subtitles still
work with `--subs`. Hosted speech services (Deepgram, OpenAI) aren't wired in yet.

## Tests

`test/media.test.ts` needs no model and no network: generated footage (three coloured seconds, a tone
with a silent second) for scenes, silences and loudness; cards and fingerprints; whisper JSON,
sentences, search and subtitles; captions through cuts, nests, muted tracks and silent clips, frame
snapping, minimum duration, line limits and re-runs; stock file picking, the https and host checks,
and keys. The tools run on a real project with a stand-in `whisper-cli` script and a fake `fetch`
for Pexels: add, analyze (then from the card), describe, transcribe (and the not-set-up message),
read, search with edit times, captions and verify, stock search with previews, fetch with the
right file size and credit, reuse, and the plan-mode tool set.

Checked by eye: bold captions on a near-white portrait frame, read clearly with the outline.

## Real speech (whisper.cpp 1.9.6, base model)

Tested on 15 s of synthetic speech (macOS `say`) with two pauses and a line said twice. Transcribing
took under 10 s. What the real output showed, and what was done about it:

- whisper.cpp stretches word timings over pauses ("second." ran 2.1-4.1 s across a 1.4 s pause) and
  sometimes puts a sentence's last word wholly inside the pause after it. Word edges are now pulled
  back to ffmpeg's quiet stretches (`tightenWords`), and a word left with no sound shares the previous
  word's time. After that, no word sits in a quiet stretch, and cuts on word edges land in the pauses.
- whisper's DTW token timestamps (`--dtw`, which needs `-nfa`) were tried: they don't work with
  one-word segments, and on whole segments collapsed to one time after a comma. Not used.
- The base model sometimes leaves sentences in lower case; sentence starts are capitalised.
- It misheard "videos" as "video". Bigger models (`--model small`) hear better; captions should be
  read through before delivery, as the captions guide says.

The editor, asked to "cut the long pauses, keep the better take of the repeated line, and caption
it", read the transcript, found both takes with search_transcript, cut 14.9 s to 8.0 s, and
recaptioned ($0.21). The export, transcribed again, says exactly the intended script with no
leftover words at the joins.

Not yet run for real: live Pexels/Pixabay requests (they need the user's keys).
