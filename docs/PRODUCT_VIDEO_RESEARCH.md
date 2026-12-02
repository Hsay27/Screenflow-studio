# Product-demo video editing — research notes (Nov 2026)

Rules distilled from 16 recent YouTube videos on SaaS/product demo editing (transcripts
read in full). They are built into the **Professional SaaS Demo** playbook
(`apps/web/lib/ai/edit-styles.ts`), the music generator and the export mixer.

Sources: Tom Bruining (SaaS demo 2026), Supademo ("I studied 1000 SaaS demos"),
Addx Studio, Ian's Videos (Screen Studio settings), Screen Studio, Renat Gabitov,
Thomas Creates, TomsProject (sound design), Jason Yadlovski (audio levels),
Abhay PS Rajawat (music + pacing, Hindi), Austen Menges (music choice),
PowerPoint2Vid (VO scripts), HimanshuG (hooks), Clueso, Velix Gate.

## Top rules

1. Lead with the problem or outcome, never a feature list.
2. Show the "aha" screen by step 3–4; 1–3 features, ~6–12 steps, one straight path.
3. Narration sells the benefit and never describes what is on screen.
4. Short sentences, one idea each; a pause before key lines.
5. Light, sparse, manual zooms (~1.15–1.3×): wide → tight → wide.
6. Subtle click ripples / sound effects; better too soft than too loud.
7. Music: instrumental, no vocals, no busy melody or heavy bass; 20–30 dB under the
   voice, ducked; let it rest. Master around -14 LUFS, peaks ≤ -1 dBFS.
8. Captions from the script (muted viewers); numbered chapter labels.
9. End on the product name + one CTA; never a black frame.

## What changed in the app

- `professional-saas-demo` playbook rewritten with these rules; auto-zoom default 1.3×
  with longer cooldowns (no zoom on every click).
- Music generator: new **Soft ambient bed** mood (pads only); "Clean corporate" no longer
  uses the plucky 8th-note arpeggio.
- Export mixer: tanh soft-clip replaced by a −1 dBFS peak limiter (`PeakLimiter`).
- Agent tools: `update_blur`, `remove_blur`.
