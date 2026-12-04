# Story edit: animated episodes in ScreenFlow Studio

The last step of the gaming story engine. Rendered scenes go into the
ScreenFlow Studio editor through its MCP server, the same tools `sf-cli`
and Claude Code use. The editor then makes one ordinary project with:

- the scenes in story order, joined by cuts or transitions;
- dialogue, sound effects and ambience in each scene's own sound;
- background music that ducks under speech;
- captions highlighted word by word, timed from the measured speech;
- a title card, an end card, a logo and a channel watermark.

The project is then exported, saved and checked. Every step is a validated
edit operation, so you can open the project and change anything by hand.

## Commands

```bash
# 1. Render with scene clips and an edit plan
pnpm story:board render pipeline/story/stories/<story>.board.json --quality preview --clips

# 2. Start the editor (--autopilot = full control: apply and export with no clicks)
node apps/web/mcp/sf-cli.mjs start --autopilot

# 3. Edit, export, save and check
pnpm story:edit <render dir> [--name "Episode 3"] [--brand brand.json] \
                [--resolution 720p|1080p] [--file name.mp4] [--no-export]

# The whole chain in an isolated editor (Windows, about 3 to 5 minutes)
pnpm story:e2e [--keep] [--reuse-render <render dir>] [--build]
```

**Without full control,** `story:edit` stages the edit and calls
`propose_staged_edits`. You then click Apply in the editor, and the export
is left to you.

**With full control,** it applies the edit, exports the video and saves it
to `%USERPROFILE%\Videos\ScreenFlow Studio\` (Windows) or
`~/Movies/ScreenFlow Studio/` (macOS). It then checks the saved file.

`story:edit` writes `edit-report.json` next to the plan. The report lists
the transitions, the cut list, the draft check, the preview frames, the
saved path and the check results. The command exits with 1 when the check
fails.

## What `--clips` writes

`render --clips` writes these files under `<render dir>/clips/`:

| File               | Contents                                                                                                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<scene id>.mp4`   | One clip per scene: H.264 (CRF 18) with AAC sound. The sound is that scene's dialogue, sound effects and ambience, without music. There is no slate and there are no burnt-in subtitles: the editor adds them. |
| `scenes-sound.wav` | The whole episode's sound without music, which the clips are cut from.                                                                                                                                         |
| `edit-plan.json`   | Schema `screenflow.story-edit` v1, described below.                                                                                                                                                            |

`edit-plan.json` holds:

- the title, series and episode;
- fps and frame size;
- the music: library id, file and volume;
- for each scene:
  - its file and length;
  - `transitionIn`;
  - its captions, in seconds from the start of the scene clip, with speaker, name and measured word timings;
  - its spoken lines (beat, speaker, voice file and start).

`transitionIn` is the scene's own `transition` from the storyboard if set
(`cut`, `crossfade`, `dip` or `wipe`). Otherwise it is a `dip` when the
place or the time of day changes, and a `crossfade` when neither does.

## How each part is done

| Need                        | How                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Import the rendered clips   | `import_video_file` (first scene, which becomes the project), then `add_clip_from_file` for the other scenes and for the transitions                                                                                                                                                                                                                           |
| Scenes in order             | `set_clips` with the cut list from `edit/timeline.mjs` (`layout`)                                                                                                                                                                                                                                                                                              |
| Dialogue and narration      | In each scene's own sound. Dialogue is made by `story:board voices` ([`DIALOGUE_AUDIO.md`](DIALOGUE_AUDIO.md)), and the export plays each added clip's sound while it is on screen                                                                                                                                                                             |
| Sound effects               | Mixed into each scene's sound at the frame of their beat when the scene is rendered. The editor's own click and keyboard sounds are switched off (`set_sound_effects`)                                                                                                                                                                                         |
| Music and ducking           | `import_media_file` (kind music), `set_audio_volume`, `set_audio_enhancement` (ducking 12 dB), and `update_source { ducksMusic: true }` on every scene, so the music ducks under the scenes' speech. Fade in and out with `apply_transition`                                                                                                                   |
| Captions                    | `add_captions` with measured `words` timings (SOURCE ms), then `set_caption_style` (karaoke by default). The speaker's name leads each caption ("MIRA: ...")                                                                                                                                                                                                   |
| Cuts and transitions        | The editor has no transitions between clips ([`NOT_DONE.md`](NOT_DONE.md)), so FFmpeg makes each one as a short clip: `xfade` (fade, fadeblack or wipeleft) with `acrossfade` of the outgoing scene's tail and the incoming scene's head. The scenes are trimmed around it. A transition is shortened so it never covers a word, and becomes a cut below 0.2 s |
| Branding and episode title  | `add_scene` for the title card (episode title, then "Channel · Series · Episode N") and for the end card. The logo is added with `import_media_file` (kind image) and then `update_image_card`, on both cards. A channel watermark is added with `add_text` over each scene                                                                                    |
| No screen-recording effects | `set_auto_zoom` off, `set_cursor_effect` all off, `set_frame` padding, radius and shadow 0, `set_background` solid. These are saved for the project with `remember_preference`. The draft is checked for leftovers (`animationProblems`)                                                                                                                       |
| Preview                     | `get_timeline` (cut list, sources, images, captions with word timings) and `preview_edits` frames from the title, every scene and the end card, saved to `<work>/preview-NN.jpg`                                                                                                                                                                               |
| Apply                       | `apply_staged_edits` with full control, otherwise `propose_staged_edits`                                                                                                                                                                                                                                                                                       |
| Export and save             | `render_video` (720p by default, at the plan's fps if it is 24, 25, 30 or 60, otherwise 24), then `save_export_to_disk`                                                                                                                                                                                                                                        |

### Editor changes this needed

Each change followed rule 1 (schema, operation, drawing, tool, test):

- **Caption word timings.** A caption takes an optional `words`
  (`[{start, end}]` in SOURCE ms, one per word of its text, in order, inside
  the caption). The word-highlight presets use these timings instead of
  spreading the time by word length. Editing the text without new timings
  drops them.
- **`ducksMusic` on added video clips.** The music ducks under that clip's
  speech, in the preview and the export. Before this, music only ducked
  under the main recording's voice and the voiceover.
- **`get_timeline`** now lists image cards, `ducksMusic` and caption word
  timings.
- **Fix: image cards on added scenes.** Importing an image card past the end
  of the main recording was rejected. The card's end was cut at the main
  recording's length instead of at the end of all sources.

## Branding: `~/.screenflow/brand.json`

Every key is optional. These are the defaults (`edit/media.mjs`,
`DEFAULT_BRAND`):

```json
{
  "channel": "Story Lab",
  "colors": { "background": "#0b0b12", "accent": "#facc15", "text": "#ffffff" },
  "logo": null,
  "titleSeconds": 3,
  "endSeconds": 3.5,
  "endCard": { "title": "Thanks for watching", "subtitle": "New episodes every week" },
  "watermark": true,
  "music": { "volume": 0.3, "fadeInMs": 800, "fadeOutMs": 1500 },
  "captions": { "preset": "karaoke", "fontSize": 46, "position": "bottom" }
}
```

`logo` is a path to a square PNG; a transparent background works best.
The file stays outside the repository (rule 8).

## Checks on the saved MP4 (`edit/validate.mjs`)

FFmpeg decodes the saved file itself; nothing comes from the editor's own
report.

- **Format:** H.264 and AAC, the expected size, fps within 0.05, and length
  within 0.2 s of the edit.
- **Frames:** the title card, every scene, every transition and the end card
  are neither black nor one flat colour. A dip is sampled early, since it is
  black in its middle.
- **Full-frame:** the top three quarters of each scene match the rendered
  clip at the same moment. This catches padding, zoom or cursor effects.
- **Captions:** while someone speaks, the bottom of the frame differs from
  the clip, which means a caption is drawn there.
- **Music:** sound is heard under the title card, where only music plays.
- **Dialogue:** cross-correlation finds every voice file in the exported
  sound within 60 ms of where the edit places it.

## The end-to-end test (`pnpm story:e2e`)

The test uses `pipeline/story/stories/e2e-lamp-check.board.json`: two
scenes (dusk, then night), two voices (Windows speech and Piper) and one
dip between them.

1. It renders the board at animatic quality with `--clips`.
2. It builds the web app if there is no build.
3. It starts its own editor:
   - on a free port from 3217 upward;
   - with a temporary Chrome profile;
   - with its own `SCREENFLOW_BRIDGE_INFO` file;
   - headless, with `--autopilot`.
4. It runs `editEpisode` with a test brand ("Story Lab Test" and a generated
   logo).
5. It checks the saved MP4.
6. It stops only the processes it started: Chrome is matched by the
   profile path, Next.js by its port.
7. It deletes the test MP4, unless you pass `--keep`.

The user's own editor on port 3000 is never touched.

Pure parts are covered by the unit tests in `pipeline/story/edit/edit.test.mjs`,
which `pnpm story:test` runs: transition planning, the cut list, the clock
mapping, captions and the animation-settings check.

## Limits

- Transitions are baked into clips. To change one, delete its clip and
  re-run `story:edit`, or replace the transition with a plain cut by hand.
  The editor itself still has no transitions between clips (task 2.5).
- The editor has no picture-in-picture, so the logo is only on the cards
  and the watermark is text.
- Re-running `story:edit` makes a new project; it does not update the old
  one.
