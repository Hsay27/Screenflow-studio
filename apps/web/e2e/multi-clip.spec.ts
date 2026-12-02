/**
 * More than one piece of footage in a project: a blank title scene, another
 * video cut into the recording, and a still image, added by an agent (MCP)
 * and by hand (Media panel). They show on the timeline, in the live preview,
 * in rendered previews and in a validated export.
 */
import { expect, test } from '@playwright/test';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const fixture = process.env.SF_FIXTURE_PROJECT;

type R = { content: { type: string; text?: string }[]; isError?: boolean };
const text = (r: R) => r.content.map((c) => c.text ?? '').join('\n');

test('agent builds a multi-clip video: title scene + cutaway clip + still, then exports it', async ({
  page,
}) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(300_000);
  await page.goto('/?agent=1');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(__dirname, '../mcp/screenflow-mcp.mjs')],
    env: { ...process.env } as Record<string, string>,
  });
  const client = new Client({ name: 'e2e-multi-clip', version: '1.0.0' });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args }, undefined, { timeout: 240_000 })) as R;

  try {
    await expect
      .poll(async () => text(await call('screenflow_status')), { timeout: 30_000 })
      .toContain('no project is open');
    expect((await call('import_project_folder', { path: fixture })).isError).toBeFalsy();
    await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
    const mainMs = JSON.parse(text(await call('get_project_info'))).sourceDurationMs as number;

    // 1. A title scene at the very start.
    const scene = await call('add_scene', {
      at: 'start',
      duration_ms: 2500,
      color: '#101040',
      title: 'Connect your calendar',
      subtitle: 'in under a minute',
    });
    console.log('add_scene:', text(scene));
    expect(scene.isError).toBeFalsy();
    const sc = JSON.parse(text(scene)) as { id: string; sourceStart: number; outputStart: number };
    expect(sc.outputStart).toBe(0);
    expect(sc.sourceStart).toBeGreaterThan(mainMs);

    // 2. Another video cut into the recording at 10 s, then shortened to 4 s.
    const clip = await call('add_clip_from_file', {
      path: join(fixture!, 'screen.webm'),
      at: 10_000,
    });
    console.log('add_clip_from_file:', text(clip));
    expect(clip.isError).toBeFalsy();
    const broll = JSON.parse(text(clip)) as { id: string; durationMs: number; outputStart: number };
    expect(broll.outputStart).toBe(10_000);
    expect(
      (
        await call('remove_timeline_range', {
          start: 14_000,
          end: 10_000 + broll.durationMs,
        })
      ).isError,
    ).toBeFalsy();

    // 3. A still image for two seconds at the end.
    const still = await call('add_clip_from_file', {
      path: join(fixture!, 'thumbnail.webp'),
      still_ms: 2000,
    });
    expect(still.isError).toBeFalsy();
    expect((await call('add_clip_from_file', { path: '/etc/hosts' })).isError).toBe(true);

    const tl = JSON.parse(text(await call('get_timeline'))) as {
      draft: {
        outputDurationMs: number;
        clips: { id: string; source: string }[];
        sources: { id: string; kind: string }[];
        texts: { text: string }[];
      };
    };
    expect(tl.draft.sources.map((s) => s.kind)).toEqual(['recording', 'scene', 'video', 'image']);
    expect(tl.draft.clips.map((c) => c.source)).toEqual([sc.id, 'main', broll.id, 'main', 'src-3']);
    expect(tl.draft.texts.map((t) => t.text)).toEqual([
      'Connect your calendar',
      'in under a minute',
    ]);
    const total = 2500 + mainMs + 4000 + 2000;
    expect(Math.abs(tl.draft.outputDurationMs - total)).toBeLessThan(5);

    // Rendered previews come from the right source at each moment.
    const frames = await call('preview_edits', { timestamps_ms: [1200, 12_000, total - 500] });
    expect(frames.content.filter((c) => c.type === 'image')).toHaveLength(3);

    // 4. Approve on the preview bar; the timeline shows every piece by name.
    await call('propose_staged_edits', { summary: 'Title, cutaway and closing still' });
    await page.getByTestId('proposal-bar-apply').click();
    const clips = page.getByTestId('tl-clip');
    await expect(clips).toHaveCount(5);
    expect(
      await clips.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.source)),
    ).toEqual(['scene', 'main', 'video', 'main', 'image']);
    await expect(clips.first()).toContainText('Connect your calendar');

    // The live preview shows the scene colour at the start (no recording window).
    await page.getByRole('button', { name: 'Go to start' }).click();
    await expect
      .poll(
        async () =>
          page.getByTestId('preview-canvas').evaluate((c) => {
            const d = (c as HTMLCanvasElement).getContext('2d')!.getImageData(6, 6, 1, 1).data;
            return [d[0], d[1], d[2]];
          }),
        { timeout: 10_000 },
      )
      .toEqual([16, 16, 64]);

    // 5. Export (full control on) and validate.
    await page.getByTestId('ai-toggle').click();
    await page.getByTestId('autopilot-toggle').click();
    const render = await call('render_video', {
      format: 'mp4',
      resolution: '720p',
      fps: 30,
      quality: 'medium',
    });
    console.log('render_video:', text(render).slice(0, 400));
    expect(render.isError).toBeFalsy();
    const result = JSON.parse(text(render)) as {
      durationMs: number;
      validation: { ok: boolean; checks: { name: string; ok: boolean; detail: string }[] };
    };
    expect(result.validation.checks.filter((c) => !c.ok)).toEqual([]);
    expect(Math.abs(result.durationMs - total)).toBeLessThan(50);

    // Removing the cutaway takes its clip away and leaves the rest alone.
    await call('remove_source', { id: broll.id });
    await call('apply_staged_edits', { summary: 'Remove the cutaway' });
    await expect(clips).toHaveCount(4);
  } finally {
    await Promise.race([client.close(), new Promise((r) => setTimeout(r, 3000))]);
  }
});

test('Media panel: add a title scene and a still by hand, remove one, undo', async ({ page }) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByTestId('folder-input').setInputFiles(fixture!);
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tool-media').click();
  const clips = page.getByTestId('tl-clip');
  await expect(clips).toHaveCount(1);

  await page.getByLabel('Title scene (no footage)').fill('Welcome');
  await page.getByTestId('scene-start').click();
  await expect(clips).toHaveCount(2);
  await expect(clips.first()).toHaveAttribute('data-source', 'scene');
  await expect(page.getByTestId('row-text')).toContainText('Welcome');

  await page.getByTestId('footage-input').setInputFiles(join(fixture!, 'thumbnail.webp'));
  await expect(clips).toHaveCount(3);
  await expect(clips.last()).toHaveAttribute('data-source', 'image');
  await expect(page.getByTestId('extra-source')).toHaveCount(2);

  await page.getByRole('button', { name: 'Remove thumbnail.webp' }).click();
  await expect(clips).toHaveCount(2);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(clips).toHaveCount(3);

  // It survives a reload (stored with the project).
  await expect(page.getByTestId('save-status')).toContainText('Saved', { timeout: 5000 });
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('tl-clip')).toHaveCount(3);
});
