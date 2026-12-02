/**
 * Recorder UI state + orchestration. All state changes go through
 * `transition()`, which enforces the shared recording state machine.
 */
import { create } from 'zustand';
import { canTransition, errorMessage, type RecordingState } from '@screenflow/shared';
import type {
  CaptureSource,
  PermissionsInfo,
  ProjectSummary,
  RecoverableSession,
  Settings,
  StorageInfo,
} from '@shared/ipc';
import { CaptureError, RecorderController, type Resolution, type StopReason } from './recorder';

export interface UiError {
  title: string;
  message: string;
  fix?: 'screen' | 'microphone' | 'camera';
}

export interface RecordingOptions {
  resolution: Resolution;
  frameRate: 30 | 60;
  microphoneId: string | null;
  cameraId: string | null;
  systemAudio: boolean;
  /** "Track cursor & clicks" (default on). */
  trackInput: boolean;
}

interface StoreState {
  state: RecordingState;
  error: UiError | null;
  warning: string | null;
  sources: CaptureSource[];
  sourcesLoading: boolean;
  selectedSourceId: string | null;
  options: RecordingOptions;
  microphones: MediaDeviceInfo[];
  cameras: MediaDeviceInfo[];
  permissions: PermissionsInfo | null;
  storage: StorageInfo | null;
  settings: Settings | null;
  countdown: number;
  completed: ProjectSummary | null;
  projects: ProjectSummary[];
  recoverable: RecoverableSession[];
  controller: RecorderController | null;

  transition(to: RecordingState): boolean;
  setOptions(patch: Partial<RecordingOptions>): void;
  refreshHome(): Promise<void>;
  openPicker(): Promise<void>;
  refreshSources(): Promise<void>;
  selectSource(id: string): Promise<void>;
  refreshMicrophones(): Promise<void>;
  refreshPermissions(): Promise<void>;
  enableClickTracking(): Promise<void>;
  startRecording(): Promise<void>;
  cancelCountdown(): Promise<void>;
  togglePause(): void;
  stopRecording(reason: StopReason): Promise<void>;
  backToIdle(): void;
  setSettings(s: Settings): void;
}

const OPTIONS_KEY = 'screenflow.recordingOptions';

function loadOptions(): RecordingOptions {
  const fallback: RecordingOptions = {
    resolution: '1080p',
    frameRate: 30,
    microphoneId: null,
    cameraId: null,
    systemAudio: false,
    trackInput: true,
  };
  try {
    const raw = JSON.parse(
      localStorage.getItem(OPTIONS_KEY) ?? 'null',
    ) as Partial<RecordingOptions> | null;
    if (!raw) return fallback;
    return {
      resolution:
        raw.resolution === 'native' || raw.resolution === '720p' || raw.resolution === '1080p'
          ? raw.resolution
          : '1080p',
      frameRate: raw.frameRate === 60 ? 60 : 30,
      microphoneId: typeof raw.microphoneId === 'string' ? raw.microphoneId : null,
      cameraId: typeof raw.cameraId === 'string' ? raw.cameraId : null,
      systemAudio: raw.systemAudio === true,
      trackInput: raw.trackInput !== false,
    };
  } catch {
    return fallback;
  }
}

let countdownTimer: ReturnType<typeof setInterval> | null = null;
let countdownCancelled = false;

export const useRecorder = create<StoreState>((set, get) => ({
  state: 'idle',
  error: null,
  warning: null,
  sources: [],
  sourcesLoading: false,
  selectedSourceId: null,
  options: loadOptions(),
  microphones: [],
  cameras: [],
  permissions: null,
  storage: null,
  settings: null,
  countdown: 0,
  completed: null,
  projects: [],
  recoverable: [],
  controller: null,

  transition(to) {
    const from = get().state;
    if (!canTransition(from, to)) {
      console.warn(`[recorder] ignored invalid transition ${from} → ${to}`);
      return false;
    }
    set({ state: to });
    const ctrl = get().controller;
    window.screenflow.setRecordingStatus(to, ctrl ? ctrl.elapsedMs() : 0);
    return true;
  },

  setOptions(patch) {
    const options = { ...get().options, ...patch };
    set({ options });
    try {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
    } catch {
      // per-user convenience only
    }
  },

  async refreshHome() {
    try {
      const [projects, recoverable, storage, permissions] = await Promise.all([
        window.screenflow.listProjects(),
        window.screenflow.listRecoverable(),
        window.screenflow.getStorage(),
        window.screenflow.getPermissions(),
      ]);
      set({ projects, recoverable, storage, permissions });
    } catch (e) {
      set({ warning: `Could not load recordings: ${errorMessage(e)}` });
    }
  },

  async openPicker() {
    if (!get().transition('selecting_source')) return;
    set({ error: null, warning: null, completed: null });
    await Promise.all([get().refreshSources(), get().refreshMicrophones()]);
  },

  async refreshSources() {
    set({ sourcesLoading: true });
    try {
      const [r, permissions, storage] = await Promise.all([
        window.screenflow.listSources(),
        window.screenflow.getPermissions(),
        window.screenflow.getStorage(),
      ]);
      set({ permissions, storage });
      if (!r.ok) {
        set({ sources: [], warning: r.message });
        return;
      }
      const sources = r.value;
      let selectedSourceId = get().selectedSourceId;
      if (!selectedSourceId || !sources.some((s) => s.id === selectedSourceId)) {
        selectedSourceId =
          sources.find((s) => s.kind === 'screen' && s.display?.isPrimary)?.id ??
          sources.find((s) => s.kind === 'screen')?.id ??
          null;
      }
      set({ sources, selectedSourceId });
    } catch (e) {
      set({ sources: [], warning: `Could not list capture sources: ${errorMessage(e)}` });
    } finally {
      set({ sourcesLoading: false });
    }
  },

  async selectSource(id) {
    set({ selectedSourceId: id });
  },

  /** Enumerate microphones and cameras (name kept for existing callers). */
  async refreshMicrophones() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const microphones = devices.filter((d) => d.kind === 'audioinput' && d.deviceId);
      const cameras = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
      const { microphoneId, cameraId } = get().options;
      set({ microphones, cameras });
      if (microphoneId && !microphones.some((m) => m.deviceId === microphoneId))
        get().setOptions({ microphoneId: null });
      if (cameraId && !cameras.some((c) => c.deviceId === cameraId))
        get().setOptions({ cameraId: null });
    } catch {
      set({ microphones: [], cameras: [] });
    }
  },

  async refreshPermissions() {
    try {
      set({ permissions: await window.screenflow.getPermissions() });
    } catch {
      // keep previous
    }
  },

  async enableClickTracking() {
    // Explicit user action: this is the only place the macOS prompt is shown.
    await window.screenflow.requestAccessibilityAccess();
    await get().refreshPermissions();
  },

  async startRecording() {
    const { selectedSourceId, sources, options } = get();
    const source = sources.find((s) => s.id === selectedSourceId);
    if (!source) {
      set({ warning: 'Select a screen to record.' });
      return;
    }
    if (!get().transition('requesting_permissions')) return;
    set({ error: null, warning: null });

    const fail = (e: unknown) => {
      const ctrl = get().controller;
      // cancel() releases devices AND aborts a session main may already have
      // started (which also stops input tracking).
      void ctrl?.cancel().catch(() => undefined);
      set({ controller: null, error: toUiError(e) });
      get().transition('error');
    };

    try {
      // --- permissions
      const permissions = await window.screenflow.getPermissions();
      set({ permissions });
      if (
        permissions.platform === 'darwin' &&
        permissions.screen !== 'granted' &&
        permissions.screen !== 'not-determined'
      ) {
        throw new CaptureError(
          'screen-permission',
          'ScreenFlow Studio needs Screen Recording permission to capture your screen.',
        );
      }
      if (options.microphoneId) {
        const granted = await window.screenflow.requestMicrophoneAccess();
        if (!granted)
          throw new CaptureError('microphone-permission', 'Microphone access was denied.');
      }
      if (options.cameraId) {
        const granted = await window.screenflow.requestCameraAccess();
        if (!granted) throw new CaptureError('camera-permission', 'Camera access was denied.');
      }
      const selected = await window.screenflow.selectSource(source.id);
      if (!selected.ok) throw new CaptureError('source-unavailable', selected.message);

      // --- acquire streams
      if (!get().transition('preparing')) return;
      const controller = new RecorderController({
        sourceId: source.id,
        display: selected.value.display,
        resolution: options.resolution,
        frameRate: options.frameRate,
        microphoneId: options.microphoneId,
        cameraId: options.cameraId,
        systemAudio: options.systemAudio,
        trackInput: options.trackInput,
      });
      controller.onFatal = (reason, message) => {
        const st = get().state;
        set({ warning: message });
        if (st === 'recording' || st === 'paused') void get().stopRecording(reason);
      };
      controller.onWarning = (message) => set({ warning: message });
      set({ controller });
      await controller.prepare();

      // --- countdown
      const seconds = get().settings?.countdownSeconds ?? 3;
      if (!get().transition('countdown')) return;
      countdownCancelled = false;
      if (seconds > 0) {
        set({ countdown: seconds });
        await new Promise<void>((resolve) => {
          countdownTimer = setInterval(() => {
            const n = get().countdown - 1;
            if (n <= 0 || countdownCancelled) {
              if (countdownTimer) clearInterval(countdownTimer);
              countdownTimer = null;
              set({ countdown: 0 });
              resolve();
            } else set({ countdown: n });
          }, 1000);
        });
      }
      if (countdownCancelled || get().state !== 'countdown') return;

      // --- record
      await controller.start();
      get().transition('recording');
    } catch (e) {
      fail(e);
    }
  },

  async cancelCountdown() {
    countdownCancelled = true;
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = null;
    const ctrl = get().controller;
    set({ controller: null, countdown: 0 });
    await ctrl?.cancel();
    get().transition('selecting_source');
  },

  togglePause() {
    const { state, controller } = get();
    if (!controller) return;
    if (state === 'recording') {
      controller.pause();
      get().transition('paused');
    } else if (state === 'paused') {
      controller.resume();
      get().transition('recording');
    }
  },

  async stopRecording(reason) {
    const { controller } = get();
    if (!controller || !get().transition('finalizing')) return;
    try {
      const summary = await controller.stop(reason);
      set({ controller: null, completed: summary });
      get().transition('completed');
      void get().refreshHome();
    } catch (e) {
      controller.release();
      set({ controller: null, error: toUiError(e) });
      get().transition('error');
      void get().refreshHome();
    }
  },

  backToIdle() {
    if (get().transition('idle')) {
      set({ error: null, completed: null });
      void get().refreshHome();
    }
  },

  setSettings(settings) {
    set({ settings });
  },
}));

function toUiError(e: unknown): UiError {
  if (e instanceof CaptureError) {
    switch (e.kind) {
      case 'screen-permission':
        return { title: 'Screen Recording permission needed', message: e.message, fix: 'screen' };
      case 'microphone-permission':
        return { title: 'Microphone permission needed', message: e.message, fix: 'microphone' };
      case 'microphone-unavailable':
        return { title: 'Microphone unavailable', message: e.message };
      case 'camera-permission':
        return { title: 'Camera permission needed', message: e.message, fix: 'camera' };
      case 'camera-unavailable':
        return { title: 'Camera unavailable', message: e.message };
      case 'source-unavailable':
        return { title: 'Source unavailable', message: e.message };
      case 'unsupported':
        return { title: 'Recording not supported', message: e.message };
      case 'session':
        return { title: 'Could not save the recording', message: e.message };
    }
  }
  return { title: 'Something went wrong', message: errorMessage(e) };
}
