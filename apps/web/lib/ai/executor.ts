'use client';
/**
 * Executes AI tool calls in the browser against the LOCAL project. Read tools
 * return measured data/frames; write tools stage validated operations into a
 * draft (never applied without user approval); actions are gated.
 */
import {
  applyOperation,
  clipPositions,
  describeOperation,
  locateSource,
  outputDuration,
  outputToSource,
  sourceEnd,
  sourceRangeToOutput,
  sourceToOutput,
  type EditOperation,
} from '@screenflow/edit-engine';
import type { ProjectEdit } from '@screenflow/project-format';
import { computeLayout, createRenderModel, renderFrame } from '@screenflow/video-engine';
import { frameShot } from '../analysis/framing';
import {
  analyzeAudio,
  contactSheet,
  detectSceneChanges,
  detectSilence,
  extractFrames,
  measureContent,
} from '../analysis/media-analysis';
import {
  apply,
  contextFor,
  editor,
  flushSave,
  propose,
  rejectProposal,
  undoLastAiEdit,
  updateProjectRecord,
} from '../editor/state';
import { exportStore, runExport } from '../export/controller';
import type { ProjectRecord } from '../storage/db';
import { hasEmbeddedAudio } from '@screenflow/project-format';
import { transcribe } from '../analysis/transcribe';
import { addAsset, getMediaFile } from '../storage/projects';
import { buildAutoPlan, findDeadAir, type AutoEditStyle } from './auto-plan';
import { editStyle, playbookText } from './edit-styles';
import { staleStretches } from './retention';
import { loadExtraSources, personMatter } from '../vision/render-extras';
import { reviewScript } from './script-review';
import { MUSIC_MOODS, composeTrack, renderTrack, type MusicMood } from '../audio/music-gen';
import { planShots, type PlanFormat } from '../plan/shot-planner';
import { nextSourceStart, sceneOps, sourceFromFile, type InsertAt } from '../editor/sources';
import { SourceFrames } from '../media/source-frames';
import { toolByName } from './tool-defs';

export type ToolResultContent =
  | string
  | (
      | { type: 'text'; text: string }
      | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }
    )[];

export interface ToolOutcome {
  content: ToolResultContent;
  isError: boolean;
  /** Short line for the chat transcript. */
  summary: string;
  images?: string[];
}

export interface DraftState {
  base: ProjectEdit;
  edit: ProjectEdit;
  ops: EditOperation[];
  /** Set once propose_staged_edits turned the draft into a proposal. */
  proposed?: boolean;
}

export interface ExecutorHooks {
  /** Ask the user to approve an export; resolves true/false. */
  confirmExport(details: string): Promise<boolean>;
  /** Full control: the user allowed applying edits without approving each one. */
  autopilot?(): boolean;
}

const WRITE_TOOL_OP: Record<string, string> = {
  add_zoom: 'add_zoom',
  update_zoom: 'update_zoom',
  remove_zoom: 'remove_zoom',
  set_auto_zoom: 'set_auto_zoom',
  trim_clip: 'trim_clip',
  split_clip: 'split_clip',
  remove_timeline_range: 'remove_timeline_range',
  set_clips: 'set_clips',
  set_clip_speed: 'set_clip_speed',
  move_clip: 'move_clip',
  remove_source: 'remove_source',
  update_source: 'update_source',
  set_background: 'set_background',
  set_frame: 'set_frame',
  set_aspect_ratio: 'set_aspect_ratio',
  set_output: 'set_output',
  add_text: 'add_text',
  update_text: 'update_text',
  remove_text: 'remove_text',
  add_captions: 'add_captions',
  set_caption_style: 'set_caption_style',
  set_sound_effects: 'set_sfx',
  set_person: 'set_person',
  update_image_card: 'update_image',
  remove_image_card: 'remove_image',
  add_hook_clip: 'add_hook_clip',
  set_cursor_effect: 'set_cursor_effect',
  set_webcam_position: 'set_webcam',
  set_audio_volume: 'set_audio',
  set_audio_enhancement: 'set_audio_enhance',
  add_blur: 'add_blur',
  update_blur: 'update_blur',
  remove_blur: 'remove_blur',
  apply_transition: 'apply_transition',
};

const r1 = (n: number) => Math.round(n);
const s = (ms: number) => `${(ms / 1000).toFixed(2)}s`;
const json = (v: unknown) => JSON.stringify(v, null, 0);
const stripDataUrl = (u: string) => u.replace(/^data:image\/jpeg;base64,/, '');

function project(): ProjectRecord {
  const p = editor.getState().project;
  if (!p) throw new Error('No project open');
  return p;
}

async function screenFile(p: ProjectRecord): Promise<File> {
  const t = p.manifest.tracks.find((x) => x.kind === 'screen')!;
  const f = await getMediaFile(p, t.file);
  if (!f) throw new Error('Screen recording is missing from local storage');
  return f;
}

function summarizeEdit(edit: ProjectEdit, p: ProjectRecord) {
  return {
    output: edit.output,
    outputDurationMs: r1(outputDuration(edit.clips)),
    clips: clipPositions(edit.clips).map((c) => ({
      id: c.clip.id,
      source: locateSource(c.clip.start, p.durationMs, edit.extras ?? [])?.segment.id ?? 'main',
      sourceStart: r1(c.clip.start),
      sourceEnd: r1(c.clip.end),
      outputStart: r1(c.outputStart),
      speed: c.clip.speed ?? 1,
    })),
    sources: [
      { id: 'main', kind: 'recording', sourceStart: 0, sourceEnd: r1(p.durationMs) },
      ...(edit.extras ?? []).map((x) => ({
        id: x.id,
        kind: x.kind,
        name: x.name,
        sourceStart: r1(x.start),
        sourceEnd: r1(x.start + x.durationMs),
        ...(x.kind === 'video'
          ? { hasAudio: x.hasAudio, volume: x.volume, ducksMusic: x.ducksMusic }
          : {}),
        ...(x.kind === 'scene' ? { color: x.color } : {}),
      })),
    ],
    zoom: {
      autoEnabled: edit.zoom.autoEnabled,
      settings: edit.zoom.settings,
      segments: edit.zoom.segments.map((z) => ({
        id: z.id,
        origin: z.origin,
        type: z.type,
        enabled: z.enabled,
        sourceStart: r1(z.start),
        sourceEnd: r1(z.end),
        output: sourceRangeToOutput(z.start, z.end, edit.clips).map((o) => [
          r1(o.start),
          r1(o.end),
        ]),
        scale: +z.scale.toFixed(2),
        x: +z.x.toFixed(3),
        y: +z.y.toFixed(3),
        follow: z.follow,
      })),
    },
    texts: edit.texts.map((t) => ({
      id: t.id,
      kind: t.kind,
      text: t.text,
      sourceStart: r1(t.start),
      sourceEnd: r1(t.end),
      x: t.x,
      y: t.y,
    })),
    captions: edit.captions.map((c) => ({
      id: c.id,
      text: c.text,
      sourceStart: r1(c.start),
      sourceEnd: r1(c.end),
      ...(c.words ? { wordTimings: c.words.length } : {}),
    })),
    images: (edit.images ?? []).map((i) => ({
      id: i.id,
      sourceStart: r1(i.start),
      sourceEnd: r1(i.end),
      x: i.x,
      y: i.y,
      size: i.size,
      frame: i.frame,
    })),
    blurs: edit.blurs.map((b) => ({
      id: b.id,
      sourceStart: r1(b.start),
      sourceEnd: r1(b.end),
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
    })),
    frame: edit.frame,
    cursor: edit.cursor,
    webcam: p.manifest.tracks.some((t) => t.kind === 'webcam') ? edit.webcam : 'no webcam track',
    audio: edit.audio,
    transitions: edit.transitions,
  };
}

/** Render composited frames of an edit at OUTPUT times. */
async function renderEditFrames(
  p: ProjectRecord,
  edit: ProjectEdit,
  outTimes: number[],
  maxWidth = 768,
): Promise<{ t: number; dataUrl: string }[]> {
  const sources = await SourceFrames.open(p, edit);
  try {
    const model = createRenderModel(edit, p.events, p.durationMs);
    const scale = Math.min(1, maxWidth / edit.output.width);
    const W = Math.round(edit.output.width * scale);
    const H = Math.round(edit.output.height * scale);
    const out: { t: number; dataUrl: string }[] = [];
    const extras = await loadExtraSources(edit);
    const matteFor = await personMatter(edit).catch(() => null);
    for (const t of outTimes) {
      const src = outputToSource(Math.min(t, model.outputDurationMs - 1), edit.clips)?.source ?? 0;
      const frame = await sources.frameAt(src);
      const full = new OffscreenCanvas(edit.output.width, edit.output.height);
      renderFrame(
        full.getContext('2d')!,
        edit.output.width,
        edit.output.height,
        src,
        t,
        {
          screen: frame.canvas,
          screenWidth: frame.width,
          screenHeight: frame.height,
          scene: frame.scene,
          ...extras,
          personMask:
            matteFor && frame.sourceId === 'main' && frame.canvas
              ? matteFor(frame.canvas as unknown as TexImageSource)
              : null,
        },
        model,
      );
      const small = new OffscreenCanvas(W, H);
      small.getContext('2d')!.drawImage(full, 0, 0, W, H);
      const blob = await small.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000)
        bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      out.push({ t, dataUrl: `data:image/jpeg;base64,${btoa(bin)}` });
    }
    return out;
  } finally {
    sources.dispose();
  }
}

function imageBlocks(
  frames: { t: number; dataUrl: string }[],
  label: (t: number) => string,
): ToolResultContent {
  const blocks: Exclude<ToolResultContent, string> = [];
  for (const f of frames) {
    blocks.push({ type: 'text', text: label(f.t) });
    blocks.push({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: stripDataUrl(f.dataUrl) },
    });
  }
  return blocks;
}

export async function executeTool(
  name: string,
  rawInput: unknown,
  draft: DraftState,
  hooks: ExecutorHooks,
): Promise<ToolOutcome> {
  const def = toolByName(name);
  if (!def)
    return { content: `Unknown tool "${name}".`, isError: true, summary: `unknown tool ${name}` };
  const parsed = def.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return {
      content: `Invalid input for ${name}: ${i ? `${i.path.join('.')}: ${i.message}` : 'unknown'}`,
      isError: true,
      summary: `invalid input for ${name}`,
    };
  }
  const input = parsed.data as Record<string, unknown>;
  const p = project();
  const ctx = contextFor(p);

  try {
    // ------------------------------------------------------------ writes → draft
    if (def.kind === 'write') {
      const op = { op: WRITE_TOOL_OP[name], ...input } as EditOperation;
      const prevEdit = draft.edit;
      const next = applyOperation(draft.edit, op, ctx);
      draft.edit = next;
      draft.ops.push(op);
      draft.proposed = false;
      // Show the change in the preview right away (not applied until approved).
      if (!editor.getState().proposal) editor.setState({ aiDraft: next });
      const d = describeOperation(op);
      let extra = '';
      if (op.op === 'add_zoom')
        extra = ` → id ${next.zoom.segments.find((z) => !prevEdit.zoom.segments.some((b) => b.id === z.id))?.id ?? '?'}`;
      if (op.op === 'add_text') extra = ` → id ${next.texts.at(-1)?.id}`;
      return {
        content: `Staged: ${d}${extra}. (${draft.ops.length} staged change(s); not applied until the user approves.)`,
        isError: false,
        summary: `staged: ${d}`,
      };
    }

    switch (name) {
      case 'get_project_info': {
        const m = p.manifest;
        const info = {
          name: p.name,
          sourceDurationMs: r1(p.durationMs),
          captureSize: m.source.captureSize,
          source: {
            kind: m.source.kind,
            name: m.source.name,
            display: m.source.display
              ? { scaleFactor: m.source.display.scaleFactor, bounds: m.source.display.bounds }
              : null,
          },
          tracks: m.tracks.map((t) => ({
            kind: t.kind,
            file: t.file,
            mimeType: t.mimeType,
            durationMs: r1(t.durationMs),
            video: t.video,
          })),
          cursorCapture: m.cursor.capture,
          interactionData: p.events
            ? {
                clicks: p.events.clicks.filter((c) => c.phase === 'down').length,
                pointerSamples: p.events.pointer.length,
                scrollEvents: p.events.scroll.length,
              }
            : `none (${m.inputTracking.reason ?? 'not recorded'})`,
          capabilities: m.capabilities,
          output: draft.edit.output,
        };
        return { content: json(info), isError: false, summary: 'read project info' };
      }
      case 'get_timeline': {
        const h = editor.getState().history;
        return {
          content: json({
            draft: summarizeEdit(draft.edit, p),
            stagedChanges: draft.ops.map(describeOperation),
            recentHistory: h.past.slice(-10).map((e) => ({ label: e.label, by: e.source })),
            rememberedPreferences: p.ai.preferences,
          }),
          isError: false,
          summary: 'read timeline',
        };
      }
      case 'inspect_video_frames': {
        const times = input.timestamps_ms as number[];
        if (input.timeline === 'output' && input.rendered) {
          const frames = await renderEditFrames(p, draft.edit, times, input.max_width as number);
          return {
            content: imageBlocks(
              frames,
              (t) => `Rendered output frame at ${s(t)} (output timeline)`,
            ),
            isError: false,
            summary: `rendered ${frames.length} output frame(s)`,
            images: frames.map((f) => f.dataUrl),
          };
        }
        const srcTimes =
          input.timeline === 'output'
            ? times.map((t) => outputToSource(t, draft.edit.clips)?.source ?? 0)
            : times;
        const frames = await extractFrames(
          await screenFile(p),
          srcTimes.map((t) => Math.min(t, p.durationMs - 1)),
          input.max_width as number,
        );
        return {
          content: imageBlocks(
            frames,
            (t) =>
              `Raw frame at source ${s(t)}${input.timeline === 'output' ? ` (output ${s(sourceToOutput(t, draft.edit.clips) ?? 0)})` : ''}`,
          ),
          isError: false,
          summary: `inspected ${frames.length} frame(s)`,
          images: frames.map((f) => f.dataUrl),
        };
      }
      case 'inspect_timestamp': {
        const t = Math.min(input.t_ms as number, p.durationMs - 1);
        const [frame] = await extractFrames(await screenFile(p), [t], 960);
        const model = createRenderModel(draft.edit, p.events, p.durationMs);
        const cursor = model.cursorTrack?.at(t) ?? null;
        const near = (p.events?.clicks ?? [])
          .filter((c) => c.phase === 'down' && Math.abs(c.t - t) <= 2000)
          .map((c) => ({
            t: r1(c.t),
            x: +c.x.toFixed(3),
            y: +c.y.toFixed(3),
            button: c.button,
            clickCount: c.clickCount,
          }));
        const facts = {
          sourceMs: r1(t),
          outputMs: sourceToOutput(t, draft.edit.clips),
          cursor: cursor ? { x: +cursor.x.toFixed(3), y: +cursor.y.toFixed(3) } : 'no cursor data',
          clicksWithin2s: near,
          activeZooms: draft.edit.zoom.segments
            .filter((z) => z.enabled && t >= z.start && t <= z.end)
            .map((z) => z.id),
          activeTexts: draft.edit.texts.filter((x) => t >= x.start && t < x.end).map((x) => x.text),
          activeCaption: draft.edit.captions.find((c) => t >= c.start && t < c.end)?.text ?? null,
        };
        const content: ToolResultContent = [{ type: 'text', text: json(facts) }];
        if (frame)
          content.push({
            type: 'image',
            source: { type: 'base64', media_type: 'image/jpeg', data: stripDataUrl(frame.dataUrl) },
          });
        return {
          content,
          isError: false,
          summary: `inspected ${s(t)}`,
          images: frame ? [frame.dataUrl] : [],
        };
      }
      case 'get_contact_sheet': {
        const start = input.start_ms as number;
        const end = Math.min((input.end_ms as number | undefined) ?? p.durationMs, p.durationMs);
        const sheet = await contactSheet(await screenFile(p), start, end, input.count as number);
        if (!sheet)
          return { content: 'No video track.', isError: true, summary: 'contact sheet failed' };
        return {
          content: [
            {
              type: 'text',
              text: `Contact sheet of source ${s(start)}–${s(end)}; frames at: ${sheet.times.map((t) => s(t)).join(', ')} (labels burned in).`,
            },
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/jpeg',
                data: stripDataUrl(sheet.dataUrl),
              },
            },
          ],
          isError: false,
          summary: `contact sheet (${sheet.times.length} frames)`,
          images: [sheet.dataUrl],
        };
      }
      case 'get_cursor_events': {
        if (!p.events)
          return {
            content: 'This recording has no cursor/click metadata.',
            isError: false,
            summary: 'no cursor data',
          };
        const start = input.start_ms as number;
        const end = (input.end_ms as number | undefined) ?? p.durationMs;
        const clicks = p.events.clicks
          .filter((c) => c.phase === 'down' && c.t >= start && c.t <= end)
          .map((c) => ({
            t: r1(c.t),
            x: +c.x.toFixed(3),
            y: +c.y.toFixed(3),
            button: c.button,
            clickCount: c.clickCount,
            outputMs: sourceToOutput(c.t, draft.edit.clips),
          }));
        const pts = p.events.pointer.filter((q) => q[0] >= start && q[0] <= end);
        const step = Math.max(1, Math.ceil(pts.length / (input.max_points as number)));
        const path = pts
          .filter((_, i) => i % step === 0)
          .map((q) => [r1(q[0]), +q[1].toFixed(3), +q[2].toFixed(3)]);
        return {
          content: json({
            clicks,
            pointerPath: path,
            scroll: p.events.scroll.filter((x) => x.t >= start && x.t <= end).length,
          }),
          isError: false,
          summary: `read ${clicks.length} click(s)`,
        };
      }
      case 'get_audio_transcript': {
        const tr = editor.getState().project?.transcript;
        if (tr && tr.segments.length) {
          return {
            content: json({
              source: `local Whisper transcript (${tr.model}, ${tr.language ?? 'auto language'}); times are SOURCE ms; may contain recognition errors`,
              segments: tr.segments.map((x) => ({
                start: r1(x.start),
                end: r1(x.end),
                output: sourceToOutput(x.start, draft.edit.clips),
                text: x.text,
              })),
            }),
            isError: false,
            summary: `transcript: ${tr.segments.length} segments`,
          };
        }
        const caps = draft.edit.captions.map((c) => ({
          start: r1(c.start),
          end: r1(c.end),
          text: c.text,
        }));
        return {
          content: caps.length
            ? json({
                source: 'existing captions (no speech transcript generated yet)',
                captions: caps,
              })
            : 'No transcript available. The user can generate one locally in Captions → "Transcribe speech" (opt-in, runs in the browser). Do not invent spoken content; ask the user to run it or use detect_silence.',
          isError: false,
          summary: 'transcript: ' + (caps.length ? `${caps.length} captions` : 'not generated'),
        };
      }
      case 'detect_silence': {
        const voice =
          p.manifest.tracks.find((t) => t.kind === 'microphone') ??
          p.manifest.tracks.find((t) => t.kind === 'screen');
        const f = voice ? await getMediaFile(p, voice.file) : null;
        const a = f ? await analyzeAudio(f) : null;
        if (!a)
          return {
            content: 'No decodable voice/audio track.',
            isError: false,
            summary: 'no audio',
          };
        const ranges = detectSilence(a, input.threshold_db as number, input.min_ms as number).map(
          (r) => ({
            sourceStart: r.start,
            sourceEnd: r.end,
            output: sourceRangeToOutput(r.start, r.end, draft.edit.clips).map((o) => [
              r1(o.start),
              r1(o.end),
            ]),
          }),
        );
        const maxDb = Math.max(...Array.from(a.rmsDb));
        return {
          content: json({
            track: voice!.kind,
            loudestWindowDbfs: +maxDb.toFixed(1),
            silentRanges: ranges,
          }),
          isError: false,
          summary: `found ${ranges.length} silent range(s)`,
        };
      }
      case 'detect_scene_changes': {
        const changes = await detectSceneChanges(
          await screenFile(p),
          input.step_ms as number,
          input.threshold as number,
        );
        return {
          content: json({
            changes: changes.map((c) => ({
              sourceMs: r1(c.t),
              score: c.score,
              outputMs: sourceToOutput(c.t, draft.edit.clips),
            })),
          }),
          isError: false,
          summary: `${changes.length} scene change(s)`,
        };
      }
      case 'transcribe_audio': {
        const voice =
          p.manifest.tracks.find((t) => t.kind === 'microphone') ??
          p.manifest.tracks.find((t) => t.kind === 'screen' && hasEmbeddedAudio(t));
        if (!voice)
          return {
            content: 'This project has no voice/audio track.',
            isError: true,
            summary: 'no audio',
          };
        const f = await getMediaFile(p, voice.file);
        if (!f)
          return {
            content: 'Voice track missing from local storage.',
            isError: true,
            summary: 'no audio',
          };
        const model = `onnx-community/whisper-${String(input.model)}`;
        const res = await transcribe(f, { model, language: (input.language as string) || null });
        const offset =
          voice.offsetMs - (p.manifest.tracks.find((t) => t.kind === 'screen')?.offsetMs ?? 0);
        const segments = res.segments.map((x) => ({
          start: x.start + offset,
          end: x.end + offset,
          text: x.text,
        }));
        await updateProjectRecord({
          transcript: {
            model,
            language: (input.language as string) || null,
            device: res.device,
            createdAt: new Date().toISOString(),
            segments,
          },
        });
        let staged = '';
        if (input.add_captions !== false && segments.length) {
          const op: EditOperation = {
            op: 'add_captions',
            captions: segments.map((x) => ({
              start: Math.round(x.start),
              end: Math.round(x.end),
              text: x.text,
            })),
            replace: true,
          } as EditOperation;
          draft.edit = applyOperation(draft.edit, op, ctx);
          draft.ops.push(op);
          draft.proposed = false;
          if (!editor.getState().proposal) editor.setState({ aiDraft: draft.edit });
          staged = ` and staged ${segments.length} caption(s)`;
        }
        return {
          content: json({
            note: `Transcribed locally (${res.device})${staged}. Times are SOURCE ms; Whisper can mishear names — fix with update_caption if needed.`,
            segments: segments.map((x) => ({ start: r1(x.start), end: r1(x.end), text: x.text })),
          }),
          isError: false,
          summary: `transcribed ${segments.length} segment(s)${staged}`,
        };
      }
      case 'plan_shots': {
        const plan = planShots({
          topic: String(input.topic ?? ''),
          script: input.script as string | undefined,
          format: input.format as PlanFormat,
          targetSeconds: Number(input.target_seconds ?? 40),
        });
        await updateProjectRecord({
          plan: { plan, done: [], createdAt: new Date().toISOString() },
        });
        return {
          content: json({
            note: 'Saved to the Plan panel. Improve the hooks/lines in your answer.',
            plan,
          }),
          isError: false,
          summary: `shot list: ${plan.shots.length} shots, ~${plan.totalSeconds}s`,
        };
      }
      case 'generate_music': {
        const seconds = Math.max(8, Math.ceil(outputDuration(draft.edit.clips) / 1000) + 1);
        const seed = Number(input.seed ?? Math.floor(Math.random() * 100000));
        const mood = input.mood as MusicMood;
        const wav = await renderTrack(composeTrack(mood, seconds, seed));
        const name = `${MUSIC_MOODS.find((m) => m.id === mood)!.label} (${seed}).wav`;
        const asset = await addAsset(p.id, new File([wav], name, { type: 'audio/wav' }), 'music');
        const ops: EditOperation[] = [
          { op: 'set_music', assetId: asset.id, name },
          {
            op: 'set_audio',
            track: 'music',
            settings: { volume: 0.35, fadeInMs: 800, fadeOutMs: 1500 },
          },
          { op: 'set_audio_enhance', enhance: { ducking: true } },
        ];
        for (const op of ops) {
          draft.edit = applyOperation(draft.edit, op, ctx);
          draft.ops.push(op);
        }
        draft.proposed = false;
        if (!editor.getState().proposal) editor.setState({ aiDraft: draft.edit });
        return {
          content: `Composed “${name}” (${seconds}s, royalty-free) and staged it as music at 35% with ducking under the voice.`,
          isError: false,
          summary: `music: ${name}`,
        };
      }
      case 'review_script': {
        const tr = editor.getState().project?.transcript?.segments ?? [];
        const lines = (tr.length ? tr : draft.edit.captions).map((x) => ({
          start: x.start,
          end: x.end,
          text: x.text,
        }));
        const r = reviewScript(lines);
        return {
          content: json({ source: tr.length ? 'transcript' : 'captions', ...r }),
          isError: false,
          summary: `script score ${r.score}: ${r.issues.length} issue(s)`,
        };
      }
      case 'check_retention': {
        // A click changes what is on screen (menus, panels, new views) — that counts too.
        const clickTimes = (p.events?.clicks ?? [])
          .filter((c) => c.phase === 'down')
          .map((c) => c.t + 150);
        const stale = staleStretches(draft.edit, Number(input.max_gap_ms ?? 3000), clickTimes);
        const total = outputDuration(draft.edit.clips);
        return {
          content: json({
            maxGapMs: input.max_gap_ms ?? 3000,
            outputDurationMs: r1(total),
            stale: stale.map((x) => ({
              start: r1(x.start),
              end: r1(x.end),
              seconds: +((x.end - x.start) / 1000).toFixed(1),
              sourceStart: r1(outputToSource(x.start, draft.edit.clips)?.source ?? 0),
            })),
            verdict: stale.length
              ? `${stale.length} stale stretch(es) — add a punch-in, text pop, cut or b-roll in each.`
              : 'Something changes on screen at least every few seconds.',
          }),
          isError: false,
          summary: `${stale.length} stale stretch(es)`,
        };
      }
      case 'get_style_playbook': {
        const st = editStyle(input.style as string);
        return { content: playbookText(st), isError: false, summary: `playbook: ${st.label}` };
      }
      case 'find_dead_air': {
        const st = editStyle(input.style as string);
        const notes: string[] = [];
        const ranges = await findDeadAir(p, draft.edit, st, notes);
        const total = ranges.reduce((n, r) => n + r.end - r.start, 0);
        return {
          content: json({
            style: st.label,
            ranges,
            totalRemovableMs: total,
            notes,
            howToUse:
              'Times are OUTPUT ms on the current draft. Remove the ones you agree with, latest first, with remove_timeline_range.',
          }),
          isError: false,
          summary: `${ranges.length} dead-air range(s), ${s(total)}`,
        };
      }
      case 'add_scene': {
        const start = nextSourceStart(draft.edit, p.durationMs);
        const ops = sceneOps(start, {
          durationMs: input.duration_ms as number,
          at: input.at as InsertAt,
          color: input.color as string,
          title: input.title as string | undefined,
          subtitle: input.subtitle as string | undefined,
        });
        for (const op of ops) {
          draft.edit = applyOperation(draft.edit, op, ctx);
          draft.ops.push(op);
        }
        draft.proposed = false;
        if (!editor.getState().proposal) editor.setState({ aiDraft: draft.edit });
        const x = draft.edit.extras.at(-1)!;
        return {
          content: json({
            id: x.id,
            sourceStart: r1(x.start),
            sourceEnd: r1(x.start + x.durationMs),
            outputStart: r1(sourceToOutput(x.start, draft.edit.clips) ?? 0),
            note: `Staged a ${(x.durationMs / 1000).toFixed(1)} s scene${input.title ? ' with its title' : ''}. Put more texts on it with add_text using SOURCE times ${r1(x.start)}–${r1(x.start + x.durationMs)}.`,
          }),
          isError: false,
          summary: `staged: scene ${x.id}`,
        };
      }
      case 'import_source': {
        const res = await fetch(`/api/agent-bridge/file?grant=${String(input.grant)}`, {
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`could not read ${String(input.name)} (${res.status})`);
        const file = new File([await res.blob()], String(input.name), { type: String(input.mime) });
        const op = await sourceFromFile(p.id, file, input.at as InsertAt, input.still_ms as number);
        draft.edit = applyOperation(draft.edit, op, ctx);
        draft.ops.push(op);
        draft.proposed = false;
        if (!editor.getState().proposal) editor.setState({ aiDraft: draft.edit });
        const x = draft.edit.extras.at(-1)!;
        return {
          content: json({
            id: x.id,
            kind: x.kind,
            name: x.name,
            durationMs: r1(x.durationMs),
            size: { width: x.width, height: x.height },
            hasAudio: x.hasAudio,
            sourceStart: r1(x.start),
            sourceEnd: r1(x.start + x.durationMs),
            outputStart: r1(sourceToOutput(x.start, draft.edit.clips) ?? 0),
            note: 'Staged. Its clip is on the timeline; trim, split or move it like any clip. Texts and captions on it use its SOURCE range.',
          }),
          isError: false,
          summary: `staged: ${x.kind} ${x.name}`,
        };
      }
      case 'save_export_to_disk': {
        const { result, lastBlob } = exportStore.getState();
        if (!result || !lastBlob)
          return {
            content: 'No export yet: call render_video first.',
            isError: true,
            summary: 'no export',
          };
        const res = await fetch(
          `/api/agent-bridge/save-export?name=${encodeURIComponent(String(input.file_name))}`,
          {
            method: 'POST',
            body: lastBlob,
            headers: { 'content-type': lastBlob.type || 'video/mp4' },
          },
        );
        const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
        if (!res.ok || !body.path)
          return {
            content: `Could not save: ${body.error ?? res.status}`,
            isError: true,
            summary: 'save failed',
          };
        return { content: `Saved to ${body.path}`, isError: false, summary: `saved ${body.path}` };
      }
      case 'import_asset': {
        const kind = input.kind as
          'music' | 'voiceover' | 'background' | 'card' | 'person-background';
        let file: File;
        if (input.grant) {
          // Streamed by the local server from the path the agent named: any size.
          const res = await fetch(`/api/agent-bridge/file?grant=${String(input.grant)}`, {
            cache: 'no-store',
          });
          if (!res.ok) throw new Error(`could not read ${String(input.name)} (${res.status})`);
          file = new File([await res.blob()], String(input.name), { type: String(input.mime) });
        } else {
          const bin = Uint8Array.from(atob(String(input.data_base64 ?? '')), (c) =>
            c.charCodeAt(0),
          );
          file = new File([bin], String(input.name), { type: String(input.mime) });
        }
        const asset = await addAsset(
          p.id,
          file,
          kind === 'music' || kind === 'voiceover'
            ? 'music'
            : kind === 'card'
              ? 'image'
              : 'background',
        );
        const at = Number(input.at_ms ?? 0);
        const op: EditOperation =
          kind === 'voiceover'
            ? { op: 'set_voiceover', assetId: asset.id, name: file.name }
            : kind === 'music'
              ? { op: 'set_music', assetId: asset.id, name: file.name }
              : kind === 'card'
                ? {
                    op: 'add_image',
                    image: {
                      start: at,
                      // Cards can sit on added clips and scenes too (after the main recording).
                      end: Math.min(
                        sourceEnd(p.durationMs, draft.edit.extras),
                        at + Number(input.duration_ms ?? 3000),
                      ),
                      assetId: asset.id,
                      frame: (input.frame as 'phone') ?? 'phone',
                    },
                  }
                : kind === 'person-background'
                  ? {
                      op: 'set_person',
                      person: { enabled: true, background: 'image', imageAssetId: asset.id },
                    }
                  : { op: 'set_background', background: { kind: 'image', imageAssetId: asset.id } };
        draft.edit = applyOperation(draft.edit, op, ctx);
        draft.ops.push(op);
        draft.proposed = false;
        if (!editor.getState().proposal) editor.setState({ aiDraft: draft.edit });
        return {
          content: `Imported ${file.name} (${(file.size / 1e6).toFixed(1)} MB) and staged it as ${kind}. (${draft.ops.length} staged change(s).)`,
          isError: false,
          summary: `imported ${file.name} as ${kind}`,
        };
      }
      case 'suggest_auto_edit_plan': {
        const plan = await buildAutoPlan(p, draft.edit, input.style as AutoEditStyle);
        return {
          content: json({
            playbook: playbookText(editStyle(input.style as string)),
            notes: plan.notes,
            operations: plan.ops,
            howToUse:
              'Stage these by calling the matching write tools (e.g. op "remove_timeline_range" → remove_timeline_range tool; "set_webcam" → set_webcam_position; "set_audio" → set_audio_volume).',
          }),
          isError: false,
          summary: `suggested ${plan.ops.length} operation(s)`,
        };
      }
      case 'suggest_framing': {
        const m = p.manifest.source.captureSize;
        // The window a full-bleed camera shows at scale 1 (as if fit were cover).
        const layout = computeLayout(
          draft.edit.output.width,
          draft.edit.output.height,
          m.width,
          m.height,
          {
            ...draft.edit,
            frame: { ...draft.edit.frame, fit: 'cover' },
          },
        );
        const win = layout.crop ?? { x: 0, y: 0, w: 1, h: 1 };
        const x = input.x as number;
        const x0 = Math.max(0, Math.min(1 - win.w, x - win.w / 2));
        const start = Math.min(input.start_ms as number, p.durationMs - 1);
        const end = Math.max(start, Math.min(input.end_ms as number, p.durationMs - 1));
        // Content changes during a shot (a menu opens): measure it several times.
        const times = [0.15, 0.4, 0.65, 0.9].map((f) => start + (end - start) * f);
        const band = { x: x0 + win.w / 2, w: win.w };
        const { rows, cols } = await measureContent(await screenFile(p), times, x0, x0 + win.w);
        const f = frameShot(rows, cols, band, { maxScale: input.max_scale as number });
        return {
          content: json({
            scale: f.scale,
            x: f.x,
            y: f.y,
            content: rows
              ? {
                  top: +rows.top.toFixed(3),
                  bottom: +rows.bottom.toFixed(3),
                  ...(cols ? { left: +cols.left.toFixed(3), right: +cols.right.toFixed(3) } : {}),
                }
              : 'no content found (flat screen)',
            visibleWidthOfRecording: +(win.w / f.scale).toFixed(3),
            note:
              f.scale > 1
                ? `Content fills ${Math.round((rows!.bottom - rows!.top) * 100)}% of the height at scale 1; ${f.scale}× centred at x ${f.x}, y ${f.y} fills the frame without cutting it.`
                : 'Keep scale 1: the content already fills the frame, or a tighter view would cut it.',
          }),
          isError: false,
          summary: `framing: ${f.scale}× at x ${f.x}, y ${f.y}`,
        };
      }
      case 'preview_edits': {
        const frames = await renderEditFrames(p, draft.edit, input.timestamps_ms as number[]);
        return {
          content: imageBlocks(frames, (t) => `Draft preview at output ${s(t)}`),
          isError: false,
          summary: `previewed ${frames.length} frame(s)`,
          images: frames.map((f) => f.dataUrl),
        };
      }
      case 'propose_staged_edits': {
        if (draft.ops.length === 0)
          return {
            content: 'Nothing is staged; there is nothing to propose.',
            isError: false,
            summary: 'nothing to propose',
          };
        const err = propose(draft.ops, String(input.summary), 'ai');
        if (err)
          return {
            content: `Could not build the proposal: ${err}`,
            isError: true,
            summary: 'proposal failed',
          };
        const n = draft.ops.length;
        draft.proposed = true;
        return {
          content: `Proposed ${n} change(s) to the user. They will Apply or Reject them in the editor; nothing is applied yet.`,
          isError: false,
          summary: `proposed ${n} change(s)`,
        };
      }
      case 'apply_staged_edits': {
        if (!hooks.autopilot?.())
          return {
            content:
              'Full control is off, so edits need the user’s approval: call propose_staged_edits instead. To apply without asking, the user turns on “Full control” in the AI panel, or the web server is started with SCREENFLOW_AUTOPILOT=1.',
            isError: true,
            summary: 'full control is off',
          };
        if (editor.getState().gesture)
          return {
            content:
              'The user is dragging something in the editor right now, so nothing was applied. Wait a moment and call apply_staged_edits again.',
            isError: true,
            summary: 'user is editing',
          };
        if (draft.ops.length === 0)
          return {
            content: 'Nothing is staged; there is nothing to apply.',
            isError: false,
            summary: 'nothing to apply',
          };
        const n = draft.ops.length;
        const summary = String(input.summary);
        // A pending proposal holds these same operations: applying replaces it.
        editor.setState({ proposal: null });
        const err = apply(draft.ops, `AI: ${summary}`, 'ai');
        if (err)
          return { content: `Could not apply: ${err}`, isError: true, summary: 'apply failed' };
        await flushSave();
        const saved = editor.getState().project;
        if (saved)
          await updateProjectRecord({
            ai: {
              ...saved.ai,
              approvedPlans: [
                ...saved.ai.approvedPlans,
                { at: new Date().toISOString(), summary, ops: n },
              ].slice(-30),
            },
          });
        draft.base = editor.getState().edit!;
        draft.edit = draft.base;
        draft.ops = [];
        draft.proposed = false;
        return {
          content: `Applied ${n} change(s) as one undoable step (“${summary}”) and saved the project. undo_last_ai_edit reverts it.`,
          isError: false,
          summary: `applied ${n} change(s)`,
        };
      }
      case 'discard_staged_edits': {
        const n = draft.ops.length;
        rejectProposal();
        draft.base = editor.getState().edit!;
        draft.edit = draft.base;
        draft.ops = [];
        draft.proposed = false;
        return {
          content: n
            ? `Discarded ${n} staged change(s). The project is back to its applied state.`
            : 'Nothing was staged.',
          isError: false,
          summary: `discarded ${n} staged change(s)`,
        };
      }
      case 'undo_last_ai_edit': {
        const msg = undoLastAiEdit();
        draft.base = editor.getState().edit!;
        draft.edit = draft.base;
        draft.ops = [];
        editor.setState({ aiDraft: null });
        return { content: msg, isError: false, summary: msg };
      }
      case 'remember_preference': {
        const ai = {
          ...p.ai,
          preferences: { ...p.ai.preferences, [input.key as string]: input.value as string },
        };
        await updateProjectRecord({ ai });
        return {
          content: `Remembered ${input.key} = ${input.value}`,
          isError: false,
          summary: `remembered ${input.key}`,
        };
      }
      case 'render_video': {
        const details = `${String(input.format).toUpperCase()} · ${input.resolution} · ${input.fps} fps · ${input.quality} quality`;
        const ok = await hooks.confirmExport(
          details +
            (draft.ops.length
              ? ` — note: ${draft.ops.length} staged change(s) are NOT applied yet and won't be included`
              : ''),
        );
        if (!ok)
          return {
            content: 'The user declined the export.',
            isError: false,
            summary: 'export declined',
          };
        const proj = editor.getState().project!;
        const result = await runExport(
          {
            format: input.format as 'mp4',
            resolution: input.resolution as 'project',
            fps: input.fps as 30,
            quality: input.quality as 'high',
            fileName: `${proj.name}-ai`,
          },
          false,
        );
        if (!result)
          return {
            content: 'Export did not complete (cancelled).',
            isError: false,
            summary: 'export cancelled',
          };
        const v = exportStore.getState().validation;
        return {
          content: json({
            file: result.fileName,
            bytes: result.bytes,
            width: result.width,
            height: result.height,
            codec: `${result.videoCodec}/${result.audioCodec ?? 'none'}`,
            durationMs: result.durationMs,
            validation: v ? { ok: v.ok, checks: v.checks } : 'not validated',
          }),
          isError: false,
          summary: `exported ${result.fileName}${v ? ` (validation ${v.ok ? 'passed' : 'failed'})` : ''}`,
        };
      }
      case 'validate_export': {
        const st = exportStore.getState();
        if (!st.result)
          return {
            content: 'No export has been made in this session.',
            isError: false,
            summary: 'no export yet',
          };
        return {
          content: json({ file: st.result.fileName, validation: st.validation ?? 'not validated' }),
          isError: false,
          summary: 'read export validation',
        };
      }
    }
    return {
      content: `Tool ${name} is not implemented.`,
      isError: true,
      summary: `${name} not implemented`,
    };
  } catch (e) {
    return {
      content: `${name} failed: ${(e as Error).message}`,
      isError: true,
      summary: `${name} failed`,
    };
  }
}
