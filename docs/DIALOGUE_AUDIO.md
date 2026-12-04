# Dialogue and audio: voices, word timings, lip sync, subtitles, sound

Every spoken line of a storyboard is made **before** anything is animated, so
scenes last as long as the speech. Each line is timed word by word, its
mouth shapes are worked out, and it is mixed with effects, music and
ambience. Subtitles are built from the measured words. Then the delivered
sound track is checked.

```
board ─ voices (Windows / Piper / ElevenLabs* / recordings) ─ pitch, trim, level ─ word timings ─ Rhubarb
      ─ schedule (scenes as long as the speech; heads, gestures, listeners from the words)
      ─ Blender (mouths: bones, shape keys or a texture) ─ mix (bed ducks under speech) ─ subtitles ─ checks
* paid: only when you switch it on
```

## Commands

```bash
pnpm story:board voices <board.json>            # dialogue only: make, time, mix, subtitle, check (no Blender)
pnpm story:board render <board.json>            # the same, then the animation, with subtitles burned in
pnpm story:board render <board.json> --no-subtitles
```

Outputs next to the video:

- `animatic.wav`: the mixed track;
- `subtitles.ass`: karaoke, burned in;
- `subtitles.vtt`: a timestamp on every word;
- `subtitles.srt`;
- `dialogue.json`: every line's provider, timing method, levels and words, the cues, and the check results.

## Voice providers

| `engine`     | What                                                                                                      | Cost          | Word timings                                      |
| ------------ | --------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------- |
| `sapi`       | Windows built-in voices (`pipeline/say-win.ps1`): here Hazel (en-GB), Zira (en-US)                        | free, local   | measured by the voice (System.Speech word events) |
| `piper`      | Offline neural voices, LibriTTS-R model, 904 speakers, CC BY 4.0 (credit "Voices: LibriTTS-R, CC BY 4.0") | free, local   | forced alignment (whisper.cpp)                    |
| `elevenlabs` | ElevenLabs production voices                                                                              | **paid**, off | measured by the service (character timestamps)    |
| `recording`  | Your own takes: `<takes>/<beat-id>.wav`, or `beat.take`                                                   | free          | forced alignment (whisper.cpp)                    |
| `none`       | Silent (timing estimated from the words)                                                                  | –             | –                                                 |

### ElevenLabs stays off until you switch it on

No request of any kind (not even listing voices) goes to ElevenLabs unless
`~/.screenflow/voice.json` says so:

```json
{ "elevenlabs": { "enabled": true, "maxCharactersPerRun": 2000 } }
```

`SCREENFLOW_ELEVENLABS=1` does the same for a single run. It also needs the
key (`ELEVENLABS_API_KEY` or `~/.screenflow/elevenlabs.key`).

While it is off:

- A character written for ElevenLabs speaks with its `fallback` voice, and the check says so.
- Without a fallback, the check refuses to render.
- `maxCharactersPerRun` caps what one run may send.

The cache key covers every sound setting, so a line that was generated once
is never billed again. If timing or lip sync later changes, the cached audio
is re-timed, not re-made. A test replaces the network call with a counter and
checks that nothing is sent while ElevenLabs is off.

## A character's voice

Characters keep their voice in the storyboard (`characters[].voice`; the
cast sheet gives the default):

```json
{
  "engine": "elevenlabs",
  "voice": "Adam",
  "language": "en-US",
  "rate": 1.0,
  "pitch": 0,
  "volume": 0,
  "direction": "warm",
  "emotions": { "happy": { "rate": 1.08 } },
  "pronunciations": { "Mira": "Meera" },
  "fallback": { "engine": "piper", "model": "voice-libritts", "speaker": 500, "rate": 0.95 }
}
```

- **Speed:** `rate`, natively for each provider: SSML for Windows, length scale for Piper, speed for ElevenLabs.
- **Pitch:** `pitch`, in semitones, applied after synthesis with Rubber Band (formants kept). Windows ignores SSML pitch; this was measured.
- **Volume:** `volume`, in dB after levelling. Every line is levelled to −20 dBFS active speech, with a −1 dBFS ceiling.
- **Language:** `language` chooses the Windows voice and the aligner language. Lines in other languages lip-sync phonetically.
- **Emotion:** the beat's `emotion` changes the delivery (happy is faster and higher, sad slower and quieter…). A character can override any emotion.
- **Direction:** the beat's `direction` ("whispering", "slowly", "shouting") changes delivery, never the words. The script draft fills it from parentheticals such as `MIRA: (whispering) …`.
- **Pronunciations:** these change what the voice is told to say. Subtitles still show the script's words, and the timings come back to them.

## Word timings

In order of trust:

1. **Measured by the voice.** Windows speech reports where each word starts.
   It reports these positions as if the audio were 16 kHz, so `say-win.ps1`
   rescales them; this was checked against the measured pauses, within
   60 ms. ElevenLabs returns per-character times.
2. **Forced alignment.** whisper.cpp (offline, MIT, multilingual base model)
   transcribes the audio with DTW token times:
   - its words are matched to the script by edit distance, so a misheard
     name or a number written as digits ("42" for "forty-two") still gets
     its slot;
   - edges are snapped to measured pauses;
   - a word squeezed next to a misheard one gets time back.

   A line where under 60 % of words match is not trusted.

3. **Estimated**, in proportion to word length within the measured speech.
   This is labelled `estimated` and reported as a warning.

Whatever the source, every word ends up inside the measured speech.

## Faces

Rhubarb Lip Sync gives one mouth shape at a time:

- A: closed (M, B, P)
- B: slightly open (K, S, T, EE)
- C: open (EH, AE)
- D: wide open (AA)
- E: rounded (AO, ER)
- F: puckered (UW, OW, W)
- G: teeth on lip (F, V)
- H: tongue up (L)
- X: rest

The English recogniser is used for English; other languages go phonetic.
Each face shows the shapes its own way (rig record `mouth`, see
[`blender/engine/mouths.py`](../pipeline/story/blender/engine/mouths.py) and
[`visemes.py`](../pipeline/story/blender/engine/visemes.py)):

| `mouth.kind` | Used by                                                          | How                                                                                                         |
| ------------ | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `bones`      | Minecraft faces, Roblox faces, procedural figures (default)      | stylised face bones scale the mouth                                                                         |
| `shapekeys`  | generated mouths (`"mouth": "shapekeys"`), imported facial rigs  | shape-key weights, held per shape, one-frame blends; presets `simple`, `arkit`, `oculus`, or your own `map` |
| `texture`    | decal mouths (`"mouth": "texture"` on Roblox or generic figures) | a 3×3 pixel atlas; the UV offset is keyed per shape (constant)                                              |

- **Imported rigs:** an imported rig with a facial mesh uses the cast sheet `"face": {"mouth": "shapekeys", "object": "<mesh>", "preset": "arkit"}`.
- **Expressions:** face bones drive the eyes and brows. Shape-key mouths add smile and frown keys.
- **Blinking:** face bones blink, and so do ARKit `eyeBlinkLeft`/`eyeBlinkRight` keys.

## Performance from the words

The schedule uses each line's measured words:

- **Speaker:**
  - the talk gesture on the upper body;
  - a small head dip on stressed words (six or more letters, or "!"), at most one every 0.8 s;
  - a head tilt on a question;
  - eyes on the listener;
  - for strong emotions, a hint of body language (45 % of the emotion layer).
- **Listeners:**
  - turn to the speaker and play `listen`;
  - nod at the end of each statement;
  - mirror a strong feeling on their face (surprise, happiness, sadness) and return to neutral after the line.
- **Cameras:** a single on someone who is talking to someone is framed from
  the side they look to, on the audience side of the line between them
  (shot / reverse shot). Close shots aim at the actual head, so a seated
  character's face is framed.

## Sound

- **Movement:**
  - footsteps on walks, runs and climbs;
  - landings for jumps and falls;
  - cloth rustles for sitting, standing and getting up;
  - a door creak with a latch click;
  - a body thud for a knock-down;
  - whooshes and impacts for fights.
- **Ambience** loops (all procedural, CC0):
  - meadow: wind and birds;
  - park;
  - night: crickets;
  - rain;
  - indoor room tone.

  A scene's `ambience` wins. Otherwise: rain when it rains, crickets at
  night outdoors, then the environment's own. `"none"` turns it off.

- **Mix:** voices; effects; and a bed of music and ambience. The bed dips under speech (sidechain on the voices), and music plays about 7 dB lower in scenes with dialogue.

  Measured on the conversation sample:

  | What                             | Level   |
  | -------------------------------- | ------- |
  | Speech                           | −21 dB  |
  | Bed on its own                   | −31 dB  |
  | Bed in the gaps just after lines | −35 dB  |
  | Peak                             | −5 dBFS |

## Subtitles

Cues are built from the measured words:

- one speaker per cue;
- a break at each sentence end, at pauses over 0.5 s, and at 42 characters;
- at least 0.7 s on screen (when the next cue allows);
- 40 ms before the next cue;
- never off screen before the last word is said.

In the burned `.ass` file, each word lights up as it is spoken, and the
speaker's name has its own colour.

## Checks on the delivered track

[`voice/verify.mjs`](../pipeline/story/voice/verify.mjs) runs after mixing:

| Check     | Fails when                                                                                                                                |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| overlap   | two lines' speech is closer than 80 ms                                                                                                    |
| clipped   | a peak above −0.5 dBFS, a line cut by its scene or the track end, or no silence after the last word                                       |
| speaker   | a line made with a different voice from its character's, a cue credited to the wrong speaker, or two characters sharing a voice (warning) |
| placement | each line is found in the delivered track by cross-correlation; more than 40 ms from the plan fails                                       |
| subtitle  | a cue more than 150 ms from its first word as heard, ending before its last word, overlapping another, or outside its line's speech       |
| lipsync   | mouth cues run past the line                                                                                                              |
| estimated | word timings were estimated (warning)                                                                                                     |

## The two-character sample

`pipeline/story/stories/generic-firefly-count` is about 22 s: Sam and Mira in
the backyard at dusk, with fireflies.

- **Mira:** Windows Zira, with a texture mouth.
- **Sam:** written for ElevenLabs. While ElevenLabs is off he speaks with
  the Piper speaker-500 fallback (106 Hz, chosen by measured pitch) and has
  a shape-key mouth. He says "Mira" as "Meera".
- **Lines:** emotions, a whisper and a question.

The checks passed with 0 errors and 0 warnings. Each line was found in the
delivered track within 5 ms of its plan. Frames taken where Rhubarb says the
mouth is wide open or closed show it that way.

## Limits (honest)

- Only two Windows voices are installed here (Hazel, Zira, both female).
  More voices come from Windows settings (Speech, add voices) and are
  found automatically.
- Forced alignment is good to about ±100 ms per word. Whisper's DTW times
  mark word ends, so word starts come from the previous word's end. Short
  function words next to a misheard word can still be short.
- ElevenLabs was not called (by design: it is off). The provider code is
  shared with `narrate.mjs`, which has used it before, and its request
  shape is unchanged.
- Rhubarb's English recogniser is for English; other languages use its
  phonetic recogniser, which is less precise.
- Recordings are converted, trimmed and levelled; a `pitch` setting is
  applied to them, a `rate` setting is not (re-record instead).
