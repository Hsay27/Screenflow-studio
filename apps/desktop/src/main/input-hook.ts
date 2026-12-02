/**
 * Loads the native global mouse hook (uiohook-napi) lazily and adapts it to
 * `MouseHookLike`. Loading never throws: if the native module is missing or
 * fails to load, tracking falls back to pointer-only with a reason.
 *
 * Privacy: only mouse events are subscribed (see input-tracker.ts). The
 * adapter deliberately exposes no keyboard API.
 */
import { createRequire } from 'node:module';
import { systemPreferences } from 'electron';
import type { HookEvent, HookEventName, MouseHookLike } from './input-tracker';

interface UiohookModule {
  uIOhook: {
    on(event: string, listener: (e: HookEvent) => void): unknown;
    off(event: string, listener: (e: HookEvent) => void): unknown;
    start(): void;
    stop(): void;
  };
}

let loaded: Promise<UiohookModule | Error> | null = null;
let running = false;

function load(): Promise<UiohookModule | Error> {
  // Plain CommonJS require (the main bundle is CJS): resolves the externalized
  // package next to the app (node_modules inside app.asar, with the .node
  // binary unpacked via asarUnpack).
  loaded ??= Promise.resolve()
    .then(() => createRequire(__filename)('uiohook-napi') as UiohookModule)
    .catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))));
  return loaded;
}

/** True while the native hook thread is running (exposed to e2e tests). */
export function isMouseHookRunning(): boolean {
  return running;
}

/** Stop the native hook if it is still running (app quit safety net). */
export function forceStopMouseHook(): void {
  if (!running || !loaded) return;
  void loaded.then((m) => {
    if (m instanceof Error || !running) return;
    try {
      m.uIOhook.stop();
    } catch {
      // ignore
    }
    running = false;
  });
}

export function accessibilityTrusted(): boolean {
  if (process.platform !== 'darwin') return true;
  try {
    return systemPreferences.isTrustedAccessibilityClient(false);
  } catch {
    return false;
  }
}

export async function getMouseHook(): Promise<
  { hook: MouseHookLike } | { hook: null; reason: string }
> {
  if (process.env.SCREENFLOW_DISABLE_CLICK_HOOK === '1')
    return { hook: null, reason: 'Click tracking was disabled for this run.' };
  if (!accessibilityTrusted()) {
    return {
      hook: null,
      reason:
        'Click tracking needs Accessibility permission (System Settings → Privacy & Security → Accessibility). Cursor movement was still recorded.',
    };
  }
  const m = await load();
  if (m instanceof Error)
    return {
      hook: null,
      reason: `Click tracking unavailable (native hook failed to load): ${m.message}`,
    };
  const native = m.uIOhook;
  const hook: MouseHookLike = {
    on: (event: HookEventName, l) => void native.on(event, l),
    off: (event: HookEventName, l) => void native.off(event, l),
    start: () => {
      native.start();
      running = true;
    },
    stop: () => {
      native.stop();
      running = false;
    },
  };
  return { hook };
}
