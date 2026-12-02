'use client';
/**
 * Decoded frames for any SOURCE time, whichever source it belongs to: the
 * main recording, an extra video, a still image, or a blank scene. Export,
 * validation and rendered previews all read frames through this, so a
 * multi-clip project looks the same everywhere.
 */
import { locateSource } from '@screenflow/edit-engine';
import type { ExtraSource, ProjectEdit } from '@screenflow/project-format';
import { ALL_FORMATS, BlobSource, CanvasSink, Input, type InputVideoTrack } from 'mediabunny';
import type { ProjectRecord } from '../storage/db';
import { getAsset, getMediaFile } from '../storage/projects';

export interface SourceFrame {
  /** Picture for this instant; null for scenes, gaps and undecodable frames. */
  canvas: CanvasImageSource | null;
  width: number;
  height: number;
  /** Set when the instant belongs to a blank scene (or a gap with no footage). */
  scene: { color: string } | null;
  /** 'main' or the extra source's id. */
  sourceId: string;
}

interface OpenVideo {
  input: Input;
  track: InputVideoTrack;
  first: number;
  sink: CanvasSink;
}

type OpenExtra =
  { kind: 'video'; video: OpenVideo } | { kind: 'image'; bitmap: ImageBitmap } | { kind: 'scene' };

async function openVideo(file: Blob, poolSize: number): Promise<OpenVideo> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track) {
    input.dispose();
    throw new Error('No video track found');
  }
  if (!(await track.canDecode())) {
    input.dispose();
    throw new Error(`This browser cannot decode the ${track.codec ?? 'video'} codec`);
  }
  return {
    input,
    track,
    first: await track.getFirstTimestamp(),
    sink: new CanvasSink(track, { poolSize }),
  };
}

const GAP: SourceFrame = {
  canvas: null,
  width: 16,
  height: 9,
  scene: { color: '#000000' },
  sourceId: 'gap',
};

export class SourceFrames {
  private readonly extras = new Map<string, Promise<OpenExtra | null>>();

  private constructor(
    private readonly main: OpenVideo,
    private readonly mainMs: number,
    private readonly list: readonly ExtraSource[],
    private readonly poolSize: number,
  ) {}

  /** `poolSize` > 1 keeps a few frames alive for sequential export. */
  static async open(
    project: ProjectRecord,
    edit: ProjectEdit,
    poolSize = 1,
  ): Promise<SourceFrames> {
    const track = project.manifest.tracks.find((t) => t.kind === 'screen');
    if (!track) throw new Error('No screen track');
    const file = await getMediaFile(project, track.file);
    if (!file) throw new Error(`${track.file} is missing from local storage`);
    return new SourceFrames(
      await openVideo(file, poolSize),
      project.durationMs,
      edit.extras ?? [],
      poolSize,
    );
  }

  /** Size of the main recording (layout fallback when a frame cannot be decoded). */
  get mainSize(): { width: number; height: number } {
    return { width: this.main.track.displayWidth, height: this.main.track.displayHeight };
  }

  private extra(x: ExtraSource): Promise<OpenExtra | null> {
    let p = this.extras.get(x.id);
    if (!p) {
      p = (async (): Promise<OpenExtra | null> => {
        if (x.kind === 'scene') return { kind: 'scene' };
        const asset = x.assetId ? await getAsset(x.assetId) : null;
        if (!asset) return null;
        if (x.kind === 'image')
          return { kind: 'image', bitmap: await createImageBitmap(asset.file) };
        return { kind: 'video', video: await openVideo(asset.file, this.poolSize) };
      })().catch(() => null);
      this.extras.set(x.id, p);
    }
    return p;
  }

  private wrap(
    canvas: CanvasImageSource | null,
    w: number,
    h: number,
    sourceId: string,
  ): SourceFrame {
    return { canvas, width: w, height: h, scene: null, sourceId };
  }

  private async still(x: ExtraSource): Promise<SourceFrame | null> {
    const open = await this.extra(x);
    if (!open || open.kind === 'scene')
      // Missing media renders as its scene colour rather than breaking the export.
      return {
        canvas: null,
        width: x.width,
        height: x.height,
        scene: { color: x.color },
        sourceId: x.id,
      };
    if (open.kind === 'image')
      return this.wrap(open.bitmap, open.bitmap.width, open.bitmap.height, x.id);
    return null; // a video: needs decoding
  }

  /** One frame at a SOURCE time (random access: previews, validation). */
  async frameAt(sourceT: number): Promise<SourceFrame> {
    const at = locateSource(sourceT, this.mainMs, this.list);
    if (!at) return GAP;
    if (at.segment.id === 'main') {
      const f = await this.main.sink.getCanvas(at.local / 1000 + this.main.first);
      const s = this.mainSize;
      return this.wrap(
        f?.canvas ?? null,
        f?.canvas.width ?? s.width,
        f?.canvas.height ?? s.height,
        'main',
      );
    }
    const x = this.list.find((e) => e.id === at.segment.id)!;
    const still = await this.still(x);
    if (still) return still;
    const open = (await this.extra(x)) as { kind: 'video'; video: OpenVideo };
    const local = Math.min(at.local, x.durationMs - 1);
    const f = await open.video.sink.getCanvas(local / 1000 + open.video.first);
    return this.wrap(
      f?.canvas ?? null,
      f?.canvas.width ?? x.width,
      f?.canvas.height ?? x.height,
      x.id,
    );
  }

  /**
   * Frames for a list of SOURCE times in output order (export). Consecutive
   * times in the same video are decoded as one sequential run.
   */
  async *frames(sourceTimes: readonly number[]): AsyncGenerator<SourceFrame> {
    let i = 0;
    while (i < sourceTimes.length) {
      const at = locateSource(sourceTimes[i]!, this.mainMs, this.list);
      const id = at?.segment.id ?? 'gap';
      let j = i + 1;
      while (
        j < sourceTimes.length &&
        (locateSource(sourceTimes[j]!, this.mainMs, this.list)?.segment.id ?? 'gap') === id
      )
        j++;
      const run = sourceTimes.slice(i, j);
      i = j;
      if (!at) {
        for (let k = 0; k < run.length; k++) yield GAP;
        continue;
      }
      const x = id === 'main' ? null : this.list.find((e) => e.id === id)!;
      const still = x ? await this.still(x) : null;
      if (still) {
        for (let k = 0; k < run.length; k++) yield still;
        continue;
      }
      const video = x
        ? ((await this.extra(x)) as { kind: 'video'; video: OpenVideo }).video
        : this.main;
      const size = x ? { width: x.width, height: x.height } : this.mainSize;
      const origin = x ? x.start : 0;
      const limit = x ? x.durationMs - 1 : Number.POSITIVE_INFINITY;
      const stamps = run.map((t) => Math.min(Math.max(0, t - origin), limit) / 1000 + video.first);
      for await (const f of video.sink.canvasesAtTimestamps(stamps))
        yield this.wrap(
          f?.canvas ?? null,
          f?.canvas.width ?? size.width,
          f?.canvas.height ?? size.height,
          id,
        );
    }
  }

  dispose(): void {
    this.main.input.dispose();
    for (const p of this.extras.values())
      void p.then((e) => {
        if (e?.kind === 'video') e.video.input.dispose();
        if (e?.kind === 'image') e.bitmap.close();
      });
    this.extras.clear();
  }
}
