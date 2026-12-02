import {
  ExternalLink,
  FolderOpen,
  Loader2,
  Mic,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useRecorder } from '../lib/store';
import { formatBytes, formatDuration } from '../lib/format';
import { Banner, Button, Panel } from './ui';

export function PreparingView({ label }: { label: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-fg-muted">
      <Loader2 className="h-6 w-6 animate-spin text-accent" />
      {label}
    </div>
  );
}

export function CountdownView() {
  const { countdown, cancelCountdown } = useRecorder();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-8">
      <div
        key={countdown}
        className="text-[96px] leading-none font-semibold tabular-nums text-fg"
        data-testid="countdown"
      >
        {countdown || '●'}
      </div>
      <Button variant="secondary" onClick={() => void cancelCountdown()}>
        Cancel
      </Button>
    </div>
  );
}

function MicMeter() {
  const controller = useRecorder((s) => s.controller);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const level = controller?.micLevel() ?? 0;
      if (bar.current) bar.current.style.width = `${Math.round(level * 100)}%`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [controller]);
  return (
    <div className="flex items-center gap-2" aria-label="Microphone level">
      <Mic className="h-3.5 w-3.5 text-fg-muted" />
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
        <div
          ref={bar}
          className="h-full rounded-full bg-ok transition-[width] duration-75"
          style={{ width: '0%' }}
        />
      </div>
    </div>
  );
}

/** Small live webcam preview (reuses the recording stream; no extra capture). */
function WebcamPreview() {
  const controller = useRecorder((s) => s.controller);
  const ref = useRef<HTMLVideoElement>(null);
  const stream = controller?.webcamStream ?? null;
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.srcObject = stream;
    if (stream) void v.play().catch(() => undefined);
    return () => {
      v.srcObject = null;
    };
  }, [stream]);
  if (!stream) return null;
  return (
    <video
      ref={ref}
      data-testid="webcam-preview"
      muted
      playsInline
      className="h-24 w-40 rounded-lg bg-black object-cover"
    />
  );
}

export function RecordingView() {
  const {
    state,
    controller,
    togglePause,
    stopRecording,
    warning,
    options,
    sources,
    selectedSourceId,
  } = useRecorder();
  const tracking =
    options.trackInput && sources.find((s) => s.id === selectedSourceId)?.kind === 'screen';
  const [elapsed, setElapsed] = useState(0);
  const [pending, setPending] = useState(0);
  const paused = state === 'paused';

  useEffect(() => {
    const t = setInterval(() => {
      if (!controller) return;
      const ms = controller.elapsedMs();
      setElapsed(ms);
      setPending(controller.pendingBytes());
      window.screenflow.setRecordingStatus(useRecorder.getState().state, ms);
    }, 250);
    return () => clearInterval(t);
  }, [controller]);

  // Stop safely when the disk is about to fill up.
  useEffect(() => {
    const t = setInterval(async () => {
      const storage = await window.screenflow.getStorage();
      if (storage.level === 'critical') {
        useRecorder.setState({
          warning: 'Disk space is critically low — recording was stopped and saved.',
        });
        void stopRecording('low-disk');
      }
    }, 10_000);
    return () => clearInterval(t);
  }, [stopRecording]);

  return (
    <div className="flex h-full flex-col justify-center gap-5 px-5">
      <Panel className="flex flex-col items-center gap-4 p-6">
        <div className="flex items-center gap-2 text-xs font-semibold tracking-widest uppercase">
          <span
            className={`h-2.5 w-2.5 rounded-full ${paused ? 'bg-warn' : 'animate-pulse bg-rec'}`}
          />
          <span className={paused ? 'text-warn' : 'text-rec'} data-testid="recording-state">
            {paused ? 'Paused' : 'Recording'}
          </span>
        </div>
        <div className="font-mono text-5xl font-medium tabular-nums" data-testid="timer">
          {formatDuration(elapsed)}
        </div>
        {options.microphoneId && (
          <div className="w-full">
            <MicMeter />
          </div>
        )}
        <WebcamPreview />
        <div className="flex w-full gap-2.5">
          <Button
            variant="secondary"
            className="h-11 flex-1"
            data-testid="pause-resume"
            onClick={togglePause}
          >
            {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            {paused ? 'Resume' : 'Pause'}
          </Button>
          <Button
            variant="danger"
            className="h-11 flex-1"
            data-testid="stop-recording"
            onClick={() => void stopRecording('user')}
          >
            <Square className="h-4 w-4 fill-current" /> Stop
          </Button>
        </div>
      </Panel>
      {pending > 8 * 1024 * 1024 && (
        <Banner tone="warn">Disk writes are falling behind ({formatBytes(pending)} queued).</Banner>
      )}
      {warning && <Banner tone="warn">{warning}</Banner>}
      <p className="text-center text-[11px] text-fg-subtle" data-testid="recording-note">
        Saving continuously to disk.
        {tracking ? ' Cursor & clicks are tracked while recording (never keyboard).' : ''}
      </p>
    </div>
  );
}

export function CompletedView() {
  const { completed, openPicker, backToIdle, warning } = useRecorder();
  if (!completed) return null;
  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto px-5 pb-6">
      <div className="text-sm font-semibold text-ok">Recording saved</div>
      {warning && <Banner tone="warn">{warning}</Banner>}
      <Panel className="overflow-hidden">
        {completed.screenUrl && (
          <video
            data-testid="result-video"
            src={completed.screenUrl}
            controls
            className="aspect-video w-full bg-black"
            preload="metadata"
          />
        )}
        <div className="flex flex-col gap-1 p-3 text-xs text-fg-muted">
          <div className="truncate text-sm font-medium text-fg">{completed.name}</div>
          <div data-testid="result-meta">
            {formatDuration(completed.durationMs)} · {completed.width}×{completed.height} ·{' '}
            {formatBytes(completed.totalBytes)} · tracks: {completed.tracks.join(', ')}
          </div>
        </div>
      </Panel>
      <div className="grid grid-cols-2 gap-2.5">
        <Button
          variant="secondary"
          onClick={() => void window.screenflow.revealProject(completed.projectId)}
        >
          <FolderOpen className="h-4 w-4" /> Show in folder
        </Button>
        <Button
          variant="primary"
          data-testid="open-editor"
          onClick={() => void window.screenflow.openInEditor(completed.projectId)}
        >
          <ExternalLink className="h-4 w-4" /> Open in Web Editor
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <Button variant="ghost" onClick={backToIdle}>
          Done
        </Button>
        <Button variant="record" data-testid="record-again" onClick={() => void openPicker()}>
          <RotateCcw className="h-4 w-4" /> Record again
        </Button>
      </div>
    </div>
  );
}

export function ErrorView() {
  const { error, backToIdle, openPicker } = useRecorder();
  return (
    <div className="flex h-full flex-col justify-center gap-4 px-5">
      <Panel className="flex flex-col gap-3 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-rec">
          <ShieldAlert className="h-4 w-4" /> {error?.title ?? 'Error'}
        </div>
        <p className="text-sm leading-relaxed text-fg-muted" data-testid="error-message">
          {error?.message}
        </p>
        {error?.fix && (
          <div className="rounded-lg bg-surface-2 p-3 text-xs leading-relaxed text-fg-muted">
            {error.fix === 'screen'
              ? 'macOS: System Settings → Privacy & Security → Screen Recording → enable ScreenFlow Studio (or “Electron” when running from source), then quit and reopen the app. Windows does not require this permission.'
              : error.fix === 'camera'
                ? 'macOS: System Settings → Privacy & Security → Camera. Windows: Settings → Privacy & security → Camera → allow desktop apps.'
                : 'macOS: System Settings → Privacy & Security → Microphone. Windows: Settings → Privacy & security → Microphone → allow desktop apps.'}
            <div className="mt-2">
              <Button
                variant="secondary"
                className="px-2.5 py-1 text-xs"
                onClick={() => void window.screenflow.openPermissionSettings(error.fix!)}
              >
                Open settings
              </Button>
            </div>
          </div>
        )}
      </Panel>
      <div className="grid grid-cols-2 gap-2.5">
        <Button variant="ghost" onClick={backToIdle}>
          Home
        </Button>
        <Button variant="primary" onClick={() => void openPicker()}>
          Try again
        </Button>
      </div>
    </div>
  );
}
