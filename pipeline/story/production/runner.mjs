/**
 * Run a production job, stage by stage. A stage that finished with the same
 * inputs is skipped, so a stopped or failed run continues where it ended;
 * renders reuse every unchanged scene and every spoken line from the caches.
 *
 *   check          storyboard checks; estimated length against the target
 *   preview        long-form at the preview quality, edited in ScreenFlow
 *                  Studio, exported at 720p, validated
 *   moments        twists, emotional, funny and action moments; the Shorts
 *   shorts-preview each Short reframed for 9:16 and rendered at the preview
 *                  quality, edited, exported at 720p 60 fps, validated
 *   gate           only when every check passed (and, with review on, after
 *                  `produce approve`) does the final pass start
 *   final          long-form at the final quality, 1920x1080 30 fps
 *   shorts-final   each Short at the final quality, 1080x1920 60 fps
 *   thumbnails     concepts, Blender stills of the moments, finished images
 *   metadata       titles, descriptions, tags, hashtags, chapters, captions
 *   deliver        REVIEW.md; everything in the Productions folder
 *
 * Nothing is uploaded anywhere.
 */
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { startEditor } from '../edit/editor.mjs';
import { loadBrand } from '../edit/media.mjs';
import { editEpisode } from '../edit/workflow.mjs';
import { loadCatalog } from '../storyboard/catalog.mjs';
import { checkBoard, renderBoard } from '../storyboard/pipeline.mjs';
import { framesOf } from '../storyboard/scenes.mjs';
import {
  chapterText,
  chapters,
  credits,
  hashtagsFor,
  longDescription,
  shortText,
  srt,
  tagsFor,
  titleIdeas,
} from './metadata.mjs';
import { highlights, pickShorts } from './moments.mjs';
import { DELIVERY, PRODUCTION_HOME, renderFor } from './presets.mjs';
import {
  boardHash,
  deliveriesDir,
  fileTitle,
  jobDir,
  loadOverrides,
  saveJob,
  sha,
} from './queue.mjs';
import { renderShort } from './shorts.mjs';
import { composeThumbnail, thumbnailBoard, thumbnailConcepts } from './thumbnails.mjs';

export const STAGES = [
  'check',
  'preview',
  'moments',
  'shorts-preview',
  'gate',
  'final',
  'shorts-final',
  'thumbnails',
  'metadata',
  'deliver',
];

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const writeJson = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);
const pad = (n) => String(n).padStart(2, '0');

/** Move a saved export into the delivery folder (a copy when across drives). */
function moveInto(src, dst) {
  mkdirSync(join(dst, '..'), { recursive: true });
  rmSync(dst, { force: true });
  try {
    renameSync(src, dst);
  } catch {
    copyFileSync(src, dst);
    rmSync(src, { force: true });
  }
  return dst;
}

class StageError extends Error {
  constructor(message, { blocked = false } = {}) {
    super(message);
    this.blocked = blocked;
  }
}

/**
 * opts: { until (last stage to run), editor ('isolated' | 'own'), headless, log,
 *         brand (file or object), bridgeInfo (own editor's bridge file) }
 */
export async function runJob(job, opts = {}) {
  const dir = jobDir(job.id);
  const work = join(dir, 'work');
  mkdirSync(work, { recursive: true });
  const runLog = join(dir, 'run.log');
  const t0 = Date.now();
  const log = (m) => {
    const line = `[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`;
    (opts.log ?? console.log)(line);
    appendFileSync(runLog, `${line}\n`);
  };
  appendFileSync(runLog, `\n=== run ${new Date().toISOString()} ===\n`);
  const deliver = join(deliveriesDir(), job.id);
  const settings = job.settings;
  const brand = loadBrand(opts.brand ?? undefined);
  const catalog = loadCatalog();
  const file = job.board;
  if (!existsSync(file)) throw new Error(`the storyboard ${file} is gone`);
  const sb = readJson(file);
  const hash = boardHash(file);
  const overrides = loadOverrides(job);
  const title = overrides.title ?? sb.title;

  // The production editor: started on first use, stopped at the end of the run.
  let editor = null;
  const bridge = async () => {
    if (opts.editor === 'own') return opts.bridgeInfo;
    if (!editor)
      editor = await startEditor({
        profile: join(PRODUCTION_HOME, 'editor-profile'),
        bridgeInfo: join(PRODUCTION_HOME, 'editor-bridge.json'),
        port: 3230,
        headless: opts.headless !== false,
        log,
      });
    return editor.bridgeInfo;
  };
  const edit = async (planFile, o) => {
    const r = await editEpisode(planFile, { brand, bridgeInfo: await bridge(), log, ...o });
    if (r.proposed)
      throw new StageError(
        'full control is off in that editor: the edit was proposed there, nothing exported. Turn on "Full control" (or use the isolated production editor) and run again',
        { blocked: true },
      );
    if (!r.saved) throw new StageError('the editor did not export the video');
    return r;
  };

  // What each stage depends on: its own inputs and the stages before it. A
  // change re-runs the stage and everything that depends on it, nothing else.
  const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k] ?? null]));
  const DEPS = {
    check: { after: [], own: () => ({ hash, minutes: settings.minutes }) },
    preview: { after: ['check'], own: () => ({ q: settings.preview, brand }) },
    moments: {
      after: ['preview'],
      own: () => ({
        n: settings.shorts,
        s: settings.shortSeconds,
        o: pick(overrides, ['shorts', 'hooks', 'title']),
      }),
    },
    'shorts-preview': { after: ['moments'], own: () => ({ brand }) },
    gate: {
      after: ['preview', 'shorts-preview'],
      own: () => ({
        minutes: settings.minutes,
        review: settings.review,
        approved: job.approved?.key ?? null,
      }),
    },
    // The gate runs before these (stages run in order and stop at a blocked
    // one); their content depends only on what they render.
    final: { after: ['preview'], own: () => ({ q: settings.final, brand }) },
    'shorts-final': { after: ['shorts-preview'], own: () => ({ q: settings.final, brand }) },
    thumbnails: {
      after: ['final'],
      own: () => ({ o: pick(overrides, ['thumbnailTexts']), brand }),
    },
    metadata: {
      after: ['final', 'shorts-final', 'thumbnails', 'moments'],
      own: () => ({
        o: pick(overrides, ['titles', 'description', 'tags', 'hashtags', 'shortsText', 'title']),
        channel: brand.channel,
      }),
    },
    deliver: { after: ['metadata'], own: () => ({}) },
  };
  const keys = {};
  const keyOf = (stage) =>
    (keys[stage] ??= sha({ stage, own: DEPS[stage].own(), after: DEPS[stage].after.map(keyOf) }));
  /** Every file a stage produced still exists (delete one to have it made again). */
  const filesOf = (v) =>
    !v || typeof v !== 'object'
      ? []
      : Array.isArray(v)
        ? v.flatMap(filesOf)
        : Object.entries(v).flatMap(([k, x]) =>
            k === 'file' && typeof x === 'string' ? [x] : filesOf(x),
          );
  const result = (stage) => job.stages[stage]?.result ?? null;

  // ------------------------------------------------------------ the stages
  const longRender = async (quality) => {
    const { render, step, exportResolution } = renderFor(quality, 'long');
    const out = join(work, `long-${quality}`);
    log(
      `rendering the episode at ${quality} quality (${render.width}x${render.height}, ${render.fps / step} fps rendered)`,
    );
    const r = await renderBoard({
      file,
      sb: structuredClone(sb),
      out,
      render,
      step,
      clips: true,
      catalog,
      lap: log,
    });
    if (r.stage === 'check')
      throw new StageError('the storyboard has errors: pnpm story:board check', { blocked: true });
    if (r.failed?.length)
      throw new StageError(`scenes not rendered: ${r.failed.join(', ')} (see ${out})`);
    if (!r.media?.dialogueChecks?.ok)
      throw new StageError(`the dialogue checks failed (see ${join(out, 'dialogue.json')})`);
    return {
      out,
      planFile: r.media.editPlan,
      seconds: r.plan.seconds,
      exportResolution,
      render,
      step,
    };
  };

  const stages = {
    check: async () => {
      const r = checkBoard(structuredClone(sb), file, catalog);
      if (!r.ok)
        throw new StageError(
          `the storyboard has ${r.errors.length} error(s): ${r.errors
            .map((e) => e.message)
            .slice(0, 3)
            .join('; ')}`,
          { blocked: true },
        );
      const copy = structuredClone(sb);
      checkBoard(copy, file, catalog);
      const seconds = copy.estimates.seconds;
      if (settings.minutes) {
        const [lo, hi] = settings.minutes;
        // Estimates are rough: stop only when far outside (the gate checks the real length).
        if (seconds < lo * 60 * 0.8 || seconds > hi * 60 * 1.2)
          throw new StageError(
            `the story runs about ${(seconds / 60).toFixed(1)} min; the target is ${lo}–${hi} min. Lengthen or cut the script (or add it with --minutes ${Math.max(1, Math.round(seconds / 60))}, or --minutes any)`,
            { blocked: true },
          );
      }
      return { estimateSeconds: +seconds.toFixed(1), warnings: r.warnings.length };
    },

    preview: async () => {
      const q = settings.preview;
      const rr = await longRender(q);
      const e = await edit(rr.planFile, {
        name: `${title} (preview, ${q})`,
        kind: 'long',
        fps: DELIVERY.long.fps,
        resolution: '720p',
        exportName: `${job.id} preview`,
        work: join(work, `edit-long-${q}`),
      });
      const saved = moveInto(
        e.saved,
        join(deliver, 'previews', `${fileTitle(title)} (preview).mp4`),
      );
      return {
        render: rr.out,
        file: saved,
        seconds: e.outputSeconds,
        validation: { ok: e.validation.ok, errors: e.validation.errors },
        timeline: e.timeline,
        projectId: e.projectId,
      };
    },

    moments: async () => {
      const render = result('preview').render;
      const times = readJson(join(render, 'schedule.json')).beats;
      const hl = highlights(sb, times);
      let picks;
      if (overrides.shorts?.length) {
        // Your choice (or Claude's) wins: [{ from, to, hook?, title? }].
        picks = overrides.shorts.map((o, k) => {
          const a = times[o.from];
          const b = times[o.to];
          if (!a || !b)
            throw new StageError(`overrides.shorts[${k}]: unknown beat ${!a ? o.from : o.to}`, {
              blocked: true,
            });
          const scenes = [
            ...new Set(
              sb.scenes
                .filter((s) =>
                  s.shots.some((sh) =>
                    sh.beats.some(
                      (x) => times[x.id] && times[x.id].start < b.end && times[x.id].end > a.start,
                    ),
                  ),
                )
                .map((s) => s.id),
            ),
          ];
          return {
            id: `short-${k + 1}`,
            kind: o.kind ?? 'moment',
            from: o.from,
            to: o.to,
            start: a.start,
            end: b.end,
            seconds: +(b.end - a.start).toFixed(1),
            scenes,
            sceneTitles: sb.scenes.filter((s) => scenes.includes(s.id)).map((s) => s.title),
            hook: o.hook ?? null,
            peak: null,
            characters: [],
            reasons: ['chosen in overrides.json'],
            score: null,
          };
        });
        picks = { shorts: picks, enough: true, note: `${picks.length} Shorts from overrides.json` };
      } else
        picks = pickShorts(sb, times, { count: settings.shorts, seconds: settings.shortSeconds });
      for (const s of picks.shorts) {
        const o = overrides.hooks?.[s.id];
        s.hookText = o ?? (s.kind === 'twist' ? 'Wait for it…' : title);
      }
      log(`moments: ${picks.note}`);
      for (const s of picks.shorts)
        log(
          `   ${s.id} ${s.kind} ${s.seconds}s ${s.from}..${s.to}: ${s.reasons.slice(0, 4).join(', ')}`,
        );
      return { shorts: picks.shorts, enough: picks.enough, note: picks.note, highlights: hl };
    },

    'shorts-preview': async () => shortsPass(settings.preview, '720p', true),

    gate: async () => {
      const problems = [];
      const p = result('preview');
      if (!p?.validation?.ok)
        problems.push(
          `the episode preview failed its checks: ${(p?.validation?.errors ?? []).map((e) => e.message).join('; ')}`,
        );
      if (settings.minutes && p) {
        const [lo, hi] = settings.minutes;
        const min = p.seconds / 60;
        if (min < lo || min > hi)
          problems.push(`the episode is ${min.toFixed(2)} min; the target is ${lo}–${hi} min`);
      }
      const sp = result('shorts-preview')?.shorts ?? [];
      const good = sp.filter((s) => s.ok);
      for (const s of sp.filter((x) => !x.ok)) problems.push(`${s.id}: ${s.error}`);
      if (problems.length)
        throw new StageError(`not starting the final render:\n  - ${problems.join('\n  - ')}`, {
          blocked: true,
        });
      if (settings.review && job.approved?.key !== previewKey())
        throw new StageError(
          `previews are ready for review in ${join(deliver, 'previews')}; approve with: pnpm story:produce approve ${job.id}`,
          { blocked: true },
        );
      return { shorts: good.map((s) => s.id), approved: job.approved ?? null };
    },

    final: async () => {
      const q = settings.final;
      const rr = await longRender(q);
      const e = await edit(rr.planFile, {
        name: `${title}`,
        kind: 'long',
        fps: DELIVERY.long.fps,
        resolution: '1080p',
        exportName: `${job.id} final`,
        work: join(work, `edit-long-${q}`),
      });
      if (!e.validation.ok)
        throw new StageError(
          `the final video failed its checks: ${e.validation.errors.map((x) => x.message).join('; ')}`,
        );
      const saved = moveInto(e.saved, join(deliver, `${fileTitle(title)}.mp4`));
      return {
        render: rr.out,
        file: saved,
        seconds: e.outputSeconds,
        validation: { ok: true, measured: e.validation.measured.format },
        timeline: e.timeline,
        captions: e.captionsOut,
        projectId: e.projectId,
      };
    },

    'shorts-final': async () => shortsPass(settings.final, '1080p', false),

    thumbnails: async () => {
      const times = readJson(join(result('final').render, 'schedule.json')).beats;
      const concepts = thumbnailConcepts(sb, highlights(sb, times));
      const texts = overrides.thumbnailTexts ?? [];
      const { render } = renderFor(settings.final, 'long');
      const out = [];
      for (const [k, c] of concepts.entries()) {
        if (texts[k]) c.text = texts[k].toUpperCase();
        const dirK = join(work, `thumb-${k + 1}`);
        log(
          `thumbnail ${k + 1}: ${c.kind} at ${c.beat} (${c.characters.join(' + ')}), "${c.text}"`,
        );
        let frame = null;
        const r = await renderBoard({
          file,
          sb: thumbnailBoard(sb, c),
          out: dirK,
          render: { ...render, width: 1280, height: 720 },
          step: 1,
          catalog,
          ranges: (plan) => {
            const b = plan.beats[c.beat];
            const sp = plan.scenes.find((x) => x.id === b.scene);
            // A moment into the beat, when the reaction shows.
            const t = Math.min(b.end - 0.05, b.start + Math.min(0.8, (b.end - b.start) * 0.5));
            frame = Math.max(
              1,
              Math.min(sp.frames, Math.round((t - sp.offsetSeconds) * plan.fps) + 1),
            );
            return { [sp.id]: [frame, frame] };
          },
          lap: log,
        });
        if (!r.ok)
          throw new StageError(`thumbnail ${k + 1}: the still was not rendered (see ${dirK})`);
        const still = join(dirK, 'frames', c.scene, framesOf(join(dirK, 'frames', c.scene))[0]);
        const img = composeThumbnail(
          still,
          c,
          join(deliver, 'thumbnails', `thumbnail-${k + 1}.jpg`),
          brand,
        );
        out.push({ ...c, file: img.file, bytes: img.bytes, underLimit: img.underLimit, frame });
      }
      writeJson(join(deliver, 'thumbnails', 'concepts.json'), out);
      return { thumbnails: out };
    },

    metadata: async () => {
      const f = result('final');
      const m = result('moments');
      const shortsDone = result('shorts-final')?.shorts?.filter((s) => s.ok) ?? [];
      const ch = chapters(f.timeline);
      const lines = readJson(join(f.render, 'dialogue.json')).lines;
      const creditLines = credits(sb, catalog, lines);
      const tags = overrides.tags ?? tagsFor(sb, m.highlights);
      const hashtags = overrides.hashtags ?? hashtagsFor(sb);
      const titles = overrides.titles ?? titleIdeas(sb, m.highlights);
      const description =
        overrides.description ??
        longDescription(sb, {
          chapterList: ch.ok ? ch.chapters : null,
          highlights: m.highlights,
          creditLines,
          hashtags,
          channel: brand.channel,
        });
      const shorts = shortsDone.map((s) => {
        const meta = m.shorts.find((x) => x.id === s.id);
        const text = shortText(sb, meta, {
          longTitle: titles[0],
          creditLines,
          channel: brand.channel,
        });
        const o = overrides.shortsText?.[s.id] ?? {};
        return {
          id: s.id,
          file: s.file,
          seconds: s.seconds,
          kind: meta.kind,
          reasons: meta.reasons,
          ...text,
          ...o,
        };
      });
      const yt = {
        note: 'Drafts for your review. Nothing has been uploaded.',
        long: {
          file: f.file,
          seconds: f.seconds,
          titles,
          description,
          tags,
          hashtags,
          chapters: ch,
          captions: 'captions/episode.srt',
          thumbnails: (result('thumbnails')?.thumbnails ?? []).map((t) => ({
            file: t.file,
            text: t.text,
            kind: t.kind,
          })),
          credits: creditLines,
        },
        shorts,
      };
      mkdirSync(join(deliver, 'captions'), { recursive: true });
      writeFileSync(join(deliver, 'captions', 'episode.srt'), srt(f.captions));
      for (const s of shortsDone)
        writeFileSync(
          join(deliver, 'captions', `${s.id}.srt`),
          srt(s.captions ?? [], { speakers: false }),
        );
      writeJson(join(deliver, 'youtube.json'), yt);
      writeFileSync(join(deliver, 'description.txt'), `${description}\n`);
      writeFileSync(
        join(deliver, 'titles.txt'),
        `${titles.map((t) => `${t}  (${t.length})`).join('\n')}\n`,
      );
      writeFileSync(join(deliver, 'tags.txt'), `${tags.join(', ')}\n\n${hashtags.join(' ')}\n`);
      writeFileSync(
        join(deliver, 'chapters.txt'),
        ch.ok ? `${chapterText(ch.chapters)}\n` : `${ch.note}\n`,
      );
      for (const s of shorts)
        writeFileSync(
          s.file.replace(/\.mp4$/, '.txt'),
          `TITLE IDEAS\n${s.titles.join('\n')}\n\nDESCRIPTION\n${s.description}\n\nTAGS\n${s.tags.join(', ')}\n`,
        );
      return { chapters: ch, titles, shorts: shorts.length };
    },

    deliver: async () => {
      const review = reviewText();
      writeFileSync(join(deliver, 'REVIEW.md'), review);
      return { folder: deliver, review: join(deliver, 'REVIEW.md') };
    },
  };

  const previewKey = () => sha([job.stages.preview?.key, job.stages['shorts-preview']?.key]);

  /** Render, edit and check every Short at one quality. */
  async function shortsPass(quality, resolution, preview) {
    const m = result('moments');
    const allowed = preview ? null : new Set(result('gate')?.shorts ?? []);
    const out = [];
    for (const [k, s] of m.shorts.entries()) {
      if (allowed && !allowed.has(s.id)) continue;
      const n = pad(k + 1);
      log(`${s.id} (${quality}): ${s.kind}, ${s.seconds}s, ${s.from}..${s.to}`);
      try {
        const r = await renderShort({
          file,
          sb: structuredClone(sb),
          short: s,
          quality,
          out: join(work, `${s.id}-${quality}`),
          lap: log,
          catalog,
        });
        if (!r.ok) throw new Error(`not rendered (${r.stage}: ${(r.failed ?? []).join(', ')})`);
        const e = await edit(r.planFile, {
          name: `${title} · Short ${k + 1}${preview ? ' (preview)' : ''}`,
          kind: 'short',
          fps: DELIVERY.short.fps,
          resolution,
          hook: s.hookText,
          exportName: `${job.id} ${s.id}${preview ? ' preview' : ''}`,
          work: join(work, `edit-${s.id}-${quality}`),
        });
        if (!e.validation.ok)
          throw new Error(
            `failed its checks: ${e.validation.errors.map((x) => x.message).join('; ')}`,
          );
        const name = `${n} ${fileTitle(`${title} - ${s.kind}`)}.mp4`;
        const saved = moveInto(
          e.saved,
          join(deliver, preview ? join('previews', 'shorts') : 'shorts', name),
        );
        out.push({
          id: s.id,
          ok: true,
          file: saved,
          seconds: e.outputSeconds,
          captions: e.captionsOut,
          projectId: e.projectId,
        });
      } catch (err) {
        if (err instanceof StageError && err.blocked) throw err;
        log(`   ✗ ${s.id}: ${err.message.split('\n')[0]}`);
        out.push({ id: s.id, ok: false, error: err.message.split('\n')[0] });
      }
    }
    if (m.shorts.length && !out.some((x) => x.ok))
      throw new StageError(
        `no Short made it through (${out.map((x) => `${x.id}: ${x.error}`).join('; ')})`,
      );
    return { shorts: out };
  }

  function reviewText() {
    const p = result('preview');
    const f = result('final');
    const m = result('moments');
    const sf = result('shorts-final')?.shorts ?? [];
    const th = result('thumbnails')?.thumbnails ?? [];
    const md = result('metadata');
    const rel = (x) => (x ? x.replace(deliver, '.').replace(/\\/g, '/') : '-');
    const mins = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
    const lines = [
      `# ${title}: ready for review`,
      '',
      `Job \`${job.id}\`, finished ${new Date().toISOString().slice(0, 16).replace('T', ' ')}. Nothing has been uploaded.`,
      '',
      '## Files',
      '',
      `| What | File | Length | Checks |`,
      `| --- | --- | --- | --- |`,
      `| Episode (1920x1080, 30 fps) | ${rel(f?.file)} | ${f ? mins(f.seconds) : '-'} | ${f?.validation?.ok ? 'passed' : 'not run'} |`,
      ...sf.map(
        (s) =>
          `| ${s.id} (1080x1920, 60 fps) | ${rel(s.file)} | ${s.ok ? `${s.seconds.toFixed(1)} s` : '-'} | ${s.ok ? 'passed' : `failed: ${s.error}`} |`,
      ),
      `| Episode preview (${settings.preview}) | ${rel(p?.file)} | ${p ? mins(p.seconds) : '-'} | ${p?.validation?.ok ? 'passed' : 'failed'} |`,
      ...th.map(
        (t, i) =>
          `| Thumbnail ${i + 1}: "${t.text}" (${t.kind}) | ${rel(t.file)} | | ${t.underLimit ? 'under 2 MB' : 'OVER 2 MB'} |`,
      ),
      '',
      'Text: `youtube.json` (everything), `titles.txt`, `description.txt`, `tags.txt`, `chapters.txt`, `captions/*.srt`, and one `.txt` next to each Short.',
      '',
      '## Shorts',
      '',
      `${m?.note ?? ''}`,
      '',
      ...(m?.shorts ?? []).map(
        (s) =>
          `- **${s.id}** (${s.kind}, ${s.seconds} s, ${s.sceneTitles?.join(' → ')}): ${s.reasons.slice(0, 5).join(', ')}${s.hook ? `. Opens on: "${s.hook}"` : ''}`,
      ),
      '',
      '## Chapters',
      '',
      md?.chapters?.ok
        ? '```\n' + chapterText(md.chapters.chapters) + '\n```'
        : (md?.chapters?.note ?? '-'),
      '',
      '## Before you upload',
      '',
      '- [ ] Watch the whole episode and every Short (the checks are measured, but taste is yours).',
      '- [ ] Pick a title and a thumbnail; adjust the description.',
      '- [ ] YouTube Studio: set "Made for kids" yourself (it depends on your audience).',
      "- [ ] Upload `captions/episode.srt` (and each Short's) as subtitles if you want exact captions.",
      '- [ ] The chapters only appear if the description keeps them, starting at 0:00.',
      '',
      `Editable projects: open the production editor with \`pnpm story:produce editor\` (project ids: episode ${f?.projectId ?? '-'}${sf
        .filter((s) => s.ok)
        .map((s) => `, ${s.id} ${s.projectId}`)
        .join('')}).`,
      '',
    ];
    return lines.join('\n');
  }

  // ------------------------------------------------------------ the loop
  job.status = 'running';
  job.lastRun = new Date().toISOString();
  saveJob(job);
  try {
    for (const stage of STAGES) {
      const key = keyOf(stage);
      const had = job.stages[stage];
      const missing = filesOf(had?.result).filter((f) => !existsSync(f));
      if (had?.status === 'done' && had.key === key && !missing.length) {
        log(`${stage}: done earlier, kept`);
        if (stage === opts.until) break;
        continue;
      }
      if (had?.status === 'done' && missing.length)
        log(`${stage}: ${missing.length} file(s) gone, making them again`);
      const s0 = Date.now();
      job.stages[stage] = { status: 'running', key, startedAt: new Date().toISOString() };
      saveJob(job);
      log(`== ${stage}`);
      try {
        const r = await stages[stage]();
        job.stages[stage] = {
          status: 'done',
          key,
          startedAt: job.stages[stage].startedAt,
          seconds: Math.round((Date.now() - s0) / 1000),
          result: r,
        };
        saveJob(job);
      } catch (e) {
        job.stages[stage] = {
          status: e.blocked ? 'blocked' : 'failed',
          key,
          seconds: Math.round((Date.now() - s0) / 1000),
          error: e.message,
        };
        job.status = e.blocked ? 'blocked' : 'failed';
        saveJob(job);
        log(`${stage}: ${e.blocked ? 'BLOCKED' : 'FAILED'}: ${e.message}`);
        if (!e.blocked && !(e instanceof StageError)) log(e.stack ?? '');
        return job;
      }
      if (stage === opts.until) break;
    }
    const done = STAGES.every((s) => job.stages[s]?.status === 'done');
    job.status = done ? 'done' : 'paused';
    saveJob(job);
    log(done ? `done: ${deliver}` : `paused after ${opts.until}`);
    return job;
  } finally {
    if (editor) log(`production editor: ${editor.stop()}`);
  }
}

/** Mark a job's previews as approved for the final render. */
export function approve(job) {
  job.approved = {
    at: new Date().toISOString(),
    key: sha([job.stages.preview?.key, job.stages['shorts-preview']?.key]),
  };
  if (job.stages.gate?.status === 'blocked') delete job.stages.gate;
  job.status = 'queued';
  return saveJob(job);
}
