/**
 * Feature e2e tests against the BUILT app (`electron-vite build` first):
 * permission-denied UI (test-only fake permissions), LocalBridge hand-off,
 * local logging, the real global shortcut (CGEvent key chord) and window
 * capture. Parts that need real screen capture skip themselves with a clear
 * message when the OS lists no capture sources (e.g. the screen is locked).
 */
import { expect, test, type ElectronApplication } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { parseManifest } from '@screenflow/project-format';
import {
  NO_SOURCES_MESSAGE,
  buildSwiftHelper,
  e2eSnapshot,
  finishedProjects,
  launch,
  openPickerAndWaitForSources,
  waitForSources,
} from './helpers/support';

const execFileP = promisify(execFile);
const darwin = process.platform === 'darwin';

function note(message: string): void {
  console.log(`NOTE: ${message}`);
  test.info().annotations.push({ type: 'skipped-part', description: message });
}

// ---------------------------------------------------------------- permissions

test('screen permission denied: picker banner, deep link, and error view', async () => {
  test.skip(!darwin, 'macOS-only permission UI');
  const l = await launch({ SCREENFLOW_E2E_FAKE_PERMISSIONS: 'screen-denied' });
  try {
    const { page, app } = l;
    const hasSources = await openPickerAndWaitForSources(page);
    const banner = page.getByText('Screen Recording permission is off');
    await expect(banner).toBeVisible();
    const open = page.getByRole('button', { name: 'Open System Settings' });
    await expect(open).toBeVisible();
    await open.click();
    // The deep link is recorded (not opened) while fake permissions are active.
    await expect
      .poll(async () => (await e2eSnapshot(app)).openedPermissionSettings)
      .toEqual(['screen']);

    if (!hasSources) {
      note(NO_SOURCES_MESSAGE);
      return;
    }
    await page.getByTestId('start-recording').click();
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'error');
    await expect(page.getByText('Screen Recording permission needed')).toBeVisible();
    await expect(page.getByTestId('error-message')).toContainText('Screen Recording permission');
    await expect(
      page.getByText('System Settings → Privacy & Security → Screen Recording'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Open settings' }).click();
    await expect
      .poll(async () => (await e2eSnapshot(app)).openedPermissionSettings)
      .toEqual(['screen', 'screen']);
    // Nothing was recorded.
    expect(await finishedProjects(l.recordings)).toEqual([]);
    // Recovery path: back to the picker.
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'selecting_source');
  } finally {
    await l.close();
  }
});

test('microphone permission denied: error view with recovery instructions', async () => {
  test.skip(!darwin, 'macOS-only permission UI');
  const l = await launch({ SCREENFLOW_E2E_FAKE_PERMISSIONS: 'mic-denied' });
  try {
    const { page, app } = l;
    const hasSources = await openPickerAndWaitForSources(page);
    // Screen is fine, so no screen banner.
    await expect(page.getByText('Screen Recording permission is off')).toHaveCount(0);
    if (!hasSources) {
      note(NO_SOURCES_MESSAGE);
      return;
    }
    const mic = page.getByLabel('Microphone');
    expect(await mic.locator('option').count()).toBeGreaterThan(1); // fake mic listed
    await mic.selectOption({ index: 1 });
    await page.getByTestId('start-recording').click();
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'error');
    await expect(page.getByText('Microphone permission needed')).toBeVisible();
    await expect(page.getByTestId('error-message')).toHaveText('Microphone access was denied.');
    await expect(page.getByText('System Settings → Privacy & Security → Microphone')).toBeVisible();
    await page.getByRole('button', { name: 'Open settings' }).click();
    await expect
      .poll(async () => (await e2eSnapshot(app)).openedPermissionSettings)
      .toEqual(['microphone']);
    expect(await finishedProjects(l.recordings)).toEqual([]);
  } finally {
    await l.close();
  }
});

// ---------------------------------------------------------------- bridge + logs

interface HttpRes {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}
function get(port: number, path: string, headers: Record<string, string>): Promise<HttpRes> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

/** Replace shell.openExternal/showItemInFolder/openPath with recorders. */
async function stubShell(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] };
    g.__opened = [];
    shell.openExternal = async (url: string) => {
      g.__opened.push(`external:${url}`);
    };
    shell.showItemInFolder = (p: string) => {
      g.__opened.push(`reveal:${p.split(/[\\/]/).pop()}`); // macOS or Windows path
    };
    shell.openPath = async (p: string) => {
      g.__opened.push(`path:${p}`);
      return '';
    };
  });
}
const opened = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened);

test('Open in Web Editor hands the project over the LocalBridge', async () => {
  const projectId = '2026-11-04_10-00-00_e2e001';
  const l = await launch({ __FIXTURE_PROJECT: projectId });
  try {
    const { page, app } = l;
    await stubShell(app);
    expect((await e2eSnapshot(app)).bridge.running).toBe(false); // on demand only
    await expect(page.getByTestId('project-open-editor')).toHaveCount(1);
    await page.getByTestId('project-open-editor').click();
    await expect.poll(async () => (await opened(app)).length).toBe(2);
    const [reveal, external] = await opened(app);
    expect(reveal).toBe('reveal:project.json'); // folder fallback still revealed
    const url = new URL(external!.replace(/^external:/, ''));
    expect(`${url.origin}${url.pathname}`).toBe('http://localhost:3000/');
    expect(url.searchParams.get('import')).toBe(projectId);
    const frag = new URLSearchParams(url.hash.slice(1));
    expect([...frag.keys()]).toEqual(['bridge', 'token', 'project']);
    const port = Number(frag.get('bridge'));
    const token = frag.get('token')!;
    expect(frag.get('project')).toBe(projectId);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(url.search).not.toContain(token); // token only in the fragment
    expect((await e2eSnapshot(app)).bridge).toEqual({ running: true, port });

    const headers = {
      host: `127.0.0.1:${port}`,
      origin: 'http://localhost:3000',
      authorization: `Bearer ${token}`,
    };
    const m = await get(port, `/v1/projects/${projectId}/manifest`, headers);
    expect(m.status).toBe(200);
    expect(m.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(JSON.parse(m.body.toString()).name).toBe('Bridge fixture');
    const f = await get(port, `/v1/projects/${projectId}/files/screen.webm`, headers);
    expect(f.status).toBe(200);
    expect(f.body.length).toBe(2048);
    expect((await get(port, `/v1/projects/${projectId}/files/secret.txt`, headers)).status).toBe(
      404,
    );
    expect(
      (await get(port, `/v1/projects/${projectId}/manifest`, { ...headers, authorization: '' }))
        .status,
    ).toBe(401);
    expect(
      (
        await get(port, `/v1/projects/${projectId}/manifest`, {
          ...headers,
          origin: 'https://evil.example',
        })
      ).status,
    ).toBe(403);

    // Disabling direct transfer stops the bridge; the editor URL has no fragment.
    await page.getByRole('button', { name: 'Settings' }).click();
    const toggle = page.getByTestId('toggle-direct-transfer');
    await expect(toggle).toBeChecked();
    await expect(page.getByText('Send recordings directly to the web editor')).toBeVisible();
    await toggle.uncheck();
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
    expect((await e2eSnapshot(app)).bridge.running).toBe(false);
    await page.getByTestId('project-open-editor').click();
    await expect.poll(async () => (await opened(app)).length).toBe(4);
    expect((await opened(app))[3]).toBe(`external:http://localhost:3000/?import=${projectId}`);
    expect((await e2eSnapshot(app)).bridge.running).toBe(false);

    // The log records the hand-off but never the token.
    const logText = await readFile((await e2eSnapshot(app)).logFile, 'utf8');
    expect(logText).toContain('[INFO] app start v');
    expect(logText).toContain(`open in editor ${projectId} directTransfer=yes`);
    expect(logText).toContain(`open in editor ${projectId} directTransfer=no`);
    expect(logText).toContain('bridge disabled in settings');
    expect(logText).not.toContain(token);
  } finally {
    await l.close();
  }
});

test('renderer errors are logged locally (rate-limited) and logs folder opens', async () => {
  const l = await launch();
  try {
    const { page, app } = l;
    await stubShell(app);
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error('e2e boom');
      });
      void Promise.reject(new Error('e2e rejected'));
    });
    const { logFile } = await e2eSnapshot(app);
    await expect
      .poll(async () => readFile(logFile, 'utf8'), { timeout: 10_000 })
      .toContain('renderer error: e2e boom (');
    await expect
      .poll(async () => readFile(logFile, 'utf8'))
      .toContain('renderer unhandledrejection: Error: e2e rejected');
    // A burst beyond the budget must not flood the log (main: 20/min).
    await page.evaluate(() => {
      for (let i = 0; i < 100; i++)
        window.screenflow.reportRendererError({ kind: 'error', message: `flood ${i}` });
    });
    await page.waitForTimeout(500);
    const text = await readFile(logFile, 'utf8');
    const floods = text.split('\n').filter((line) => line.includes('flood ')).length;
    console.log(`flood reports logged: ${floods}/100`);
    expect(floods).toBeLessThanOrEqual(20);
    // An invalid payload is rejected by validation (not logged as a renderer error).
    await page.evaluate(() =>
      (window.screenflow.reportRendererError as unknown as (p: unknown) => void)({
        kind: 'keylog',
        message: 1,
      }),
    );
    await page.waitForTimeout(300);
    expect(await readFile(logFile, 'utf8')).not.toContain('keylog');

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByTestId('open-logs').click();
    await expect
      .poll(async () => (await opened(app)).find((o) => o.startsWith('path:')))
      .toBe(`path:${dirname(logFile)}`);
  } finally {
    await l.close();
  }
});

// ---------------------------------------------------------------- global shortcut

test('global shortcut ⌘⇧R / Ctrl+Shift+R: opens picker, starts after countdown, stops', async () => {
  const win32 = process.platform === 'win32';
  test.skip(!darwin && !win32, 'key posting helpers exist for macOS and Windows only');
  test.setTimeout(180_000);
  const binDir = await mkdtemp(join(tmpdir(), 'sf-e2e-keys-'));
  const l = await launch();
  try {
    const { page, app } = l;
    // macOS: compiled CGEvent helper. Windows: PowerShell helper that sends
    // only while the recorder (this pid) is the foreground window.
    const keyCommand: [string, string[]] = win32
      ? [
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            join(__dirname, 'helpers', 'keys-win.ps1'),
            'ctrl+shift+r',
            String(await app.evaluate(() => process.pid)),
          ],
        ]
      : [await buildSwiftHelper('keys', binDir), ['cmd+shift+r']];
    const isRegistered = () =>
      app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Shift+R'));
    // Safety: never post the chord unless OUR app owns it (otherwise it would
    // reach the frontmost app), and keep our window frontmost.
    expect(await isRegistered()).toBe(true);
    const chord = async () => {
      expect(await isRegistered()).toBe(true);
      if (win32)
        await app.evaluate(({ BrowserWindow }) => {
          const w = BrowserWindow.getAllWindows()[0]!;
          w.setAlwaysOnTop(true, 'screen-saver');
          w.show();
          w.focus();
        });
      try {
        await execFileP(keyCommand[0], keyCommand[1], { timeout: 30_000 });
      } catch (e) {
        if ((e as { code?: number }).code === 3) return false;
        throw e;
      }
      return true;
    };
    await app.evaluate(({ app: a, BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      w.show();
      a.focus({ steal: true });
      w.focus();
    });

    if (!(await chord())) {
      test.skip(
        true,
        win32
          ? 'the recorder window could not be brought to the front'
          : 'terminal is not allowed to post CGEvents (Accessibility)',
      );
      return;
    }
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'selecting_source', {
      timeout: 10_000,
    });
    if (!(await waitForSources(page))) {
      note(NO_SOURCES_MESSAGE);
      return;
    }
    await chord();
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'countdown', {
      timeout: 10_000,
    });
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'recording', {
      timeout: 15_000,
    });
    await page.waitForTimeout(3000);
    await chord();
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'completed', {
      timeout: 30_000,
    });
    const entries = await finishedProjects(l.recordings);
    expect(entries).toHaveLength(1);
    const manifest = parseManifest(
      await readFile(join(l.recordings, entries[0]!, 'project.json'), 'utf8'),
    );
    if (!manifest.ok) throw new Error(manifest.message);
    expect(manifest.value.recording.stopReason).toBe('shortcut');
    expect(manifest.value.recording.durationMs).toBeGreaterThan(2000);
    console.log(
      `shortcut recording saved: ${manifest.value.recording.durationMs.toFixed(0)} ms, stop=${manifest.value.recording.stopReason}`,
    );
  } catch (e) {
    console.log(l.logs.join('\n'));
    throw e;
  } finally {
    await l.close();
    await rm(binDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- window capture

test('window capture records a window and disables auto-zoom with a reason', async () => {
  test.setTimeout(120_000);
  const l = await launch();
  try {
    const { page, app } = l;
    // A dedicated target window (our own process, distinct title) so the test
    // never records another application's content.
    await app.evaluate(async ({ BrowserWindow }) => {
      const w = new BrowserWindow({
        width: 640,
        height: 400,
        x: 40,
        y: 60,
        title: 'SF E2E Target',
        backgroundColor: '#3355ff',
        webPreferences: { sandbox: true, contextIsolation: true },
      });
      w.on('page-title-updated', (e) => e.preventDefault());
      await w.loadURL(
        'data:text/html,<body style="margin:0;background:linear-gradient(90deg,%23f33,%2333f)"><h1 style="color:white">SF E2E Target</h1></body>',
      );
      w.showInactive();
    });
    if (!(await openPickerAndWaitForSources(page))) {
      note(NO_SOURCES_MESSAGE);
      test.skip(true, NO_SOURCES_MESSAGE);
      return;
    }
    await page.getByRole('button', { name: 'Windows' }).click();
    const target = page.locator('[data-testid="source-card"][data-kind="window"]', {
      hasText: 'SF E2E Target',
    });
    await expect
      .poll(
        async () => {
          if ((await target.count()) > 0) return true;
          await page.getByRole('button', { name: 'Refresh sources' }).click();
          return false;
        },
        { timeout: 20_000, intervals: [1000] },
      )
      .toBe(true);
    await target.first().click();
    await expect(page.getByTestId('tracking-status')).toContainText(
      'Not available for window captures',
    );
    await expect(page.getByTestId('toggle-track-input')).toBeDisabled();
    await page.getByTestId('start-recording').click();
    await expect
      .poll(
        async () => {
          if (await page.getByTestId('error-message').isVisible())
            throw new Error(await page.getByTestId('error-message').innerText());
          return page.getByTestId('app').getAttribute('data-state');
        },
        { timeout: 20_000 },
      )
      .toBe('recording');
    await page.waitForTimeout(3000);
    await page.getByTestId('stop-recording').click();
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'completed', {
      timeout: 30_000,
    });
    const entries = await finishedProjects(l.recordings);
    expect(entries).toHaveLength(1);
    const manifest = parseManifest(
      await readFile(join(l.recordings, entries[0]!, 'project.json'), 'utf8'),
    );
    if (!manifest.ok) throw new Error(manifest.message);
    const m = manifest.value;
    console.log('window capture', m.source, m.capabilities, m.recording.durationMs);
    expect(m.source.kind).toBe('window');
    expect(m.source.name).toContain('SF E2E Target');
    expect(m.capabilities.autoZoom).toBe('unavailable');
    expect(m.capabilities.autoZoomReason).toBeTruthy();
    expect(m.files.events).toBeNull();
    expect(m.recording.durationMs).toBeGreaterThan(2000);
  } catch (e) {
    console.log(l.logs.join('\n'));
    throw e;
  } finally {
    await l.close();
  }
});
