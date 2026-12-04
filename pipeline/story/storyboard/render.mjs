/**
 * From a checked storyboard to things a person can look at:
 *
 *   (speech, word timings and mouth cues come from ../voice/dialogue.mjs)
 *   mixAudio()    voices, effects, music and ambience on one track; the bed ducks under speech
 *   writeSubtitles() word-timed subtitles (.ass karaoke, .vtt, .srt) from the measured words
 *   encode()      the rendered frames + track (+ burned subtitles) -> animatic.mp4
 *   writeBoard()  storyboard.html and storyboard.md with a picture per shot
 */
import { copyFileSync, existsSync, linkSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { LIB, get } from '../library/registry.mjs';
import { mediaSeconds, run, tool } from '../tools.mjs';
import { subtitleCues, toAss, toSrt, toVtt } from '../voice/subtitles.mjs';
import { framesOf } from './scenes.mjs';

// ----------------------------------------------------------------- audio
const audioFile = (id) => {
  const r = get(id);
  const f = r?.files.find((x) => x.role === 'audio');
  return f ? join(LIB, id, f.path) : null;
};

/**
 * FFmpeg inputs for a mix: one per looping music event (an endless input must
 * not go through asplit: a branch that ends would stall the others, and the
 * mix never finishes), one per effect file however often it plays.
 */
export function audioGroups(events) {
  const groups = [];
  for (const e of events) {
    let g = !e.music && groups.find((x) => !x.loop && x.file === e.file);
    if (!g) groups.push((g = { file: e.file, loop: !!e.music, uses: [] }));
    g.uses.push(e);
  }
  return groups;
}

/**
 * One WAV with every voice line, effect, the music and ambience of each scene
 * at its time. Three buses: voices; effects; a bed of music and ambience that
 * dips about 8 dB while anyone speaks (sidechain on the voices).
 */
export function mixAudio(plan, outWav) {
  const events = [];
  const bed = (id, at, len, volume) => {
    const f = audioFile(id);
    if (!f) return;
    const prev = events.findLast((e) => e.music && e.file === f);
    // The same loop in the next scene carries on instead of starting again.
    if (prev && Math.abs(prev.at + prev.music - at) < 0.05) prev.music += len;
    else events.push({ file: f, at, volume, music: len, bus: 'bed' });
  };
  for (const s of plan.scenes) {
    const len = s.frames / plan.fps;
    // Under dialogue the music steps back (about -7 dB); action scenes keep it.
    const talky = s.audio.some((a) => a.voice);
    if (s.music)
      bed(s.music.id, s.offsetSeconds, len, (s.music.volume ?? 0.25) * (talky ? 0.45 : 1));
    if (s.ambience) bed(s.ambience.id, s.offsetSeconds, len, s.ambience.volume ?? 0.3);
    for (const a of s.audio) {
      const f = a.file ?? audioFile(a.id);
      if (f)
        events.push({ file: f, at: a.at, volume: a.volume ?? 0.8, bus: a.voice ? 'voice' : 'sfx' });
    }
  }
  const groups = audioGroups(events);
  const inputs = groups.flatMap((g) =>
    g.loop ? ['-stream_loop', '-1', '-i', g.file] : ['-i', g.file],
  );
  const filters = [];
  const bus = { voice: [], sfx: [], bed: [] };
  let n = 0;
  groups.forEach(({ uses }, i) => {
    const outs = uses.map((_, j) => `[u${i}_${j}]`);
    filters.push(
      uses.length > 1 ? `[${i}:a]asplit=${uses.length}${outs.join('')}` : `[${i}:a]anull${outs[0]}`,
    );
    uses.forEach((e, j) => {
      const ms = Math.max(0, Math.round(e.at * 1000));
      const music = e.music
        ? `atrim=0:${e.music.toFixed(3)},afade=t=in:d=0.6,afade=t=out:st=${Math.max(0, e.music - 0.8).toFixed(3)}:d=0.8,`
        : '';
      // Every event becomes 48 kHz stereo before mixing (voices are 24 kHz mono).
      filters.push(
        `${outs[j]}aresample=48000,aformat=channel_layouts=stereo,${music}volume=${e.volume},adelay=${ms}:all=1[e${n}]`,
      );
      bus[e.bus].push(`[e${n}]`);
      n++;
    });
  });
  const total = plan.seconds;
  const mixOf = (labels, name) => {
    if (!labels.length) return null;
    filters.push(
      labels.length > 1
        ? `${labels.join('')}amix=inputs=${labels.length}:normalize=0:duration=longest[${name}]`
        : `${labels[0]}anull[${name}]`,
    );
    return `[${name}]`;
  };
  const voice = mixOf(bus.voice, 'vox');
  const sfx = mixOf(bus.sfx, 'fx');
  let bedOut = mixOf(bus.bed, 'bed');
  const finals = [];
  if (voice && bedOut) {
    filters.push('[vox]asplit=2[voxa][voxk]');
    filters.push(
      '[bed][voxk]sidechaincompress=threshold=0.008:ratio=10:attack=20:release=400:makeup=1[ducked]',
    );
    finals.push('[voxa]', '[ducked]');
    bedOut = null;
  } else if (voice) finals.push(voice);
  if (bedOut) finals.push(bedOut);
  if (sfx) finals.push(sfx);
  if (!finals.length) {
    filters.push('anullsrc=r=48000:cl=stereo[silent]');
    finals.push('[silent]');
  }
  filters.push(
    `${finals.join('')}amix=inputs=${finals.length}:normalize=0:duration=longest,apad,atrim=0:${total.toFixed(3)},alimiter=limit=0.9[out]`,
  );
  const script = `${outWav}.filter.txt`;
  writeFileSync(script, filters.join(';\n'));
  run(tool('ffmpeg'), [
    '-y',
    '-loglevel',
    'error',
    ...inputs,
    '-filter_complex_script',
    script,
    '-map',
    '[out]',
    '-ar',
    '48000',
    '-ac',
    '2',
    outWav,
  ]);
  return { file: outWav, events: events.length, voices: bus.voice.length };
}

/**
 * Word-timed subtitles for a plan: cues from the measured words of every
 * spoken line, written as subtitles.ass (karaoke, burned into the video),
 * subtitles.vtt (word timestamps) and subtitles.srt.
 */
export function writeSubtitles(plan, sb, outDir, { width = 1280, height = 720 } = {}) {
  const names = Object.fromEntries(sb.characters.map((c) => [c.id, c.name]));
  const lines = plan.scenes.flatMap((s) =>
    s.captions
      .filter((c) => c.words?.length)
      .map((c) => ({
        beat: c.beat,
        speaker: c.speaker,
        name: c.speaker === 'narrator' ? 'Narrator' : (names[c.speaker] ?? c.speaker),
        at: c.audioAt,
        end: c.endAt,
        words: c.words,
      })),
  );
  const cues = subtitleCues(lines);
  const files = {
    ass: join(outDir, 'subtitles.ass'),
    vtt: join(outDir, 'subtitles.vtt'),
    srt: join(outDir, 'subtitles.srt'),
  };
  writeFileSync(files.ass, toAss(cues, { width, height, title: sb.title }));
  writeFileSync(files.vtt, toVtt(cues));
  writeFileSync(files.srt, toSrt(cues));
  return { cues, files };
}

// ----------------------------------------------------------------- video
/** Rendered scene frames -> one numbered sequence -> MP4 with the audio track. */
export function encode(plan, framesRoot, audioWav, outMp4, { step = 2, subtitles = null } = {}) {
  const seq = join(framesRoot, '_seq');
  rmSync(seq, { recursive: true, force: true });
  mkdirSync(seq, { recursive: true });
  let n = 0;
  for (const s of plan.scenes) {
    const dir = join(framesRoot, s.id);
    for (const f of framesOf(dir)) {
      const dst = join(seq, `f_${String(++n).padStart(6, '0')}.png`);
      try {
        linkSync(join(dir, f), dst);
      } catch {
        copyFileSync(join(dir, f), dst);
      }
    }
  }
  const fps = plan.fps / step;
  run(
    tool('ffmpeg'),
    [
      '-y',
      '-loglevel',
      'error',
      '-framerate',
      String(fps),
      '-i',
      join(seq, 'f_%06d.png'),
      '-i',
      audioWav,
      '-map',
      '0:v',
      '-map',
      '1:a',
      // Subtitles are drawn by libass from the .ass file (run in its folder: no drive letter to escape).
      ...(subtitles
        ? [
            '-vf',
            process.platform === 'win32'
              ? `ass=${basename(subtitles)}:fontsdir='C\\:/Windows/Fonts'` // the font the .ass names (Segoe UI)
              : `ass=${basename(subtitles)}`,
          ]
        : []),
      '-c:v',
      'libx264',
      '-crf',
      '20',
      '-preset',
      'medium',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-t',
      plan.seconds.toFixed(3),
      '-movflags',
      '+faststart',
      outMp4,
    ],
    subtitles ? { cwd: dirname(subtitles) } : {},
  );
  rmSync(seq, { recursive: true, force: true });
  return { file: outMp4, frames: n, fps, seconds: +mediaSeconds(outMp4).toFixed(2) };
}

/**
 * One MP4 per scene for the editor: the scene's frames with its own sound
 * (dialogue, effects, ambience; no music: the editor adds music and ducks it),
 * plus edit-plan.json, which says what the editor should do with them:
 * order, captions with measured words, a transition into each scene, music,
 * titles. Returns { clips: [{ id, file, seconds }], planFile }.
 *
 * ranges: { sceneId: [fromSeconds, toSeconds] } (scene time): only those
 * scenes and only that part of each (a Short); the frames on disk start at
 * fromSeconds. meta: extra fields for the edit plan (kind, hook...).
 */
export function exportSceneClips(
  plan,
  sb,
  framesRoot,
  outDir,
  { step = 1, cues = [], ranges = null, meta = {} } = {},
) {
  mkdirSync(outDir, { recursive: true });
  // The scenes' own sound: the same mix without music.
  const dry = { ...plan, scenes: plan.scenes.map((s) => ({ ...s, music: null })) };
  const wav = join(outDir, 'scenes-sound.wav');
  mixAudio(dry, wav);
  const fps = plan.fps / step;
  const clips = [];
  const windowOf = (s) => ranges?.[s.id] ?? [0, s.frames / plan.fps];
  for (const s of plan.scenes.filter((x) => !ranges || ranges[x.id])) {
    const [t0, t1] = windowOf(s);
    const dir = join(framesRoot, s.id);
    const frames = framesOf(dir);
    const list = join(outDir, `${s.id}.frames.txt`);
    writeFileSync(
      list,
      frames
        .map((f) => `file '${join(dir, f).replace(/\\/g, '/')}'\nduration ${(1 / fps).toFixed(6)}`)
        .join('\n'),
    );
    const seconds = t1 - t0;
    const file = join(outDir, `${s.id}.mp4`);
    run(tool('ffmpeg'), [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      list,
      '-ss',
      (s.offsetSeconds + t0).toFixed(4),
      '-t',
      seconds.toFixed(4),
      '-i',
      wav,
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-r',
      String(fps),
      '-c:v',
      'libx264',
      '-crf',
      '18',
      '-preset',
      'medium',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-t',
      seconds.toFixed(4),
      '-movflags',
      '+faststart',
      file,
    ]);
    rmSync(list, { force: true });
    clips.push({
      id: s.id,
      file,
      seconds: +mediaSeconds(file).toFixed(3),
      planned: +seconds.toFixed(3),
    });
  }
  rmSync(wav, { force: true });
  const names = Object.fromEntries(sb.characters.map((c) => [c.id, c.name]));
  const sceneOf = (beat) => plan.beats[beat]?.scene;
  const used = sb.scenes.filter((s) => clips.some((c) => c.id === s.id));
  const scenes = used.map((s, i) => {
    const sp = plan.scenes.find((x) => x.id === s.id);
    const clip = clips.find((c) => c.id === s.id);
    const prev = used[i - 1];
    const [t0, t1] = windowOf(sp);
    const base = sp.offsetSeconds + t0;
    const end = sp.offsetSeconds + t1;
    const changed = prev && (prev.location !== s.location || prev.timeOfDay !== s.timeOfDay);
    return {
      id: s.id,
      title: s.title ?? s.id,
      file: clip.file,
      seconds: clip.seconds,
      // Into this scene: as written, or a dip to black when place or time changes, else a crossfade.
      // A Short cuts straight between its scenes.
      transitionIn:
        i === 0 ? null : ranges ? 'cut' : (s.transition ?? (changed ? 'dip' : 'crossfade')),
      captions: cues
        .filter((c) => sceneOf(c.beat) === s.id && c.end > base && c.start < end)
        .map((c) => {
          const at = (t) => +(Math.min(end, Math.max(base, t)) - base).toFixed(3);
          const words = c.words.filter((w) => w.start >= base - 0.01 && w.start < end);
          return {
            beat: c.beat,
            speaker: c.speaker,
            name: c.speaker === 'narrator' ? null : (names[c.speaker] ?? c.speaker),
            start: at(c.start),
            end: at(c.end),
            words: words.map((w) => ({ text: w.text, start: at(w.start), end: at(w.end) })),
          };
        })
        .filter((c) => c.words.length && c.end > c.start),
      // Speech in this scene, for checking the edited video later.
      lines: sp.audio
        .filter((a) => a.voice && a.at >= base - 0.01 && a.at < end)
        .map((a) => ({
          beat: a.beat,
          speaker: a.speaker,
          file: a.file,
          at: +(a.at - base).toFixed(4),
        })),
    };
  });
  const music = sb.scenes.find((s) => s.music)?.music ?? null;
  const editPlan = {
    schema: 'screenflow.story-edit',
    version: 1,
    id: sb.id,
    title: sb.title,
    series: sb.series ?? null,
    episode: sb.episode ?? null,
    logline: sb.logline ?? null,
    aspect: sb.aspect,
    fps,
    size: { width: plan.width ?? null, height: plan.height ?? null },
    music: music ? { id: music.id, file: audioFile(music.id), volume: music.volume ?? 0.25 } : null,
    scenes,
    ...meta,
  };
  const planFile = join(outDir, 'edit-plan.json');
  writeFileSync(planFile, `${JSON.stringify(editPlan, null, 2)}\n`);
  return { clips, planFile };
}

/** The rendered frame nearest the middle of each shot, as a small JPEG. */
export function thumbnails(plan, framesRoot, outDir, { step = 2, stills = false } = {}) {
  mkdirSync(outDir, { recursive: true });
  const out = {};
  for (const s of plan.scenes)
    for (const sh of s.shots) {
      const mid = Math.floor((sh.start + sh.end) / 2);
      const src = stills
        ? join(framesRoot, 'stills', `${sh.id}.png`)
        : join(
            framesRoot,
            s.id,
            `f_${String(Math.max(1, mid - ((mid - 1) % step))).padStart(4, '0')}.png`,
          );
      if (!existsSync(src)) continue;
      const dst = join(outDir, `${sh.id}.jpg`);
      run(tool('ffmpeg'), [
        '-y',
        '-loglevel',
        'error',
        '-i',
        src,
        '-vf',
        'scale=480:-2',
        '-q:v',
        '4',
        dst,
      ]);
      out[sh.id] = dst;
    }
  return out;
}

/** Stills to render for a storyboard without a full animatic: one per shot. */
export const stillFrames = (plan) =>
  Object.fromEntries(
    plan.scenes.map((s) => [
      s.id,
      s.shots.map((sh) => [sh.id, Math.floor((sh.start + sh.end) / 2)]),
    ]),
  );

// ----------------------------------------------------------------- storyboard document
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );
const SIZE_NAMES = {
  extreme_wide: 'Extreme wide',
  wide: 'Wide',
  full: 'Full',
  medium: 'Medium',
  medium_close: 'Medium close-up',
  closeup: 'Close-up',
  extreme_closeup: 'Extreme close-up',
};
const fmt = (sec) =>
  sec == null ? '–' : `${Math.floor(sec / 60)}:${(sec % 60).toFixed(1).padStart(4, '0')}`;

export function cameraText(cam, names) {
  const subj =
    Array.isArray(cam.subject) && typeof cam.subject[0] === 'string'
      ? cam.subject.map((x) => names[x] ?? x).join(' and ')
      : Array.isArray(cam.subject)
        ? `[${cam.subject.join(', ')}]`
        : (names[cam.subject] ?? cam.subject.replace(/_/g, ' '));
  const angle =
    typeof cam.angle === 'number' ? `${cam.angle}°` : (cam.angle ?? 'front').replace(/_/g, ' ');
  const elev =
    cam.elevation == null
      ? ''
      : cam.elevation < 0
        ? ', low angle'
        : cam.elevation > 30
          ? ', high angle'
          : '';
  const move = cam.move && cam.move !== 'static' ? `, ${cam.move.replace(/_/g, ' ')}` : '';
  return `${SIZE_NAMES[cam.size] ?? cam.size} on ${subj}, ${angle}${elev}${move}`;
}

function beatLines(sb, b, names) {
  const out = [];
  const actions = (b.actions ?? [])
    .map(
      (a) =>
        `${names[a.who] ?? a.who} ${a.do.replace(/_/g, ' ')}${a.to ? ` ${typeof a.to === 'string' ? (names[a.to] ?? a.to.replace(/_/g, ' ')) : 'there'}` : ''}${a.target ? ` → ${names[a.target] ?? String(a.target).replace(/_/g, ' ')}` : ''}${a.item ? ` (${sb.items?.[a.item]?.name ?? a.item})` : ''}${a.emotion ? ` [${a.emotion}]` : ''}`,
    )
    .join('; ');
  if (b.kind === 'dialogue')
    out.push({
      type: 'line',
      who: names[b.character] ?? b.character,
      emotion: b.emotion,
      text: b.text,
      edit: b.edit?.reason,
    });
  if (b.kind === 'narration') out.push({ type: 'narration', text: b.text });
  if (b.description) out.push({ type: 'action', text: b.description });
  if (actions) out.push({ type: 'blocking', text: actions });
  const cues = [
    ...(b.sfx ?? []).map((x) => `SFX ${x.id.split('.').pop()}`),
    ...(b.vfx ?? []).map((x) => `VFX ${x.id.split('.').pop()}`),
  ];
  if (cues.length) out.push({ type: 'cues', text: cues.join(' · ') });
  if (b.highlight) out.push({ type: 'highlight', text: b.highlight });
  return out;
}

/**
 * storyboard.html + storyboard.md. `thumbs`: { shotId: path }, `times`: beat
 * times from the schedule, `report`: preflight result, `media`: { animatic? }.
 */
export function writeBoard(
  sb,
  outDir,
  { thumbs = {}, times = {}, report = null, media = {}, castImages = {} } = {},
) {
  const names = Object.fromEntries(sb.characters.map((c) => [c.id, c.name]));
  const rel = (p) => relative(outDir, p).replace(/\\/g, '/');
  const shotTime = (sh) => {
    const a = times[sh.beats[0].id];
    const z = times[sh.beats.at(-1).id];
    return a && z ? [a.start, z.end] : null;
  };
  const md = [];
  md.push(`# ${sb.title}`, '');
  md.push(
    `${sb.game} · ${sb.format} (${sb.aspect}) · ${sb.scenes.length} scene${sb.scenes.length === 1 ? '' : 's'} · ${sb.scenes.reduce((n, s) => n + s.shots.length, 0)} shots · estimated ${fmt(sb.estimates?.seconds)}${sb.estimates?.actualSeconds ? ` · measured ${fmt(sb.estimates.actualSeconds)}` : ''}`,
    '',
  );
  if (sb.logline) md.push(`> ${sb.logline}`, '');
  md.push(
    '## Characters',
    '',
    '| Character | Personality | Look | Voice |',
    '| --- | --- | --- | --- |',
  );
  for (const c of sb.characters)
    md.push(
      `| ${c.name} | ${c.personality || '–'} | ${c.cast ?? 'none'}${c.appearance?.version ? ` v${c.appearance.version}` : ''} | ${c.voice ? `${c.voice.engine} ${c.voice.model ?? ''} #${c.voice.speaker ?? 0}` : '–'} |`,
    );
  md.push('', '## Locations', '');
  for (const l of sb.locations) md.push(`- **${l.name ?? l.id}** (${l.environment})`);
  for (const s of sb.scenes) {
    md.push('', `## ${s.id.toUpperCase()} · ${s.title ?? ''}`, '');
    md.push(
      `${s.location} · ${s.timeOfDay ?? ''} · lighting ${s.lighting ?? '–'} · ${s.mood ?? ''}${s.music ? ` · music ${s.music.id.split('.').pop()}` : ''} · ${fmt(s.duration?.actual ?? s.duration?.estimate)}`,
      '',
    );
    for (const sh of s.shots) {
      const t = shotTime(sh);
      md.push(
        `### ${sh.id} — ${cameraText(sh.camera, names)}${t ? ` (${fmt(t[0])}–${fmt(t[1])})` : ''}`,
        '',
      );
      if (thumbs[sh.id]) md.push(`![${sh.id}](${rel(thumbs[sh.id])})`, '');
      for (const b of sh.beats)
        for (const l of beatLines(sb, b, names)) {
          if (l.type === 'line')
            md.push(
              `**${l.who.toUpperCase()}**${l.emotion ? ` (${l.emotion})` : ''}: ${l.text}${l.edit ? ` _(edited: ${l.edit})_` : ''}  `,
            );
          else if (l.type === 'narration') md.push(`_NARRATOR: ${l.text}_  `);
          else if (l.type === 'highlight') md.push(`★ Short moment: ${l.text}  `);
          else md.push(`${l.type === 'cues' ? '♪' : '·'} ${l.text}  `);
        }
      md.push('');
    }
  }
  if (sb.shorts?.length) {
    md.push('## Shorts', '');
    for (const x of sb.shorts)
      md.push(
        `- **${x.title ?? x.id}** ${x.from} → ${x.to} (${x.seconds ?? '?'} s): ${x.reason}${x.hook ? ` — hook: “${x.hook}”` : ''}`,
      );
  }
  if (report) {
    md.push(
      '',
      '## Checks',
      '',
      `${report.errors.length} errors, ${report.warnings.length} warnings`,
      '',
    );
    for (const i of [...report.errors, ...report.warnings]) md.push(`- ${i.level}: ${i.message}`);
  }
  writeFileSync(join(outDir, 'storyboard.md'), `${md.join('\n')}\n`);

  // HTML: the same content laid out as cards.
  const vertical = sb.aspect === '9:16';
  const card = (s, sh) => {
    const t = shotTime(sh);
    const body = sh.beats
      .flatMap((b) => beatLines(sb, b, names))
      .map((l) =>
        l.type === 'line'
          ? `<p class="line"><b>${esc(l.who.toUpperCase())}</b>${l.emotion ? ` <i>(${esc(l.emotion)})</i>` : ''}: ${esc(l.text)}${l.edit ? ` <span class="edit">edited: ${esc(l.edit)}</span>` : ''}</p>`
          : l.type === 'narration'
            ? `<p class="narr">NARRATOR: ${esc(l.text)}</p>`
            : l.type === 'highlight'
              ? `<p class="hl">★ ${esc(l.text)}</p>`
              : `<p class="${l.type}">${esc(l.text)}</p>`,
      )
      .join('');
    return `<article class="shot"><div class="thumb">${thumbs[sh.id] ? `<img src="${esc(rel(thumbs[sh.id]))}" alt="${esc(sh.id)}">` : '<div class="noimg">no frame</div>'}</div>
<div class="meta"><span class="id">${esc(sh.id)}</span> <span class="time">${t ? `${fmt(t[0])}–${fmt(t[1])}` : `≈${(sh.duration?.estimate ?? 0).toFixed(1)} s`}</span></div>
<div class="cam">${esc(cameraText(sh.camera, names))}</div>${body}</article>`;
  };
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(sb.title)} — storyboard</title>
<style>
body{font:15px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;background:#f4f2ee;color:#1d1c1a}
header,section{max-width:1180px;margin:0 auto;padding:18px 24px}
h1{margin:6px 0 4px;font-size:28px}h2{margin:28px 0 8px;font-size:20px}
.sub{color:#5d5a55}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(${vertical ? 240 : 330}px,1fr));gap:14px}
.shot{background:#fff;border-radius:10px;padding:10px;box-shadow:0 1px 3px #0002}
.thumb img{width:100%;border-radius:6px;display:block}.noimg{aspect-ratio:${vertical ? '9/16' : '16/9'};background:#ddd;border-radius:6px;display:grid;place-items:center;color:#777}
.meta{display:flex;justify-content:space-between;margin-top:6px;font-weight:600}.time{color:#5d5a55;font-weight:400}
.cam{font-size:13px;color:#3e5f8a;margin:2px 0 6px}.shot p{margin:4px 0}.narr{font-style:italic;color:#4b4741}
.action{color:#4b4741}.blocking{font-size:12px;color:#6b665e}.cues{font-size:12px;color:#7a4f9a}.hl{color:#b5651d;font-weight:600}
.edit{font-size:12px;color:#b00}table{border-collapse:collapse;width:100%;background:#fff;border-radius:8px;overflow:hidden}
td,th{padding:6px 10px;border-bottom:1px solid #eee;text-align:left;vertical-align:top}td img{height:90px}
.scene-meta{color:#5d5a55;margin-top:-4px}.issues li.error{color:#b00}.issues li.warning{color:#8a5a00}
video{max-width:${vertical ? '360px' : '100%'};border-radius:8px;background:#000}
</style></head><body>
<header><div class="sub">${esc(sb.game)} · ${esc(sb.format)} ${esc(sb.aspect)}${sb.series ? ` · ${esc(sb.series)} episode ${sb.episode ?? 1}` : ''}</div>
<h1>${esc(sb.title)}</h1>${sb.logline ? `<p>${esc(sb.logline)}</p>` : ''}
<p class="sub">${sb.scenes.length} scene${sb.scenes.length === 1 ? '' : 's'} · ${sb.scenes.reduce((n, s) => n + s.shots.length, 0)} shots · estimated ${fmt(sb.estimates?.seconds)}${sb.estimates?.actualSeconds ? ` · measured ${fmt(sb.estimates.actualSeconds)}` : ''} · planned by ${esc(sb.plan?.interpreter ?? 'heuristic')}</p>
${media.animatic ? `<video controls src="${esc(rel(media.animatic))}"></video>` : ''}</header>
<section><h2>Characters</h2><table><tr><th></th><th>Character</th><th>Personality</th><th>Look</th><th>Voice</th></tr>
${sb.characters.map((c) => `<tr><td>${castImages[c.id] ? `<img src="${esc(rel(castImages[c.id]))}" alt="">` : ''}</td><td><b>${esc(c.name)}</b></td><td>${esc(c.personality || '–')}</td><td>${esc(c.appearance?.summary ?? '')}<br><small>${esc(c.cast ?? 'no character sheet')}${c.appearance?.version ? ` v${c.appearance.version}` : ''}</small></td><td>${c.voice ? `${esc(c.voice.engine)} #${c.voice.speaker ?? 0}` : '–'}</td></tr>`).join('\n')}
</table>
<h2>Locations</h2><ul>${sb.locations.map((l) => `<li><b>${esc(l.name ?? l.id)}</b> — ${esc(l.environment)}</li>`).join('')}</ul></section>
${sb.scenes
  .map(
    (s) => `<section><h2>${esc(s.id.toUpperCase())} · ${esc(s.title ?? '')}</h2>
<p class="scene-meta">${esc(s.location)} · ${esc(s.timeOfDay ?? '')} · lighting ${esc(s.lighting ?? '')} · ${esc(s.mood ?? '')}${s.music ? ` · music ${esc(s.music.id.split('.').pop())}` : ''}${s.atmosphere ? ` · ${esc(s.atmosphere)}` : ''} · ${fmt(s.duration?.actual ?? s.duration?.estimate)}</p>
<div class="grid">${s.shots.map((sh) => card(s, sh)).join('\n')}</div></section>`,
  )
  .join('\n')}
${sb.shorts?.length ? `<section><h2>Shorts</h2><ul>${sb.shorts.map((x) => `<li><b>${esc(x.title ?? x.id)}</b> — ${esc(x.from)} → ${esc(x.to)}, ${x.seconds ?? '?'} s: ${esc(x.reason)}${x.hook ? ` · hook “${esc(x.hook)}”` : ''}</li>`).join('')}</ul></section>` : ''}
${report ? `<section><h2>Checks</h2><p>${report.errors.length} errors · ${report.warnings.length} warnings · ${report.infos.length} notes</p><ul class="issues">${[...report.errors, ...report.warnings].map((i) => `<li class="${i.level}">${esc(i.code)}: ${esc(i.message)}</li>`).join('')}</ul></section>` : ''}
</body></html>
`;
  writeFileSync(join(outDir, 'storyboard.html'), html);
  return { html: join(outDir, 'storyboard.html'), md: join(outDir, 'storyboard.md') };
}

/** Cast turnaround pictures next to the storyboard (the library stays outside it). */
export function castPictures(sb, outDir) {
  const out = {};
  mkdirSync(outDir, { recursive: true });
  for (const c of sb.characters) {
    const f = c.cast && join(LIB, c.cast, 'turnaround.png');
    if (f && existsSync(f)) {
      const dst = join(outDir, `${c.id}.png`);
      run(tool('ffmpeg'), ['-y', '-loglevel', 'error', '-i', f, '-vf', 'scale=-2:180', dst]);
      out[c.id] = dst;
    }
  }
  return out;
}
