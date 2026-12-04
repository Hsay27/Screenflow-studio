#!/usr/bin/env node
/**
 * The YouTube production workflow end to end, on this machine (Windows first):
 *
 *   1. queue pipeline/story/stories/e2e-production.board.json (four scenes,
 *      about two minutes) with review on, in scratch folders (never your
 *      queue, your Videos folder or your editor)
 *   2. run: previews of the episode and every Short, validated; the run must
 *      stop at the gate, waiting for approval
 *   3. approve and run again: earlier stages kept, final episode and Shorts,
 *      thumbnails, YouTube text
 *   4. check every file: the episode is 1920x1080 30 fps H.264/AAC and as long
 *      as the cut; 3-5 Shorts at 1080x1920 60 fps of 20-60 s; 3 thumbnails
 *      1280x720 under 2 MB; chapters, titles, tags, descriptions, captions
 *   5. run once more: nothing is made again
 *
 *   pnpm story:produce:e2e [--final draft|standard|high] [--keep]
 * Finals default to draft (fast); --final standard or high for a real pass.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const t0 = Date.now();
const lap = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);

// Scratch homes, set before the production modules read them.
const scratch = mkdtempSync(join(tmpdir(), 'sf-produce-e2e-'));
process.env.SCREENFLOW_PRODUCTION = join(scratch, 'production');
process.env.SCREENFLOW_DELIVERIES = join(scratch, 'deliveries');
const { addJob, loadJob } = await import('./queue.mjs');
const { approve, runJob, STAGES } = await import('./runner.mjs');
const { ffprobe } = await import('../tools.mjs');

const failures = [];
const expect = (ok, what) => {
  if (ok) lap(`   ok  ${what}`);
  else {
    lap(`   FAIL ${what}`);
    failures.push(what);
  }
};

function probe(file) {
  const r = spawnSync(
    ffprobe(),
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,r_frame_rate:format=duration',
      '-of',
      'json',
      file,
    ],
    { encoding: 'utf8' },
  );
  const j = JSON.parse(r.stdout);
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  const [n, d] = v.r_frame_rate.split('/').map(Number);
  return {
    video: v.codec_name,
    audio: a?.codec_name ?? null,
    width: v.width,
    height: v.height,
    fps: n / d,
    seconds: Number(j.format.duration),
  };
}

const brand = {
  channel: 'Story Lab Test',
  logo: null,
};

async function main() {
  const board = join(REPO, 'pipeline', 'story', 'stories', 'e2e-production.board.json');
  const job = addJob({
    board,
    flags: {
      minutes: '1-3',
      shorts: '3-5',
      shortSeconds: '20-60',
      preview: 'draft',
      final: opt('final', 'draft'),
      review: true,
    },
  });
  lap(`queued ${job.id} in ${scratch}`);

  // 1. previews, then the gate waits for review
  let j = await runJob(job, { brand, log: lap });
  expect(
    j.stages.gate?.status === 'blocked' && /approve/.test(j.stages.gate.error ?? ''),
    'the first run stops at the gate for review',
  );
  expect(
    j.stages.preview?.result?.validation?.ok === true,
    'the episode preview passed its checks',
  );
  const sp = j.stages['shorts-preview']?.result?.shorts ?? [];
  expect(sp.length >= 3 && sp.every((s) => s.ok), `${sp.length} Short previews made and checked`);
  expect(!j.stages.final, 'no final render before approval');
  const p = probe(j.stages.preview.result.file);
  expect(
    p.width === 1280 && p.height === 720 && Math.abs(p.fps - 30) < 0.05,
    `preview is 1280x720 30 fps (${p.width}x${p.height} ${p.fps.toFixed(2)})`,
  );

  // 2. approve, run again: earlier stages kept
  approve(loadJob(job.id));
  const kept = [];
  j = await runJob(loadJob(job.id), {
    brand,
    log: (m) => {
      lap(m);
      const k = /] (\S+): done earlier, kept/.exec(m);
      if (k) kept.push(k[1]);
    },
  });
  expect(
    ['check', 'preview', 'moments', 'shorts-preview'].every((s) => kept.includes(s)),
    `resumed: kept ${kept.join(', ')}`,
  );
  expect(
    j.status === 'done',
    `the job finished (${j.status}${
      j.status !== 'done'
        ? `: ${Object.entries(j.stages)
            .filter(([, s]) => s.error)
            .map(([k, s]) => `${k}: ${s.error}`)
            .join('; ')}`
        : ''
    })`,
  );
  if (j.status !== 'done') return;

  // 3. every delivered file
  const folder = j.stages.deliver.result.folder;
  const final = j.stages.final.result;
  const e = probe(final.file);
  expect(e.video === 'h264' && e.audio === 'aac', `episode is H.264/AAC (${e.video}/${e.audio})`);
  expect(e.width === 1920 && e.height === 1080, `episode is 1920x1080 (${e.width}x${e.height})`);
  expect(Math.abs(e.fps - 30) < 0.05, `episode is 30 fps (${e.fps.toFixed(2)})`);
  expect(
    Math.abs(e.seconds - final.seconds) < 0.25,
    `episode lasts the cut's ${final.seconds.toFixed(2)} s (${e.seconds.toFixed(2)} s)`,
  );
  expect(
    e.seconds >= 60 && e.seconds <= 180,
    `episode inside the 1-3 min target (${(e.seconds / 60).toFixed(2)} min)`,
  );
  const shorts = j.stages['shorts-final'].result.shorts.filter((s) => s.ok);
  expect(shorts.length >= 3 && shorts.length <= 5, `${shorts.length} Shorts`);
  for (const s of shorts) {
    const q = probe(s.file);
    expect(
      q.video === 'h264' &&
        q.audio === 'aac' &&
        q.width === 1080 &&
        q.height === 1920 &&
        Math.abs(q.fps - 60) < 0.05 &&
        q.seconds >= 19.5 &&
        q.seconds <= 61,
      `${s.id}: ${q.width}x${q.height} ${q.fps.toFixed(2)} fps ${q.seconds.toFixed(1)} s ${q.video}/${q.audio}`,
    );
    expect(existsSync(s.file.replace(/\.mp4$/, '.txt')), `${s.id}: titles and description written`);
  }
  const thumbs = j.stages.thumbnails.result.thumbnails;
  expect(thumbs.length === 3, `${thumbs.length} thumbnails`);
  for (const t of thumbs) {
    const q = probe(t.file);
    expect(
      q.width === 1280 && q.height === 720 && statSync(t.file).size < 2 * 1024 * 1024,
      `${t.id}: ${q.width}x${q.height}, ${(statSync(t.file).size / 1024).toFixed(0)} KB, "${t.text}"`,
    );
  }
  const yt = JSON.parse(readFileSync(join(folder, 'youtube.json'), 'utf8'));
  expect(
    yt.long.titles.length >= 3 && yt.long.titles.every((t) => t.length <= 100),
    `${yt.long.titles.length} titles, all <= 100 characters`,
  );
  expect(
    yt.long.chapters.ok &&
      yt.long.chapters.chapters[0].at === 0 &&
      yt.long.chapters.chapters.length >= 3,
    `${yt.long.chapters.chapters.length} chapters from 0:00`,
  );
  const lastChapter = yt.long.chapters.chapters.at(-1);
  expect(
    lastChapter.at < final.seconds - 10,
    'the last chapter starts at least 10 s before the end',
  );
  expect(
    /Chapters\n0:00 /.test(yt.long.description) && /Credits\n/.test(yt.long.description),
    'the description has chapters and credits',
  );
  expect(
    yt.long.tags.length > 5 && yt.long.hashtags.length >= 3,
    `${yt.long.tags.length} tags, ${yt.long.hashtags.join(' ')}`,
  );
  expect(
    yt.shorts.length === shorts.length &&
      yt.shorts.every((s) => s.titles.every((t) => /#Shorts$/.test(t))),
    'every Short has #Shorts titles',
  );
  const srt = readFileSync(join(folder, 'captions', 'episode.srt'), 'utf8');
  expect(
    /^1\n00:00:\d\d,\d{3} --> /.test(srt) && srt.split('\n\n').length > 10,
    `episode captions: ${srt.split('\n\n').length} cues`,
  );
  expect(existsSync(join(folder, 'REVIEW.md')), 'REVIEW.md written');
  lap(`files: ${readdirSync(folder).join(', ')}`);

  // 4. nothing to do the third time
  const again = [];
  j = await runJob(loadJob(job.id), {
    brand,
    log: (m) => /] (\S+): done earlier, kept/.test(m) && again.push(m),
  });
  expect(
    again.length === STAGES.length,
    `a third run makes nothing again (${again.length}/${STAGES.length} kept)`,
  );
}

try {
  await main();
} catch (e) {
  failures.push(e.stack ?? e.message);
  console.error(e);
}
if (failures.length) {
  console.error(`\nPRODUCTION E2E FAILED (${failures.length}); scratch kept: ${scratch}`);
  process.exit(1);
}
lap(`PRODUCTION E2E PASSED${argv.includes('--keep') ? `; files kept in ${scratch}` : ''}`);
if (!argv.includes('--keep')) rmSync(scratch, { recursive: true, force: true });
