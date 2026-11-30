---
title: Storyboards
summary: How to plan an edit as beats, shots and cues with storyboard_write, how to time it, and how to build the timeline from it and link the two.
---

## What a storyboard is for

A storyboard is the plan the user agrees to before the timeline changes. It's cheaper to fix a plan
than an edit. It also keeps a long build on track: each shot says what to build and when.

Plan first for a new video, or for any change that rearranges most of an edit. Small changes ("make
the title bigger") don't need one.

## Steps

1. Read the `direction` guide if the brief leaves the idea open.
2. list_media, then filmstrip each piece of footage you might use. Note the moments worth using and
   where they are in the file (seconds).
3. Write the idea: logline, feeling, audience, arc. Set the target length.
4. Split the length into beats (hook, build, payoff, close, or what the piece needs). Give each a
   purpose: what it does for the viewer.
5. Fill each beat with shots, back to back, in edit time: start, end, picture (what we see), media
   and from (which footage, from where), text (exact words on screen), sound.
6. Add cues for moments that must land exactly: a title on a beat in the music, a cut on a word.
7. storyboard_write it, read the problems it reports, fix them.
8. Tell the user the plan in a few lines (idea, beats, length, anything missing) and stop for their
   go-ahead.

## Timing

- Times are seconds from the start of the edit, on whole frames (at 30 fps: multiples of 1/30 s;
  1 s, 1.5 s, 2.0333 s are fine, 1.01 s is not).
- Shots in the main line run back to back with no gaps. A shot that sits over another (text over a
  clip, B-roll over speech) can overlap; describe it as its own shot.
- `from` plus the shot's length must stay inside the footage.
- Keep the total within 10% of the target length.

## Fields

```
brief      what the user asked for
idea       logline, feeling, audience?, arc?
length     target seconds
music?     the music plan
beats[]    id, name, purpose, shots[]
  shots[]  id, start, end, picture, media?, from?, text?, sound?, notes?, items?
cues[]?    at, what
```

Ids: short and readable (`hook`, `s1`, `s2`). Keep them stable between versions so the user can follow
what changed.

## Building from an approved storyboard

- Build in order, beat by beat. Use the shot's media and from as the clip's media and sourceStart,
  and its start/end as the clip's start/end.
- After building a shot, storyboard_write the same plan with the shot's `items` set to the timeline
  ids that build it. That keeps it approved (only links changed) and lets storyboard_read show what's
  built.
- If building shows the plan doesn't work (a shot looks wrong, footage is shorter), make the closest
  edit that works and tell the user what you changed. Changing the plan itself makes it a draft again,
  which the user must approve.
- Look at each beat's first frame and every titled shot before calling it done.

## A small example

```json
{
  "brief": "10 s teaser for the app launch, phone feed",
  "idea": { "logline": "A messy recording becomes a clean clip in seconds.", "feeling": "fast, bright, confident",
            "arc": "show the mess, the one tap, the clean result, the name" },
  "length": 10,
  "beats": [
    { "id": "hook", "name": "Hook", "purpose": "show the problem instantly",
      "shots": [{ "id": "s1", "start": 0, "end": 2, "picture": "cluttered editor screen", "media": "media/mess.mp4", "from": 3, "text": "Editing takes hours" }] },
    { "id": "payoff", "name": "Payoff", "purpose": "the result",
      "shots": [{ "id": "s2", "start": 2, "end": 7, "picture": "finished clip playing", "media": "media/result.mp4" },
                { "id": "s3", "start": 7, "end": 10, "picture": "app name on black", "text": "Studio" }] }
  ],
  "cues": [{ "at": 2, "what": "cut on the first drum hit" }]
}
```
