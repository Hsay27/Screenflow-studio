# YouTube production: episodes, Shorts, thumbnails and text

The last stage of the gaming story engine. A checked storyboard goes in. Out
come a long-form video, its Shorts, thumbnails and the YouTube text, in one
folder for your review. Previews are made first. The final render starts only
when the previews pass their checks. **Nothing is ever uploaded.**

## How you use it

```bash
# 1. a storyboard: /storyboard pipeline/story/stories/my-episode.md   (in Claude Code)
# 2. queue the episode, with this episode's own length and Shorts count
pnpm story:produce add pipeline/story/stories/my-episode.board.json --minutes 6-8 --shorts 3-5
# 3. run it (resumable: run again after any stop or fix)
pnpm story:produce run --next
pnpm story:produce status <job>
```

In Claude Code, `/produce <board or job> --minutes 7 --shorts 5` runs these
steps. It also rewrites the titles, descriptions, hooks and thumbnail words
with judgement (step 5 of [`.claude/commands/produce.md`](../.claude/commands/produce.md)).

**The schedule is yours.** Each `add` is one episode with its own settings.
Some weeks that's two episodes with three Shorts each, other weeks one episode
with five Shorts and a longer runtime. `--minutes` and `--shorts` set that
per episode. `pnpm story:produce settings --minutes 6-8 --shorts 3-5` changes
the defaults for new jobs. `--due 2026-12-10` and `--note` are reminders that
appear in `list`.

## Commands

| Command                                                                   | What it does                                                                                                                  |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `add <board> [--minutes 6-8\|any] [--shorts 3-5] [--short-seconds 20-60]` | Queue an episode. Also `--preview` and `--final` (draft, standard, high), `--review`, `--due`, `--note`                       |
| `run [<job> \| --next \| --all] [--until <stage>]`                        | Run or continue. `--editor own` uses your open editor (full control on); `--show-editor` shows the production editor's window |
| `set <job> [--minutes 4-6] [--shorts 5] [...]`                            | Change one queued episode's settings; what they affect is made again                                                          |
| `list`, `status <job>`                                                    | The queue; the stages of one job with times, results and problems                                                             |
| `approve <job>`                                                           | With `--review`: the previews look right, go on to the final render                                                           |
| `redo <job> <stage>`                                                      | Make a stage and the later ones again                                                                                         |
| `moments <board>`                                                         | The moments and Shorts a storyboard would give, from estimated times, before rendering anything                               |
| `settings [...]`                                                          | Show or change the defaults for new jobs                                                                                      |
| `editor`                                                                  | Open the production editor in a window: every job's projects are there to edit by hand                                        |
| `remove <job>`                                                            | Take a job off the queue (its files stay)                                                                                     |

## What gets made

| Output     | Spec                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------ |
| Episode    | 1920x1080, 16:9, 30 fps, H.264 + AAC MP4; length checked against `--minutes` (default 6–8)                               |
| Shorts     | 1080x1920, 9:16, 60 fps, H.264 + AAC MP4; 3–5 when the episode has enough good moments, 20–60 s each (`--short-seconds`) |
| Previews   | The same edit at 720p (episode at 30 fps, Shorts at 60 fps), from the preview-quality render                             |
| Thumbnails | 3 candidates, 1280x720 JPEG under 2 MB, each from a different moment                                                     |
| Text       | Titles, description, tags, hashtags, chapters, `.srt` captions; per Short: titles, description, tags                     |

Everything goes into `%USERPROFILE%\Videos\ScreenFlow Studio\Productions\<job>\`
(macOS: `~/Movies/...`):

```
<Title>.mp4                       the episode
shorts/01 <Title> - twist.mp4     each Short, with a .txt of its titles and description
thumbnails/thumbnail-1.jpg ...    and concepts.json (why each one)
previews/                         the preview versions
captions/episode.srt, short-1.srt ...
youtube.json                      everything below, in one file
titles.txt  description.txt  tags.txt  chapters.txt
REVIEW.md                         what was made, the checks, a checklist before upload
```

## The stages

A job runs these in order. Each records its result in
`~/.screenflow/production/jobs/<job>/job.json` with a key over its inputs.
On the next run, a stage whose inputs are unchanged and whose files still
exist is kept. A changed input re-runs that stage and the ones that depend
on it, nothing else. Renders reuse every unchanged scene (per-scene cache),
and voices reuse every unchanged line (voice cache).

| Stage            | Does                                                                                                                                                                                                                   |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`          | Storyboard checks. Stops when the estimated length is far from the target (under 80 % or over 120 %): fix the script, or use `--minutes any`. Videos are never padded.                                                 |
| `preview`        | The episode rendered at the preview quality (default draft), with scene clips. It is edited in ScreenFlow Studio (titles, transitions, captions, music), exported at 720p 30 fps, and validated (`edit/validate.mjs`). |
| `moments`        | Twists, emotional, funny and action moments, from the measured timings; the Shorts are picked (below).                                                                                                                 |
| `shorts-preview` | Each Short reframed for 9:16, rendered at the preview quality (only its frames), edited (hook, big captions), exported at 720p 60 fps, and validated.                                                                  |
| `gate`           | The final render starts only if the episode preview passed, its real length is inside `--minutes`, and every Short passed. With `--review` it also waits for `approve`.                                                |
| `final`          | The episode at the final quality (default high), exported at 1920x1080 30 fps, and validated.                                                                                                                          |
| `shorts-final`   | Each Short at the final quality, exported at 1080x1920 60 fps, and validated.                                                                                                                                          |
| `thumbnails`     | Concepts from the strongest moments, a Blender still of each, finished with text and the logo.                                                                                                                         |
| `metadata`       | Titles, description, tags, hashtags, chapters from the final cut, credits, captions, the Shorts' text.                                                                                                                 |
| `deliver`        | `REVIEW.md`.                                                                                                                                                                                                           |

### Quality presets

| Preset     | Episode render                                                       | Short render                       | Use                                          |
| ---------- | -------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------- |
| `draft`    | EEVEE 640x360, 4 samples, 15 fps                                     | EEVEE 360x640, 4 samples, 15 fps   | Story, timing, framing and sound, in minutes |
| `standard` | EEVEE 1280x720, 16 samples, 30 fps                                   | EEVEE 720x1280, 16 samples, 60 fps | A watchable cut                              |
| `high`     | This PC's final profile (`pnpm story:hardware`) at 1920x1080, 30 fps | The same at 1080x1920, 60 fps      | Upload                                       |

The editor always exports at the delivery frame rate. Draft frames are held,
so a draft preview plays at the right speed with the right sync.

## Moments and Shorts (`production/moments.mjs`)

Every beat is scored from what the storyboard says happens: its words,
emotion, delivery, actions, effects and sounds. The reasons are recorded.

- **twist:** surprised reactions; "wait", "it was you", "all along", "no way"; reveal shots; the narrator; "?!".
- **emotional:** sad, scared or angry beats; whispered or quiet lines; "sorry", "promise", "thank you", "afraid".
- **funny:** smug or laughing lines; "oops", "seriously", "definitely"; facepalms and shrugs; comic sounds.
- **action:** jumps, runs, swings, hits and falls; visual effects; impact sounds.

A Short is a window of whole beats, 20–60 s long, chosen like this:

- **Opening:** something strong happens in its first 3 seconds.
- **Peak:** it has a peak worth watching to the end.
- **Ending:** it gets a bonus for ending with its scene or on a reaction. It
  is penalised for ending on a question answered just after it, or for
  starting on an answer to a question it cuts off.
- **Scene changes:** fewer is better.

The best non-overlapping windows are picked. When fewer than the minimum are
good enough, it makes fewer and says so (`REVIEW.md`, `status`).
`pnpm story:produce moments <board>` shows the choice before anything is
rendered. `overrides.json` → `shorts` replaces the choice.

### Vertical framing (`production/reframe.mjs`)

Shorts are not crops of the 16:9 video. The storyboard is planned again for
9:16, and Blender renders the scene from the new cameras:

- Each shot is re-cut around whoever is talking or acting.
- Dialogue gets a medium close-up on the speaker. A strong emotion gets a
  close-up, with a slight push in.
- Travel gets a full shot that follows the character. A big action gets a
  full shot.
- A line shorter than 1.6 s between two lines by the same person stays on
  that person.
- The same framing twice in a row becomes one shot.

The whole scene is built, so everyone stands where the story put them at
that moment. Only the Short's frames are rendered, at 60 fps.

The Short's edit opens straight on its first moment. There is no title card
and no fade-in. Instead:

- a hook headline for the first 2.5 s;
- `bold-pop` captions: three big words at a time, with the spoken word
  highlighted, above the Shorts buttons;
- the channel name at the top;
- quieter music, ducking under speech;
- "Full episode on the channel" over the last 2 s.

All of these are in `brand.json` under `shorts`.

## Thumbnails (`production/thumbnails.mjs`)

Up to three concepts, each from a different moment (one per kind first).
Each frames the faces:

- a close two-shot when someone else is in the scene, else a close-up;
- the real moment: the same positions, expressions and light, a fraction
  of a second into the beat;
- a colour grade (warm, cool or punchy).

The words are never invented. They are:

- for the first concept, the episode title;
- for the others, a two-to-four-word line spoken in that moment;
- failing those, "PLOT TWIST" when a twist was detected, else the title.

FFmpeg adds the grade, a vignette, a dark band, big outlined text (Impact)
and the logo. `overrides.json` → `thumbnailTexts` replaces the words.

## YouTube text (`production/metadata.mjs`)

Everything is built from the storyboard and the finished cut:

- **Titles:** up to 6, each 100 characters or fewer, from the title, the
  series, a short quoted line, the characters, and the kinds of moment found.
- **Description:** the logline, a quoted line, the series, chapters,
  characters, credits, the game notice, hashtags.
- **Chapters:** from the final timeline. A transition belongs to the scene
  it leads into, the title card to the first scene, the end card to the
  last. YouTube's rules apply: the first chapter at 0:00, at least 3, each
  10 s or longer. Shorter ones join their neighbour. With fewer than 3,
  none are listed, and the reason is given.
- **Tags:** 500 characters or fewer, counted the way YouTube counts them.
- **Hashtags:** 3–5; Shorts start with `#Shorts`.
- **Credits:** every asset the board uses whose licence asks for credit
  (from the asset library), and the Piper voices (LibriTTS-R, CC BY 4.0).
- **Game notice:** Minecraft and Roblox episodes carry the notice their
  brand rules ask for.
- **Captions:** `.srt` files of the final cut.

These are drafts. `/produce` step 5 has Claude rewrite them into
`overrides.json`, which wins over the generated text.

## The production editor

Edits go through ScreenFlow Studio's MCP server, as in
[`STORY_EDIT.md`](STORY_EDIT.md). They run in a separate production editor:

- port 3230 and up;
- profile `~/.screenflow/production/editor-profile`;
- bridge file `~/.screenflow/production/editor-bridge.json`;
- full control on, and headless;
- started on first use and stopped at the end of the run.

Your own editor on port 3000 is never touched. Every preview and final
project stays in that profile. `pnpm story:produce editor` opens it in a
window, so you can change anything by hand and export again.

## Files and settings

- Defaults: `~/.screenflow/production/settings.json`.
- Branding: `~/.screenflow/brand.json` ([`STORY_EDIT.md`](STORY_EDIT.md)), including `shorts`.
- Job state, renders and logs: `~/.screenflow/production/jobs/<job>/` (`job.json`, `overrides.json`, `work/`, `run.log`).
- Test without touching your queue: set `SCREENFLOW_PRODUCTION` and
  `SCREENFLOW_DELIVERIES` to scratch folders.

## Limits

- Scripts are yours, or Claude's in your session: production starts from a
  storyboard. A 6–8 minute episode needs a script that long. The `check`
  stage says how far off it is.
- Moments are found from what the storyboard says, not from watching the
  pixels. A great moment the script doesn't express in words, emotions or
  actions can be missed. `moments` and `overrides.json` are there for that.
- The text is a rules-based draft until Claude or you rewrite it.
- Final renders take hours for a long episode. The time depends on the
  preset and on this PC (see the session log in `PLAN.md`).
