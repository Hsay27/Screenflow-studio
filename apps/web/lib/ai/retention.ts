/** Retention check: where does the edit go visually "stale"? */
import { clipOutLen, outputDuration, sourceToOutput } from '@screenflow/edit-engine';
import type { ProjectEdit } from '@screenflow/project-format';

/**
 * OUTPUT-time stretches with no visible change longer than maxGap: change =
 * a cut, a zoom starting/ending, a text overlay appearing/disappearing, or a
 * new caption chunk for word-by-word caption styles.
 */
export function staleStretches(
  edit: ProjectEdit,
  maxGap: number,
  /** SOURCE times where the recording itself visibly changes (clicks, scene changes). */
  screenChanges: readonly number[] = [],
): { start: number; end: number }[] {
  const total = outputDuration(edit.clips);
  const marks = new Set<number>([0, total]);
  let acc = 0;
  for (const c of edit.clips) {
    acc += clipOutLen(c);
    marks.add(acc);
  }
  const add = (srcT: number) => {
    const o = sourceToOutput(srcT, edit.clips);
    if (o !== null) marks.add(o);
  };
  for (const z of edit.zoom.segments)
    if (z.enabled) {
      add(z.start);
      add(z.end);
    }
  for (const t of edit.texts) {
    add(t.start);
    add(t.end);
  }
  for (const t of screenChanges) add(t);
  const wordStyle =
    edit.captionStyle.enabled &&
    ['bold-pop', 'keyword', 'karaoke'].includes(edit.captionStyle.preset ?? 'classic');
  if (wordStyle) for (const c of edit.captions) add(c.start);
  const pts = [...marks].sort((a, b) => a - b);
  const out: { start: number; end: number }[] = [];
  for (let i = 1; i < pts.length; i++)
    if (pts[i]! - pts[i - 1]! > maxGap) out.push({ start: pts[i - 1]!, end: pts[i]! });
  return out;
}
