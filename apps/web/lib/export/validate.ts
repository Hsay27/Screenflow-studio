/**
 * Export validation: re-open the produced file and check container metadata
 * AND pixels. Sample frames are decoded from the export and compared against
 * a fresh composite of the same instant (should match) and against the raw
 * source frame (should differ) — proving effects/background are rendered and
 * the unedited recording was not substituted.
 */
import { clipOutLen, outputToSource } from '@screenflow/edit-engine';
import type { ProjectEdit } from '@screenflow/project-format';
import { createRenderModel, renderFrame, type RenderSources } from '@screenflow/video-engine';
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import type { ProjectRecord } from '../storage/db';
import { getAsset, getMediaFile } from '../storage/projects';
import { loadExtraSources, personMatter } from '../vision/render-extras';
import { SourceFrames } from '../media/source-frames';
import { COMPOSITE_THRESHOLD, rawSubstitutionCheck } from './frame-checks';

export interface ValidationCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface ValidationReport {
  ok: boolean;
  checks: ValidationCheck[];
}

const W = 160;
const H = 90;

function diff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4)
    sum +=
      Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
  return sum / ((a.length / 4) * 3);
}

function pixels(src: CanvasImageSource, sw: number, sh: number, w = W, h = H): Uint8ClampedArray {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(src, 0, 0, sw, sh, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

export async function validateExport(
  blob: Blob,
  project: ProjectRecord,
  edit: ProjectEdit,
  expect: { width: number; height: number; durationMs: number; fps: number; hasAudio: boolean },
): Promise<ValidationReport> {
  const checks: ValidationCheck[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    add(
      'Video track',
      !!video,
      video ? `${video.codec} ${video.displayWidth}×${video.displayHeight}` : 'missing',
    );
    if (!video) return { ok: false, checks };
    add(
      'Dimensions',
      video.displayWidth === expect.width && video.displayHeight === expect.height,
      `${video.displayWidth}×${video.displayHeight} (expected ${expect.width}×${expect.height})`,
    );
    const dur = (await input.computeDuration()) * 1000;
    const tol = Math.max(150, 2000 / expect.fps);
    add(
      'Duration',
      Math.abs(dur - expect.durationMs) <= tol,
      `${(dur / 1000).toFixed(2)}s (expected ${(expect.durationMs / 1000).toFixed(2)}s ±${(tol / 1000).toFixed(2)})`,
    );
    const audio = await input.getPrimaryAudioTrack();
    add(
      'Audio track',
      !!audio === expect.hasAudio,
      audio
        ? `${audio.codec} ${audio.sampleRate} Hz ×${audio.numberOfChannels}`
        : expect.hasAudio
          ? 'missing'
          : 'none (expected none)',
    );
    add('Playable', await video.canDecode(), 'decodable by this browser');

    // Pixel checks at a few instants (prefer moments inside zoom segments).
    const screenTrack = project.manifest.tracks.find((t) => t.kind === 'screen')!;
    const screenFile = await getMediaFile(project, screenTrack.file);
    const model = createRenderModel(edit, project.events, project.durationMs);
    const candidates = edit.zoom.segments
      .filter((z) => z.enabled)
      .map((z) => (z.start + z.end) / 2);
    const total = expect.durationMs;
    const times = [total * 0.5, total * 0.25, total * 0.75];
    for (const zt of candidates) {
      // convert source → output if visible
      let acc = 0;
      for (const c of edit.clips) {
        if (zt >= c.start && zt <= c.end) {
          times.unshift(acc + (zt - c.start));
          break;
        }
        acc += clipOutLen(c);
      }
      if (times.length >= 5) break;
    }
    const sample = times.slice(0, 3).map((t) => Math.min(total - 100, Math.max(100, t)));
    const outSink = new CanvasSink(video, { width: W, height: H, fit: 'fill' });
    // Source frames come from whichever source each instant belongs to.
    const sources = screenFile ? await SourceFrames.open(project, edit).catch(() => null) : null;
    const outFirst = await video.getFirstTimestamp();
    // Same extra inputs as the export: image cards, person matte/background, background image.
    const extras = await loadExtraSources(edit).catch(() => ({}));
    const matteFor = await personMatter(edit).catch(() => null);
    let bgImg: Partial<RenderSources> = {};
    if (edit.frame.background.kind === 'image' && edit.frame.background.imageAssetId) {
      const a = await getAsset(edit.frame.background.imageAssetId);
      const b = a ? await createImageBitmap(a.file).catch(() => null) : null;
      if (b)
        bgImg = {
          backgroundImage: b,
          backgroundImageWidth: b.width,
          backgroundImageHeight: b.height,
        };
    }
    try {
      for (const t of sample) {
        const outFrame = await outSink.getCanvas(t / 1000 + outFirst);
        const sourceT = outputToSource(t, edit.clips)?.source ?? 0;
        const srcFrame = sources ? await sources.frameAt(sourceT) : null;
        if (!outFrame || !srcFrame || (!srcFrame.canvas && !srcFrame.scene)) {
          add(`Frame @${(t / 1000).toFixed(2)}s`, false, 'could not decode frame');
          continue;
        }
        const onMain = srcFrame.sourceId === 'main';
        const exported = pixels(outFrame.canvas, W, H);
        // Fresh composite of the same instant.
        const ref = new OffscreenCanvas(expect.width, expect.height);
        const rctx = ref.getContext('2d')!;
        renderFrame(
          rctx,
          expect.width,
          expect.height,
          sourceT,
          t,
          {
            screen: srcFrame.canvas,
            screenWidth: srcFrame.width,
            screenHeight: srcFrame.height,
            scene: srcFrame.scene,
            ...bgImg,
            ...extras,
            personMask:
              matteFor && onMain && srcFrame.canvas
                ? matteFor(srcFrame.canvas as unknown as TexImageSource)
                : null,
          },
          // No webcam frame here; keep a stacked layout's geometry so the rest lines up.
          model.edit.webcam.layout === 'stacked'
            ? model
            : {
                ...model,
                edit: { ...model.edit, webcam: { ...model.edit.webcam, enabled: false } },
              },
        );
        const reference = pixels(ref, expect.width, expect.height);
        const dRef = diff(exported, reference);
        if (!srcFrame.canvas) {
          // A blank scene has no raw footage to compare against.
          add(
            `Frame @${(t / 1000).toFixed(2)}s matches composition`,
            dRef < COMPOSITE_THRESHOLD,
            `mean abs diff vs composite ${dRef.toFixed(1)} (threshold ${COMPOSITE_THRESHOLD}); scene`,
          );
          continue;
        }
        const raw = pixels(srcFrame.canvas, srcFrame.width, srcFrame.height);
        const dRaw = diff(exported, raw);
        add(
          `Frame @${(t / 1000).toFixed(2)}s matches composition`,
          dRef < COMPOSITE_THRESHOLD,
          `mean abs diff vs composite ${dRef.toFixed(1)} (threshold ${COMPOSITE_THRESHOLD}); vs raw source ${dRaw.toFixed(1)}`,
        );
        if (edit.frame.padding > 0.01 || model.edit.zoom.segments.length > 0) {
          const check = rawSubstitutionCheck(dRef, dRaw, diff(reference, raw));
          add(`Frame @${(t / 1000).toFixed(2)}s is not the raw recording`, check.ok, check.detail);
        }
      }
    } finally {
      sources?.dispose();
    }
  } catch (e) {
    add('Readable', false, (e as Error).message);
  } finally {
    input.dispose();
  }
  return { ok: checks.every((c) => c.ok), checks };
}
