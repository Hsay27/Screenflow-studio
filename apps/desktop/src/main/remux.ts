/**
 * Remux a live MediaRecorder WebM into a seekable WebM (Duration + Cues +
 * SeekHead) WITHOUT re-encoding, using Mediabunny's packet-copy conversion.
 * Falls back to the in-place Duration patch if remuxing is not possible.
 */
import { open, rename, rm, stat } from 'node:fs/promises';
import {
  ALL_FORMATS,
  Conversion,
  FilePathSource,
  Input,
  Output,
  StreamTarget,
  type StreamTargetChunk,
  WebMOutputFormat,
} from 'mediabunny';
import { fixWebmDurationFile } from './webm-duration';

export type FinalizeMediaResult =
  | { method: 'remuxed'; durationMs: number }
  | { method: 'duration-patched' | 'unchanged'; reason: string };

export async function remuxToSeekableWebm(src: string, dst: string): Promise<number> {
  const input = new Input({ source: new FilePathSource(src), formats: ALL_FORMATS });
  // Not FilePathTarget: it opens the file as soon as it is constructed and only
  // closes it when the output finalizes, so a remux that gives up early leaves
  // the handle to the garbage collector (an error since Node 24). Here we own
  // the handle and always close it.
  const file = await open(dst, 'w');
  const writable = new WritableStream<StreamTargetChunk>({
    write: async (chunk) => {
      await file.write(chunk.data, 0, chunk.data.byteLength, chunk.position);
    },
  });
  try {
    const output = new Output({
      format: new WebMOutputFormat(),
      target: new StreamTarget(writable, { chunked: true }),
    });
    const conversion = await Conversion.init({ input, output, showWarnings: false });
    if (!conversion.isValid) {
      const reasons = conversion.discardedTracks
        .map((d) => `${d.track.type}: ${d.reason}`)
        .join(', ');
      throw new Error(`Remux not possible (${reasons || 'unknown reason'})`);
    }
    if (conversion.discardedTracks.length > 0) {
      throw new Error(
        `Remux would drop tracks: ${conversion.discardedTracks.map((d) => d.reason).join(', ')}`,
      );
    }
    await conversion.execute();
    await file.close(); // fully written before it is read back
    const verify = new Input({ source: new FilePathSource(dst), formats: ALL_FORMATS });
    try {
      return (await verify.computeDuration()) * 1000;
    } finally {
      verify.dispose();
    }
  } finally {
    await file.close().catch(() => {}); // no-op when already closed
    input.dispose();
  }
}

/**
 * Make a recorded WebM seekable. Atomic: the original is only replaced once
 * the remuxed file was fully written and verified.
 */
export async function finalizeWebm(
  path: string,
  fallbackDurationMs: number,
): Promise<FinalizeMediaResult> {
  const tmp = `${path}.remux.webm`;
  try {
    const durationMs = await remuxToSeekableWebm(path, tmp);
    const [a, b] = await Promise.all([stat(path), stat(tmp)]);
    // Sanity check: a packet copy should be roughly the same size.
    if (b.size < a.size * 0.9)
      throw new Error(`remuxed file unexpectedly small (${b.size} vs ${a.size} bytes)`);
    await rename(tmp, path);
    return { method: 'remuxed', durationMs };
  } catch (e) {
    await rm(tmp, { force: true });
    const reason = e instanceof Error ? e.message : String(e);
    const fix = await fixWebmDurationFile(path, fallbackDurationMs).catch((err: unknown) => ({
      applied: 'skipped' as const,
      reason: String(err),
    }));
    return fix.applied === 'skipped'
      ? { method: 'unchanged', reason: `${reason}; duration patch: ${fix.reason}` }
      : { method: 'duration-patched', reason };
  }
}
