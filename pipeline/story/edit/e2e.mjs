#!/usr/bin/env node
/**
 * End to end, on this machine (Windows, macOS or Linux):
 *
 *   1. render a short two-scene episode with Blender (animatic quality) as
 *      scene clips plus an edit plan (pnpm story:board render --clips)
 *   2. start a SEPARATE ScreenFlow Studio (its own port, browser profile and
 *      bridge file; full control on; headless), never the one you use
 *   3. edit it through the MCP server: import, arrange, transitions, titles,
 *      captions, music with ducking, preview, apply
 *   4. export, save to the ScreenFlow Studio videos folder and validate the
 *      saved MP4 (format, frames, full-frame, captions, music, dialogue sync)
 *   5. stop only the server and browser this test started; remove the test
 *      video unless --keep
 *
 *   pnpm story:e2e [--port 3217] [--keep] [--reuse-render dir] [--build]
 * Needs the web build (pnpm --filter @screenflow/web build, or --build).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureBuild, startEditor } from './editor.mjs';
import { editEpisode } from './workflow.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(here, '..', '..', '..');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const flag = (k) => argv.includes(`--${k}`);
const t0 = Date.now();
const lap = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);

async function main() {
  const work = mkdtempSync(join(tmpdir(), 'sf-story-e2e-'));
  const board = join(REPO, 'pipeline', 'story', 'stories', 'e2e-lamp-check.board.json');
  // 1. render
  let renderDir = opt('reuse-render');
  if (!renderDir) {
    renderDir = join(work, 'render');
    lap('rendering the test episode (Blender, animatic quality, scene clips)');
    execFileSync(
      process.execPath,
      [
        join(REPO, 'pipeline', 'story', 'board.mjs'),
        'render',
        board,
        '--quality',
        'animatic',
        '--clips',
        '--out',
        renderDir,
      ],
      {
        stdio: 'inherit',
      },
    );
  }
  const planFile = join(renderDir, 'clips', 'edit-plan.json');
  if (!existsSync(planFile)) throw new Error(`no edit plan at ${planFile}`);
  // 2. a separate editor
  ensureBuild({ force: flag('build'), log: lap });
  const profile = join(work, 'browser-profile');
  const bridgeInfo = join(work, 'bridge.json');
  let report = null;
  let editor = null;
  try {
    editor = await startEditor({
      profile,
      bridgeInfo,
      port: Number(opt('port', 3217)),
      log: lap,
    });
    // 3 + 4. edit, export, save, validate
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    report = await editEpisode(planFile, {
      name: `e2e ${stamp}`,
      bridgeInfo,
      exportName: `screenflow-story-e2e-${stamp}.mp4`,
      work: join(work, 'edit'),
      resolution: '720p',
      brand: {
        ...(await import('./media.mjs')).DEFAULT_BRAND,
        channel: 'Story Lab Test',
        logo: (await import('./media.mjs')).makeLogo(join(work, 'logo.png')),
      },
      log: (m) => lap(m),
    });
  } finally {
    // Only what was started for this test (the browser by its profile; else the port is unknown).
    if (editor) lap(`cleanup: ${editor.stop() || 'nothing to stop'}`);
  }
  writeFileSync(join(work, 'e2e-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  const v = report?.validation;
  if (!report?.saved || !v)
    throw new Error(`no export (full control ${report?.fullControl ? 'on' : 'off'})`);
  for (const l of v.measured.lines)
    lap(`   line ${l.beat}: expected ${l.expected}s, heard ${l.found}s (score ${l.score})`);
  lap(
    `   frames: ${v.measured.frames.map((f) => `${f.kind}${f.scene != null ? f.scene + 1 : ''} ${f.mean}${f.matchTop != null ? `/${f.matchTop}` : ''}`).join(', ')}`,
  );
  lap(
    `   captions: ${v.measured.captions.map((c) => c.bottom).join(', ')}; music under title ${v.measured.titleMusicDb} dB`,
  );
  lap(
    `   file: ${v.measured.format.width}x${v.measured.format.height} ${v.measured.format.fps} fps ${v.measured.format.seconds.toFixed(2)} s`,
  );
  if (!v.ok) {
    for (const e of v.errors) console.error(`   ✗ ${e.check}: ${e.message}`);
    throw new Error(
      `the exported video failed validation (report ${join(work, 'e2e-report.json')})`,
    );
  }
  if (!flag('keep')) rmSync(report.saved, { force: true });
  lap(`PASSED${flag('keep') ? ` (kept ${report.saved})` : ''}; work folder ${work}`);
}

main().catch((e) => {
  console.error(`E2E FAILED: ${e.message}`);
  process.exit(1);
});
