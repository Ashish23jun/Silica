# Graphics (phase 7)

Motion graphics from templates: title cards, lower thirds, kinetic text, counters, charts and callouts.
A graphic is an ordinary timeline item that names a template and gives it props:

```tsx
<Track id="graphics">
  <Graphic id="g1" template="lower-third" start={0.4} end={4.2} props={{ name: "Asha Rao", role: "Founder" }} />
  <Graphic id="g2" template="counter" start={6} end={9} props={{ to: 2.4, decimals: 1, suffix: "M", label: "views last year" }} />
</Track>
```

## How it works

- **A graphic is a pure function of its props and the time.** `render(props, frame)` returns a tree
  for one moment, with `frame = { t, duration, fps, width, height }` and `t` in seconds from the
  graphic's start. Nothing is carried between frames (no state, no effects, no timers), so any frame
  can be drawn on its own, in any order, by any export worker, and it comes out the same.
- **Our own JSX.** Templates are `.tsx` files written with `h` and `Fragment` from
  `src/graphics/jsx.ts`: a few dozen lines that build a plain tree. The compositor turns the tree into
  page elements fresh each frame (`src/compositor/dom.ts`); in Node, `toHtml` prints it for tests.
  Node runs `.tsx` through a load hook (`src/tsx-hooks.ts`, esbuild); the page bundle and Vitest
  compile it the same way.
- **The motion library** (`src/motion/`): easing curves and cubic béziers, `interpolate` and
  `keyframes`, springs in closed form (no simulation, so a spring's value at any time is exact),
  `life` for arriving/holding/leaving, `stagger`, smooth noise and wiggle, typing, colours, numbers.
- **Templates draw across the whole frame** and place themselves clear of the edges. Sizes come from
  `u = min(width, height) / 1080`, so a graphic looks the same at 720p, 4K, portrait and square. The
  item's transform (x, y, scale, rotation, opacity) moves the whole graphic.
- **Props are Zod schemas with defaults.** The registry (`src/graphics/registry.ts`) checks a
  graphic's props whenever the timeline is applied: an unknown template or bad props is an error
  (the change is refused, with the closest name or what's wrong), and a graphic shorter than its
  template's minimum is a warning. If a broken graphic still reaches the compositor (an older
  revision), it draws a small "graphic missing" label and warns.

## The templates

| Category | Templates |
|---|---|
| titles | `title-card`, `hook-title` |
| structure | `chapter-title`, `end-card`, `progress-bar`, `countdown` |
| text | `lower-third`, `kinetic-words`, `typewriter`, `quote-card`, `list-reveal` |
| data | `counter`, `stat-cards`, `bar-chart`, `line-chart` |
| callouts | `callout`, `highlight-box` |

All share the house look (a warm yellow accent, white type, a near-black panel, the system font) and
take `accent`, `color` and `font` props to match a brand. `studio graphics list` prints each one's
props with defaults and an example.

## Commands and tools

```bash
studio graphics list [--category data]
studio graphics preview counter --props '{"to": 98, "suffix": "%"}' --size 1080x1920 --out counter.png
```

`preview` draws six moments (arriving, holding, leaving) as one contact sheet.

The editor gets three tools: `list_graphics`, `preview_graphic` (the template alone, or over the edit
from a time, changing nothing) and `add_graphic` (puts it on a `graphics` track, made if missing, with
the template's length by default). The first two are allowed while planning. The craft guide
`guides/graphics.md` covers when a graphic earns its place, choosing a template, timing to speech,
placement with captions, one look, numbers and checking.

## First run

An 18 s talk (a synthetic voice over a fractal zoom) with a transcript, asked to "introduce the
speaker, make the 2.4 million views figure land, and show the retention change from 40% to 62%":

```
· read_timeline · list_media · read_transcript · docs graphics · list_graphics · search_transcript x2
· filmstrip · preview_graphic counter (over the edit at 6 s) · preview_graphic bar-chart (at 14.6 s)
· add_graphic lower-third · add_graphic counter · add_graphic bar-chart · verify_timeline · look: 6 frames
```

It timed each graphic to the words (the counter starts on "2.4 million", the chart on "40% to 62%"),
kept one accent, and flagged that the transcript spelled the name "Asharao". 17 turns, 35 s, $0.34.
The export (546 frames, 43 s with 4 workers) was checked frame by frame.

## Tests

`test/graphics.test.ts`: the motion maths (eases, springs under-, critically and over-damped,
keyframes, colours), our JSX, every template at four sizes and eight moments with no NaN and the same
output twice, prop checks and refusals, the tools, and in Chrome: a progress bar half full halfway,
the same frame drawn identically whatever was drawn before, and the item transform moving the
graphic.

## Not yet

- Custom graphics written by the agent (a checked template source in the project).
- Keyframed motion on clips and text, transitions, effects.
- Bundled fonts (fonts come from the machine, as for text).
