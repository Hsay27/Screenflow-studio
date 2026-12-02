/**
 * Advanced creator features in the real browser:
 *  - on-device person segmentation (MediaPipe): background replaced, person kept
 *  - text behind the person
 *  - image cards in a phone mockup
 *  - generated royalty-free music
 *  - shot-list planner
 *
 *   SF_FIXTURE_PERSON_IMAGE=<a portrait photo of a person (PNG/JPG)>
 * The photo is turned into a short WebM in the browser (Mediabunny), so no
 * video fixture is needed.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const personImage = process.env.SF_FIXTURE_PERSON_IMAGE;

async function personVideo(page: Page): Promise<string> {
  const bundle = await readFile(
    resolve(__dirname, '../node_modules/mediabunny/dist/bundles/mediabunny.min.mjs'),
    'utf8',
  );
  const imgB64 = (await readFile(personImage!)).toString('base64');
  const webmB64 = await page.evaluate(
    async ({ bundle, imgB64 }) => {
      const url = URL.createObjectURL(new Blob([bundle], { type: 'text/javascript' }));
      const mb = await import(/* @vite-ignore */ url);
      const img = await createImageBitmap(
        new Blob([Uint8Array.from(atob(imgB64), (c) => c.charCodeAt(0))]),
      );
      const canvas = new OffscreenCanvas(720, 1280);
      const c2d = canvas.getContext('2d')!;
      const output = new mb.Output({
        format: new mb.WebMOutputFormat(),
        target: new mb.BufferTarget(),
      });
      const src = new mb.CanvasSource(canvas, { codec: 'vp9', bitrate: 3_000_000 });
      output.addVideoTrack(src, { frameRate: 10 });
      await output.start();
      for (let i = 0; i < 40; i++) {
        c2d.drawImage(img, 0, 0, 720, 1280);
        await src.add(i / 10, 0.1);
      }
      await output.finalize();
      const out = new Uint8Array(output.target.buffer);
      let bin = '';
      for (let i = 0; i < out.length; i += 0x8000)
        bin += String.fromCharCode(...out.subarray(i, i + 0x8000));
      return btoa(bin);
    },
    { bundle, imgB64 },
  );
  const dir = await mkdtemp(join(tmpdir(), 'sf-person-'));
  const file = join(dir, 'talking-head.webm');
  await writeFile(file, Buffer.from(webmB64, 'base64'));
  return file;
}

/** Average RGB of a small patch of the preview canvas (fractions of its size). */
async function patch(page: Page, fx: number, fy: number): Promise<[number, number, number]> {
  return page.evaluate(
    ({ fx, fy }) => {
      const c = document.querySelector('[data-testid=preview-canvas]') as HTMLCanvasElement;
      const d = c
        .getContext('2d')!
        .getImageData(Math.round(c.width * fx) - 3, Math.round(c.height * fy) - 3, 6, 6).data;
      const s = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k]! += d[i + k]!;
      return s.map((v) => Math.round(v / (d.length / 4))) as [number, number, number];
    },
    { fx, fy },
  );
}

test('person segmentation, text behind, image card, music and shot plan', async ({ page }) => {
  test.skip(!personImage, 'set SF_FIXTURE_PERSON_IMAGE');
  test.setTimeout(240_000);
  await page.goto('/');
  const file = await personVideo(page);
  await page.getByTestId('video-input').setInputFiles(file);
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 60_000 });

  // Full-bleed vertical framing.
  await page.getByLabel('Aspect ratio').selectOption('9:16');
  await page.getByTestId('tool-background').click();
  await page.getByLabel('Fit').selectOption('cover');
  await page.getByLabel('Preview quality').selectOption('full');

  // Person: replace the background with a vivid colour.
  await page.getByTestId('tool-person').click();
  await expect(page.getByTestId('person-disclosure')).toContainText('never leaves');
  await page.getByText('Detect the person').click();
  await page.getByLabel('Replace background').selectOption('color');
  await page.getByLabel('Background colour').fill('#00ff00');
  // Wait for the MediaPipe model to load and the matte to apply.
  await expect
    .poll(async () => (await patch(page, 0.06, 0.2))[1], { timeout: 60_000 })
    .toBeGreaterThan(200);
  const corner = await patch(page, 0.06, 0.2);
  const face = await patch(page, 0.5, 0.32);
  console.log('background patch', corner, 'face patch', face);
  expect(corner[0]).toBeLessThan(60); // green replaced the room
  expect(face[1]).toBeLessThan(200); // the face is not green
  await page.getByTestId('preview-canvas').screenshot({ path: 'test-results/person-bg.png' });

  // Text behind the person.
  await page.getByTestId('text-behind').click();
  await page.waitForTimeout(400);
  console.log(
    'after text-behind: tl-text',
    await page.getByTestId('tl-text').count(),
    '| toasts:',
    await page.locator('[role=status],[role=alert]').allInnerTexts(),
  );
  await page.getByTestId('preview-canvas').screenshot({ path: 'test-results/text-behind.png' });

  // Image card from the current frame in a phone mockup.
  await page.getByTestId('tool-text').click();
  await page.getByTestId('grab-frame-card').click();
  await expect(page.getByTestId('image-card-row')).toHaveCount(1);
  await page.waitForTimeout(600);
  console.log(
    'card row:',
    await page.getByTestId('image-card-row').innerText(),
    '| time',
    await page.getByTestId('time').innerText(),
  );
  await page.getByTestId('preview-canvas').screenshot({ path: 'test-results/image-card.png' });

  // Generated royalty-free music.
  await page.getByTestId('tool-audio').click();
  await page.getByTestId('generate-music').click();
  await expect(page.getByText(/♪ Lo-fi chill/).first()).toBeVisible({ timeout: 60_000 });

  // Export: the file gets the same matte, card and music (validator compares frames).
  await page.getByTestId('export-open').click();
  await page
    .getByTestId('export-summary')
    .getByText('supported by this browser')
    .waitFor({ timeout: 20_000 });
  await page.getByTestId('start-export-memory').click();
  await expect(page.getByTestId('export-validation')).toContainText('Validation passed', {
    timeout: 180_000,
  });
  console.log('export:', (await page.getByTestId('export-result').innerText()).split('\n')[0]);

  // Shot-list planner.
  await page.getByTestId('tool-plan').click();
  await page.getByLabel('Idea / topic').fill('How I film reels with just my phone');
  await page
    .getByTestId('plan-script')
    .fill(
      'Hey guys welcome back. You do not need a camera. Number one: face a window. Number two: lock exposure. Comment PHONE and I will send my settings.',
    );
  await page.getByTestId('make-plan').click();
  await expect(page.getByTestId('plan-shots').locator('li')).toHaveCount(5);
  await expect(page.getByTestId('plan-hooks').locator('button')).toHaveCount(5);
  await expect(page.getByTestId('plan-review')).toContainText('generic');
});

test('AI music from a prompt with MusicGen (downloads the model; opt-in)', async ({ page }) => {
  test.skip(!personImage || process.env.SF_TEST_MUSICGEN !== '1', 'set SF_TEST_MUSICGEN=1');
  test.setTimeout(30 * 60_000);
  await page.goto('/');
  const file = await personVideo(page);
  await page.getByTestId('video-input').setInputFiles(file);
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('tool-audio').click();
  await page.getByLabel('Describe the music').fill('upbeat lo-fi beat with soft piano');
  await page.locator('input[type=range]').first().fill('5');
  const t0 = Date.now();
  await page.getByTestId('ai-music').click();
  const tick = setInterval(async () => {
    const b = await page
      .getByTestId('music-busy')
      .innerText()
      .catch(() => '');
    if (b) console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${b.split('\n')[0]}`);
  }, 30_000);
  try {
    await expect(page.getByText(/♪ AI music/).first()).toBeVisible({ timeout: 28 * 60_000 });
  } finally {
    clearInterval(tick);
  }
  console.log('MusicGen done in', Math.round((Date.now() - t0) / 1000), 's');
});
