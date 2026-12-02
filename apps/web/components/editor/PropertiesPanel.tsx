'use client';

import {
  Captions,
  Check,
  Download,
  MousePointerClick,
  Music,
  Smartphone,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { ProjectEdit } from '@screenflow/project-format';
import { apply, editor } from '@/lib/editor/state';
import { useStore } from '@/lib/store';
import {
  Button,
  ColorInput,
  Empty,
  NumberInput,
  Section,
  Select,
  TextInput,
  Toggle,
  formatTime,
} from '../ui';
import { OpSlider, useEdit, useLocked } from './panels/common';
import { deleteSelection } from './actions';

export function PropertiesPanel() {
  const edit = useEdit();
  const selection = useStore(editor, (s) => s.selection);
  const locked = useLocked();
  const sel = selection[0];
  if (!edit) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="properties">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="text-sm font-semibold">Properties</div>
        {sel && (
          <Button
            variant="ghost"
            size="sm"
            onClick={deleteSelection}
            disabled={locked}
            aria-label="Delete selected"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
      {!sel && (
        <div className="p-4">
          <QuickActions edit={edit} />
          <div className="mt-4">
            <Empty>
              <MousePointerClick className="mx-auto mb-1 h-4 w-4" />
              Select a zoom, text, caption, blur or clip on the timeline (shift-click to
              multi-select) to edit its properties.
            </Empty>
          </div>
          <ProjectSummary edit={edit} />
        </div>
      )}
      {selection.length > 1 && (
        <div className="px-4 py-2 text-xs text-fg-muted">
          {selection.length} items selected — showing the first.
        </div>
      )}
      {sel?.kind === 'zoom' && <ZoomProps edit={edit} id={sel.id} />}
      {sel?.kind === 'text' && <TextProps edit={edit} id={sel.id} />}
      {sel?.kind === 'caption' && <CaptionProps edit={edit} id={sel.id} />}
      {sel?.kind === 'blur' && <BlurProps edit={edit} id={sel.id} />}
      {sel?.kind === 'clip' && <ClipProps edit={edit} id={sel.id} />}
    </div>
  );
}

/** What most people do next, one click each (shown when nothing is selected). */
function QuickActions({ edit }: { edit: ProjectEdit }) {
  const locked = useLocked();
  const vertical = edit.output.aspect === '9:16';
  const actions: {
    id: string;
    icon: ComponentType<{ className?: string }>;
    title: string;
    hint: string;
    run: () => void;
    done?: boolean;
  }[] = [
    {
      id: 'auto-edit',
      icon: Wand2,
      title: 'Auto edit',
      hint: 'Pick a style; AI cuts, zooms and titles it',
      run: () => editor.setState({ aiOpen: true }),
    },
    {
      id: 'vertical',
      icon: Smartphone,
      title: vertical ? 'Back to 16:9' : 'Make it vertical',
      hint: vertical ? 'Wide format for YouTube and websites' : '9:16 for Reels, Shorts and TikTok',
      run: () =>
        apply(
          [{ op: 'set_aspect_ratio', aspect: vertical ? '16:9' : '9:16' }],
          `Aspect ratio ${vertical ? '16:9' : '9:16'}`,
        ),
    },
    {
      id: 'captions',
      icon: Captions,
      title: 'Add captions',
      hint: 'Transcribe the voice on this computer',
      run: () => editor.setState({ tool: 'captions' }),
      done: edit.captions.length > 0,
    },
    {
      id: 'music',
      icon: Music,
      title: 'Add music',
      hint: 'Generate a royalty-free track or add your own',
      run: () => editor.setState({ tool: 'audio' }),
      done: !!edit.audio.music,
    },
    {
      id: 'export',
      icon: Download,
      title: 'Export',
      hint: 'MP4 or WebM, up to 4K',
      run: () => editor.setState({ tool: 'export' }),
    },
  ];
  return (
    <div data-testid="quick-actions">
      <div className="mb-2 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">
        What next?
      </div>
      <div className="flex flex-col gap-1.5">
        {actions.map((a) => (
          <button
            key={a.id}
            type="button"
            disabled={locked && a.id === 'vertical'}
            onClick={a.run}
            data-testid={`quick-${a.id}`}
            className="flex items-center gap-3 rounded-lg border border-border bg-surface-2 px-3 py-2 text-left transition hover:border-accent/50 hover:bg-surface-3 disabled:opacity-40"
          >
            <a.icon className="h-4 w-4 shrink-0 text-accent" />
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-medium">{a.title}</span>
              <span className="block truncate text-[11px] text-fg-subtle">{a.hint}</span>
            </span>
            {a.done && <Check className="h-3.5 w-3.5 shrink-0 text-ok" aria-label="Done" />}
          </button>
        ))}
      </div>
    </div>
  );
}

function ProjectSummary({ edit }: { edit: ProjectEdit }) {
  const project = useStore(editor, (s) => s.project);
  if (!project) return null;
  const clicks = project.events?.clicks.filter((c) => c.phase === 'down').length ?? 0;
  return (
    <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
      <dt className="text-fg-subtle">Source</dt>
      <dd>
        {project.manifest.source.captureSize.width}×{project.manifest.source.captureSize.height} ·{' '}
        {formatTime(project.durationMs)}
      </dd>
      <dt className="text-fg-subtle">Output</dt>
      <dd>
        {edit.output.width}×{edit.output.height} · {edit.output.fps} fps
      </dd>
      <dt className="text-fg-subtle">Clips</dt>
      <dd>{edit.clips.length}</dd>
      <dt className="text-fg-subtle">Zooms</dt>
      <dd>
        {edit.zoom.segments.length} ({edit.zoom.segments.filter((z) => z.origin === 'auto').length}{' '}
        auto)
      </dd>
      <dt className="text-fg-subtle">Clicks</dt>
      <dd>{project.events ? clicks : 'no interaction data'}</dd>
    </dl>
  );
}

function Timing({
  start,
  end,
  onChange,
}: {
  start: number;
  end: number;
  onChange: (p: { start?: number; end?: number }) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <NumberInput
        label="Start (source)"
        suffix="ms"
        value={start}
        min={0}
        step={50}
        onChange={(v) => onChange({ start: v })}
      />
      <NumberInput
        label="End (source)"
        suffix="ms"
        value={end}
        min={0}
        step={50}
        onChange={(v) => onChange({ end: v })}
      />
    </div>
  );
}

function ZoomProps({ edit, id }: { edit: ProjectEdit; id: string }) {
  const z = edit.zoom.segments.find((s) => s.id === id);
  if (!z) return <div className="p-4 text-xs text-fg-subtle">Zoom no longer exists.</div>;
  const up = (patch: Record<string, unknown>, label = 'Edit zoom') =>
    apply([{ op: 'update_zoom', id, patch }], label);
  return (
    <>
      <Section title={`Zoom · ${z.origin}`}>
        <Toggle
          label="Enabled"
          checked={z.enabled}
          onChange={(v) => up({ enabled: v }, v ? 'Enable zoom' : 'Disable zoom')}
        />
        <Select
          label="Type"
          value={z.type}
          onChange={(v) => up({ type: v })}
          options={[
            'auto',
            'manual',
            'follow',
            'focus',
            'cinematic',
            'zoom-out',
            'spotlight',
            'smart-pan',
          ].map((t) => ({ value: t as typeof z.type, label: t }))}
        />
        <OpSlider
          label="Scale"
          value={z.scale}
          min={1}
          max={4}
          step={0.05}
          format={(v) => `${v.toFixed(2)}×`}
          op={(v) => ({ op: 'update_zoom', id, patch: { scale: v } })}
        />
        <OpSlider
          label="Target X"
          value={z.x}
          min={0}
          max={1}
          op={(v) => ({ op: 'update_zoom', id, patch: { x: v } })}
        />
        <OpSlider
          label="Target Y"
          value={z.y}
          min={0}
          max={1}
          op={(v) => ({ op: 'update_zoom', id, patch: { y: v } })}
        />
        <Toggle label="Follow cursor" checked={z.follow} onChange={(v) => up({ follow: v })} />
      </Section>
      <Section title="Timing">
        <Timing start={z.start} end={z.end} onChange={(p) => up(p, 'Zoom timing')} />
        <OpSlider
          label="Zoom-in duration"
          value={z.inMs}
          min={0}
          max={2000}
          step={10}
          format={(v) => `${Math.round(v)} ms`}
          op={(v) => ({ op: 'update_zoom', id, patch: { inMs: v } })}
        />
        <OpSlider
          label="Zoom-out duration"
          value={z.outMs}
          min={0}
          max={2000}
          step={10}
          format={(v) => `${Math.round(v)} ms`}
          op={(v) => ({ op: 'update_zoom', id, patch: { outMs: v } })}
        />
        <Select
          label="Easing"
          value={z.easing}
          onChange={(v) => up({ easing: v })}
          options={[
            { value: 'easeInOutCubic', label: 'Ease in-out (cubic)' },
            { value: 'easeOutCubic', label: 'Ease out' },
            { value: 'easeInCubic', label: 'Ease in' },
            { value: 'linear', label: 'Linear' },
          ]}
        />
      </Section>
    </>
  );
}

function TextProps({ edit, id }: { edit: ProjectEdit; id: string }) {
  const t = edit.texts.find((x) => x.id === id);
  if (!t) return null;
  const up = (patch: Record<string, unknown>, label = 'Edit text') =>
    apply([{ op: 'update_text', id, patch }], label);
  return (
    <>
      <Section title="Text">
        <TextInput
          commit
          label="Content"
          value={t.text}
          multiline
          onChange={(v) => v.trim() && up({ text: v })}
        />
        <Select
          label="Kind"
          value={t.kind}
          onChange={(v) => up({ kind: v })}
          options={[
            { value: 'text', label: 'Text' },
            { value: 'callout', label: 'Callout label' },
            { value: 'step', label: 'Numbered step' },
          ]}
        />
        {t.kind === 'step' && (
          <NumberInput
            label="Step number"
            value={t.step ?? 1}
            min={1}
            max={99}
            onChange={(v) => up({ step: Math.round(v) })}
          />
        )}
        <OpSlider
          label="Font size"
          value={t.fontSize}
          min={12}
          max={160}
          step={1}
          format={(v) => `${Math.round(v)} px`}
          op={(v) => ({ op: 'update_text', id, patch: { fontSize: v } })}
        />
        <Select
          label="Weight"
          value={String(t.weight) as '400'}
          onChange={(v) => up({ weight: Number(v) })}
          options={['400', '500', '600', '700', '800'].map((w) => ({
            value: w as '400',
            label: w,
          }))}
        />
        <ColorInput label="Color" value={t.color} onChange={(v) => up({ color: v })} />
        <Toggle
          label="Background pill"
          checked={!!t.background}
          onChange={(v) => up({ background: v ? '#111118e6' : null })}
        />
      </Section>
      <Section title="Position & animation">
        <OpSlider
          label="X"
          value={t.x}
          min={0}
          max={1}
          op={(v) => ({ op: 'update_text', id, patch: { x: v } })}
        />
        <OpSlider
          label="Y"
          value={t.y}
          min={0}
          max={1}
          op={(v) => ({ op: 'update_text', id, patch: { y: v } })}
        />
        <Toggle
          label="Behind person (needs Person on)"
          checked={!!t.behindSubject}
          onChange={(v) => up({ behindSubject: v })}
        />
        <Select
          label="Entrance"
          value={t.animIn}
          onChange={(v) => up({ animIn: v })}
          options={['none', 'fade', 'slide-up', 'pop'].map((a) => ({
            value: a as typeof t.animIn,
            label: a,
          }))}
        />
        <Select
          label="Exit"
          value={t.animOut}
          onChange={(v) => up({ animOut: v })}
          options={['none', 'fade', 'slide-up', 'pop'].map((a) => ({
            value: a as typeof t.animOut,
            label: a,
          }))}
        />
        <Timing start={t.start} end={t.end} onChange={(p) => up(p, 'Text timing')} />
      </Section>
    </>
  );
}

function CaptionProps({ edit, id }: { edit: ProjectEdit; id: string }) {
  const c = edit.captions.find((x) => x.id === id);
  if (!c) return null;
  return (
    <Section title="Caption">
      <TextInput
        commit
        label="Text"
        value={c.text}
        multiline
        onChange={(v) =>
          v.trim() && apply([{ op: 'update_caption', id, patch: { text: v } }], 'Edit caption')
        }
      />
      <Timing
        start={c.start}
        end={c.end}
        onChange={(p) => apply([{ op: 'update_caption', id, patch: p }], 'Caption timing')}
      />
    </Section>
  );
}

function BlurProps({ edit, id }: { edit: ProjectEdit; id: string }) {
  const b = edit.blurs.find((x) => x.id === id);
  if (!b) return null;
  return (
    <Section title="Sensitive-region blur">
      <OpSlider
        label="Strength"
        value={b.strength}
        min={2}
        max={60}
        step={1}
        op={(v) => ({ op: 'update_blur', id, patch: { strength: v } })}
      />
      <OpSlider
        label="X"
        value={b.x}
        min={0}
        max={1}
        op={(v) => ({ op: 'update_blur', id, patch: { x: v } })}
      />
      <OpSlider
        label="Y"
        value={b.y}
        min={0}
        max={1}
        op={(v) => ({ op: 'update_blur', id, patch: { y: v } })}
      />
      <OpSlider
        label="Width"
        value={b.w}
        min={0.01}
        max={1}
        op={(v) => ({ op: 'update_blur', id, patch: { w: v } })}
      />
      <OpSlider
        label="Height"
        value={b.h}
        min={0.01}
        max={1}
        op={(v) => ({ op: 'update_blur', id, patch: { h: v } })}
      />
      <Timing
        start={b.start}
        end={b.end}
        onChange={(p) => apply([{ op: 'update_blur', id, patch: p }], 'Blur timing')}
      />
    </Section>
  );
}

function ClipProps({ edit, id }: { edit: ProjectEdit; id: string }) {
  const i = edit.clips.findIndex((c) => c.id === id);
  const c = edit.clips[i];
  if (!c) return null;
  return (
    <Section title={`Clip ${i + 1}`}>
      <div className="text-xs text-fg-muted">
        Source {formatTime(c.start, true)} – {formatTime(c.end, true)} (
        {formatTime(c.end - c.start, true)})
      </div>
      <Select
        label="Speed"
        value={String(c.speed ?? 1)}
        onChange={(v) =>
          apply([{ op: 'set_clip_speed', clipId: c.id, speed: Number(v) }], `Clip speed ${v}×`)
        }
        options={['0.25', '0.5', '0.75', '1', '1.25', '1.5', '2', '4'].map((v) => ({
          value: v,
          label:
            v === '1'
              ? '1× (normal)'
              : Number(v) < 1
                ? `${v}× — hold for reading`
                : `${v}× — speed through`,
        }))}
      />
      <Timing
        start={c.start}
        end={c.end}
        onChange={(p) => apply([{ op: 'set_clip_bounds', clipId: id, ...p }], 'Trim clip')}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={i === 0}
          onClick={() =>
            apply([{ op: 'move_clip', clipId: id, toIndex: i - 1 }], 'Move clip earlier')
          }
        >
          Move earlier
        </Button>
        <Button
          size="sm"
          disabled={i === edit.clips.length - 1}
          onClick={() =>
            apply([{ op: 'move_clip', clipId: id, toIndex: i + 1 }], 'Move clip later')
          }
        >
          Move later
        </Button>
      </div>
    </Section>
  );
}
