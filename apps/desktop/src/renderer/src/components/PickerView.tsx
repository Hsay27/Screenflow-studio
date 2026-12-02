import { AppWindow, ArrowLeft, Monitor, RefreshCw, ShieldAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRecorder } from '../lib/store';
import { formatBytes, prettyAccelerator } from '../lib/format';
import { Banner, Button, Label, Select, Toggle } from './ui';

export function PickerView() {
  const {
    sources,
    sourcesLoading,
    selectedSourceId,
    selectSource,
    refreshSources,
    refreshMicrophones,
    microphones,
    cameras,
    enableClickTracking,
    refreshPermissions,
    options,
    setOptions,
    startRecording,
    backToIdleFromPicker,
    permissions,
    storage,
    settings,
    warning,
  } = useRecorderPicker();
  const [tab, setTab] = useState<'screen' | 'window'>('screen');

  // Thumbnails are static snapshots; refresh them periodically while picking.
  useEffect(() => {
    const t = setInterval(() => void refreshSources(), 5000);
    const onDevice = () => void refreshMicrophones();
    navigator.mediaDevices.addEventListener('devicechange', onDevice);
    return () => {
      clearInterval(t);
      navigator.mediaDevices.removeEventListener('devicechange', onDevice);
    };
  }, [refreshSources, refreshMicrophones]);

  const visible = sources.filter((s) => s.kind === tab);
  const selected = sources.find((s) => s.id === selectedSourceId);
  const screenDenied =
    permissions?.platform === 'darwin' &&
    (permissions.screen === 'denied' || permissions.screen === 'restricted');
  const critical = storage?.level === 'critical';
  const micNeedsLabels = microphones.length > 0 && microphones.every((m) => !m.label);
  const isWindow = selected?.kind === 'window';
  const accessibility = permissions?.accessibility ?? 'unknown';
  const clicksBlocked = permissions?.platform === 'darwin' && accessibility !== 'granted';

  // Pick up an Accessibility grant made in System Settings while the picker is open.
  useEffect(() => {
    const onFocus = () => void refreshPermissions();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshPermissions]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-5 pb-3">
        <Button
          variant="ghost"
          className="px-2 py-1.5"
          aria-label="Back"
          onClick={backToIdleFromPicker}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="flex rounded-lg border border-border bg-surface p-0.5 text-xs">
          {(['screen', 'window'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition ${tab === k ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:text-fg'}`}
            >
              {k === 'screen' ? (
                <Monitor className="h-3.5 w-3.5" />
              ) : (
                <AppWindow className="h-3.5 w-3.5" />
              )}
              {k === 'screen' ? 'Displays' : 'Windows'}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        <Button
          variant="ghost"
          className="px-2 py-1.5"
          aria-label="Refresh sources"
          onClick={() => void refreshSources()}
        >
          <RefreshCw className={`h-4 w-4 ${sourcesLoading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5">
        {screenDenied && (
          <div className="mb-3">
            <Banner tone="error">
              <ShieldAlert className="mr-1 inline h-3.5 w-3.5" />
              Screen Recording permission is off. Enable ScreenFlow Studio (or “Electron” in
              development) in System Settings → Privacy &amp; Security → Screen Recording, then quit
              and reopen the app.
              <div className="mt-2">
                <Button
                  variant="secondary"
                  className="px-2.5 py-1 text-xs"
                  onClick={() => void window.screenflow.openPermissionSettings('screen')}
                >
                  Open System Settings
                </Button>
              </div>
            </Banner>
          </div>
        )}
        {warning && (
          <div className="mb-3">
            <Banner tone="warn">{warning}</Banner>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5" data-testid="source-grid">
          {visible.map((s) => (
            <button
              key={s.id}
              type="button"
              data-testid="source-card"
              data-kind={s.kind}
              onClick={() => void selectSource(s.id)}
              className={`group overflow-hidden rounded-xl border text-left transition ${s.id === selectedSourceId ? 'border-accent ring-2 ring-accent/30' : 'border-border hover:border-border-strong'}`}
            >
              <div className="flex aspect-video items-center justify-center bg-surface-3">
                {s.thumbnailDataUrl ? (
                  <img src={s.thumbnailDataUrl} alt="" className="h-full w-full object-contain" />
                ) : (
                  <Monitor className="h-5 w-5 text-fg-subtle" />
                )}
              </div>
              <div className="truncate bg-surface px-2 py-1.5 text-[11px] text-fg-muted group-hover:text-fg">
                {s.name}
              </div>
            </button>
          ))}
          {visible.length === 0 && !sourcesLoading && (
            <div className="col-span-2 rounded-xl border border-dashed border-border p-6 text-center text-xs text-fg-subtle">
              No {tab === 'screen' ? 'displays' : 'windows'} available.
            </div>
          )}
        </div>
        {isWindow && (
          <p className="mt-2 text-[11px] text-fg-subtle">
            Window captures record fine, but cursor tracking and automatic zoom are only available
            for full-display captures. Manual zoom still works in the editor.
          </p>
        )}
      </div>

      <div className="mt-3 flex flex-col gap-3 border-t border-border bg-surface/60 px-5 pt-4 pb-5">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Resolution</Label>
            <Select
              ariaLabel="Resolution"
              value={options.resolution}
              onChange={(resolution) => setOptions({ resolution })}
              options={[
                { value: '1080p', label: 'Up to 1080p' },
                { value: '720p', label: 'Up to 720p' },
                { value: 'native', label: 'Native (largest)' },
              ]}
            />
          </div>
          <div>
            <Label>Frame rate</Label>
            <Select
              ariaLabel="Frame rate"
              value={String(options.frameRate) as '30' | '60'}
              onChange={(v) => setOptions({ frameRate: v === '60' ? 60 : 30 })}
              options={[
                { value: '30', label: '30 fps' },
                { value: '60', label: '60 fps (if supported)' },
              ]}
            />
          </div>
        </div>
        <div>
          <Label>Microphone</Label>
          <Select
            ariaLabel="Microphone"
            value={options.microphoneId ?? ''}
            onChange={(v) => setOptions({ microphoneId: v || null })}
            options={[
              { value: '', label: 'No microphone' },
              ...microphones.map((m, i) => ({
                value: m.deviceId,
                label: m.label || `Microphone ${i + 1}`,
              })),
            ]}
          />
          {micNeedsLabels && (
            <p className="mt-1 text-[11px] text-fg-subtle">
              Device names appear after microphone access is granted.
            </p>
          )}
        </div>
        <div>
          <Label>Camera</Label>
          <Select
            ariaLabel="Camera"
            value={options.cameraId ?? ''}
            onChange={(v) => setOptions({ cameraId: v || null })}
            options={[
              { value: '', label: 'No camera' },
              ...cameras.map((c, i) => ({
                value: c.deviceId,
                label: c.label || `Camera ${i + 1}`,
              })),
            ]}
          />
        </div>
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface-2/50 p-3">
          <Toggle
            label="Record system audio"
            testId="toggle-system-audio"
            checked={options.systemAudio}
            onChange={(systemAudio) => setOptions({ systemAudio })}
          />
          <Toggle
            label="Track cursor & clicks"
            testId="toggle-track-input"
            checked={options.trackInput && !isWindow}
            disabled={isWindow}
            onChange={(trackInput) => setOptions({ trackInput })}
          />
          <p className="text-[11px] leading-relaxed text-fg-subtle" data-testid="tracking-status">
            {isWindow
              ? 'Not available for window captures — manual zoom still works in the editor.'
              : !options.trackInput
                ? 'Off — no cursor or click data will be saved. Manual zoom still works.'
                : clicksBlocked
                  ? 'Cursor movement will be recorded. Click tracking needs Accessibility permission; without it, manual zoom still works.'
                  : 'Cursor position and mouse clicks are saved for auto-zoom. Keyboard input is never recorded.'}
          </p>
          {!isWindow && options.trackInput && clicksBlocked && (
            <div className="flex gap-2">
              <Button
                variant="secondary"
                className="px-2.5 py-1 text-xs"
                data-testid="enable-click-tracking"
                onClick={() => void enableClickTracking()}
              >
                Enable click tracking
              </Button>
              <Button
                variant="ghost"
                className="px-2.5 py-1 text-xs"
                onClick={() => void window.screenflow.openPermissionSettings('accessibility')}
              >
                Open settings
              </Button>
            </div>
          )}
        </div>

        <Button
          variant="record"
          data-testid="start-recording"
          className="h-11 w-full text-[15px]"
          disabled={!selected || critical}
          onClick={() => void startRecording()}
        >
          <span className="h-2.5 w-2.5 rounded-full bg-white" /> Start recording
        </Button>
        <div className="flex justify-between text-[11px] text-fg-subtle">
          <span>
            {settings
              ? `${prettyAccelerator(settings.shortcuts.toggleRecording, permissions?.platform ?? '')} start/stop · ${prettyAccelerator(settings.shortcuts.togglePause, permissions?.platform ?? '')} pause`
              : ''}
          </span>
          <span>{storage?.freeBytes != null ? `${formatBytes(storage.freeBytes)} free` : ''}</span>
        </div>
      </div>
    </div>
  );
}

function useRecorderPicker() {
  const s = useRecorder();
  return {
    ...s,
    backToIdleFromPicker: () => {
      if (s.transition('idle')) void s.refreshHome();
    },
  };
}
