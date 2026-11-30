---
title: Sound
summary: Sound roles and levels in the engine's units (Audio gain in dB, clip volume as a multiplier), music under speech, what export does to loudness, and working without fades or ducking.
---

## How sound plays

- Audio items always play, at gain dB (0 = as recorded; -6 dB halves the signal, about -10 dB sounds half as loud; max +24).
- Video clips play their own sound, at volume (a multiplier: 1 as recorded, 0.5 half, 0 silent).
- A muted track is silent. A hidden track still plays.
- Everything is summed, then export normalises the whole mix to -14 LUFS (unless --loudness off).
  So set levels relative to each other; the overall loudness takes care of itself.

## Roles and levels

| Role | Level relative to speech |
|---|---|
| Speech (voice-over or on camera) | the reference: gain 0 / volume 1 |
| Music under speech | -18 to -24 dB |
| Music alone (no speech) | -6 to -10 dB |
| Sound effects | -6 to -12 dB, by taste |
| B-roll's own sound under speech | off (volume 0) or very low (0.1) |

Volume as dB: 0.5 ≈ -6 dB, 0.25 ≈ -12 dB, 0.1 = -20 dB.

## Music under speech without ducking

There's no automatic ducking or fades yet. To make music dip under speech, split the music into
Audio items back to back: louder where nobody speaks, quieter under speech, continuing from the same
point in the file (each piece's sourceStart = the previous piece's sourceStart + its length). The
step is abrupt, so put it on a cut, a beat or a pause.

## Endings

Music that stops mid-phrase sounds broken. Either end the edit where the music ends a phrase, or
start the music so that its end lands on the edit's end: sourceStart = music length - edit length.

## Checks

- Listen with your eyes: verify_timeline reports audio that has no sound, muted tracks, and audio
  that runs past the end of its file.
- Don't leave several clips' own sound playing under speech by accident.
