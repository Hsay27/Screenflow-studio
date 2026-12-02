import { statfs, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BrowserWindow,
  app,
  globalShortcut,
  screen,
  session as electronSession,
  shell,
  type DesktopCapturerSource,
  type WebContents,
} from 'electron';
import {
  err,
  errorMessage,
  isActiveCaptureState,
  ok,
  type RecordingState,
} from '@screenflow/shared';
import {
  IPC,
  OpenSettingsSchema,
  ProjectRefSchema,
  RecordingStatusSchema,
  RendererErrorSchema,
  SessionAbortSchema,
  SessionChunkSchema,
  SessionFinalizeSchema,
  SessionStartSchema,
  SessionThumbnailSchema,
  SessionTimingSchema,
  SettingsUpdateSchema,
  SourceSelectSchema,
  type AppInfo,
  type CaptureSource,
  type OpenEditorResult,
  type RendererErrorPayload,
  type Settings,
  type ShortcutAction,
  type StorageInfo,
} from '@shared/ipc';
import { handle, on, setIpcDiagnostics, type IpcGuard } from './ipc';
import { LocalBridge, buildEditorUrl, originOf } from './bridge';
import { RateLimiter, RotatingLogger } from './logger';
import {
  e2eOpenedSettings,
  getPermissions,
  openPermissionSettings,
  requestAccessibilityAccess,
  requestCameraAccess,
  requestMicrophoneAccess,
} from './permissions';
import { forceStopMouseHook, getMouseHook, isMouseHookRunning } from './input-hook';
import { InputTracker } from './input-tracker';
import { listProjects, readProject, summarize } from './projects';
import { registerProtocolHandlers, registerSchemes } from './protocols';
import { SessionManager, type TrackerFactory } from './session';
import { SettingsStore } from './settings';
import { listCaptureSources } from './sources';
import { RecordingTray } from './tray';
import { isSafeId, safeJoin } from './paths';

// ------------------------------------------------------------------ setup

// Test/dev overrides (used by the Playwright e2e suite for isolation).
if (process.env.SCREENFLOW_USER_DATA) app.setPath('userData', process.env.SCREENFLOW_USER_DATA);
if (process.env.SCREENFLOW_FAKE_MEDIA === '1') {
  // Fake microphone/camera devices only — screen capture stays real.
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
}

// Local diagnostics log (rotating, never uploaded). Isolated per test profile.
const logsDir =
  process.env.SCREENFLOW_LOGS_DIR ||
  (process.env.SCREENFLOW_USER_DATA
    ? join(process.env.SCREENFLOW_USER_DATA, 'logs')
    : app.getPath('logs'));
const log = new RotatingLogger({ dir: logsDir });
log.info(
  `app start v${app.getVersion()} (electron ${process.versions.electron}, ${process.platform}/${process.arch}${app.isPackaged ? '' : ', unpackaged'})`,
);
setIpcDiagnostics(log);
process.on('uncaughtException', (e) => log.error('uncaughtException', e));
process.on('unhandledRejection', (reason) => log.error('unhandledRejection', reason));

registerSchemes();

const DEV_URL = process.env.ELECTRON_RENDERER_URL;
const RENDERER_ORIGIN = DEV_URL
  ? `${new URL(DEV_URL).protocol}//${new URL(DEV_URL).host}`
  : 'app://bundle';
const RENDERER_ENTRY = DEV_URL ?? 'app://bundle/index.html';

const recordingsDir =
  process.env.SCREENFLOW_RECORDINGS_DIR || join(app.getPath('videos'), 'ScreenFlow Studio');
const settingsStore = new SettingsStore(join(app.getPath('userData'), 'settings.json'));

/** Absolute ms on the same clock the renderer uses (timeOrigin + now). */
const absNow = () => performance.timeOrigin + performance.now();

const createTracker: TrackerFactory = async ({ partialPath, display }) => {
  const hook = await getMouseHook();
  return new InputTracker(
    { partialPath, bounds: display.bounds, scaleFactor: display.scaleFactor },
    {
      getCursor: () => screen.getCursorScreenPoint(),
      hook: hook.hook,
      hookUnavailableReason: hook.hook ? undefined : hook.reason,
      now: absNow,
    },
  );
};

const sessions = new SessionManager(
  recordingsDir,
  {
    name: 'ScreenFlow Studio Recorder',
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    runtime: `electron ${process.versions.electron}`,
  },
  Date.now,
  createTracker,
);

const bridge = new LocalBridge({
  recordingsDir: () => recordingsDir,
  editorUrl: () => settingsStore.get().editorUrl,
  log: (m) => log.info(m),
});

// Test-only introspection for the Playwright suite (never set in normal runs).
if (process.env.SCREENFLOW_E2E === '1') {
  (globalThis as Record<string, unknown>).__screenflowE2E = {
    inputHookRunning: () => isMouseHookRunning(),
    trackingStatus: () => sessions.trackingStatus(),
    bridge: () => ({ running: bridge.running, port: bridge.port }),
    openedPermissionSettings: () => [...e2eOpenedSettings],
    logFile: () => log.filePath,
  };
}

const rendererErrorLimit = new RateLimiter(20, 60_000);

/** Only app:// script paths are kept; anything else is reduced to its origin. */
function safeSource(source: string | undefined): string {
  if (!source) return 'unknown';
  try {
    const u = new URL(source);
    return u.protocol === 'app:'
      ? `${u.protocol}//${u.host}${u.pathname}`
      : `${u.protocol}//${u.host}`;
  } catch {
    return 'unknown';
  }
}

function logRendererError(p: RendererErrorPayload): void {
  const { allowed, droppedBefore } = rendererErrorLimit.take();
  if (droppedBefore > 0)
    log.warn(`renderer: ${droppedBefore} error report(s) suppressed (rate limit)`);
  if (!allowed) return;
  const where = `${safeSource(p.source)}${p.line !== undefined ? `:${p.line}:${p.column ?? 0}` : ''}`;
  log.error(`renderer ${p.kind}: ${p.message} (${where})${p.stack ? `\n${p.stack}` : ''}`);
}

let mainWindow: BrowserWindow | null = null;
let selected: { source: DesktopCapturerSource; info: CaptureSource } | null = null;
let rendererState: RecordingState = 'idle';
let hiddenForRecording = false;
let quitting = false;

const tray = new RecordingTray((action) => {
  if (action === 'show') showWindow();
  else mainWindow?.webContents.send(IPC.evtTrayAction, action);
});

/**
 * Compare scheme + host explicitly: WHATWG `URL.origin` is "null" for custom
 * schemes such as app://, so origin equality cannot be used for them.
 */
function isTrustedUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}` === RENDERER_ORIGIN;
  } catch {
    return false;
  }
}

const guard: IpcGuard = {
  isTrusted(sender: WebContents, frameUrl: string | undefined) {
    return !!mainWindow && sender === mainWindow.webContents && isTrustedUrl(frameUrl);
  },
};

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  void app.whenReady().then(onReady);
}

function showWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ------------------------------------------------------------------ security

app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    // Only allow opening http(s) links in the user's browser, never new Electron windows.
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

function configureSession(): void {
  const ses = electronSession.defaultSession;

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const trusted =
      !!mainWindow && wc === mainWindow.webContents && isTrustedUrl(details.requestingUrl);
    const allowed = permission === 'media' || permission === 'display-capture';
    callback(trusted && allowed);
  });
  ses.setPermissionCheckHandler((wc, permission, origin) => {
    return (
      !!mainWindow &&
      wc === mainWindow.webContents &&
      isTrustedUrl(origin) &&
      permission === 'media'
    );
  });

  // getDisplayMedia() in the renderer resolves to the source the user picked
  // in our own UI. Without a selection (or from any other frame) it is denied.
  ses.setDisplayMediaRequestHandler((request, callback) => {
    const frameUrl = request.frame?.url;
    if (!isTrustedUrl(frameUrl) || !selected) {
      console.warn('[capture] display media request denied');
      callback({});
      return;
    }
    // System audio: loopback is supported by Chromium on Windows and (observed
    // on macOS 26 / Electron 45 via ScreenCaptureKit) on macOS. The renderer
    // falls back to video-only if the request fails.
    const loopback =
      request.audioRequested && (process.platform === 'win32' || process.platform === 'darwin');
    callback(loopback ? { video: selected.source, audio: 'loopback' } : { video: selected.source });
  });
}

// ------------------------------------------------------------------ window

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    title: 'ScreenFlow Studio',
    width: 460,
    height: 760,
    minWidth: 420,
    minHeight: 600,
    show: false,
    backgroundColor: '#0b0b0e',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 16, y: 18 } : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      backgroundThrottling: false, // keep MediaRecorder timeslices regular when hidden
    },
  });
  mainWindow.once('ready-to-show', () => {
    if (process.env.SCREENFLOW_E2E !== '1') mainWindow?.show();
    else mainWindow?.showInactive();
  });
  mainWindow.on('close', (e) => {
    // Never silently drop an active recording when the window is closed.
    if (!quitting && isActiveCaptureState(rendererState)) {
      e.preventDefault();
      mainWindow?.webContents.send(IPC.evtTrayAction, 'stop');
    }
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    // The renderer can no longer finalize: stop tracking and keep the files
    // for recovery on next launch.
    log.error(
      `render-process-gone reason=${details.reason} exitCode=${details.exitCode}; suspending active session`,
    );
    void sessions.suspendForQuit();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  void mainWindow.loadURL(RENDERER_ENTRY);
}

// ------------------------------------------------------------------ shortcuts

function registerShortcuts(settings: Settings): string | null {
  globalShortcut.unregisterAll();
  const map: [string, ShortcutAction][] = [
    [settings.shortcuts.toggleRecording, 'toggle-recording'],
    [settings.shortcuts.togglePause, 'toggle-pause'],
  ];
  for (const [accel, action] of map) {
    let okReg = false;
    try {
      okReg = globalShortcut.register(accel, () =>
        mainWindow?.webContents.send(IPC.evtShortcut, action),
      );
    } catch {
      okReg = false;
    }
    if (!okReg) {
      globalShortcut.unregisterAll();
      return `Could not register shortcut "${accel}". It may be invalid or used by another app.`;
    }
  }
  return null;
}

// ------------------------------------------------------------------ storage

async function storageInfo(): Promise<StorageInfo> {
  try {
    const s = await statfs(recordingsDir);
    const free = s.bavail * s.bsize;
    const level = free < 500 * 1024 ** 2 ? 'critical' : free < 5 * 1024 ** 3 ? 'low' : 'ok';
    return { recordingsDir, freeBytes: free, level };
  } catch {
    return { recordingsDir, freeBytes: null, level: 'unknown' };
  }
}

// ------------------------------------------------------------------ ipc

function registerIpc(): void {
  handle(guard, IPC.appInfo, null, (): AppInfo => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    recordingsDir,
    electronVersion: process.versions.electron,
  }));

  handle(guard, IPC.sourcesList, null, async () => {
    try {
      const map = await listCaptureSources();
      return ok([...map.values()].map((v) => v.info));
    } catch (e) {
      return err('capture-unavailable', `Could not list screens: ${errorMessage(e)}`);
    }
  });

  handle(guard, IPC.sourceSelect, SourceSelectSchema, async ({ sourceId }) => {
    if (sessions.activeSessionId) return err('busy', 'Cannot change source while recording.');
    const map = await listCaptureSources();
    const found = map.get(sourceId);
    if (!found) return err('not-found', 'That screen or window is no longer available.');
    selected = found;
    return ok(found.info);
  });

  handle(guard, IPC.permissionsStatus, null, () => getPermissions());
  handle(guard, IPC.permissionsRequestMic, null, () => requestMicrophoneAccess());
  handle(guard, IPC.permissionsRequestCamera, null, () => requestCameraAccess());
  handle(guard, IPC.permissionsRequestAccessibility, null, () => requestAccessibilityAccess());
  handle(guard, IPC.permissionsOpenSettings, OpenSettingsSchema, ({ kind }) =>
    openPermissionSettings(kind),
  );
  handle(guard, IPC.storageStatus, null, () => storageInfo());

  handle(guard, IPC.sessionStart, SessionStartSchema, async (payload) => {
    if (!selected || selected.info.id !== payload.sourceId) {
      return err('no-source', 'Select a screen before starting.');
    }
    const storage = await storageInfo();
    if (storage.level === 'critical') {
      log.warn('session start refused: low disk');
      return err('low-disk', 'Not enough free disk space to record.');
    }
    const r = await sessions.start(payload, selected.info);
    if (r.ok)
      log.info(
        `session start ${r.value.sessionId} source=${selected.info.kind} tracks=${payload.tracks.map((t) => t.name).join('+')} ${payload.capture.width}x${payload.capture.height} inputTracking=${payload.inputTracking !== false}`,
      );
    else log.warn(`session start failed: ${r.error}`);
    return r;
  });

  handle(
    guard,
    IPC.sessionChunk,
    SessionChunkSchema,
    ({ sessionId, track, seq, elapsedMs, data }) =>
      sessions.writeChunk(sessionId, track, seq, elapsedMs, data),
  );
  handle(guard, IPC.sessionThumbnail, SessionThumbnailSchema, ({ sessionId, data }) =>
    sessions.writeThumbnail(sessionId, data),
  );
  handle(guard, IPC.sessionTiming, SessionTimingSchema, (payload) => sessions.timing(payload));

  handle(guard, IPC.sessionFinalize, SessionFinalizeSchema, async (payload) => {
    const r = await sessions.finalize(payload);
    if (!r.ok) {
      log.error(`session finalize ${payload.sessionId} failed: ${r.error}: ${r.message}`);
      return r;
    }
    log.info(
      `session finalize ${payload.sessionId} → project ${r.value.projectId} durationMs=${Math.round(payload.durationMs)} stop=${payload.stopReason} pauses=${payload.pauses.length}`,
    );
    return ok(summarize(r.value.projectId, r.value.manifest));
  });
  handle(guard, IPC.sessionAbort, SessionAbortSchema, async ({ sessionId }) => {
    log.info(`session abort ${sessionId}`);
    return sessions.abort(sessionId);
  });

  handle(guard, IPC.projectsList, null, () => listProjects(recordingsDir));
  handle(guard, IPC.projectsReveal, ProjectRefSchema, ({ projectId }) => {
    const dir = isSafeId(projectId) ? safeJoin(recordingsDir, projectId) : null;
    if (dir) shell.showItemInFolder(join(dir, 'project.json'));
  });
  handle(
    guard,
    IPC.projectsOpenEditor,
    ProjectRefSchema,
    async ({ projectId }): Promise<OpenEditorResult> => {
      const dir = isSafeId(projectId) ? safeJoin(recordingsDir, projectId) : null;
      if (!dir) return { directTransfer: false };
      // Always reveal the folder: choosing it in the editor stays available
      // as the fallback import path.
      shell.showItemInFolder(join(dir, 'project.json'));
      const settings = settingsStore.get();
      let grant: { port: number; token: string } | undefined;
      if (
        settings.allowDirectTransfer &&
        originOf(settings.editorUrl) &&
        (await readProject(recordingsDir, projectId))
      ) {
        try {
          grant = await bridge.grant(projectId);
        } catch (e) {
          log.error('bridge could not start; falling back to folder import', e);
        }
      }
      // The token travels only in the URL fragment (never sent to servers).
      await shell.openExternal(buildEditorUrl(settings.editorUrl, projectId, grant));
      log.info(`open in editor ${projectId} directTransfer=${grant ? 'yes' : 'no'}`);
      return { directTransfer: !!grant };
    },
  );

  handle(guard, IPC.recoveryList, null, () => sessions.listRecoverable());
  handle(guard, IPC.recoveryRecover, SessionAbortSchema, async ({ sessionId }) => {
    const r = await sessions.recover(sessionId);
    if (r.ok) log.info(`session recovered ${sessionId} → project ${r.value.projectId}`);
    else log.error(`session recover ${sessionId} failed: ${r.error}: ${r.message}`);
    return r.ok ? ok(summarize(r.value.projectId, r.value.manifest)) : r;
  });
  handle(guard, IPC.recoveryDiscard, SessionAbortSchema, ({ sessionId }) =>
    sessions.discard(sessionId),
  );

  handle(guard, IPC.settingsGet, null, () => settingsStore.get());
  handle(guard, IPC.settingsUpdate, SettingsUpdateSchema, async (patch) => {
    const prev = settingsStore.get();
    const next: Settings = { ...prev, ...patch, shortcuts: patch.shortcuts ?? prev.shortcuts };
    if (patch.shortcuts) {
      const failure = registerShortcuts(next);
      if (failure) {
        registerShortcuts(prev);
        return err('shortcut', failure);
      }
    }
    await settingsStore.save(next);
    if (!next.allowDirectTransfer && bridge.running) await bridge.stop('disabled in settings');
    return ok(next);
  });

  handle(guard, IPC.appOpenLogs, null, async () => {
    await mkdir(logsDir, { recursive: true });
    const failure = await shell.openPath(logsDir);
    if (failure) log.warn(`could not open logs folder: ${failure}`);
  });
  on(guard, IPC.logRendererError, RendererErrorSchema, logRendererError);

  on(guard, IPC.uiRecordingStatus, RecordingStatusSchema, ({ state, elapsedMs }) => {
    const prev = rendererState;
    rendererState = state as RecordingState;
    tray.update(state, elapsedMs);
    const hide = settingsStore.get().hideWindowWhileRecording;
    if (hide && state === 'recording' && prev === 'countdown' && mainWindow?.isVisible()) {
      hiddenForRecording = true;
      mainWindow.hide();
    }
    if (hiddenForRecording && (state === 'completed' || state === 'error' || state === 'idle')) {
      hiddenForRecording = false;
      showWindow();
    }
  });
}

// ------------------------------------------------------------------ lifecycle

async function onReady(): Promise<void> {
  await mkdir(recordingsDir, { recursive: true });
  const settings = await settingsStore.load();
  configureSession();
  registerProtocolHandlers({
    rendererDir: join(__dirname, '../renderer'),
    recordingsDir: () => recordingsDir,
  });
  registerIpc();
  createWindow();
  const failure = registerShortcuts(settings);
  if (failure) log.warn(`shortcuts: ${failure}`);

  const notifyDisplays = () => mainWindow?.webContents.send(IPC.evtDisplaysChanged);
  screen.on('display-added', notifyDisplays);
  screen.on('display-removed', notifyDisplays);
  screen.on('display-metrics-changed', (_e, display) => {
    sessions.geometryChanged(String(display.id), { ...display.bounds }, display.scaleFactor);
    notifyDisplays();
  });

  app.on('activate', () => {
    if (!mainWindow) createWindow();
    else showWindow();
  });
}

app.on('child-process-gone', (_e, details) => {
  log.error(
    `child-process-gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}${details.name ? ` name=${details.name}` : ''}`,
  );
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let suspended = false;
app.on('before-quit', (e) => {
  quitting = true;
  if (suspended || !sessions.activeSessionId) return;
  // Flush any active recording to disk so it can be recovered on next launch.
  e.preventDefault();
  void sessions.suspendForQuit().finally(() => {
    suspended = true;
    app.quit();
  });
});

app.on('will-quit', () => {
  bridge.stopSync();
  log.info('app quit');
  sessions.stopTrackingSync();
  forceStopMouseHook();
  globalShortcut.unregisterAll();
  tray.destroy();
});
