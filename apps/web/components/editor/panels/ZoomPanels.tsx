'use client';

import { Crosshair, Plus, RefreshCw } from 'lucide-react';
import { editor } from '@/lib/editor/state';
import { useStore } from '@/lib/store';
import { Button, Empty, Section, Toggle, formatTime } from '../../ui';
import { addZoomAtPlayhead } from '../actions';
import { OpSlider, apply, msf, useEdit, useLocked } from './common';

export function AutoZoomPanel() {
  const edit = useEdit();
  const project = useStore(editor, (s) => s.project);
  const locked = useLocked();
  if (!edit || !project) return null;
  const st = edit.zoom.settings;
  const clicks = project.events?.clicks.filter((c) => c.phase === 'down').length ?? 0;
  const autos = edit.zoom.segments.filter((z) => z.origin === 'auto');
  const set = (settings: Record<string, unknown>) => ({ op: 'set_auto_zoom' as const, settings });
  return (
    <div data-testid="auto-zoom-panel">
      <Section title="Automatic zoom">
        {!project.events ? (
          <Empty>
            This recording has no cursor/click metadata
            {project.manifest.inputTracking.reason
              ? ` (${project.manifest.inputTracking.reason})`
              : ''}
            . Automatic zoom is unavailable — use Manual Zoom instead.
          </Empty>
        ) : (
          <>
            <p className="text-xs text-fg-muted">
              Rule-based: {clicks} recorded clicks are filtered, grouped in time and space, and
              turned into editable zoom segments ({autos.length} generated). Not machine learning.
            </p>
            <Toggle
              label="Auto zoom enabled"
              checked={edit.zoom.autoEnabled}
              disabled={locked}
              onChange={(v) =>
                apply(
                  [{ op: 'set_auto_zoom', enabled: v }],
                  v ? 'Enable auto zoom' : 'Disable auto zoom',
                )
              }
            />
            <Button
              size="sm"
              disabled={locked || !edit.zoom.autoEnabled}
              onClick={() =>
                apply([{ op: 'set_auto_zoom', regenerate: true }], 'Regenerate auto zoom')
              }
              data-testid="regen-zoom"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Regenerate from clicks
            </Button>
          </>
        )}
      </Section>
      <Section title="Zoom feel">
        <OpSlider
          label="Default zoom"
          value={st.defaultScale}
          min={1.1}
          max={3}
          step={0.05}
          format={(v) => `${v.toFixed(2)}×`}
          op={(v) => set({ defaultScale: v })}
        />
        <OpSlider
          label="Maximum zoom"
          value={st.maxScale}
          min={1.2}
          max={4}
          step={0.05}
          format={(v) => `${v.toFixed(2)}×`}
          op={(v) => set({ maxScale: v })}
        />
        <OpSlider
          label="Zoom-in duration"
          value={st.inMs}
          min={100}
          max={1500}
          step={10}
          format={msf}
          op={(v) => set({ inMs: v })}
        />
        <OpSlider
          label="Hold duration"
          value={st.holdMs}
          min={200}
          max={4000}
          step={50}
          format={msf}
          op={(v) => set({ holdMs: v })}
        />
        <OpSlider
          label="Zoom-out duration"
          value={st.outMs}
          min={100}
          max={1500}
          step={10}
          format={msf}
          op={(v) => set({ outMs: v })}
        />
        <OpSlider
          label="Click grouping window"
          value={st.groupMs}
          min={100}
          max={3000}
          step={50}
          format={msf}
          op={(v) => set({ groupMs: v })}
        />
        <OpSlider
          label="Cooldown"
          value={st.cooldownMs}
          min={0}
          max={2000}
          step={50}
          format={msf}
          op={(v) => set({ cooldownMs: v })}
        />
        <OpSlider
          label="Grouping distance"
          value={st.groupDistance}
          min={0.02}
          max={0.5}
          step={0.01}
          op={(v) => set({ groupDistance: v })}
        />
        <OpSlider
          label="Double-click emphasis"
          value={st.doubleClickBoost}
          min={1}
          max={1.6}
          step={0.01}
          format={(v) => `×${v.toFixed(2)}`}
          op={(v) => set({ doubleClickBoost: v })}
        />
        <Toggle
          label="Follow cursor within clusters"
          checked={st.followCursor}
          disabled={locked}
          onChange={(v) => apply([set({ followCursor: v })], 'Toggle follow cursor')}
        />
      </Section>
      <Section title={`Generated segments (${autos.length})`}>
        {autos.length === 0 ? (
          <Empty>No automatic segments.</Empty>
        ) : (
          <SegmentList ids={autos.map((a) => a.id)} />
        )}
      </Section>
    </div>
  );
}

function SegmentList({ ids }: { ids: string[] }) {
  const edit = useEdit();
  const selection = useStore(editor, (s) => s.selection);
  if (!edit) return null;
  return (
    <div className="flex flex-col gap-1">
      {edit.zoom.segments
        .filter((z) => ids.includes(z.id))
        .map((z) => (
          <button
            type="button"
            key={z.id}
            onClick={() => editor.setState({ selection: [{ kind: 'zoom', id: z.id }] })}
            className={`flex items-center justify-between rounded-md px-2 py-1 text-left text-xs ${selection.some((s) => s.id === z.id) ? 'bg-surface-3' : 'hover:bg-surface-2'} ${z.enabled ? '' : 'opacity-50'}`}
          >
            <span>
              {z.type} · {z.scale.toFixed(2)}×
            </span>
            <span className="font-mono text-fg-subtle">
              {formatTime(z.start, true)}–{formatTime(z.end, true)}
            </span>
          </button>
        ))}
    </div>
  );
}

export function ManualZoomPanel() {
  const edit = useEdit();
  const locked = useLocked();
  const drawMode = useStore(editor, (s) => s.drawMode);
  if (!edit) return null;
  const manual = edit.zoom.segments.filter((z) => z.origin !== 'auto');
  const autosOn = edit.zoom.segments.filter((z) => z.origin === 'auto' && z.enabled).length;
  return (
    <div>
      <Section title="Add zoom">
        <Button
          variant="primary"
          size="sm"
          disabled={locked}
          onClick={addZoomAtPlayhead}
          data-testid="add-manual-zoom"
        >
          <Plus className="h-3.5 w-3.5" /> Zoom at playhead (2 s)
        </Button>
        <Button
          size="sm"
          disabled={locked}
          onClick={() =>
            editor.setState({ drawMode: drawMode === 'focus-zoom' ? null : 'focus-zoom' })
          }
        >
          <Crosshair className="h-3.5 w-3.5" />{' '}
          {drawMode === 'focus-zoom' ? 'Cancel region' : 'Draw focus region on preview'}
        </Button>
        <p className="text-xs text-fg-subtle">
          Pause, move the playhead, then add a zoom. Manual zooms override overlapping automatic
          ones. Select a zoom to edit scale, target, easing and timing.
        </p>
      </Section>
      <Section title="Automatic zooms">
        <Button
          size="sm"
          disabled={locked || autosOn === 0}
          onClick={() =>
            apply(
              edit.zoom.segments
                .filter((z) => z.origin === 'auto' && z.enabled)
                .map((z) => ({ op: 'update_zoom' as const, id: z.id, patch: { enabled: false } })),
              'Temporarily disable automatic zooms',
            )
          }
        >
          Disable all automatic zooms ({autosOn})
        </Button>
      </Section>
      <Section title={`Manual & AI zooms (${manual.length})`}>
        {manual.length === 0 ? (
          <Empty>No manual zooms yet.</Empty>
        ) : (
          <SegmentList ids={manual.map((m) => m.id)} />
        )}
      </Section>
    </div>
  );
}

export { OpSlider };
