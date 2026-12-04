/**
 * The storyboard render pipeline as functions (board.mjs is its command line;
 * the production queue calls these directly with exact presets):
 *
 *   checkBoard(sb, file, catalog)            schema, assets, script fidelity, continuity
 *   dialogueStage(sb, catalog, lap)          every line made or reused, timed, lip-synced
 *   audioStage(sb, plan, lines, out, render) mix, subtitles, dialogue checks
 *   renderBoard({ file, ... })               all of it, one Blender run per scene
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWav } from '../../tts/wav.mjs';
import { blenderJob, renderProfile } from '../assets.mjs';
import { elevenBlocked } from '../voice/config.mjs';
import { effectiveVoice, voiceIdentity } from '../voice/delivery.mjs';
import { generateDialogue, speakerVoice, spokenBeats } from '../voice/dialogue.mjs';
import { verifyDialogue } from '../voice/verify.mjs';
import { STORIES, bibleBefore, loadBible } from './continuity.mjs';
import { preflight } from './preflight.mjs';
import {
  castPictures,
  encode,
  exportSceneClips,
  mixAudio,
  stillFrames,
  thumbnails,
  writeBoard,
  writeSubtitles,
} from './render.mjs';
import {
  engineHash,
  frameCheck,
  qaLines,
  readManifest,
  scenesToRender,
  templateFor,
  writeManifest,
} from './scenes.mjs';
import { suggestShorts } from './shorts.mjs';
import { estimate, schedule } from './timing.mjs';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const writeJson = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);

export const scriptPath = (sb, boardFile) => {
  const p = sb.source.path;
  for (const c of [isAbsolute(p) ? p : join(REPO, p), join(dirname(boardFile), p)])
    if (existsSync(c)) return c;
  return null;
};

/** Estimate, check against script and bible, print the report. */
export function checkBoard(sb, boardFile, catalog) {
  estimate(sb, catalog);
  const sp = scriptPath(sb, boardFile);
  const script = sp ? readFileSync(sp, 'utf8') : null;
  // Compare with the series as it stood before this episode (never with itself).
  const bible = sb.series ? bibleBefore(loadBible(sb.series), sb.episode ?? Infinity) : null;
  const report = preflight(sb, catalog, { script, bible });
  if (!script)
    report.warnings.push({
      level: 'warning',
      code: 'no-script',
      where: 'source',
      message: `script ${sb.source.path} not found; fidelity not checked`,
    });
  return report;
}

/** Every spoken line made (or reused), timed and lip-synced, before anything is animated. */
export async function dialogueStage(sb, catalog, lap) {
  const faces = new Set(
    sb.characters
      .filter(
        (c) => catalog.assets[c.cast]?.rig?.faceUnit > 0 || catalog.assets[c.cast]?.rig?.mouth,
      )
      .map((c) => c.id),
  );
  const { lines, report } = await generateDialogue(sb, {
    cacheDir: join(STORIES, '_voice-cache'),
    faces,
    log: (m) => console.log(m),
  });
  lap(
    `dialogue: ${report.lines} lines (${report.generated} made, ${report.retimed} re-timed, ${report.cached} cached) by ${Object.entries(
      report.providers,
    )
      .map(([k, n]) => `${k} ${n}`)
      .join(
        ', ',
      )}${report.paidCharacters ? `; ${report.paidCharacters} paid characters` : '; no paid requests'}`,
  );
  for (const f of report.fallbacks) console.log(`   ${f}`);
  if (report.estimated.length)
    console.log(`   ! estimated word timings: ${report.estimated.join(', ')}`);
  return lines;
}

/** Mix, subtitles and the dialogue checks on the delivered track. */
export function audioStage(sb, plan, lines, out, render) {
  const wav = join(out, 'animatic.wav');
  mixAudio(plan, wav);
  const subs = writeSubtitles(plan, sb, out, { width: render.width, height: render.height });
  const paidAllowed = !elevenBlocked();
  const expected = {};
  for (const b of spokenBeats(sb))
    expected[b.id] = {
      speaker: b.kind === 'narration' ? 'narrator' : b.character,
      identity: voiceIdentity(effectiveVoice(speakerVoice(sb, b), { paidAllowed })),
    };
  const events = plan.scenes.flatMap((s) =>
    s.audio
      .filter((a) => a.voice)
      .map((a) => ({
        beat: a.beat,
        speaker: a.speaker,
        at: a.at,
        file: a.file,
        meta: lines[a.beat],
        sceneEnd: s.offsetSeconds + s.frames / plan.fps,
      })),
  );
  const mix = readWav(wav);
  const mono = new Int16Array(Math.floor(mix.pcm.length / mix.channels));
  for (let i = 0; i < mono.length; i++) {
    let v = 0;
    for (let c = 0; c < mix.channels; c++) v += mix.pcm[i * mix.channels + c];
    mono[i] = v / mix.channels;
  }
  const verdict = verifyDialogue({
    events,
    expected,
    cues: subs.cues,
    mix: { pcm: mono, sampleRate: mix.sampleRate },
    trackSeconds: mono.length / mix.sampleRate,
  });
  writeJson(join(out, 'dialogue.json'), {
    lines: Object.fromEntries(
      Object.entries(lines).map(([k, l]) => [
        k,
        {
          speaker: l.speaker,
          engine: l.engine,
          fallbackFor: l.fallbackFor,
          identity: l.identity,
          timing: l.timing,
          matched: l.matched,
          heard: l.heard,
          seconds: l.seconds,
          peakDb: l.peakDb,
          speechRmsDb: l.speechRmsDb,
          file: l.file,
          words: l.words,
        },
      ]),
    ),
    subtitles: subs.files,
    cues: subs.cues,
    checks: verdict,
  });
  console.log(
    `-- dialogue checks: ${verdict.ok ? 'OK' : 'FAILED'} (${verdict.errors.length} errors, ${verdict.warnings.length} warnings)`,
  );
  for (const e of verdict.errors) console.log(`   ✗ ${e.check}: ${e.message}`);
  for (const w of verdict.warnings) console.log(`   ! ${w.check}: ${w.message}`);
  return { wav, subs, verdict };
}

/** Render settings for a quality name (animatic | preview | final), portrait when 9:16. */
export function qualityRender(quality, aspect) {
  const prof = renderProfile();
  const base =
    quality === 'final'
      ? prof.final
      : quality === 'preview'
        ? prof
        : { engine: 'EEVEE', width: 640, height: 360, fps: 24, samples: 4 };
  const render = { ...base, threads: prof.threads };
  delete render.final;
  if (aspect === '9:16')
    Object.assign(render, {
      width: Math.min(base.width, base.height),
      height: Math.max(base.width, base.height),
    });
  return render;
}

/**
 * Checks, dialogue, one Blender run per scene (cached by hash: unchanged
 * scenes are reused), frame checks, then the products asked for.
 *
 * opts: {
 *   file             the board file (also where the script is looked up)
 *   sb               an in-memory board instead of reading `file` (a reframed Short)
 *   out              output folder; an earlier render there is resumed
 *   quality          animatic | preview | final (when `render` is not given)
 *   render, step     exact render settings and frame step (production presets)
 *   only, force      render these scenes again / render despite QA errors
 *   stills           one still per shot instead of video
 *   ranges           { sceneId: [firstFrame, lastFrame] }: only these scenes, only these
 *                    frames (or a function of the schedule that returns them)
 *   animatic         encode animatic.mp4 (default true unless ranges)
 *   clips            scene clips + clips/edit-plan.json for the editor
 *   subtitles        burn subtitles into the animatic (default true)
 *   board            write storyboard.html (default true unless ranges)
 *   lap              progress lines
 * }
 * -> { ok, out, sb, plan, lines, manifest, failed, media, report }
 */
export async function renderBoard(opts) {
  const lap = opts.lap ?? ((m) => console.log(`-- ${m}`));
  const file = opts.file;
  const sb = opts.sb ?? readJson(file);
  const catalog = opts.catalog ?? (await import('./catalog.mjs')).loadCatalog();
  const report = checkBoard(sb, file, catalog);
  if (!report.ok) return { ok: false, stage: 'check', report, sb };
  const out = resolve(opts.out);
  mkdirSync(out, { recursive: true });
  const lines = await dialogueStage(sb, catalog, lap);
  estimate(sb, catalog, lines);
  const quality = opts.quality ?? 'animatic';
  const render = opts.render ?? qualityRender(quality, sb.aspect);
  const step = opts.step ?? (quality === 'animatic' ? 2 : 1);
  const plan = schedule(sb, catalog, { fps: render.fps, lines });
  const ranges = (typeof opts.ranges === 'function' ? opts.ranges(plan) : opts.ranges) ?? null;
  // Subtitles are burned in by FFmpeg from the measured words (not drawn in 3D);
  // the shot slate only appears in animatics (and never in scene clips for the
  // editor, which adds its own titles).
  const slate = opts.slate ?? (quality === 'animatic' && !opts.clips && !ranges);
  for (const s of plan.scenes) s.overlays = { slate, captions: false };
  sb.estimates.actualSeconds = plan.seconds;
  for (const s of sb.scenes) {
    const sp = plan.scenes.find((x) => x.id === s.id);
    s.duration.actual = +(sp.frames / plan.fps).toFixed(2);
    for (const sh of s.shots) {
      const shp = sp.shots.find((x) => x.id === sh.id);
      sh.duration.actual = +((shp.end - shp.start) / plan.fps).toFixed(2);
      for (const b of sh.beats)
        b.duration.actual = +(plan.beats[b.id].end - plan.beats[b.id].start).toFixed(2);
    }
  }
  sb.shorts = sb.shorts?.length ? sb.shorts : suggestShorts(sb, { times: plan.beats });
  for (const x of sb.shorts)
    if (plan.beats[x.from] && plan.beats[x.to])
      x.seconds = +(plan.beats[x.to].end - plan.beats[x.from].start).toFixed(1);
  writeJson(join(out, 'schedule.json'), plan);
  lap(
    `schedule: ${plan.seconds.toFixed(1)} s, ${plan.scenes.reduce((n, s) => n + s.shots.length, 0)} shots`,
  );

  const stills = !!opts.stills;
  const frames = join(out, 'frames');
  const allStills = stills ? stillFrames(plan) : null;
  const settings = { render, step, stills, ...(ranges ? { ranges } : {}) };
  const engine = engineHash();
  const manifest = readManifest(out);
  const only = opts.only ?? null;
  for (const id of only ?? [])
    if (!plan.scenes.some((x) => x.id === id)) throw new Error(`--scene ${id}: no such scene`);
  const wanted = ranges ? { ...plan, scenes: plan.scenes.filter((s) => ranges[s.id]) } : plan;
  const todo = scenesToRender(wanted, manifest, settings, engine, {
    only,
    force: !!opts.force && !only,
    out,
  });
  const reused = wanted.scenes
    .filter((x) => !todo.some((t) => t.spec.id === x.id))
    .map((x) => x.id);
  if (reused.length) lap(`reusing ${reused.join(', ')} (unchanged)`);
  for (const { spec, hash, why } of todo) {
    const t1 = Date.now();
    const entry = { hash, why, at: new Date().toISOString() };
    try {
      const r = blenderJob(
        {
          action: 'scene',
          scene: spec,
          out_dir: out,
          template: templateFor(spec),
          render,
          frame_step: step,
          seed: 7,
          fps: render.fps,
          force: !!opts.force,
          ...(ranges ? { frame_range: ranges[spec.id] } : {}),
          ...(stills ? { stills: allStills[spec.id] ?? [] } : {}),
        },
        { echo: false },
      );
      Object.assign(entry, {
        rendered: r.rendered,
        qa: r.qa,
        device: r.device,
        buildSeconds: r.buildSeconds,
        renderSeconds: r.renderSeconds,
      });
      for (const t of r.turned ?? [])
        console.log(
          t.to == null
            ? `   ! ${t.shot}: ${t.by} blocks the camera from every angle tried`
            : `   camera ${t.shot}: ${t.by} was in the way, turned from ${t.from}° to ${t.to}°`,
        );
      const qaFile = join(out, 'scenes', `${spec.id}.qa.json`);
      if (existsSync(qaFile)) for (const l of qaLines(spec.id, readJson(qaFile))) console.log(l);
      if (r.rendered && !stills) {
        entry.frames = frameCheck(join(frames, spec.id));
        if (!entry.frames.ok) {
          entry.rendered = false;
          entry.error = `${entry.frames.black.length} black and ${entry.frames.flat.length} flat frames`;
          console.log(
            `   ✗ ${spec.id}: ${entry.error} (first: ${[...entry.frames.black, ...entry.frames.flat][0]})`,
          );
        }
      }
    } catch (e) {
      entry.rendered = false;
      entry.error = e.message.split('\n').slice(0, 30).join('\n');
      console.error(`   ✗ ${spec.id}: Blender failed\n${entry.error}`);
    }
    manifest.scenes[spec.id] = entry;
    manifest.engine = engine;
    manifest.storyboard = file ? resolve(file) : null;
    writeManifest(out, manifest);
    lap(
      `scene ${spec.id} (${why}): ${entry.rendered ? 'rendered' : 'NOT rendered'}` +
        `${entry.qa ? `, qa ${entry.qa.errors} errors ${entry.qa.warnings} warnings` : ''}` +
        ` in ${((Date.now() - t1) / 1000).toFixed(0)}s`,
    );
  }
  const failed = wanted.scenes.filter((x) => !manifest.scenes[x.id]?.rendered).map((x) => x.id);
  const result = {
    ok: !failed.length,
    out,
    sb,
    plan,
    lines,
    manifest,
    failed,
    report,
    render,
    step,
  };
  if (failed.length) return { ...result, stage: 'render' };
  const media = {};
  result.media = media;
  if (!stills && opts.animatic !== false && !ranges) {
    const { wav, subs, verdict } = audioStage(sb, plan, lines, out, render);
    media.animatic = join(out, 'animatic.mp4');
    media.subtitles = subs.files;
    media.dialogueChecks = verdict;
    const enc = encode(plan, frames, wav, media.animatic, {
      step,
      subtitles: opts.subtitles === false ? null : subs.files.ass,
    });
    if (opts.clips) {
      // One file per scene for ScreenFlow Studio (pnpm story:edit), with an edit plan.
      plan.width = render.width;
      plan.height = render.height;
      const ex = exportSceneClips(plan, sb, frames, join(out, 'clips'), { step, cues: subs.cues });
      media.clips = ex.clips;
      media.editPlan = ex.planFile;
      lap(
        `scene clips: ${ex.clips.map((c) => `${c.id} ${c.seconds}s`).join(', ')} → ${ex.planFile}`,
      );
    }
    if (!verdict.ok) result.ok = false;
    lap(`animatic: ${enc.seconds} s at ${enc.fps} fps → ${media.animatic}`);
  }
  if (opts.board !== false && !ranges) {
    const thumbs = thumbnails(plan, frames, join(out, 'board'), { step, stills });
    const castImages = castPictures(sb, join(out, 'board', 'cast'));
    writeJson(join(out, 'storyboard.json'), sb);
    const doc = writeBoard(sb, out, { thumbs, times: plan.beats, report, media, castImages });
    media.board = doc.html;
    lap(`storyboard: ${doc.html}`);
  }
  writeJson(join(out, 'report.json'), {
    storyboard: file ? resolve(file) : null,
    out,
    quality: opts.render ? 'custom' : quality,
    render,
    step,
    seconds: plan.seconds,
    estimateSeconds: sb.estimates.seconds,
    scenes: manifest.scenes,
    engine,
    checks: { errors: report.errors.length, warnings: report.warnings.length },
  });
  return result;
}

export { STORIES };
