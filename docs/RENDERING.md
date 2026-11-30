# Rendering: frames and export

The engine draws any moment of a timeline as a PNG (`studio frame`), and renders whole edits to mp4
(`studio export`). The drawing happens in our own compositor page running in headless Google Chrome.
The engine drives it, decodes video for it with ffmpeg, and encodes the result with ffmpeg.

```mermaid
flowchart LR
  CLI[studio frame / export] --> R[Renderer: Playwright]
  R -->|launch| C[headless Chrome]
  R --> S[local server 127.0.0.1:random]
  S -->|page + compositor.js| C
  S -->|images by id| C
  FR[FrameReader: ffmpeg decode] -->|exact frame n as RGBA| S
  R -->|studio.load timeline| C
  R -->|studio.renderFrame t| C
  C -->|screenshot PNG| R
```

## Pieces

| File | What it does |
|---|---|
| `src/compositor/page.ts` | Runs in the browser. `studio.load(timeline, assets)` and `studio.renderFrame(t)`. Bundled with esbuild on first use. |
| `src/render/server.ts` | Serves the page, its script, images, and video frames. Media is served by id from an allow-list, never by path. |
| `src/media/frames.ts` | `FrameReader`: one ffmpeg per clip and size, decoding in order as raw RGBA, restarting exactly at a frame on a jump. |
| `src/render/renderer.ts` | Starts Chrome (`channel: "chrome"`, or `$STUDIO_CHROME`), probes media, loads a timeline, returns frames as PNG plus warnings. |
| `src/render/export.ts` | Splits the frames between Chrome workers, encodes each block, joins the blocks, mixes sound, writes the mp4. |
| `src/render/audio.ts` | Works out which pieces of which files play when, and builds the ffmpeg mix. |

## Drawing rules

- The canvas is `width` x `height`, filled with `background` (default black).
- Tracks draw in order, later tracks on top. Hidden tracks don't draw. Audio never draws.
- An item shows while `start <= t < end`. Inside a `Nest`, times count from the nest's start, and the
  nest's transform applies to everything in it.
- Clips (video and image) are fitted inside the canvas (contain) and centred. Text is centred, wraps
  at 90% of the canvas width, and keeps line breaks.
- Then each item's transform applies about its own centre: move by `x`/`y` pixels, `rotation` in
  degrees, `scale`, and `opacity`.
- Text defaults: the system UI font, 64 px, weight 600, white, centred.
- `Graphic` items draw their motion template across the whole canvas, then the item's transform
  moves the whole graphic (see [GRAPHICS.md](GRAPHICS.md)). An unknown template or bad props draws a
  small "graphic missing" label, with a warning.

## Sound rules

- `Audio` items always play. Video clips play their own sound if the file has any; images never do.
- Muted tracks are silent, including everything in nests on them. Hidden tracks still play: hidden is
  about pictures, muted is about sound.
- `Audio` `gain` is in dB. A clip's `volume` is a multiplier (0.5 is half).
- The mix is summed as is (no automatic ducking yet), then normalised to -14 LUFS by default
  (`--loudness off` to keep levels as mixed). Output is 48 kHz stereo AAC.

## Exact frames

- A clip's source time is `sourceStart + (t - start)`. The frame shown is `floor(source x fps)`,
  using the file's real frame rate from ffprobe.
- Video is decoded by ffmpeg, not by the browser. Each clip gets a `FrameReader` that decodes in order
  at the size the clip is drawn. Asking for the next frames just reads on; asking for an earlier frame,
  or one more than 90 frames ahead, starts ffmpeg again half a frame before it, so ffmpeg's accurate
  seek lands on exactly that frame. The page paints the pixels onto a canvas.
- Why not the browser's `<video>`: it's built for playback, not for "exactly frame n, every time", and
  every seek goes back to the last keyframe. Decoding with ffmpeg is exact, quick when reading in
  order (as export does), and handles formats Chrome can't play, like ProRes.
- Frames are captured with Playwright's screenshot. A raw `Page.captureScreenshot` call was quicker,
  but it returned all-black images for pages with canvases on them, intermittently. The export tests
  found it.
- The tests check exactness with videos whose every frame is a different grey: the frame number is read
  back from the pixels, after out-of-order seeks, long jumps, across worker boundaries in exported
  files, and with a planted off-by-one (which they catch).

## Export

```
frames [0 ......... N)
worker 1: [0, a)  -> seg0.mp4 ┐
worker 2: [a, b)  -> seg1.mp4 ├─ concat (copy) ─┐
worker 3: [b, N)  -> seg2.mp4 ┘                 ├─ mux -> out.mp4
audio sources -> mix (+ loudness) ─────────────┘
```

- Frames are `ceil(duration x fps)`; frame `i` is drawn at `i / fps`.
- Each worker is its own Chrome. It draws a contiguous block and pipes PNGs straight into its own
  ffmpeg (H.264, CRF 18 by default, BT.709, tagged so players show what Chrome drew).
- Blocks are joined without re-encoding, then the sound is mixed and everything is written to a temp
  file next to the output and renamed into place. A failure stops every worker and leaves nothing behind.
- Workers by default: half the cores, one per 2 GB of memory, at most 4, and never more than one per
  30 frames.
- `--from` / `--to` export part of the edit; `--scale 0.5` makes a quick preview.

## Speed (Apple Silicon laptop, 10 cores, 16 GB)

| | 1 worker | 2 workers | 4 workers |
|---|---|---|---|
| 10 s of 1080p video with a title, frames drawn per second | 10.6 | 19.7 | 30.0 |
| total time to a finished mp4 | 28.5 s | 15.5 s | 10.3 s |

So 1080p exports at about real time with 4 workers. Starting a Chrome takes about 2.4 s, once per
worker. A single 1080p frame costs about 42 ms with text only, about 62 ms with a video clip.

## Known limits (for later phases)

- Fonts come from the machine. Bundled fonts will make text identical everywhere.
- Each frame is a PNG screenshot; that's most of the cost. Next options: JPEG for previews, or a
  headless shell build of Chrome.
- Clip audio is mixed as is: no fades, ducking or per-role levels yet.
- The live preview in the app (phase 8) will play video with the browser for smooth playback and use
  this path for exact frames.
- The compositor is plain DOM. Graphic templates build their elements fresh every frame from our own
  small JSX runtime (no React), which keeps every frame independent of the ones before it.
