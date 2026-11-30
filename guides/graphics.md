---
title: Graphics
summary: Motion graphics from templates: when a graphic earns its place, picking a template for the job, timing against speech and cuts, placement with captions and app buttons, one look across a video, numbers and charts, and checking.
---

## When to use one

- A graphic is for something the viewer should hold on to: who is speaking, a number, the name of a
  step or chapter, the one line the video is about, where to look. If nobody needs to remember it,
  leave it out.
- Fewer is stronger. One graphic every 10–20 seconds is plenty for most talking videos; a short hook
  can carry more in its first seconds. Never stack two that compete for the eye.
- Plain text items are still right for simple, still words. Use a template when movement helps the
  point land: counting up, bars growing, a word popping on the beat.

## Picking a template

list_graphics shows them all. By job:

- Opening line or a new idea: title-card. The first second of a short: hook-title.
- A section break in a longer video: chapter-title. The last seconds: end-card.
- Who is speaking: lower-third, the first time they appear (not every time).
- Words for rhythm over b-roll: kinetic-words. A line spelled out: typewriter. A quote: quote-card.
- Steps or a short list: list-reveal (five items at most; more won't read).
- One figure: counter. Two or three results side by side: stat-cards. Comparing amounts: bar-chart.
  A trend over time: line-chart. How far along something is: progress-bar. A start signal: countdown.
- Pointing at something in the picture: callout (a dot, a line and a label) or highlight-box (a frame
  round an area). Place them with their x and y props on what they point at, and look to check.

## Timing

- Each template arrives, holds and leaves inside its own start and end, so its length is the whole
  life. Give it at least its default length unless the edit is fast; shorter than its minimum is
  warned about because it can't finish arriving before it leaves.
- Hold long enough to read: about a third of a second per word, plus a second. A lower-third needs
  about 3–4 seconds, a stat 2–3, a list a second per item more.
- Start a graphic on the word it belongs to (find it with search_transcript), or just after a cut,
  never a few frames before one. End it before the next cut or with it, not just after.
- A graphic that runs past the last clip makes the edit longer and shows over the background: trim it.

## Placement

- Graphics fill the frame and place themselves clear of the edges; titles take a position (upper,
  center, lower). Item x and y move the whole graphic in pixels; scale shrinks or grows it.
- Captions sit low (a third of the way up on portrait). Don't put a lower-third or a lower title under
  live captions: move the graphic up (a negative y), time it into a pause, or use the upper position.
- On portrait video keep important things out of the bottom fifth and the right edge, where app
  buttons and descriptions sit.
- Over busy footage, use a backdrop (dim or panel) where the template has one, or pick a calmer
  moment.

## One look

- Keep one accent colour and one font for the whole video. The house accent is a warm yellow; match
  the user's brand colour if they give one, and use it everywhere (accent props, highlight text).
- Use emphasis sparingly: one or two words in a hook, not half of them.
- The same kind of moment gets the same template: every chapter break a chapter-title, every speaker
  a lower-third.

## Numbers and charts

- Round for the screen: 2.4M reads faster than 2,413,907. Say the unit (suffix "%", "+", a label).
- Three to six bars; a line chart of five to twelve points. Label what the chart shows in its title.
- Only show numbers the user gave or that are in their footage or script. Never make data up.

## Checking

1. preview_graphic before adding when choosing between templates, or to check long text fits.
   With at, it shows the graphic over the edit without changing anything.
2. add_graphic, then look at three moments: just after it arrives, mid-hold, and just before it
   leaves. Check it reads against the footage, doesn't cover a face or captions, and fits the frame.
3. To change one, edit_timeline with an update op on its id: set props (the whole props object),
   start, end, or its transform.
