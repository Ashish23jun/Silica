---
title: Captions
summary: Captioning speech from transcripts: when to caption, presets and sizes, placement clear of app buttons, line length and reading speed, checking and fixing captions, and subtitles the user already has.
---

## When to caption

- Speech in a video for social feeds: caption it. Most people watch without sound at first, and
  captions keep them through the opening.
- Captions follow speech. Titles say something nobody says aloud; don't caption music or silence.
- Ask before captioning if the user's footage already has burnt-in subtitles (look at a frame).

## How it works

1. transcribe_media each file with speech in the edit (once; it's kept).
2. Settle the cut first. Captions are placed from the words heard through your clips, so a word you
   cut out isn't captioned, and moving clips afterwards leaves the captions behind.
3. add_captions with a preset. It replaces the captions on its track each time, so after changing the
   cut, run it again.
4. Look at three or four captions over different footage, and fix what doesn't read.

Captions go on their own track (captions), on top of the pictures. Don't put other text there: a
re-run replaces everything on the track.

## Presets

- clean: two calm lines, medium weight. Interviews, explainers, anything with a lot of talking.
- bold: two heavier, bigger lines. Energetic talking-head videos for social feeds.
- punchy: one short line of two or three words, big and heavy, changing fast. Hooks and very short
  videos; tiring over more than a minute.

All three are white with a dark outline, sized from the frame's short side (clean is about 63 px at
1080, bold about 78, punchy about 103) and placed clear of the bottom edge: on portrait video, where
app buttons and descriptions cover the bottom fifth, captions sit a third of the way up.

Override what the video needs: style.y moves them (pixels below the centre; smaller is higher),
style.size, style.maxChars (characters per line), style.color, style.font. Keep one style for the
whole video.

## Reading

- Captions break at sentence ends, pauses and commas; a longer sentence is shared evenly across the
  fewest captions that fit the line length, so no word is left on its own. Two lines are balanced.
- Captions end with the edit: none runs past the last picture or sound.
- Each stays up at least 1 s, and gaps under 0.3 s are closed so captions don't flicker.
- verify_timeline flags captions faster than 20 characters a second. Fast speech makes some; if many
  are flagged, use a shorter preset (punchy) rather than fewer, longer captions.

## Checking and fixing

- Look at frames in the middle of a few captions, over the brightest and busiest footage. If they
  don't read, move them (style.y) to a calmer part of the frame, or make them heavier.
- Check names and unusual words: transcription guesses them. Fix a wrong word with edit_timeline
  (update the caption's content). Fixes are lost if add_captions runs again, so fix last.
- Captions must not cover a face or other text: move them, or move the other text.

## Subtitles the user already has

If the user has an .srt or .vtt file, it can be used instead of transcription:
studio transcribe <project> <media> --subs subs.srt. Word times are then estimated within each
subtitle, which is close enough for captions but not for cutting on words.
