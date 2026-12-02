/**
 * Editing styles = how a professional editor would cut a given kind of video.
 *
 * Each style has two halves that always agree:
 *  - `playbook`: the editor's rules in plain language. Claude receives these
 *    when it auto-edits, so it edits "like a pro editor would for X".
 *  - measurable rules (look, zoom, pacing, captions, audio) that the offline
 *    planner applies deterministically, with no AI model at all.
 */
import { STYLE_PRESETS, type EditOperation, type StylePresetId } from '@screenflow/edit-engine';

export type EditStyleId =
  | 'talking-head-reel'
  | 'educational-explainer'
  | 'podcast-clip'
  | 'vlog'
  | 'youtube-talking-head'
  | 'screen-tutorial-reel'
  | 'video-card-reel'
  | 'light-ugc'
  | 'professional-saas-demo'
  | 'quick-product-showcase'
  | 'tutorial'
  | 'customer-onboarding'
  | 'sales-demo'
  | 'feature-announcement'
  | 'social-media-reel'
  | 'linkedin-explainer'
  | 'cinematic-walkthrough'
  | 'google-oauth-verification';

export interface Pacing {
  /** Cut silent pauses longer than this (ms); null keeps natural pacing. */
  maxPauseMs: number | null;
  /** Leave this much of every cut pause in, so speech keeps a natural beat. */
  keepPauseMs: number;
  /** Cut stretches where the screen is still AND nothing is said, longer than this; null = never. */
  maxStillMs: number | null;
  /** Context kept around each click inside a pause: before / after (ms). */
  clickBeforeMs: number;
  clickAfterMs: number;
  /** Trim idle time before the first / after the last interaction. */
  trimIdleEnds: boolean;
}

export interface EditStyle {
  id: EditStyleId;
  label: string;
  /** One line for the picker. */
  description: string;
  /** Who the video is for; shapes Claude's decisions. */
  audience: string;
  /** The professional editor's rules for this kind of video. */
  playbook: string[];
  /** Screen-recording look preset (none for camera/creator styles). */
  preset?: StylePresetId;
  /** 'screen' = screen recordings/demos, 'creator' = camera/talking-head/vlog content. */
  kind: 'screen' | 'creator';
  /** Subtle zoom-ins on alternate sentences — the classic talking-head "punch-in". */
  punchIn?: { scale: number };
  /** A hook headline at the top for the first seconds. */
  hookTitle?: boolean;
  /** Keep the headline on screen for the whole video (video-card layout). */
  persistentHook?: boolean;
  /** Extra look/feel operations applied after the preset. */
  ops: EditOperation[];
  pacing: Pacing;
  captions: 'required' | 'recommended' | 'off';
  /** Add a title card at the start when the project has a real name. */
  titleCard: boolean;
  /** Zooms must not hide parts of the screen a reviewer needs (address bar, consent screen). */
  noZoom?: boolean;
}

const zoom = (s: Record<string, unknown>): EditOperation =>
  ({ op: 'set_auto_zoom', enabled: true, settings: s }) as EditOperation;
const enhance = (ducking: boolean): EditOperation => ({
  op: 'set_audio_enhance',
  enhance: { voiceLeveling: true, noiseReduction: true, ducking, duckingDb: 14 },
});
const sfxOn: EditOperation = {
  op: 'set_sfx',
  sfx: { enabled: true, volume: 0.4, zoom: true, text: true, cuts: false },
};
const captionStyle = (s: Record<string, unknown>): EditOperation =>
  ({ op: 'set_caption_style', style: s }) as EditOperation;

const creatorLook = (
  aspect: '9:16' | '16:9',
  captions: Record<string, unknown>,
): EditOperation[] => [
  { op: 'set_aspect_ratio', aspect },
  {
    op: 'set_frame',
    frame: { fit: 'cover', focusX: 0.5, focusY: 0.4, padding: 0, radius: 0, shadow: 0 },
  },
  { op: 'set_auto_zoom', enabled: false },
  captionStyle({ enabled: true, ...captions }),
  enhance(true),
  { op: 'apply_transition', transitions: { intro: 'none', outro: 'none' } },
];

export const EDIT_STYLES: EditStyle[] = [
  {
    id: 'talking-head-reel',
    label: 'Talking-head Reel (9:16)',
    description: 'Face full-screen, hook headline, keyword captions mid-frame, jump cuts, push-ins',
    audience:
      'Instagram Reels / TikTok / Shorts viewers deciding in 1–2 seconds whether to keep watching, mostly muted.',
    playbook: [
      'Hook first (first 1–3 s): a warning, challenge, desire or promise hook ("Never start a reel like this", "3 mistakes killing your reels") — say it AND show it as a headline at the top. Proof numbers (views, results) make hooks stronger.',
      'Structure the script as Hook → Emotion → Relatability → Payoff; numbered points ("1, 2, 3") are easy to follow and save.',
      'Full-screen 9:16, face in the upper-middle third; nothing important in the bottom ~20% (platform UI covers it).',
      'Jump-cut every pause, breath and "umm" — keep only ~0.15–0.25 s between sentences so the energy never drops.',
      'Captions mid-frame (not at the bottom): short phrases of 3–4 words in white bold with a shadow; the key word bigger and in one accent colour (mark it *like this*). Most people watch muted.',
      'Zoom rhythm: a slow push-in across one sentence, then a quick punch-in (≈1.15×) on the next sentence/key word — it hides jump cuts and keeps attention.',
      'Visual change every ~3–5 s (zoom, b-roll, text, cut); use arrows/circles to point at what matters.',
      'One idea per video; cut tangents. Aim for 20–45 s.',
      'End on the payoff, then ONE call to action on screen — "Comment KEYWORD and I’ll send you …" is the most common; or save/follow. No long goodbye.',
    ],
    kind: 'creator',
    ops: [
      ...creatorLook('9:16', {
        preset: 'keyword',
        fontSize: 66,
        position: 'middle',
        uppercase: false,
        highlightColor: '#facc15',
        maxWords: 4,
        background: null,
      }),
      sfxOn,
    ],

    pacing: {
      maxPauseMs: 350,
      keepPauseMs: 180,
      maxStillMs: null,
      clickBeforeMs: 0,
      clickAfterMs: 0,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: false,
    punchIn: { scale: 1.15 },
    hookTitle: true,
  },
  {
    id: 'educational-explainer',
    label: 'Educational Explainer (9:16)',
    description: 'Teach one thing clearly: hook, numbered points, karaoke captions, tight cuts',
    audience:
      'People who save and share useful tips; they want the lesson fast and clearly structured.',
    playbook: [
      'Open with the problem or the result in one line ("Your reels die at 2 seconds — here is why"); the first line must say what the viewer gains.',
      'Script shape: Hook → Problem → Solution → CTA, or Hook → Context → Tension → Pivot → Payoff with an open loop that pays off at the end.',
      'Structure as numbered points (1, 2, 3) with a short on-screen label per point so viewers can follow and screenshot.',
      'Karaoke-style captions (full line, current word highlighted) keep learners reading along.',
      'Cut pauses tightly but keep a beat after each key point so it lands.',
      'Show, do not just tell: when the speaker mentions an example, cut to it (screen, b-roll) if available.',
      'End with a recap line or "save this for later".',
    ],
    kind: 'creator',
    ops: [
      ...creatorLook('9:16', {
        preset: 'karaoke',
        fontSize: 58,
        position: 'bottom',
        uppercase: false,
        highlightColor: '#facc15',
        background: null,
      }),
      sfxOn,
    ],

    pacing: {
      maxPauseMs: 450,
      keepPauseMs: 250,
      maxStillMs: null,
      clickBeforeMs: 0,
      clickAfterMs: 0,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: false,
    punchIn: { scale: 1.12 },
    hookTitle: true,
  },
  {
    id: 'podcast-clip',
    label: 'Podcast / Interview Clip (9:16)',
    description: 'One strong moment from a long talk: hook line, bold captions, no dead air',
    audience: 'Feed viewers who never heard the full episode; the clip must stand alone.',
    playbook: [
      'Pick one self-contained moment (a strong opinion, story or answer) of 20–60 s; start right at the most interesting sentence.',
      'Headline at the top naming the topic or the guest’s claim.',
      'Bold captions are mandatory; highlight the key words.',
      'Remove every pause and filler; tighten crosstalk.',
      'Subtle punch-ins on emphasis keep a static camera from feeling flat.',
    ],
    kind: 'creator',
    ops: [
      ...creatorLook('9:16', {
        preset: 'bold-pop',
        fontSize: 66,
        position: 'middle',
        uppercase: true,
        highlightColor: '#22d3ee',
        maxWords: 3,
        background: null,
      }),
      sfxOn,
    ],

    pacing: {
      maxPauseMs: 400,
      keepPauseMs: 200,
      maxStillMs: null,
      clickBeforeMs: 0,
      clickAfterMs: 0,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: false,
    punchIn: { scale: 1.12 },
    hookTitle: true,
  },
  {
    id: 'vlog',
    label: 'Vlog / Day-in-the-life',
    description: 'Natural pace, minimal captions, only dead time removed',
    audience: 'Followers who enjoy the person and the story more than fast information.',
    playbook: [
      'Start with the most interesting moment of the day as a teaser, then go back to the beginning.',
      'Keep natural pauses that carry emotion; cut only dead time (setting up the camera, walking out of frame).',
      'Minimal clean captions so muted viewers can follow without the video feeling like an ad.',
      'Mix wide shots and close-ups; vary shot length.',
      'Music under the voice, lowered automatically while someone talks.',
    ],
    kind: 'creator',
    ops: creatorLook('9:16', {
      preset: 'minimal',
      fontSize: 50,
      position: 'bottom',
      uppercase: false,
      background: null,
    }),
    pacing: {
      maxPauseMs: 1200,
      keepPauseMs: 500,
      maxStillMs: null,
      clickBeforeMs: 0,
      clickAfterMs: 0,
      trimIdleEnds: true,
    },
    captions: 'recommended',
    titleCard: false,
  },
  {
    id: 'youtube-talking-head',
    label: 'YouTube Talking-head (16:9)',
    description: 'Long-form 16:9: tight jump cuts, gentle punch-ins, clean captions',
    audience: 'YouTube viewers who chose the video and will watch minutes, not seconds.',
    playbook: [
      'First 15–30 s: state exactly what the viewer gets and why to stay; skip long intros.',
      'Jump-cut pauses and retakes but keep natural breathing (~0.3 s).',
      'Gentle punch-ins (1.1×) every few sentences to reset attention; zoom further on a punchline.',
      'Section titles when the topic changes.',
      'Clean bottom captions (optional on YouTube, important for Shorts cut-downs).',
    ],
    kind: 'creator',
    ops: creatorLook('16:9', {
      preset: 'minimal',
      fontSize: 44,
      position: 'bottom',
      uppercase: false,
      background: null,
    }),
    pacing: {
      maxPauseMs: 600,
      keepPauseMs: 300,
      maxStillMs: null,
      clickBeforeMs: 0,
      clickAfterMs: 0,
      trimIdleEnds: true,
    },
    captions: 'recommended',
    titleCard: false,
    punchIn: { scale: 1.1 },
  },
  {
    id: 'light-ugc',
    label: 'Light / UGC (natural)',
    description: 'Barely edited on purpose: dead air trimmed, clean captions, no effects',
    audience:
      'Followers who trust a real person talking naturally — UGC, testimonials, authentic updates.',
    playbook: [
      'Authenticity beats polish here: no zooms, no effects, no flashy captions — several top creators warn against over-editing.',
      'Trim only the dead air (long pauses, false starts) and keep the natural rhythm of speech.',
      'Clean minimal captions so it still works muted.',
      'One clear call to action, said naturally (and early if it matters most, e.g. "save this").',
    ],
    kind: 'creator',
    ops: [
      { op: 'set_aspect_ratio', aspect: '9:16' },
      {
        op: 'set_frame',
        frame: { fit: 'cover', focusX: 0.5, focusY: 0.4, padding: 0, radius: 0, shadow: 0 },
      },
      { op: 'set_auto_zoom', enabled: false },
      captionStyle({
        enabled: true,
        preset: 'minimal',
        position: 'middle',
        fontSize: 50,
        background: null,
        uppercase: false,
        lowercase: true,
      }),
      enhance(false),
      { op: 'apply_transition', transitions: { intro: 'none', outro: 'none' } },
    ],
    pacing: {
      maxPauseMs: 900,
      keepPauseMs: 400,
      maxStillMs: null,
      clickBeforeMs: 0,
      clickAfterMs: 0,
      trimIdleEnds: true,
    },
    captions: 'recommended',
    titleCard: false,
  },
  {
    id: 'video-card-reel',
    label: 'Video Card Reel (16:9 clip → 9:16)',
    description: 'A horizontal clip as a card on black, headline above, captions below',
    audience:
      'Feed viewers seeing a podcast/interview/landscape clip repurposed as a vertical reel.',
    playbook: [
      'Keep the whole horizontal shot (don’t crop faces): show it as a rounded card in the middle of a black 9:16 frame.',
      'A headline above the card stays the WHOLE video — the topic or the claim, with one accent-coloured payoff word.',
      'Captions below the card, short phrases, lowercase or sentence case, the key word highlighted.',
      'Cut every pause; one idea per clip; 20–60 s.',
      'End with a follow card or "comment KEYWORD", never on a black frame.',
    ],
    kind: 'creator',
    ops: [
      { op: 'set_aspect_ratio', aspect: '9:16' },
      {
        op: 'set_background',
        background: {
          kind: 'solid',
          color: '#000000',
          from: '#000000',
          to: '#000000',
          preset: 'black',
        },
      },
      {
        op: 'set_frame',
        frame: { fit: 'contain', padding: 0.03, radius: 26, shadow: 0, alignY: 0 },
      },
      { op: 'set_auto_zoom', enabled: false },
      captionStyle({
        enabled: true,
        preset: 'keyword',
        position: 'bottom',
        fontSize: 54,
        maxWords: 4,
        lowercase: true,
        uppercase: false,
        background: null,
      }),
      enhance(true),
    ],
    pacing: {
      maxPauseMs: 400,
      keepPauseMs: 200,
      maxStillMs: null,
      clickBeforeMs: 0,
      clickAfterMs: 0,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: false,
    hookTitle: true,
    persistentHook: true,
  },
  {
    id: 'screen-tutorial-reel',
    label: 'Screen Tutorial Reel (9:16)',
    description: 'Screen on top, your face below, zoom on each click, keyword captions',
    audience:
      'Reels/Shorts viewers learning an app or tool, often saving the video to follow later.',
    playbook: [
      'Show the result first ("Want this?"), then the steps — the payoff earns the next 30 seconds.',
      'Vertical stack: the screen on top, your face below, so viewers get both the action and a person.',
      'Zoom into the exact panel or button on every click; desktop UI is unreadable on a phone otherwise.',
      'Speed through typing and loading; never show more than ~1 s of waiting.',
      'Number the steps on screen ("STEP 2") and point with arrows or circles.',
      'Captions mid-frame with the key word highlighted; end with a "Comment KEYWORD" or save prompt.',
    ],
    preset: 'social-reel',
    kind: 'screen',
    ops: [
      { op: 'set_frame', frame: { padding: 0.03, radius: 16, shadow: 0.5, alignY: -1 } },
      zoom({
        defaultScale: 2.1,
        maxScale: 3,
        inMs: 300,
        holdMs: 1000,
        outMs: 380,
        groupMs: 800,
        cooldownMs: 250,
      }),
      { op: 'set_webcam', webcam: { layout: 'stacked', size: 0.38, shape: 'rect' } },
      captionStyle({
        enabled: true,
        preset: 'keyword',
        position: 'middle',
        fontSize: 58,
        maxWords: 4,
        background: null,
      }),
      enhance(true),
      sfxOn,
    ],
    pacing: {
      maxPauseMs: 500,
      keepPauseMs: 200,
      maxStillMs: 900,
      clickBeforeMs: 400,
      clickAfterMs: 600,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: false,
    hookTitle: true,
  },
  {
    id: 'professional-saas-demo',
    label: 'Professional SaaS Demo',
    description:
      'Clean product demo: outcome-first hook, light zooms on what matters, dead air cut, benefit narration',
    audience: 'Prospects and users evaluating a SaaS product (website, docs, YouTube).',
    playbook: [
      'Hook in the first 3 s with the problem or the outcome (said AND written), never a feature list; then show the product solving it.',
      'Show the "aha" (the most valuable screen) by step 3–4; do not save it for the end. 1–3 features, ~6–12 steps on one straight path.',
      'Narration sells the benefit, never describes what is already on screen ("one profile for every customer", not "click the contacts tab"). One idea per short sentence; a pause before key lines.',
      'Light, sparse, manual zooms (~1.15–1.3×) on the panel that matters: wide → tight → wide. Never zoom every click; context must stay visible.',
      'Cut dead air (loads, hesitation). If a line needs more time, stretch only the still hold after the action, never the cursor travel.',
      'Smooth synthetic cursor that arrives just before each hover/click; subtle click ripples; hide sensitive data (phones, emails) with blurs that follow the UI state.',
      'Short numbered chapter labels (3–5 words) per section; keyword captions from the script for muted viewers.',
      'Music: instrumental, no vocals, no plucky melody or heavy bass; ~20–30 dB under the voice with ducking (-14 LUFS master, peaks ≤ -1 dBFS). Subtle sound effects, too soft beats too loud.',
      'End on the product name + one CTA, held 2–3 s; never on a black frame.',
    ],
    preset: 'saas-demo',
    kind: 'screen',
    ops: [
      zoom({
        defaultScale: 1.3,
        inMs: 550,
        holdMs: 1400,
        outMs: 650,
        groupMs: 1500,
        cooldownMs: 1500,
      }),
      enhance(true),
      { op: 'apply_transition', transitions: { intro: 'fade', outro: 'fade', durationMs: 600 } },
    ],
    pacing: {
      maxPauseMs: 1000,
      keepPauseMs: 350,
      maxStillMs: 1500,
      clickBeforeMs: 600,
      clickAfterMs: 800,
      trimIdleEnds: true,
    },
    captions: 'recommended',
    titleCard: true,
  },
  {
    id: 'quick-product-showcase',
    label: 'Quick Product Showcase',
    description: 'Punchy 30–60 s cut: snappy zooms, every pause removed',
    audience: 'Website hero videos, landing pages, ads: people who will watch 30 s at most.',
    playbook: [
      'Hook in the first 3 seconds: show the most impressive moment or the end result first if possible.',
      'Aggressive pacing: remove every pause, load and hesitation; the video should never feel like it is waiting.',
      'Snappy zooms (~0.3 s in) at 1.8×, held only as long as needed to read.',
      'Text overlays carry the message (big, short, benefit-led), because many viewers watch muted.',
      'Target 30–60 s total. If longer, keep only the 3–4 strongest moments.',
    ],
    preset: 'saas-demo',
    kind: 'screen',
    ops: [
      zoom({
        defaultScale: 1.8,
        inMs: 280,
        holdMs: 750,
        outMs: 350,
        groupMs: 700,
        cooldownMs: 250,
      }),
      enhance(true),
    ],
    pacing: {
      maxPauseMs: 500,
      keepPauseMs: 180,
      maxStillMs: 700,
      clickBeforeMs: 400,
      clickAfterMs: 500,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: false,
  },
  {
    id: 'tutorial',
    label: 'Tutorial / How-to',
    description: 'Teach step by step: gentle zooms, natural pace, captions, webcam bubble',
    audience: 'Learners following along, often pausing the video to copy each step.',
    playbook: [
      'Clarity beats speed: keep the natural pace so viewers can follow and copy each step. Cut only obvious mistakes and long dead air (>2 s).',
      'Gentle zooms (1.3–1.4×) on the exact field or button being used, held long enough to read.',
      'Numbered step labels for each step; viewers navigate by them.',
      'Captions always on: tutorials are often watched without sound or by non-native speakers.',
      'Keep the full flow visible: do not cut between "click" and "result"; the viewer must see what happened.',
      'A webcam bubble in a corner builds trust, if one was recorded.',
    ],
    preset: 'tutorial',
    kind: 'screen',
    ops: [
      zoom({
        defaultScale: 1.35,
        inMs: 550,
        holdMs: 1600,
        outMs: 650,
        groupMs: 1100,
        cooldownMs: 700,
      }),
      enhance(false),
    ],
    pacing: {
      maxPauseMs: 2000,
      keepPauseMs: 700,
      maxStillMs: 3000,
      clickBeforeMs: 900,
      clickAfterMs: 1200,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: true,
  },
  {
    id: 'customer-onboarding',
    label: 'Customer Onboarding',
    description: 'Help-center walkthrough: calm, numbered steps, every action visible',
    audience:
      'New customers setting up the product for the first time (help center, onboarding emails).',
    playbook: [
      'Start with what the viewer will achieve ("In this video you will connect X").',
      'Numbered step labels at the top for every action; keep each label on screen for the whole step.',
      'Zoom moderately (1.4×) on inputs and buttons; zoom out between steps to re-orient.',
      'Never skip a click the customer must do themselves; cut only waiting and hesitation.',
      'Blur personal data (emails, names, API keys) visible on screen.',
      'End on the success state with a short "You are all set" style label.',
    ],
    preset: 'saas-demo',
    kind: 'screen',
    ops: [
      zoom({
        defaultScale: 1.4,
        inMs: 500,
        holdMs: 1500,
        outMs: 600,
        groupMs: 1000,
        cooldownMs: 600,
      }),
      enhance(true),
      captionStyle({ enabled: true, position: 'bottom' }),
      { op: 'apply_transition', transitions: { intro: 'fade', outro: 'fade', durationMs: 600 } },
    ],
    pacing: {
      maxPauseMs: 1500,
      keepPauseMs: 500,
      maxStillMs: 2000,
      clickBeforeMs: 800,
      clickAfterMs: 1000,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: true,
  },
  {
    id: 'sales-demo',
    label: 'Sales / Investor Demo',
    description: 'Outcome first, polished and confident; only the value moments',
    audience: 'Buyers or investors who care about outcomes, not every click.',
    playbook: [
      'Lead with the outcome: show the "after" state or the key result in the first 5 seconds.',
      'Show the value moments only; cut setup, configuration and navigation unless they prove ease of use.',
      'Confident pacing: cut pauses over ~0.8 s; keep each value moment on screen long enough to land.',
      'Bold callouts that state the benefit ("Syncs in real time"), not the action ("Click sync").',
      'Premium look: soft background, rounded frame, fades in and out.',
    ],
    preset: 'product-launch',
    kind: 'screen',
    ops: [
      zoom({
        defaultScale: 1.7,
        inMs: 450,
        holdMs: 1200,
        outMs: 550,
        groupMs: 900,
        cooldownMs: 500,
      }),
      enhance(true),
    ],
    pacing: {
      maxPauseMs: 800,
      keepPauseMs: 300,
      maxStillMs: 1200,
      clickBeforeMs: 500,
      clickAfterMs: 700,
      trimIdleEnds: true,
    },
    captions: 'recommended',
    titleCard: true,
  },
  {
    id: 'feature-announcement',
    label: 'Feature Announcement',
    description: 'Launch clip: hook, title, the new feature in action, call to action',
    audience: 'Existing users and followers seeing a "what is new" post or changelog.',
    playbook: [
      'Title card naming the feature in the first second ("New: Google Calendar sync").',
      'Show the feature working immediately; skip how to reach it unless that is the news.',
      'Strong zooms (1.8–2×) on the new UI so it reads on a phone.',
      'Tight cuts; 20–45 s total is ideal.',
      'End with a one-line call to action label ("Available today in Settings → Integrations").',
    ],
    preset: 'product-launch',
    kind: 'screen',
    ops: [
      zoom({
        defaultScale: 1.9,
        inMs: 380,
        holdMs: 1000,
        outMs: 450,
        groupMs: 800,
        cooldownMs: 350,
      }),
      enhance(true),
    ],
    pacing: {
      maxPauseMs: 600,
      keepPauseMs: 220,
      maxStillMs: 900,
      clickBeforeMs: 450,
      clickAfterMs: 600,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: true,
  },
  {
    id: 'social-media-reel',
    label: 'Social Media Reel (9:16)',
    description: 'Vertical, big centered zooms, bold captions, no dead air at all',
    audience:
      'Instagram Reels, TikTok and YouTube Shorts viewers scrolling on a phone, mostly muted.',
    playbook: [
      'Vertical 9:16. The hook must land in the first 1–2 seconds or viewers scroll away.',
      'Big centered zooms (2–2.4×): a desktop UI is unreadable on a phone unless zoomed.',
      'Zero dead air: cut every pause and wait; jump cuts are expected in this format.',
      'Bold captions are mandatory: most people watch muted.',
      'Keep it under 60 s; loop-friendly endings work well.',
    ],
    preset: 'social-reel',
    kind: 'screen',
    ops: [
      zoom({
        defaultScale: 2.2,
        maxScale: 3,
        inMs: 260,
        holdMs: 900,
        outMs: 320,
        groupMs: 700,
        cooldownMs: 200,
      }),
      enhance(true),
      captionStyle({ enabled: true, fontSize: 64, position: 'bottom' }),
    ],
    pacing: {
      maxPauseMs: 400,
      keepPauseMs: 150,
      maxStillMs: 600,
      clickBeforeMs: 350,
      clickAfterMs: 450,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: false,
  },
  {
    id: 'linkedin-explainer',
    label: 'LinkedIn Explainer (1:1)',
    description: 'Square feed video: captions first, clear zooms, 45–90 s',
    audience: 'Professionals in a LinkedIn or X feed: autoplay muted, square or vertical.',
    playbook: [
      'Square 1:1 so it fills the feed. Open with the problem or result in text.',
      'Captions are mandatory and large; the video must make sense muted.',
      'Clear zooms (1.8×) so UI text stays readable at feed size.',
      'Cut pauses over ~0.6 s; 45–90 s total.',
      'End with a takeaway label rather than a hard sell.',
    ],
    preset: 'saas-demo',
    kind: 'screen',
    ops: [
      { op: 'set_aspect_ratio', aspect: '1:1' },
      zoom({
        defaultScale: 1.8,
        inMs: 380,
        holdMs: 1100,
        outMs: 450,
        groupMs: 800,
        cooldownMs: 350,
      }),
      enhance(true),
      captionStyle({ enabled: true, fontSize: 52, position: 'bottom' }),
    ],
    pacing: {
      maxPauseMs: 600,
      keepPauseMs: 220,
      maxStillMs: 900,
      clickBeforeMs: 450,
      clickAfterMs: 600,
      trimIdleEnds: true,
    },
    captions: 'required',
    titleCard: true,
  },
  {
    id: 'cinematic-walkthrough',
    label: 'Cinematic Walkthrough',
    description: 'Slow, smooth zooms, fades, premium background; relaxed pace',
    audience: 'Brand and launch videos where the feel matters as much as the content.',
    playbook: [
      'Slow, eased zooms (0.7–0.8 s) and long holds; movement should feel deliberate, never jumpy.',
      'Relaxed pace: keep pauses unless they are clearly dead air (>2.5 s).',
      'Premium look: gradient background, generous padding, soft shadow, fades in and out.',
      'Few, elegant text overlays; let the product breathe.',
    ],
    preset: 'product-launch',
    kind: 'screen',
    ops: [
      zoom({
        defaultScale: 1.5,
        inMs: 750,
        holdMs: 1700,
        outMs: 850,
        groupMs: 1200,
        cooldownMs: 900,
      }),
      enhance(true),
      { op: 'apply_transition', transitions: { intro: 'fade', outro: 'fade', durationMs: 900 } },
    ],
    pacing: {
      maxPauseMs: 2500,
      keepPauseMs: 900,
      maxStillMs: 3500,
      clickBeforeMs: 1000,
      clickAfterMs: 1300,
      trimIdleEnds: true,
    },
    captions: 'off',
    titleCard: true,
  },
  {
    id: 'google-oauth-verification',
    label: 'Google OAuth Verification',
    description: 'Reviewer-ready: full screen, URL & consent screen visible, no zoom tricks',
    audience: 'Google Trust & Safety reviewers checking an OAuth app for verification.',
    playbook: [
      'Reviewers must see the whole OAuth flow end to end: app home page → sign in with Google → the consent screen → back in the app using the data.',
      'Do NOT zoom while the Google consent screen or the browser address bar is on screen: reviewers check the app name, the OAuth client ID in the URL, and the requested scopes.',
      'Do not cut inside the consent flow; cut only obvious dead time outside it.',
      'Show the browser address bar with the app domain (it must match the verified domain).',
      'For each sensitive or restricted scope, show the feature that uses that data, with a short label explaining why the scope is needed.',
      'Language: English captions or labels. No background music.',
    ],
    preset: 'saas-demo',
    kind: 'screen',
    ops: [
      { op: 'set_auto_zoom', enabled: false },
      { op: 'set_frame', frame: { padding: 0.03, radius: 8, shadow: 0.3 } },
      enhance(false),
      { op: 'remove_music' },
      { op: 'apply_transition', transitions: { intro: 'none', outro: 'none' } },
    ],
    pacing: {
      maxPauseMs: 2500,
      keepPauseMs: 800,
      maxStillMs: 4000,
      clickBeforeMs: 1200,
      clickAfterMs: 1500,
      trimIdleEnds: true,
    },
    captions: 'recommended',
    titleCard: false,
    noZoom: true,
  },
];

export const EDIT_STYLE_IDS = EDIT_STYLES.map((s) => s.id) as [EditStyleId, ...EditStyleId[]];

export function editStyle(id: string): EditStyle {
  return (
    EDIT_STYLES.find((s) => s.id === id) ??
    EDIT_STYLES.find((s) => s.id === 'professional-saas-demo')!
  );
}

/** The screen-recording look preset's operations (empty for creator styles). */
export function presetOps(style: EditStyle): EditOperation[] {
  return STYLE_PRESETS.find((p) => p.id === style.preset)?.ops ?? [];
}

/**
 * What top short-form creators consistently do (from analyzing 100 Instagram
 * reels about content creation, Nov 2026 — see docs/CREATOR_RESEARCH.md).
 */
export const CREATOR_PRINCIPLES: string[] = [
  'Hook in the first 1–3 s, said AND written on screen: a benefit/promise, warning, challenge or curiosity line; specific numbers or proof (views, results) make it believable. A strange or striking first image also works.',
  'Script shapes that work: Hook → Problem → Solution → CTA; Hook → Context → Tension → Pivot → Payoff (open loop paid off at the end); numbered lists ("3 ways…"); Before → After → Bridge; re-hook mid-video.',
  'Something visibly changes every ~3 s: a cut, a punch-in/push-in, a text pop, a b-roll insert, a chapter card.',
  'Captions for muted viewing: short phrases (3–4 words), mid-frame or under the subject — not at the bottom (platform UI); one key word bigger and in one accent colour (yellow is most common); lowercase or sentence case reads native, uppercase reads loud.',
  'Structure is visible: numbered steps/chapters on screen, labels on shots, arrows and circles on what matters.',
  'End with ONE call to action on screen — "Comment KEYWORD and I’ll send you…", follow card, or "Part 2 tomorrow". Never end on a black frame.',
  'Consistent brand look (same fonts, one accent colour) makes a creator recognisable.',
];

/** The style's playbook as a prompt block for Claude. */
export function playbookText(style: EditStyle): string {
  const p = style.pacing;
  return [
    `Style: ${style.label}. Audience: ${style.audience}`,
    'Professional editor playbook:',
    ...style.playbook.map((r, i) => `${i + 1}. ${r}`),
    ...(style.kind === 'creator' ||
    style.id === 'screen-tutorial-reel' ||
    style.id === 'social-media-reel'
      ? [
          'What top creators do (from 100 analyzed reels):',
          ...CREATOR_PRINCIPLES.map((r) => `- ${r}`),
        ]
      : []),
    `Measurable targets: cut pauses longer than ${p.maxPauseMs === null ? '(never)' : `${p.maxPauseMs} ms`} (leave ~${p.keepPauseMs} ms); cut still screens with no speech longer than ${p.maxStillMs === null ? '(never)' : `${p.maxStillMs} ms`}; keep ${p.clickBeforeMs} ms before and ${p.clickAfterMs} ms after every click; captions ${style.captions}${style.noZoom ? '; NO zooms' : ''}.`,
  ].join('\n');
}
