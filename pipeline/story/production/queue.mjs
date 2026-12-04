/**
 * The production queue: one job per episode, kept on disk so any run can
 * stop (a crash, a reboot, a failed check) and the next run picks up where
 * it left off.
 *
 *   ~/.screenflow/production/
 *     settings.json            your defaults (presets.mjs DEFAULT_SETTINGS)
 *     queue.json               job order
 *     jobs/<id>/job.json       settings, stage status, results
 *     jobs/<id>/overrides.json optional: your (or Claude's) choices that win
 *                              over the automatic ones (Shorts, titles, hooks,
 *                              thumbnail words)
 *     jobs/<id>/work/          renders (per quality and format), edits, stills
 *     jobs/<id>/run.log
 *     editor-profile/          the production editor's browser profile: the
 *                              ScreenFlow projects of every job live here
 *
 * Finished files for review: <Videos>/ScreenFlow Studio/Productions/<id>/.
 * Nothing is ever uploaded.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import {
  DEFAULT_SETTINGS,
  PRODUCTION_HOME,
  loadSettings,
  parseRange,
  QUALITIES,
} from './presets.mjs';

export const JOBS = join(PRODUCTION_HOME, 'jobs');
const QUEUE = join(PRODUCTION_HOME, 'queue.json');

/** Where finished files go (the same folder ScreenFlow Studio saves exports to). */
export function deliveriesDir() {
  if (process.env.SCREENFLOW_DELIVERIES) return process.env.SCREENFLOW_DELIVERIES;
  const videos = join(homedir(), process.platform === 'darwin' ? 'Movies' : 'Videos');
  return join(videos, 'ScreenFlow Studio', 'Productions');
}

export const slug = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]+/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 48) || 'episode';

/** A file-name-safe title: letters, numbers, spaces and simple punctuation. */
export const fileTitle = (s) =>
  String(s)
    .replace(/[<>:"/\\|?*]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'episode';

export const sha = (v) =>
  createHash('sha256')
    .update(typeof v === 'string' ? v : JSON.stringify(v))
    .digest('hex')
    .slice(0, 16);

const readJson = (f, d = null) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d);
const writeJson = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);

export function readQueue() {
  return readJson(QUEUE, { jobs: [] });
}

function writeQueue(q) {
  mkdirSync(PRODUCTION_HOME, { recursive: true });
  writeJson(QUEUE, q);
}

export const jobDir = (id) => join(JOBS, id);

export function loadJob(id) {
  const j = readJson(join(jobDir(id), 'job.json'));
  if (!j) throw new Error(`no job "${id}" (pnpm story:produce list)`);
  return j;
}

export function saveJob(job) {
  mkdirSync(jobDir(job.id), { recursive: true });
  job.updatedAt = new Date().toISOString();
  writeJson(join(jobDir(job.id), 'job.json'), job);
  return job;
}

export function listJobs() {
  const order = readQueue().jobs;
  const all = existsSync(JOBS)
    ? readdirSync(JOBS).filter((d) => existsSync(join(JOBS, d, 'job.json')))
    : [];
  const ids = [...order.filter((d) => all.includes(d)), ...all.filter((d) => !order.includes(d))];
  return ids.map(loadJob);
}

/** A job by id or by the start of its id. */
export function findJob(idOrPrefix) {
  const jobs = listJobs();
  const exact = jobs.find((j) => j.id === idOrPrefix);
  if (exact) return exact;
  const m = jobs.filter((j) => j.id.startsWith(idOrPrefix) || j.id.includes(idOrPrefix));
  if (m.length === 1) return m[0];
  throw new Error(
    m.length
      ? `"${idOrPrefix}" matches ${m.map((j) => j.id).join(', ')}`
      : `no job "${idOrPrefix}"`,
  );
}

export const overridesFile = (job) => join(jobDir(job.id), 'overrides.json');
export const loadOverrides = (job) => readJson(overridesFile(job), {});
export const boardHash = (file) => sha(readFileSync(file, 'utf8'));

/**
 * Job settings: flags over settings.json over the defaults.
 * flags: { minutes, shorts, shortSeconds, preview, final, review }
 */
export function jobSettings(flags = {}, base = loadSettings()) {
  const s = { ...DEFAULT_SETTINGS, ...base };
  if (flags.minutes != null)
    s.minutes = flags.minutes === 'any' ? null : parseRange(flags.minutes, 'minutes');
  if (flags.shorts != null) s.shorts = parseRange(flags.shorts, 'shorts');
  if (flags.shortSeconds != null) s.shortSeconds = parseRange(flags.shortSeconds, 'short-seconds');
  for (const k of ['preview', 'final'])
    if (flags[k] != null) {
      if (!QUALITIES.includes(flags[k]))
        throw new Error(`--${k} ${flags[k]}: use ${QUALITIES.join(', ')}`);
      s[k] = flags[k];
    }
  if (flags.review != null) s.review = !!flags.review;
  if (s.minutes) s.minutes = parseRange(s.minutes, 'minutes');
  s.shorts = parseRange(s.shorts, 'shorts');
  s.shortSeconds = parseRange(s.shortSeconds, 'short-seconds');
  return s;
}

/** Add an episode to the queue. board: a .board.json (draft and review it first). */
export function addJob({ board, flags = {}, due = null, note = null }) {
  const file = resolve(board);
  if (!existsSync(file)) throw new Error(`${file} not found`);
  if (!file.endsWith('.json'))
    throw new Error(
      `${basename(file)} is a script: make the storyboard first (pnpm story:board draft ${board}, then /storyboard in Claude Code), and add the .board.json`,
    );
  const sb = JSON.parse(readFileSync(file, 'utf8'));
  const day = new Date().toISOString().slice(0, 10);
  let id = `${day}-${slug(sb.title)}`;
  for (let n = 2; existsSync(jobDir(id)); n++) id = `${day}-${slug(sb.title)}-${n}`;
  const job = saveJob({
    id,
    title: sb.title,
    board: file,
    createdAt: new Date().toISOString(),
    due,
    note,
    settings: jobSettings(flags),
    status: 'queued',
    stages: {},
  });
  const q = readQueue();
  q.jobs.push(id);
  writeQueue(q);
  return job;
}

export function removeFromQueue(id) {
  const q = readQueue();
  q.jobs = q.jobs.filter((x) => x !== id);
  writeQueue(q);
}
