/**
 * Interface: the start page (three ways to begin, agent card, drop zone,
 * project cards with generated thumbnails and inline rename) and the editor
 * chrome added for agent-driven work (status pill, approve bar on the
 * preview, shortcuts overlay).
 */
import { expect, test } from '@playwright/test';
import { join } from 'node:path';

const fixture = process.env.SF_FIXTURE_PROJECT;

test('start page: agent card connects the bridge; a wrong drop explains itself', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Make a video' })).toBeVisible();
  const pill = page.getByTestId('agent-pill');
  await expect(pill).toHaveAttribute('data-state', 'off');
  // Full control cannot be switched on before the agent connection is.
  await expect(page.getByTestId('dashboard-autopilot-toggle')).toBeDisabled();

  await page.getByTestId('dashboard-agent-toggle').click();
  await expect(pill).toHaveAttribute('data-state', 'on', { timeout: 15_000 });
  await expect(page.getByTestId('agent-card')).toContainText('Connected');
  await page.getByTestId('dashboard-autopilot-toggle').click();
  await expect(pill).toContainText('full control');
  await page.getByTestId('dashboard-autopilot-toggle').click();
  await page.getByTestId('dashboard-agent-toggle').click();
  await expect(pill).toHaveAttribute('data-state', 'off');

  // Dropping something that is not a video or a recording folder.
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    document
      .querySelector('[data-testid=dashboard]')!
      .dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await expect(page.getByTestId('import-error')).toContainText('Drop a video file');
});

test('imported video gets a thumbnail; rename in place; shortcuts; approve bar on the preview', async ({
  page,
}) => {
  test.skip(!fixture, 'set SF_FIXTURE_PROJECT');
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByTestId('video-input').setInputFiles(join(fixture!, 'screen.webm'));
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 60_000 });

  // Editor chrome.
  await expect(page.getByTestId('agent-pill')).toBeVisible();
  await page.getByTestId('preview').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('?');
  await expect(page.getByTestId('shortcuts-dialog')).toContainText('Split the clip');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('shortcuts-dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Keyboard shortcuts' }).click();
  await expect(page.getByTestId('shortcuts-dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Close shortcuts' }).click();

  // "What next?" quick actions and empty-track hints lead to the right place.
  await expect(page.getByTestId('quick-actions')).toBeVisible();
  await page.getByTestId('track-hint').first().click();
  await expect(page.getByTestId('tool-panel')).toContainText('Text');
  await page.getByTestId('quick-vertical').click();
  await expect(page.getByLabel('Aspect ratio')).toHaveValue('9:16');
  await page.getByTestId('quick-vertical').click();
  await expect(page.getByLabel('Aspect ratio')).toHaveValue('16:9');

  // Custom size uses an in-app dialog that validates what was typed.
  await page.getByLabel('Aspect ratio').selectOption('custom');
  await page.getByTestId('dialog-input').fill('big');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('dialog')).toContainText('two numbers');
  await page.getByTestId('dialog-input').fill('1080x1350');
  await page.getByTestId('dialog-confirm').click();
  await expect(page.getByTestId('dialog')).toHaveCount(0);
  await expect(page.getByTestId('properties')).toContainText('1080×1350');

  // A proposal can be approved right on the preview, with the AI panel closed.
  await page.getByTestId('ai-toggle').click();
  await page.getByLabel('Auto edit style').selectOption('social-media-reel');
  await page.getByTestId('auto-edit').click();
  const bar = page.getByTestId('proposal-banner');
  await expect(bar).toContainText('proposed change', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Close AI panel' }).click();
  await expect(page.getByTestId('proposal-actions')).toHaveCount(0);
  await page.getByTestId('proposal-bar-apply').click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId('toast')).toContainText('Applied');
  await expect(page.getByLabel('Aspect ratio')).toHaveValue('9:16');
  await expect(page.getByTestId('save-status')).toContainText('Saved', { timeout: 5000 });

  // Back on the start page: generated thumbnail, format badge, inline rename.
  await page.getByRole('link', { name: 'Back to projects' }).click();
  const card = page.getByTestId('project-card').first();
  await expect(card.locator('img')).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText('9:16');
  await expect(card).toContainText('Edited');
  // Deleting asks in an in-app dialog; Escape keeps the project.
  await card.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByTestId('dialog')).toContainText('original files on your disk');
  await expect(page.getByTestId('dialog-confirm')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dialog')).toHaveCount(0);
  await expect(page.getByTestId('project-card')).toHaveCount(1);

  await card.getByRole('button', { name: 'Rename' }).click();
  await card.getByLabel('Project name').fill('My launch video');
  await card.getByLabel('Project name').press('Enter');
  await expect(page.getByTestId('project-card').first()).toContainText('My launch video');
});
