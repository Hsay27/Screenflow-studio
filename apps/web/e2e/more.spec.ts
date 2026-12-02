/**
 * Additional editor e2e tests (real recording fixture, installed Chrome):
 * desktop-bridge import, timeline drag/resize, WebM export + cancel, 4K plan,
 * audio enhancement export, and local Whisper transcription of real speech.
 */
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const fixture = process.env.SF_FIXTURE_PROJECT;

async function importFixture(page: Page, dir = fixture!) {
  await page.goto('/');
  await page.getByTestId('folder-input').setInputFiles(dir);
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
}

/** Minimal stand-in implementing the desktop LocalBridge contract (docs/DESKTOP_BRIDGE.md). */
async function startBridgeStub(
  dir: string,
  token: string,
  projectId: string,
  origin: string,
): Promise<{ server: Server; port: number; hits: string[] }> {
  const manifest = JSON.parse(await readFile(join(dir, 'project.json'), 'utf8'));
  const allowed = new Set<string>([
    'project.json',
    ...manifest.tracks.map((t: { file: string }) => t.file),
    ...Object.values(manifest.files).filter(Boolean),
  ] as string[]);
  const hits: string[] = [];
  const server = createServer(async (req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const cors = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'authorization',
      'access-control-allow-methods': 'GET, OPTIONS',
      vary: 'Origin',
    };
    if (req.headers.origin !== origin) return void res.writeHead(403).end();
    if (req.method === 'OPTIONS') return void res.writeHead(204, cors).end();
    if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401, cors).end();
    const m = /^\/v1\/projects\/([^/]+)\/(manifest|files\/(.+))$/.exec(req.url ?? '');
    if (!m || decodeURIComponent(m[1]!) !== projectId) return void res.writeHead(404, cors).end();
    const file = m[2] === 'manifest' ? 'project.json' : decodeURIComponent(m[3]!);
    if (!allowed.has(file)) return void res.writeHead(404, cors).end();
    const data = await readFile(join(dir, file)).catch(() => null);
    if (!data) return void res.writeHead(404, cors).end();
    res
      .writeHead(200, {
        ...cors,
        'content-type': file.endsWith('.json') ? 'application/json' : 'application/octet-stream',
        'content-length': data.length,
      })
      .end(data);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: (server.address() as { port: number }).port, hits };
}

test('direct import from the desktop bridge (token in fragment, cleared from URL)', async ({
  page,
}) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  const token = 'a'.repeat(64);
  const projectId = basename(fixture!); // the folder name (macOS or Windows path)
  const { server, port, hits } = await startBridgeStub(
    fixture!,
    token,
    projectId,
    'http://localhost:3100',
  );
  try {
    // Wrong token → clear error.
    await page.goto(
      `/?import=${projectId}#bridge=${port}&token=${'b'.repeat(64)}&project=${projectId}`,
    );
    await expect(page.getByTestId('bridge-card')).toBeVisible();
    expect(new URL(page.url()).hash).toBe('');
    await page.getByTestId('bridge-import').click();
    await expect(page.getByTestId('import-error')).toContainText('expired');
    // Valid token → editor opens with media pulled over loopback.
    await page.goto(`/?import=${projectId}#bridge=${port}&token=${token}&project=${projectId}`);
    await page.getByTestId('bridge-import').click();
    await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
    expect(await page.getByTestId('tl-click').count()).toBeGreaterThan(0);
    console.log(
      'bridge requests:',
      hits.filter((h) => h.startsWith('GET')).length,
      hits.slice(0, 4),
    );
  } finally {
    server.close();
  }
});

test('timeline drag and resize change zoom timing; 4K plan; WebM export with cancel', async ({
  page,
}) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(180_000);
  await importFixture(page);
  const zoom = page.getByTestId('tl-zoom').first();
  await zoom.click({ position: { x: 20, y: 10 } });
  const startInput = page.getByLabel('Start (source)');
  const endInput = page.getByLabel('End (source)');
  const s0 = Number(await startInput.inputValue());
  const e0 = Number(await endInput.inputValue());
  // Drag body −80px (= 1 s at 80 px/s) → both start and end move earlier.
  const b = (await zoom.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 - 80, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  const s1 = Number(await startInput.inputValue());
  const e1 = Number(await endInput.inputValue());
  console.log('drag', { s0, e0, s1, e1 });
  expect(s0 - s1).toBeGreaterThan(600);
  expect(Math.abs(e1 - s1 - (e0 - s0))).toBeLessThan(5);
  // Resize right edge −40px → end moves earlier, start unchanged.
  const b2 = (await page.getByTestId('tl-zoom').first().boundingBox())!;
  await page.mouse.move(b2.x + b2.width - 2, b2.y + b2.height / 2);
  await page.mouse.down();
  await page.mouse.move(b2.x + b2.width - 42, b2.y + b2.height / 2, { steps: 6 });
  await page.mouse.up();
  const s2 = Number(await startInput.inputValue());
  const e2 = Number(await endInput.inputValue());
  console.log('resize', { s2, e2 });
  expect(s2).toBe(s1);
  expect(e1 - e2).toBeGreaterThan(300);
  // Undo restores the pre-resize end.
  await page.keyboard.press('Meta+z');
  expect(Number(await endInput.inputValue())).toBe(e1);

  // 4K plan: either supported or an honest message.
  await page.getByTestId('export-open').click();
  await page.getByLabel('Resolution').selectOption('2160p');
  await expect(page.getByTestId('export-summary')).toContainText(
    /supported by this browser|cannot encode/,
    { timeout: 15_000 },
  );
  console.log('4K plan:', await page.getByTestId('export-summary').innerText());

  // WebM export: cancel mid-way, then complete.
  await page.getByLabel('Resolution').selectOption('720p');
  await page.getByLabel('Container').selectOption('webm');
  await expect(page.getByTestId('export-summary')).toContainText('VP9', { timeout: 15_000 });
  await page.getByTestId('start-export-memory').click();
  await expect(page.getByTestId('export-progress')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel export' }).click();
  await expect(page.getByText('Export cancelled.')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('start-export-memory').click();
  await expect(page.getByTestId('export-validation')).toBeVisible({ timeout: 120_000 });
  console.log('webm validation:\n' + (await page.getByTestId('export-validation').innerText()));
  await expect(page.getByTestId('export-validation')).toHaveAttribute('data-ok', 'true');
  await expect(page.getByTestId('export-result')).toContainText('vp9');
});

test('audio enhancement (leveling + noise reduction + ducking) exports cleanly', async ({
  page,
}) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(120_000);
  await importFixture(page);
  await page.getByTestId('tool-audio').click();
  await page.getByRole('switch', { name: 'Automatic voice leveling' }).click();
  await page.getByRole('switch', { name: 'Noise reduction' }).click();
  await expect(page.getByRole('switch', { name: 'Automatic voice leveling' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.getByTestId('export-open').click();
  await page.getByLabel('Resolution').selectOption('720p');
  await page.getByTestId('start-export-memory').click();
  await expect(page.getByTestId('export-validation')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId('export-validation')).toHaveAttribute('data-ok', 'true');
  await expect(page.getByTestId('export-validation')).toContainText('Audio track');
});

test('local Whisper transcription of real speech → captions', async ({
  page,
  browserName,
}, testInfo) => {
  const speechOs = process.platform === 'darwin' || process.platform === 'win32';
  test.skip(
    !fixture || !speechOs || browserName !== 'chromium',
    'needs fixture + a speech synthesizer (macOS `say` or Windows System.Speech)',
  );
  test.setTimeout(420_000);
  // 1) Real speech audio from the OS speech synthesizer.
  const dir = await mkdtemp(join(tmpdir(), 'sf-speech-'));
  const wav = join(dir, 'speech.wav');
  const sentence = 'Welcome to the dashboard. Click export to save your video.';
  if (process.platform === 'win32')
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      resolve(__dirname, 'helpers/say-win.ps1'),
      wav,
      sentence,
    ]);
  else
    execFileSync('say', [
      '-v',
      'Samantha',
      '--file-format=WAVE',
      '--data-format=LEI16@48000',
      '-o',
      wav,
      sentence,
    ]);
  // 2) Encode it to WebM/Opus in Chrome with Mediabunny (no ffmpeg on this machine).
  await page.goto('/');
  const bundle = await readFile(
    resolve(__dirname, '../node_modules/mediabunny/dist/bundles/mediabunny.min.mjs'),
    'utf8',
  );
  const wavB64 = (await readFile(wav)).toString('base64');
  const webmB64 = await page.evaluate(
    async ({ bundle, wavB64 }) => {
      const url = URL.createObjectURL(new Blob([bundle], { type: 'text/javascript' }));
      const mb = await import(/* @vite-ignore */ url);
      const bytes = Uint8Array.from(atob(wavB64), (c) => c.charCodeAt(0));
      const input = new mb.Input({ source: new mb.BufferSource(bytes), formats: mb.ALL_FORMATS });
      const output = new mb.Output({
        format: new mb.WebMOutputFormat(),
        target: new mb.BufferTarget(),
      });
      const conv = await mb.Conversion.init({
        input,
        output,
        audio: { codec: 'opus', bitrate: 96000 },
      });
      await conv.execute();
      const out = new Uint8Array(output.target.buffer);
      let bin = '';
      for (let i = 0; i < out.length; i += 0x8000)
        bin += String.fromCharCode(...out.subarray(i, i + 0x8000));
      return btoa(bin);
    },
    { bundle, wavB64 },
  );
  // 3) Build a project whose microphone track is that speech.
  const proj = join(dir, 'speech-project');
  await cp(fixture!, proj, { recursive: true });
  const webm = Buffer.from(webmB64, 'base64');
  await writeFile(join(proj, 'microphone.webm'), webm);
  const manifest = JSON.parse(await readFile(join(proj, 'project.json'), 'utf8'));
  let mic = manifest.tracks.find((t: { kind: string }) => t.kind === 'microphone');
  if (!mic) {
    // Screen-only fixture: add a microphone track for the speech.
    mic = { id: 'mic', kind: 'microphone', file: 'microphone.webm', offsetMs: 0, durationMs: 4000 };
    manifest.tracks.push(mic);
  }
  mic.file = 'microphone.webm';
  mic.bytes = webm.length;
  mic.mimeType = 'audio/webm;codecs=opus';
  await writeFile(join(proj, 'project.json'), JSON.stringify(manifest, null, 2));
  console.log('speech fixture', proj, (await readdir(proj)).join(','), webm.length, 'bytes');

  // 4) Transcribe locally in the editor.
  await importFixture(page, proj);
  await page.getByTestId('tool-captions').click();
  await expect(page.getByTestId('transcribe-disclosure')).toContainText('never leaves');
  await page.getByLabel('Language').selectOption('en');
  await page.getByTestId('transcribe').click();
  await expect(page.getByTestId('transcript-text')).toBeVisible({ timeout: 400_000 });
  const transcript = await page.getByTestId('transcript-text').innerText();
  console.log(
    'transcript:',
    transcript,
    '|',
    await page.getByTestId('transcript-meta').innerText(),
  );
  expect(transcript.toLowerCase()).toMatch(/dashboard/);
  expect(transcript.toLowerCase()).toMatch(/export/);
  await page.getByTestId('transcript-to-captions').click();
  await expect.poll(() => page.getByTestId('tl-caption').count()).toBeGreaterThan(0);
  testInfo.annotations.push({ type: 'transcript', description: transcript });
});

test('4K 60 fps MP4 export (measured)', async ({ page }) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(600_000);
  await importFixture(page);
  await page.getByTestId('export-open').click();
  await page.getByLabel('Resolution').selectOption('2160p');
  await page.getByLabel('Frame rate').selectOption('60');
  await expect(page.getByTestId('export-summary')).toContainText('supported by this browser', {
    timeout: 15_000,
  });
  const t0 = Date.now();
  await page.getByTestId('start-export-memory').click();
  await expect(page.getByTestId('export-validation')).toBeVisible({ timeout: 560_000 });
  const result = await page.getByTestId('export-result').innerText();
  console.log(`4K60 export wall time ${((Date.now() - t0) / 1000).toFixed(1)}s →`, result);
  console.log(await page.getByTestId('export-validation').innerText());
  await expect(page.getByTestId('export-validation')).toHaveAttribute('data-ok', 'true');
  await expect(page.getByTestId('export-result')).toContainText('3840×2160');
});

/** Runs only when a real Claude API key is configured for the web server. */
test('REAL Claude: instruction → staged plan → apply', async ({ page, request }) => {
  const status = await (await request.get('/api/ai')).json();
  test.skip(
    !fixture || !status.configured,
    'needs SF_FIXTURE_PROJECT and ANTHROPIC_API_KEY in apps/web/.env.local',
  );
  test.setTimeout(400_000);
  await importFixture(page);
  await page.getByTestId('ai-toggle').click();
  await page
    .getByTestId('ai-input')
    .fill('Change the background to a dark purple gradient. Do not change anything else.');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('proposal-actions')).toBeVisible({ timeout: 360_000 });
  const transcript = await page.getByTestId('ai-transcript').innerText();
  console.log('REAL Claude transcript:\n' + transcript);
  expect(transcript).toMatch(/Background/);
  await page.getByTestId('proposal-apply').click();
  await expect(page.getByTestId('proposal-actions')).toHaveCount(0);
});

test('“Export to file…” streams to a file handle, validates, and offers Open/Share/Download', async ({
  page,
}) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(180_000);
  // Stand-in for the native save dialog: a real FileSystemFileHandle (OPFS) with the same writable API.
  await page.addInitScript(() => {
    (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async () => {
      const root = await navigator.storage.getDirectory();
      return root.getFileHandle('e2e-export.mp4', { create: true });
    };
  });
  await importFixture(page);
  await page.getByTestId('export-open').click();
  await page.getByLabel('Resolution').selectOption('720p');
  await expect(page.getByTestId('export-summary')).toContainText('supported by this browser', {
    timeout: 15_000,
  });
  await page.getByTestId('start-export').click();
  await expect(page.getByTestId('export-validation')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId('export-validation')).toHaveAttribute('data-ok', 'true');
  await expect(page.getByText(/Cannot close a locked stream/)).toHaveCount(0);
  await expect(page.getByTestId('export-video')).toBeVisible();
  await expect(page.getByTestId('open-export')).toBeVisible();
  await expect(page.getByTestId('share-export')).toBeVisible();
  const size = await page.evaluate(
    async () =>
      (
        await (
          await (await navigator.storage.getDirectory()).getFileHandle('e2e-export.mp4')
        ).getFile()
      ).size,
  );
  console.log('streamed file size', size);
  expect(size).toBeGreaterThan(100_000);
});
