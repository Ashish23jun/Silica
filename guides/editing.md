---
title: Editing techniques
summary: How to do common edits with what the engine has today: cuts, trims, B-roll, layering, punch-ins, reframing landscape footage for portrait, picture-in-picture, montage, and what isn't possible yet.
---

## What the engine can and can't do

Can: clips placed anywhere in time, trimmed with sourceStart and length; tracks layered (later tracks
on top); position, scale, rotation and opacity per item (fixed for the item's whole life); text;
audio with gain; nests that move a group.

Can't yet: transitions and fades, anything that changes over time inside one item (animation,
keyframes, zooms), speed changes, crops other than by scaling past the frame edge, colour grading,
keying. Don't promise these. If the user asks for one, say it isn't available yet and offer the
closest thing (a straight cut instead of a dissolve, two items at different scales instead of a zoom).

## Cuts and trims

- A cut is two clips back to back on one track: the first's end equals the second's start.
- Trim the head: raise sourceStart and keep start (or move start later). Trim the tail: lower end.
- To remove a middle section of one take: split it into two clips: the first ends at the cut, the
  second's sourceStart skips past the removed part. Close the gap by moving later items earlier.
- Jump cuts in talking footage: remove pauses and stumbles this way; keep the speaker's framing the
  same, or punch in on every other cut (below) to hide the jump.
- Finding the cut points in speech: analyze_media gives the quiet stretches; transcribe_media and
  read_transcript give each sentence's times, and search_transcript finds a phrase. Cut a pause by
  ending the first clip about 0.1 s after the last word before it and starting the next clip's
  sourceStart about 0.1 s before the next word, so breaths and word endings aren't clipped. Snap both
  to frames, then listen by checking the words either side with read_transcript.
- Cutting a line or a retake: find its words' times in the transcript and remove that stretch the same
  way. When the speaker says a line twice, keep the later take unless the earlier is clearly better.
- Cutting inside long footage: analyze_media's shot changes are natural places to start and end clips.

## Layering

- B-roll over speech: speech clip on a lower track for its full length; B-roll clips on a track above
  for parts of it, with volume={0} so only the speech is heard.
- Text over pictures: text on a track above the clips.
- Picture-in-picture: the inset clip on an upper track with scale (0.3-0.4) and x/y to move it to a
  corner, staying clear of the edges.

## Punch-ins and reframing

Clips are fitted inside the frame (contain), then scaled about their centre. Scaling past 1 crops at
the frame edges.

- Punch-in: the same footage on the next cut at scale 1.15-1.3, nudged with x/y to keep the face in
  frame. More than 1.5 gets soft.
- Fill the frame with footage of another shape (cover instead of contain): scale by the ratio between
  the two fits. For a 16:9 clip in a 9:16 frame of 1080x1920: fitted, it's 1080 wide and 608 tall, so
  scale = 1920 / 608 ≈ 3.16 fills the height. Then move with x to keep the subject in frame: x moves
  in frame pixels, so at that scale the footage spans 3413 px and x can range about ±1166.
- Check every reframe by looking. Faces cut off at the eyes or chins mean the x/y is wrong.

## Montage

- Cut short (0.5-1.5 s), vary shot sizes, keep movement flowing in one direction across cuts.
- Cut on beats in the music when there is music: find beat times by ear from the brief, or space cuts
  evenly at the tempo (at 120 bpm a beat is 0.5 s).

## Nests

Group items that belong together (a lower-third: text plus a shape, or a picture-in-picture with its
caption) in a nest, so they move and appear as one. Times inside the nest count from its start.
