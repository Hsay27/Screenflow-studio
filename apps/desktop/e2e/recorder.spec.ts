/**
 * End-to-end recording test against the BUILT app (run `pnpm test:e2e`).
 * Records a real display: on macOS the launching app (Terminal/IDE or
 * Electron) must have Screen Recording permission. Microphone uses
 * Chromium's fake audio device so no real mic is needed.
 */
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { execFile, spawn } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { parseEvents, parseManifest } from '@screenflow/project-format';
import { readWebmDurationMs } from '../src/main/webm-duration';

const execFileP = promisify(execFile);

const appDir = resolve(__dirname, '..');

/** Test-only main-process introspection (set by main when SCREENFLOW_E2E=1). */
interface E2EHooks {
  inputHookRunning(): boolean;
  trackingStatus(): { hookRunning: boolean; polling: boolean; clicks: boolean } | null;
}
function e2eState(app: ElectronApplication) {
  return app.evaluate(() => {
    const h = (globalThis as unknown as { __screenflowE2E: E2EHooks }).__screenflowE2E;
    return { hookRunning: h.inputHookRunning(), tracking: h.trackingStatus() };
  });
}

async function failIfError(page: Page): Promise<void> {
  if (await page.getByTestId('error-message').isVisible()) {
    throw new Error(`Recorder error: ${await page.getByTestId('error-message').innerText()}`);
  }
}

test('record → pause → resume → stop produces a valid project', async () => {
  const recordings = await mkdtemp(join(tmpdir(), 'sf-e2e-rec-'));
  const userData = await mkdtemp(join(tmpdir(), 'sf-e2e-ud-'));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      SCREENFLOW_RECORDINGS_DIR: recordings,
      SCREENFLOW_USER_DATA: userData,
      SCREENFLOW_FAKE_MEDIA: '1',
      SCREENFLOW_E2E: '1',
    },
  });
  const logs: string[] = [];
  try {
    const page = await app.firstWindow();
    page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'idle');

    await page.getByTestId('new-recording').click();
    await expect(page.getByTestId('source-card').first()).toBeVisible({ timeout: 15_000 });

    // Pick the fake microphone if one is listed.
    const mic = page.getByLabel('Microphone');
    const micOptions = await mic.locator('option').count();
    const useMic = micOptions > 1;
    if (useMic) await mic.selectOption({ index: 1 });

    await page.getByTestId('start-recording').click();
    await expect
      .poll(
        async () => {
          await failIfError(page);
          return page.getByTestId('app').getAttribute('data-state');
        },
        { timeout: 20_000 },
      )
      .toBe('recording');

    await page.waitForTimeout(4000);
    await page.getByTestId('pause-resume').click();
    await expect(page.getByTestId('recording-state')).toHaveText('Paused');
    const pausedTimer = await page.getByTestId('timer').innerText();
    await page.waitForTimeout(2000);
    expect(await page.getByTestId('timer').innerText()).toBe(pausedTimer); // timer frozen while paused
    await page.getByTestId('pause-resume').click();
    await expect(page.getByTestId('recording-state')).toHaveText('Recording');
    await page.waitForTimeout(3000);
    await page.getByTestId('stop-recording').click();

    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'completed', {
      timeout: 30_000,
    });

    // The saved file must load and report the pause-free duration (~7 s).
    const meta = await page.getByTestId('result-video').evaluate(
      (v: HTMLVideoElement) =>
        new Promise<{ duration: number; width: number; height: number }>((res, rej) => {
          const done = () =>
            res({ duration: v.duration, width: v.videoWidth, height: v.videoHeight });
          if (v.readyState >= 1) done();
          v.addEventListener('loadedmetadata', done, { once: true });
          v.addEventListener('error', () => rej(new Error(`video error ${v.error?.code}`)), {
            once: true,
          });
        }),
    );
    console.log('result video metadata', meta);
    expect(meta.width).toBeGreaterThan(0);
    expect(meta.duration).toBeGreaterThan(5.5);
    expect(meta.duration).toBeLessThan(9);

    // Seeking through the sfmedia:// protocol must work (requires Cues + Range support).
    const seekedTo = await page.getByTestId('result-video').evaluate(
      (v: HTMLVideoElement) =>
        new Promise<number>((res, rej) => {
          const timer = setTimeout(() => rej(new Error('seek timed out')), 10_000);
          v.addEventListener('seeked', () => (clearTimeout(timer), res(v.currentTime)), {
            once: true,
          });
          v.currentTime = 5;
        }),
    );
    expect(seekedTo).toBeGreaterThan(4);

    // Verify on-disk project.
    const entries = (await readdir(recordings)).filter((e) => e !== '.inprogress');
    expect(entries).toHaveLength(1);
    const projectDir = join(recordings, entries[0]!);
    const files = await readdir(projectDir);
    console.log('project files', files);
    const manifest = parseManifest(await readFile(join(projectDir, 'project.json'), 'utf8'));
    if (!manifest.ok) throw new Error(manifest.message);
    expect(manifest.value.recording.pauses).toHaveLength(1);
    expect(manifest.value.recording.durationMs).toBeGreaterThan(5500);
    expect(files).toContain('screen.webm');
    expect(files).toContain('thumbnail.webp');
    if (useMic) expect(files).toContain('microphone.webm');
    // Cursor tracking is on by default for display captures.
    expect(files).toContain('events.json');
    expect(manifest.value.files.events).toBe('events.json');
    const events = parseEvents(await readFile(join(projectDir, 'events.json'), 'utf8'));
    if (!events.ok) throw new Error(events.message);
    expect(events.value.pointer.length).toBeGreaterThan(0);
    const lastT = events.value.pointer.at(-1)![0];
    expect(lastT).toBeLessThanOrEqual(manifest.value.recording.durationMs + 250);
    // Hook + polling are fully stopped once the recording is finalized.
    expect(await e2eState(app)).toEqual({ hookRunning: false, tracking: null });
    const header = new Uint8Array(await readFile(join(projectDir, 'screen.webm'))).subarray(
      0,
      65536,
    );
    const headerDuration = readWebmDurationMs(header);
    console.log(
      'WebM header duration (ms)',
      headerDuration,
      'manifest',
      manifest.value.recording.durationMs,
    );
    expect(headerDuration).not.toBeNull();

    // Decode a frame from the on-disk bytes and check it has real image content.
    const b64 = (await readFile(join(projectDir, 'screen.webm'))).toString('base64');
    const frame = await page.evaluate(
      (data) =>
        new Promise<{ variance: number; t: number }>((res, rej) => {
          const bin = atob(data);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          const v = document.createElement('video');
          v.muted = true;
          v.src = URL.createObjectURL(new Blob([arr], { type: 'video/webm' }));
          const timer = setTimeout(() => rej(new Error('decode timed out')), 10_000);
          v.addEventListener('loadedmetadata', () => (v.currentTime = 3), { once: true });
          v.addEventListener(
            'seeked',
            () => {
              clearTimeout(timer);
              const c = document.createElement('canvas');
              c.width = 160;
              c.height = 90;
              const ctx = c.getContext('2d')!;
              ctx.drawImage(v, 0, 0, c.width, c.height);
              const d = ctx.getImageData(0, 0, c.width, c.height).data;
              let sum = 0;
              let sq = 0;
              const n = d.length / 4;
              for (let i = 0; i < d.length; i += 4) {
                const l = (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
                sum += l;
                sq += l * l;
              }
              res({ variance: sq / n - (sum / n) ** 2, t: v.currentTime });
            },
            { once: true },
          );
        }),
      b64,
    );
    console.log('decoded frame', frame);
    expect(frame.variance).toBeGreaterThan(1); // not a blank/black frame

    // Optionally keep the project as a fixture for the web-import e2e test.
    if (process.env.SF_E2E_EXPORT_DIR) {
      await cp(projectDir, join(process.env.SF_E2E_EXPORT_DIR, entries[0]!), { recursive: true });
    }
    expect(await readdir(join(recordings, '.inprogress'))).toEqual([]);
  } catch (e) {
    console.log(logs.join('\n'));
    throw e;
  } finally {
    await app.close();
    await rm(recordings, { recursive: true, force: true });
    await rm(userData, { recursive: true, force: true });
  }
});

/**
 * Long-recording memory test (opt-in): SF_LONG_RECORDING_SECONDS=600 pnpm test:e2e -g long
 * Samples Electron process memory while recording and checks it stays bounded
 * (i.e. the recording is streamed to disk, not accumulated in RAM).
 */
test('long recording keeps memory bounded', async () => {
  const seconds = Number(process.env.SF_LONG_RECORDING_SECONDS ?? 0);
  test.skip(!seconds, 'set SF_LONG_RECORDING_SECONDS to run');
  test.setTimeout((seconds + 120) * 1000);
  const recordings = await mkdtemp(join(tmpdir(), 'sf-e2e-long-'));
  const userData = await mkdtemp(join(tmpdir(), 'sf-e2e-ud-'));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      SCREENFLOW_RECORDINGS_DIR: recordings,
      SCREENFLOW_USER_DATA: userData,
      SCREENFLOW_FAKE_MEDIA: '1',
      SCREENFLOW_E2E: '1',
    },
  });
  app
    .process()
    .on('exit', (code, signal) => console.log(`electron exited code=${code} signal=${signal}`));
  app.process().stderr?.on('data', (d) => {
    const line = String(d).trim();
    if (line && !/Deprecat|DevTools|Debugger/.test(line))
      console.log('[main:stderr]', line.slice(0, 500));
  });
  try {
    const page = await app.firstWindow();
    page.on('crash', () => console.log('renderer crashed'));
    page.on('close', () => console.log('page closed'));
    await page.getByTestId('new-recording').click();
    await expect(page.getByTestId('source-card').first()).toBeVisible({ timeout: 15_000 });
    const mic = page.getByLabel('Microphone');
    if ((await mic.locator('option').count()) > 1) await mic.selectOption({ index: 1 });
    await page.getByTestId('start-recording').click();
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'recording', {
      timeout: 20_000,
    });

    const samples: { t: number; totalMB: number; rendererMB: number; diskMB: number }[] = [];
    const t0 = Date.now();
    while (Date.now() - t0 < seconds * 1000) {
      await page.waitForTimeout(Math.min(30_000, seconds * 1000 - (Date.now() - t0)));
      const metrics = await app.evaluate(({ app }) =>
        app.getAppMetrics().map((m) => ({ type: m.type, kb: m.memory.workingSetSize })),
      );
      const inprogress = join(recordings, '.inprogress');
      let disk = 0;
      for (const d of await readdir(inprogress))
        for (const f of await readdir(join(inprogress, d)))
          disk += (await import('node:fs/promises').then((fs) => fs.stat(join(inprogress, d, f))))
            .size;
      const totalMB = metrics.reduce((n, m) => n + m.kb, 0) / 1024;
      const rendererMB =
        metrics.filter((m) => m.type === 'Tab').reduce((n, m) => n + m.kb, 0) / 1024;
      samples.push({
        t: Math.round((Date.now() - t0) / 1000),
        totalMB: Math.round(totalMB),
        rendererMB: Math.round(rendererMB),
        diskMB: Math.round(disk / 1024 / 1024),
      });
      console.log(JSON.stringify(samples.at(-1)));
    }
    await page.getByTestId('stop-recording').click();
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'completed', {
      timeout: 120_000,
    });
    const first = samples[0]!;
    const last = samples.at(-1)!;
    console.log(`memory first=${first.totalMB}MB last=${last.totalMB}MB; disk=${last.diskMB}MB`);
    // Memory growth must be far smaller than the data written to disk.
    expect(last.totalMB - first.totalMB).toBeLessThan(Math.max(150, last.diskMB * 0.25));
  } finally {
    await app.close();
    await rm(recordings, { recursive: true, force: true });
    await rm(userData, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- clicks + webcam

/** Compile the CGEvent helper (tries SDKs until one matches the compiler). */
async function buildMouseHelper(outDir: string): Promise<string> {
  const src = resolve(__dirname, 'helpers/mouse.swift');
  const out = join(outDir, 'mouse');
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
  throw new Error(`Could not compile mouse helper: ${String(lastErr)}`);
}

/**
 * Records ~8 s with fake mic + fake camera + system audio while a Swift helper
 * posts ≥10 REAL left clicks (≥600 ms apart) on the timer text inside the
 * recorder window (non-interactive; never outside the window). Verifies
 * events.json, click positions, webcam.webm and that the hook is stopped.
 */
test('records real clicks, cursor, webcam and system audio', async () => {
  test.setTimeout(240_000);
  const darwin = process.platform === 'darwin';
  const recordings = await mkdtemp(join(tmpdir(), 'sf-e2e-clk-'));
  const userData = await mkdtemp(join(tmpdir(), 'sf-e2e-ud-'));
  const binDir = await mkdtemp(join(tmpdir(), 'sf-e2e-bin-'));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      SCREENFLOW_RECORDINGS_DIR: recordings,
      SCREENFLOW_USER_DATA: userData,
      SCREENFLOW_FAKE_MEDIA: '1',
      SCREENFLOW_E2E: '1',
    },
  });
  const logs: string[] = [];
  try {
    const trusted = await app.evaluate(({ systemPreferences }) =>
      process.platform === 'darwin' ? systemPreferences.isTrustedAccessibilityClient(false) : false,
    );
    const win32 = process.platform === 'win32';
    // Windows needs no permission for a global mouse hook.
    const runClicks = (darwin && trusted) || win32;
    if (!runClicks)
      console.log('click part skipped (needs Windows, or macOS + Accessibility trust)');
    const helper = runClicks && darwin ? await buildMouseHelper(binDir) : null;

    const page = await app.firstWindow();
    page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'idle');
    await page.getByTestId('new-recording').click();
    await expect(page.getByTestId('source-card').first()).toBeVisible({ timeout: 15_000 });

    const mic = page.getByLabel('Microphone');
    if ((await mic.locator('option').count()) > 1) await mic.selectOption({ index: 1 });
    const cam = page.getByLabel('Camera');
    expect(await cam.locator('option').count()).toBeGreaterThan(1); // fake camera listed
    await cam.selectOption({ index: 1 });
    await page.getByTestId('toggle-system-audio').check();
    await expect(page.getByTestId('toggle-track-input')).toBeChecked();

    await page.getByTestId('start-recording').click();
    await expect
      .poll(
        async () => {
          await failIfError(page);
          return page.getByTestId('app').getAttribute('data-state');
        },
        { timeout: 20_000 },
      )
      .toBe('recording');
    await expect(page.getByTestId('webcam-preview')).toBeVisible();

    // Absolute screen-recorder start time as journaled by main (for the
    // absolute timebase check below).
    const inprog = join(recordings, '.inprogress');
    const sessionDir = join(inprog, (await readdir(inprog))[0]!);
    let screenStartAbsMs: number | undefined;
    await expect
      .poll(async () => {
        const j = JSON.parse(await readFile(join(sessionDir, 'session.json'), 'utf8')) as {
          timing?: { screenStartAbsMs?: number };
        };
        screenStartAbsMs = j.timing?.screenStartAbsMs;
        return typeof screenStartAbsMs;
      })
      .toBe('number');

    const during = await e2eState(app);
    console.log('tracking during recording', during);
    expect(during.tracking?.polling).toBe(true);
    if (runClicks) expect(during.hookRunning).toBe(true);

    // Safe click targets: points on the timer text, inside the recorder window.
    const content = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.getContentBounds(),
    );
    const box = (await page.getByTestId('timer').boundingBox())!;
    const targets = Array.from({ length: 11 }, (_, i) => ({
      x: Math.round(content.x + box.x + box.width * (0.25 + 0.05 * i)),
      y: Math.round(content.y + box.y + box.height * (i % 2 ? 0.35 : 0.65)),
    }));
    const windowBounds = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.getBounds(),
    );
    for (const t of targets) {
      expect(t.x).toBeGreaterThan(windowBounds.x);
      expect(t.x).toBeLessThan(windowBounds.x + windowBounds.width);
      expect(t.y).toBeGreaterThan(windowBounds.y);
      expect(t.y).toBeLessThan(windowBounds.y + windowBounds.height);
    }

    const posted: { i: number; x: number; y: number; downEpochMs: number }[] = [];
    const t0 = Date.now();
    let mouseCommand: { file: string; args: string[] } | null = null;
    if (helper) {
      mouseCommand = { file: helper, args: ['700', ...targets.map((t) => `${t.x},${t.y}`)] };
    } else if (runClicks && win32) {
      // Keep the recorder above every other window while it is clicked, and
      // hand the helper physical pixels (DIP × display scale) plus the
      // recorder's process id: it refuses to click any other program's window.
      await app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0]!;
        w.setAlwaysOnTop(true, 'screen-saver');
        w.focus();
      });
      const physical = await app.evaluate(
        ({ screen }, pts) => pts.map((p) => screen.dipToScreenPoint(p)),
        targets,
      );
      // The process that owns the window (Electron's main process), which is
      // not necessarily the one Playwright spawned.
      const ownerPid = await app.evaluate(() => process.pid);
      mouseCommand = {
        file: 'powershell.exe',
        args: [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          resolve(__dirname, 'helpers/mouse-win.ps1'),
          '700',
          String(ownerPid),
          ...physical.map((p) => `${Math.round(p.x)}:${Math.round(p.y)}`),
        ],
      };
    }
    if (mouseCommand) {
      const { file, args } = mouseCommand;
      await page.waitForTimeout(500);
      await new Promise<void>((res, rej) => {
        const child = spawn(file, args);
        let buf = '';
        child.stdout.on('data', (d) => {
          buf += String(d);
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) {
            posted.push(JSON.parse(buf.slice(0, nl)));
            buf = buf.slice(nl + 1);
          }
        });
        child.stderr.on('data', (d) => logs.push(`[mouse] ${String(d)}`));
        child.on('error', rej);
        child.on('exit', (code) => (code === 0 ? res() : rej(new Error(`mouse exit ${code}`))));
      });
    }
    // Total recording ≈ 8 s+.
    await page.waitForTimeout(Math.max(500, 8000 - (Date.now() - t0)));
    await page.getByTestId('stop-recording').click();
    await expect(page.getByTestId('app')).toHaveAttribute('data-state', 'completed', {
      timeout: 60_000,
    });
    expect(await e2eState(app)).toEqual({ hookRunning: false, tracking: null });

    // ---- on-disk project
    const entries = (await readdir(recordings)).filter((e) => e !== '.inprogress');
    expect(entries).toHaveLength(1);
    const projectDir = join(recordings, entries[0]!);
    const files = (await readdir(projectDir)).sort();
    console.log('project files', files);
    const manifest = parseManifest(await readFile(join(projectDir, 'project.json'), 'utf8'));
    if (!manifest.ok) throw new Error(manifest.message);
    const m = manifest.value;
    console.log('inputTracking', m.inputTracking, 'capabilities', m.capabilities);
    console.log(
      'tracks',
      m.tracks.map((t) => `${t.kind}:${t.file}:${t.durationMs.toFixed(0)}ms:${t.bytes}B`),
    );
    expect(files).toEqual(expect.arrayContaining(['events.json', 'screen.webm', 'webcam.webm']));
    expect(m.files.events).toBe('events.json');
    expect(m.inputTracking.enabled).toBe(true);
    expect(m.inputTracking.pointer).toBe(true);
    expect(m.capabilities.autoZoom).toBe('available');
    const webcam = m.tracks.find((t) => t.kind === 'webcam');
    expect(webcam?.video?.width).toBeGreaterThan(0);
    expect(webcam?.video?.width).toBeLessThanOrEqual(1280);
    expect(webcam?.video?.height).toBeLessThanOrEqual(720);
    if (darwin) {
      // Observed supported on macOS 26 + Electron 45 (ScreenCaptureKit loopback).
      expect(files).toContain('system-audio.webm');
      expect(m.capabilities.systemAudio).toBe(true);
    }

    const events = parseEvents(await readFile(join(projectDir, 'events.json'), 'utf8'));
    if (!events.ok) throw new Error(events.message);
    const ev = events.value;
    console.log(
      `events: pointer=${ev.pointer.length} clicks=${ev.clicks.length} scroll=${ev.scroll.length} geometry=${ev.geometry.length}`,
    );
    expect(ev.pointer.length).toBeGreaterThan(20);
    console.log(`first pointer sample at t=${ev.pointer[0]![0]} ms`);
    expect(ev.pointer[0]![0]).toBeLessThan(500); // sampled as soon as the media starts

    if (runClicks) {
      expect(m.inputTracking.clicks).toBe(true);
      const bounds = m.source.display!.bounds;
      const downs = ev.clicks.filter((c) => c.phase === 'down' && c.button === 'left');
      const ups = ev.clicks.filter((c) => c.phase === 'up' && c.button === 'left');
      console.log(`posted=${posted.length} downs=${downs.length} ups=${ups.length}`);
      expect(posted.length).toBe(targets.length);
      expect(downs.length).toBeGreaterThanOrEqual(10);
      expect(ups.length).toBeGreaterThanOrEqual(10);
      // Match each posted click (in order) to a recorded down click.
      const TOL = 0.01; // normalized units (≈15 px on a 1512-pt-wide display)
      let j = 0;
      let maxErr = 0;
      const matched: { posted: number; t: number }[] = [];
      for (const p of posted) {
        // Compare in DIP (the target list); the Windows helper reports physical pixels.
        const target = targets[p.i]!;
        const ex = (target.x - bounds.x) / bounds.width;
        const ey = (target.y - bounds.y) / bounds.height;
        while (j < downs.length) {
          const d = downs[j++]!;
          const errN = Math.max(Math.abs(d.x - ex), Math.abs(d.y - ey));
          if (errN <= TOL) {
            maxErr = Math.max(maxErr, errN);
            matched.push({ posted: p.downEpochMs, t: d.t });
            break;
          }
        }
      }
      console.log(
        `matched ${matched.length}/${posted.length} clicks, max position error ${maxErr.toFixed(5)} (normalized), ${(maxErr * bounds.width).toFixed(2)} pt`,
      );
      expect(matched.length).toBe(posted.length);
      // Timebase check: spacing between clicks in events.json matches the
      // spacing at which they were posted.
      let maxDt = 0;
      for (let k = 1; k < matched.length; k++) {
        const a = matched[k]!.t - matched[k - 1]!.t;
        const b = matched[k]!.posted - matched[k - 1]!.posted;
        maxDt = Math.max(maxDt, Math.abs(a - b));
      }
      console.log(`max click-spacing timing error ${maxDt.toFixed(1)} ms`);
      expect(maxDt).toBeLessThan(100);
      // Absolute check (no pauses in this test): t ≈ postedEpoch − screenStart + offset.
      const offset = m.tracks.find((t) => t.kind === 'screen')!.offsetMs;
      const absErr = Math.max(
        ...matched.map((x) => Math.abs(x.t - (x.posted - screenStartAbsMs! + offset))),
      );
      console.log(`max absolute click timing error ${absErr.toFixed(1)} ms`);
      expect(absErr).toBeLessThan(100);
      for (const d of downs) expect(d.t).toBeLessThanOrEqual(m.recording.durationMs + 250);
    }

    // ---- webcam.webm decodes and plays
    const b64 = (await readFile(join(projectDir, 'webcam.webm'))).toString('base64');
    const cam1 = await page.evaluate(
      (data) =>
        new Promise<{ duration: number; width: number; height: number; played: number }>(
          (res, rej) => {
            const bin = atob(data);
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            const v = document.createElement('video');
            v.muted = true;
            v.src = URL.createObjectURL(new Blob([arr], { type: 'video/webm' }));
            const timer = setTimeout(() => rej(new Error('webcam decode timed out')), 15_000);
            v.addEventListener(
              'loadedmetadata',
              () => {
                void v.play().then(() =>
                  setTimeout(() => {
                    clearTimeout(timer);
                    res({
                      duration: v.duration,
                      width: v.videoWidth,
                      height: v.videoHeight,
                      played: v.currentTime,
                    });
                    v.pause();
                  }, 700),
                );
              },
              { once: true },
            );
            v.addEventListener('error', () => rej(new Error(`webcam error ${v.error?.code}`)), {
              once: true,
            });
          },
        ),
      b64,
    );
    console.log('webcam.webm', cam1);
    expect(cam1.width).toBeGreaterThan(0);
    expect(cam1.duration).toBeGreaterThan(6);
    expect(cam1.played).toBeGreaterThan(0.3);

    if (process.env.SF_E2E_EXPORT_DIR) {
      await cp(projectDir, join(process.env.SF_E2E_EXPORT_DIR, entries[0]!), { recursive: true });
      console.log('exported fixture to', join(process.env.SF_E2E_EXPORT_DIR, entries[0]!));
    }
    expect(await readdir(join(recordings, '.inprogress'))).toEqual([]);
  } catch (e) {
    console.log(logs.join('\n'));
    throw e;
  } finally {
    await app.close();
    await rm(recordings, { recursive: true, force: true });
    await rm(userData, { recursive: true, force: true });
    await rm(binDir, { recursive: true, force: true });
  }
});
