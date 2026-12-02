'use client';

import {
  Check,
  Grid3x3,
  Maximize,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Sparkles,
  StepBack,
  StepForward,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { outputToSource } from '@screenflow/edit-engine';
import { computeLayout, screenViewport, visibleRect, webcamRect } from '@screenflow/video-engine';
import { playback } from '@/lib/editor/playback';
import {
  apply,
  displayed,
  editor,
  endGesture,
  previewGesture,
  rejectProposal,
} from '@/lib/editor/state';
import { approveProposal } from '@/lib/ai/agent';
import { claudeBridge } from '@/lib/agent-bridge/status';
import { useStore } from '@/lib/store';
import { Button, formatTime } from '../ui';

const QUALITY = { full: 1, half: 0.5, quarter: 0.25 } as const;

type Drag =
  | { kind: 'text'; id: string; dx: number; dy: number }
  | { kind: 'webcam'; dx: number; dy: number }
  | { kind: 'region'; mode: 'focus-zoom' | 'blur'; x0: number; y0: number; x1: number; y1: number };

export function Preview() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 800, h: 450 });
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [drag, setDrag] = useState<Drag | null>(null);
  const output = useStore(editor, (s) => displayed(s).edit?.output);
  const quality = useStore(editor, (s) => s.previewQuality);
  const playing = useStore(editor, (s) => s.playing);
  const playhead = useStore(editor, (s) => s.playhead);
  const duration = useStore(editor, (s) => displayed(s).model?.outputDurationMs ?? 0);
  const showSafe = useStore(editor, (s) => s.showSafeArea);
  const drawMode = useStore(editor, (s) => s.drawMode);
  const proposal = useStore(editor, (s) => s.proposal);
  const aiLive = useStore(editor, (s) => !!s.aiDraft && !s.proposal);
  const agentLine = useStore(claudeBridge, (b) => b.lastSummary);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const ow = output?.width ?? 1920;
  const oh = output?.height ?? 1080;
  const fit = Math.min((box.w - 32) / ow, (box.h - 32) / oh);
  const scale = zoom === 'fit' ? fit : zoom;
  const cssW = Math.max(1, ow * scale);
  const cssH = Math.max(1, oh * scale);
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const pxW = Math.max(16, Math.round(Math.min(ow * QUALITY[quality], cssW * dpr)));
  const pxH = Math.max(16, Math.round((pxW * oh) / ow));

  useEffect(() => {
    const attach = () => {
      playback.get()?.attach(canvasRef.current);
      playback.get()?.invalidate();
    };
    attach();
    return playback.subscribe(attach);
  }, [pxW, pxH]);

  /** Event → normalized output coords (0..1). */
  const norm = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };

  /** Output-normalized point → screen-recording-normalized point at the current zoom. */
  const toScreen = (p: { x: number; y: number }) => {
    const s = editor.getState();
    const { model } = displayed(s);
    if (!model || !s.edit) return null;
    const v = playback.get()?.screen;
    const layout = computeLayout(ow, oh, v?.videoWidth || 16, v?.videoHeight || 9, s.edit);
    const src = outputToSource(s.playhead, s.edit.clips)?.source ?? 0;
    // Same camera + framing as the compositor (incl. cover-mode pans).
    const vp = model
      ? visibleRect(screenViewport(model, src, layout))
      : { x: 0, y: 0, width: 1, height: 1 };
    const cx = (p.x * ow - layout.content.x) / layout.content.w;
    const cy = (p.y * oh - layout.content.y) / layout.content.h;
    return { x: vp.x + cx * vp.width, y: vp.y + cy * vp.height };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const s = editor.getState();
    if (!s.edit || proposal || s.aiDraft) return;
    const p = norm(e);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    if (drawMode) {
      setDrag({ kind: 'region', mode: drawMode, x0: p.x, y0: p.y, x1: p.x, y1: p.y });
      return;
    }
    const src = outputToSource(s.playhead, s.edit.clips)?.source ?? 0;
    // Hit-test texts (topmost first).
    const hit = [...s.edit.texts]
      .reverse()
      .find(
        (t) =>
          src >= t.start && src < t.end && Math.abs(t.x - p.x) < 0.15 && Math.abs(t.y - p.y) < 0.06,
      );
    if (hit) {
      editor.setState({ selection: [{ kind: 'text', id: hit.id }] });
      setDrag({ kind: 'text', id: hit.id, dx: p.x - hit.x, dy: p.y - hit.y });
      return;
    }
    const v = playback.get()?.webcam;
    if (v && s.edit.webcam.enabled) {
      const r = webcamRect(ow, oh, s.edit, v.videoWidth, v.videoHeight);
      if (p.x * ow >= r.x && p.x * ow <= r.x + r.w && p.y * oh >= r.y && p.y * oh <= r.y + r.h) {
        setDrag({ kind: 'webcam', dx: p.x - s.edit.webcam.x, dy: p.y - s.edit.webcam.y });
        editor.setState({ tool: 'camera' });
      }
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const p = norm(e);
    const c = (v: number) => Math.min(1, Math.max(0, v));
    if (drag.kind === 'text')
      previewGesture([
        { op: 'update_text', id: drag.id, patch: { x: c(p.x - drag.dx), y: c(p.y - drag.dy) } },
      ]);
    else if (drag.kind === 'webcam')
      previewGesture([{ op: 'set_webcam', webcam: { x: c(p.x - drag.dx), y: c(p.y - drag.dy) } }]);
    else setDrag({ ...drag, x1: p.x, y1: p.y });
  };

  const onPointerUp = () => {
    if (!drag) return;
    if (drag.kind === 'text') endGesture('Move text');
    else if (drag.kind === 'webcam') endGesture('Move webcam');
    else {
      const a = toScreen({ x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1) });
      const b = toScreen({ x: Math.max(drag.x0, drag.x1), y: Math.max(drag.y0, drag.y1) });
      const s = editor.getState();
      if (a && b && s.edit && s.model) {
        const c = (v: number) => Math.min(1, Math.max(0, v));
        const region = { x: c(a.x), y: c(a.y), w: c(b.x) - c(a.x), h: c(b.y) - c(a.y) };
        const src = outputToSource(s.playhead, s.edit.clips)?.source ?? 0;
        const end = Math.min(s.model.durationMs, src + 2500);
        if (region.w > 0.01 && region.h > 0.01 && end - src > 200) {
          if (drag.mode === 'focus-zoom') {
            apply(
              [
                {
                  op: 'add_zoom',
                  zoom: {
                    start: src,
                    end,
                    type: 'focus',
                    region,
                    x: region.x + region.w / 2,
                    y: region.y + region.h / 2,
                    scale: 3,
                  },
                },
              ],
              'Add focus zoom',
            );
          } else {
            apply([{ op: 'add_blur', blur: { start: src, end, ...region } }], 'Add blur region');
          }
        }
      }
      editor.setState({ drawMode: null });
    }
    setDrag(null);
  };

  const frame = 1000 / (output?.fps ?? 30);
  const step = (ms: number) => {
    playback.get()?.pause();
    editor.setState({ playhead: Math.min(duration, Math.max(0, editor.getState().playhead + ms)) });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas">
      {proposal && (
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-accent/40 bg-accent/10 px-4 py-2 text-xs"
          data-testid="proposal-banner"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <span className="font-medium text-fg">
              {proposal.ops.length} proposed change{proposal.ops.length === 1 ? '' : 's'}
            </span>
            <span className="ml-2 text-fg-muted">{proposal.summary}</span>
            <span className="ml-2 text-fg-subtle">Previewing — nothing is applied yet.</span>
          </div>
          <Button
            variant="primary"
            size="sm"
            onClick={approveProposal}
            data-testid="proposal-bar-apply"
          >
            <Check className="h-3.5 w-3.5" /> Apply all
          </Button>
          <Button size="sm" onClick={rejectProposal} data-testid="proposal-bar-reject">
            <X className="h-3.5 w-3.5" /> Reject
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => editor.setState({ aiOpen: true })}
            title="See every change in the AI panel"
          >
            Details
          </Button>
        </div>
      )}
      {aiLive && (
        <div
          className="flex items-center gap-2 border-b border-accent/40 bg-accent/10 px-4 py-1.5 text-xs text-accent"
          data-testid="ai-live-banner"
        >
          <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent" />
          <span className="shrink-0">
            Claude is editing — changes show here live. Nothing is applied until you approve.
          </span>
          {agentLine && <span className="min-w-0 truncate text-fg-muted">· {agentLine}</span>}
        </div>
      )}
      <div
        ref={wrapRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto"
        data-testid="preview"
      >
        <div className="relative shrink-0" style={{ width: cssW, height: cssH }}>
          <canvas
            ref={canvasRef}
            width={pxW}
            height={pxH}
            data-testid="preview-canvas"
            style={{ width: cssW, height: cssH, cursor: drawMode ? 'crosshair' : 'default' }}
            className="rounded-sm shadow-2xl"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          />
          {showSafe && (
            <div className="pointer-events-none absolute inset-0">
              <div
                className="absolute border border-dashed border-white/40"
                style={{ inset: '5%' }}
              />
              <div
                className="absolute border border-dashed border-white/25"
                style={{ inset: '10%' }}
              />
              {oh > ow && (
                // Reels / TikTok / Shorts: caption + buttons cover these areas.
                <>
                  <div
                    className="absolute inset-x-0 bottom-0 flex items-start justify-center bg-red-500/15 pt-1 text-[10px] text-white/80"
                    style={{ height: '20%' }}
                    data-testid="safe-zone-bottom"
                  >
                    App UI (caption, audio)
                  </div>
                  <div
                    className="absolute right-0 flex items-center justify-center bg-red-500/15 text-[10px] text-white/80 [writing-mode:vertical-rl]"
                    style={{ top: '45%', bottom: '20%', width: '13%' }}
                  >
                    Buttons
                  </div>
                </>
              )}
            </div>
          )}
          {drag?.kind === 'region' && (
            <div
              className={`pointer-events-none absolute border-2 ${drag.mode === 'blur' ? 'border-warn bg-warn/10' : 'border-accent bg-accent/10'}`}
              style={{
                left: `${Math.min(drag.x0, drag.x1) * 100}%`,
                top: `${Math.min(drag.y0, drag.y1) * 100}%`,
                width: `${Math.abs(drag.x1 - drag.x0) * 100}%`,
                height: `${Math.abs(drag.y1 - drag.y0) * 100}%`,
              }}
            />
          )}
        </div>
        {drawMode && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 rounded-full bg-surface-2 px-3 py-1 text-xs text-fg shadow">
            Drag on the preview to draw a {drawMode === 'blur' ? 'blur region' : 'focus region'} ·
            Esc to cancel
          </div>
        )}
      </div>
      <div className="flex h-11 shrink-0 items-center gap-1 border-t border-border bg-surface px-3">
        <Button variant="ghost" size="sm" aria-label="Go to start" onClick={() => step(-Infinity)}>
          <SkipBack className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="sm" aria-label="Previous frame" onClick={() => step(-frame)}>
          <StepBack className="h-4 w-4" />
        </Button>
        <Button
          variant="primary"
          size="sm"
          aria-label={playing ? 'Pause' : 'Play'}
          data-testid="play"
          onClick={() => playback.get()?.toggle()}
        >
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </Button>
        <Button variant="ghost" size="sm" aria-label="Next frame" onClick={() => step(frame)}>
          <StepForward className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="sm" aria-label="Go to end" onClick={() => step(Infinity)}>
          <SkipForward className="h-4 w-4" />
        </Button>
        <span className="ml-2 font-mono text-xs text-fg-muted" data-testid="time">
          {formatTime(playhead, true)} / {formatTime(duration, true)}
        </span>
        <div className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          aria-label="Safe area guides"
          onClick={() => editor.setState({ showSafeArea: !showSafe })}
        >
          <Grid3x3 className={`h-4 w-4 ${showSafe ? 'text-accent' : ''}`} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Zoom out preview"
          onClick={() => setZoom(Math.max(0.1, (zoom === 'fit' ? fit : zoom) / 1.25))}
        >
          <ZoomOut className="h-4 w-4" />
        </Button>
        <button
          type="button"
          className="w-12 text-center font-mono text-[11px] text-fg-muted"
          onClick={() => setZoom('fit')}
        >
          {zoom === 'fit' ? 'Fit' : `${Math.round(scale * 100)}%`}
        </button>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Zoom in preview"
          onClick={() => setZoom(Math.min(4, (zoom === 'fit' ? fit : zoom) * 1.25))}
        >
          <ZoomIn className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Fullscreen"
          onClick={() => void wrapRef.current?.requestFullscreen()}
        >
          <Maximize className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
