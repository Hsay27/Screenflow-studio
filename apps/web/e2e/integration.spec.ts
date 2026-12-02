/**
 * Cross-app integration: the REAL desktop app's LocalBridge serves a finished
 * project and the REAL web editor (Chrome) imports it over loopback.
 * Requires a built desktop app: pnpm --filter @screenflow/desktop build
 */
import { _electron as electron, expect, test } from '@playwright/test';
import { cp, mkdtemp, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const fixture = process.env.SF_FIXTURE_PROJECT;
const desktopDir = resolve(__dirname, '../../desktop');

test('desktop “Open in Web Editor” → direct transfer → web editor', async ({ page }) => {
  test.skip(
    !fixture || !existsSync(join(desktopDir, 'out/main/index.js')),
    'needs SF_FIXTURE_PROJECT and a built desktop app',
  );
  test.setTimeout(120_000);
  const projectId = basename(fixture!); // the folder name (macOS or Windows path)
  const recordings = await mkdtemp(join(tmpdir(), 'sf-int-rec-'));
  const userData = await mkdtemp(join(tmpdir(), 'sf-int-ud-'));
  await cp(fixture!, join(recordings, projectId), { recursive: true });
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      shortcuts: {
        toggleRecording: 'CommandOrControl+Shift+F9',
        togglePause: 'CommandOrControl+Shift+F10',
      },
      hideWindowWhileRecording: false,
      countdownSeconds: 3,
      editorUrl: 'http://localhost:3100',
      allowDirectTransfer: true,
    }),
  );
  const app = await electron.launch({
    args: [desktopDir],
    env: {
      ...process.env,
      SCREENFLOW_RECORDINGS_DIR: recordings,
      SCREENFLOW_USER_DATA: userData,
      SCREENFLOW_E2E: '1',
    },
  });
  try {
    const desktop = await app.firstWindow();
    await expect(desktop.getByTestId('app')).toHaveAttribute('data-state', 'idle');
    // Capture the URL instead of opening the user's real browser.
    await app.evaluate(({ shell }) => {
      const g = globalThis as unknown as { __opened: string[] };
      g.__opened = [];
      shell.openExternal = async (url: string) => void g.__opened.push(url);
      shell.showItemInFolder = () => undefined;
    });
    const res = await desktop.evaluate(
      (id) =>
        (
          window as unknown as { screenflow: { openInEditor(id: string): Promise<unknown> } }
        ).screenflow.openInEditor(id),
      projectId,
    );
    expect(res).toMatchObject({ directTransfer: true });
    const url = await app.evaluate(
      () => (globalThis as unknown as { __opened: string[] }).__opened[0]!,
    );
    console.log('hand-off URL:', url.replace(/token=[a-f0-9]+/, 'token=<redacted>'));
    expect(url).toMatch(
      /^http:\/\/localhost:3100\/\?import=.+#bridge=\d+&token=[a-f0-9]{64}&project=/,
    );

    await page.goto(url);
    await expect(page.getByTestId('bridge-card')).toBeVisible();
    expect(page.url()).not.toContain('token=');
    await page.getByTestId('bridge-import').click();
    await expect(page.getByTestId('editor')).toBeVisible({ timeout: 30_000 });
    const clicks = await page.getByTestId('tl-click').count();
    console.log('imported via real desktop bridge; clicks on timeline:', clicks);
    expect(clicks).toBeGreaterThan(0);
    await expect(page.getByTestId('tl-zoom').first()).toBeVisible();
  } finally {
    await app.close();
  }
});
