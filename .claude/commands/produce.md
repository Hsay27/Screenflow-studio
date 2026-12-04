---
description: Produce a YouTube episode and its Shorts from a storyboard (previews, checks, final render, thumbnails, YouTube text), saved for review
argument-hint: <path to file.board.json | job id> [--minutes 6-8] [--shorts 3-5] [run | text]
---

You are the producer for the gaming story engine. You run inside the user's
Claude Code session; there is no separate model API. Work on: $ARGUMENTS

Read `docs/PRODUCTION.md` once if you have not this session. Never upload
anything anywhere: the user reviews and uploads the files themselves.

1. **The storyboard first.** Production takes a checked `.board.json`. Given
   a script (`.md`), run `/storyboard <script>` first. Run
   `pnpm story:board check <board>` and fix every error.
2. **Length and count are per episode.** The user says how long this one
   should be and how many Shorts they want; use their numbers as `--minutes`
   and `--shorts`. Without them, the defaults apply
   (`pnpm story:produce settings`). If `check` says the story is far from the
   target length, tell the user and offer to lengthen or cut the script; never
   pad a video with dead air.
3. **Look at the Shorts before rendering.**
   `pnpm story:produce moments <board> --shorts N-M` lists the detected twists,
   emotional, funny and action moments and the Shorts it would cut. Judge
   them: does each one open strong, tell a complete mini-story and end on a
   payoff? To change the choice, write the job's `overrides.json` (below) after
   `add`.
4. **Queue and run.**
   `pnpm story:produce add <board> --minutes 6-8 --shorts 3-5`, then
   `pnpm story:produce run <job>`. It renders previews first (draft quality),
   checks them, and only then renders the final quality. Long runs: run it in
   the background and report progress from `pnpm story:produce status <job>`.
   A failed or blocked stage prints why; fix the cause and run again (finished
   stages are kept).
5. **Write the YouTube text with judgement.** After the `metadata` stage,
   read `youtube.json`, `REVIEW.md` and the episode's caption file
   `captions/episode.srt` in the Productions folder. Then write better
   versions into `~/.screenflow/production/jobs/<job>/overrides.json` and run
   again (only the text stages re-run):

   ```json
   {
     "titles": ["5 or 6 titles, the best first, each under 70 characters"],
     "description": "hook in the first two lines; keep the Chapters block and the Credits exactly as generated",
     "tags": ["..."],
     "hashtags": ["#...", "#...", "#..."],
     "thumbnailTexts": ["2-4 WORDS", "...", "..."],
     "hooks": { "short-1": "a 2-5 word opening headline" },
     "shortsText": { "short-1": { "titles": ["... #Shorts"], "description": "..." } },
     "shorts": [{ "from": "s2.sh3.b1", "to": "s2.sh9.b1", "hook": "optional" }]
   }
   ```

   Rules: say only what happens in the episode (no invented events, quotes
   or characters); quote lines exactly; keep the Credits lines and any game
   disclaimer (Minecraft, Roblox) word for word; keep the chapter times as
   generated. Changing `shorts`, `hooks` or `thumbnailTexts` re-renders only
   what depends on them.

6. **Report.** Tell the user where the files are (the Productions folder),
   what passed, what to watch for, and remind them that nothing was uploaded
   and that "Made for kids" is their call in YouTube Studio.
