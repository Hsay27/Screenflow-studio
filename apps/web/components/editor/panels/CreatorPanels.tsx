'use client';
/**
 * Creator tools: person segmentation (background + text behind you), image
 * cards (screenshots/proof in a phone/browser frame), music library
 * (generated royalty-free + AI MusicGen), and the shot-list planner.
 */
import { ClipboardCopy, ImagePlus, Music2, Sparkles, Wand2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { MUSIC_MOODS, composeTrack, renderTrack, type MusicMood } from '@/lib/audio/music-gen';
import { generateAiMusic, type MusicGenProgress } from '@/lib/audio/musicgen';
import { ai, sendToAi } from '@/lib/ai/agent';
import { CREATOR_PRINCIPLES } from '@/lib/ai/edit-styles';
import { playback } from '@/lib/editor/playback';
import { editor, outputLength, toast, updateProjectRecord } from '@/lib/editor/state';
import { PLAN_FORMATS, planAsText, planShots, type PlanFormat } from '@/lib/plan/shot-planner';
import { addAsset } from '@/lib/storage/projects';
import { useStore } from '@/lib/store';
import { Button, ColorInput, Section, Select, TextInput, Toggle } from '../../ui';
import { playheadSource } from '../actions';
import { OpSlider, apply, pct, useEdit, useLocked } from './common';

// ------------------------------------------------------------------ person

export function PersonPanel() {
  const edit = useEdit();
  const locked = useLocked();
  const project = useStore(editor, (s) => s.project);
  const fileRef = useRef<HTMLInputElement>(null);
  if (!edit || !project) return null;
  const p = edit.person;
  const set = (patch: Record<string, unknown>, label: string) =>
    apply([{ op: 'set_person', person: patch }], label);
  return (
    <div>
      <Section title="Person (on-device AI)">
        <Toggle
          label="Detect the person"
          checked={p.enabled}
          onChange={(v) => set({ enabled: v }, v ? 'Person detection on' : 'Person detection off')}
        />
        <p className="text-[11px] text-fg-subtle" data-testid="person-disclosure">
          Google MediaPipe selfie segmentation runs in this browser (GPU when available). The model
          ships with the app — your video never leaves this device.
        </p>
        {p.enabled && (
          <>
            <Select
              label="Replace background"
              value={p.background}
              onChange={(v) => set({ background: v }, `Background: ${v}`)}
              options={[
                { value: 'keep', label: 'Keep (use for text behind you)' },
                { value: 'blur', label: 'Blur (portrait look)' },
                { value: 'color', label: 'Solid colour' },
                { value: 'image', label: 'Image' },
              ]}
            />
            {p.background === 'blur' && (
              <OpSlider
                label="Blur"
                value={p.blur}
                min={2}
                max={60}
                step={1}
                format={(v) => `${Math.round(v)} px`}
                op={(v) => ({ op: 'set_person', person: { blur: v } })}
              />
            )}
            {p.background === 'color' && (
              <ColorInput
                label="Background colour"
                value={p.color}
                onChange={(v) => set({ color: v }, 'Background colour')}
              />
            )}
            {p.background === 'image' && (
              <>
                <Button size="sm" disabled={locked} onClick={() => fileRef.current?.click()}>
                  <ImagePlus className="h-3.5 w-3.5" /> Choose background image
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const a = await addAsset(project.id, f, 'background');
                    set({ imageAssetId: a.id, background: 'image' }, 'Background image');
                  }}
                />
              </>
            )}
            <OpSlider
              label="Edge softness"
              value={p.feather}
              min={0}
              max={1}
              format={pct}
              op={(v) => ({ op: 'set_person', person: { feather: v } })}
            />
            <Button
              size="sm"
              disabled={locked}
              data-testid="text-behind"
              onClick={() => {
                const t = playheadSource();
                apply(
                  [
                    {
                      op: 'add_text',
                      text: {
                        start: t,
                        end: Math.min(project.durationMs, t + 4000),
                        text: 'BEHIND',
                        kind: 'text',
                        x: 0.5,
                        y: 0.3,
                        fontSize: 200,
                        weight: 800,
                        behindSubject: true,
                      },
                    },
                  ],
                  'Text behind the person',
                );
              }}
            >
              Add big text behind me
            </Button>
            <p className="text-[11px] text-fg-subtle">
              Any text can go behind you: select it and turn on “Behind person” in Properties.
            </p>
          </>
        )}
      </Section>
    </div>
  );
}

// ------------------------------------------------------------------ image cards

export function ImageCardsSection() {
  const edit = useEdit();
  const locked = useLocked();
  const project = useStore(editor, (s) => s.project);
  const fileRef = useRef<HTMLInputElement>(null);
  const [frame, setFrame] = useState<'phone' | 'browser' | 'card' | 'none'>('phone');
  if (!edit || !project) return null;
  const addCard = async (file: File) => {
    const a = await addAsset(project.id, file, 'image');
    const t = playheadSource();
    const end = Math.min(project.durationMs, t + 3000);
    apply(
      [{ op: 'add_image', image: { start: Math.min(t, end - 500), end, assetId: a.id, frame } }],
      `Add ${frame} card`,
    );
  };
  const grabFrame = async () => {
    const v = playback.get()?.screen;
    if (!v || !v.videoWidth) return toast('error', 'No video frame to grab yet.');
    const c = new OffscreenCanvas(v.videoWidth, v.videoHeight);
    c.getContext('2d')!.drawImage(v, 0, 0);
    const blob = await c.convertToBlob({ type: 'image/png' });
    await addCard(
      new File([blob], `frame-${Math.round(playheadSource())}.png`, { type: 'image/png' }),
    );
  };
  return (
    <Section title={`Image cards (${edit.images?.length ?? 0})`}>
      <Select
        label="Frame"
        value={frame}
        onChange={setFrame}
        options={[
          { value: 'phone', label: 'Phone mockup' },
          { value: 'browser', label: 'Browser window' },
          { value: 'card', label: 'Card with shadow' },
          { value: 'none', label: 'No frame' },
        ]}
      />
      <div className="grid grid-cols-2 gap-1.5">
        <Button
          size="sm"
          disabled={locked}
          onClick={() => fileRef.current?.click()}
          data-testid="add-image-card"
        >
          <ImagePlus className="h-3.5 w-3.5" /> Screenshot / image
        </Button>
        <Button
          size="sm"
          disabled={locked}
          onClick={() => void grabFrame()}
          data-testid="grab-frame-card"
        >
          Use current frame
        </Button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        data-testid="image-card-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void addCard(f);
          e.target.value = '';
        }}
      />
      {(edit.images ?? []).map((im) => (
        <div
          key={im.id}
          className="space-y-1 rounded-md bg-surface-2 p-2 text-xs"
          data-testid="image-card-row"
        >
          <div className="flex items-center justify-between">
            <span>
              {im.frame} · {(im.start / 1000).toFixed(1)}–{(im.end / 1000).toFixed(1)}s
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => apply([{ op: 'remove_image', id: im.id }], 'Remove card')}
            >
              Remove
            </Button>
          </div>
          <OpSlider
            label="Size"
            value={im.size}
            min={0.1}
            max={1}
            format={pct}
            op={(v) => ({ op: 'update_image', id: im.id, patch: { size: v } })}
          />
          <OpSlider
            label="↔"
            value={im.x}
            min={0}
            max={1}
            format={pct}
            op={(v) => ({ op: 'update_image', id: im.id, patch: { x: v } })}
          />
          <OpSlider
            label="↕"
            value={im.y}
            min={0}
            max={1}
            format={pct}
            op={(v) => ({ op: 'update_image', id: im.id, patch: { y: v } })}
          />
          <OpSlider
            label="Tilt"
            value={im.rotate}
            min={-20}
            max={20}
            step={1}
            format={(v) => `${Math.round(v)}°`}
            op={(v) => ({ op: 'update_image', id: im.id, patch: { rotate: v } })}
          />
        </div>
      ))}
      <p className="text-[11px] text-fg-subtle">
        Proof screenshots, analytics, messages or app screens — creators show them in a phone mockup
        that pops in (~half the reels we analyzed used screenshot/proof cards).
      </p>
    </Section>
  );
}

// ------------------------------------------------------------------ music

export function MusicLibrarySection() {
  const edit = useEdit();
  const locked = useLocked();
  const project = useStore(editor, (s) => s.project);
  const [mood, setMood] = useState<MusicMood>('lofi');
  const [busy, setBusy] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('chill lo-fi hip hop beat with warm piano, 85 bpm');
  const [aiSeconds, setAiSeconds] = useState(15);
  const abortRef = useRef<AbortController | null>(null);
  if (!edit || !project) return null;
  const addMusic = async (blob: Blob, name: string) => {
    const file = new File([blob], name, { type: 'audio/wav' });
    const a = await addAsset(project.id, file, 'music');
    apply(
      [
        { op: 'set_music', assetId: a.id, name },
        {
          op: 'set_audio',
          track: 'music',
          settings: { volume: 0.35, fadeInMs: 800, fadeOutMs: 1500 },
        },
        { op: 'set_audio_enhance', enhance: { ducking: true } },
      ],
      `Music: ${name}`,
    );
    await playback.get()?.setMusic(a.id);
  };
  const generate = async () => {
    setBusy('Composing…');
    try {
      const seconds = Math.max(8, Math.ceil(outputLength() / 1000) + 1);
      const seed = Math.floor(Math.random() * 100000);
      const wav = await renderTrack(composeTrack(mood, seconds, seed));
      await addMusic(wav, `${MUSIC_MOODS.find((m) => m.id === mood)!.label} (${seed}).wav`);
      toast('info', 'Music added under the voice (auto-ducking on).');
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const aiGenerate = async () => {
    abortRef.current = new AbortController();
    setBusy('Loading MusicGen…');
    try {
      const r = await generateAiMusic(
        prompt,
        aiSeconds,
        (p: MusicGenProgress) =>
          setBusy(
            p.phase === 'downloading'
              ? `Downloading MusicGen model ${Math.round(p.fraction * 100)}% (first time only)`
              : `Generating on ${p.device}…`,
          ),
        abortRef.current.signal,
      );
      await addMusic(r.wav, `AI music – ${prompt.slice(0, 40)}.wav`);
      toast(
        'info',
        `AI music generated locally (${r.seconds.toFixed(0)} s, loops under the video).`,
      );
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') toast('error', (e as Error).message);
    } finally {
      setBusy(null);
      abortRef.current = null;
    }
  };
  return (
    <Section title="Music library">
      <Select
        label="Mood"
        value={mood}
        onChange={setMood}
        options={MUSIC_MOODS.map((m) => ({ value: m.id, label: `${m.label} — ${m.description}` }))}
      />
      <Button
        size="sm"
        disabled={locked || !!busy}
        onClick={() => void generate()}
        data-testid="generate-music"
      >
        <Music2 className="h-3.5 w-3.5" /> Generate a track for this video
      </Button>
      <p className="text-[11px] text-fg-subtle">
        Composed on this computer for your video’s length — 100% royalty-free, every click a new
        variation. It sits under the voice with auto-ducking.
      </p>
      <div className="mt-2 space-y-1.5 rounded-md border border-border p-2">
        <div className="flex items-center gap-1 text-xs font-medium">
          <Sparkles className="h-3.5 w-3.5 text-accent" /> AI music from a prompt
        </div>
        <TextInput label="Describe the music" value={prompt} onChange={setPrompt} />
        <OpSliderLocal label="Length" value={aiSeconds} min={5} max={30} onChange={setAiSeconds} />
        <Button
          size="sm"
          disabled={locked || !!busy || !prompt.trim()}
          onClick={() => void aiGenerate()}
          data-testid="ai-music"
        >
          <Wand2 className="h-3.5 w-3.5" /> Generate with MusicGen
        </Button>
        <p className="text-[11px] text-fg-subtle">
          Meta MusicGen (small) runs on this device via WebGPU/WASM. First use downloads the model
          (~600 MB, cached); generation can take a minute or more.
        </p>
      </div>
      {busy && (
        <div
          className="flex items-center justify-between text-xs text-fg-muted"
          data-testid="music-busy"
        >
          {busy}
          {abortRef.current && (
            <Button size="sm" variant="ghost" onClick={() => abortRef.current?.abort()}>
              Cancel
            </Button>
          )}
        </div>
      )}
    </Section>
  );
}

function OpSliderLocal(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-fg-muted">
      <span className="w-12">{props.label}</span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
        className="flex-1"
      />
      <span className="w-8 text-right font-mono">{props.value}s</span>
    </label>
  );
}

// ------------------------------------------------------------------ planner

export function PlanPanel() {
  const project = useStore(editor, (s) => s.project);
  const aiState = useStore(ai, (s) => s);
  const [topic, setTopic] = useState('');
  const [script, setScript] = useState('');
  const [format, setFormat] = useState<PlanFormat>('talking-head');
  const [seconds, setSeconds] = useState(40);
  if (!project) return null;
  const saved = project.plan ?? null;
  const plan = saved?.plan ?? null;
  const done = new Set(saved?.done ?? []);
  const make = async () => {
    const p = planShots({ topic, script, format, targetSeconds: seconds });
    await updateProjectRecord({ plan: { plan: p, done: [], createdAt: new Date().toISOString() } });
  };
  const toggle = async (n: number) => {
    if (!saved) return;
    const d = new Set(saved.done);
    if (d.has(n)) d.delete(n);
    else d.add(n);
    await updateProjectRecord({ plan: { ...saved, done: [...d] } });
  };
  return (
    <div>
      <Section title="Plan a video">
        <TextInput
          label="Idea / topic"
          value={topic}
          onChange={setTopic}
          placeholder="e.g. How I edit reels in 10 minutes"
        />
        <label className="block text-xs text-fg-muted">
          Script (optional — paste it to get a shot per line)
          <textarea
            value={script}
            onChange={(e) => setScript(e.target.value)}
            rows={5}
            data-testid="plan-script"
            className="mt-1 w-full rounded-lg border border-border bg-surface-2 p-2 text-xs text-fg"
          />
        </label>
        <Select
          label="Format"
          value={format}
          onChange={setFormat}
          options={PLAN_FORMATS.map((f) => ({ value: f.id, label: f.label }))}
        />
        <OpSliderLocal label="Target" value={seconds} min={15} max={180} onChange={setSeconds} />
        <div className="grid grid-cols-2 gap-1.5">
          <Button
            size="sm"
            variant="primary"
            disabled={!topic.trim() && !script.trim()}
            onClick={() => void make()}
            data-testid="make-plan"
          >
            Make shot list
          </Button>
          <Button
            size="sm"
            disabled={!plan || aiState.running || !aiState.configured}
            title={
              aiState.configured
                ? 'Claude rewrites hooks and lines using the creator research'
                : 'Connect Claude (AI Editor) to use this'
            }
            onClick={() => {
              editor.setState({ aiOpen: true });
              void sendToAi(
                `Improve this shot list like a top short-form creator would. Keep the format and length. Rewrite the 3 best hooks (specific, with a number or a bold claim), tighten every line, make each point concrete, keep ONE call to action, and say what to show on screen for each shot.\n\nPrinciples:\n${CREATOR_PRINCIPLES.map((p) => `- ${p}`).join('\n')}\n\n${planAsText(plan!)}`,
              );
            }}
          >
            <Sparkles className="h-3.5 w-3.5" /> Ask Claude to improve
          </Button>
        </div>
      </Section>
      {plan && (
        <Section title={`Shot list (${done.size}/${plan.shots.length} filmed)`}>
          <div className="text-[11px] text-fg-subtle">
            {plan.structure} · ~{plan.totalSeconds}s
          </div>
          <div className="space-y-1" data-testid="plan-hooks">
            <div className="text-xs font-medium">Hook options</div>
            {plan.hooks.map((h) => (
              <button
                key={h}
                type="button"
                className="block w-full rounded-md bg-surface-2 px-2 py-1 text-left text-xs hover:bg-surface-3"
                title="Add as hook headline at the start"
                onClick={() => {
                  const first = editor.getState().edit?.clips[0]?.start ?? 0;
                  apply(
                    [
                      {
                        op: 'add_text',
                        text: {
                          start: first,
                          end: first + 3000,
                          text: h,
                          kind: 'text',
                          x: 0.5,
                          y: 0.13,
                          fontSize: 62,
                          background: '#000000b3',
                          weight: 800,
                        },
                      },
                    ],
                    'Hook headline from plan',
                  );
                }}
              >
                {h}
              </button>
            ))}
          </div>
          <ol className="space-y-1.5" data-testid="plan-shots">
            {plan.shots.map((s) => (
              <li key={s.n} className="rounded-md bg-surface-2 p-2 text-xs">
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={done.has(s.n)}
                    onChange={() => void toggle(s.n)}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="font-medium">
                      {s.n}. {s.section} · {s.shot}
                    </span>{' '}
                    <span className="text-fg-subtle">~{s.seconds}s</span>
                    <span className="block text-fg">{s.line}</span>
                    {s.onScreen && (
                      <span className="block text-accent">On screen: {s.onScreen}</span>
                    )}
                    <span className="block text-fg-subtle">{s.note}</span>
                  </span>
                </label>
              </li>
            ))}
          </ol>
          {plan.review.length > 0 && (
            <div className="rounded-md border border-warn/40 p-2 text-xs" data-testid="plan-review">
              {plan.review.map((r) => (
                <div key={r.kind}>⚠ {r.message}</div>
              ))}
            </div>
          )}
          <div className="text-xs font-medium">Before you film</div>
          <ul className="list-disc pl-4 text-[11px] text-fg-muted">
            {plan.checklist.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <Button
            size="sm"
            onClick={() => {
              void navigator.clipboard
                .writeText(planAsText(plan))
                .then(() => toast('info', 'Shot list copied.'));
            }}
          >
            <ClipboardCopy className="h-3.5 w-3.5" /> Copy shot list
          </Button>
        </Section>
      )}
    </div>
  );
}
