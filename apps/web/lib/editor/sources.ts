'use client';
/**
 * Adding footage beyond the main recording: another video, a still image or
 * a blank title/end scene. Shared by the Media panel and the agent tools, so
 * both produce exactly the same edit operations.
 */
import type { EditOperation } from '@screenflow/edit-engine';
import { sourceEnd } from '@screenflow/edit-engine';
import type { ProjectEdit } from '@screenflow/project-format';
import { probeVideo } from '../analysis/media-analysis';
import { addAsset } from '../storage/projects';

export type InsertAt = 'start' | 'end' | number;

const IMAGE = /^image\/(png|jpeg|webp|gif)$/;
const VIDEO_NAME = /\.(mp4|m4v|mov|webm|mkv)$/i;
const IMAGE_NAME = /\.(png|jpe?g|webp|gif)$/i;

/** Where the next added source will start on the SOURCE timeline (see add_source). */
export function nextSourceStart(edit: ProjectEdit, mainMs: number): number {
  return Math.ceil(sourceEnd(mainMs, edit.extras ?? []) / 1000) * 1000 + 1000;
}

/**
 * Store a video or image with the project and return the operation that adds
 * it to the timeline. `stillMs` is how long an image stays on screen.
 */
export async function sourceFromFile(
  projectId: string,
  file: File,
  at: InsertAt = 'end',
  stillMs = 3000,
): Promise<EditOperation> {
  const isImage = IMAGE.test(file.type) || (!file.type && IMAGE_NAME.test(file.name));
  const isVideo = file.type.startsWith('video/') || VIDEO_NAME.test(file.name);
  if (!isImage && !isVideo) throw new Error('Add a video (MP4, MOV, WebM, MKV) or an image.');
  if (isImage) {
    const bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp) throw new Error('This image cannot be read.');
    const { width, height } = bmp;
    bmp.close();
    const asset = await addAsset(projectId, file, 'image');
    return {
      op: 'add_source',
      source: {
        kind: 'image',
        assetId: asset.id,
        name: file.name.slice(0, 200),
        durationMs: stillMs,
        width,
        height,
      },
      at,
    };
  }
  const probe = await probeVideo(file).catch(() => null);
  if (!probe || !(probe.durationMs > 0)) throw new Error('This video cannot be read.');
  const asset = await addAsset(projectId, file, 'video');
  return {
    op: 'add_source',
    source: {
      kind: 'video',
      assetId: asset.id,
      name: file.name.slice(0, 200),
      durationMs: Math.floor(probe.durationMs),
      width: probe.width,
      height: probe.height,
      hasAudio: probe.hasAudio,
    },
    at,
  };
}

export interface SceneOptions {
  durationMs?: number;
  at?: InsertAt;
  color?: string;
  title?: string;
  subtitle?: string;
  name?: string;
}

/**
 * Operations for a blank scene (title card, end card) with an optional title
 * and subtitle centred on it. `start` is where the scene will begin on the
 * SOURCE timeline: pass nextSourceStart() for the edit they are applied to.
 */
export function sceneOps(start: number, o: SceneOptions = {}): EditOperation[] {
  const durationMs = o.durationMs ?? 3000;
  const ops: EditOperation[] = [
    {
      op: 'add_source',
      source: {
        kind: 'scene',
        name: (o.name ?? o.title ?? 'Scene').slice(0, 200),
        durationMs,
        width: 1920,
        height: 1080,
        color: o.color ?? '#0b0b12',
      },
      at: o.at ?? 'end',
    },
  ];
  const text = (t: string, y: number, fontSize: number, weight: number, delay: number) =>
    ops.push({
      op: 'add_text',
      text: {
        start: start + delay,
        end: start + durationMs,
        kind: 'text',
        text: t,
        x: 0.5,
        y,
        fontSize,
        weight,
        color: '#ffffff',
        background: null,
        animIn: 'pop',
        animOut: 'fade',
      },
    } as EditOperation);
  if (o.title) text(o.title, o.subtitle ? 0.45 : 0.5, 96, 800, 100);
  if (o.subtitle) text(o.subtitle, o.title ? 0.58 : 0.5, 44, 600, 400);
  return ops;
}
