/**
 * Claude Code ↔ editor connection.
 * 1) MCP path (what Claude Code in a terminal uses): a real MCP client starts
 *    the ScreenFlow MCP server over stdio and drives the open editor.
 * 2) In-app path with the REAL local Claude Code CLI (user's login, no API key):
 *    opt-in with SF_REAL_CLAUDE_CODE=1.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const fixture = process.env.SF_FIXTURE_PROJECT;

async function openWithBridge(page: Page) {
  await page.goto('/');
  await page.getByTestId('folder-input').setInputFiles(fixture!);
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('ai-toggle').click();
  await page.getByTestId('claude-bridge-toggle').click();
  await expect(page.getByTestId('claude-bridge-status')).toContainText('Connected', {
    timeout: 10_000,
  });
}

test('Claude Code MCP server drives the open editor (frames, staging, proposal)', async ({
  page,
}) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(120_000);
  await openWithBridge(page);
  const info = JSON.parse(
    await readFile(
      process.env.SCREENFLOW_BRIDGE_INFO ?? join(homedir(), '.screenflow', 'agent-bridge.json'),
      'utf8',
    ),
  );
  expect(info.url).toBe('http://localhost:3100');

  // Exactly how Claude Code launches it (reads ~/.screenflow/agent-bridge.json).
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(__dirname, '../mcp/screenflow-mcp.mjs')],
    env: { ...process.env } as Record<string, string>,
  });
  const client = new Client({ name: 'e2e-claude-code-stand-in', version: '1.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    console.log(
      'MCP tools:',
      tools.length,
      tools
        .slice(0, 6)
        .map((t) => t.name)
        .join(', '),
      '…',
    );
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        'screenflow_status',
        'get_project_info',
        'inspect_video_frames',
        'add_zoom',
        'propose_staged_edits',
      ]),
    );

    const status = (await client.callTool({ name: 'screenflow_status', arguments: {} })) as {
      content: { type: string; text?: string }[];
    };
    console.log('status:', status.content[0]?.text);
    expect(status.content[0]?.text).toContain('Connected');

    const info2 = (await client.callTool({ name: 'get_project_info', arguments: {} })) as {
      content: { type: string; text?: string }[];
    };
    const proj = JSON.parse(info2.content[0]!.text!);
    expect(proj.interactionData.clicks).toBeGreaterThan(0);

    const frames = (await client.callTool({
      name: 'inspect_video_frames',
      arguments: { timestamps_ms: [2000, 6000] },
    })) as {
      content: { type: string; data?: string; mimeType?: string }[];
    };
    const images = frames.content.filter((c) => c.type === 'image');
    console.log(
      'frames via MCP:',
      images.length,
      images
        .map((i) => `${i.mimeType} ${Math.round(((i.data?.length ?? 0) * 0.75) / 1024)}KB`)
        .join(', '),
    );
    expect(images).toHaveLength(2);

    const zoomsBefore = await page.getByTestId('tl-zoom').count();
    const staged = (await client.callTool({
      name: 'add_zoom',
      arguments: { zoom: { start: 1500, end: 3500, x: 0.5, y: 0.5, scale: 2 }, origin: 'ai' },
    })) as { content: { text?: string }[]; isError?: boolean };
    expect(staged.isError).toBeFalsy();
    await client.callTool({
      name: 'set_background',
      arguments: { background: { kind: 'gradient', from: '#3b0764', to: '#0f0a1e' } },
    });
    const bad = (await client.callTool({
      name: 'trim_clip',
      arguments: { start: 99999, end: 100000 },
    })) as { isError?: boolean; content: { text?: string }[] };
    expect(bad.isError).toBe(true);
    console.log('validation error returned to Claude Code:', bad.content[0]?.text);

    // Staged edits already show live on the timeline, before the proposal.
    await expect(page.getByTestId('ai-live-banner')).toBeVisible();
    await expect(page.getByTestId('tl-zoom')).toHaveCount(zoomsBefore + 1);
    const prop = (await client.callTool({
      name: 'propose_staged_edits',
      arguments: { summary: 'Zoom on first interaction + purple background' },
    })) as { content: { text?: string }[] };
    console.log('propose:', prop.content[0]?.text);
    await expect(page.getByTestId('proposal-actions')).toBeVisible();
    await expect(page.getByTestId('ai-transcript')).toContainText('Claude Code → add_zoom');
    await expect(page.getByTestId('tl-zoom')).toHaveCount(zoomsBefore + 1); // preview of staged zoom
    await page.getByTestId('proposal-apply').click();
    await expect(page.getByTestId('proposal-actions')).toHaveCount(0);
    await expect(page.getByTestId('tl-zoom')).toHaveCount(zoomsBefore + 1);
  } finally {
    await Promise.race([client.close(), new Promise((r) => setTimeout(r, 3000))]);
  }
});

test('Claude Code gets editor-grade tools: style playbooks, dead air, live preview, file import', async ({
  page,
}) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(150_000);
  await openWithBridge(page);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(__dirname, '../mcp/screenflow-mcp.mjs')],
    env: { ...process.env } as Record<string, string>,
  });
  const client = new Client({ name: 'e2e-pro-tools', version: '1.0.0' });
  await client.connect(transport);
  type R = { content: { type: string; text?: string }[]; isError?: boolean };
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as R;
  try {
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'get_style_playbook',
        'find_dead_air',
        'import_media_file',
        'set_caption_style',
      ]),
    );
    expect(names).not.toContain('import_asset');

    const pb = await call('get_style_playbook', { style: 'social-media-reel' });
    expect(pb.content[0]?.text).toContain('9:16');
    console.log('playbook:', pb.content[0]?.text?.split('\n').slice(0, 3).join(' | '));

    const dead = await call('find_dead_air', { style: 'quick-product-showcase' });
    expect(dead.isError).toBeFalsy();
    const d = JSON.parse(dead.content[0]!.text!);
    console.log(
      'dead air:',
      d.ranges.length,
      'range(s),',
      d.totalRemovableMs,
      'ms',
      d.notes.join(' '),
    );
    expect(Array.isArray(d.ranges)).toBe(true);

    // Staged edits show in the preview immediately, before any proposal.
    await call('set_background', { background: { kind: 'solid', color: '#b91c1c' } });
    await expect(page.getByTestId('ai-live-banner')).toBeVisible();

    // Local file → project asset → staged music.
    const wav = join(tmpdir(), 'sf-e2e-tone.wav');
    await writeFile(wav, toneWav(1.5));
    const imp = await call('import_media_file', { path: wav });
    console.log('import:', imp.content[0]?.text);
    expect(imp.isError).toBeFalsy();
    expect(imp.content[0]?.text).toContain('staged it as music');
    expect((await call('import_media_file', { path: '/etc/hosts' })).isError).toBe(true);

    await call('propose_staged_edits', { summary: 'Red background + music' });
    await expect(page.getByTestId('ai-live-banner')).toHaveCount(0);
    await page.getByTestId('proposal-apply').click();
    const tl = await call('get_timeline');
    const draft = JSON.parse(tl.content[0]!.text!.slice(tl.content[0]!.text!.indexOf('{'))).draft;
    expect(draft.audio.music?.name).toBe('sf-e2e-tone.wav');

    // The Claude Code switch survives a reload.
    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => (await call('screenflow_status')).content[0]?.text, { timeout: 15_000 })
      .toContain('Connected');
  } finally {
    await Promise.race([client.close(), new Promise((r) => setTimeout(r, 3000))]);
  }
});

function toneWav(sec: number): Buffer {
  const rate = 16000;
  const n = Math.round(sec * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++)
    b.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  return b;
}

test('bridge rejects unauthenticated agents and cross-origin editors', async ({ request }) => {
  expect(
    (
      await request.post('/api/agent-bridge/call', {
        data: { name: 'get_project_info', input: {} },
      })
    ).status(),
  ).toBe(401);
  expect(
    (
      await request.get('/api/agent-bridge/tools', {
        headers: { authorization: `Bearer ${'0'.repeat(64)}` },
      })
    ).status(),
  ).toBe(401);
  expect(
    (
      await request.get('/api/agent-bridge/stream', { headers: { origin: 'https://evil.example' } })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post('/api/save-export?name=x', {
        headers: { origin: 'https://evil.example', 'content-type': 'video/mp4' },
        data: Buffer.from('not a video'),
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post('/api/reveal', {
        headers: { origin: 'https://evil.example' },
        data: { path: '/etc/hosts' },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post('/api/agent-bridge/save-export?name=x', {
        headers: { origin: 'https://evil.example', 'content-type': 'video/mp4' },
        data: Buffer.from('not a video'),
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post('/api/agent-bridge/result', {
        headers: { origin: 'https://evil.example' },
        data: {},
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post('/api/claude-code', {
        headers: { origin: 'https://evil.example' },
        data: { message: 'hi' },
      })
    ).status(),
  ).toBe(403);
});

test('REAL Claude Code (your login, no API key): AI panel instruction → proposal → apply', async ({
  page,
  request,
}) => {
  test.skip(
    !fixture || process.env.SF_REAL_CLAUDE_CODE !== '1',
    'opt-in: SF_REAL_CLAUDE_CODE=1 (uses your Claude Code account)',
  );
  test.setTimeout(600_000);
  const status = await (await request.get('/api/ai')).json();
  expect(status.backend).toBe('claude-code');
  await openWithBridge(page);
  await page
    .getByTestId('ai-input')
    .fill('Change the background to a dark purple gradient. Do not change anything else.');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('proposal-actions')).toBeVisible({ timeout: 540_000 });
  const transcript = await page.getByTestId('ai-transcript').innerText();
  console.log('REAL Claude Code transcript:\n' + transcript);
  expect(transcript).toMatch(/set_background|Background/);
  await page.getByTestId('proposal-apply').click();
  await expect(page.getByTestId('proposal-actions')).toHaveCount(0);
});
