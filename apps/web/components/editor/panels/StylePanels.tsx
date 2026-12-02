'use client';

import { ImagePlus, Upload } from 'lucide-react';
import { useRef } from 'react';
import { BACKGROUND_PRESETS, STYLE_PRESETS } from '@screenflow/edit-engine';
import { editor, toast } from '@/lib/editor/state';
import { addAsset } from '@/lib/storage/projects';
import { useStore } from '@/lib/store';
import { Button, ColorInput, Empty, Section, Select, Toggle } from '../../ui';
import { playheadSource } from '../actions';
import { OpSlider, apply, msf, pct, useEdit, useLocked } from './common';

export function BackgroundPanel() {
  const edit = useEdit();
  const project = useStore(editor, (s) => s.project);
  const locked = useLocked();
  const fileRef = useRef<HTMLInputElement>(null);
  if (!edit || !project) return null;
  const bg = edit.frame.background;
  return (
    <div>
      <Section title="Presets">
        <div className="grid grid-cols-5 gap-1.5" data-testid="bg-presets">
          {BACKGROUND_PRESETS.map((p) => (
            <button
              type="button"
              key={p.id}
              title={p.label}
              aria-label={p.label}
              disabled={locked}
              onClick={() =>
                apply(
                  [{ op: 'set_background', background: { ...p.background, imageAssetId: null } }],
                  `Background: ${p.label}`,
                )
              }
              className={`aspect-square rounded-lg border-2 ${bg.preset === p.id ? 'border-accent' : 'border-transparent hover:border-border-strong'}`}
              style={{
                background:
                  p.background.kind === 'gradient'
                    ? `linear-gradient(${p.background.angle}deg, ${p.background.from}, ${p.background.to})`
                    : p.background.color,
              }}
            />
          ))}
          <button
            type="button"
            title="Transparent (WebM only; MP4 renders black)"
            aria-label="Transparent"
            onClick={() =>
              apply(
                [
                  {
                    op: 'set_background',
                    background: { kind: 'transparent', preset: 'transparent' },
                  },
                ],
                'Transparent background',
              )
            }
            className={`aspect-square rounded-lg border-2 bg-[repeating-conic-gradient(#333_0%_25%,#555_0%_50%)] bg-[length:10px_10px] ${bg.kind === 'transparent' ? 'border-accent' : 'border-transparent'}`}
          />
        </div>
      </Section>
      <Section title="Custom">
        <Select
          label="Type"
          value={bg.kind}
          onChange={(v) =>
            apply(
              [{ op: 'set_background', background: { kind: v, preset: null } }],
              'Background type',
            )
          }
          options={[
            { value: 'gradient', label: 'Gradient' },
            { value: 'solid', label: 'Solid color' },
            { value: 'image', label: 'Image' },
            { value: 'transparent', label: 'Transparent' },
          ]}
        />
        {bg.kind === 'gradient' && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <ColorInput
                label="From"
                value={bg.from}
                onChange={(v) =>
                  apply(
                    [{ op: 'set_background', background: { from: v, preset: null } }],
                    'Gradient color',
                  )
                }
              />
              <ColorInput
                label="To"
                value={bg.to}
                onChange={(v) =>
                  apply(
                    [{ op: 'set_background', background: { to: v, preset: null } }],
                    'Gradient color',
                  )
                }
              />
            </div>
            <OpSlider
              label="Angle"
              value={bg.angle}
              min={0}
              max={360}
              step={1}
              format={(v) => `${Math.round(v)}°`}
              op={(v) => ({ op: 'set_background', background: { angle: v } })}
            />
          </>
        )}
        {bg.kind === 'solid' && (
          <ColorInput
            label="Color"
            value={bg.color}
            onChange={(v) =>
              apply(
                [{ op: 'set_background', background: { color: v, preset: null } }],
                'Background color',
              )
            }
          />
        )}
        {bg.kind === 'image' && (
          <>
            <Button size="sm" onClick={() => fileRef.current?.click()}>
              <ImagePlus className="h-3.5 w-3.5" />{' '}
              {bg.imageAssetId ? 'Replace image' : 'Upload image'}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                if (f.size > 30e6) return toast('error', 'Image is larger than 30 MB.');
                const asset = await addAsset(project.id, f, 'background');
                apply(
                  [
                    {
                      op: 'set_background',
                      background: { kind: 'image', imageAssetId: asset.id, preset: null },
                    },
                  ],
                  'Background image',
                );
              }}
            />
          </>
        )}
      </Section>
      <Section title="Framing">
        <Select
          label="Fit"
          value={edit.frame.fit ?? 'contain'}
          onChange={(v) =>
            apply(
              [
                {
                  op: 'set_frame',
                  frame:
                    v === 'cover'
                      ? { fit: 'cover', padding: 0, radius: 0, shadow: 0 }
                      : { fit: 'contain', padding: 0.08, radius: 18, shadow: 0.6 },
                },
              ],
              v === 'cover' ? 'Fill the frame' : 'Fit inside the frame',
            )
          }
          options={[
            { value: 'contain', label: 'Fit inside (screen demos)' },
            { value: 'cover', label: 'Fill frame (camera / talking-head)' },
          ]}
        />
        {edit.frame.fit === 'cover' && (
          <>
            <OpSlider
              label="Crop focus ↔"
              value={edit.frame.focusX ?? 0.5}
              min={0}
              max={1}
              format={pct}
              op={(v) => ({ op: 'set_frame', frame: { focusX: v } })}
            />
            <OpSlider
              label="Crop focus ↕"
              value={edit.frame.focusY ?? 0.5}
              min={0}
              max={1}
              format={pct}
              op={(v) => ({ op: 'set_frame', frame: { focusY: v } })}
            />
          </>
        )}
      </Section>
      <Section title="Frame">
        <OpSlider
          label="Padding"
          value={edit.frame.padding}
          min={0}
          max={0.3}
          format={pct}
          op={(v) => ({ op: 'set_frame', frame: { padding: v } })}
        />
        <OpSlider
          label="Corner radius"
          value={edit.frame.radius}
          min={0}
          max={60}
          step={1}
          format={(v) => `${Math.round(v)} px`}
          op={(v) => ({ op: 'set_frame', frame: { radius: v } })}
        />
        <OpSlider
          label="Shadow"
          value={edit.frame.shadow}
          min={0}
          max={1}
          format={pct}
          op={(v) => ({ op: 'set_frame', frame: { shadow: v } })}
        />
        <OpSlider
          label="Horizontal align"
          value={edit.frame.alignX}
          min={-1}
          max={1}
          op={(v) => ({ op: 'set_frame', frame: { alignX: v } })}
        />
        <OpSlider
          label="Vertical align"
          value={edit.frame.alignY}
          min={-1}
          max={1}
          op={(v) => ({ op: 'set_frame', frame: { alignY: v } })}
        />
        <Select
          label="Device frame"
          value={edit.frame.deviceFrame}
          onChange={(v) => apply([{ op: 'set_frame', frame: { deviceFrame: v } }], 'Device frame')}
          options={[
            { value: 'none', label: 'None' },
            { value: 'browser', label: 'Browser window' },
            { value: 'window', label: 'App window' },
          ]}
        />
      </Section>
    </div>
  );
}

const CURSOR_THEMES = {
  subtle: {
    ripple: { enabled: true, color: '#8b7cf6', size: 0.05 },
    highlight: { enabled: false },
    trail: { enabled: false },
  },
  bold: {
    ripple: { enabled: true, color: '#f97316', size: 0.07 },
    highlight: { enabled: true, color: '#facc15', size: 0.035, opacity: 0.4 },
    trail: { enabled: false },
  },
  neon: {
    ripple: { enabled: true, color: '#22d3ee', size: 0.08 },
    highlight: { enabled: true, color: '#22d3ee', size: 0.04, opacity: 0.35 },
    trail: { enabled: true, color: '#22d3ee', length: 14 },
  },
  minimal: {
    ripple: { enabled: true, color: '#ffffff', size: 0.035 },
    highlight: { enabled: false },
    trail: { enabled: false },
  },
} as const;

export function CursorPanel() {
  const edit = useEdit();
  const project = useStore(editor, (s) => s.project);
  const locked = useLocked();
  if (!edit || !project) return null;
  const c = edit.cursor;
  const set = (cursor: Record<string, unknown>, label: string) =>
    apply([{ op: 'set_cursor_effect', cursor }], label);
  const baked = project.manifest.cursor.capture !== 'hidden';
  return (
    <div>
      <Section title="Cursor">
        <p className="text-xs text-fg-muted">
          {baked
            ? 'The system cursor is already part of the recording, so it is not redrawn (no duplicate cursor). These effects are overlays driven by the recorded cursor/click data.'
            : 'The cursor was hidden during capture.'}
        </p>
        {!project.events && (
          <Empty>
            No cursor metadata in this recording — cursor effects need interaction data.
          </Empty>
        )}
        {!baked && project.events && (
          <>
            <Toggle
              label="Smooth cursor (drawn from tracked positions)"
              checked={!!c.render?.enabled}
              onChange={(v) =>
                set(
                  { render: { ...(c.render ?? { size: 1, style: 'arrow' }), enabled: v } },
                  v ? 'Show smooth cursor' : 'Hide cursor',
                )
              }
            />
            {c.render?.enabled && (
              <OpSlider
                label="Cursor size"
                value={c.render.size}
                min={0.6}
                max={2.5}
                format={(v) => `${v.toFixed(1)}×`}
                op={(v) => ({
                  op: 'set_cursor_effect',
                  cursor: { render: { ...c.render, size: v } },
                })}
              />
            )}
          </>
        )}
        <Select
          label="Theme"
          value={c.theme}
          onChange={(v) => set({ theme: v, ...CURSOR_THEMES[v] }, `Cursor theme: ${v}`)}
          options={[
            { value: 'subtle', label: 'Subtle' },
            { value: 'bold', label: 'Bold' },
            { value: 'neon', label: 'Neon' },
            { value: 'minimal', label: 'Minimal' },
          ]}
        />
        <OpSlider
          label="Motion smoothing"
          value={c.smoothing}
          min={0}
          max={1}
          format={pct}
          op={(v) => ({ op: 'set_cursor_effect', cursor: { smoothing: v } })}
        />
      </Section>
      <Section title="Click ripple">
        <Toggle
          label="Enabled"
          checked={c.ripple.enabled}
          disabled={locked}
          onChange={(v) => set({ ripple: { enabled: v } }, 'Toggle click ripple')}
        />
        <ColorInput
          label="Color"
          value={c.ripple.color}
          onChange={(v) => set({ ripple: { color: v } }, 'Ripple color')}
        />
        <OpSlider
          label="Size"
          value={c.ripple.size}
          min={0.01}
          max={0.2}
          op={(v) => ({ op: 'set_cursor_effect', cursor: { ripple: { size: v } } })}
        />
      </Section>
      <Section title="Cursor highlight">
        <Toggle
          label="Enabled"
          checked={c.highlight.enabled}
          disabled={locked}
          onChange={(v) => set({ highlight: { enabled: v } }, 'Toggle highlight')}
        />
        <ColorInput
          label="Color"
          value={c.highlight.color}
          onChange={(v) => set({ highlight: { color: v } }, 'Highlight color')}
        />
        <OpSlider
          label="Size"
          value={c.highlight.size}
          min={0.005}
          max={0.2}
          op={(v) => ({ op: 'set_cursor_effect', cursor: { highlight: { size: v } } })}
        />
        <OpSlider
          label="Opacity"
          value={c.highlight.opacity}
          min={0}
          max={1}
          format={pct}
          op={(v) => ({ op: 'set_cursor_effect', cursor: { highlight: { opacity: v } } })}
        />
      </Section>
      <Section title="Spotlight & trail">
        <Toggle
          label="Spotlight (dim around cursor)"
          checked={c.spotlight.enabled}
          disabled={locked}
          onChange={(v) => set({ spotlight: { enabled: v } }, 'Toggle spotlight')}
        />
        <OpSlider
          label="Spotlight radius"
          value={c.spotlight.radius}
          min={0.03}
          max={0.6}
          op={(v) => ({ op: 'set_cursor_effect', cursor: { spotlight: { radius: v } } })}
        />
        <OpSlider
          label="Dim"
          value={c.spotlight.dim}
          min={0}
          max={1}
          format={pct}
          op={(v) => ({ op: 'set_cursor_effect', cursor: { spotlight: { dim: v } } })}
        />
        <Toggle
          label="Movement trail"
          checked={c.trail.enabled}
          disabled={locked}
          onChange={(v) => set({ trail: { enabled: v } }, 'Toggle trail')}
        />
        <Toggle
          label="Scroll indicators"
          checked={c.scrollIndicator}
          disabled={locked}
          onChange={(v) => set({ scrollIndicator: v }, 'Toggle scroll indicators')}
        />
      </Section>
    </div>
  );
}

export function CameraPanel() {
  const edit = useEdit();
  const project = useStore(editor, (s) => s.project);
  if (!edit || !project) return null;
  const hasCam = project.manifest.tracks.some((t) => t.kind === 'webcam');
  if (!hasCam) {
    return (
      <div className="p-4">
        <Empty>
          This recording has no separate webcam track. Enable a camera in the desktop recorder to
          get a repositionable webcam overlay.
        </Empty>
      </div>
    );
  }
  const w = edit.webcam;
  const set = (webcam: Record<string, unknown>, label: string) =>
    apply([{ op: 'set_webcam', webcam }], label);
  const corners = [
    { label: '↖', x: 0.12, y: 0.18 },
    { label: '↗', x: 0.88, y: 0.18 },
    { label: '↙', x: 0.12, y: 0.82 },
    { label: '↘', x: 0.88, y: 0.82 },
  ];
  return (
    <div>
      <Section title="Webcam overlay">
        <Toggle
          label="Show webcam"
          checked={w.enabled}
          onChange={(v) => set({ enabled: v }, v ? 'Show webcam' : 'Hide webcam')}
        />
        <Select
          label="Layout"
          value={w.layout ?? 'overlay'}
          onChange={(v) =>
            set(
              v === 'stacked'
                ? { layout: 'stacked', size: 0.38, enabled: true }
                : { layout: 'overlay', size: 0.24 },
              v === 'stacked' ? 'Screen on top, face below' : 'Webcam bubble',
            )
          }
          options={[
            { value: 'overlay', label: 'Bubble over the recording' },
            { value: 'stacked', label: 'Screen on top, face below (9:16 tutorials)' },
          ]}
        />
        <Select
          label="Shape"
          value={w.shape}
          onChange={(v) => set({ shape: v }, `Webcam shape ${v}`)}
          options={[
            { value: 'circle', label: 'Circle' },
            { value: 'rounded', label: 'Rounded rectangle' },
            { value: 'rect', label: 'Rectangle' },
          ]}
        />
        <div className="flex gap-1.5">
          {corners.map((c) => (
            <Button
              key={c.label}
              size="sm"
              onClick={() => set({ x: c.x, y: c.y }, 'Webcam position')}
            >
              {c.label}
            </Button>
          ))}
        </div>
        <p className="text-[11px] text-fg-subtle">Tip: drag the webcam directly on the preview.</p>
        <OpSlider
          label="Size"
          value={w.size}
          min={0.08}
          max={0.6}
          format={pct}
          op={(v) => ({ op: 'set_webcam', webcam: { size: v } })}
        />
        <OpSlider
          label="Crop (zoom)"
          value={w.crop}
          min={1}
          max={3}
          step={0.05}
          format={(v) => `${v.toFixed(2)}×`}
          op={(v) => ({ op: 'set_webcam', webcam: { crop: v } })}
        />
        <OpSlider
          label="Border"
          value={w.borderWidth}
          min={0}
          max={12}
          step={0.5}
          op={(v) => ({ op: 'set_webcam', webcam: { borderWidth: v } })}
        />
        <ColorInput
          label="Border color"
          value={w.borderColor}
          onChange={(v) => set({ borderColor: v }, 'Webcam border color')}
        />
        <OpSlider
          label="Shadow"
          value={w.shadow}
          min={0}
          max={1}
          format={pct}
          op={(v) => ({ op: 'set_webcam', webcam: { shadow: v } })}
        />
        <OpSlider
          label="Opacity"
          value={w.opacity}
          min={0.1}
          max={1}
          format={pct}
          op={(v) => ({ op: 'set_webcam', webcam: { opacity: v } })}
        />
      </Section>
      <Section title="Visibility by time">
        <Button
          size="sm"
          onClick={() => {
            const t = playheadSource();
            set(
              { hidden: [...w.hidden, { start: t, end: Math.min(project.durationMs, t + 3000) }] },
              'Hide webcam for 3 s',
            );
          }}
        >
          Hide for 3 s from playhead
        </Button>
        {w.hidden.map((h, i) => (
          <div key={i} className="flex items-center justify-between text-xs">
            <span className="font-mono">
              {(h.start / 1000).toFixed(1)}s – {(h.end / 1000).toFixed(1)}s
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                set({ hidden: w.hidden.filter((_, j) => j !== i) }, 'Show webcam again')
              }
            >
              Remove
            </Button>
          </div>
        ))}
      </Section>
    </div>
  );
}

export function EffectsPanel() {
  const edit = useEdit();
  const locked = useLocked();
  const drawMode = useStore(editor, (s) => s.drawMode);
  if (!edit) return null;
  return (
    <div>
      <Section title="Style presets">
        {STYLE_PRESETS.map((p) => (
          <button
            type="button"
            key={p.id}
            disabled={locked}
            onClick={() => apply(p.ops, `Preset: ${p.label}`)}
            className="rounded-lg border border-border p-2.5 text-left hover:border-accent/60 hover:bg-surface-2"
            data-testid={`preset-${p.id}`}
          >
            <div className="text-sm font-medium">{p.label}</div>
            <div className="text-[11px] text-fg-subtle">{p.description}</div>
          </button>
        ))}
      </Section>
      <Section title="Sensitive-region blur">
        <Button
          size="sm"
          disabled={locked}
          onClick={() => editor.setState({ drawMode: drawMode === 'blur' ? null : 'blur' })}
          data-testid="draw-blur"
        >
          {drawMode === 'blur' ? 'Cancel' : 'Draw blur region on preview'}
        </Button>
        <p className="text-[11px] text-fg-subtle">
          Blurs follow zoom automatically and are burned into the export. {edit.blurs.length}{' '}
          region(s).
        </p>
      </Section>
      <Section title="Hook">
        <p className="text-[11px] text-fg-subtle">
          Top creators open on the payoff: the result, the best moment or the boldest line. Put the
          playhead on it and copy the next few seconds to the very start.
        </p>
        <div className="grid grid-cols-3 gap-1.5">
          {[2, 3, 5].map((s) => (
            <Button
              key={s}
              size="sm"
              disabled={locked}
              data-testid={`hook-${s}`}
              onClick={() => {
                const t = playheadSource();
                apply(
                  [{ op: 'add_hook_clip', start: t, end: t + s * 1000 }],
                  `Hook: best ${s}s first`,
                );
              }}
            >
              Next {s}s → start
            </Button>
          ))}
        </div>
      </Section>
      <Section title="Transitions">
        <Select
          label="Intro"
          value={edit.transitions.intro}
          onChange={(v) =>
            apply([{ op: 'apply_transition', transitions: { intro: v } }], `Intro ${v}`)
          }
          options={[
            { value: 'none', label: 'None' },
            { value: 'fade', label: 'Fade in from black' },
          ]}
        />
        <Select
          label="Outro"
          value={edit.transitions.outro}
          onChange={(v) =>
            apply([{ op: 'apply_transition', transitions: { outro: v } }], `Outro ${v}`)
          }
          options={[
            { value: 'none', label: 'None' },
            { value: 'fade', label: 'Fade out to black' },
          ]}
        />
        <OpSlider
          label="Duration"
          value={edit.transitions.durationMs}
          min={100}
          max={3000}
          step={50}
          format={msf}
          op={(v) => ({ op: 'apply_transition', transitions: { durationMs: v } })}
        />
      </Section>
    </div>
  );
}

export function UploadIcon() {
  return <Upload className="h-3.5 w-3.5" />;
}
