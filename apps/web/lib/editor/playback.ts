'use client';
import { hasEmbeddedAudio } from '@screenflow/project-format';
/**
 * Preview playback. Media elements play the ORIGINAL files; every frame is
 * composited by the shared `renderFrame` (same code as export). Playback is
 * driven by a wall clock over the edited OUTPUT timeline and media elements
 * are re-synced across cuts.
 */
import { locateSource, outputToSource } from '@screenflow/edit-engine';
import type { AudioEnhance, ExtraSource, ProjectEdit } from '@screenflow/project-format';
import { analyzeAudio, type AudioAnalysis } from '../analysis/media-analysis';
import {
  computeEnhanceCurves,
  duckGainAt,
  voiceGainAt,
  type EnhanceCurves,
} from '../audio/enhance';
import { renderFrame, type RenderModel, type RenderSources } from '@screenflow/video-engine';
import type { ProjectRecord } from '../storage/db';
import { sfxEvents, synthSfx, type SfxEvent, type SfxKind } from '../audio/sfx';
import { speechDuckCurve } from '../export/audio-mix';
import type { ImageSegmenter } from '@mediapipe/tasks-vision';
import { PersonMatte, getSegmenter } from '../vision/segmenter';
import { getAsset, getMediaFile } from '../storage/projects';
import { displayed, editor } from './state';

interface AudioChain {
  el: HTMLAudioElement | HTMLVideoElement;
  gain: GainNode | null;
  hp?: BiquadFilterNode | null;
  offsetMs: number;
}

function waitMeta(el: HTMLMediaElement): Promise<void> {
  if (el.readyState >= 1) return Promise.resolve();
  return new Promise((resolve, reject) => {
    el.addEventListener('loadedmetadata', () => resolve(), { once: true });
    el.addEventListener(
      'error',
      () => reject(new Error(`Could not load media (${el.error?.message ?? el.error?.code})`)),
      { once: true },
    );
  });
}

export function fadeGain(t: number, total: number, fadeInMs: number, fadeOutMs: number): number {
  let g = 1;
  if (fadeInMs > 0 && t < fadeInMs) g = Math.min(g, t / fadeInMs);
  if (fadeOutMs > 0 && t > total - fadeOutMs) g = Math.min(g, Math.max(0, (total - t) / fadeOutMs));
  return Math.max(0, g);
}

export class Playback {
  screen: HTMLVideoElement | null = null;
  webcam: HTMLVideoElement | null = null;
  private webcamOffset = 0;
  private audio: Record<'microphone' | 'systemAudio' | 'music' | 'voiceover', AudioChain | null> = {
    microphone: null,
    systemAudio: null,
    music: null,
    voiceover: null,
  };
  private speed = 1;
  private voiceoverAssetId: string | null = null;
  private voiceoverLoading = false;
  private voDuck: { db: number; fn: (outMs: number) => number } | null = null;
  private voData: Float32Array | null = null;
  /** Speech in added clips (ducksMusic): decoded once per asset for the music-ducking curve. */
  private clipDuck = new Map<string, { db: number; fn: ((ms: number) => number) | null }>();
  private voRate = 44100;

  /** Load/replace the narration track (plays once on the output timeline). */
  async setVoiceover(assetId: string | null): Promise<void> {
    this.voiceoverAssetId = assetId;
    this.voDuck = null;
    this.voData = null;
    const cur = this.audio.voiceover;
    if (cur) {
      cur.el.pause();
      this.audio.voiceover = null;
    }
    if (!assetId) return;
    const asset = await getAsset(assetId);
    if (!asset) return;
    const u = URL.createObjectURL(asset.file);
    this.urls.push(u);
    const el = this.makeAudio(u);
    this.audio.voiceover = { el, gain: null, offsetMs: 0 };
    this.connect(this.audio.voiceover);
    // Decode once for the music-ducking curve.
    try {
      const ac = new OfflineAudioContext(1, 1, 44100);
      const buf = await ac.decodeAudioData(await asset.file.arrayBuffer());
      this.voData = buf.getChannelData(0);
      this.voRate = buf.sampleRate;
    } catch {
      this.voData = null;
    }
  }
  /** Music gain from a speaking added clip at this SOURCE time (1 when none). */
  private clipDuckGain(edit: ProjectEdit, sourceT: number, db: number): number {
    const x = (edit.extras ?? []).find(
      (s) =>
        s.ducksMusic &&
        s.kind === 'video' &&
        s.hasAudio &&
        sourceT >= s.start &&
        sourceT < s.start + s.durationMs,
    );
    if (!x?.assetId) return 1;
    const have = this.clipDuck.get(x.assetId);
    if (have && have.db === db) return have.fn ? have.fn(sourceT - x.start) : 1;
    if (!have) {
      this.clipDuck.set(x.assetId, { db, fn: null });
      const id = x.assetId;
      void (async () => {
        try {
          const asset = await getAsset(id);
          if (!asset) return;
          const ac = new OfflineAudioContext(1, 1, 44100);
          const buf = await ac.decodeAudioData(await asset.file.arrayBuffer());
          const data = buf.getChannelData(0);
          this.clipDuck.set(id, { db, fn: speechDuckCurve(data, buf.sampleRate, db) });
        } catch {
          this.clipDuck.set(id, { db, fn: null });
        }
      })();
    } else this.clipDuck.delete(x.assetId); // ducking depth changed: decode again
    return 1;
  }
  private urls: string[] = [];
  /** Extra sources (other videos, stills) by id, loaded when first needed. */
  private extraMedia = new Map<
    string,
    { video?: HTMLVideoElement; image?: ImageBitmap; state: 'loading' | 'ready' | 'missing' }
  >();
  private mainMs = 0;

  private extraFor(x: ExtraSource) {
    let m = this.extraMedia.get(x.id);
    if (m || x.kind === 'scene' || !x.assetId) return m ?? null;
    m = { state: 'loading' };
    this.extraMedia.set(x.id, m);
    const entry = m;
    void getAsset(x.assetId)
      .then(async (a) => {
        if (!a) throw new Error('missing');
        if (x.kind === 'image') {
          entry.image = await createImageBitmap(a.file);
        } else {
          const u = URL.createObjectURL(a.file);
          this.urls.push(u);
          const v = document.createElement('video');
          v.src = u;
          v.playsInline = true;
          v.preload = 'auto';
          await waitMeta(v);
          entry.video = v;
        }
        entry.state = 'ready';
        this.lastDrawn = '';
      })
      .catch(() => (entry.state = 'missing'));
    return m;
  }
  private ctx: AudioContext | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private raf = 0;
  private lastTick = 0;
  private lastDrawn = '';
  private bgImage: { id: string; img: HTMLImageElement } | null = null;
  private disposed = false;
  private voiceAnalysis: AudioAnalysis | null = null;
  private curvesCache: { key: string; curves: EnhanceCurves } | null = null;
  private screenOffset = 0;
  private musicAssetId: string | null = null;
  private sfxBuffers: Record<SfxKind, AudioBuffer> | null = null;
  private sfxCache: { edit: ProjectEdit; events: SfxEvent[] } | null = null;
  private lastOutT = -1;
  private musicLoading = false;

  async load(project: ProjectRecord): Promise<void> {
    const url = async (file: string) => {
      const f = await getMediaFile(project, file);
      if (!f) return null;
      const u = URL.createObjectURL(f);
      this.urls.push(u);
      return u;
    };
    const tracks = project.manifest.tracks;
    const screenTrack = tracks.find((t) => t.kind === 'screen');
    if (!screenTrack) throw new Error('Project has no screen track');
    this.screenOffset = screenTrack.offsetMs;
    this.mainMs = project.durationMs;
    const screenUrl = await url(screenTrack.file);
    if (!screenUrl)
      throw new Error(
        `Media file ${screenTrack.file} is missing from local storage. Re-link the recording folder.`,
      );
    const v = document.createElement('video');
    v.src = screenUrl;
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    this.screen = v;
    await waitMeta(v);

    const cam = tracks.find((t) => t.kind === 'webcam');
    if (cam) {
      const u = await url(cam.file);
      if (u) {
        const w = document.createElement('video');
        w.src = u;
        w.muted = true;
        w.playsInline = true;
        w.preload = 'auto';
        this.webcam = w;
        this.webcamOffset = cam.offsetMs - screenTrack.offsetMs;
        await waitMeta(w).catch(() => (this.webcam = null));
      }
    }

    const mic = tracks.find((t) => t.kind === 'microphone');
    const sys = tracks.find((t) => t.kind === 'system-audio');
    if (mic) {
      const u = await url(mic.file);
      if (u)
        this.audio.microphone = {
          el: this.makeAudio(u),
          gain: null,
          offsetMs: mic.offsetMs - screenTrack.offsetMs,
        };
    } else if (hasEmbeddedAudio(screenTrack)) {
      // Older projects: mic audio only exists inside screen.webm.
      const el = document.createElement('video');
      el.src = screenUrl;
      el.preload = 'auto';
      this.audio.microphone = { el, gain: null, offsetMs: 0 };
    }
    if (sys) {
      const u = await url(sys.file);
      if (u)
        this.audio.systemAudio = {
          el: this.makeAudio(u),
          gain: null,
          offsetMs: sys.offsetMs - screenTrack.offsetMs,
        };
    }
  }

  /** Analyze the voice track once (drives leveling / gate / ducking in preview). */
  async analyzeVoice(project: ProjectRecord): Promise<void> {
    const t =
      project.manifest.tracks.find((x) => x.kind === 'microphone') ??
      project.manifest.tracks.find((x) => x.kind === 'screen' && hasEmbeddedAudio(x));
    const f = t ? await getMediaFile(project, t.file) : null;
    this.voiceAnalysis = f ? await analyzeAudio(f, 20).catch(() => null) : null;
  }

  private enhanceCurves(enhance: AudioEnhance): EnhanceCurves | null {
    if (!this.voiceAnalysis) return null;
    const key = JSON.stringify(enhance);
    if (this.curvesCache?.key !== key)
      this.curvesCache = { key, curves: computeEnhanceCurves(this.voiceAnalysis, enhance) };
    return this.curvesCache.curves;
  }

  private makeAudio(src: string): HTMLAudioElement {
    const a = document.createElement('audio');
    a.src = src;
    a.preload = 'auto';
    return a;
  }

  /** Load/replace background music for the preview. */
  async setMusic(assetId: string | null): Promise<void> {
    this.musicAssetId = assetId;
    const cur = this.audio.music;
    if (cur) {
      cur.el.pause();
      this.audio.music = null;
    }
    if (!assetId) return;
    const asset = await getAsset(assetId);
    if (!asset) return;
    const u = URL.createObjectURL(asset.file);
    this.urls.push(u);
    const el = this.makeAudio(u);
    el.loop = true;
    this.audio.music = { el, gain: null, offsetMs: 0 };
    this.connect(this.audio.music);
  }

  private connect(chain: AudioChain): void {
    if (!this.ctx || chain.gain) return;
    try {
      const src = this.ctx.createMediaElementSource(chain.el);
      chain.gain = this.ctx.createGain();
      // High-pass stage (used by noise reduction; ~transparent at 10 Hz).
      chain.hp = this.ctx.createBiquadFilter();
      chain.hp.type = 'highpass';
      chain.hp.frequency.value = 10;
      src.connect(chain.hp).connect(chain.gain).connect(this.ctx.destination);
    } catch {
      chain.gain = null;
    }
  }

  private ensureAudioGraph(): void {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      for (const c of Object.values(this.audio)) if (c) this.connect(c);
    }
    void this.ctx.resume();
  }

  attach(canvas: HTMLCanvasElement | null): void {
    this.canvas = canvas;
    this.lastDrawn = '';
    if (!this.raf && canvas) this.loop();
  }

  play(): void {
    const s = editor.getState();
    if (!s.edit || !s.model) return;
    this.ensureAudioGraph();
    if (s.playhead >= s.model.outputDurationMs - 30) editor.setState({ playhead: 0 });
    this.lastTick = performance.now();
    editor.setState({ playing: true });
  }

  pause(): void {
    editor.setState({ playing: false });
    this.screen?.pause();
    this.webcam?.pause();
    for (const m of this.extraMedia.values()) m.video?.pause();
    for (const c of Object.values(this.audio)) c?.el.pause();
  }

  toggle(): void {
    if (editor.getState().playing) this.pause();
    else this.play();
  }

  private sync(el: HTMLMediaElement, targetSec: number, playing: boolean, tolerance: number): void {
    const dur = Number.isFinite(el.duration) ? el.duration : Infinity;
    const inRange = targetSec >= 0 && targetSec < dur;
    if (!inRange) {
      if (!el.paused) el.pause();
      return;
    }
    if (Math.abs(el.currentTime - targetSec) > tolerance) el.currentTime = targetSec;
    if (playing && el.paused) void el.play().catch(() => undefined);
    if (!playing && !el.paused) el.pause();
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const s = editor.getState();
    const { edit, model } = displayed(s);
    if (!edit || !model || !this.screen) return;

    let outT = s.playhead;
    if (s.playing) {
      const now = performance.now();
      outT = Math.min(model.outputDurationMs, s.playhead + (now - this.lastTick));
      this.lastTick = now;
      if (outT >= model.outputDurationMs) {
        editor.setState({ playhead: model.outputDurationMs });
        this.pause();
      } else {
        editor.setState({ playhead: outT });
      }
    }
    const pos = outputToSource(outT, edit.clips);
    const sourceT = pos?.source ?? 0;
    const playing = editor.getState().playing;
    // Clip speed: play the media at that rate (source audio is muted while ≠ 1×).
    this.speed = pos ? (edit.clips[pos.clipIndex]?.speed ?? 1) : 1;
    const rate = Math.min(16, Math.max(0.0625, this.speed));
    if (this.screen.playbackRate !== rate) this.screen.playbackRate = rate;
    if (this.webcam && this.webcam.playbackRate !== rate) this.webcam.playbackRate = rate;

    // Which source is on screen: the main recording or an extra clip/still/scene.
    const extras = edit.extras ?? [];
    const at = locateSource(sourceT, this.mainMs, extras);
    const active =
      at && at.segment.id !== 'main' ? extras.find((x) => x.id === at.segment.id) : null;
    const onMain = !!at && at.segment.id === 'main';
    this.sync(this.screen, sourceT / 1000, playing && onMain, playing ? 0.25 : 1 / 120);
    if (this.webcam)
      this.sync(
        this.webcam,
        (sourceT - this.webcamOffset) / 1000,
        playing && onMain,
        playing ? 0.25 : 1 / 60,
      );
    for (const x of extras) {
      const m = x === active ? this.extraFor(x) : this.extraMedia.get(x.id);
      if (!m?.video) continue;
      if (x !== active) {
        if (!m.video.paused) m.video.pause();
        continue;
      }
      if (m.video.playbackRate !== rate) m.video.playbackRate = rate;
      // Its own sound plays only at normal speed, like the main recording's.
      m.video.muted = !x.hasAudio || this.speed !== 1;
      m.video.volume = Math.min(1, x.volume);
      this.sync(m.video, (at?.local ?? 0) / 1000, playing, playing ? 0.25 : 1 / 120);
    }
    this.syncAudio(edit, model, outT, sourceT, playing);
    this.playSfx(edit, outT, playing);
    this.draw(edit, model, sourceT, outT, active ?? null, onMain);
  };

  /** Fire sound effects whose time was crossed since the last frame (playing only). */
  private playSfx(edit: ProjectEdit, outT: number, playing: boolean): void {
    const prev = this.lastOutT;
    this.lastOutT = outT;
    if (
      !playing ||
      !this.ctx ||
      !edit.audio.sfx?.enabled ||
      prev < 0 ||
      outT <= prev ||
      outT - prev > 250
    )
      return;
    if (this.sfxCache?.edit !== edit) this.sfxCache = { edit, events: sfxEvents(edit) };
    const due = this.sfxCache.events.filter((e) => e.at > prev && e.at <= outT);
    if (!due.length) return;
    const ctx = this.ctx;
    if (!this.sfxBuffers) {
      const mk = (k: SfxKind) => {
        const d = synthSfx(k, ctx.sampleRate);
        const b = ctx.createBuffer(1, d.length, ctx.sampleRate);
        b.copyToChannel(d as Float32Array<ArrayBuffer>, 0);
        return b;
      };
      this.sfxBuffers = { pop: mk('pop'), whoosh: mk('whoosh'), click: mk('click') };
    }
    for (const e of due) {
      const src = ctx.createBufferSource();
      src.buffer = this.sfxBuffers[e.kind];
      const g = ctx.createGain();
      g.gain.value = edit.audio.sfx.volume;
      src.connect(g).connect(ctx.destination);
      src.start();
    }
  }

  private syncAudio(
    edit: ProjectEdit,
    model: RenderModel,
    outT: number,
    sourceT: number,
    playing: boolean,
  ): void {
    const total = model.outputDurationMs;
    const a = edit.audio;
    // Follow music/voiceover changes from any source (AI proposal, undo, import).
    const wantMusic = a.music?.assetId ?? null;
    if (wantMusic !== this.musicAssetId && !this.musicLoading) {
      this.musicLoading = true;
      void this.setMusic(wantMusic).finally(() => (this.musicLoading = false));
    }
    const wantVo = a.voiceover?.assetId ?? null;
    if (wantVo !== this.voiceoverAssetId && !this.voiceoverLoading) {
      this.voiceoverLoading = true;
      void this.setVoiceover(wantVo).finally(() => (this.voiceoverLoading = false));
    }
    const settings = {
      microphone: a.microphone,
      systemAudio: a.systemAudio,
      music: a.music?.settings ?? null,
      voiceover: a.voiceover?.settings ?? null,
    } as const;
    for (const key of ['microphone', 'systemAudio', 'music', 'voiceover'] as const) {
      const chain = this.audio[key];
      const set = settings[key];
      if (!chain || !set) continue;
      let g = set.muted ? 0 : set.volume * fadeGain(outT, total, set.fadeInMs, set.fadeOutMs);
      const curves = this.enhanceCurves(a.enhance);
      if ((key === 'microphone' || key === 'systemAudio') && this.speed !== 1) g = 0;
      if (key === 'microphone' && curves && (a.enhance.voiceLeveling || a.enhance.noiseReduction)) {
        g *= voiceGainAt(curves, sourceT - chain.offsetMs);
      }
      if (key === 'music' && curves && a.enhance.ducking) {
        g *= duckGainAt(
          curves,
          sourceT - (this.audio.microphone?.offsetMs ?? 0),
          a.enhance.duckingDb,
        );
      }
      if (key === 'music' && a.enhance.ducking)
        g *= this.clipDuckGain(edit, sourceT, a.enhance.duckingDb);
      if (key === 'music' && a.enhance.ducking && this.voData) {
        if (this.voDuck?.db !== a.enhance.duckingDb)
          this.voDuck = {
            db: a.enhance.duckingDb,
            fn: speechDuckCurve(this.voData, this.voRate, a.enhance.duckingDb),
          };
        g *= this.voDuck.fn(outT);
      }
      if (chain.hp)
        chain.hp.frequency.value = key === 'microphone' && a.enhance.noiseReduction ? 80 : 10;
      if (chain.gain) chain.gain.gain.value = g;
      else chain.el.volume = Math.min(1, g);
      if (key === 'music') {
        const d =
          Number.isFinite(chain.el.duration) && chain.el.duration > 0 ? chain.el.duration : 1;
        this.sync(chain.el, (outT / 1000) % d, playing, 0.3);
      } else if (key === 'voiceover') {
        this.sync(chain.el, outT / 1000, playing, playing ? 0.12 : 0.05);
      } else {
        this.sync(chain.el, (sourceT - chain.offsetMs) / 1000, playing, playing ? 0.15 : 0.05);
      }
    }
  }

  private draw(
    edit: ProjectEdit,
    model: RenderModel,
    sourceT: number,
    outT: number,
    active: ExtraSource | null,
    onMain: boolean,
  ): void {
    const canvas = this.canvas;
    const v = this.screen;
    if (!canvas || !v) return;
    if (onMain && v.readyState < 2) return;
    const media = active ? this.extraFor(active) : null;
    const extraVideo = media?.video && media.video.readyState >= 2 ? media.video : null;
    const key = `${outT.toFixed(1)}|${onMain ? v.currentTime : `${active?.id}:${extraVideo?.currentTime ?? media?.state}`}|${canvas.width}x${canvas.height}|${model === editor.getState().model ? 'm' : 'p'}|${edit.updatedAt}`;
    if (key === this.lastDrawn && !editor.getState().playing) return;
    this.lastDrawn = key;
    const c = canvas.getContext('2d');
    if (!c) return;
    let sources: RenderSources;
    if (onMain) {
      sources = {
        screen: v,
        screenWidth: v.videoWidth,
        screenHeight: v.videoHeight,
        webcam: this.webcam && this.webcam.readyState >= 2 ? this.webcam : null,
        webcamWidth: this.webcam?.videoWidth,
        webcamHeight: this.webcam?.videoHeight,
        ...this.backgroundSource(edit),
        ...this.extraSources(edit, v),
      };
    } else {
      // An extra source: its own picture, or a plain scene while it loads / for title cards.
      const picture: CanvasImageSource | null = extraVideo ?? media?.image ?? null;
      const { personMask: _noMatte, ...shared } = this.extraSources(edit, v);
      sources = {
        screen: picture,
        screenWidth: extraVideo?.videoWidth ?? media?.image?.width ?? active?.width ?? 16,
        screenHeight: extraVideo?.videoHeight ?? media?.image?.height ?? active?.height ?? 9,
        scene: picture ? null : { color: active?.kind === 'scene' ? active.color : '#000000' },
        ...this.backgroundSource(edit),
        ...shared,
      };
    }
    const playingNow = editor.getState().playing;
    renderFrame(
      c,
      canvas.width,
      canvas.height,
      sourceT,
      posterTime(outT, model, playingNow),
      sources,
      model,
      {
        // Paused: show overlays fully (a just-added text/card is visible at the playhead).
        settle: !playingNow,
      },
    );
  }

  private assetCache = new Map<
    string,
    { img: CanvasImageSource; w: number; h: number } | 'loading' | 'missing'
  >();
  private personSeg: ImageSegmenter | null = null;
  private personLoading = false;
  private matte = new PersonMatte();

  private asset(id: string) {
    const c = this.assetCache.get(id);
    if (c === undefined) {
      this.assetCache.set(id, 'loading');
      void getAsset(id)
        .then((a) => (a ? createImageBitmap(a.file) : null))
        .then((b) => {
          this.assetCache.set(id, b ? { img: b, w: b.width, h: b.height } : 'missing');
          this.lastDrawn = '';
        })
        .catch(() => this.assetCache.set(id, 'missing'));
      return null;
    }
    return typeof c === 'object' ? c : null;
  }

  /** Image cards, person background and the live person matte (MediaPipe, VIDEO mode). */
  private extraSources(edit: ProjectEdit, v: HTMLVideoElement): Partial<RenderSources> {
    const out: Partial<RenderSources> = {};
    if (edit.images?.length) {
      const images: NonNullable<RenderSources['images']> = {};
      for (const im of edit.images) {
        const a = this.asset(im.assetId);
        if (a) images[im.assetId] = a;
      }
      out.images = images;
    }
    const p = edit.person;
    if (p?.enabled) {
      if (p.background === 'image' && p.imageAssetId)
        out.personBackground = this.asset(p.imageAssetId);
      if (!this.personSeg && !this.personLoading) {
        this.personLoading = true;
        void getSegmenter('VIDEO')
          .then((s) => {
            this.personSeg = s;
            this.lastDrawn = '';
          })
          .catch(() => undefined)
          .finally(() => (this.personLoading = false));
      }
      if (this.personSeg && v.readyState >= 2)
        out.personMask = this.matte.run(this.personSeg, v, p.feather, performance.now());
    }
    return out;
  }

  private backgroundSource(edit: ProjectEdit): Partial<RenderSources> {
    const bg = edit.frame.background;
    if (bg.kind !== 'image' || !bg.imageAssetId) return {};
    if (this.bgImage?.id !== bg.imageAssetId) {
      const id = bg.imageAssetId;
      this.bgImage = { id, img: new Image() };
      void getAsset(id).then((a) => {
        if (!a || this.bgImage?.id !== id) return;
        const u = URL.createObjectURL(a.file);
        this.urls.push(u);
        this.bgImage.img.src = u;
        this.bgImage.img.onload = () => (this.lastDrawn = '');
      });
    }
    const img = this.bgImage.img;
    return img.complete && img.naturalWidth > 0
      ? {
          backgroundImage: img,
          backgroundImageWidth: img.naturalWidth,
          backgroundImageHeight: img.naturalHeight,
        }
      : {};
  }

  /** Force a redraw (e.g. after canvas resize). */
  invalidate(): void {
    this.lastDrawn = '';
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.pause();
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls = [];
    void this.ctx?.close().catch(() => undefined);
  }
}

/**
 * While paused exactly on the first/last frame, a fade-in/out would show pure
 * black. Show the clip's first/last real picture instead (like other editors);
 * during playback and export the fade is drawn normally.
 */
export function posterTime(outT: number, model: RenderModel, playing: boolean): number {
  const tr = model.edit.transitions;
  const d = tr.durationMs;
  if (playing || d <= 0) return outT;
  const total = model.outputDurationMs;
  if (tr.intro === 'fade' && outT < 40) return Math.min(d, total / 2);
  if (tr.outro === 'fade' && outT > total - 40) return Math.max(total - d, total / 2);
  return outT;
}

// Kept on globalThis so a dev hot-reload of this module doesn't orphan the
// running player (which left a black, unplayable preview).
const g = globalThis as unknown as {
  __sfPlayback?: { current: Playback | null; listeners: Set<() => void> };
};
const slot = (g.__sfPlayback ??= { current: null, listeners: new Set() });
export const playback = {
  get(): Playback | null {
    return slot.current;
  },
  set(p: Playback | null): void {
    if (slot.current && slot.current !== p) slot.current.dispose();
    slot.current = p;
    for (const l of slot.listeners) l();
  },
  /** Called whenever the player instance changes (so the canvas can re-attach). */
  subscribe(l: () => void): () => void {
    slot.listeners.add(l);
    return () => slot.listeners.delete(l);
  },
};
