# Animation engine: storyboard to animated 3D scenes

The second half of the story pipeline. A checked storyboard
([`STORYBOARD.md`](STORYBOARD.md)) is scheduled into frame-accurate scene
specs, and each scene is built, checked and rendered by headless Blender from
reusable library assets. The output is real 3D animation: rigged characters
that walk, climb, sit, fight and talk in lit, procedural environments, filmed
by moving cameras. It is not stills with zooms.

```
board.json ─ timing.mjs (frames, tracks, cameras) ─┬─ scene s1 ─ Blender: template → build → QA → save .blend → render
                                                   ├─ scene s2 ─ (same, its own process)
                                                   └─ manifest.json (what was rendered, from what)
          frames ─ black/flat check ─ FFmpeg (video + mixed sound) ─ storyboard.html
```

## Commands

```bash
pnpm story:board render <board.json>                      # animatic: 640×360, 12 fps
pnpm story:board render <board.json> --quality preview    # 1280×720, 24 fps
pnpm story:board render <board.json> --resume <dir>       # only changed, failed or missing scenes
pnpm story:board render <board.json> --resume <dir> --scene s2   # that scene again
pnpm story:board render <board.json> --force              # render scenes despite QA errors
pnpm story:assets build --game shared --force             # clips, templates, Actions, VFX
```

## What characters can do

Every action is one entry in
[`vocab.mjs`](../pipeline/story/storyboard/vocab.mjs) (`ACTIONS`) and one
clip on the canonical skeleton in
[`moves.py`](../pipeline/story/blender/engine/moves.py) and
[`clips.py`](../pipeline/story/blender/engine/clips.py). Imported humanoid
rigs, Minecraft-style rigs and R15/R6 rigs all play the same clips through
the retargeter.

| Group                 | Actions (clips)                                                                                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Moving                | `idle`, `walk_to`, `run_to`, `sprint_to`, `enter`, `exit`, `jump` (to a mark), `fall` (to a lower point), `climb` (a ladder)  |
| Sitting and standing  | `sit` (on a seat), `stand_up`, `knock_down`, `get_up`                                                                         |
| Talking and listening | `talk` (automatic on lines), `listen` (automatic for the others), `look_at`, `turn_to`, `nod`, `shake_head`                   |
| Objects               | `pick_up`, `hold`, `give` (hand to hand), `drop` (falls to the ground), `place` (appears)                                     |
| Fighting              | `punch`, `kick` (the target reacts with `hit_react`), `block`, `hit_react`, `knock_down`, `get_up`                            |
| Emotion               | `emote` with scared, surprised, sad, happy or angry: a face and an additive body layer (cower, startle, slump, bounce, tense) |
| Gestures              | `wave`, `point`, `beckon`, `cheer`, `clap`, `think`, `shrug`, `facepalm`, `cross_arms`, `hands_on_hips`, `look_around`        |
| Game actions          | `mine` (the block breaks and is removed), `swing`, `aim`, `place`, `push`, `open_door`, `close_door`                          |

Automatic behaviour in dialogue: the speaker looks at the listener, the
others play `listen` and look at the speaker, and a strong emotion on a line
adds a hint of body language (45 % of the emotion layer).

## How motion is put together

- **Layers.** Base (locomotion, idle, sit), full body (one-off actions),
  upper body (gestures over walking) and additive (emotions).
- **Blending.** Base clips crossfade over 6 frames, with the previous clip
  held at full weight while the next fades in. Other layers fade in and out.
- **No foot sliding.** A walk or run plays at the speed its stride covers:
  `rate = speed / natural_speed(clip, hip height)`, clamped to 0.55–1.9.
- **Inverse kinematics.** Two-bone arm IK with an elbow pole for reaching
  (door handles, items, the other character's hand in a give). One-piece
  arms (block rigs) aim at the target.
- **Look-at.** The head (70 % yaw, 80 % pitch) and chest follow a point. The
  neck is clamped to 75° yaw and 30° pitch. Past 65°, the body turns first.
- **Foot placement.** A ground lock moves the hips so the lowest leg point
  stays where it is at rest. When lying down, the whole body is used. Limbs
  lying flat rest on their thickness, at rest and when posed.
- **Seats.** A pin holds the hips at seat height while sitting.
- **Objects.** A held item is attached to the hand bone. A drop is released
  from the hand and falls with gravity and one bounce. A give moves it from
  one hand to the other at the contact frame.
- **Positioning.** Every position is put on the ground by ray casts.
  Characters are hidden from these rays so they never stand on each other.
  Walks get a sample every 0.4 m (slopes, platforms), step up at most
  0.55 m (not onto benches) and detour round scenery. Obstacles are checked
  at 15 %, 27 %, 50 % and 80 % of the character's height.
- **Collisions.** Scenery is tested on the way. Character overlaps and walls
  are measured by the QA after the build.

Talking is covered in [`DIALOGUE_AUDIO.md`](DIALOGUE_AUDIO.md):

- mouths driven by bones, shape keys or a texture;
- head moves on stressed words and questions;
- listener nods and reactions.

## Places characters use

Each environment lists what can be used in its game profile
(`environments.<id>.interactives`); each one is also a mark:

- **door**: `object`, `hinge`, `open` (degrees), `handle`, `front`, `back`.
  A door opened from inside (`back`) swings the other way, and the hand
  reaches the inside handle.
- **seat**: `at`, `front`, `facing`, `height`.
- **ladder**: `base`, `top`, `exit`, `facing`.

| Environment                  | Door           | Seat    | Ladder                       |
| ---------------------------- | -------------- | ------- | ---------------------------- |
| `minecraft.env.meadow`       | `cottage_door` | `bench` | `tower_ladder` (4 m lookout) |
| `roblox.env.obby-park`       | `house_door`   | `bench` | `truss` (12-stud lookout)    |
| `generic.env.backyard` (new) | `cabin_door`   | `bench` | `ladder` (2.5 m lookout)     |

## Cameras

A shot names a `camera.preset`; the schedule fills in its defaults
(`withPreset`). Presets are in
[`cameras.py`](../pipeline/story/blender/engine/cameras.py):

| Preset          | What it does                                                                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `establishing`  | Very wide and high, settling down and in. The group's spread fits the frame.                                                                             |
| `closeup`       | Head and shoulders, sized by the head (block heads are big).                                                                                             |
| `over_shoulder` | Behind `over`'s shoulder on the subject's eyes. Takes whichever shoulder has clear sight lines. Uses the real head height, so it works when `over` sits. |
| `tracking`      | Side-on, travelling with the subject. Takes the clearer side, or rises, or comes nearer.                                                                 |
| `first_person`  | Rides on the head bone: it turns with look-at and bobs with the walk.                                                                                    |
| `third_person`  | Behind and above, like a game camera, with smoothed turns.                                                                                               |
| `reveal`        | Starts low and close behind the subject, rises and pulls back wide.                                                                                      |
| `slow_dolly`    | A slow eased push in.                                                                                                                                    |
| `orbit`         | Circles the subject.                                                                                                                                     |
| `action`        | Low, wide lens, handheld shake, room above the head for jumps and fists.                                                                                 |

Before a camera is kept, the director checks it against the real scene:

- rays from the subject to the camera along its whole path;
- how much of the frame scenery near the camera covers (more than 30 % is
  rejected).

It turns to the nearest clear angle and logs it ("mc_leaves was in the way,
turned from 65° to 90°"). Doors that open are not walls.

## Worlds

[`world.py`](../pipeline/story/blender/engine/world.py), driven by
`scene.world` in the board:

- **Time of day**: `hour` (0–24 or a name such as `sunset`) and optional
  `hourEnd`. The sun angle and colour, sky and ambient are keyed over the
  scene, so dusk turns into night while it plays.
- **Fog**: `fog` (density per metre) and `fogColor`, as a height-fog volume.
- **Weather**: rain, snow, leaves, fireflies, dust and embers, as baked
  Blender particle systems. They are pre-rolled so they are already falling
  on frame 1, and `count` particles are alive at any moment.
- **Style**: `minecraft` (closest-pixel textures, crisp shadows), `roblox`
  (smooth plastic, soft shadows), `generic`, `fantasy`, `tactical`. Each sets
  the colour look, sun softness and exposure.
- **Environments** are procedural and built once into the library: the
  voxel meadow (cottage, door, bench, ladder tower), the stud obby park
  (house, door, bench, truss tower, platforms) and the new backyard (cabin,
  door, bench, lookout, crates, lamps that light at night, fence, trees,
  rocks).

## Reuse and consistency

- **Templates.** Each scene starts from `shared.template.<style>/template.blend`
  (render settings, colour look, sun, sky), not a blank file.
- **Actions.** `shared.actions.canonical/actions.blend` holds every clip as an
  asset-marked Blender Action, for use by hand in Blender.
- **Asset IDs.** Characters (`cast.<id>`), environments, props and sounds are
  library IDs with versions. A storyboard records the cast version it was
  planned with, and the check warns when the library has moved on.
- **Scale and continuity.** Characters keep the rig height from their cast
  sheet; Roblox parts are 0.28 m per stud. A scene that follows another at
  the same place and time must start people where they stopped; a change of
  light is treated as a time cut.

## Scenes are independent

`render` runs one Blender process per scene and keeps `manifest.json` in the
output folder. For each scene the manifest records:

- the hash of what made its frames: the scene spec, the render settings and
  every engine and game-adapter source file;
- whether it rendered, its QA counts and its frame check;
- the error, if any.

A scene that fails is reported with the exact command to render it again;
the others are kept. `--resume` re-renders only what changed or failed.
`scenes/<id>.blend` is the built scene: open it in Blender to look around.

## Visual checks

[`qa.py`](../pipeline/story/blender/engine/qa.py) runs on the built scene
before rendering (`scenes/<id>.qa.json`). A scene with errors is not rendered
unless `--force`.

| Check             | Error / warning                                                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Floating, sinking | Lowest deformed vertex vs the ground under the character: warning past 6 % / 8 % of height, error past twice that. Jumps, falls and climbs are exempt.           |
| Clipping          | Character into a wall (≥ 24 triangle pairs) is an error; character into character is a warning. Climbing, sitting, doors and mining are exempt from wall checks. |
| Textures          | Image nodes with no image or a missing file (renders pink).                                                                                                      |
| Rigs              | Non-finite or stretched body bones (> 5 %), bones off their parent, a body that explodes. Face bones scale on purpose and are not checked.                       |
| Framing           | Subject behind the camera or out of the picture, a head cut off, the camera inside a character.                                                                  |
| Frames (after)    | Black (average luma < 18) and flat (one colour) frames, from FFmpeg `signalstats`.                                                                               |

## Samples (rendered and inspected)

Three original stories, each about 25 s, in
[`pipeline/story/stories/`](../pipeline/story/stories/):

| Story                           | Shows                                                                                                                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `minecraft-race-to-the-lookout` | mining a block, sprinting, over-the-shoulder, a ladder climb, cheering, opening a door, late sun into dusk, falling leaves, orbit, reveal |
| `roblox-obby-rematch`           | jumping up platforms, a fall, close-ups, sitting on a bench, a punch, a knock-down and getting up, rain, action and tracking cameras      |
| `generic-lantern-night`         | sitting, opening a door from inside, a give, climbing, a first-person view, fireflies and lamps from dusk into night                      |

## Limits (honest)

- Clips are procedural keyframes on the canonical skeleton, not motion
  capture. They read clearly at animatic and preview size. They are stiff
  next to hand animation.
- Routing makes one detour per walk. A destination right against an
  obstacle (closer than 0.7 m) is not routed round it, so stage people on
  the open side.
- Weather particles are baked per scene. Rain at preview size reads as
  streaks; it does not wet surfaces.
- The rain sample's "overcast" sky stays bright.
- `--quality final` (1080p, 64 samples) works but was not reviewed for these
  samples.
