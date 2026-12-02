'use client';
import { hasEmbeddedAudio } from '@screenflow/project-format';

import { Magnet, Minus, Plus, Scissors, Trash2, ZoomIn } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  clipOutLen,
  clipPositions,
  outputDuration,
  outputToSource,
  sourceRangeToOutput,
  sourceToOutput,
  type EditOperation,
} from '@screenflow/edit-engine';
import type { ProjectEdit } from '@screenflow/project-format';
import { analyzeAudio, type AudioAnalysis } from '@/lib/analysis/media-analysis';
import { playback } from '@/lib/editor/playback';
import {
  displayed,
  editor,
  endGesture,
  previewGesture,
  type Selection,
  type SelectionKind,
  type ToolId,
} from '@/lib/editor/state';
import { getMediaFile } from '@/lib/storage/projects';
import { useStore } from '@/lib/store';
import { Button, formatTime } from '../ui';
import { addZoomAtPlayhead, deleteSelection, splitAtPlayhead } from './actions';

const GUTTER = 92;
const ROW = 30;

type DragMode = 'move' | 'start' | 'end';
interface DragState {
  kind: SelectionKind;
  id: string;
  mode: DragMode;
  startX: number;
  /** Source range at drag start. */
  s0: number;
  e0: number;
  /** Output position of the item start at drag start. */
  o0: number;
}

const COLORS: Record<string, string> = {
  auto: 'bg-[#7c6cf0]/70 border-[#a99ff7]',
  manual: 'bg-[#3b82f6]/70 border-[#93c5fd]',
  ai: 'bg-[#db2777]/70 border-[#f9a8d4]',
  text: 'bg-[#0d9488]/70 border-[#5eead4]',
  caption: 'bg-[#ca8a04]/70 border-[#fde047]',
  blur: 'bg-[#ea580c]/60 border-[#fdba74]',
};

function useWaveform(file: string | undefined): AudioAnalysis | null {
  const project = useStore(editor, (s) => s.project);
  const [a, setA] = useState<AudioAnalysis | null>(null);
  useEffect(() => {
    if (!project || !file) return;
    const ctrl = new AbortController();
    void (async () => {
      const f = await getMediaFile(project, file);
      if (f) setA(await analyzeAudio(f, 40, ctrl.signal).catch(() => null));
    })();
    return () => ctrl.abort();
  }, [project, file]);
  return a;
}

function Waveform({
  analysis,
  edit,
  pxPerSec,
  offsetMs,
  scrollLeft,
  viewW,
  color,
}: {
  analysis: AudioAnalysis | null;
  edit: ProjectEdit;
  pxPerSec: number;
  offsetMs: number;
  scrollLeft: number;
  viewW: number;
  color: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.max(1, Math.floor(viewW * dpr));
    c.height = Math.floor(ROW * dpr);
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    if (!analysis) return;
    ctx.fillStyle = color;
    const mid = c.height / 2;
    for (let x = 0; x < c.width; x++) {
      const outT = ((scrollLeft + x / dpr) / pxPerSec) * 1000;
      const pos = outputToSource(outT, edit.clips);
      if (!pos) continue;
      const b = Math.floor((pos.source - offsetMs) / analysis.bucketMs);
      const v = b >= 0 && b < analysis.peaks.length ? analysis.peaks[b]! : 0;
      const h = Math.max(1, Math.min(1, v * 1.4) * (c.height - 4));
      ctx.fillRect(x, mid - h / 2, 1, h);
    }
  }, [analysis, edit.clips, pxPerSec, offsetMs, scrollLeft, viewW, color]);
  return (
    <canvas
      ref={ref}
      className="pointer-events-none absolute top-0"
      style={{ left: scrollLeft, width: viewW, height: ROW }}
    />
  );
}

export function Timeline() {
  const edit = useStore(editor, (s) => displayed(s).edit);
  const project = useStore(editor, (s) => s.project);
  const pxPerSec = useStore(editor, (s) => s.pxPerSec);
  const playhead = useStore(editor, (s) => s.playhead);
  const selection = useStore(editor, (s) => s.selection);
  const locked = useStore(editor, (s) => !!s.proposal);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [snap, setSnap] = useState(true);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewW, setViewW] = useState(1000);

  const tracks = project?.manifest.tracks ?? [];
  const micTrack = tracks.find((t) => t.kind === 'microphone');
  const sysTrack = tracks.find((t) => t.kind === 'system-audio');
  const screenOffset = tracks.find((t) => t.kind === 'screen')?.offsetMs ?? 0;
  const micWave = useWaveform(micTrack?.file);
  const sysWave = useWaveform(sysTrack?.file);
  const hasWebcam = tracks.some((t) => t.kind === 'webcam');

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth - GUTTER));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const total = useMemo(() => (edit ? outputDuration(edit.clips) : 0), [edit]);
  const width = Math.max(viewW, (total / 1000) * pxPerSec + 40);
  const xOf = (ms: number) => (ms / 1000) * pxPerSec;

  const clicks = useMemo(() => {
    if (!edit || !project?.events) return [];
    return project.events.clicks
      .filter((c) => c.phase === 'down')
      .map((c) => ({ t: sourceToOutput(c.t, edit.clips), dbl: c.clickCount > 1 }))
      .filter((c): c is { t: number; dbl: boolean } => c.t !== null);
  }, [edit, project]);

  const snapPoints = useMemo(() => {
    if (!edit) return [];
    const pts = [
      0,
      total,
      playhead,
      ...clips(edit).flatMap((c) => [c.o, c.o + c.len]),
      ...clicks.map((c) => c.t),
    ];
    for (const z of edit.zoom.segments)
      for (const r of sourceRangeToOutput(z.start, z.end, edit.clips)) pts.push(r.start, r.end);
    return pts;
  }, [edit, total, playhead, clicks]);

  const snapOut = (ms: number, exclude?: number) => {
    if (!snap) return ms;
    const tol = (8 / pxPerSec) * 1000;
    let best = ms;
    let bestD = tol;
    for (const p of snapPoints) {
      if (exclude !== undefined && Math.abs(p - exclude) < 0.5) continue;
      const d = Math.abs(p - ms);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  };

  if (!edit || !project) return null;

  const seekFromEvent = (clientX: number) => {
    const el = scrollRef.current!;
    const r = el.getBoundingClientRect();
    const x = clientX - r.left - GUTTER + el.scrollLeft;
    playback.get()?.pause();
    editor.setState({ playhead: Math.max(0, Math.min(total, (x / pxPerSec) * 1000)) });
  };

  const select = (sel: Selection, additive: boolean) => {
    const cur = editor.getState().selection;
    if (additive) {
      const exists = cur.some((c) => c.kind === sel.kind && c.id === sel.id);
      editor.setState({
        selection: exists
          ? cur.filter((c) => !(c.kind === sel.kind && c.id === sel.id))
          : [...cur, sel],
      });
    } else editor.setState({ selection: [sel] });
  };

  const isSel = (kind: SelectionKind, id: string) =>
    selection.some((s) => s.kind === kind && s.id === id);

  const beginDrag = (
    e: React.PointerEvent,
    kind: SelectionKind,
    id: string,
    mode: DragMode,
    s0: number,
    e0: number,
    o0: number,
  ) => {
    if (locked) return;
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    select({ kind, id }, e.shiftKey);
    setDrag({ kind, id, mode, startX: e.clientX, s0, e0, o0 });
  };

  const opFor = (d: DragState, dxMs: number): EditOperation | null => {
    const cur = editor.getState();
    const base = cur.gesture?.before ?? cur.edit!;
    const durationMs = project.durationMs;
    if (d.kind === 'clip') {
      // Trim handles change the clip's source bounds.
      if (d.mode === 'start')
        return {
          op: 'set_clip_bounds',
          clipId: d.id,
          start: Math.max(0, Math.min(d.e0 - 100, d.s0 + dxMs)),
        };
      if (d.mode === 'end')
        return {
          op: 'set_clip_bounds',
          clipId: d.id,
          end: Math.min(durationMs, Math.max(d.s0 + 100, d.e0 + dxMs)),
        };
      return null;
    }
    const len = d.e0 - d.s0;
    let start = d.s0;
    let end = d.e0;
    if (d.mode === 'move') {
      const o = snapOut(d.o0 + dxMs, d.o0);
      start = Math.max(0, outputToSource(Math.max(0, o), base.clips)?.source ?? d.s0);
      end = Math.min(durationMs, start + len);
      start = end - len;
    } else if (d.mode === 'start') {
      const o = snapOut(d.o0 + dxMs, d.o0);
      start = Math.min(
        d.e0 - 100,
        Math.max(0, outputToSource(Math.max(0, o), base.clips)?.source ?? d.s0),
      );
    } else {
      const oEnd = snapOut((sourceToOutput(d.e0, base.clips) ?? d.o0 + len) + dxMs);
      end = Math.max(
        d.s0 + 100,
        Math.min(durationMs, outputToSource(oEnd, base.clips)?.source ?? d.e0),
      );
    }
    const patch = { start: Math.round(start), end: Math.round(end) };
    if (d.kind === 'zoom') return { op: 'update_zoom', id: d.id, patch };
    if (d.kind === 'text') return { op: 'update_text', id: d.id, patch };
    if (d.kind === 'caption') return { op: 'update_caption', id: d.id, patch };
    return { op: 'update_blur', id: d.id, patch };
  };

  const onMove = (e: React.PointerEvent) => {
    if (scrubbing) return seekFromEvent(e.clientX);
    if (!drag) return;
    const dxMs = ((e.clientX - drag.startX) / pxPerSec) * 1000;
    const op = opFor(drag, dxMs);
    if (op) previewGesture([op]);
  };

  const onUp = () => {
    if (drag) endGesture(`${drag.mode === 'move' ? 'Move' : 'Resize'} ${drag.kind}`);
    setDrag(null);
    setScrubbing(false);
  };

  const block = (
    kind: SelectionKind,
    id: string,
    s0: number,
    e0: number,
    color: string,
    label: string,
    disabled = false,
  ) =>
    sourceRangeToOutput(s0, e0, edit.clips).map((r, i) => (
      <div
        key={`${id}-${i}`}
        data-testid={`tl-${kind}`}
        data-id={id}
        className={`absolute top-1 bottom-1 cursor-grab overflow-hidden rounded-md border text-[10px] leading-[20px] text-white select-none ${color} ${isSel(kind, id) ? 'ring-2 ring-white' : ''} ${disabled ? 'opacity-35' : ''}`}
        style={{ left: xOf(r.start), width: Math.max(4, xOf(r.end - r.start)) }}
        onPointerDown={(e) => beginDrag(e, kind, id, 'move', s0, e0, r.start)}
      >
        <span className="pointer-events-none truncate px-2">{label}</span>
        <div
          className="absolute top-0 bottom-0 left-0 w-1.5 cursor-ew-resize bg-white/30"
          onPointerDown={(e) => beginDrag(e, kind, id, 'start', s0, e0, r.start)}
        />
        <div
          className="absolute top-0 right-0 bottom-0 w-1.5 cursor-ew-resize bg-white/30"
          onPointerDown={(e) => beginDrag(e, kind, id, 'end', s0, e0, r.start)}
        />
      </div>
    ));

  const tickEvery =
    pxPerSec > 300 ? 0.5 : pxPerSec > 120 ? 1 : pxPerSec > 50 ? 2 : pxPerSec > 20 ? 5 : 10;
  const ticks = Array.from(
    { length: Math.ceil(total / 1000 / tickEvery) + 1 },
    (_, i) => i * tickEvery,
  );

  /** Empty track: say what belongs here and jump to the panel that adds it. */
  const hint = (text: string, tool: ToolId) => (
    <button
      type="button"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => editor.setState({ tool, aiOpen: false })}
      className="sticky left-[100px] my-1 ml-2 rounded px-1.5 text-[10px] leading-[18px] text-fg-subtle hover:bg-surface-2 hover:text-fg"
      data-testid="track-hint"
    >
      + {text}
    </button>
  );
  const rows: { label: string; content: React.ReactNode; testid: string }[] = [
    {
      label: 'Video',
      testid: 'row-video',
      content: clips(edit).map((c, i) => {
        const extra = (edit.extras ?? []).find(
          (x) => c.clip.start >= x.start && c.clip.start < x.start + x.durationMs,
        );
        return (
          <div
            key={c.clip.id}
            data-testid="tl-clip"
            data-source={extra?.kind ?? 'main'}
            title={extra ? `${extra.name} (${extra.kind})` : 'Main recording'}
            className={`absolute top-1 bottom-1 rounded-md border text-[10px] leading-[20px] text-white select-none ${extra?.kind === 'scene' ? 'border-[#c4b5fd] bg-[#4c1d95]' : extra ? 'border-[#5eead4] bg-[#115e59]' : 'border-[#94a3b8] bg-[#334155]'} ${isSel('clip', c.clip.id) ? 'ring-2 ring-white' : ''}`}
            style={{ left: xOf(c.o), width: Math.max(4, xOf(c.len)) }}
            onPointerDown={(e) => {
              e.stopPropagation();
              select({ kind: 'clip', id: c.clip.id }, e.shiftKey);
            }}
          >
            <span className="pointer-events-none block truncate px-2">
              {extra ? extra.name : `Clip ${i + 1}`} · {formatTime(c.len)}
              {c.clip.speed && c.clip.speed !== 1 ? ` · ${c.clip.speed}×` : ''}
            </span>
            <div
              className="absolute top-0 bottom-0 left-0 w-2 cursor-ew-resize bg-white/40"
              onPointerDown={(e) =>
                beginDrag(e, 'clip', c.clip.id, 'start', c.clip.start, c.clip.end, c.o)
              }
            />
            <div
              className="absolute top-0 right-0 bottom-0 w-2 cursor-ew-resize bg-white/40"
              onPointerDown={(e) =>
                beginDrag(e, 'clip', c.clip.id, 'end', c.clip.start, c.clip.end, c.o)
              }
            />
          </div>
        );
      }),
    },
    {
      label: 'Zoom',
      testid: 'row-zoom',
      content: edit.zoom.segments.map((z) =>
        block(
          'zoom',
          z.id,
          z.start,
          z.end,
          COLORS[z.origin]!,
          `${z.type} ${z.scale.toFixed(1)}×`,
          !z.enabled,
        ),
      ),
    },
    {
      label: 'Clicks',
      testid: 'row-clicks',
      content: clicks.map((c, i) => (
        <div
          key={i}
          data-testid="tl-click"
          className={`absolute top-2 bottom-2 w-[3px] rounded ${c.dbl ? 'bg-warn' : 'bg-fg-muted'}`}
          style={{ left: xOf(c.t) - 1 }}
          title={`Click at ${formatTime(c.t, true)}`}
        />
      )),
    },
    {
      label: 'Text',
      testid: 'row-text',
      content: edit.texts.length
        ? edit.texts.map((t) => block('text', t.id, t.start, t.end, COLORS.text!, t.text))
        : hint('Titles, labels and callouts', 'text'),
    },
    {
      label: 'Captions',
      testid: 'row-captions',
      content: edit.captions.length
        ? edit.captions.map((c) => block('caption', c.id, c.start, c.end, COLORS.caption!, c.text))
        : hint('Subtitles: type them or transcribe the voice', 'captions'),
    },
    {
      label: 'Blur',
      testid: 'row-blur',
      content: edit.blurs.length
        ? edit.blurs.map((b) => block('blur', b.id, b.start, b.end, COLORS.blur!, 'blur'))
        : hint('Hide private data', 'effects'),
    },
  ];
  if (hasWebcam) {
    rows.push({
      label: 'Webcam',
      testid: 'row-webcam',
      content: (
        <div
          className={`absolute top-1.5 bottom-1.5 rounded bg-[#0891b2]/50 ${edit.webcam.enabled ? '' : 'opacity-30'}`}
          style={{ left: 0, width: xOf(total) }}
        >
          {edit.webcam.hidden.flatMap((h, i) =>
            sourceRangeToOutput(h.start, h.end, edit.clips).map((r, j) => (
              <div
                key={`${i}-${j}`}
                className="absolute top-0 bottom-0 bg-black/70"
                style={{ left: xOf(r.start), width: xOf(r.end - r.start) }}
                title="Webcam hidden"
              />
            )),
          )}
        </div>
      ),
    });
  }
  if (micTrack || hasEmbeddedAudio(tracks.find((t) => t.kind === 'screen'))) {
    rows.push({
      label: 'Microphone',
      testid: 'row-mic',
      content: (
        <Waveform
          analysis={micWave}
          edit={edit}
          pxPerSec={pxPerSec}
          offsetMs={(micTrack?.offsetMs ?? screenOffset) - screenOffset}
          scrollLeft={scrollLeft}
          viewW={viewW}
          color={edit.audio.microphone.muted ? '#52525b' : '#34d399'}
        />
      ),
    });
  }
  if (sysTrack) {
    rows.push({
      label: 'System audio',
      testid: 'row-sys',
      content: (
        <Waveform
          analysis={sysWave}
          edit={edit}
          pxPerSec={pxPerSec}
          offsetMs={sysTrack.offsetMs - screenOffset}
          scrollLeft={scrollLeft}
          viewW={viewW}
          color="#60a5fa"
        />
      ),
    });
  }
  if (edit.audio.voiceover) {
    rows.push({
      label: 'Voiceover',
      testid: 'row-voiceover',
      content: (
        <div
          className={`absolute top-1.5 bottom-1.5 truncate rounded bg-[#0d9488]/50 px-2 text-[10px] leading-[18px] ${edit.audio.voiceover.settings.muted ? 'opacity-40' : ''}`}
          style={{ left: 0, width: xOf(total) }}
          title="Narration on the output timeline (Audio panel)"
        >
          🎙 {edit.audio.voiceover.name}
        </div>
      ),
    });
  }
  if (edit.audio.music) {
    rows.push({
      label: 'Music',
      testid: 'row-music',
      content: (
        <div
          className="absolute top-1.5 bottom-1.5 truncate rounded bg-[#9333ea]/50 px-2 text-[10px] leading-[18px]"
          style={{ left: 0, width: xOf(total) }}
        >
          ♪ {edit.audio.music.name}
        </div>
      ),
    });
  }

  return (
    <div
      className="flex h-[clamp(260px,34vh,440px)] shrink-0 flex-col border-t border-border bg-surface"
      data-testid="timeline"
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={splitAtPlayhead}
          disabled={locked}
          title="Split at playhead (S)"
          data-testid="split"
        >
          <Scissors className="h-3.5 w-3.5" /> Split
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={deleteSelection}
          disabled={locked || selection.length === 0}
          title="Delete selection (Del)"
          data-testid="delete-selection"
        >
          <Trash2 className="h-3.5 w-3.5" /> Delete
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={addZoomAtPlayhead}
          disabled={locked}
          data-testid="add-zoom"
        >
          <ZoomIn className="h-3.5 w-3.5" /> Add zoom
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setSnap(!snap)} title="Snapping">
          <Magnet className={`h-3.5 w-3.5 ${snap ? 'text-accent' : ''}`} /> Snap
        </Button>
        <span className="ml-2 text-[11px] text-fg-subtle">
          {selection.length > 1 ? `${selection.length} selected` : ''}
        </span>
        <div className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          aria-label="Zoom timeline out"
          onClick={() => editor.setState({ pxPerSec: Math.max(10, pxPerSec / 1.25) })}
        >
          <Minus className="h-3.5 w-3.5" />
        </Button>
        <input
          type="range"
          aria-label="Timeline zoom"
          min={10}
          max={800}
          value={pxPerSec}
          onChange={(e) => editor.setState({ pxPerSec: Number(e.target.value) })}
          className="w-28 accent-[var(--color-accent)]"
        />
        <Button
          variant="ghost"
          size="sm"
          aria-label="Zoom timeline in"
          onClick={() => editor.setState({ pxPerSec: Math.min(800, pxPerSec * 1.25) })}
        >
          <Plus className="h-3.5 w-3.5" />
        </Button>
      </div>
      <div
        ref={scrollRef}
        className="relative min-h-0 flex-1 overflow-auto"
        onScroll={(e) => setScrollLeft((e.target as HTMLDivElement).scrollLeft)}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <div className="relative" style={{ width: width + GUTTER }}>
          {/* Ruler */}
          <div
            className="sticky top-0 z-20 flex h-6 cursor-pointer border-b border-border bg-surface"
            onPointerDown={(e) => {
              (e.target as HTMLElement).setPointerCapture(e.pointerId);
              setScrubbing(true);
              seekFromEvent(e.clientX);
            }}
            data-testid="ruler"
          >
            <div className="sticky left-0 z-10 shrink-0 bg-surface" style={{ width: GUTTER }} />
            <div className="relative flex-1">
              {ticks.map((t) => (
                <div
                  key={t}
                  className="absolute top-0 h-full border-l border-border pl-1 font-mono text-[9px] leading-6 text-fg-subtle"
                  style={{ left: xOf(t * 1000) }}
                >
                  {formatTime(t * 1000)}
                </div>
              ))}
            </div>
          </div>
          {rows.map((r) => (
            <div
              key={r.label}
              className="relative flex border-b border-border/60"
              style={{ height: ROW + 4 }}
              data-testid={r.testid}
            >
              <div
                className="sticky left-0 z-10 flex shrink-0 items-center border-r border-border bg-surface px-3 text-[11px] text-fg-muted"
                style={{ width: GUTTER }}
              >
                {r.label}
              </div>
              <div
                className="relative flex-1"
                onPointerDown={(e) => !e.shiftKey && editor.setState({ selection: [] })}
              >
                {r.content}
              </div>
            </div>
          ))}
          {/* Playhead */}
          <div
            className="pointer-events-none absolute top-0 bottom-0 z-30 w-px bg-rec"
            style={{ left: GUTTER + xOf(playhead) }}
            data-testid="playhead"
          >
            <div className="absolute -top-0 -left-[5px] h-2.5 w-[11px] rounded-b-sm bg-rec" />
          </div>
        </div>
      </div>
    </div>
  );
}

function clips(edit: ProjectEdit) {
  return clipPositions(edit.clips).map((p) => ({
    clip: p.clip,
    o: p.outputStart,
    len: clipOutLen(p.clip),
  }));
}
