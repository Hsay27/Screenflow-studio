'use client';
import { outputDuration } from '@screenflow/edit-engine';

import {
  HardDriveDownload,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  Share2,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { estimateBytes, outputSize, type ExportPlan } from '@/lib/export/exporter';
import {
  cancelExport,
  openResultInTab,
  shareResult,
  describePlan,
  downloadResult,
  revealSaved,
  saveResultToMovies,
  exportStore,
  runExport,
  type ExportSettings,
} from '@/lib/export/controller';
import { editor, toast } from '@/lib/editor/state';
import {
  clientOs,
  fileManagerName,
  fileNameOf,
  shortenHome,
  videosFolderName,
} from '@/lib/platform';
import { useStore } from '@/lib/store';
import { Button, Section, Select, TextInput, formatTime } from '../../ui';
import { useEdit } from './common';

export function ExportPanel() {
  const edit = useEdit();
  const os = clientOs();
  const videosFolder = videosFolderName(os);
  const fileManager = fileManagerName(os);
  const project = useStore(editor, (s) => s.project);
  const state = useStore(exportStore, (s) => s);
  const [settings, setSettings] = useState<ExportSettings>({
    format: 'mp4',
    resolution: 'project',
    fps: 30,
    quality: 'high',
    fileName: '',
  });
  const [plan, setPlan] = useState<ExportPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);

  useEffect(() => {
    if (project && !settings.fileName)
      setSettings((s) => ({
        ...s,
        fileName: project.name.replace(/[^\w\s-]/g, '').trim() || 'export',
        fps: edit?.output.fps ?? 30,
      }));
  }, [project, edit, settings.fileName]);

  useEffect(() => {
    let alive = true;
    setPlanError(null);
    describePlan(settings)
      .then((p) => alive && setPlan(p))
      .catch((e: Error) => alive && (setPlan(null), setPlanError(e.message)));
    return () => {
      alive = false;
    };
  }, [settings, edit?.output.width, edit?.output.height]);

  if (!edit || !project) return null;
  const size = outputSize(edit, settings.resolution);
  const total = outputDuration(edit.clips);
  const est = estimateBytes(size.width, size.height, settings.fps, settings.quality, total);
  const canStream = typeof window !== 'undefined' && 'showSaveFilePicker' in window;

  const start = async (pick: boolean) => {
    try {
      await runExport(settings, pick);
    } catch (e) {
      toast('error', `Export failed: ${(e as Error).message}`);
    }
  };

  return (
    <div data-testid="export-panel">
      <Section title="Format">
        <Select
          label="Container"
          value={settings.format}
          onChange={(v) => setSettings({ ...settings, format: v })}
          options={[
            { value: 'mp4', label: 'MP4 (H.264 + AAC)' },
            { value: 'webm', label: 'WebM (VP9 + Opus)' },
          ]}
        />
        <Select
          label="Resolution"
          value={settings.resolution}
          onChange={(v) => setSettings({ ...settings, resolution: v })}
          options={[
            { value: 'project', label: `Project (${edit.output.width}×${edit.output.height})` },
            { value: '720p', label: '720p' },
            { value: '1080p', label: '1080p' },
            { value: '1440p', label: '1440p' },
            { value: '2160p', label: '4K (2160p)' },
          ]}
        />
        <Select
          label="Frame rate"
          value={String(settings.fps) as '30'}
          onChange={(v) => setSettings({ ...settings, fps: Number(v) as 30 })}
          options={['24', '25', '30', '60'].map((f) => ({ value: f as '30', label: `${f} fps` }))}
        />
        <Select
          label="Quality"
          value={settings.quality}
          onChange={(v) => setSettings({ ...settings, quality: v })}
          options={[
            { value: 'low', label: 'Low (small file)' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'very-high', label: 'Very high' },
          ]}
        />
        <TextInput
          label="File name"
          value={settings.fileName}
          onChange={(v) => setSettings({ ...settings, fileName: v })}
        />
      </Section>
      <Section title="Summary">
        <div className="text-xs text-fg-muted" data-testid="export-summary">
          {size.width}×{size.height} · {settings.fps} fps · {formatTime(total, true)} · ~
          {(est / 1e6).toFixed(0)} MB (estimate)
          {plan && (
            <div className="mt-1">
              Encoder: {plan.videoCodec.toUpperCase()}
              {plan.audioCodec ? ` + ${plan.audioCodec.toUpperCase()}` : ' (no audio)'} in{' '}
              {plan.container.toUpperCase()} — supported by this browser
            </div>
          )}
          {plan?.fallbackNote && <div className="mt-1 text-warn">{plan.fallbackNote}</div>}
          {planError && <div className="mt-1 text-rec">{planError}</div>}
        </div>
        {!state.running ? (
          <div className="flex flex-col gap-1.5">
            <Button
              variant="primary"
              disabled={!plan}
              onClick={() => void start(canStream)}
              data-testid="start-export"
            >
              <Download className="h-4 w-4" /> {canStream ? 'Export to file…' : 'Export'}
            </Button>
            {canStream && (
              <Button
                size="sm"
                variant="ghost"
                disabled={!plan}
                onClick={() => void start(false)}
                data-testid="start-export-memory"
              >
                Export in browser, download after
              </Button>
            )}
          </div>
        ) : (
          <div data-testid="export-progress">
            <div className="flex items-center justify-between text-xs text-fg-muted">
              <span className="flex items-center gap-1.5">
                <Loader2 className="h-3 w-3 animate-spin" />
                {state.progress?.phase === 'rendering'
                  ? `Rendering frame ${state.progress.frame}/${state.progress.totalFrames}`
                  : (state.progress?.phase ?? 'Starting')}
              </span>
              <span>
                {state.progress?.etaSec != null ? `~${Math.ceil(state.progress.etaSec)}s left` : ''}
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3">
              <div
                className="h-full bg-accent transition-all"
                style={{ width: `${Math.round((state.progress?.fraction ?? 0) * 100)}%` }}
              />
            </div>
            <Button size="sm" variant="danger" className="mt-2" onClick={cancelExport}>
              Cancel export
            </Button>
          </div>
        )}
        {state.error && <div className="text-xs text-rec">{state.error}</div>}
      </Section>
      {state.result && (
        <Section title="Result">
          <div className="text-xs text-fg-muted" data-testid="export-result">
            {state.result.fileName} · {(state.result.bytes / 1e6).toFixed(2)} MB ·{' '}
            {state.result.width}×{state.result.height} · {state.result.videoCodec}
            {state.result.audioCodec ? `/${state.result.audioCodec}` : ''} · {state.result.frames}{' '}
            frames in {(state.result.elapsedMs / 1000).toFixed(1)}s
          </div>
          {state.result.url && (
            <>
              <video
                src={state.result.url}
                controls
                preload="metadata"
                className="w-full rounded-md bg-black"
                data-testid="export-video"
                // Show a real frame as the thumbnail (frame 0 is black during a fade-in).
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (v.currentTime === 0 && Number.isFinite(v.duration))
                    v.currentTime = Math.min(1.5, v.duration / 2);
                }}
              />
              <div className="grid grid-cols-3 gap-1.5">
                <Button
                  size="sm"
                  onClick={openResultInTab}
                  data-testid="open-export"
                  title={`Preview in a new tab. To keep the file with its name, use “Save to ${videosFolder}” or Download.`}
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Open
                </Button>
                <Button
                  size="sm"
                  onClick={async () => {
                    const r = await shareResult();
                    if (r === 'unsupported')
                      toast(
                        'info',
                        `This browser can’t share files directly. Use Download (or the saved file) and share it from ${fileManager}, WhatsApp, Drive, etc.`,
                      );
                  }}
                  data-testid="share-export"
                >
                  <Share2 className="h-3.5 w-3.5" /> Share
                </Button>
                <Button size="sm" onClick={downloadResult} data-testid="download-export">
                  <Download className="h-3.5 w-3.5" /> Download
                </Button>
              </div>
              <Button
                size="sm"
                variant="primary"
                data-testid="save-to-movies"
                onClick={async () => {
                  try {
                    const p = await saveResultToMovies();
                    toast('info', `Saved as ${fileNameOf(p)}`);
                  } catch (e) {
                    toast('error', (e as Error).message);
                  }
                }}
              >
                <HardDriveDownload className="h-3.5 w-3.5" /> Save to {videosFolder} (real file
                name)
              </Button>
              {state.savedPath && (
                <div
                  className="flex items-center justify-between gap-2 rounded-md bg-surface-2 px-2 py-1.5 text-[11px]"
                  data-testid="saved-path"
                >
                  <span className="truncate" title={state.savedPath}>
                    ✓ {shortenHome(state.savedPath)}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void revealSaved(state.savedPath!)}
                  >
                    Show in {fileManager}
                  </Button>
                </div>
              )}
            </>
          )}
          {state.validating && (
            <div className="flex items-center gap-1.5 text-xs text-fg-muted">
              <Loader2 className="h-3 w-3 animate-spin" /> Validating output…
            </div>
          )}
          {state.validation && (
            <div
              className="flex flex-col gap-1"
              data-testid="export-validation"
              data-ok={state.validation.ok}
            >
              <div
                className={`text-xs font-semibold ${state.validation.ok ? 'text-ok' : 'text-warn'}`}
              >
                {state.validation.ok ? 'Validation passed' : 'Validation found problems'}
              </div>
              {state.validation.checks.map((c, i) => (
                <div key={i} className="flex gap-1.5 text-[11px]">
                  {c.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-ok" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-rec" />
                  )}
                  <span>
                    <span className="text-fg">{c.name}</span>{' '}
                    <span className="text-fg-subtle">— {c.detail}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </Section>
      )}
    </div>
  );
}
