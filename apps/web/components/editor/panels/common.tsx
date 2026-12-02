'use client';
import type { EditOperation } from '@screenflow/edit-engine';
import { apply, displayed, editor, endGesture, previewGesture } from '@/lib/editor/state';
import { useStore } from '@/lib/store';
import { Slider } from '../../ui';

export function useEdit() {
  return useStore(editor, (s) => displayed(s).edit);
}

export function useLocked() {
  return useStore(editor, (s) => !!s.proposal);
}

/** Slider bound to an edit operation: live preview while dragging, one undo step on release. */
export function OpSlider({
  label,
  value,
  min,
  max,
  step,
  format,
  op,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  op: (v: number) => EditOperation;
}) {
  return (
    <Slider
      label={label}
      value={value}
      min={min}
      max={max}
      step={step}
      format={format}
      onChange={(v) => previewGesture([op(v)])}
      onCommit={() => endGesture(label)}
    />
  );
}

export const pct = (v: number) => `${Math.round(v * 100)}%`;
export const msf = (v: number) => `${Math.round(v)} ms`;
export const sec = (v: number) => `${(v / 1000).toFixed(2)} s`;

export { apply };
