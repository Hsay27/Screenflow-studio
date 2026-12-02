/**
 * Sandboxed preload. Exposes a narrow, typed API — never ipcRenderer itself,
 * never Node/filesystem primitives. Main validates every payload again.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC } from '../shared/channels';
import type { ScreenflowApi, ShortcutAction, TrayAction } from '../shared/ipc';

function subscribe<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, value: T) => cb(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: ScreenflowApi = {
  getAppInfo: () => ipcRenderer.invoke(IPC.appInfo),
  listSources: () => ipcRenderer.invoke(IPC.sourcesList),
  selectSource: (sourceId) => ipcRenderer.invoke(IPC.sourceSelect, { sourceId }),
  getPermissions: () => ipcRenderer.invoke(IPC.permissionsStatus),
  requestMicrophoneAccess: () => ipcRenderer.invoke(IPC.permissionsRequestMic),
  requestCameraAccess: () => ipcRenderer.invoke(IPC.permissionsRequestCamera),
  requestAccessibilityAccess: () => ipcRenderer.invoke(IPC.permissionsRequestAccessibility),
  openPermissionSettings: (kind) => ipcRenderer.invoke(IPC.permissionsOpenSettings, { kind }),
  getStorage: () => ipcRenderer.invoke(IPC.storageStatus),
  startSession: (payload) => ipcRenderer.invoke(IPC.sessionStart, payload),
  writeChunk: (sessionId, track, seq, elapsedMs, data) =>
    ipcRenderer.invoke(IPC.sessionChunk, { sessionId, track, seq, elapsedMs, data }),
  writeThumbnail: (sessionId, data) =>
    ipcRenderer.invoke(IPC.sessionThumbnail, { sessionId, data }),
  reportTiming: (payload) => ipcRenderer.invoke(IPC.sessionTiming, payload),
  finalizeSession: (payload) => ipcRenderer.invoke(IPC.sessionFinalize, payload),
  abortSession: (sessionId) => ipcRenderer.invoke(IPC.sessionAbort, { sessionId }),
  listProjects: () => ipcRenderer.invoke(IPC.projectsList),
  revealProject: (projectId) => ipcRenderer.invoke(IPC.projectsReveal, { projectId }),
  openInEditor: (projectId) => ipcRenderer.invoke(IPC.projectsOpenEditor, { projectId }),
  listRecoverable: () => ipcRenderer.invoke(IPC.recoveryList),
  recoverSession: (sessionId) => ipcRenderer.invoke(IPC.recoveryRecover, { sessionId }),
  discardSession: (sessionId) => ipcRenderer.invoke(IPC.recoveryDiscard, { sessionId }),
  getSettings: () => ipcRenderer.invoke(IPC.settingsGet),
  updateSettings: (patch) => ipcRenderer.invoke(IPC.settingsUpdate, patch),
  setRecordingStatus: (state, elapsedMs) =>
    ipcRenderer.send(IPC.uiRecordingStatus, { state, elapsedMs }),
  openLogsFolder: () => ipcRenderer.invoke(IPC.appOpenLogs),
  reportRendererError: (payload) => ipcRenderer.send(IPC.logRendererError, payload),
  onShortcut: (cb) => subscribe<ShortcutAction>(IPC.evtShortcut, cb),
  onTrayAction: (cb) => subscribe<TrayAction>(IPC.evtTrayAction, cb),
  onDisplaysChanged: (cb) => subscribe<void>(IPC.evtDisplaysChanged, () => cb()),
};

contextBridge.exposeInMainWorld('screenflow', api);
