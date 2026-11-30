---
title: Formats and delivery
summary: Frame sizes, frame rates and lengths for common destinations, how to change an edit's shape, and what export produces.
---

## Shapes

| Destination | width x height | shape |
|---|---|---|
| Reels, Shorts, TikTok, Stories | 1080x1920 | 9:16 portrait |
| Feed posts | 1080x1350 or 1080x1080 | 4:5 or square |
| YouTube, websites, presentations | 1920x1080 (or 3840x2160) | 16:9 |

Set the shape on the timeline (update the "timeline" id: width, height). Clips are re-fitted
automatically, but changing shape changes every layout: look at every shot afterwards, and reframe
footage (see the `editing` guide) and move text (see `text`) as needed.

## Frame rates

- Keep the footage's frame rate when you can (often 30, 25 or 24; 60 for screen recordings and
  sport). Mixing rates works, but motion is smoothest when they match.
- Edges sit on whole frames of the timeline's rate.

## Lengths

Social: 6-15 s for ads and teasers, 20-60 s for stories and tips, up to 90 s for explainers. Websites
and presentations are set by their content. When in doubt, shorter.

## Export

`studio export <project>` writes an mp4 (H.264 video, AAC 48 kHz stereo sound) to the project's
renders/ folder, with the mix normalised to -14 LUFS. Options: --scale 0.5 for a quick preview,
--from/--to for part of the edit, --crf (lower is higher quality; 18 is the default), --loudness off.
Exporting isn't one of the editor's tools yet: tell the user the command when they're ready.
