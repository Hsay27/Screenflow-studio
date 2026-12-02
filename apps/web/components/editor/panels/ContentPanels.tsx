'use client';
import { hasEmbeddedAudio } from '@screenflow/project-format';

import { Music, Plus, Scissors, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { WHISPER_MODELS, transcribe, type TranscribeProgress } from '@/lib/analysis/transcribe';
import { type EditOperation, sourceToOutput } from '@screenflow/edit-engine';
import { analyzeAudio, detectSilence, type SilenceRange } from '@/lib/analysis/media-analysis';
import { playback } from '@/lib/editor/playback';
import { nextSourceStart, sceneOps, sourceFromFile } from '@/lib/editor/sources';
import { editor, toast, updateProjectRecord } from '@/lib/editor/state';
import { addAsset, getMediaFile } from '@/lib/storage/projects';
import { useStore } from '@/lib/store';
import {
  Button,
  ColorInput,
  Empty,
  Section,
  Select,
  TextInput,
  Toggle,
  formatTime,
} from '../../ui';
import { playheadSource } from '../actions';
import { ImageCardsSection, MusicLibrarySection } from './CreatorPanels';
import { OpSlider, apply, msf, pct, useEdit, useLocked } from './common';

/** More footage than the main recording: other videos, stills and title scenes. */
function FootageSection() {
  const edit = useEdit();
  const project = useStore(editor, (s) => s.project);
  const locked = useLocked();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  if (!edit || !project) return null;
  const extras = edit.extras ?? [];

  const addFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const op = await sourceFromFile(project.id, file, 'end');
      if (!apply([op], `Add ${file.name}`))
        toast('info', `Added ${file.name} at the end of the timeline.`);
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const addScene = (at: 'start' | 'end') => {
    const ops = sceneOps(nextSourceStart(edit, project.durationMs), {
      at,
      title: title.trim() || undefined,
    });
    if (!apply(ops, at === 'start' ? 'Add title scene' : 'Add end scene')) setTitle('');
  };

  return (
    <Section title="Footage">
      <div className="rounded-md bg-surface-2 px-2.5 py-1.5 text-xs">
        Main recording <span className="text-fg-subtle">· {formatTime(project.durationMs)}</span>
      </div>
      {extras.map((x) => (
        <div
          key={x.id}
          className="flex items-center gap-2 rounded-md bg-surface-2 px-2.5 py-1.5 text-xs"
          data-testid="extra-source"
        >
          <span className="min-w-0 flex-1 truncate">
            {x.name}{' '}
            <span className="text-fg-subtle">
              · {x.kind} · {formatTime(x.durationMs)}
            </span>
          </span>
          <button
            type="button"
            disabled={locked}
            aria-label={`Remove ${x.name}`}
            title="Remove from the project"
            onClick={() => apply([{ op: 'remove_source', id: x.id }], `Remove ${x.name}`)}
            className="rounded p-0.5 text-fg-subtle hover:bg-surface-3 hover:text-rec disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <label
        className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs font-medium hover:bg-surface-3 ${busy || locked ? 'pointer-events-none opacity-40' : ''}`}
      >
        <Plus className="h-3.5 w-3.5" /> {busy ? 'Adding…' : 'Add video or image'}
        <input
          ref={fileRef}
          type="file"
          accept="video/*,image/png,image/jpeg,image/webp,.mp4,.mov,.m4v,.webm,.mkv"
          className="sr-only"
          data-testid="footage-input"
          onChange={(e) => void addFile(e.target.files?.[0])}
        />
      </label>
      <TextInput
        label="Title scene (no footage)"
        value={title}
        onChange={setTitle}
        placeholder="Title on the scene (optional)"
      />
      <div className="flex gap-1.5">
        <Button
          size="sm"
          disabled={locked}
          onClick={() => addScene('start')}
          data-testid="scene-start"
        >
          <Plus className="h-3.5 w-3.5" /> At the start
        </Button>
        <Button size="sm" disabled={locked} onClick={() => addScene('end')} data-testid="scene-end">
          <Plus className="h-3.5 w-3.5" /> At the end
        </Button>
      </div>
      <p className="text-[11px] text-fg-subtle">
        Added clips, stills and scenes appear on the Video track. Drag their edges to trim, or
        select one to change its speed or delete it.
      </p>
    </Section>
  );
}

export function MediaPanel() {
  const project = useStore(editor, (s) => s.project);
  if (!project) return null;
  const m = project.manifest;
  return (
    <div>
      <FootageSection />
      <Section title="Tracks">
        {m.tracks.map((t) => (
          <div
            key={t.id}
            className="flex items-center justify-between rounded-md bg-surface-2 px-2.5 py-1.5 text-xs"
          >
            <span>
              {t.kind} <span className="text-fg-subtle">· {t.file}</span>
            </span>
            <span className="font-mono text-fg-subtle">{(t.bytes / 1e6).toFixed(1)} MB</span>
          </div>
        ))}
      </Section>
      <Section title="Recording">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-fg-subtle">Source</dt>
          <dd className="truncate">{m.source.name}</dd>
          <dt className="text-fg-subtle">Captured</dt>
          <dd>
            {m.source.captureSize.width}×{m.source.captureSize.height}
          </dd>
          <dt className="text-fg-subtle">Duration</dt>
          <dd>{formatTime(project.durationMs, true)}</dd>
          <dt className="text-fg-subtle">Recorded</dt>
          <dd>{new Date(m.recording.startedAt).toLocaleString()}</dd>
          <dt className="text-fg-subtle">Input data</dt>
          <dd>
            {project.events
              ? `${project.events.pointer.length} cursor samples, ${project.events.clicks.filter((c) => c.phase === 'down').length} clicks`
              : (m.inputTracking.reason ?? 'none')}
          </dd>
          <dt className="text-fg-subtle">Cursor</dt>
          <dd>{m.cursor.capture}</dd>
          <dt className="text-fg-subtle">Status</dt>
          <dd>{m.recording.status}</dd>
        </dl>
        <p className="text-[11px] text-fg-subtle">
          The original media is never modified — all edits are stored separately and applied at
          preview/export time.
        </p>
      </Section>
    </div>
  );
}

export function AudioPanel() {
  const edit = useEdit();
  const project = useStore(editor, (s) => s.project);
  const locked = useLocked();
  const fileRef = useRef<HTMLInputElement>(null);
  const [silences, setSilences] = useState<SilenceRange[] | null>(null);
  const [busy, setBusy] = useState(false);
  if (!edit || !project) return null;
  const tracks = project.manifest.tracks;
  const mic = tracks.find((t) => t.kind === 'microphone');
  const sys = tracks.find((t) => t.kind === 'system-audio');
  const set = (track: 'microphone' | 'systemAudio' | 'music') => (v: Record<string, unknown>) => ({
    op: 'set_audio' as const,
    track,
    settings: v,
  });

  const findSilence = async () => {
    const file = mic ?? tracks.find((t) => t.kind === 'screen');
    if (!file) return;
    setBusy(true);
    try {
      const f = await getMediaFile(project, file.file);
      const a = f ? await analyzeAudio(f) : null;
      if (!a) return toast('error', 'No decodable audio track found.');
      setSilences(detectSilence(a));
    } finally {
      setBusy(false);
    }
  };

  const removeSilences = () => {
    if (!silences?.length) return;
    // Convert source ranges to output and remove from the end backwards so positions stay valid.
    const ranges = silences
      .map((s) => ({
        start: sourceToOutput(s.start, edit.clips),
        end: sourceToOutput(s.end, edit.clips),
      }))
      .filter(
        (r): r is { start: number; end: number } =>
          r.start !== null && r.end !== null && r.end > r.start,
      )
      .sort((a, b) => b.start - a.start);
    if (!ranges.length) return;
    apply(
      ranges.map((r) => ({ op: 'remove_timeline_range' as const, start: r.start, end: r.end })),
      `Remove ${ranges.length} silent pause(s)`,
    );
    setSilences(null);
  };

  const trackControls = (key: 'microphone' | 'systemAudio', label: string) => {
    const s = edit.audio[key];
    return (
      <Section title={label}>
        <Toggle
          label="Mute"
          checked={s.muted}
          disabled={locked}
          onChange={(v) =>
            apply(
              [{ op: 'set_audio', track: key, settings: { muted: v } }],
              `${v ? 'Mute' : 'Unmute'} ${label}`,
            )
          }
        />
        <OpSlider
          label="Volume"
          value={s.volume}
          min={0}
          max={2}
          format={pct}
          op={(v) => set(key)({ volume: v })}
        />
        <OpSlider
          label="Fade in"
          value={s.fadeInMs}
          min={0}
          max={5000}
          step={50}
          format={msf}
          op={(v) => set(key)({ fadeInMs: v })}
        />
        <OpSlider
          label="Fade out"
          value={s.fadeOutMs}
          min={0}
          max={5000}
          step={50}
          format={msf}
          op={(v) => set(key)({ fadeOutMs: v })}
        />
      </Section>
    );
  };

  return (
    <div>
      {mic || hasEmbeddedAudio(tracks.find((t) => t.kind === 'screen')) ? (
        trackControls('microphone', 'Microphone')
      ) : (
        <Section title="Microphone">
          <Empty>No microphone track.</Empty>
        </Section>
      )}
      {sys ? trackControls('systemAudio', 'System audio') : null}
      {edit.audio.voiceover && (
        <Section title="Voiceover">
          <div className="flex items-center justify-between text-xs" data-testid="voiceover-row">
            <span className="truncate">🎙 {edit.audio.voiceover.name}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => apply([{ op: 'remove_voiceover' }], 'Remove voiceover')}
            >
              Remove
            </Button>
          </div>
          <OpSlider
            label="Voice volume"
            value={edit.audio.voiceover.settings.volume}
            min={0}
            max={1.5}
            format={(v) => `${Math.round(v * 100)}%`}
            op={(v) => ({ op: 'set_audio', track: 'voiceover', settings: { volume: v } })}
          />
        </Section>
      )}
      <Section title="Background music">
        {edit.audio.music ? (
          <>
            <div className="flex items-center justify-between text-xs">
              <span className="truncate">♪ {edit.audio.music.name}</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  apply([{ op: 'remove_music' }], 'Remove music');
                  void playback.get()?.setMusic(null);
                }}
              >
                Remove
              </Button>
            </div>
            <OpSlider
              label="Volume"
              value={edit.audio.music.settings.volume}
              min={0}
              max={1.5}
              format={pct}
              op={(v) => set('music')({ volume: v })}
            />
            <OpSlider
              label="Fade in"
              value={edit.audio.music.settings.fadeInMs}
              min={0}
              max={5000}
              step={50}
              format={msf}
              op={(v) => set('music')({ fadeInMs: v })}
            />
            <OpSlider
              label="Fade out"
              value={edit.audio.music.settings.fadeOutMs}
              min={0}
              max={5000}
              step={50}
              format={msf}
              op={(v) => set('music')({ fadeOutMs: v })}
            />
          </>
        ) : (
          <Button size="sm" onClick={() => fileRef.current?.click()}>
            <Music className="h-3.5 w-3.5" /> Import music
          </Button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="audio/*"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            if (f.size > 80e6) return toast('error', 'Music file is larger than 80 MB.');
            const a = await addAsset(project.id, f, 'music');
            if (!apply([{ op: 'set_music', assetId: a.id, name: f.name }], 'Add background music'))
              await playback.get()?.setMusic(a.id);
          }}
        />
      </Section>
      <Section title="Remove pauses">
        <p className="text-xs text-fg-muted">
          Finds stretches where the voice track stays below −45 dBFS for ≥1.2 s (measured from the
          decoded audio).
        </p>
        <Button
          size="sm"
          disabled={busy || locked}
          onClick={() => void findSilence()}
          data-testid="detect-silence"
        >
          {busy ? 'Analyzing…' : 'Detect silent pauses'}
        </Button>
        {silences && (
          <>
            {silences.length === 0 ? (
              <Empty>No long silences found.</Empty>
            ) : (
              <div className="flex flex-col gap-0.5 text-xs">
                {silences.map((s, i) => (
                  <div key={i} className="font-mono text-fg-muted">
                    {formatTime(s.start, true)} – {formatTime(s.end, true)} (
                    {((s.end - s.start) / 1000).toFixed(1)}s)
                  </div>
                ))}
                <Button
                  variant="primary"
                  size="sm"
                  className="mt-1.5"
                  onClick={removeSilences}
                  data-testid="remove-silence"
                >
                  <Scissors className="h-3.5 w-3.5" /> Remove {silences.length} pause(s)
                </Button>
              </div>
            )}
          </>
        )}
      </Section>
      <MusicLibrarySection />
      <Section title="Sound effects">
        <Toggle
          label="Pops & whooshes on edits"
          checked={!!edit.audio.sfx?.enabled}
          onChange={(v) =>
            apply(
              [{ op: 'set_sfx', sfx: { enabled: v } }],
              v ? 'Sound effects on' : 'Sound effects off',
            )
          }
        />
        {edit.audio.sfx?.enabled && (
          <>
            <OpSlider
              label="Effects volume"
              value={edit.audio.sfx.volume}
              min={0}
              max={1}
              format={(v) => `${Math.round(v * 100)}%`}
              op={(v) => ({ op: 'set_sfx', sfx: { volume: v } })}
            />
            <Toggle
              label="Whoosh/pop on zooms"
              checked={edit.audio.sfx.zoom}
              onChange={(v) => apply([{ op: 'set_sfx', sfx: { zoom: v } }], 'Zoom sound effects')}
            />
            <Toggle
              label="Pop when text appears"
              checked={edit.audio.sfx.text}
              onChange={(v) => apply([{ op: 'set_sfx', sfx: { text: v } }], 'Text sound effects')}
            />
            <Toggle
              label="Click on cuts"
              checked={edit.audio.sfx.cuts}
              onChange={(v) => apply([{ op: 'set_sfx', sfx: { cuts: v } }], 'Cut sound effects')}
            />
          </>
        )}
        <p className="text-[11px] text-fg-subtle">
          Generated locally (no downloads, no copyright). Creators use subtle pops on text and
          whooshes on zooms to make edits feel intentional.
        </p>
      </Section>
      <Section title="Voice enhancement">
        <p className="text-[11px] text-fg-subtle">
          Measured from the decoded voice track and applied in preview and export. Noise reduction
          is a high-pass filter plus an adaptive noise gate (classic DSP, not AI denoising).
        </p>
        <Toggle
          label="Automatic voice leveling"
          checked={edit.audio.enhance.voiceLeveling}
          disabled={locked}
          onChange={(v) =>
            apply(
              [{ op: 'set_audio_enhance', enhance: { voiceLeveling: v } }],
              v ? 'Enable voice leveling' : 'Disable voice leveling',
            )
          }
        />
        <OpSlider
          label="Target loudness"
          value={edit.audio.enhance.targetDb}
          min={-30}
          max={-10}
          step={1}
          format={(v) => `${Math.round(v)} dBFS`}
          op={(v) => ({ op: 'set_audio_enhance', enhance: { targetDb: v } })}
        />
        <Toggle
          label="Noise reduction"
          checked={edit.audio.enhance.noiseReduction}
          disabled={locked}
          onChange={(v) =>
            apply(
              [{ op: 'set_audio_enhance', enhance: { noiseReduction: v } }],
              v ? 'Enable noise reduction' : 'Disable noise reduction',
            )
          }
        />
        <OpSlider
          label="Noise attenuation"
          value={edit.audio.enhance.noiseReductionDb}
          min={0}
          max={40}
          step={1}
          format={(v) => `${Math.round(v)} dB`}
          op={(v) => ({ op: 'set_audio_enhance', enhance: { noiseReductionDb: v } })}
        />
        <Toggle
          label="Duck music under voice"
          checked={edit.audio.enhance.ducking}
          disabled={locked}
          onChange={(v) =>
            apply(
              [{ op: 'set_audio_enhance', enhance: { ducking: v } }],
              v ? 'Enable music ducking' : 'Disable music ducking',
            )
          }
        />
        <OpSlider
          label="Ducking amount"
          value={edit.audio.enhance.duckingDb}
          min={0}
          max={30}
          step={1}
          format={(v) => `−${Math.round(v)} dB`}
          op={(v) => ({ op: 'set_audio_enhance', enhance: { duckingDb: v } })}
        />
      </Section>
    </div>
  );
}

export function CaptionsPanel() {
  const edit = useEdit();
  const locked = useLocked();
  const [text, setText] = useState('');
  if (!edit) return null;
  const st = edit.captionStyle;
  const add = () => {
    if (!text.trim()) return;
    const t = playheadSource();
    if (
      !apply(
        [{ op: 'add_captions', captions: [{ start: t, end: t + 2500, text: text.trim() }] }],
        'Add caption',
      )
    )
      setText('');
  };
  return (
    <div>
      <Section title="Add subtitle">
        <TextInput
          label="Text"
          value={text}
          onChange={setText}
          placeholder="What's said at the playhead…"
        />
        <Button
          variant="primary"
          size="sm"
          disabled={locked || !text.trim()}
          onClick={add}
          data-testid="add-caption"
        >
          <Plus className="h-3.5 w-3.5" /> Add at playhead (2.5 s)
        </Button>
      </Section>
      <TranscribeSection />
      <Section title="Style">
        <Select
          label="Caption style"
          value={
            st.preset === 'keyword' && st.maxWords === 1 ? 'one-word' : (st.preset ?? 'classic')
          }
          onChange={(v) => {
            const looks: Record<string, Record<string, unknown>> = {
              classic: { preset: 'classic', background: '#000000b3', uppercase: false },
              keyword: {
                preset: 'keyword',
                background: null,
                uppercase: false,
                position: 'middle',
                maxWords: 4,
                fontSize: Math.max(st.fontSize, 60),
              },
              'one-word': {
                preset: 'keyword',
                background: null,
                uppercase: false,
                lowercase: true,
                position: 'middle',
                maxWords: 1,
                fontSize: Math.max(st.fontSize, 72),
              },
              'bold-pop': {
                preset: 'bold-pop',
                background: null,
                uppercase: true,
                position: 'middle',
                fontSize: Math.max(st.fontSize, 64),
              },
              karaoke: { preset: 'karaoke', background: null, uppercase: false },
              minimal: { preset: 'minimal', background: null, uppercase: false },
            };
            apply([{ op: 'set_caption_style', style: looks[v]! }], 'Caption style');
          }}
          options={[
            { value: 'classic', label: 'Classic (sentence on a box)' },
            { value: 'keyword', label: 'Keyword (phrase mid-frame, *key word* big) — Reels' },
            { value: 'one-word', label: 'One word at a time (lowercase) — Reels' },
            { value: 'bold-pop', label: 'Bold pop (2–3 words, highlighted) — Reels' },
            { value: 'karaoke', label: 'Karaoke (line, spoken word highlighted)' },
            { value: 'minimal', label: 'Minimal (clean, soft shadow)' },
          ]}
        />
        {(st.preset === 'bold-pop' || st.preset === 'karaoke' || st.preset === 'keyword') && (
          <ColorInput
            label="Highlight color"
            value={st.highlightColor ?? '#facc15'}
            onChange={(v) =>
              apply(
                [{ op: 'set_caption_style', style: { highlightColor: v } }],
                'Caption highlight',
              )
            }
          />
        )}
        {(st.preset === 'bold-pop' || st.preset === 'keyword') && (
          <OpSlider
            label="Words on screen"
            value={st.maxWords ?? 3}
            min={1}
            max={6}
            step={1}
            format={(v) => `${Math.round(v)}`}
            op={(v) => ({ op: 'set_caption_style', style: { maxWords: Math.round(v) } })}
          />
        )}
        <Select
          label="Caption font"
          value={st.font ?? 'sans'}
          onChange={(v) => apply([{ op: 'set_caption_style', style: { font: v } }], 'Caption font')}
          options={[
            { value: 'sans', label: 'Bold sans (modern)' },
            { value: 'serif', label: 'Elegant serif (editorial)' },
          ]}
        />
        <Toggle
          label="UPPERCASE"
          checked={!!st.uppercase}
          onChange={(v) =>
            apply(
              [
                {
                  op: 'set_caption_style',
                  style: { uppercase: v, ...(v ? { lowercase: false } : {}) },
                },
              ],
              'Caption case',
            )
          }
        />
        <Toggle
          label="lowercase"
          checked={!!st.lowercase && !st.uppercase}
          onChange={(v) =>
            apply(
              [
                {
                  op: 'set_caption_style',
                  style: { lowercase: v, ...(v ? { uppercase: false } : {}) },
                },
              ],
              'Caption case',
            )
          }
        />
        <Toggle
          label="Show captions"
          checked={st.enabled}
          onChange={(v) =>
            apply([{ op: 'set_caption_style', style: { enabled: v } }], 'Toggle captions')
          }
        />
        <OpSlider
          label="Font size"
          value={st.fontSize}
          min={14}
          max={100}
          step={1}
          op={(v) => ({ op: 'set_caption_style', style: { fontSize: v } })}
        />
        <ColorInput
          label="Text color"
          value={st.color}
          onChange={(v) =>
            apply([{ op: 'set_caption_style', style: { color: v } }], 'Caption color')
          }
        />
        <Toggle
          label="Background box"
          checked={!!st.background}
          onChange={(v) =>
            apply(
              [{ op: 'set_caption_style', style: { background: v ? '#000000b3' : null } }],
              'Caption background',
            )
          }
        />
        <Select
          label="Position"
          value={st.position}
          onChange={(v) =>
            apply([{ op: 'set_caption_style', style: { position: v } }], 'Caption position')
          }
          options={[
            { value: 'bottom', label: 'Bottom (above app UI in 9:16)' },
            { value: 'middle', label: 'Middle' },
            { value: 'top', label: 'Top' },
          ]}
        />
      </Section>
      <Section title={`Captions (${edit.captions.length})`}>
        {edit.captions.length === 0 ? (
          <Empty>None yet.</Empty>
        ) : (
          edit.captions.map((c) => (
            <button
              type="button"
              key={c.id}
              onClick={() => editor.setState({ selection: [{ kind: 'caption', id: c.id }] })}
              className="truncate rounded-md px-2 py-1 text-left text-xs hover:bg-surface-2"
            >
              <span className="font-mono text-fg-subtle">{formatTime(c.start)}</span> {c.text}
            </button>
          ))
        )}
      </Section>
    </div>
  );
}

export function TextPanel() {
  const edit = useEdit();
  const locked = useLocked();
  const [text, setText] = useState('');
  const [step, setStep] = useState(1);
  const [accent, setAccent] = useState(() => {
    try {
      return localStorage.getItem('screenflow.brandAccent') || '#facc15';
    } catch {
      return '#facc15';
    }
  });
  if (!edit) return null;
  const add = (kind: 'text' | 'callout' | 'step') => {
    const t = playheadSource();
    const content =
      text.trim() ||
      (kind === 'step' ? `Step ${step}` : kind === 'callout' ? 'Click here' : 'Your title');
    const err = apply(
      [
        {
          op: 'add_text',
          text: {
            start: t,
            end: t + 3000,
            text: content,
            kind,
            step: kind === 'step' ? step : null,
            y: kind === 'text' ? 0.12 : 0.85,
            fontSize: kind === 'text' ? 64 : 40,
          },
        },
      ],
      `Add ${kind}`,
    );
    if (!err) {
      setText('');
      if (kind === 'step') setStep(step + 1);
      const last = editor.getState().edit!.texts.at(-1);
      if (last) editor.setState({ selection: [{ kind: 'text', id: last.id }] });
    }
  };
  return (
    <div>
      <Section title="Add overlay">
        <TextInput
          label="Text"
          value={text}
          onChange={setText}
          placeholder="Leave empty for a placeholder"
        />
        <div className="grid grid-cols-3 gap-1.5">
          <Button size="sm" disabled={locked} onClick={() => add('text')} data-testid="add-text">
            Title
          </Button>
          <Button size="sm" disabled={locked} onClick={() => add('callout')}>
            Callout
          </Button>
          <Button size="sm" disabled={locked} onClick={() => add('step')}>
            Step {step}
          </Button>
        </div>
        <p className="text-[11px] text-fg-subtle">
          Overlays appear at the playhead for 3 s. Drag them on the preview; edit typography and
          animation in Properties.
        </p>
      </Section>
      <Section title="Brand accent">
        <ColorInput label="Accent colour" value={accent} onChange={setAccent} />
        <Button
          size="sm"
          disabled={locked}
          data-testid="apply-brand"
          onClick={() => {
            try {
              localStorage.setItem('screenflow.brandAccent', accent);
            } catch {
              // per-browser convenience only
            }
            const ops: EditOperation[] = [
              { op: 'set_caption_style', style: { highlightColor: accent } },
            ];
            for (const t of edit.texts)
              if (t.kind === 'counter' || t.kind === 'arrow' || t.kind === 'circle')
                ops.push({ op: 'update_text', id: t.id, patch: { color: accent } });
            apply(ops, 'Apply brand accent');
          }}
        >
          Apply to captions & annotations
        </Button>
        <p className="text-[11px] text-fg-subtle">
          One accent colour everywhere makes your videos recognisable (yellow is the most common
          among top creators).
        </p>
      </Section>
      <ImageCardsSection />
      <Section title="Creator templates">
        <div className="grid grid-cols-2 gap-1.5" data-testid="text-templates">
          {TEXT_TEMPLATES.map((tpl) => (
            <Button
              key={tpl.id}
              size="sm"
              disabled={locked}
              title={tpl.hint}
              data-testid={`tpl-${tpl.id}`}
              onClick={() => {
                const clips = edit.clips;
                const first = clips[0]?.start ?? 0;
                const last = clips.at(-1)?.end ?? first + 3000;
                const r0 = tpl.range(playheadSource(), first, last);
                const dur = editor.getState().project?.durationMs ?? r0.end;
                const end = Math.min(dur, r0.end);
                const r = { start: Math.max(0, Math.min(r0.start, end - 500)), end };
                const branded =
                  tpl.text.kind === 'counter' || tpl.text.kind === 'arrow' ? { color: accent } : {};
                const err = apply(
                  [
                    {
                      op: 'add_text',
                      text: { ...tpl.text, ...branded, text: text.trim() || tpl.text.text, ...r },
                    },
                  ],
                  `Add ${tpl.label.toLowerCase()}`,
                );
                if (!err) setText('');
              }}
            >
              {tpl.label}
            </Button>
          ))}
        </div>
        <p className="text-[11px] text-fg-subtle">
          Patterns from top creators: a hook headline in the first 3 s, a header that stays all
          video, and one call to action at the end. Type above to set the words.
        </p>
      </Section>
      <Section title={`Overlays (${edit.texts.length})`}>
        {edit.texts.length === 0 ? (
          <Empty>None yet.</Empty>
        ) : (
          edit.texts.map((t) => (
            <button
              type="button"
              key={t.id}
              onClick={() => editor.setState({ selection: [{ kind: 'text', id: t.id }] })}
              className="truncate rounded-md px-2 py-1 text-left text-xs hover:bg-surface-2"
            >
              <span className="font-mono text-fg-subtle">{formatTime(t.start)}</span> {t.kind}:{' '}
              {t.text}
            </button>
          ))
        )}
      </Section>
    </div>
  );
}

export { ColorInput };

function TranscribeSection() {
  const project = useStore(editor, (s) => s.project);
  const edit = useEdit();
  const locked = useLocked();
  const [model, setModel] = useState<string>(WHISPER_MODELS[0].id);
  const [language, setLanguage] = useState('');
  const [progress, setProgress] = useState<TranscribeProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  if (!project || !edit) return null;
  const voice =
    project.manifest.tracks.find((t) => t.kind === 'microphone') ??
    project.manifest.tracks.find((t) => t.kind === 'screen' && hasEmbeddedAudio(t));
  const screenOffset = project.manifest.tracks.find((t) => t.kind === 'screen')?.offsetMs ?? 0;
  const tr = project.transcript;

  const run = async () => {
    if (!voice) return;
    setError(null);
    abortRef.current = new AbortController();
    try {
      const f = await getMediaFile(project, voice.file);
      if (!f) throw new Error('Voice track missing from local storage');
      const res = await transcribe(f, {
        model,
        language: language || null,
        onProgress: setProgress,
        signal: abortRef.current.signal,
      });
      const offset = voice.offsetMs - screenOffset;
      await updateProjectRecord({
        transcript: {
          model,
          language: language || null,
          device: res.device,
          createdAt: new Date().toISOString(),
          segments: res.segments.map((x) => ({
            start: x.start + offset,
            end: x.end + offset,
            text: x.text,
          })),
        },
      });
      toast('info', `Transcribed ${res.segments.length} segment(s) locally (${res.device}).`);
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') setError((e as Error).message);
    } finally {
      setProgress(null);
      abortRef.current = null;
    }
  };

  const toCaptions = () => {
    if (!tr?.segments.length) return;
    const caps = tr.segments
      .map((x) => ({
        start: Math.max(0, x.start),
        end: Math.min(project.durationMs, x.end),
        text: x.text,
      }))
      .filter((x) => x.end > x.start);
    apply(
      [{ op: 'add_captions', captions: caps, replace: true }],
      `Captions from transcript (${caps.length})`,
    );
  };

  return (
    <Section title="Transcribe speech (local)">
      {!voice ? (
        <Empty>No voice track in this recording.</Empty>
      ) : (
        <>
          <p className="text-[11px] text-fg-subtle" data-testid="transcribe-disclosure">
            Opt-in. Runs Whisper in your browser — audio never leaves this device. The model is
            downloaded once from huggingface.co and cached. Recognition can contain errors; review
            before publishing.
          </p>
          <Select
            label="Model"
            value={model}
            onChange={setModel}
            options={WHISPER_MODELS.map((m) => ({ value: m.id, label: m.label }))}
          />
          <Select
            label="Language"
            value={language}
            onChange={setLanguage}
            options={[
              { value: '', label: 'Auto-detect' },
              { value: 'en', label: 'English' },
              { value: 'hi', label: 'Hindi' },
              { value: 'es', label: 'Spanish' },
              { value: 'de', label: 'German' },
              { value: 'fr', label: 'French' },
              { value: 'ja', label: 'Japanese' },
            ]}
          />
          {progress ? (
            <div className="text-xs text-fg-muted" data-testid="transcribe-progress">
              {progress.phase === 'decoding' &&
                `Decoding audio… ${Math.round(progress.fraction * 100)}%`}
              {progress.phase === 'downloading' &&
                `Downloading model… ${Math.round(progress.fraction * 100)}%`}
              {progress.phase === 'transcribing' && 'Transcribing…'}
              <Button
                variant="ghost"
                size="sm"
                className="ml-2"
                onClick={() => abortRef.current?.abort()}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={locked}
              onClick={() => void run()}
              data-testid="transcribe"
            >
              {tr ? 'Transcribe again' : 'Transcribe speech'}
            </Button>
          )}
          {error && <div className="text-xs text-rec">{error}</div>}
          {tr && (
            <>
              <div className="text-[11px] text-fg-subtle" data-testid="transcript-meta">
                {tr.segments.length} segment(s) · {tr.model.split('/').pop()} · {tr.device} ·{' '}
                {new Date(tr.createdAt).toLocaleString()}
              </div>
              <div
                className="max-h-40 overflow-y-auto rounded-md bg-surface-2 p-2 text-[11px] leading-relaxed"
                data-testid="transcript-text"
              >
                {tr.segments.map((x, i) => (
                  <div key={i}>
                    <span className="font-mono text-fg-subtle">{formatTime(x.start)}</span> {x.text}
                  </div>
                ))}
              </div>
              <Button
                size="sm"
                disabled={locked || tr.segments.length === 0}
                onClick={toCaptions}
                data-testid="transcript-to-captions"
              >
                Replace captions with transcript
              </Button>
            </>
          )}
        </>
      )}
    </Section>
  );
}

/** Text layouts creators use most (from analyzing 100 content-creation reels). */
const TEXT_TEMPLATES: {
  id: string;
  label: string;
  hint: string;
  text: {
    text: string;
    kind: 'text' | 'callout' | 'step' | 'circle' | 'arrow' | 'list' | 'counter';
    x: number;
    y: number;
    fontSize: number;
    background: string | null;
    weight: 700 | 800;
    color?: string;
  };
  range: (playhead: number, first: number, last: number) => { start: number; end: number };
}[] = [
  {
    id: 'hook',
    label: 'Hook headline',
    hint: 'Top of the frame for the first 3 s — the promise that stops the scroll',
    text: {
      text: '3 mistakes killing your reels',
      kind: 'text',
      x: 0.5,
      y: 0.13,
      fontSize: 62,
      background: '#000000b3',
      weight: 800,
    },
    range: (_p, first) => ({ start: first, end: first + 3000 }),
  },
  {
    id: 'stop',
    label: '“Stop doing this ✕”',
    hint: 'Negation hook (very common): call out a mistake in the first 2 s',
    text: {
      text: '✕ Stop posting like this',
      kind: 'text',
      x: 0.5,
      y: 0.14,
      fontSize: 64,
      background: '#dc2626f2',
      weight: 800,
    },
    range: (_p, first) => ({ start: first, end: first + 2500 }),
  },
  {
    id: 'header',
    label: 'Header (whole video)',
    hint: 'Stays at the top for the entire video so new viewers know the topic',
    text: {
      text: 'How to edit faster',
      kind: 'text',
      x: 0.5,
      y: 0.08,
      fontSize: 44,
      background: '#000000a0',
      weight: 700,
    },
    range: (_p, first, last) => ({ start: first, end: last }),
  },
  {
    id: 'cta',
    label: 'Comment CTA (end)',
    hint: 'Last 3 s: one clear call to action',
    text: {
      text: 'Comment “GUIDE” and I’ll send it to you',
      kind: 'callout',
      x: 0.5,
      y: 0.7,
      fontSize: 52,
      background: '#7c3aedee',
      weight: 800,
    },
    range: (_p, _f, last) => ({ start: Math.max(0, last - 3000), end: last }),
  },
  {
    id: 'series',
    label: 'Series end card',
    hint: 'Last 3 s: turn one video into a series people follow',
    text: {
      text: 'Part 2 tomorrow — follow so you don’t miss it',
      kind: 'callout',
      x: 0.5,
      y: 0.72,
      fontSize: 48,
      background: '#000000cc',
      weight: 800,
    },
    range: (_p, _f, last) => ({ start: Math.max(0, last - 3000), end: last }),
  },
  {
    id: 'follow',
    label: 'Follow card (end)',
    hint: 'Last 3 s: never end on a black frame — ask for the follow',
    text: {
      text: 'Follow for more ✦',
      kind: 'callout',
      x: 0.5,
      y: 0.62,
      fontSize: 56,
      background: '#ffffffee',
      weight: 800,
      color: '#111111',
    },
    range: (_p, _f, last) => ({ start: Math.max(0, last - 3000), end: last }),
  },
  {
    id: 'save',
    label: 'Save for later (end)',
    hint: 'Last 3 s: the most common ask on useful/educational reels',
    text: {
      text: 'SAVE this for later 🔖',
      kind: 'callout',
      x: 0.5,
      y: 0.66,
      fontSize: 56,
      background: '#facc15f2',
      weight: 800,
      color: '#111111',
    },
    range: (_p, _f, last) => ({ start: Math.max(0, last - 3000), end: last }),
  },
  {
    id: 'chapter',
    label: 'Chapter card',
    hint: 'Big numbered section title for list videos ("#1 FRAMING"), 1.5 s at the playhead',
    text: {
      text: '#1 FRAMING',
      kind: 'text',
      x: 0.5,
      y: 0.45,
      fontSize: 96,
      background: '#a3e635f2',
      weight: 800,
      color: '#111111',
    },
    range: (p) => ({ start: p, end: p + 1500 }),
  },
  {
    id: 'list',
    label: 'Do / Don’t list',
    hint: 'Items appear one by one; lines starting ✓ are green, ✕ red',
    text: {
      text: '✕ Hi guys, welcome back\n✕ Five calls to action\n✓ Hook in 2 seconds\n✓ One clear CTA',
      kind: 'list',
      x: 0.5,
      y: 0.45,
      fontSize: 44,
      background: '#000000b3',
      weight: 700,
    },
    range: (p) => ({ start: p, end: p + 6000 }),
  },
  {
    id: 'numbered',
    label: 'Numbered list',
    hint: 'One item per line, revealed one by one with numbers',
    text: {
      text: 'Hook\nProblem\nSolution\nCall to action',
      kind: 'list',
      x: 0.5,
      y: 0.45,
      fontSize: 48,
      background: '#000000b3',
      weight: 700,
    },
    range: (p) => ({ start: p, end: p + 6000 }),
  },
  {
    id: 'counter',
    label: 'Count-up number',
    hint: 'Proof that counts up, e.g. “2.4K → 3.7M views”',
    text: {
      text: '2.4K → 3.7M views',
      kind: 'counter',
      x: 0.5,
      y: 0.2,
      fontSize: 80,
      background: '#000000b3',
      weight: 800,
      color: '#facc15',
    },
    range: (p) => ({ start: p, end: p + 2500 }),
  },
  {
    id: 'watermark',
    label: '@handle watermark',
    hint: 'Small handle for the whole video (top-right, clear of the platform buttons)',
    text: {
      text: '@yourhandle',
      kind: 'text',
      x: 0.82,
      y: 0.05,
      fontSize: 30,
      background: null,
      weight: 700,
    },
    range: (_p, first, last) => ({ start: first, end: last }),
  },
  {
    id: 'circle',
    label: 'Circle (hand-drawn)',
    hint: 'Draws a red circle around something at the playhead — drag it onto the target',
    text: {
      text: '·',
      kind: 'circle',
      x: 0.5,
      y: 0.45,
      fontSize: 40,
      background: null,
      weight: 800,
      color: '#ef4444',
    },
    range: (p) => ({ start: p, end: p + 2500 }),
  },
  {
    id: 'arrow',
    label: 'Arrow + label',
    hint: 'An arrow that draws itself toward the target, with a short label',
    text: {
      text: 'Click here',
      kind: 'arrow',
      x: 0.6,
      y: 0.4,
      fontSize: 40,
      background: null,
      weight: 800,
      color: '#facc15',
    },
    range: (p) => ({ start: p, end: p + 2500 }),
  },
  {
    id: 'proof',
    label: 'Proof badge',
    hint: 'A result or number that makes the hook believable (e.g. 1.2K → 19.4M views)',
    text: {
      text: '2.4K → 3.7M views',
      kind: 'callout',
      x: 0.5,
      y: 0.24,
      fontSize: 48,
      background: '#16a34aee',
      weight: 800,
    },
    range: (p) => ({ start: p, end: p + 3000 }),
  },
];
