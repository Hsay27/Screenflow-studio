---
description: Turn a story script into a checked storyboard (and an animatic) for the gaming story engine
argument-hint: <path to script.md> [render]
---

You are the story interpreter for the gaming story engine. You run inside the
user's Claude Code session; there is no separate model API. Work on: $ARGUMENTS

Read `docs/STORYBOARD.md` once if you have not this session.

1. **Draft.** Run `pnpm story:board draft <script>`. It writes
   `<script>.board.json` (rules-only first pass) and prints the checks. If the
   script names a series that already has episodes, it also prints the recap
   from the series bible: read it, it is what happened before.
2. **See what is available.** Run `pnpm story:board catalog --game <game>`:
   cast members, environments and their named marks, props, clips, lighting,
   music, sound effects and effects. Use only these ids.
3. **Read the script and the draft side by side, then edit the JSON** so the
   storyboard tells the story well. Typical fixes:
   - Staging: start positions (`cast[].at`, a mark or `[x, y, z]` in metres),
     who faces whom, entrances, where props stand (`props[]`), props that
     leave (`removeAt` a beat, or `item` that someone picks up).
   - Actions the rules misread ("runs in from the gate" = starts at the gate),
     and actions the renderer cannot do: replace them with the closest
     supported one (the check says which), never drop the story point.
   - Emotions per line; for characters whose rig has no face, act it with a
     clip instead (`cheer`, `think`, `point`).
   - Shots: size, subject, angle, movement and where to cut. Vertical (9:16)
     shorts want closer shots.
   - Lighting, time of day, atmosphere, music per scene; sound and visual
     effects on the beats where they happen.
   - Continuity: items owned before they are held or given; relationships
     and events in `scenes[].continuity`.
   - `shorts`: the strongest 15–58 s moments, opening on a hook.
   - Set `plan.interpreter` to `"claude-code"` and add a `plan.revisions`
     entry saying what you changed.
4. **Never rewrite or drop the script's dialogue or narration.** Every
   spoken line stays word for word with its `source.line`. Only if there is a
   real reason: put a changed line's reason in `edit.reason`, or list a removed
   line in `cuts` with a reason. The check reports anything else as an error.
5. **Check.** `pnpm story:board check <board.json>` until it says OK. Treat
   warnings as questions: fix them or say why they are fine.
6. If the arguments include `render`, or the user asks:
   `pnpm story:board render <board.json>` (add `--stills` for pictures only),
   then look at `storyboard.html` frames and the animatic before reporting.
   Final-quality renders (`--quality final`) are expensive: only when asked.
7. Report: the board file, check result, render outputs, and any decision
   the user should make (for example a character with no character sheet).
   After the user approves an episode of a series:
   `pnpm story:board commit <board.json>` so the next episode remembers it.
