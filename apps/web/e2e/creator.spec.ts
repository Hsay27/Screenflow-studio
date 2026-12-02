/**
 * Creator content: import ANY video file (not a recorder folder), then edit it
 * with a creator style (full-bleed 9:16, bold word-by-word captions, punch-ins,
 * jump cuts) using the offline rules.
 *   SF_FIXTURE_VIDEO=<an .mp4/.mov/.webm with a voice track>
 */
import { expect, test } from '@playwright/test';
import { rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { exportDirFor } from '../lib/server/save-export';

const video = process.env.SF_FIXTURE_VIDEO;

test('plain video import → talking-head reel style → full-bleed 9:16 with keyword captions', async ({
  page,
}) => {
  test.skip(!video, 'set SF_FIXTURE_VIDEO');
  test.setTimeout(180_000);
  await page.goto('/');
  await page.getByTestId('video-input').setInputFiles(video!);
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 60_000 });

  // The embedded voice is recognised as the voice track (timeline shows audio).
  await page.getByTestId('tool-audio').click();
  await expect(
    page.getByRole('heading', { name: 'Microphone' }).or(page.getByText('Microphone').first()),
  ).toBeVisible();

  // Captions so the style has words to animate.
  await page.getByTestId('tool-captions').click();
  await page
    .getByPlaceholder("What's said at the playhead…")
    .fill('Stop scrolling, this changes how you edit');
  await page.getByTestId('add-caption').click();

  await page.getByTestId('ai-toggle').click();
  await page.getByLabel('Auto edit style').selectOption('talking-head-reel');
  await expect(page.getByTestId('style-playbook')).toContainText('How a pro editor cuts this');
  await page.getByTestId('auto-edit').click();
  await expect(page.getByTestId('proposal-actions')).toBeVisible({ timeout: 90_000 });
  const transcript = await page.getByTestId('ai-transcript').innerText();
  console.log(
    transcript
      .split('\n')
      .filter((l) => /Style|punch|Cut|Hook|Creator|dead/i.test(l))
      .join('\n'),
  );
  await page.getByTestId('proposal-apply').click();

  // Full-bleed vertical output with keyword captions.
  await page.getByTestId('tool-background').click();
  await expect(page.getByLabel('Fit')).toHaveValue('cover');
  await page.getByTestId('tool-captions').click();
  await expect(page.getByLabel('Caption style')).toHaveValue('keyword');
  const canvas = page.getByTestId('preview-canvas');
  const box = await canvas.boundingBox();
  expect(box!.height).toBeGreaterThan(box!.width); // 9:16 preview

  // Visual record of the result (caption + hook at the start).
  await page.getByRole('button', { name: 'Go to start' }).click();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(800);
  await canvas.screenshot({ path: 'test-results/creator-preview-start.png' });

  // Platform UI safe zones are shown for vertical video.
  await page.getByRole('button', { name: 'Safe area guides' }).click();
  await expect(page.getByTestId('safe-zone-bottom')).toBeVisible();

  // Export, then save with the REAL file name (not a blob/automation UUID).
  await page.getByTestId('export-open').click();
  await page.getByLabel('Resolution').selectOption('720p');
  const name = `e2e-save-${Date.now()}`;
  await page.getByLabel('File name').fill(name);
  await page
    .getByTestId('export-summary')
    .getByText('supported by this browser')
    .waitFor({ timeout: 20_000 });
  await page.getByTestId('start-export-memory').click();
  await expect(page.getByTestId('save-to-movies')).toBeVisible({ timeout: 120_000 });
  await page.getByTestId('save-to-movies').click();
  await expect(page.getByTestId('saved-path')).toContainText(`${name}.mp4`);
  const saved = join(exportDirFor(process.platform, homedir()), `${name}.mp4`);
  expect((await stat(saved)).size).toBeGreaterThan(10_000);
  await rm(saved);
});

test('creator templates: list, counter, arrow, circle, hook clip, sound effects', async ({
  page,
}) => {
  test.skip(!video, 'set SF_FIXTURE_VIDEO');
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByTestId('video-input').setInputFiles(video!);
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Go to start' }).click();
  // Seek ~5 s in (Shift+→ = 1 s).
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');

  await page.getByTestId('tool-text').click();
  for (const id of ['numbered', 'counter', 'arrow', 'circle'])
    await page.getByTestId(`tpl-${id}`).click();
  await expect(page.getByTestId('tl-text')).toHaveCount(4);

  // Hook: copy 3 s at the playhead to the start → output grows by 3 s.
  const before = await page.getByTestId('time').innerText();
  await page.getByTestId('tool-effects').click();
  await page.getByTestId('hook-3').click();
  await expect(page.getByTestId('time')).not.toHaveText(before);

  await page.getByTestId('tool-audio').click();
  await page.getByText('Pops & whooshes on edits').click();
  await expect(page.getByText('Pop when text appears')).toBeVisible();

  // Let the list reveal and the counter run, then capture the preview.
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(800);
  await page
    .getByTestId('preview-canvas')
    .screenshot({ path: 'test-results/creator-templates.png' });
});
