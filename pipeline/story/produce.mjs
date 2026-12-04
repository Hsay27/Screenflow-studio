#!/usr/bin/env node
/**
 * YouTube production queue: storyboard -> previews -> checks -> final
 * long-form video, Shorts, thumbnails and YouTube text, saved for your
 * review. Nothing is uploaded.
 *
 *   pnpm story:produce add <file.board.json> [--minutes 6-8 | any] [--shorts 3-5]
 *                          [--short-seconds 20-60] [--preview draft|standard|high]
 *                          [--final draft|standard|high] [--review] [--due 2026-12-10]
 *                          [--note "..."]
 *       Queue an episode. Every setting is per episode; the defaults come
 *       from ~/.screenflow/production/settings.json (see `settings`).
 *   pnpm story:produce run [<job> | --next | --all] [--until <stage>]
 *                          [--editor own] [--show-editor] [--brand brand.json]
 *       Run (or continue) jobs. Finished stages are kept; a failed or
 *       stopped run picks up where it ended. --editor own uses your open
 *       ScreenFlow Studio (Full control must be on) instead of the separate
 *       production editor.
 *   pnpm story:produce list                 the queue
 *   pnpm story:produce status <job>         stages, times, results, problems
 *   pnpm story:produce set <job> [--minutes 4-6] [--shorts 5] [--final standard] ...
 *       Change one queued episode's settings (what they affect is made again).
 *   pnpm story:produce approve <job>        previews look right: go on to the final render
 *   pnpm story:produce redo <job> <stage>   make that stage (and what depends on it) again
 *   pnpm story:produce moments <file.board.json> [--shorts 3-5] [--short-seconds 20-60]
 *       The moments and Shorts a storyboard would give (estimated times, no render).
 *   pnpm story:produce settings [--minutes 6-8] [--shorts 3-5] [--preview draft] [--final high] [--review]
 *       Show or change the defaults for new jobs.
 *   pnpm story:produce editor               open the production editor (its projects) to edit by hand
 *   pnpm story:produce remove <job>         take a job off the queue (its files stay)
 *
 * Stages: check, preview, moments, shorts-preview, gate, final, shorts-final,
 * thumbnails, metadata, deliver. Files: <Videos>/ScreenFlow Studio/Productions/<job>/.
 * Docs: docs/PRODUCTION.md.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEditor } from './edit/editor.mjs';
import { highlights, pickShorts } from './production/moments.mjs';
import { PRODUCTION_HOME, loadSettings } from './production/presets.mjs';
import {
  addJob,
  deliveriesDir,
  findJob,
  jobDir,
  jobSettings,
  listJobs,
  removeFromQueue,
  saveJob,
} from './production/queue.mjs';
import { STAGES, approve, runJob } from './production/runner.mjs';
import { loadCatalog } from './storyboard/catalog.mjs';
import { estimate } from './storyboard/timing.mjs';

const argv = process.argv.slice(2);
const BOOL = ['--review', '--next', '--all', '--show-editor', '--json', '--no-review'];
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const flag = (k) => argv.includes(`--${k}`);
const positional = argv.filter(
  (a, i) => !a.startsWith('--') && !(argv[i - 1]?.startsWith('--') && !BOOL.includes(argv[i - 1])),
);
const flagsFromArgs = () => ({
  minutes: opt('minutes'),
  shorts: opt('shorts'),
  shortSeconds: opt('short-seconds'),
  preview: opt('preview'),
  final: opt('final'),
  review: flag('review') ? true : flag('no-review') ? false : undefined,
});
const range = (r) => (r ? (r[0] === r[1] ? `${r[0]}` : `${r[0]}–${r[1]}`) : 'any');
const describeSettings = (s) =>
  `${range(s.minutes)} min, ${range(s.shorts)} Shorts of ${range(s.shortSeconds)} s, preview ${s.preview}, final ${s.final}${s.review ? ', review before final' : ''}`;

function cmdAdd() {
  const board = positional[1];
  if (!board)
    throw new Error('usage: produce add <file.board.json> [--minutes 6-8] [--shorts 3-5] ...');
  const job = addJob({
    board,
    flags: flagsFromArgs(),
    due: opt('due') ?? null,
    note: opt('note') ?? null,
  });
  console.log(`queued ${job.id}: "${job.title}"`);
  console.log(`  ${describeSettings(job.settings)}`);
  console.log(`  run it: pnpm story:produce run ${job.id}`);
}

function cmdList() {
  const jobs = listJobs();
  if (!jobs.length)
    return console.log('the queue is empty (pnpm story:produce add <file.board.json>)');
  for (const j of jobs) {
    const done = STAGES.filter((s) => j.stages[s]?.status === 'done').length;
    const at = STAGES.find((s) => j.stages[s]?.status && j.stages[s].status !== 'done');
    console.log(
      `${j.status.padEnd(8)} ${j.id}  "${j.title}"  ${done}/${STAGES.length} stages${at ? ` (${at}: ${j.stages[at].status})` : ''}${j.due ? `  due ${j.due}` : ''}`,
    );
    console.log(`         ${describeSettings(j.settings)}`);
  }
}

function cmdStatus() {
  const j = findJob(positional[1] ?? '');
  if (flag('json')) return console.log(JSON.stringify(j, null, 2));
  console.log(`${j.id}: "${j.title}" (${j.status})`);
  console.log(`  board ${j.board}`);
  console.log(`  ${describeSettings(j.settings)}${j.due ? `; due ${j.due}` : ''}`);
  for (const s of STAGES) {
    const st = j.stages[s];
    const r = st?.result;
    let extra = '';
    if (s === 'check' && r) extra = `≈${(r.estimateSeconds / 60).toFixed(1)} min estimated`;
    if ((s === 'preview' || s === 'final') && r)
      extra = `${(r.seconds / 60).toFixed(2)} min, checks ${r.validation?.ok ? 'passed' : 'FAILED'}: ${r.file}`;
    if (s === 'moments' && r) extra = r.note;
    if (s.startsWith('shorts-') && r)
      extra = r.shorts
        .map((x) => `${x.id} ${x.ok ? `${x.seconds.toFixed(1)}s` : 'failed'}`)
        .join(', ');
    if (s === 'thumbnails' && r) extra = r.thumbnails.map((t) => `"${t.text}"`).join(', ');
    if (s === 'deliver' && r) extra = r.folder;
    console.log(
      `  ${(st?.status ?? '-').padEnd(8)} ${s.padEnd(15)}${st?.seconds != null ? `${String(st.seconds).padStart(6)} s  ` : '          '}${extra}`,
    );
    if (st?.error) console.log(`           ${st.error.split('\n').join('\n           ')}`);
  }
  console.log(`  log ${join(jobDir(j.id), 'run.log')}`);
  console.log(`  files ${join(deliveriesDir(), j.id)}`);
}

async function cmdRun() {
  let jobs;
  if (flag('all')) jobs = listJobs().filter((j) => !['done', 'removed'].includes(j.status));
  else if (positional[1]) jobs = [findJob(positional[1])];
  else {
    const next = listJobs().find((j) => !['done', 'blocked', 'removed'].includes(j.status));
    jobs = next ? [next] : [];
  }
  if (!jobs.length) return console.log('nothing to run (pnpm story:produce list)');
  const until = opt('until');
  if (until && !STAGES.includes(until))
    throw new Error(`--until ${until}: one of ${STAGES.join(', ')}`);
  let failed = 0;
  for (const j of jobs) {
    console.log(`\n### ${j.id}: "${j.title}"`);
    const r = await runJob(j, {
      until,
      editor: opt('editor') === 'own' ? 'own' : 'isolated',
      headless: !flag('show-editor'),
      brand: opt('brand'),
    });
    console.log(`### ${r.id}: ${r.status}`);
    if (r.status === 'failed' || r.status === 'blocked') failed++;
  }
  if (failed) process.exitCode = 1;
}

function cmdSet() {
  const j = findJob(positional[1] ?? '');
  j.settings = jobSettings(flagsFromArgs(), j.settings);
  if (j.status === 'blocked' || j.status === 'failed') j.status = 'queued';
  saveJob(j);
  console.log(`${j.id}: ${describeSettings(j.settings)}`);
}

function cmdApprove() {
  const j = approve(findJob(positional[1] ?? ''));
  console.log(
    `${j.id}: previews approved; the final render runs on the next \`pnpm story:produce run ${j.id}\``,
  );
}

function cmdRedo() {
  const j = findJob(positional[1] ?? '');
  const stage = positional[2];
  if (!STAGES.includes(stage)) throw new Error(`stage: one of ${STAGES.join(', ')}`);
  // The stage and the ones after it run again (renders still reuse unchanged scenes).
  for (const s of STAGES.slice(STAGES.indexOf(stage))) delete j.stages[s];
  j.status = 'queued';
  saveJob(j);
  console.log(`${j.id}: ${stage} and later stages will run again`);
}

async function cmdMoments() {
  const file = positional[1];
  const sb = JSON.parse(readFileSync(file, 'utf8'));
  estimate(sb, loadCatalog());
  const s = jobSettings(flagsFromArgs());
  const r = pickShorts(sb, null, { count: s.shorts, seconds: s.shortSeconds });
  const h = highlights(sb, null);
  console.log(`${sb.title}: ≈${(sb.estimates.seconds / 60).toFixed(1)} min (estimated times)`);
  for (const [k, list] of Object.entries(h))
    if (list.length)
      console.log(
        `  ${k}: ${list.map((x) => `${x.beat} "${(x.line ?? '').slice(0, 40)}"`).join('; ')}`,
      );
  console.log(`  ${r.note}`);
  for (const x of r.shorts)
    console.log(
      `  ${x.id} ${x.kind} ${x.seconds}s ${x.from}..${x.to} (${x.score}): ${x.reasons.slice(0, 5).join(', ')}`,
    );
}

function cmdSettings() {
  const file = join(PRODUCTION_HOME, 'settings.json');
  const f = flagsFromArgs();
  if (Object.values(f).some((v) => v !== undefined)) {
    const s = jobSettings(f);
    mkdirSync(PRODUCTION_HOME, { recursive: true });
    writeFileSync(file, `${JSON.stringify(s, null, 2)}\n`);
    console.log(`saved ${file}`);
  }
  const s = jobSettings({}, loadSettings(file));
  console.log(`defaults for new jobs: ${describeSettings(s)}`);
  console.log(`(${existsSync(file) ? file : 'built-in; change with flags, e.g. --minutes 8-10'})`);
}

async function cmdEditor() {
  const ed = await startEditor({
    profile: join(PRODUCTION_HOME, 'editor-profile'),
    bridgeInfo: join(PRODUCTION_HOME, 'editor-bridge.json'),
    port: 3230,
    headless: false,
  });
  console.log(
    `production editor at http://localhost:${ed.port}: every job's projects are on its start page.\nClose its window and stop it with Ctrl+C here when you are done (or let \`produce run\` stop it).`,
  );
}

function cmdRemove() {
  const j = findJob(positional[1] ?? '');
  removeFromQueue(j.id);
  j.status = 'removed';
  saveJob(j);
  console.log(`${j.id} removed from the queue (files kept in ${jobDir(j.id)})`);
}

async function main() {
  switch (positional[0]) {
    case 'add':
      return cmdAdd();
    case 'list':
      return cmdList();
    case 'status':
      return cmdStatus();
    case 'run':
      return cmdRun();
    case 'set':
      return cmdSet();
    case 'approve':
      return cmdApprove();
    case 'redo':
      return cmdRedo();
    case 'moments':
      return cmdMoments();
    case 'settings':
      return cmdSettings();
    case 'editor':
      return cmdEditor();
    case 'remove':
      return cmdRemove();
    default:
      console.log(
        readFileSync(fileURLToPath(import.meta.url), 'utf8')
          .split('*/')[0]
          .replace(/^#!.*\n\/\*\*?/, '')
          .replace(/^ \* ?/gm, ''),
      );
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
