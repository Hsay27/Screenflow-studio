/** Shared helpers for the feature e2e specs (built app via Playwright `_electron`). */
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
export const appDir = resolve(__dirname, '..', '..');

export interface Launched {
  app: ElectronApplication;
  page: Page;
  recordings: string;
  userData: string;
  logs: string[];
  close(): Promise<void>;
}

export async function launch(env: Record<string, string> = {}): Promise<Launched> {
  const recordings = await mkdtemp(join(tmpdir(), 'sf-e2e-rec-'));
  const userData = await mkdtemp(join(tmpdir(), 'sf-e2e-ud-'));
  if (env.__FIXTURE_PROJECT) {
    await writeFixtureProject(recordings, env.__FIXTURE_PROJECT);
    delete env.__FIXTURE_PROJECT;
  }
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      SCREENFLOW_RECORDINGS_DIR: recordings,
      SCREENFLOW_USER_DATA: userData,
      SCREENFLOW_FAKE_MEDIA: '1',
      SCREENFLOW_E2E: '1',
      ...env,
    },
  });
  const page = await app.firstWindow();
  const logs: string[] = [];
  page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'idle');
  return {
    app,
    page,
    recordings,
    userData,
    logs,
    async close() {
      await app.close().catch(() => undefined);
      await rm(recordings, { recursive: true, force: true });
      await rm(userData, { recursive: true, force: true });
    },
  };
}

/** Test-only main-process hooks (exposed when SCREENFLOW_E2E=1). */
export interface E2EHooks {
  inputHookRunning(): boolean;
  bridge(): { running: boolean; port: number | null };
  openedPermissionSettings(): string[];
  logFile(): string;
}

export interface E2ESnapshot {
  bridge: { running: boolean; port: number | null };
  openedPermissionSettings: string[];
  logFile: string;
}

export function e2eSnapshot(app: ElectronApplication): Promise<E2ESnapshot> {
  return app.evaluate(() => {
    const h = (globalThis as unknown as { __screenflowE2E: E2EHooks }).__screenflowE2E;
    return {
      bridge: h.bridge(),
      openedPermissionSettings: h.openedPermissionSettings(),
      logFile: h.logFile(),
    };
  });
}

/**
 * Opens the picker and waits until capture sources are listed. Returns false
 * when the OS reports none (typically a LOCKED screen or missing Screen
 * Recording permission for the launching terminal).
 */
export async function openPickerAndWaitForSources(page: Page): Promise<boolean> {
  await page.getByTestId('new-recording').click();
  await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'selecting_source');
  return waitForSources(page);
}

export async function waitForSources(page: Page, timeout = 15_000): Promise<boolean> {
  try {
    await expect(page.getByTestId('source-card').first()).toBeVisible({ timeout });
    return true;
  } catch {
    return false;
  }
}

export const NO_SOURCES_MESSAGE =
  'desktopCapturer returned no capture sources (screen locked, or the launching terminal lacks Screen Recording permission) — recording part skipped';

export async function finishedProjects(recordings: string): Promise<string[]> {
  return (await readdir(recordings)).filter((e) => e !== '.inprogress');
}

/** Compile a Swift helper from e2e/helpers (tries installed SDKs until one matches swiftc). */
export async function buildSwiftHelper(name: string, outDir: string): Promise<string> {
  const src = resolve(__dirname, `${name}.swift`);
  const out = join(outDir, name);
  const sdkDir = '/Library/Developer/CommandLineTools/SDKs';
  const sdks = [
    undefined,
    ...(await readdir(sdkDir).catch(() => [] as string[]))
      .filter((d) => /^MacOSX\d+(\.\d+)?\.sdk$/.test(d))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((d) => join(sdkDir, d)),
  ];
  let lastErr: unknown;
  for (const sdk of sdks) {
    try {
      await execFileP('xcrun', ['swiftc', '-O', src, '-o', out], {
        env: sdk ? { ...process.env, SDKROOT: sdk } : process.env,
        timeout: 120_000,
      });
      return out;
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`Could not compile ${name}.swift: ${String(lastErr)}`);
}

/** A minimal valid finalized project (no capture needed). */
export async function writeFixtureProject(recordings: string, projectId: string): Promise<void> {
  const dir = join(recordings, projectId);
  await mkdir(dir, { recursive: true });
  const manifest = {
    format: 'screenflow-project',
    schemaVersion: 1,
    id: '0b6f3f3e-6a4b-4c43-9a43-3f2a1c9d2e10',
    name: 'Bridge fixture',
    createdAt: '2026-11-04T10:00:00.000Z',
    app: { name: 'ScreenFlow Studio', version: '0.1.0', platform: 'darwin', arch: 'arm64' },
    recording: {
      status: 'complete',
      startedAt: '2026-11-04T10:00:00.000Z',
      endedAt: '2026-11-04T10:00:05.000Z',
      durationMs: 5000,
      pauses: [],
      stopReason: 'user',
    },
    source: {
      kind: 'screen',
      captureSourceId: 'screen:1:0',
      name: 'Fixture Display',
      display: null,
      captureSize: { width: 640, height: 360 },
    },
    tracks: [
      {
        id: 'screen',
        kind: 'screen',
        file: 'screen.webm',
        mimeType: 'video/webm;codecs=vp9',
        offsetMs: 0,
        durationMs: 5000,
        bytes: 2048,
        video: { width: 640, height: 360, frameRate: 30 },
      },
    ],
    sync: { clock: 'performance-now', originMs: 1 },
    cursor: { capture: 'baked-in', coordinateSpace: 'normalized-capture' },
    inputTracking: { enabled: false, reason: 'disabled' },
    capabilities: { autoZoom: 'unavailable', autoZoomReason: 'fixture', systemAudio: false },
    files: { thumbnail: null, events: null, edit: null },
  };
  await writeFile(join(dir, 'project.json'), JSON.stringify(manifest, null, 2));
  await writeFile(join(dir, 'screen.webm'), Buffer.alloc(2048, 7));
  await writeFile(join(dir, 'secret.txt'), 'unreferenced');
}
