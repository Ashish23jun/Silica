---
title: Titles and on-screen text
summary: Sizes, weights, placement maths (x/y from the centre), safe areas, line breaks, reading time and contrast for Text items.
---

## How text is drawn

A Text item is centred in the frame and wraps at 90% of the frame width. Line breaks in the content
are kept. Then x and y move it (pixels, y grows downwards), and scale, rotation and opacity apply
about its centre. Defaults: the system font, 64 px, weight 600, white.

outline="#000000" draws a ring of that colour round the letters (about an eighth of the size thick, with the letters spaced a little wider),
which keeps light text readable over most pictures. There's no background box or soft shadow yet.

## Sizes at 1080 px (scale with the frame)

| Use | size | weight |
|---|---|---|
| Hero title, one or two words | 160-240 | 700-900 |
| Title, a short phrase | 96-140 | 700-800 |
| Caption or subtitle | 56-80 | 600-700 |
| Small label, credit | 40-48 | 500-600 |

For a 1920x1080 frame "1080 px" is the height; for 1080x1920 portrait, the width. Nothing under 40 px.

## Placement

y is measured from the centre of the frame to the centre of the text block.

- Upper third, centred on the line 1/3 down: y = height/3 - height/2 = -height/6 (-180 at 1080 tall,
  -320 at 1920 tall).
- Lower third: y = +height/6, or lower: captions usually sit with their centre about 20-25% of the
  height above the bottom edge: y ≈ height/2 - 0.22 × height (+302 at 1080 tall).
- Keep the whole block inside the safe area: 5% from each edge (10% top and bottom on portrait,
  where app overlays sit). A block of n lines is about n × 1.2 × size tall.
- For left-aligned text, align="left" aligns the lines within the block; the block is still centred,
  so move it with x.

## Words

- Titles: 1-7 words. Break long lines yourself with a newline at a natural pause instead of letting
  them wrap unevenly.
- Reading time: at most 20 characters a second, and at least 1 s on screen. verify_timeline flags
  text that's too fast.
- Write exactly what should appear; check spelling and capitals before building.

## Contrast

- Look at the frames behind the text. White on bright or busy footage fails: give it a dark outline,
  move it to a darker or plainer area, use a heavier weight, pick a calmer moment, or put the text on
  its own shot with a plain background.
- An outline is for legibility, not decoration: dark round light text, and keep it on every caption
  and title in a video or on none.
- Coloured text: dark text on light backgrounds and light on dark; keep one accent colour.
