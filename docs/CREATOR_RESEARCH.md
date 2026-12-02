# Creator research → editor features

In November 2026 we studied **100 Instagram reels about content creation** and
turned what top creators do — and teach — into editing styles, caption styles,
templates and Claude tools.

## Method

- **Read-only browsing.** Reels came from 15 searches through the Claude
  Workstation browser: content creation tips, how to go viral, reel hooks,
  video editing tips, storytelling, talking-head tips, CapCut, Instagram
  growth, b-roll ideas, filming yourself, captions for reels, content strategy,
  scriptwriting, Premiere tips, and YouTube Shorts tips. Nothing was liked,
  followed, commented on or posted.
- **What was captured per reel:**
  - the caption and author text,
  - a contact sheet of 4–8 frames sampled across the video, with the video
    muted and paused.

  There was no audio, so findings come from the frames and the captions.

- **Analysis:** five batches of 20, each analyzed against a fixed brief.
  - 103 reels were captured. 1 capture was blank and 2 reels were off-topic,
    which leaves **100 usable**.
  - Raw notes are in `~/.screenflow/research/notes/*.json`.
  - Batch syntheses are in `~/.screenflow/research/synthesis-batch*.md`.

## What we saw

The counts below come from the 100 notes. They are approximate, because the
numbers in the middle columns are keyword matches over the notes.

| Finding                                                | Count                                     | What it means for editing                                                                        |
| ------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **Format:** talking-head                               | 40                                        | Face content is the core. It needs full-bleed 9:16 framing, jump cuts and captions.              |
| **Format:** phone or desktop screen tutorial           | 25                                        | Show the screen on top and the face below. Zoom to the panel in use.                             |
| **Format:** b-roll montage                             | 14                                        | Cut quickly, show the shot type, keep a consistent look.                                         |
| **Format:** text-on-screen / motion graphics           | 11                                        | The text carries the meaning.                                                                    |
| Hook headline written on the first frame               | ~70% across batches                       | Every creator style adds a hook headline.                                                        |
| Hook uses a negation or warning ("Stop…", red ✕)       | 5 of 19 in batch 5                        | Covered by a template.                                                                           |
| Captions **mid-frame or mid-lower**                    | 54                                        | Captions default to _middle_.                                                                    |
| Captions at the bottom                                 | 5                                         | Bottom is reserved for the platform UI.                                                          |
| Key word in an accent colour or bigger                 | ~33                                       | Covered by the **Keyword** caption preset. Yellow is the most common accent, lime and cyan next. |
| One to three words at a time                           | ~23                                       | Covered by the **One word at a time** and **Bold pop** presets.                                  |
| Lowercase captions                                     | ~17                                       | Covered by a lowercase option.                                                                   |
| Serif type (captions or titles)                        | ~27                                       | Covered by an **Elegant serif** caption font.                                                    |
| No speech captions; on-screen text carries the meaning | ~40                                       | Covered by templates and the hook headline.                                                      |
| "Comment KEYWORD" call to action                       | ~35                                       | Covered by the **Comment CTA** end card.                                                         |
| Save, follow and series ("Part 2") endings             | common                                    | Covered by the **Save**, **Follow** and **Series** end cards.                                    |
| Numbered steps, chapters or lists                      | ~24                                       | Covered by **Chapter card** and **Step** overlays.                                               |
| Arrows, circles and red boxes                          | ~26                                       | Covered by hand-drawn **Circle** and **Arrow** annotations.                                      |
| Screen on top, face below                              | ~11                                       | Covered by the **stacked** webcam layout.                                                        |
| Video as a card on black, title above                  | 5+                                        | Covered by the **Video Card Reel** style.                                                        |
| Digital punch-in zooms                                 | ~14                                       | Less common than expected. They are used as rhythm, not on every line.                           |
| "Something changes on screen every ~3 s"               | taught directly; seen in most short reels | Covered by the `check_retention` tool.                                                           |

## Lessons creators teach (most repeated)

- **Hooks**
  - Make the hook a benefit, a warning, a challenge or curiosity, and do it in
    the first 1–3 s. Say it _and_ show it on screen.
  - Proof numbers make a hook believable.
  - Opening with a striking or strange image also works.
- **Script shapes**
  - Hook → Problem → Solution → CTA.
  - Hook → Context → Tension → Pivot → Payoff, with an open loop.
  - HSERIA: Hook, Superhook, Explain, Rehook, Illustrate, Apply.
  - Before-After-Bridge, PAS, numbered lists, and a re-hook mid-video.
- **What to cut**
  - Cut generic openers ("hi guys, welcome back"), filler words and vague
    advice.
  - Keep **one** call to action, not a pile of them.
- **Filming**
  - Shoot sequences: wide, medium, close, detail or POV.
  - Change the angle at each section of the script.
  - Get more footage than you need, and frame off-centre.
- **Brand:** use the same fonts and one accent colour so you are recognisable.
- **Authenticity:** some creators warn against over-editing, so a natural style
  is needed too.

## What was added to ScreenFlow Studio

- **Import any video:** MP4, MOV, WebM or MKV from a phone or camera, not only
  recorder folders. The audio inside the file is used as the voice.
- **Auto edit styles, each with a professional playbook:**
  - Seven creator styles: Talking-head Reel, Educational Explainer, Podcast
    Clip, Vlog, YouTube Talking-head, Video Card Reel, and Light / UGC.
  - A new screen style, Screen Tutorial Reel, joins the existing ten screen
    styles.
  - Shared _creator principles_ from this research are given to Claude with
    every one of them.
  - The offline rules apply:
    - full-bleed framing,
    - hook headline,
    - jump cuts,
    - a slow push-in alternating with a quick punch-in per sentence,
    - caption style,
    - audio cleanup.
- **Framing:** a _Fill frame (cover)_ option with crop focus, and a stacked
  webcam layout (screen on top, face below).
- **Captions**
  - Presets: Classic, **Keyword** (mark the key word `*like this*`, otherwise
    it is picked automatically), **One word at a time**, **Bold pop**
    (spoken word highlighted), **Karaoke** and **Minimal**.
  - Positions: top, middle, or bottom (bottom sits above the app UI in 9:16).
  - Options: highlight colour, UPPERCASE or lowercase, serif font.
- **Text templates**
  - Hook headline, "Stop doing this ✕", and a header that stays for the whole
    video.
  - End cards: Comment CTA, Save for later, Follow, and Series.
  - Chapter card and proof badge.
  - Hand-drawn **Circle** and **Arrow** annotations that draw themselves on.
- **Safe-area guides for 9:16** show where Reels, TikTok and Shorts put their
  caption and buttons.
- **Claude tools:**
  - `transcribe_audio`: local Whisper transcription that stages captions.
  - `get_style_playbook`.
  - `find_dead_air`.
  - `check_retention`: finds stretches with no visual change for more than
    about 3 s.
  - `review_script`: flags a generic opener, a slow hook, filler words, too
    many or no calls to action, and vague advice.

## Added in the second pass

- **List overlay** (text kind `list`). Items appear one by one. Lines starting
  `✓` get a green mark, lines starting `✕` a red one, and other lines are
  numbered. Templates: _Do / Don't list_ and _Numbered list_.
- **Count-up proof number** (text kind `counter`), for example
  `2.4K → 3.7M views`.
- **Sound effects.** They are generated locally, so nothing is downloaded and
  there is no copyright issue:
  - a pop when text appears or on a quick punch-in,
  - a whoosh on slower zooms,
  - an optional click on cuts.

  They play in preview and are mixed into the export. They are on by default
  in the energetic creator styles. Claude tool: `set_sound_effects`.

- **Hook slot:** _Next 2/3/5 s → start_ copies the payoff or best moment to the
  very beginning. Claude tool: `add_hook_clip`.
- **Brand accent:** one colour applied to caption highlights, counters and
  annotations, and remembered for new templates. There is also an _@handle
  watermark_ template.

## Added in the third pass (latest on-device AI)

- **Person segmentation.** Uses Google MediaPipe Tasks Vision 1.2.0 with the
  selfie segmenter model. It runs in the browser on the GPU (falling back to
  CPU), and the model and WASM ship with the app, so the video never leaves the
  device. What it can do:
  - replace the background with a blur, a solid colour or an image;
  - put text **behind the person** (a _Behind person_ toggle on any text, and
    an "Add big text behind me" button).

  Preview, export and Claude's previews all use the same matte.

- **Image cards.** Screenshots, proof or photos, or the _current video frame_,
  shown in a **phone mockup** (with a dynamic island), a browser window, a
  card, or with no frame. Each card can pop in, slide up or fade, and can be
  tilted, resized and moved.
- **Music library**
  - **Generated tracks:** five moods (lo-fi, upbeat pop, corporate, cinematic,
    hip-hop), composed and synthesized on the device for the video's length.
    They are royalty-free and come in with voice-friendly volume and ducking.
  - **AI music from a prompt:** Meta MusicGen (small) through transformers.js,
    running locally on WebGPU or WASM. The model is downloaded once and cached.
- **Shot-list planner** (_Plan_ tool). Turns an idea or script into:
  - 5 hook options and a structure for the format;
  - one shot per line, with the shot type, on-screen text, timing and a
    filming note;
  - a single call to action, a script review, and a pre-filming checklist.

  Shots can be ticked off as filmed, the list can be copied, and _Ask Claude
  to improve_ sends it to Claude. Claude tool: `plan_shots`.

- **Paused preview shows overlays settled.** A just-added text or card is
  visible at the playhead right away instead of sitting at the transparent
  first frame of its fade-in. Overlays are also clamped to the end of the
  recording.

## Not built yet

- Automatic angle or crop change at script sections. Today this happens
  through the planner's notes and punch-ins.
- A shared b-roll bin across projects.
