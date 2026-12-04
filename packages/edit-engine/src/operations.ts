/**
 * Typed, validated edit operations. The editor UI and the AI agent both
 * mutate projects ONLY through these, so every change is schema-validated,
 * reversible (via history snapshots), and visible on the timeline.
 */
import { z } from 'zod';
import {
  AspectPresetSchema,
  AudioEnhanceSchema,
  ImageOverlayBaseSchema,
  PersonSchema,
  SfxSchema,
  AudioTrackSettingsSchema,
  BackgroundSchema,
  BlurRegionBaseSchema,
  CaptionBaseSchema,
  CaptionStyleSchema,
  CursorStyleSchema,
  EasingSchema,
  FrameStyleSchema,
  captionWordsProblem,
  ProjectEditV2Schema,
  TextOverlayBaseSchema,
  TransitionsSchema,
  WebcamStyleSchema,
  ZoomSegmentBaseSchema,
  ZoomSettingsSchema,
  ZoomTypeSchema,
  type ClickEvent,
  type PointerSample,
  type ProjectEdit,
  type ZoomSegment,
} from '@screenflow/project-format';
import { generateAutoZoom } from '@screenflow/zoom-engine';
import {
  clipPositions,
  locateSource,
  normalizeClips,
  outputDuration,
  removeOutputRange,
  sourceEnd,
  splitAt,
  trimTo,
} from './timeline';

const ms = z.number().nonnegative();
const unit = z.number().min(0).max(1);
const objectShape = <T extends z.ZodType>(s: T) => s as unknown as z.ZodObject<z.ZodRawShape>;
/**
 * Patch schema: every field optional and WITHOUT its default — Zod 4 applies
 * defaults inside .partial(), which would silently reset unspecified fields.
 */
const partialOf = <T extends z.ZodType>(s: T) =>
  z
    .object(
      Object.fromEntries(
        Object.entries(objectShape(s).shape).map(([k, v]) => [
          k,
          ((v instanceof z.ZodDefault ? v.unwrap() : v) as z.ZodType).optional(),
        ]),
      ),
    )
    .strict();

// Zoom input without id/origin (assigned by the engine).
const ZoomInput = z.object({
  start: ms,
  end: ms,
  type: ZoomTypeSchema.default('manual'),
  scale: z.number().min(1).max(5).default(1.6),
  x: unit.default(0.5),
  y: unit.default(0.5),
  follow: z.boolean().default(false),
  easing: EasingSchema.default('easeInOutCubic'),
  inMs: ms.default(350),
  outMs: ms.default(450),
  region: z.object({ x: unit, y: unit, w: unit, h: unit }).nullable().optional(),
});

const TextInput = z.object({
  start: ms,
  end: ms,
  text: z.string().min(1).max(500),
  kind: z.enum(['text', 'callout', 'step', 'circle', 'arrow', 'list', 'counter']).default('text'),
  x: unit.default(0.5),
  y: unit.default(0.12),
  fontSize: z.number().min(8).max(200).default(56),
  color: z.string().default('#ffffff'),
  background: z.string().nullable().default(null),
  weight: z
    .union([z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800)])
    .default(700),
  animIn: z.enum(['none', 'fade', 'slide-up', 'pop']).default('fade'),
  animOut: z.enum(['none', 'fade', 'slide-up', 'pop']).default('fade'),
  step: z.number().int().min(1).max(99).nullable().default(null),
  behindSubject: z.boolean().default(false),
});

const ImageInput = z.object({
  start: ms,
  end: ms,
  assetId: z.string().min(1).max(100),
  x: unit.default(0.5),
  y: unit.default(0.45),
  size: z.number().min(0.05).max(1).default(0.55),
  frame: z.enum(['phone', 'browser', 'card', 'none']).default('phone'),
  anim: z.enum(['pop', 'slide-up', 'fade', 'none']).default('pop'),
  rotate: z.number().min(-20).max(20).default(0),
});

const BlurInput = z.object({
  start: ms,
  end: ms,
  x: unit,
  y: unit,
  w: unit,
  h: unit,
  strength: z.number().min(2).max(60).default(18),
});

export const EditOperationSchema = z.discriminatedUnion('op', [
  z
    .object({ op: z.literal('trim_clip'), start: ms, end: ms })
    .describe('Keep only the OUTPUT range [start,end] (ms).'),
  z
    .object({ op: z.literal('split_clip'), at: ms })
    .describe('Split the clip at OUTPUT time `at` (ms).'),
  z
    .object({ op: z.literal('remove_timeline_range'), start: ms, end: ms })
    .describe('Ripple-delete OUTPUT range [start,end] (ms).'),
  z.object({ op: z.literal('delete_clip'), clipId: z.string() }),
  z.object({
    op: z.literal('set_clip_bounds'),
    clipId: z.string(),
    start: ms.optional(),
    end: ms.optional(),
  }),
  z.object({
    op: z.literal('move_clip'),
    clipId: z.string(),
    toIndex: z.number().int().nonnegative(),
  }),
  z
    .object({
      op: z.literal('set_clips'),
      clips: z
        .array(z.object({ start: ms, end: ms, speed: z.number().min(0.1).max(8).optional() }))
        .min(1)
        .max(2000),
    })
    .describe(
      'Replace the whole cut list: SOURCE ranges [start,end] (ms), played in order; optional speed per clip (0.5 = hold a still screen twice as long for reading, 2 = speed through waiting).',
    ),
  z
    .object({
      op: z.literal('set_clip_speed'),
      clipId: z.string(),
      speed: z.number().min(0.1).max(8),
    })
    .describe('Change one clip’s playback speed (1 = normal).'),
  z.object({
    op: z.literal('add_zoom'),
    zoom: ZoomInput,
    origin: z.enum(['manual', 'ai']).default('manual'),
  }),
  z.object({
    op: z.literal('update_zoom'),
    id: z.string(),
    patch: partialOf(ZoomSegmentBaseSchema).omit({ id: true }),
  }),
  z.object({ op: z.literal('remove_zoom'), id: z.string() }),
  z.object({
    op: z.literal('set_auto_zoom'),
    enabled: z.boolean().optional(),
    settings: partialOf(ZoomSettingsSchema).optional(),
    regenerate: z.boolean().default(true),
  }),
  z.object({ op: z.literal('set_background'), background: partialOf(BackgroundSchema) }),
  z.object({
    op: z.literal('set_frame'),
    frame: partialOf(FrameStyleSchema).omit({ background: true }),
  }),
  z.object({
    op: z.literal('set_aspect_ratio'),
    aspect: AspectPresetSchema,
    width: z.number().int().min(16).max(7680).optional(),
    height: z.number().int().min(16).max(4320).optional(),
  }),
  z.object({
    op: z.literal('set_output'),
    fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]).optional(),
    resolution: z.enum(['720p', '1080p', '1440p', '2160p']).optional(),
  }),
  z.object({ op: z.literal('add_text'), text: TextInput }),
  z.object({
    op: z.literal('update_text'),
    id: z.string(),
    patch: partialOf(TextOverlayBaseSchema).omit({ id: true }),
  }),
  z.object({ op: z.literal('remove_text'), id: z.string() }),
  z.object({
    op: z.literal('add_captions'),
    captions: z
      .array(
        z.object({
          start: ms,
          end: ms,
          text: z.string().min(1).max(500),
          words: z
            .array(z.object({ start: ms, end: ms }))
            .max(200)
            .optional()
            .describe('Measured SOURCE ms of each word of text (split on spaces), in order'),
        }),
      )
      .min(1)
      .max(2000),
    replace: z.boolean().default(false),
  }),
  z.object({
    op: z.literal('update_caption'),
    id: z.string(),
    patch: partialOf(CaptionBaseSchema).omit({ id: true }),
  }),
  z.object({ op: z.literal('remove_caption'), id: z.string() }),
  z.object({ op: z.literal('set_caption_style'), style: partialOf(CaptionStyleSchema) }),
  z
    .object({ op: z.literal('set_cursor_effect'), cursor: z.record(z.string(), z.unknown()) })
    .describe(
      'Deep-partial CursorStyle: theme, ripple{enabled,color,size}, highlight{...}, spotlight{...}, smoothing, trail{...}, scrollIndicator',
    ),
  z.object({ op: z.literal('set_webcam'), webcam: partialOf(WebcamStyleSchema) }),
  z.object({
    op: z.literal('set_audio'),
    track: z.enum(['microphone', 'systemAudio', 'music', 'voiceover']),
    settings: partialOf(AudioTrackSettingsSchema),
  }),
  z.object({ op: z.literal('set_audio_enhance'), enhance: partialOf(AudioEnhanceSchema) }),
  z.object({ op: z.literal('set_sfx'), sfx: partialOf(SfxSchema) }),
  z
    .object({ op: z.literal('set_person'), person: partialOf(PersonSchema) })
    .describe(
      'Person segmentation: enabled, background keep|blur|color|image, blur, color, imageAssetId, feather.',
    ),
  z
    .object({ op: z.literal('add_image'), image: ImageInput })
    .describe(
      'Image card (screenshot/proof/photo asset) in a phone, browser or card frame; SOURCE ms.',
    ),
  z.object({
    op: z.literal('update_image'),
    id: z.string(),
    patch: partialOf(ImageOverlayBaseSchema).omit({ id: true }),
  }),
  z.object({ op: z.literal('remove_image'), id: z.string() }),
  z
    .object({ op: z.literal('add_hook_clip'), start: ms, end: ms })
    .describe(
      'Copy a SOURCE range [start,end] to the very start of the video as a hook (result first / best moment first).',
    ),
  z.object({
    op: z.literal('set_music'),
    assetId: z.string().min(1).max(100),
    name: z.string().max(200),
  }),
  z.object({ op: z.literal('remove_music') }),
  z
    .object({
      op: z.literal('set_voiceover'),
      assetId: z.string().min(1).max(100),
      name: z.string().max(200),
    })
    .describe(
      'Narration/voiceover audio asset on the OUTPUT timeline (from 0 s); music ducks under it.',
    ),
  z.object({ op: z.literal('remove_voiceover') }),
  z.object({ op: z.literal('add_blur'), blur: BlurInput }),
  z.object({
    op: z.literal('update_blur'),
    id: z.string(),
    patch: partialOf(BlurRegionBaseSchema).omit({ id: true }),
  }),
  z.object({ op: z.literal('remove_blur'), id: z.string() }),
  z.object({ op: z.literal('apply_transition'), transitions: partialOf(TransitionsSchema) }),
  z
    .object({
      op: z.literal('add_source'),
      source: z.object({
        kind: z.enum(['video', 'image', 'scene']),
        assetId: z.string().min(1).max(100).nullable().optional(),
        name: z.string().min(1).max(200),
        durationMs: z
          .number()
          .min(50)
          .max(4 * 3_600_000),
        width: z.number().int().min(2).max(8192),
        height: z.number().int().min(2).max(8192),
        hasAudio: z.boolean().optional(),
        volume: z.number().min(0).max(2).optional(),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .optional(),
      }),
      at: z.union([z.enum(['start', 'end']), ms]).default('end'),
    })
    .describe(
      'Add footage after the main recording — another video, a still image, or a blank scene (title/end card) — and place it on the OUTPUT timeline at "start", "end" or an output ms (the clip there is split). It gets its own SOURCE range; texts and captions on it use that range.',
    ),
  z.object({ op: z.literal('remove_source'), id: z.string() }),
  z.object({
    op: z.literal('update_source'),
    id: z.string(),
    patch: z
      .object({
        name: z.string().min(1).max(200).optional(),
        volume: z.number().min(0).max(2).optional(),
        ducksMusic: z.boolean().optional(),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .optional(),
      })
      .strict(),
  }),
]);
export type EditOperation = z.input<typeof EditOperationSchema>;
export type ParsedEditOperation = z.output<typeof EditOperationSchema>;

export interface EditContext {
  /** Source duration (ms) of the screen recording. */
  durationMs: number;
  sourceWidth: number;
  sourceHeight: number;
  clicks?: readonly ClickEvent[];
  pointer?: readonly PointerSample[];
}

export class EditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EditError';
  }
}

function nextId(prefix: string, existing: Iterable<{ id: string }>): string {
  let max = 0;
  for (const e of existing) {
    const m = new RegExp(`^${prefix}-(\\d+)$`).exec(e.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${max + 1}`;
}

function idFactory(prefix: string, existing: Iterable<{ id: string }>): () => string {
  const items = [...existing];
  return () => {
    const id = nextId(prefix, items);
    items.push({ id });
    return id;
  };
}

function deepMerge<T>(base: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    const cur = out[k];
    if (
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      cur &&
      typeof cur === 'object' &&
      !Array.isArray(cur)
    ) {
      out[k] = deepMerge(cur, v as Record<string, unknown>);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

function requireIn<T extends { id: string }>(list: readonly T[], id: string, what: string): number {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) throw new EditError(`${what} "${id}" not found`);
  return i;
}

function checkSourceRange(start: number, end: number, ctx: EditContext, what: string): void {
  if (end <= start) throw new EditError(`${what}: end (${end}) must be after start (${start})`);
  if (start > ctx.durationMs + 1)
    throw new EditError(
      `${what}: start ${start}ms is beyond the recording (${Math.round(ctx.durationMs)}ms)`,
    );
}

const RESOLUTION_HEIGHT = { '720p': 720, '1080p': 1080, '1440p': 1440, '2160p': 2160 } as const;

/** Output size for an aspect preset at a base height (even dimensions). */
export function outputSizeFor(
  aspect: z.infer<typeof AspectPresetSchema>,
  baseHeight: number,
  source: { width: number; height: number },
  custom?: { width?: number; height?: number },
): { width: number; height: number } {
  const even = (n: number) => Math.max(16, Math.round(n / 2) * 2);
  switch (aspect) {
    case '16:9':
      return { width: even((baseHeight * 16) / 9), height: even(baseHeight) };
    case '9:16':
      return { width: even(baseHeight), height: even((baseHeight * 16) / 9) };
    case '1:1':
      return { width: even(baseHeight), height: even(baseHeight) };
    case '4:3':
      return { width: even((baseHeight * 4) / 3), height: even(baseHeight) };
    case 'original': {
      const r = source.width > 0 && source.height > 0 ? source.width / source.height : 16 / 9;
      return { width: even(baseHeight * r), height: even(baseHeight) };
    }
    case 'custom':
      return { width: even(custom?.width ?? 1920), height: even(custom?.height ?? 1080) };
  }
}

/** Base height (shorter side for portrait) used to recompute size on aspect change. */
function baseHeightOf(edit: ProjectEdit): number {
  const { width, height, aspect } = edit.output;
  return aspect === '9:16' ? width : height;
}

/** Re-derive automatic zoom segments from clicks, keeping manual/AI ones. */
export function regenerateAutoZoom(edit: ProjectEdit, ctx: EditContext): ProjectEdit {
  const kept = edit.zoom.segments.filter((s) => s.origin !== 'auto');
  if (!edit.zoom.autoEnabled || !ctx.clicks || ctx.clicks.length === 0) {
    return { ...edit, zoom: { ...edit.zoom, segments: kept } };
  }
  const generated = generateAutoZoom(ctx.clicks, edit.zoom.settings, {
    durationMs: ctx.durationMs,
    hasPointer: (ctx.pointer?.length ?? 0) > 0,
  }) as ZoomSegment[];
  return {
    ...edit,
    zoom: { ...edit.zoom, segments: [...kept, ...generated].sort((a, b) => a.start - b.start) },
  };
}

/** Apply one operation. Throws EditError for invalid input; result is schema-validated. */
export function applyOperation(
  edit: ProjectEdit,
  input: EditOperation,
  mainCtx: EditContext,
): ProjectEdit {
  // With extra sources the SOURCE timeline is longer than the main recording.
  const extras0 = edit.extras ?? [];
  const ctx: EditContext = { ...mainCtx, durationMs: sourceEnd(mainCtx.durationMs, extras0) };
  const parsed = EditOperationSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new EditError(
      `Invalid operation: ${issue ? `${issue.path.join('.')}: ${issue.message}` : 'unknown'}`,
    );
  }
  const op = parsed.data;
  let e: ProjectEdit = {
    ...edit,
    extras: extras0,
    clips: normalizeClips(edit.clips, mainCtx.durationMs, extras0),
  };
  const clipId = idFactory('clip', e.clips);

  switch (op.op) {
    case 'trim_clip': {
      const total = outputDuration(e.clips);
      if (op.end <= op.start) throw new EditError('trim_clip: end must be after start');
      if (op.start >= total)
        throw new EditError(
          `trim_clip: start ${op.start}ms is beyond the timeline (${Math.round(total)}ms)`,
        );
      e = { ...e, clips: trimTo(e.clips, op.start, Math.min(op.end, total), clipId) };
      break;
    }
    case 'split_clip':
      e = { ...e, clips: splitAt(e.clips, op.at, clipId) };
      break;
    case 'remove_timeline_range': {
      if (op.end <= op.start) throw new EditError('remove_timeline_range: end must be after start');
      const next = removeOutputRange(e.clips, op.start, op.end, clipId);
      if (next.length === 0)
        throw new EditError('remove_timeline_range would remove the entire video');
      e = { ...e, clips: next };
      break;
    }
    case 'delete_clip': {
      requireIn(e.clips, op.clipId, 'Clip');
      if (e.clips.length === 1) throw new EditError('Cannot delete the only clip');
      e = { ...e, clips: e.clips.filter((c) => c.id !== op.clipId) };
      break;
    }
    case 'set_clip_bounds': {
      const i = requireIn(e.clips, op.clipId, 'Clip');
      const c = e.clips[i]!;
      // A clip stays inside the source it plays (the recording or an added clip).
      const seg = locateSource(c.start, mainCtx.durationMs, e.extras)?.segment ?? {
        start: 0,
        end: mainCtx.durationMs,
      };
      const start = Math.max(seg.start, op.start ?? c.start);
      const end = Math.min(seg.end, op.end ?? c.end);
      if (end - start < 50) throw new EditError('Clip would be shorter than 50ms');
      const clips = [...e.clips];
      clips[i] = { ...c, start, end };
      e = { ...e, clips };
      break;
    }
    case 'set_clips': {
      const clips = op.clips.map((c, i) => {
        if (c.end - c.start < 50)
          throw new EditError(`set_clips: clip ${i + 1} is shorter than 50ms`);
        if (c.start > ctx.durationMs)
          throw new EditError(`set_clips: clip ${i + 1} starts beyond the recording`);
        if (!locateSource(c.start, mainCtx.durationMs, e.extras))
          throw new EditError(
            `set_clips: clip ${i + 1} starts at ${c.start}ms, between two sources where there is no footage`,
          );
        return {
          id: `clip-${i + 1}`,
          start: c.start,
          end: Math.min(c.end, ctx.durationMs),
          ...(c.speed !== undefined && c.speed !== 1 ? { speed: c.speed } : {}),
        };
      });
      e = { ...e, clips };
      break;
    }
    case 'set_clip_speed': {
      const i = requireIn(e.clips, op.clipId, 'Clip');
      const clips = [...e.clips];
      const { speed: _old, ...rest } = clips[i]!;
      clips[i] = op.speed === 1 ? rest : { ...rest, speed: op.speed };
      e = { ...e, clips };
      break;
    }
    case 'move_clip': {
      const i = requireIn(e.clips, op.clipId, 'Clip');
      const clips = [...e.clips];
      const [c] = clips.splice(i, 1);
      clips.splice(Math.min(op.toIndex, clips.length), 0, c!);
      e = { ...e, clips };
      break;
    }
    case 'add_zoom': {
      checkSourceRange(op.zoom.start, op.zoom.end, ctx, 'add_zoom');
      const seg: ZoomSegment = {
        ...op.zoom,
        id: nextId(op.origin === 'ai' ? 'ai-zoom' : 'zoom', e.zoom.segments),
        end: Math.min(op.zoom.end, ctx.durationMs),
        origin: op.origin,
        enabled: true,
        region: op.zoom.region ?? null,
      };
      e = {
        ...e,
        zoom: { ...e.zoom, segments: [...e.zoom.segments, seg].sort((a, b) => a.start - b.start) },
      };
      break;
    }
    case 'update_zoom': {
      const i = requireIn(e.zoom.segments, op.id, 'Zoom');
      const segments = [...e.zoom.segments];
      const prev = segments[i]!;
      // Editing an auto segment turns it into a manual one so regeneration won't discard the change.
      const updated = {
        ...prev,
        ...op.patch,
        origin: prev.origin === 'auto' ? 'manual' : prev.origin,
      } as ZoomSegment;
      checkSourceRange(updated.start, updated.end, ctx, 'update_zoom');
      segments[i] = updated;
      e = { ...e, zoom: { ...e.zoom, segments: segments.sort((a, b) => a.start - b.start) } };
      break;
    }
    case 'remove_zoom':
      requireIn(e.zoom.segments, op.id, 'Zoom');
      e = { ...e, zoom: { ...e.zoom, segments: e.zoom.segments.filter((s) => s.id !== op.id) } };
      break;
    case 'set_auto_zoom': {
      e = {
        ...e,
        zoom: {
          ...e.zoom,
          autoEnabled: op.enabled ?? e.zoom.autoEnabled,
          settings: { ...e.zoom.settings, ...(op.settings ?? {}) },
        },
      };
      if (op.regenerate) e = regenerateAutoZoom(e, ctx);
      break;
    }
    case 'set_background':
      e = { ...e, frame: { ...e.frame, background: { ...e.frame.background, ...op.background } } };
      break;
    case 'set_frame':
      e = { ...e, frame: { ...e.frame, ...op.frame } };
      break;
    case 'set_aspect_ratio': {
      const size = outputSizeFor(
        op.aspect,
        baseHeightOf(e),
        { width: ctx.sourceWidth, height: ctx.sourceHeight },
        op,
      );
      e = { ...e, output: { ...e.output, aspect: op.aspect, ...size } };
      break;
    }
    case 'set_output': {
      let output = { ...e.output, fps: op.fps ?? e.output.fps };
      if (op.resolution) {
        const size = outputSizeFor(
          output.aspect,
          RESOLUTION_HEIGHT[op.resolution],
          { width: ctx.sourceWidth, height: ctx.sourceHeight },
          output,
        );
        output = { ...output, ...size };
      }
      e = { ...e, output };
      break;
    }
    case 'add_text': {
      checkSourceRange(op.text.start, op.text.end, ctx, 'add_text');
      e = {
        ...e,
        texts: [
          ...e.texts,
          { ...op.text, id: nextId('text', e.texts) } as ProjectEdit['texts'][number],
        ],
      };
      break;
    }
    case 'update_text': {
      const i = requireIn(e.texts, op.id, 'Text');
      const texts = [...e.texts];
      texts[i] = { ...texts[i]!, ...op.patch } as ProjectEdit['texts'][number];
      e = { ...e, texts };
      break;
    }
    case 'remove_text':
      requireIn(e.texts, op.id, 'Text');
      e = { ...e, texts: e.texts.filter((t) => t.id !== op.id) };
      break;
    case 'add_image': {
      checkSourceRange(op.image.start, op.image.end, ctx, 'add_image');
      const images = e.images ?? [];
      e = {
        ...e,
        images: [
          ...images,
          { ...op.image, id: nextId('img', images) } as ProjectEdit['images'][number],
        ],
      };
      break;
    }
    case 'update_image': {
      const images = [...(e.images ?? [])];
      const i = requireIn(images, op.id, 'Image');
      images[i] = { ...images[i]!, ...op.patch } as ProjectEdit['images'][number];
      e = { ...e, images };
      break;
    }
    case 'remove_image':
      requireIn(e.images ?? [], op.id, 'Image');
      e = { ...e, images: (e.images ?? []).filter((x) => x.id !== op.id) };
      break;
    case 'set_person':
      e = { ...e, person: { ...e.person, ...op.person } };
      break;
    case 'add_captions': {
      const base = op.replace ? [] : e.captions;
      const make = idFactory('cap', base);
      const added = op.captions.map((c) => ({ ...c, id: make() }));
      for (const [i, c] of added.entries()) {
        const bad = captionWordsProblem(c);
        if (bad) throw new EditError(`add_captions: caption ${i + 1}: ${bad}`);
      }
      e = { ...e, captions: [...base, ...added].sort((a, b) => a.start - b.start) };
      break;
    }
    case 'update_caption': {
      const i = requireIn(e.captions, op.id, 'Caption');
      const captions = [...e.captions];
      const next = { ...captions[i]!, ...op.patch } as ProjectEdit['captions'][number];
      // New text without new word timings: the old timings no longer fit (manual edit).
      if (op.patch.text !== undefined && op.patch.words === undefined) delete next.words;
      const bad = captionWordsProblem(next);
      if (bad) throw new EditError(`update_caption: ${bad}`);
      captions[i] = next;
      e = { ...e, captions };
      break;
    }
    case 'remove_caption':
      requireIn(e.captions, op.id, 'Caption');
      e = { ...e, captions: e.captions.filter((c) => c.id !== op.id) };
      break;
    case 'set_caption_style':
      e = { ...e, captionStyle: { ...e.captionStyle, ...op.style } };
      break;
    case 'set_cursor_effect': {
      const merged = deepMerge(e.cursor, op.cursor);
      const check = CursorStyleSchema.safeParse(merged);
      if (!check.success)
        throw new EditError(
          `set_cursor_effect: ${check.error.issues[0]?.path.join('.')}: ${check.error.issues[0]?.message}`,
        );
      e = { ...e, cursor: check.data };
      break;
    }
    case 'set_webcam':
      e = { ...e, webcam: { ...e.webcam, ...op.webcam } };
      break;
    case 'set_audio': {
      if (op.track === 'voiceover') {
        if (!e.audio.voiceover) throw new EditError('No voiceover added');
        e = {
          ...e,
          audio: {
            ...e.audio,
            voiceover: {
              ...e.audio.voiceover,
              settings: { ...e.audio.voiceover.settings, ...op.settings },
            },
          },
        };
      } else if (op.track === 'music') {
        if (!e.audio.music) throw new EditError('No background music added');
        e = {
          ...e,
          audio: {
            ...e.audio,
            music: { ...e.audio.music, settings: { ...e.audio.music.settings, ...op.settings } },
          },
        };
      } else {
        e = { ...e, audio: { ...e.audio, [op.track]: { ...e.audio[op.track], ...op.settings } } };
      }
      break;
    }
    case 'set_audio_enhance':
      e = { ...e, audio: { ...e.audio, enhance: { ...e.audio.enhance, ...op.enhance } } };
      break;
    case 'set_sfx':
      e = { ...e, audio: { ...e.audio, sfx: { ...e.audio.sfx, ...op.sfx } } };
      break;
    case 'add_hook_clip': {
      if (op.end - op.start < 300)
        throw new EditError('add_hook_clip: the hook must be at least 0.3 s');
      if (op.end - op.start > 15_000)
        throw new EditError('add_hook_clip: keep the hook under 15 s');
      checkSourceRange(op.start, op.end, ctx, 'add_hook_clip');
      const id = `hook-${e.clips.length + 1}-${Math.round(op.start)}`;
      e = { ...e, clips: [{ id, start: op.start, end: op.end }, ...e.clips] };
      break;
    }
    case 'set_voiceover':
      e = {
        ...e,
        audio: {
          ...e.audio,
          voiceover: {
            assetId: op.assetId,
            name: op.name,
            settings: e.audio.voiceover?.settings ?? {
              volume: 1,
              muted: false,
              fadeInMs: 0,
              fadeOutMs: 200,
            },
          },
        },
      };
      break;
    case 'remove_voiceover':
      e = { ...e, audio: { ...e.audio, voiceover: null } };
      break;
    case 'set_music':
      e = {
        ...e,
        audio: {
          ...e.audio,
          music: {
            assetId: op.assetId,
            name: op.name,
            settings: e.audio.music?.settings ?? {
              volume: 0.25,
              muted: false,
              fadeInMs: 1000,
              fadeOutMs: 1500,
            },
          },
        },
      };
      break;
    case 'remove_music':
      e = { ...e, audio: { ...e.audio, music: null } };
      break;
    case 'add_blur':
      checkSourceRange(op.blur.start, op.blur.end, ctx, 'add_blur');
      e = { ...e, blurs: [...e.blurs, { ...op.blur, id: nextId('blur', e.blurs) }] };
      break;
    case 'update_blur': {
      const i = requireIn(e.blurs, op.id, 'Blur');
      const blurs = [...e.blurs];
      blurs[i] = { ...blurs[i]!, ...op.patch } as ProjectEdit['blurs'][number];
      e = { ...e, blurs };
      break;
    }
    case 'remove_blur':
      requireIn(e.blurs, op.id, 'Blur');
      e = { ...e, blurs: e.blurs.filter((b) => b.id !== op.id) };
      break;
    case 'apply_transition':
      e = { ...e, transitions: { ...e.transitions, ...op.transitions } };
      break;
    case 'add_source': {
      const src = op.source;
      if (src.kind === 'scene' ? !!src.assetId : !src.assetId)
        throw new EditError(
          src.kind === 'scene'
            ? 'add_source: a scene has no assetId'
            : `add_source: a ${src.kind} needs the assetId of its media`,
        );
      // Its own range, one second after everything else (ranges never touch).
      const start = Math.ceil(ctx.durationMs / 1000) * 1000 + 1000;
      const extra = {
        id: nextId('src', e.extras),
        kind: src.kind,
        assetId: src.assetId ?? null,
        name: src.name,
        start,
        durationMs: src.durationMs,
        width: src.width,
        height: src.height,
        hasAudio: src.kind === 'video' && !!src.hasAudio,
        volume: src.volume ?? 1,
        ducksMusic: false,
        color: src.color ?? '#0b0b12',
      };
      let clips = e.clips;
      let index = clips.length;
      if (op.at === 'start') index = 0;
      else if (typeof op.at === 'number' && op.at < outputDuration(clips)) {
        const at = op.at;
        clips = splitAt(clips, at, clipId);
        index = clipPositions(clips).findIndex((p) => p.outputStart >= at - 0.5);
        if (index < 0) index = clips.length;
      }
      const clip = { id: clipId(), start, end: start + src.durationMs };
      e = {
        ...e,
        extras: [...e.extras, extra],
        clips: [...clips.slice(0, index), clip, ...clips.slice(index)],
      };
      break;
    }
    case 'remove_source': {
      const i = requireIn(e.extras, op.id, 'Source');
      const x = e.extras[i]!;
      const inside = (t: number) => t >= x.start && t < x.start + x.durationMs;
      const clips = e.clips.filter((c) => !inside(c.start));
      if (clips.length === 0) throw new EditError('remove_source would remove the entire video');
      // Everything anchored in its range goes with it.
      e = {
        ...e,
        extras: e.extras.filter((s) => s.id !== op.id),
        clips,
        texts: e.texts.filter((t) => !inside(t.start)),
        captions: e.captions.filter((c) => !inside(c.start)),
        blurs: e.blurs.filter((b) => !inside(b.start)),
        images: e.images.filter((im) => !inside(im.start)),
        zoom: { ...e.zoom, segments: e.zoom.segments.filter((z) => !inside(z.start)) },
      };
      break;
    }
    case 'update_source': {
      const i = requireIn(e.extras, op.id, 'Source');
      const extras = [...e.extras];
      extras[i] = { ...extras[i]!, ...op.patch };
      e = { ...e, extras };
      break;
    }
  }

  e = { ...e, clips: normalizeClips(e.clips, mainCtx.durationMs, e.extras) };
  e = { ...e, updatedAt: new Date().toISOString() };
  const valid = ProjectEditV2Schema.safeParse(e);
  if (!valid.success) {
    const i = valid.error.issues[0];
    throw new EditError(
      `Edit would be invalid: ${i ? `${i.path.join('.')}: ${i.message}` : 'unknown'}`,
    );
  }
  return valid.data;
}

/** Apply a list of operations atomically: all succeed or none apply. */
export function applyOperations(
  edit: ProjectEdit,
  ops: readonly EditOperation[],
  ctx: EditContext,
): ProjectEdit {
  let e = edit;
  ops.forEach((op, i) => {
    try {
      e = applyOperation(e, op, ctx);
    } catch (err) {
      throw new EditError(
        `Operation ${i + 1} (${(op as { op: string }).op}) failed: ${(err as Error).message}`,
      );
    }
  });
  return e;
}

const sec = (n: number) => `${(n / 1000).toFixed(1)}s`;

/** Human-readable summary for approval UIs and agent transcripts. */
export function describeOperation(op: EditOperation): string {
  const o = op as ParsedEditOperation;
  switch (o.op) {
    case 'trim_clip':
      return `Trim video to ${sec(o.start)}–${sec(o.end)}`;
    case 'split_clip':
      return `Split at ${sec(o.at)}`;
    case 'remove_timeline_range':
      return `Remove ${sec(o.start)}–${sec(o.end)} (${sec(o.end - o.start)})`;
    case 'delete_clip':
      return `Delete clip ${o.clipId}`;
    case 'set_clip_bounds':
      return `Adjust clip ${o.clipId} bounds`;
    case 'set_clips':
      return `Set ${o.clips.length} clip(s), ${(o.clips.reduce((n, c) => n + (c.end - c.start) / (c.speed ?? 1), 0) / 1000).toFixed(1)}s total`;
    case 'set_clip_speed':
      return `Clip ${o.clipId} speed ${o.speed}×`;
    case 'move_clip':
      return `Move clip ${o.clipId} to position ${o.toIndex + 1}`;
    case 'add_zoom':
      return `Add ${o.zoom.type ?? 'manual'} zoom ${(o.zoom.scale ?? 1.6).toFixed(2)}× at (${(o.zoom.x ?? 0.5).toFixed(2)}, ${(o.zoom.y ?? 0.5).toFixed(2)}) ${sec(o.zoom.start)}–${sec(o.zoom.end)}`;
    case 'update_zoom':
      return `Update zoom ${o.id}: ${Object.keys(o.patch).join(', ')}`;
    case 'remove_zoom':
      return `Remove zoom ${o.id}`;
    case 'set_auto_zoom':
      return `Auto zoom ${o.enabled === false ? 'off' : 'on'}${
        o.settings
          ? ` (${Object.entries(o.settings)
              .map(([k, v]) => `${k}=${String(v)}`)
              .join(', ')})`
          : ''
      }`;
    case 'set_background':
      return `Background: ${Object.entries(o.background)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ')}`;
    case 'set_frame':
      return `Frame style: ${Object.entries(o.frame)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ')}`;
    case 'set_aspect_ratio':
      return `Aspect ratio ${o.aspect}`;
    case 'set_output':
      return `Output ${o.resolution ?? ''} ${o.fps ? `${o.fps}fps` : ''}`.trim();
    case 'add_text':
      return `Add ${o.text.kind ?? 'text'} “${o.text.text}” ${sec(o.text.start)}–${sec(o.text.end)}`;
    case 'update_text':
      return `Update text ${o.id}`;
    case 'remove_text':
      return `Remove text ${o.id}`;
    case 'add_image':
      return `Add ${o.image.frame ?? 'phone'} image card ${sec(o.image.start)}–${sec(o.image.end)}`;
    case 'update_image':
      return `Update image ${o.id}`;
    case 'remove_image':
      return `Remove image ${o.id}`;
    case 'set_person':
      return `Person: ${Object.entries(o.person)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ')}`;
    case 'add_captions':
      return `${o.replace ? 'Replace' : 'Add'} ${o.captions.length} caption(s)`;
    case 'update_caption':
      return `Update caption ${o.id}`;
    case 'remove_caption':
      return `Remove caption ${o.id}`;
    case 'set_caption_style':
      return 'Caption style';
    case 'set_cursor_effect':
      return `Cursor: ${Object.keys(o.cursor).join(', ')}`;
    case 'set_webcam':
      return `Webcam: ${Object.keys(o.webcam).join(', ')}`;
    case 'set_audio':
      return `Audio ${o.track}: ${Object.entries(o.settings)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ')}`;
    case 'set_sfx':
      return `Sound effects: ${Object.entries(o.sfx)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ')}`;
    case 'add_hook_clip':
      return `Hook: copy ${sec(o.start)}–${sec(o.end)} to the start`;
    case 'set_audio_enhance':
      return `Audio enhancement: ${Object.entries(o.enhance)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ')}`;
    case 'set_music':
      return `Background music “${o.name}”`;
    case 'remove_music':
      return 'Remove background music';
    case 'set_voiceover':
      return `Voiceover “${o.name}”`;
    case 'remove_voiceover':
      return 'Remove voiceover';
    case 'add_blur':
      return `Blur region ${sec(o.blur.start)}–${sec(o.blur.end)}`;
    case 'update_blur':
      return `Update blur ${o.id}`;
    case 'remove_blur':
      return `Remove blur ${o.id}`;
    case 'apply_transition':
      return `Transitions: ${Object.entries(o.transitions)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ')}`;
    case 'add_source':
      return `Add ${o.source.kind === 'scene' ? 'scene' : o.source.kind} “${o.source.name}” (${sec(o.source.durationMs)}) at ${typeof o.at === 'number' ? sec(o.at) : `the ${o.at}`}`;
    case 'remove_source':
      return `Remove source ${o.id}`;
    case 'update_source':
      return `Update source ${o.id}: ${Object.keys(o.patch).join(', ')}`;
  }
}
