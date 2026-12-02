/**
 * Background presets and editing style presets. Presets are expressed as
 * edit operations so applying one is undoable and goes through validation.
 */
import type { Background } from '@screenflow/project-format';
import type { EditOperation } from './operations';

export interface BackgroundPreset {
  id: string;
  label: string;
  background: Omit<Background, 'imageAssetId'>;
}

const g = (id: string, label: string, from: string, to: string, angle = 135): BackgroundPreset => ({
  id,
  label,
  background: { kind: 'gradient', preset: id, from, to, angle, color: from },
});
const s = (id: string, label: string, color: string): BackgroundPreset => ({
  id,
  label,
  background: { kind: 'solid', preset: id, from: color, to: color, angle: 0, color },
});

export const BACKGROUND_PRESETS: readonly BackgroundPreset[] = [
  g('midnight', 'Dark gradient', '#1e1b4b', '#0f0f1a'),
  g('daylight', 'Light gradient', '#f8fafc', '#cbd5e1'),
  g('violet', 'Purple gradient', '#7c3aed', '#2e1065'),
  g('ocean', 'Blue gradient', '#2563eb', '#0c4a6e'),
  g('sunset', 'Orange gradient', '#f97316', '#9f1239'),
  g('pastel', 'Soft pastel', '#fbcfe8', '#bfdbfe'),
  g('aurora', 'Aurora', '#10b981', '#312e81', 160),
  g('graphite', 'Graphite', '#3f3f46', '#09090b', 180),
  s('black', 'Black', '#000000'),
  s('white', 'White', '#ffffff'),
];

export function backgroundPresetOps(id: string): EditOperation[] {
  const p = BACKGROUND_PRESETS.find((x) => x.id === id);
  if (!p) return [];
  return [{ op: 'set_background', background: { ...p.background } }];
}

export type StylePresetId =
  'saas-demo' | 'feature-walkthrough' | 'social-reel' | 'tutorial' | 'product-launch';

export interface StylePreset {
  id: StylePresetId;
  label: string;
  description: string;
  ops: EditOperation[];
}

export const STYLE_PRESETS: readonly StylePreset[] = [
  {
    id: 'saas-demo',
    label: 'SaaS Demo',
    description: 'Smooth zoom on clicks, subtle cursor highlight, dark gradient, soft shadow, 16:9',
    ops: [
      { op: 'set_aspect_ratio', aspect: '16:9' },
      ...backgroundPresetOps('midnight'),
      { op: 'set_frame', frame: { padding: 0.08, radius: 18, shadow: 0.6 } },
      {
        op: 'set_auto_zoom',
        enabled: true,
        settings: { defaultScale: 1.6, inMs: 350, holdMs: 900, outMs: 450 },
      },
      {
        op: 'set_cursor_effect',
        cursor: {
          theme: 'subtle',
          ripple: { enabled: true },
          highlight: { enabled: true, opacity: 0.25 },
        },
      },
    ],
  },
  {
    id: 'feature-walkthrough',
    label: 'Feature Walkthrough',
    description: 'Follow cursor, highlighted interactions, slower zoom',
    ops: [
      { op: 'set_aspect_ratio', aspect: '16:9' },
      ...backgroundPresetOps('ocean'),
      {
        op: 'set_auto_zoom',
        enabled: true,
        settings: { defaultScale: 1.5, inMs: 600, holdMs: 1400, outMs: 700, followCursor: true },
      },
      {
        op: 'set_cursor_effect',
        cursor: {
          theme: 'bold',
          ripple: { enabled: true },
          highlight: { enabled: true, opacity: 0.35 },
        },
      },
    ],
  },
  {
    id: 'social-reel',
    label: 'Social Reel',
    description: '9:16 output, stronger zoom, larger cursor highlight, centered framing',
    ops: [
      { op: 'set_aspect_ratio', aspect: '9:16' },
      ...backgroundPresetOps('violet'),
      { op: 'set_frame', frame: { padding: 0.05, radius: 24, shadow: 0.7, alignX: 0, alignY: 0 } },
      {
        op: 'set_auto_zoom',
        enabled: true,
        settings: { defaultScale: 2.2, maxScale: 3, holdMs: 1100 },
      },
      {
        op: 'set_cursor_effect',
        cursor: {
          theme: 'neon',
          ripple: { enabled: true, size: 0.08 },
          highlight: { enabled: true, size: 0.05, opacity: 0.4 },
        },
      },
    ],
  },
  {
    id: 'tutorial',
    label: 'Tutorial',
    description: 'Gentle zoom, webcam bubble, captions, clear pointer highlight',
    ops: [
      { op: 'set_aspect_ratio', aspect: '16:9' },
      ...backgroundPresetOps('graphite'),
      {
        op: 'set_auto_zoom',
        enabled: true,
        settings: { defaultScale: 1.35, inMs: 500, holdMs: 1200 },
      },
      {
        op: 'set_cursor_effect',
        cursor: {
          theme: 'bold',
          highlight: { enabled: true, opacity: 0.45 },
          ripple: { enabled: true },
        },
      },
      {
        op: 'set_webcam',
        webcam: { enabled: true, shape: 'circle', x: 0.88, y: 0.82, size: 0.24 },
      },
      { op: 'set_caption_style', style: { enabled: true } },
    ],
  },
  {
    id: 'product-launch',
    label: 'Product Launch',
    description: 'Cinematic fades, attractive background, smooth zoom sequences',
    ops: [
      { op: 'set_aspect_ratio', aspect: '16:9' },
      ...backgroundPresetOps('aurora'),
      { op: 'set_frame', frame: { padding: 0.1, radius: 22, shadow: 0.8 } },
      {
        op: 'set_auto_zoom',
        enabled: true,
        settings: { defaultScale: 1.7, inMs: 550, holdMs: 1100, outMs: 650 },
      },
      { op: 'apply_transition', transitions: { intro: 'fade', outro: 'fade', durationMs: 800 } },
      { op: 'set_cursor_effect', cursor: { theme: 'subtle', ripple: { enabled: true } } },
    ],
  },
];
