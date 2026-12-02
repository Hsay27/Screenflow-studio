/**
 * Web editor end-to-end test against a REAL recorder project (with clicks).
 *   SF_FIXTURE_PROJECT=<recorded project folder> pnpm --filter @screenflow/web test:e2e
 * Uses the locally installed Google Chrome.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';

const fixture = process.env.SF_FIXTURE_PROJECT;

async function canvasStats(page: Page) {
  return page.getByTestId('preview-canvas').evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext('2d')!;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    let sq = 0;
    const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      const l = (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
      sum += l;
      sq += l * l;
    }
    const px = (x: number, y: number) =>
      Array.from(
        ctx.getImageData(Math.floor(x * c.width), Math.floor(y * c.height), 1, 1).data.slice(0, 3),
      );
    return {
      w: c.width,
      h: c.height,
      variance: sq / n - (sum / n) ** 2,
      corner: px(0.01, 0.01),
      center: px(0.5, 0.5),
    };
  });
}

test('import → auto zoom → edit → persist → export → AI auto edit', async ({
  page,
  request,
}, testInfo) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT to a recorded project folder');
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  // ---- import
  await page.goto('/');
  await page.getByTestId('folder-input').setInputFiles(fixture!);
  await page.waitForURL(/\/editor\//, { timeout: 30_000 });
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });

  // ---- auto zoom generated from real clicks
  const clicks = await page.getByTestId('tl-click').count();
  const zooms = await page.getByTestId('tl-zoom').count();
  console.log('clicks on timeline', clicks, 'auto zoom segments', zooms);
  expect(clicks).toBeGreaterThan(0);
  expect(zooms).toBeGreaterThan(0);

  // ---- preview renders real pixels with the default dark gradient background
  await page.waitForTimeout(1500);
  const s0 = await canvasStats(page);
  console.log('preview stats', s0);
  expect(s0.variance).toBeGreaterThan(5);
  expect(Math.max(...s0.corner)).toBeLessThan(80); // dark gradient corner

  // ---- playback advances
  await page.getByTestId('play').click();
  await page.waitForTimeout(1200);
  await page.getByTestId('play').click();
  const t = await page.getByTestId('time').innerText();
  console.log('time after play', t);
  expect(t.startsWith('00:00.00')).toBe(false);

  // ---- background preset changes the rendered frame
  await page.getByTestId('tool-background').click();
  await page.getByRole('button', { name: 'Orange gradient' }).click();
  await page.waitForTimeout(400);
  const s1 = await canvasStats(page);
  console.log('after orange bg corner', s1.corner);
  expect(s1.corner[0]!).toBeGreaterThan(150); // orange-ish red channel

  // ---- aspect ratio 9:16 (fit, not stretch)
  await page.getByLabel('Aspect ratio').selectOption('9:16');
  await page.waitForTimeout(400);
  const s2 = await canvasStats(page);
  console.log('9:16 canvas', s2.w, s2.h);
  expect(s2.h / s2.w).toBeCloseTo(16 / 9, 1);

  // ---- split at playhead, delete second clip, undo
  const ruler = page.getByTestId('ruler');
  const rb = (await ruler.boundingBox())!;
  await page.mouse.click(rb.x + 92 + 3 * 80 + 2, rb.y + rb.height / 2); // ~3s at 80px/s
  await page.getByTestId('split').click();
  await expect(page.getByTestId('tl-clip')).toHaveCount(2);
  await page
    .getByTestId('tl-clip')
    .nth(1)
    .click({ position: { x: 30, y: 10 } });
  await page.getByTestId('delete-selection').click();
  await expect(page.getByTestId('tl-clip')).toHaveCount(1);
  await page.keyboard.press('Meta+z');
  await expect(page.getByTestId('tl-clip')).toHaveCount(2);

  // ---- manual zoom
  const before = await page.getByTestId('tl-zoom').count();
  await page.getByTestId('add-zoom').click();
  await expect(page.getByTestId('tl-zoom')).toHaveCount(before + 1);

  // ---- autosave + reload restores state
  await expect(page.getByTestId('save-status')).toContainText('Saved', { timeout: 5000 });
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('tl-clip')).toHaveCount(2);
  await expect(page.getByTestId('tl-zoom')).toHaveCount(before + 1);
  await expect(page.getByLabel('Aspect ratio')).toHaveValue('9:16');

  // ---- export MP4 (in-memory path) with automatic validation
  await page.getByTestId('export-open').click();
  await expect(page.getByTestId('export-summary')).toContainText('supported by this browser', {
    timeout: 15_000,
  });
  console.log('export plan:', await page.getByTestId('export-summary').innerText());
  await page.getByLabel('Resolution').selectOption('720p');
  await page.getByTestId('start-export-memory').click();
  await expect(page.getByTestId('export-validation')).toBeVisible({ timeout: 180_000 });
  const report = await page.getByTestId('export-validation').innerText();
  console.log('validation report:\n' + report);
  console.log('export result:', await page.getByTestId('export-result').innerText());
  await expect(page.getByTestId('export-validation')).toHaveAttribute('data-ok', 'true');

  // Independent check of the produced file in Node (container metadata).
  const b64 = await page.getByTestId('export-video').evaluate(async (v: HTMLVideoElement) => {
    const buf = new Uint8Array(await (await fetch(v.src)).arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000)
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
  });
  const bytes = Buffer.from(b64, 'base64');
  await mkdir(testInfo.outputDir, { recursive: true });
  const out = join(testInfo.outputDir, 'export.mp4');
  await writeFile(out, bytes);
  const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  const at = await input.getPrimaryAudioTrack();
  const dur = await input.computeDuration();
  console.log('node check:', {
    file: out,
    bytes: bytes.length,
    container: (await input.getFormat()).name,
    video: vt && `${vt.codec} ${vt.displayWidth}x${vt.displayHeight}`,
    audio: at && `${at.codec} ${at.sampleRate}Hz`,
    durationS: dur,
  });
  expect(vt?.displayWidth).toBe(720);
  expect(vt?.displayHeight).toBe(1280);
  // Audio is exported whenever the recording has any (mic / system / embedded).
  const fixtureManifest = JSON.parse(await readFile(join(fixture!, 'project.json'), 'utf8'));
  const hasAudio = fixtureManifest.tracks.some(
    (t: { kind: string; mimeType: string }) =>
      t.kind !== 'screen' || /opus|mp4a|aac/.test(t.mimeType),
  );
  if (hasAudio) expect(at).not.toBeNull();

  // ---- AI panel: offline Auto Edit (no API key configured) → proposal → apply → undo
  const api = await (await request.get('/api/ai')).json();
  console.log('AI route status', api);
  await page.getByTestId('ai-toggle').click();
  await expect(page.getByTestId('ai-panel')).toBeVisible();
  await page.getByLabel('Auto edit style').selectOption('social-media-reel');
  await page.getByTestId('auto-edit').click();
  await expect(page.getByTestId('proposal-actions')).toBeVisible({ timeout: 60_000 });
  console.log('auto edit proposal:\n' + (await page.getByTestId('ai-transcript').innerText()));
  await page.getByTestId('proposal-apply').click();
  await expect(page.getByTestId('proposal-actions')).toHaveCount(0);
  await page.getByTitle('Undo last AI edit').click();
  await expect(page.getByTestId('toast')).toContainText('Reverted AI edit');

  expect(errors).toEqual([]);
});

test('AI route rejects cross-origin and reports missing credentials honestly', async ({
  request,
}) => {
  const cross = await request.post('/api/ai', {
    headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
    data: { messages: [{ role: 'user', content: 'hi' }] },
  });
  expect(cross.status()).toBe(403);
  const same = await request.post('/api/ai', {
    headers: { origin: 'http://localhost:3100', 'content-type': 'application/json' },
    data: { messages: [{ role: 'user', content: 'hi' }] },
  });
  const body = await same.json();
  console.log('same-origin without key →', same.status(), body);
  if (!process.env.ANTHROPIC_API_KEY) expect(same.status()).toBe(401);
  const bad = await request.post('/api/ai', {
    headers: { origin: 'http://localhost:3100', 'content-type': 'application/json' },
    data: { messages: [{ role: 'system', content: 'x' }] },
  });
  expect(bad.status()).toBe(400);
});

test('rejects a folder without project.json', async ({ page }, testInfo) => {
  const { mkdir: mk, mkdtemp, writeFile: wf } = await import('node:fs/promises');
  await mk(testInfo.outputDir, { recursive: true });
  const dir = await mkdtemp(join(testInfo.outputDir, 'bad-'));
  await wf(join(dir, 'random.txt'), 'hello');
  await page.goto('/');
  await page.getByTestId('folder-input').setInputFiles(dir);
  await expect(page.getByTestId('import-error')).toContainText('No project.json found');
});

/**
 * Agent loop with a SCRIPTED model (the /api/ai route is intercepted; no real
 * Claude call). Exercises the real browser tool executor: frame extraction,
 * cursor data, validated staging, error round-trips, proposal, approval gate.
 */
test('AI agent loop executes tools locally and stages an approvable plan (scripted model)', async ({
  page,
}) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(120_000);
  const requests: { messages: { role: string; content: unknown }[] }[] = [];
  const script = [
    {
      content: [
        { type: 'text', text: 'Let me look at the recording.' },
        { type: 'tool_use', id: 't1', name: 'get_project_info', input: {} },
        { type: 'tool_use', id: 't2', name: 'get_contact_sheet', input: { count: 4 } },
      ],
      stop_reason: 'tool_use',
    },
    {
      content: [
        { type: 'tool_use', id: 't3', name: 'get_cursor_events', input: {} },
        {
          type: 'tool_use',
          id: 't4',
          name: 'add_zoom',
          input: {
            zoom: { start: 1000, end: 3000, x: 0.5, y: 0.5, scale: 2, type: 'manual' },
            origin: 'ai',
          },
        },
        {
          type: 'tool_use',
          id: 't5',
          name: 'set_background',
          input: { background: { kind: 'gradient', from: '#7c3aed', to: '#2e1065' } },
        },
        {
          type: 'tool_use',
          id: 't6',
          name: 'add_zoom',
          input: { zoom: { start: 999999, end: 1000500 } },
        },
      ],
      stop_reason: 'tool_use',
    },
    {
      content: [
        { type: 'tool_use', id: 't7', name: 'preview_edits', input: { timestamps_ms: [2000] } },
        { type: 'tool_use', id: 't8', name: 'render_video', input: { format: 'mp4' } },
      ],
      stop_reason: 'tool_use',
    },
    {
      content: [
        { type: 'text', text: 'Staged a 2× zoom at 1–3 s and a purple gradient background.' },
      ],
      stop_reason: 'end_turn',
    },
  ];
  await page.route('**/api/ai', async (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ json: { configured: true, model: 'scripted-test-model' } });
    requests.push(route.request().postDataJSON());
    const r = script[requests.length - 1] ?? {
      content: [{ type: 'text', text: 'done' }],
      stop_reason: 'end_turn',
    };
    const final = { ...r, stop_details: null, model: 'scripted', usage: {} };
    if (requests.length === script.length) {
      // Last step uses the streaming (SSE) transport, like the real route.
      const text =
        (r.content.find((b) => b.type === 'text') as { text?: string } | undefined)?.text ?? '';
      const deltas = text.match(/.{1,12}/g) ?? [];
      const body =
        deltas.map((d) => `event: delta\ndata: ${JSON.stringify({ text: d })}\n\n`).join('') +
        `event: message\ndata: ${JSON.stringify(final)}\n\n`;
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body });
    }
    return route.fulfill({ json: final });
  });

  await page.goto('/');
  await page.getByTestId('folder-input').setInputFiles(fixture!);
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
  const zoomsBefore = await page.getByTestId('tl-zoom').count();
  await page.getByTestId('ai-toggle').click();
  await page
    .getByTestId('ai-input')
    .fill('Zoom into the first interaction and use a purple background');
  await page.getByRole('button', { name: 'Send' }).click();

  // render_video must wait for explicit approval.
  await expect(page.getByTestId('ai-export-approval')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByTestId('proposal-actions')).toBeVisible({ timeout: 60_000 });
  console.log('transcript:\n' + (await page.getByTestId('ai-transcript').innerText()));

  // Inspect what the browser sent back as tool results.
  const toolResults = (i: number) =>
    requests[i]!.messages.at(-1)!.content as {
      type: string;
      tool_use_id: string;
      is_error?: boolean;
      content: unknown;
    }[];
  const r1 = toolResults(1);
  const sheet = r1.find((b) => b.tool_use_id === 't2')!;
  console.log('contact sheet result:', JSON.stringify(sheet.content).slice(0, 300));
  expect((sheet.content as { type: string }[]).some((c) => c.type === 'image')).toBe(true);
  const info = JSON.parse(r1.find((b) => b.tool_use_id === 't1')!.content as string);
  expect(info.interactionData.clicks).toBeGreaterThan(0);
  const r2 = toolResults(2);
  expect(r2.find((b) => b.tool_use_id === 't4')!.is_error).toBeUndefined();
  expect(r2.find((b) => b.tool_use_id === 't6')!.is_error).toBe(true);
  console.log('invalid op result:', r2.find((b) => b.tool_use_id === 't6')!.content);
  const r3 = toolResults(3);
  expect(
    (r3.find((b) => b.tool_use_id === 't7')!.content as { type: string }[]).some(
      (c) => c.type === 'image',
    ),
  ).toBe(true);
  expect(String(r3.find((b) => b.tool_use_id === 't8')!.content)).toContain('declined');
  // Assistant content was passed back unchanged (append-only history).
  expect(requests[1]!.messages[1]).toEqual({ role: 'assistant', content: script[0]!.content });

  // Proposal preview is not applied until approved.
  await expect(page.getByTestId('tl-zoom')).toHaveCount(zoomsBefore + 1); // preview shows staged zoom
  await page.getByTestId('proposal-apply').click();
  await expect(page.getByTestId('tl-zoom')).toHaveCount(zoomsBefore + 1);
  await page.keyboard.press('Meta+z');
  await expect(page.getByTestId('tl-zoom')).toHaveCount(zoomsBefore);
});
