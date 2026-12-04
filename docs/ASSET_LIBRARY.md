# Gaming asset library: game profiles, registry, consistent characters

The asset system behind the gaming story engine. Each game style is an
independent **profile** (a folder with an adapter). The **library** holds
every reusable asset with its origin and licence on record. **Cast sheets**
keep characters identical across scenes and episodes.

Everything runs locally. The library lives in `~/.screenflow/assets/library`
and never in the repo. The repo holds only code, cast sheets and the list of
verified download sources.

```bash
pnpm story:assets build              # procedural assets for every profile + shared data + audio
pnpm story:assets fetch              # verified downloads (pinned, licence on record)
pnpm story:assets cast build         # build every character from its sheet
pnpm story:showcase                  # render a sample video per profile
pnpm story:assets verify             # schema + file hashes for every asset
pnpm story:assets cast check         # is every built character still what its sheet says?
```

## Layout

| Path                                                      | What                                                                                                |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `pipeline/story/games/<id>/profile.json`, `adapter.py`    | a game profile: description, rig types, scale, import formats, legal notes, cast                    |
| `pipeline/story/blender/engine/`                          | the shared engine (skeleton, bone mapping, clips, retargeting, faces, presets, VFX, library access) |
| `pipeline/story/blender/asset_job.py`                     | the one Blender entry point: `build`, `cast`, `showcase`, `inspect`, `import`                       |
| `pipeline/story/library/registry.mjs`                     | record schema, `registry.json` index, hashes, versions, cast locks                                  |
| `pipeline/story/library/audio.mjs`                        | procedural SFX and music (seeded JS synthesis to WAV)                                               |
| `pipeline/story/library/sources.json`                     | the only places downloads come from, with pins and licences                                         |
| `pipeline/story/library/cast/*.json`                      | character sheets (2 per profile)                                                                    |
| `pipeline/story/assets.mjs`, `showcase.mjs`, `pytest.mjs` | the CLIs                                                                                            |
| `~/.screenflow/assets/library/<asset-id>/asset.json`      | one record per asset, next to its files                                                             |
| `~/.screenflow/assets/library/registry.json`              | the index (one summary line per asset)                                                              |

## Game profiles

| Profile     | Characters                                                                                       | Environment                                                     | Props                               | Downloads used                                      |
| ----------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------- |
| `minecraft` | block rigs (classic 4 px, slim 3 px arms) wearing standard 64×64 skins, two layers, face overlay | voxel meadow: terrain, path, pond, trees, cottage; 13 textures  | voxel sword, pickaxe, axe, torch    | none                                                |
| `roblox`    | original R15 (15 parts) and R6 (6 parts) with Roblox part names, plastic look, accessories       | studded baseplate, obby, house from parts, trees                | sword, coin                         | none                                                |
| `tactical`  | operators: helmet or cap and visor, vest, pouches, backpack, knee pads                           | training compound: walls, containers, sandbags, targets, lights | stylized rifle and pistol           | crate, ammo box, road barrier, oil drum             |
| `fantasy`   | knight (plate, tabard, cape, open helm), mage (robe, hood)                                       | castle courtyard: walls, towers, gate, well, banners, torches   | sword, shield, staff, potion, dummy | treasure chest, barrel, lantern, kite shield, rocks |
| `generic`   | any imported rig (auto-mapped), neutral mannequin                                                | photo studio with a turntable                                   | none                                | RiggedFigure, Fox                                   |

Adding a game means adding a folder. The engine discovers it
(`engine/adapters.py`) and nothing else changes. The adapter contract:

```python
recipes(ctx) -> [Recipe]              # procedural library assets this game provides
build_character(sheet, ctx) -> dict   # a cast member: armature, bone_map, height, face_unit, facing, collection, rig_record
showcase(ctx) -> dict                 # builds the sample scene: {"frames", "audio": {"music", "sfx": [[id, frame]]}, "credits": [ids]}
# optional
import_world(path, ctx)               # Minecraft worlds via Mineways OBJ, Roblox Studio OBJ/FBX exports
rig_map(armature) -> {canonical: bone}  # exact map for this game's own rig names
```

`ctx` gives the scene, a seeded RNG and the save helpers (`save_model`,
`save_file_asset`, `save_data`) that write files and the record together.
A Node test checks that every profile has these functions, a complete
`profile.json` and a sheet for each cast member.

## Skeleton, clips and retargeting

- **Canonical humanoid** (`engine/skeleton.py`): 20 bones from `root` and
  `hips` to `foot.L/R`. Character frame: faces −Y, +Z up, `.L` bones at +X.
  The rest pose is an I-pose (arms hanging down).
- **Bone mapping** (`engine/bonemap.py`): any rig maps onto it as
  `{canonical: rig bone}`.
  - Exact maps exist for R15 and R6.
  - `auto_map` handles Mixamo, the Unreal mannequin, numbered joints and
    others. It works from names, then hierarchy (limb chains, the common
    parent of the thighs, the hips→head path), then side.
  - An upright test sends quadrupeds to their own clips instead. Its rule:
    the head is well above the hips and the hips→head line is mostly
    vertical.
  - Overrides in the cast sheet fix odd names.
- **Clips are data** (`engine/clips.py`): idle, walk, run, wave, talk,
  point, cheer, jump, think, aim, swing. Each is degrees per bone in the
  character frame, plus a root offset for a 1 m hip height. Clips also
  live in the library as `shared.anim.*`.
  - Placements stack in layers: per bone, the highest active layer wins,
    with fades. For example, a wave over a walk.
  - A placement that reaches the first or last frame of a scene does not
    fade there.
- **Retargeting** (`engine/retarget.py`) works in armature space, so rotated
  and Y-up rigs work. Limbs are re-aimed from the rig's own rest pose
  (A-pose or T-pose) to the I-pose before a clip is applied.
- **Faces** (`engine/faces.py`): seven face bones (eyes, brows, a
  three-part mouth).
  - Expressions: neutral, happy, sad, angry, surprised, thinking, scared,
    smug, blink.
  - Rhubarb mouth shapes A–H and X, as bone poses.
  - Any adapter can put a face on any head.
- **Non-humanoids** keep their embedded animations. For example,
  `generic.play_embedded(arm, "Walk", …)` loops the Fox's own clip in the NLA.

## The asset record

`asset.json`, validated by `registry.mjs` (`validate()`), with `pnpm story:assets verify` over the whole library:

| Field         | Meaning                                                                                                                                                           |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | `<game\|shared>.<kind>.<name>` for library assets, `cast.<id>` for built characters                                                                               |
| `version`     | integer; goes up when the content changes (see "Versions")                                                                                                        |
| `kind`        | character, rig, skin, texture, expression, viseme, environment, building, map, weapon, tool, prop, accessory, animation, lighting, camera, vfx, sfx, music, model |
| `games`       | profile ids, or `["*"]` for every profile                                                                                                                         |
| `source`      | `{type: procedural\|download\|import, generator, recipe, seed, url, homepage, commit, retrieved}`                                                                 |
| `license`     | `{spdx, name, commercial, notes}`, all required                                                                                                                   |
| `attribution` | the credit line; required when any part of the licence is CC BY                                                                                                   |
| `files`       | `[{role, path, format, sha256, bytes}]`; paths are relative to the asset folder                                                                                   |
| `rig`         | `{skeleton, type, bones, faceBones, height, faceUnit, facing, grip, ...}` for anything with an armature                                                           |
| `cast`        | for characters: `{sheet, sheetSha256, inputs: {assetId: {version, sha256[]}}}`, the lock                                                                          |

File roles:

- `blend`: model.blend, the collection is named by the asset id. Scenes append it.
- `glb`: model.glb, the same model for other software.
- `png`: a texture or skin.
- `data`: data.json.
- `audio`: WAV.
- `preview`: a turnaround.
- `source`: the original downloaded or imported file, or its folder for glTF.

### Versions

A version goes up when a file hash changes. Blender writes `.blend` files
with run-specific bytes, so when a GLB of the same model exists, the
`.blend` is left out of the comparison (`stableHashes()`). Cast locks use
the same hashes.

Most models then keep their version across identical rebuilds. Some smooth
meshes still show float-level noise (about 1e-4) in the GLB between runs.
Their version can go up without a visible change.

## Sourcing rules

From the brief, enforced by code and tests:

1. Downloads come only from `library/sources.json`.
   - Khronos glTF-Sample-Assets is pinned to commit `e124e8d8…` and a
     sha256 per file.
   - Poly Haven files are checked against the md5 its API publishes, and
     their sha256 is recorded.
   - Every entry must allow commercial use, and CC BY entries must carry an
     attribution line. A Node test checks both.
2. Nothing is extracted from games. All characters, skins, textures, rigs,
   props and maps in the five profiles are generated by code in this repo,
   and their records say so: CC0, "Original ScreenFlow procedural asset".
   - Rejected on purpose: Khronos CesiumMan (its texture contains a logo
     trademark), and a Poly Haven model whose look did not fit (the
     "barrel" was a hazard-marked oil drum, so it moved to tactical and
     fantasy got the wooden wine barrel).
3. Imports need their origin and licence. `pnpm story:assets import`
   refuses without `--license`, `--license-name`, `--commercial yes|no` and
   either `--source-url` or `--own`.
4. Credits travel with the asset.
   - A character built from CC BY assets inherits their attribution.
   - `showcase.mjs` writes `credits.txt` for every downloaded asset a scene
     used.
   - The generic sample burns its credit lines into the frame.

## Consistent characters

A cast sheet (`library/cast/<id>.json`) is the single description of a
character:

- profile and rig type;
- skin or look;
- face;
- props;
- voice (Piper model and speaker);
- personality;
- for imported rigs, the source asset and bone overrides.

```bash
pnpm story:assets cast build kip     # → cast.kip: character.blend + .glb + turnaround.png + lock
pnpm story:assets cast check         # current / stale (with the reason) / not-built; exits 1 if any is stale
```

Scenes never rebuild a character. They append `cast.<id>` from the library
(`stage.cast()`), so its appearance, outfit, proportions and textures are
identical in every scene and every episode.

The lock records the hash of the sheet and of every library asset the sheet
names. If someone edits the sheet or repaints a skin, `cast check` says
which, and the character must be rebuilt deliberately.

## Commands

```bash
pnpm story:assets build [--game <id>|shared] [--only id,id] [--force]
pnpm story:assets audio [--force]
pnpm story:assets fetch [--only id,id] [--force]
pnpm story:assets import <file> --id <id> --license <SPDX> --license-name <text> --commercial yes|no \
     (--source-url <https url> | --own) [--attribution <text>] [--kind model] [--games a,b] [--overrides bones.json]
pnpm story:assets inspect <file> [--overrides bones.json]   # meshes, triangles, size, actions, rig + bone map
pnpm story:assets world <game> <file> [--out preview.png]   # import a world/map export via the profile, render a preview
pnpm story:assets list [--game <id>] [--kind <kind>] | show <id> | verify | index | games
pnpm story:assets cast build [<id> ...] | cast check
pnpm story:showcase [--game <id>|all] [--final] [--frames 1-48] [--out <dir>]
pnpm story:test     # Node: registry, versions, cast locks, audio, sources, profiles, sheets
pnpm story:pytest   # Python: bone mapping, clips, layering
```

## Samples (rendered 2026-12-04)

`pnpm story:showcase` rendered every profile at the preview profile:
EEVEE, 1280×720, 24 fps, on the RTX 4060. Each took 40–50 s of render time
for 132–144 frames. The output is MP4 with music and SFX, plus
`contact.png`, `credits.txt` and `report.json` in
`~/.screenflow/story-showcase/<timestamp>/`. The frames were checked by eye.

- **minecraft:** Kip walks in on the path, stops and waves. Nova swings
  her pickaxe twice, the stone block breaks into bits, and she turns and
  talks. Golden hour, a torch with fire, orbit camera.
- **roblox:** Rex (R15) runs off the spawn and jumps up three platforms. A
  coin pops and he cheers. Pip (R6) waves and talks. Spinning coins,
  sparkles.
- **tactical:** Vega walks in with the rifle raised and holds aim. Three
  muzzle flashes, and three targets flip down with dust. Kato watches with
  a pistol, then turns and talks.
- **fantasy:** Brann walks to the training dummy and strikes it twice (it
  wobbles, dust), then cheers with sword and shield. Lyra thinks, then
  points her glowing staff and sparkles fall on the treasure chest.
  Torches burn on the gate wall.
- **generic:** the mannequin on the turntable waves, points and thinks.
  RiggedFigure (imported, auto-mapped) walks in and cheers with the same
  clips. The Fox circles behind on its own Walk clip. CC BY credits appear
  on screen.

## Limits (honest list)

- Characters use rigid skinning: each part moves with one bone, with no
  bending at the joints. That is right for block and part-built styles. It
  is simple for the smooth styles.
- Held props are attached at a posed frame (`stage.hold`). They follow the
  hand but are not driven by inverse kinematics, so two-handed poses only
  line up for the pose they were attached in.
- Minecraft world import (`import_world`) needs a Java Edition world.
  Bedrock worlds must be converted first, and none is installed on this PC.
  It was tested with Mineways' built-in Block Test World (`pnpm story:assets
world minecraft mw.obj`: 49 objects, 48,148 triangles, 101 × 111 m,
  preview rendered), not with one of your worlds. Mineways exports use its
  bundled block textures, so treat such renders as tests: they are not
  library assets.
- Roblox import of real Studio exports (`rig_map`, `import_world`) is
  written but not tested with a real export. That needs your Studio
  sign-in, which you do yourself.
- Poly Haven props are realistic and sit next to stylized characters. They
  are optional: scenes skip them when they are not in the library.
- Procedural audio is simple synthesis: good placeholders, not production
  sound design.
