import { z } from 'zod';

/**
 * edit.json — non-destructive edit decisions. The original media is never
 * modified; preview and export apply these on top of it.
 *
 * Time conventions:
 * - `clips` select ranges of SOURCE time (ms) and concatenate them into the
 *   output timeline (trim/split/ripple-delete operate on clips).
 * - Every effect (zoom, text, captions, blur, webcam visibility) is anchored
 *   in SOURCE time so it stays attached to the content it refers to when the
 *   timeline is cut. Effects inside removed ranges are simply not shown.
 * - Positions are normalized (0..1). Zoom targets/blur regions are relative to
 *   the screen recording; text/webcam positions are relative to the output frame.
 */
export const EDIT_SCHEMA_VERSION = 2 as const;

const ms = z.number().nonnegative();
const unit = z.number().min(0).max(1);
const color = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/, 'hex color like #aabbcc');
const id = z.string().min(1).max(64);

export const EasingSchema = z.enum(['linear', 'easeInOutCubic', 'easeOutCubic', 'easeInCubic']);

export const ClipBaseSchema = z.object({
  id,
  start: ms,
  end: ms,
  /**
   * Playback speed of this clip (1 = normal). 0.5 holds a still screen twice as
   * long (reading time); 2 speeds through typing/loading. Source audio is
   * muted while speed ≠ 1.
   */
  speed: z.number().min(0.1).max(8).optional(),
});
export const ClipSchema = ClipBaseSchema.refine(
  (c) => c.end > c.start,
  'clip end must be after start',
);
export type Clip = z.infer<typeof ClipSchema>;

export const ZoomTypeSchema = z.enum([
  'auto',
  'manual',
  'follow',
  'focus',
  'cinematic',
  'zoom-out',
  'spotlight',
  'smart-pan',
]);
export type ZoomType = z.infer<typeof ZoomTypeSchema>;

export const ZoomSegmentBaseSchema = z.object({
  id,
  start: ms,
  end: ms,
  type: ZoomTypeSchema,
  /** 'auto' segments are regenerated from clicks; 'manual' ones are user-owned. */
  origin: z.enum(['auto', 'manual', 'ai']),
  scale: z.number().min(1).max(5),
  /** Normalized focus point inside the screen recording. */
  x: unit,
  y: unit,
  /** Follow the cursor while the segment is active. */
  follow: z.boolean(),
  easing: EasingSchema,
  inMs: ms,
  outMs: ms,
  enabled: z.boolean(),
  /** Optional focus region (normalized) used by 'focus' / 'spotlight'. */
  region: z.object({ x: unit, y: unit, w: unit, h: unit }).nullable().optional(),
});
export const ZoomSegmentSchema = ZoomSegmentBaseSchema.refine(
  (s) => s.end > s.start,
  'zoom end must be after start',
);
export type ZoomSegment = z.infer<typeof ZoomSegmentSchema>;

export const ZoomSettingsSchema = z.object({
  defaultScale: z.number().min(1).max(5),
  minScale: z.number().min(1).max(5),
  maxScale: z.number().min(1).max(5),
  inMs: ms,
  holdMs: ms,
  outMs: ms,
  groupMs: ms,
  cooldownMs: ms,
  /** Spatial grouping radius (normalized). */
  groupDistance: z.number().min(0).max(1),
  followCursor: z.boolean(),
  easing: EasingSchema,
  /** Extra scale multiplier for double clicks. */
  doubleClickBoost: z.number().min(1).max(2),
});
export type ZoomSettings = z.infer<typeof ZoomSettingsSchema>;

export const BackgroundSchema = z.object({
  kind: z.enum(['gradient', 'solid', 'image', 'transparent']),
  preset: z.string().max(40).nullable(),
  from: color,
  to: color,
  angle: z.number().min(0).max(360),
  color,
  /** Asset id (stored by the editor) for 'image'. */
  imageAssetId: z.string().max(100).nullable(),
});
export type Background = z.infer<typeof BackgroundSchema>;

export const FrameStyleSchema = z.object({
  background: BackgroundSchema,
  /** Padding around the recording as a fraction of the output's shorter side. */
  padding: z.number().min(0).max(0.4),
  /** Corner radius in px at 1080p output height (scaled for other sizes). */
  radius: z.number().min(0).max(80),
  /** Drop shadow intensity 0..1. */
  shadow: unit,
  /** Alignment of the recording inside the padded area (-1..1). */
  alignX: z.number().min(-1).max(1),
  alignY: z.number().min(-1).max(1),
  deviceFrame: z.enum(['none', 'browser', 'window']),
  /**
   * contain: the recording sits inside the frame on a background (screen demos).
   * cover: it fills the whole frame, cropped (talking-head / phone video in 9:16).
   */
  fit: z.enum(['contain', 'cover']).default('contain'),
  /** Crop focus for `cover` (0..1 of the recording): keep the face / subject in frame. */
  focusX: z.number().min(0).max(1).default(0.5),
  focusY: z.number().min(0).max(1).default(0.5),
  /** Source crop (normalized): hide browser bars, docks, notifications… Full frame by default. */
  crop: z
    .object({ x: unit, y: unit, w: z.number().min(0.05).max(1), h: z.number().min(0.05).max(1) })
    .default({ x: 0, y: 0, w: 1, h: 1 }),
});
export type FrameStyle = z.infer<typeof FrameStyleSchema>;

export const AspectPresetSchema = z.enum(['16:9', '9:16', '1:1', '4:3', 'original', 'custom']);
export type AspectPreset = z.infer<typeof AspectPresetSchema>;

export const OutputSchema = z.object({
  aspect: AspectPresetSchema,
  /** Base output size; for presets this is derived (height 1080 by default). */
  width: z.number().int().min(16).max(7680),
  height: z.number().int().min(16).max(4320),
  fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]),
});
export type OutputSettings = z.infer<typeof OutputSchema>;

export const CursorStyleSchema = z.object({
  theme: z.enum(['subtle', 'bold', 'neon', 'minimal']),
  /** Expanding ring on click. */
  ripple: z.object({ enabled: z.boolean(), color, size: z.number().min(0.01).max(0.2) }),
  /** Soft halo that follows the cursor position. */
  highlight: z.object({
    enabled: z.boolean(),
    color,
    size: z.number().min(0.005).max(0.2),
    opacity: unit,
  }),
  /** Dim everything except a circle around the cursor. */
  spotlight: z.object({ enabled: z.boolean(), radius: z.number().min(0.03).max(0.6), dim: unit }),
  /** 0 = raw samples, 1 = very smooth. */
  smoothing: unit,
  trail: z.object({ enabled: z.boolean(), length: z.number().int().min(2).max(40), color }),
  scrollIndicator: z.boolean(),
  /**
   * Draw a crisp, smoothly moving pointer from the tracked positions — for
   * recordings without a baked-in cursor (Screen Studio-style).
   */
  render: z
    .object({
      enabled: z.boolean(),
      size: z.number().min(0.5).max(3),
      style: z.enum(['arrow', 'dot']),
    })
    .default({ enabled: false, size: 1, style: 'arrow' }),
});
export type CursorStyle = z.infer<typeof CursorStyleSchema>;

export const TimeRangeSchema = z
  .object({ start: ms, end: ms })
  .refine((r) => r.end > r.start, 'range end must be after start');

export const WebcamStyleSchema = z.object({
  enabled: z.boolean(),
  shape: z.enum(['circle', 'rounded', 'rect']),
  /** Center position, normalized to the output frame. */
  x: unit,
  y: unit,
  /** Height as a fraction of output height. */
  size: z.number().min(0.05).max(1),
  borderWidth: z.number().min(0).max(20),
  borderColor: color,
  shadow: unit,
  opacity: unit,
  /** Center crop zoom of the camera image. */
  crop: z.number().min(1).max(3),
  /** Source-time ranges where the webcam is hidden. */
  hidden: z.array(TimeRangeSchema),
  /**
   * overlay: camera bubble over the recording · stacked: recording on top, the
   * camera filling the bottom `size` of the frame (vertical tutorials).
   */
  layout: z.enum(['overlay', 'stacked']).default('overlay'),
});
export type WebcamStyle = z.infer<typeof WebcamStyleSchema>;

export const AudioTrackSettingsSchema = z.object({
  volume: z.number().min(0).max(2),
  muted: z.boolean(),
  fadeInMs: ms,
  fadeOutMs: ms,
});
export type AudioTrackSettings = z.infer<typeof AudioTrackSettingsSchema>;

export const AudioEnhanceSchema = z.object({
  /** Automatic gain toward a target speech loudness. */
  voiceLeveling: z.boolean(),
  /** Target speech RMS level in dBFS. */
  targetDb: z.number().min(-30).max(-10),
  /** High-pass (80 Hz) + adaptive noise gate on the voice track. */
  noiseReduction: z.boolean(),
  /** Attenuation applied to non-speech noise, dB (positive number). */
  noiseReductionDb: z.number().min(0).max(40),
  /** Lower background music while the voice is active. */
  ducking: z.boolean(),
  duckingDb: z.number().min(0).max(30),
});
export type AudioEnhance = z.infer<typeof AudioEnhanceSchema>;

export const DEFAULT_AUDIO_ENHANCE: AudioEnhance = {
  voiceLeveling: false,
  targetDb: -20,
  noiseReduction: false,
  noiseReductionDb: 18,
  ducking: true,
  duckingDb: 12,
};

/** Generated sound effects on edit events (creators use pops/whooshes on zooms and text). */
export const SfxSchema = z.object({
  enabled: z.boolean(),
  volume: z.number().min(0).max(1),
  /** Whoosh/pop when a zoom or punch-in starts. */
  zoom: z.boolean(),
  /** Pop when a text overlay appears. */
  text: z.boolean(),
  /** Soft click on every cut. */
  cuts: z.boolean(),
});
export type SfxSettings = z.infer<typeof SfxSchema>;
export const DEFAULT_SFX: SfxSettings = {
  enabled: false,
  volume: 0.45,
  zoom: true,
  text: true,
  cuts: false,
};

export const AudioSchema = z.object({
  enhance: AudioEnhanceSchema.default(DEFAULT_AUDIO_ENHANCE),
  sfx: SfxSchema.default(DEFAULT_SFX),
  microphone: AudioTrackSettingsSchema,
  systemAudio: AudioTrackSettingsSchema,
  music: z
    .object({
      assetId: z.string().max(100),
      name: z.string().max(200),
      settings: AudioTrackSettingsSchema,
    })
    .nullable(),
  /**
   * Narration / AI voiceover placed on the OUTPUT timeline (starts at 0, plays
   * once). Music ducks under it when ducking is on.
   */
  voiceover: z
    .object({
      assetId: z.string().max(100),
      name: z.string().max(200),
      settings: AudioTrackSettingsSchema,
    })
    .nullable()
    .default(null),
});
export type AudioSettings = z.infer<typeof AudioSchema>;

export const TextAnimationSchema = z.enum(['none', 'fade', 'slide-up', 'pop']);

export const TextOverlayBaseSchema = z.object({
  id,
  start: ms,
  end: ms,
  /**
   * circle / arrow: hand-drawn annotation that draws itself on, pointing at (x, y).
   * list: one item per line, revealed one by one ("✓ …" green, "✕ …" red, else numbered).
   * counter: "FROM → TO suffix" (e.g. "2.4K → 3.7M views") counts up.
   */
  kind: z.enum(['text', 'callout', 'step', 'circle', 'arrow', 'list', 'counter']),
  text: z.string().min(1).max(500),
  /** Center position normalized to the output frame. */
  x: unit,
  y: unit,
  /** Font size in px at 1080p output height. */
  fontSize: z.number().min(8).max(200),
  color,
  background: color.nullable(),
  weight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800)]),
  animIn: TextAnimationSchema,
  animOut: TextAnimationSchema,
  step: z.number().int().min(1).max(99).nullable(),
  /** Draw behind the person (needs person segmentation on): the classic "text behind subject" look. */
  behindSubject: z.boolean().default(false),
});
export const TextOverlaySchema = TextOverlayBaseSchema.refine(
  (t) => t.end > t.start,
  'text end must be after start',
);
export type TextOverlay = z.infer<typeof TextOverlaySchema>;

/** When each word of a caption is spoken (SOURCE ms), measured from the voice. */
export const CaptionWordSchema = z.object({ start: ms, end: ms });

export const CaptionBaseSchema = z.object({
  id,
  start: ms,
  end: ms,
  text: z.string().min(1).max(500),
  /**
   * Optional measured timing, one entry per word of `text` (split on spaces).
   * Word-highlighting presets (bold-pop, karaoke, keyword) follow it instead
   * of spreading the words over the caption by length.
   */
  words: z.array(CaptionWordSchema).max(200).optional(),
});

/** Why a caption's word timings do not fit its text and times, or null. */
export function captionWordsProblem(c: {
  start: number;
  end: number;
  text: string;
  words?: { start: number; end: number }[] | undefined;
}): string | null {
  if (!c.words) return null;
  const n = c.text.split(/\s+/).filter(Boolean).length;
  if (c.words.length !== n) return `caption words: ${c.words.length} timings for ${n} words`;
  let prev = c.start;
  for (const [i, w] of c.words.entries()) {
    if (w.end < w.start) return `caption words: word ${i + 1} ends before it starts`;
    if (w.start < prev - 1) return `caption words: word ${i + 1} starts before the previous word`;
    if (w.start < c.start - 1 || w.end > c.end + 1)
      return `caption words: word ${i + 1} is outside the caption`;
    prev = w.start;
  }
  return null;
}

export const CaptionSchema = CaptionBaseSchema.refine(
  (c) => c.end > c.start,
  'caption end must be after start',
).refine((c) => captionWordsProblem(c) === null, {
  message: 'caption word timings must match the words, in order, inside the caption',
});
export type Caption = z.infer<typeof CaptionSchema>;

export const CaptionStyleSchema = z.object({
  enabled: z.boolean(),
  fontSize: z.number().min(10).max(120),
  color,
  background: color.nullable(),
  position: z.enum(['bottom', 'middle', 'top']),
  /**
   * classic: sentence on a box · bold-pop: 1–3 big words at a time, the spoken
   * word highlighted (short-form style) · keyword: short phrase mid-frame, the
   * key word (marked *like this*, else picked automatically) bigger and in the
   * accent colour · karaoke: full line, spoken word
   * highlighted · minimal: clean text with a soft shadow.
   */
  preset: z.enum(['classic', 'keyword', 'bold-pop', 'karaoke', 'minimal']).default('classic'),
  /** Colour of the word being spoken (bold-pop / karaoke). */
  highlightColor: color.default('#facc15'),
  uppercase: z.boolean().default(false),
  /** Max words on screen at once (bold-pop). */
  maxWords: z.number().int().min(1).max(12).default(3),
  /** Force lowercase (a common soft, "native" creator look). Ignored when uppercase. */
  lowercase: z.boolean().default(false),
  /** sans: bold modern · serif: elegant editorial look (many creator reels). */
  font: z.enum(['sans', 'serif']).default('sans'),
});

export const BlurRegionBaseSchema = z.object({
  id,
  start: ms,
  end: ms,
  /** Region normalized to the screen recording. */
  x: unit,
  y: unit,
  w: unit,
  h: unit,
  strength: z.number().min(2).max(60),
});
export const BlurRegionSchema = BlurRegionBaseSchema.refine(
  (b) => b.end > b.start,
  'blur end must be after start',
);
export type BlurRegion = z.infer<typeof BlurRegionSchema>;

/**
 * Person segmentation (on-device, MediaPipe): replace or blur the background
 * behind a person, and let text sit behind them.
 */
export const PersonSchema = z.object({
  enabled: z.boolean(),
  background: z.enum(['keep', 'blur', 'color', 'image']),
  blur: z.number().min(2).max(60),
  color,
  imageAssetId: z.string().max(100).nullable(),
  /** Edge softness 0..1. */
  feather: unit,
});
export type PersonSettings = z.infer<typeof PersonSchema>;
export const DEFAULT_PERSON: PersonSettings = {
  enabled: false,
  background: 'keep',
  blur: 24,
  color: '#0f172a',
  imageAssetId: null,
  feather: 0.35,
};

/** Image card (screenshot, proof, photo) shown in a phone / browser / card frame. */
export const ImageOverlayBaseSchema = z.object({
  id,
  start: ms,
  end: ms,
  assetId: z.string().min(1).max(100),
  /** Center, normalized to the output frame. */
  x: unit,
  y: unit,
  /** Height as a fraction of the output height. */
  size: z.number().min(0.05).max(1),
  frame: z.enum(['phone', 'browser', 'card', 'none']),
  anim: z.enum(['pop', 'slide-up', 'fade', 'none']),
  /** Slight tilt in degrees (sticker / scrapbook look). */
  rotate: z.number().min(-20).max(20),
});
export const ImageOverlaySchema = ImageOverlayBaseSchema.refine(
  (i) => i.end > i.start,
  'image end must be after start',
);
export type ImageOverlay = z.infer<typeof ImageOverlaySchema>;

/**
 * Extra footage on the SOURCE timeline, after the main recording: another
 * video, a still image, or a blank scene (title card, end card). Each one
 * owns a fixed range of source time, so clips, texts, captions and zooms
 * refer to it exactly like they refer to the main recording.
 */
export const ExtraSourceSchema = z.object({
  id,
  kind: z.enum(['video', 'image', 'scene']),
  /** Asset holding the media; scenes have none. */
  assetId: z.string().max(100).nullable().default(null),
  name: z.string().max(200),
  /** Where it begins on the SOURCE timeline (always after the main recording). */
  start: ms,
  durationMs: z
    .number()
    .min(50)
    .max(4 * 3_600_000),
  width: z.number().int().min(2).max(8192),
  height: z.number().int().min(2).max(8192),
  hasAudio: z.boolean().default(false),
  /** Volume of the clip's own sound (videos with audio). */
  volume: z.number().min(0).max(2).default(1),
  /**
   * The clip's own sound is speech (dialogue, narration): background music
   * ducks under it while it plays, like it does under the voiceover.
   */
  ducksMusic: z.boolean().default(false),
  /** Scene background colour. */
  color: color.default('#0b0b12'),
});
export type ExtraSource = z.infer<typeof ExtraSourceSchema>;

export const TransitionsSchema = z.object({
  intro: z.enum(['none', 'fade']),
  outro: z.enum(['none', 'fade']),
  durationMs: z.number().min(0).max(5000),
});

export const ProjectEditV2Schema = z.object({
  schemaVersion: z.literal(2),
  updatedAt: z.iso.datetime(),
  clips: z.array(ClipSchema).max(2000),
  /** Extra videos, images and scenes after the main recording (see ExtraSourceSchema). */
  extras: z.array(ExtraSourceSchema).max(100).default([]),
  zoom: z.object({
    autoEnabled: z.boolean(),
    settings: ZoomSettingsSchema,
    segments: z.array(ZoomSegmentSchema).max(5000),
  }),
  frame: FrameStyleSchema,
  output: OutputSchema,
  cursor: CursorStyleSchema,
  webcam: WebcamStyleSchema,
  audio: AudioSchema,
  texts: z.array(TextOverlaySchema).max(1000),
  images: z.array(ImageOverlaySchema).max(200).default([]),
  person: PersonSchema.default(DEFAULT_PERSON),
  captions: z.array(CaptionSchema).max(5000),
  captionStyle: CaptionStyleSchema,
  blurs: z.array(BlurRegionSchema).max(500),
  transitions: TransitionsSchema,
});
export type ProjectEditV2 = z.infer<typeof ProjectEditV2Schema>;
/** Current edit state type. */
export type ProjectEdit = ProjectEditV2;

/** v1 kept for migration. */
export const ProjectEditV1Schema = z.object({
  schemaVersion: z.literal(1),
  updatedAt: z.iso.datetime(),
  trim: z
    .object({ startMs: ms, endMs: ms })
    .refine((v) => v.endMs > v.startMs, 'trim.endMs must be greater than trim.startMs')
    .nullable(),
  autoZoom: z.object({ enabled: z.boolean() }),
});
export type ProjectEditV1 = z.infer<typeof ProjectEditV1Schema>;

export const DEFAULT_ZOOM_SETTINGS: ZoomSettings = {
  defaultScale: 1.6,
  minScale: 1,
  maxScale: 3,
  inMs: 350,
  holdMs: 900,
  outMs: 450,
  groupMs: 700,
  cooldownMs: 300,
  groupDistance: 0.15,
  followCursor: true,
  easing: 'easeInOutCubic',
  doubleClickBoost: 1.15,
};

const defaultTrack = (): AudioTrackSettings => ({
  volume: 1,
  muted: false,
  fadeInMs: 0,
  fadeOutMs: 0,
});

export function createDefaultEdit(now = new Date(), durationMs?: number): ProjectEditV2 {
  return {
    schemaVersion: EDIT_SCHEMA_VERSION,
    updatedAt: now.toISOString(),
    clips: durationMs && durationMs > 0 ? [{ id: 'clip-1', start: 0, end: durationMs }] : [],
    extras: [],
    zoom: { autoEnabled: true, settings: { ...DEFAULT_ZOOM_SETTINGS }, segments: [] },
    frame: {
      background: {
        kind: 'gradient',
        preset: 'midnight',
        from: '#1e1b4b',
        to: '#0f0f1a',
        angle: 135,
        color: '#111118',
        imageAssetId: null,
      },
      padding: 0.08,
      radius: 18,
      shadow: 0.6,
      alignX: 0,
      alignY: 0,
      deviceFrame: 'none',
      fit: 'contain',
      focusX: 0.5,
      focusY: 0.5,
      crop: { x: 0, y: 0, w: 1, h: 1 },
    },
    output: { aspect: '16:9', width: 1920, height: 1080, fps: 30 },
    cursor: {
      theme: 'subtle',
      ripple: { enabled: true, color: '#8b7cf6', size: 0.05 },
      highlight: { enabled: false, color: '#facc15', size: 0.03, opacity: 0.35 },
      spotlight: { enabled: false, radius: 0.18, dim: 0.5 },
      smoothing: 0.5,
      trail: { enabled: false, length: 12, color: '#8b7cf6' },
      scrollIndicator: true,
      render: { enabled: false, size: 1, style: 'arrow' },
    },
    webcam: {
      enabled: true,
      shape: 'circle',
      x: 0.88,
      y: 0.82,
      size: 0.24,
      borderWidth: 3,
      borderColor: '#ffffff',
      shadow: 0.5,
      opacity: 1,
      crop: 1,
      hidden: [],
      layout: 'overlay',
    },
    audio: {
      enhance: { ...DEFAULT_AUDIO_ENHANCE },
      sfx: { ...DEFAULT_SFX },
      voiceover: null,
      microphone: defaultTrack(),
      systemAudio: defaultTrack(),
      music: null,
    },
    texts: [],
    images: [],
    person: { ...DEFAULT_PERSON },
    captions: [],
    captionStyle: {
      enabled: true,
      fontSize: 40,
      color: '#ffffff',
      background: '#000000b3',
      position: 'bottom',
      preset: 'classic',
      highlightColor: '#facc15',
      uppercase: false,
      maxWords: 3,
      lowercase: false,
      font: 'sans',
    },
    blurs: [],
    transitions: { intro: 'none', outro: 'none', durationMs: 600 },
  };
}

/** Migration v1 → v2 (registered in index.ts). */
export function migrateEditV1(doc: Record<string, unknown>): Record<string, unknown> {
  const v1 = ProjectEditV1Schema.safeParse(doc);
  const base = createDefaultEdit(new Date());
  if (!v1.success) return { ...base, schemaVersion: 1 };
  return {
    ...base,
    updatedAt: v1.data.updatedAt,
    clips: v1.data.trim
      ? [{ id: 'clip-1', start: v1.data.trim.startMs, end: v1.data.trim.endMs }]
      : [],
    zoom: { ...base.zoom, autoEnabled: v1.data.autoZoom.enabled },
  };
}
