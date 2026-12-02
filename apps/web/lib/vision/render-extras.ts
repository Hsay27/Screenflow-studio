'use client';
/**
 * Extra render inputs shared by export and AI previews: decoded image-card
 * assets, the person-background image, and a per-frame person matte.
 */
import type { ProjectEdit } from '@screenflow/project-format';
import type { RenderSources } from '@screenflow/video-engine';
import { getAsset } from '../storage/projects';
import { PersonMatte, getSegmenter } from './segmenter';

async function bitmap(assetId: string) {
  const a = await getAsset(assetId);
  if (!a) return null;
  const img = await createImageBitmap(a.file).catch(() => null);
  return img ? { img: img as CanvasImageSource, w: img.width, h: img.height } : null;
}

/** Images and person background (load once per export/preview). */
export async function loadExtraSources(edit: ProjectEdit): Promise<Partial<RenderSources>> {
  const images: NonNullable<RenderSources['images']> = {};
  for (const id of new Set((edit.images ?? []).map((i) => i.assetId))) {
    const b = await bitmap(id);
    if (b) images[id] = b;
  }
  const p = edit.person;
  const personBackground =
    p?.enabled && p.background === 'image' && p.imageAssetId ? await bitmap(p.imageAssetId) : null;
  return { images, personBackground };
}

/** Returns a function producing the person matte for a frame, or null when segmentation is off. */
export async function personMatter(
  edit: ProjectEdit,
): Promise<((frame: TexImageSource) => OffscreenCanvas | null) | null> {
  if (!edit.person?.enabled) return null;
  const seg = await getSegmenter('IMAGE');
  const matte = new PersonMatte();
  return (frame) => matte.run(seg, frame, edit.person.feather);
}
