'use client';
import { outputToSource } from '@screenflow/edit-engine';
import type { EditOperation } from '@screenflow/edit-engine';
import { apply, editor, toast } from '@/lib/editor/state';

export function playheadSource(): number {
  const s = editor.getState();
  if (!s.edit) return 0;
  return outputToSource(s.playhead, s.edit.clips)?.source ?? 0;
}

export function splitAtPlayhead(): void {
  const s = editor.getState();
  apply([{ op: 'split_clip', at: s.playhead }], `Split at ${(s.playhead / 1000).toFixed(2)}s`);
}

export function deleteSelection(): void {
  const { selection, edit } = editor.getState();
  if (!edit || selection.length === 0) return;
  const ops: EditOperation[] = [];
  for (const sel of selection) {
    if (sel.kind === 'zoom') ops.push({ op: 'remove_zoom', id: sel.id });
    if (sel.kind === 'text') ops.push({ op: 'remove_text', id: sel.id });
    if (sel.kind === 'caption') ops.push({ op: 'remove_caption', id: sel.id });
    if (sel.kind === 'blur') ops.push({ op: 'remove_blur', id: sel.id });
    if (sel.kind === 'clip') ops.push({ op: 'delete_clip', clipId: sel.id });
  }
  if (ops.length && !apply(ops, `Delete ${ops.length} item(s)`)) editor.setState({ selection: [] });
}

/** Add a manual zoom at the playhead (2 s, centered on the cursor if known). */
export function addZoomAtPlayhead(): void {
  const s = editor.getState();
  if (!s.edit || !s.model) return;
  const t = playheadSource();
  const p = s.model.cursorTrack?.at(t);
  const end = Math.min(s.model.durationMs, t + 2000);
  if (end - t < 200) return toast('error', 'Not enough room after the playhead for a zoom.');
  const err = apply(
    [
      {
        op: 'add_zoom',
        zoom: {
          start: t,
          end,
          x: p?.x ?? 0.5,
          y: p?.y ?? 0.5,
          scale: s.edit.zoom.settings.defaultScale,
          type: 'manual',
        },
      },
    ],
    'Add manual zoom',
  );
  if (!err) {
    const seg = editor
      .getState()
      .edit!.zoom.segments.filter((z) => z.origin === 'manual')
      .sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))[0];
    if (seg) editor.setState({ selection: [{ kind: 'zoom', id: seg.id }] });
  }
}
