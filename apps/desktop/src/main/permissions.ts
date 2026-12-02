import { shell, systemPreferences } from 'electron';
import type { PermissionKind, PermissionStatus, PermissionsInfo } from '@shared/ipc';
import { e2eFakePermissions } from './e2e';

const fake = e2eFakePermissions();

/** Settings deep links requested while fake permissions are active (e2e only). */
export const e2eOpenedSettings: PermissionKind[] = [];

function applyFakes(info: PermissionsInfo): PermissionsInfo {
  if (fake.has('screen-denied')) info.screen = 'denied';
  if (fake.has('mic-denied')) info.microphone = 'denied';
  return info;
}

function macStatus(kind: 'screen' | 'microphone' | 'camera'): PermissionStatus {
  try {
    const s = systemPreferences.getMediaAccessStatus(kind);
    return s === 'granted' || s === 'denied' || s === 'not-determined' || s === 'restricted'
      ? s
      : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function getPermissions(): PermissionsInfo {
  return applyFakes(realPermissions());
}

function realPermissions(): PermissionsInfo {
  const platform = process.platform;
  if (platform === 'darwin') {
    return {
      platform,
      screen: macStatus('screen'),
      microphone: macStatus('microphone'),
      camera: macStatus('camera'),
      accessibility: accessibilityStatus(),
    };
  }
  if (platform === 'win32') {
    // Windows has no screen-capture permission; mic/camera are governed by
    // Privacy settings which Electron can query.
    return {
      platform,
      screen: 'granted',
      microphone: macStatus('microphone'),
      camera: macStatus('camera'),
      // Global mouse hooks need no permission on Windows.
      accessibility: 'granted',
    };
  }
  // Linux: depends on the desktop portal (Wayland) / X11; not queryable.
  return {
    platform,
    screen: 'unknown',
    microphone: 'unknown',
    camera: 'unknown',
    accessibility: 'unknown',
  };
}

/** macOS: never prompts (false = query only). */
function accessibilityStatus(): PermissionStatus {
  try {
    return systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'denied';
  } catch {
    return 'unknown';
  }
}

/**
 * Only called from an explicit "Enable click tracking" button: on macOS this
 * shows the system Accessibility prompt if the app is not yet trusted.
 */
export function requestAccessibilityAccess(): PermissionStatus {
  if (process.platform !== 'darwin') return getPermissions().accessibility;
  try {
    return systemPreferences.isTrustedAccessibilityClient(true) ? 'granted' : 'denied';
  } catch {
    return 'unknown';
  }
}

export async function requestCameraAccess(): Promise<boolean> {
  if (process.platform !== 'darwin') return true; // getUserMedia will surface errors
  // Chromium fake devices (e2e) never touch the real camera: skip the OS prompt.
  if (process.env.SCREENFLOW_FAKE_MEDIA === '1') return true;
  return systemPreferences.askForMediaAccess('camera');
}

export async function requestMicrophoneAccess(): Promise<boolean> {
  if (fake.has('mic-denied')) return false;
  if (process.platform !== 'darwin') return true; // getUserMedia will surface errors
  return systemPreferences.askForMediaAccess('microphone');
}

const MAC_SETTINGS: Record<PermissionKind, string> = {
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
};

const WIN_SETTINGS: Record<PermissionKind, string | null> = {
  accessibility: null,
  screen: null,
  microphone: 'ms-settings:privacy-microphone',
  camera: 'ms-settings:privacy-webcam',
};

export async function openPermissionSettings(kind: PermissionKind): Promise<void> {
  if (fake.size > 0) {
    // e2e with faked permissions: record instead of opening System Settings.
    e2eOpenedSettings.push(kind);
    return;
  }
  const url =
    process.platform === 'darwin'
      ? MAC_SETTINGS[kind]
      : process.platform === 'win32'
        ? WIN_SETTINGS[kind]
        : null;
  if (url) await shell.openExternal(url);
}
