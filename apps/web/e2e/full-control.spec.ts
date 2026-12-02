/**
 * Full control: an agent (a real MCP client, started exactly as Claude Code
 * starts it) runs the whole flow with nobody clicking in the editor:
 * dashboard → import a project folder by path → edit → apply → export →
 * save to disk, then import a plain video and switch between projects.
 *
 * Applying and exporting without approval only work after the user turned on
 * "Full control" (the single click in this test).
 */
import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const fixture = process.env.SF_FIXTURE_PROJECT;

type R = { content: { type: string; text?: string }[]; isError?: boolean };
const text = (r: R) => r.content.map((c) => c.text ?? '').join('\n');

test('agent runs import → edit → apply → export → save with no clicks', async ({ page }) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(300_000);

  // `?agent=1` is what `sf-cli start` opens: it turns the bridge on, nothing else.
  await page.goto('/?agent=1');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(__dirname, '../mcp/screenflow-mcp.mjs')],
    env: { ...process.env } as Record<string, string>,
  });
  const client = new Client({ name: 'e2e-full-control', version: '1.0.0' });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args }, undefined, { timeout: 240_000 })) as R;

  try {
    // 1. Connected on the dashboard, with no project open.
    await expect
      .poll(async () => text(await call('screenflow_status')), { timeout: 30_000 })
      .toContain('no project is open');
    expect(page.url()).not.toContain('agent=');
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'list_projects',
        'open_project',
        'import_video_file',
        'import_project_folder',
        'apply_staged_edits',
      ]),
    );
    expect(names).not.toContain('import_project');
    const noProject = await call('get_project_info');
    expect(noProject.isError).toBe(true);
    expect(text(noProject)).toContain('import_video_file');
    expect(JSON.parse(text(await call('list_projects'))).projects).toHaveLength(0);

    // 2. Import a recording folder by path: the project opens by itself.
    const imp = await call('import_project_folder', { path: fixture, name: 'Agent-made demo' });
    console.log('import_project_folder:', text(imp));
    expect(imp.isError).toBeFalsy();
    const first = JSON.parse(imp.content[0]!.text!) as { id: string; clicks: number };
    expect(first.clicks).toBeGreaterThan(0);
    await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
    expect(page.url()).toContain(`/editor/${first.id}`);
    expect(text(await call('screenflow_status'))).toContain('Agent-made demo');

    // Staged edits and a waiting proposal can be thrown away.
    await call('set_background', { background: { kind: 'solid', color: '#7f1d1d' } });
    await call('propose_staged_edits', { summary: 'Red background' });
    await expect(page.getByTestId('proposal-banner')).toBeVisible();
    expect(text(await call('discard_staged_edits'))).toContain('Discarded 1 staged change');
    await expect(page.getByTestId('proposal-banner')).toHaveCount(0);
    expect(JSON.parse(text(await call('get_timeline'))).stagedChanges).toHaveLength(0);

    // 3. Without full control, applying is refused and the edit stays staged.
    expect(
      (await call('set_background', { background: { kind: 'solid', color: '#14532d' } })).isError,
    ).toBeFalsy();
    const refused = await call('apply_staged_edits', { summary: 'Green background' });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain('Full control is off');

    // 4. The user turns on full control (the only click): now it applies.
    await page.getByTestId('ai-toggle').click();
    await page.getByTestId('autopilot-toggle').click();
    await expect
      .poll(async () => text(await call('screenflow_status')), { timeout: 10_000 })
      .toContain('Full control is ON');
    const applied = await call('apply_staged_edits', { summary: 'Green background' });
    console.log('apply_staged_edits:', text(applied));
    expect(applied.isError).toBeFalsy();
    await expect(page.getByTestId('proposal-actions')).toHaveCount(0);
    await expect(page.getByTestId('ai-live-banner')).toHaveCount(0);
    const tl = JSON.parse(text(await call('get_timeline'))) as {
      draft: { frame: { background: { color?: string } } };
      stagedChanges: string[];
      recentHistory: { label: string; by: string }[];
    };
    expect(tl.draft.frame.background.color).toBe('#14532d');
    expect(tl.stagedChanges).toHaveLength(0);
    expect(tl.recentHistory.at(-1)?.by).toBe('ai');

    // 5. Export and save: no approval dialog, a real validated file on disk.
    const render = await call('render_video', {
      format: 'mp4',
      resolution: '720p',
      fps: 30,
      quality: 'medium',
    });
    console.log('render_video:', text(render).slice(0, 300));
    expect(render.isError).toBeFalsy();
    await expect(page.getByTestId('ai-export-approval')).toHaveCount(0);
    const result = JSON.parse(text(render)) as { validation: { ok: boolean }; bytes: number };
    expect(result.validation.ok).toBe(true);
    const saved = await call('save_export_to_disk', {
      file_name: `sf-e2e-full-control-${Date.now()}`,
    });
    const path = /Saved to (.+)$/m.exec(text(saved))?.[1];
    console.log('save_export_to_disk:', text(saved));
    expect(path && existsSync(path)).toBe(true);
    await rm(path!, { force: true });

    // 6. A plain video becomes a second project; the agent switches between them.
    const vid = await call('import_video_file', {
      path: join(fixture!, 'screen.webm'),
      name: 'Plain clip',
    });
    console.log('import_video_file:', text(vid));
    expect(vid.isError).toBeFalsy();
    const second = JSON.parse(vid.content[0]!.text!) as { id: string; clicks: number };
    expect(second.clicks).toBe(0);
    await expect(page).toHaveURL(new RegExp(`/editor/${second.id}$`));
    const list = JSON.parse(text(await call('list_projects'))) as {
      openProjectId: string;
      projects: { id: string; name: string }[];
    };
    expect(list.projects.map((p) => p.name).sort()).toEqual(['Agent-made demo', 'Plain clip']);
    expect(list.openProjectId).toBe(second.id);

    const back = await call('open_project', { id: first.id });
    expect(back.isError).toBeFalsy();
    await expect(page).toHaveURL(new RegExp(`/editor/${first.id}$`));
    const info = JSON.parse(text(await call('get_project_info'))) as { name: string };
    expect(info.name).toBe('Agent-made demo');
    // The applied edit was saved with the project.
    const after = JSON.parse(text(await call('get_timeline'))) as {
      draft: { frame: { background: { color?: string } } };
    };
    expect(after.draft.frame.background.color).toBe('#14532d');
    expect((await call('open_project', { id: 'nope' })).isError).toBe(true);
  } finally {
    await Promise.race([client.close(), new Promise((r) => setTimeout(r, 3000))]);
  }
});

test('file grants need the bridge token, serve media types only, and stay same-origin', async ({
  page,
  request,
}) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  // A connected tab makes the server write its bridge info (url + token).
  await page.goto('/?agent=1');
  const infoPath =
    process.env.SCREENFLOW_BRIDGE_INFO ?? join(homedir(), '.screenflow', 'agent-bridge.json');
  await expect
    .poll(async () => (await readFile(infoPath, 'utf8').catch(() => '')).includes('3100'), {
      timeout: 20_000,
    })
    .toBe(true);
  const { token } = JSON.parse(await readFile(infoPath, 'utf8')) as { token: string };
  const auth = { authorization: `Bearer ${token}` };
  const video = join(fixture!, 'screen.webm');

  expect(
    (await request.post('/api/agent-bridge/grant', { data: { paths: [video] } })).status(),
  ).toBe(401);
  for (const bad of ['/etc/hosts', join(homedir(), '.ssh', 'id_rsa'), 'relative.mp4', fixture!]) {
    const res = await request.post('/api/agent-bridge/grant', {
      headers: auth,
      data: { paths: [bad] },
    });
    expect(res.status(), bad).toBe(400);
  }
  const ok = await request.post('/api/agent-bridge/grant', {
    headers: auth,
    data: { paths: [video] },
  });
  expect(ok.status()).toBe(200);
  const { grants } = (await ok.json()) as { grants: { id: string; bytes: number }[] };
  expect(grants[0]!.bytes).toBeGreaterThan(1000);

  // Only the editor tab (same origin) can read a granted file.
  expect(
    (
      await request.get(`/api/agent-bridge/file?grant=${grants[0]!.id}`, {
        headers: { origin: 'https://evil.example' },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.get(`/api/agent-bridge/file?grant=${'0'.repeat(32)}`, {
        headers: { 'sec-fetch-site': 'same-origin' },
      })
    ).status(),
  ).toBe(404);
  const bytes = await page.evaluate(async (id) => {
    const res = await fetch(`/api/agent-bridge/file?grant=${id}`);
    return res.ok ? (await res.blob()).size : -res.status;
  }, grants[0]!.id);
  expect(bytes).toBe(grants[0]!.bytes);

  // Only the tab itself can confirm that it received a call.
  expect(
    (
      await request.post('/api/agent-bridge/ack', {
        headers: { origin: 'https://evil.example' },
        data: { id: '0'.repeat(16) },
      })
    ).status(),
  ).toBe(403);
  // A tab cannot report state for a connection that is not its own.
  expect(
    (
      await request.post('/api/agent-bridge/state', {
        headers: { origin: 'https://evil.example' },
        data: {},
      })
    ).status(),
  ).toBe(403);
});
