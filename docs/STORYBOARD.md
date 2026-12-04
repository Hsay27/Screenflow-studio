# Script to storyboard

The script-to-storyboard engine for the gaming story engine
([`GAMING_STORY_ENGINE.md`](GAMING_STORY_ENGINE.md)). It turns a story script
written in plain text or Markdown into a production plan: a versioned
storyboard JSON that is checked before anything expensive is rendered.
From that plan it makes a readable storyboard page and a low-resolution
animatic.

```
script.md ──draft (rules)──▶ board.json ──refine (Claude Code, /storyboard)──▶ board.json
                                                    │
                     check: schema, assets, cast, actions, staging,
                     fidelity to the script, continuity, cameras, length
                                                    │
              render: Piper voices ─ Rhubarb lip sync ─ frame schedule ─ Blender (EEVEE)
                                                    │
     animatic.mp4 + animatic.wav, storyboard.html / .md, board/*.jpg, report.json
```

Story interpretation runs in your own Claude Code session through the
`/storyboard` slash command ([`.claude/commands/storyboard.md`](../.claude/commands/storyboard.md)).
There is no model API and no paid service. The rules-only `draft` works
without Claude at all; Claude makes the draft good.

## Commands

```bash
pnpm story:board draft  pipeline/story/stories/minecraft-diamond-problem.md   # writes *.board.json
pnpm story:board catalog --game minecraft     # cast, environments + marks, props, clips, audio, effects
pnpm story:board check  <file.board.json>     # exit 1 when something would break a render
pnpm story:board voices <file.board.json>     # dialogue only: voices, word timings, mix, subtitles, checks
pnpm story:board render <file.board.json>     # checks, then dialogue, animation, subtitles, storyboard
pnpm story:board render <file.board.json> --stills          # one picture per shot, no video
pnpm story:board render <file.board.json> --quality preview # bigger and slower; "final" when asked
pnpm story:board render <file.board.json> --clips           # also scene clips + edit plan for pnpm story:edit
pnpm story:board commit <file.board.json>     # record the episode in its series bible
pnpm story:board bible  kip-and-nova          # what the series remembers
```

In Claude Code: `/storyboard pipeline/story/stories/roblox-obby-showdown.md render`.

Output goes to `~/.screenflow/stories/<story id>/<timestamp>/`, never to the
repository. `render` refuses to start while `check` reports an error.

## Script format

Everything is optional and the styles can be mixed:

```markdown
# The Diamond Problem

Game: Minecraft Format: short Aspect: 9:16
Series: Kip and Nova Episode: 1 Logline: ...

## Characters

- Kip: curious explorer who never reads the instructions

## Scene 1: The meadow at sunset (or INT./EXT. headings, or "Scene 2 - ...")

Nova mines the stone block by the path. Kip runs to the clearing.
KIP: (excited) Nova! I found a diamond! (also: Kip (excited): ..., **Kip:** ..., screenplay style)
NARRATOR: And that is how ... (or a > blockquote)
[SFX: pop] [MUSIC: tense] [VFX: sparkles] [CAMERA: close-up on Nova] [SHORT: the reveal] [PAUSE: 2]
```

Any other line is action prose. The rules read verbs ("runs to", "gives the
pickaxe to", "swings at", "looks confused"), emotions, times of day, moods,
sounds and effects from it. A cue on the same line as a sentence belongs to
that sentence's beat.

The examples are in [`pipeline/story/stories/`](../pipeline/story/stories/):

- `minecraft-diamond-problem.md`: a 9:16 short, episode 1 of a series;
- `roblox-obby-showdown.md`: a short with an action the renderer cannot do;
- `adventure-lantern-keepers.md`: a generic two-scene 16:9 episode.

Each has a refined `*.board.json` beside it.

## The storyboard (version 1)

Schema: [`pipeline/story/storyboard/storyboard.v1.schema.json`](../pipeline/story/storyboard/storyboard.v1.schema.json)
(JSON Schema 2020-12, `"schema": "screenflow.storyboard", "version": 1`). A
new version gets a new schema file and a migration; old boards keep working.

| Part                 | What it holds                                                                                                                                                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| top level            | id, title, game profile, format (short or episode), aspect, series and episode, logline, `source` (script path and hash)                                                                                                                                                       |
| `characters`         | personality, cast sheet (`cast`: appearance), `voice` (Piper model and speaker, rate), aliases, relationships, starting inventory                                                                                                                                              |
| `locations`          | environment id from the game profile, description                                                                                                                                                                                                                              |
| `items`              | things that can be held, given and dropped, with their asset                                                                                                                                                                                                                   |
| `scenes[]`           | location, time of day, lighting preset, atmosphere, mood, music, props, `cast` (start position, facing, emotion, holding), continuity notes, `transition` into the scene (cut, crossfade, dip, wipe; used by `story:edit`)                                                     |
| `scenes[].shots[]`   | `camera`: size (extreme_wide … extreme_closeup), subject (character, group, mark, prop or `[x, y, z]`), angle (relative to the subject's facing unless `world`), elevation, move (static, dolly_in/out, orbit, crane_up/down, truck, follow, handheld), lens; estimated length |
| `shots[].beats[]`    | kind (dialogue, narration, action, pause), the line's text exactly as written and its `source.line`, character, emotion, actions, sound and visual effects, highlight                                                                                                          |
| `cuts`, `edit`       | lines left out (each with a reason), changed lines (`edit.reason`)                                                                                                                                                                                                             |
| `shorts`             | 15–58 s windows (from beat, to beat, hook, seconds)                                                                                                                                                                                                                            |
| `estimates`, actuals | estimated seconds from word counts and walking distances. After a render: the measured seconds per beat, shot and scene                                                                                                                                                        |
| `plan`               | who interpreted it (`rules` or `claude-code`) and a list of revisions                                                                                                                                                                                                          |

Positions are a named **mark** from the environment (for example
`cottage_door`, `platform_3`, `well`), a character id, a prop id, or
`[x, y, z]` in metres. Marks live in each game profile under
`environments.<id>.marks`.

## The checks (before rendering)

`check` and `render` run [`preflight.mjs`](../pipeline/story/storyboard/preflight.mjs).
Errors stop a render, warnings are questions, notes are information.

- **Schema:** any error gives the JSON path, and the other checks wait.
- **Assets:** missing from the library, the wrong kind, or not made for this
  game (profiles can `borrow` from others).
- **Characters:**
  - a name that looks like a typo of another ("did you mean");
  - no cast sheet, a cast for another game, a cast not built, or built from
    an old sheet;
  - appearance or voice that differs from the series bible;
  - no voice, or two characters sharing a voice;
  - a speaker who is not in the scene;
  - an emotion on a character whose rig has no face.
- **Actions:** the action is not supported (with the nearest supported
  one), the actor is absent, a needed target or item is missing, the clip
  is missing, or the actor is aimed at itself.
- **What a character can do from where it is:** `open_door` on something
  that is not a door (or `sit` on something that is not a seat, `climb`
  something that is not a ladder), standing up when not sitting, getting up
  when not knocked down, walking or climbing while still sitting or lying,
  falling upwards, a punch or kick at something that is not a character.
- **Staging:**
  - an unknown mark (with the nearest name), an unknown prop or item, two
    characters on one mark;
  - `follow` on something that is not a character;
  - a position jump between scenes at the same place and light (a change
    of time of day is a time cut);
  - an over-the-shoulder shot without `over`, or a first-person, third-person
    or tracking shot without one character to follow;
  - **someone between the camera and the subject**, or hiding a member of a
    group shot. The scheduler turns the camera to the nearest clear angle,
    and the check says so.
- **Fidelity to the script:** every spoken line is matched to its script
  line. A dropped, changed, invented, reordered or re-assigned line is an
  error unless it has a reason (`cuts`, `edit.reason`).
- **Continuity:** an item used before it is owned, inventory that does not
  match the bible, a changed look, voice or relationship.
- **Length:** a Short over 3 minutes (error) or over 60 s (warning), a very
  short episode, long shots, Shorts that point at missing beats.

During the render the director also casts rays against the real scene. If a
wall, a well or a glow is between the camera and its subject, it turns the
camera and the render log says which shot.

## Continuity across episodes

Each series has a bible in `~/.screenflow/stories/series/<series>/bible.json`.
It holds characters (look, voice, relationships), places seen, events and
inventory, and keeps a snapshot per episode. `draft` applies the bible from
before this episode, so inventory carries over. `check` compares against
it. `commit` records the approved episode and replaces it if it is
committed again. `bible <series>` prints the recap.

## Rendering

- **Dialogue:** every line made first (Windows speech, Piper, ElevenLabs
  only when you switch it on, or your recordings), timed word by word,
  lip-synced and cached. Scenes then last as long as the speech. See
  [`DIALOGUE_AUDIO.md`](DIALOGUE_AUDIO.md).
- **Schedule:** [`timing.mjs`](../pipeline/story/storyboard/timing.mjs) turns
  the board into frame-accurate scene specs: positions, walk and run paths,
  turns, clips, expressions, holds and drops, cameras, captions, sounds and
  effects.
- **Scenes:** [`director.py`](../pipeline/story/blender/engine/director.py)
  builds each scene in its own Blender process from its style template and
  the library, checks it, saves it and renders it. Failed scenes are
  rendered again on their own (`--resume`, `--scene`). The animation
  engine, cameras, worlds and visual checks are described in
  [`ANIMATION_ENGINE.md`](ANIMATION_ENGINE.md).
- **Sound:** FFmpeg mixes voices, effects, music and ambience (the bed
  ducks under speech). Word-timed subtitles are burned in, and the
  dialogue is checked on the delivered track.
- **Scene clips (`--clips`):** one MP4 per scene with its own sound (no
  music, no slate, no burned-in subtitles) and `clips/edit-plan.json`, for
  editing the episode in ScreenFlow Studio with `pnpm story:edit`
  ([`STORY_EDIT.md`](STORY_EDIT.md)).

The animatic is EEVEE at 640×360 (or 360×640), rendering every second frame
for 12 fps. On the RTX 4060 laptop a 30-second short takes about one minute.

`storyboard.html` has one card per shot: picture, camera, beats, lines,
sound, effects, and estimated and measured times. `storyboard.md` is the
same as text.

## Limits (honest)

- The rules-only draft is a starting point. Staging, shot choice and
  readings need the Claude Code pass. Three example scripts are tested, not
  a corpus.
- The animatic shows staging, timing and framing. Its look is not final:
  `--quality final` exists but has not been reviewed.
- The camera does not detect props hidden by scenery. The scheduler handles
  only characters; the director's rays handle scenery.
- Actions are the 46 in [`vocab.mjs`](../pipeline/story/storyboard/vocab.mjs).
  Anything else must be mapped to one of them (the check suggests which).
- Imported rigs without a face (Fig) cannot show emotions; the check says so.
