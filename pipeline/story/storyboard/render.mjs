/**
 * From a checked storyboard to things a person can look at:
 *
 *   voices()      Piper speech for every line (cached by text + voice), measured with ffprobe
 *   lipSync()     Rhubarb mouth cues for lines spoken by characters with a face
 *   mixAudio()    voices, music, sound effects and footsteps on one track
 *   encode()      the rendered frames + track -> animatic.mp4
 *   writeBoard()  storyboard.html and storyboard.md with a picture per shot
 */
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { LIB, get, sha256Text } from '../library/registry.mjs';
import { mediaSeconds, run, tool, toolInfo } from '../tools.mjs';

// ----------------------------------------------------------------- voices
export function lineVoice(sb, b) {
  if (b.kind === 'narration') return sb.narrator?.voice ?? null;
  return sb.characters.find((c) => c.id === b.character)?.voice ?? null;
}

/** Synthesize every spoken line; returns { beatId: { file, seconds, text } }. */
export function voices(sb, cacheDir) {
  mkdirSync(cacheDir, { recursive: true });
  const jobs = new Map(); // model -> [{beat, file, text, speaker}]
  const out = {};
  for (const s of sb.scenes)
    for (const sh of s.shots)
      for (const b of sh.beats) {
        if (!b.text) continue;
        const v = lineVoice(sb, b);
        if (!v || v.engine === 'none') continue;
        if (v.engine !== 'piper')
          throw new Error(
            `${b.id}: voice engine ${v.engine} is not supported for animatics yet (use piper)`,
          );
        const model = v.model ?? 'voice-libritts';
        const key = sha256Text(JSON.stringify([b.text, model, v.speaker ?? 0, v.rate ?? 1])).slice(
          0,
          16,
        );
        const file = join(cacheDir, `${key}.wav`);
        out[b.id] = { file, text: b.text, voice: v };
        if (!existsSync(file))
          (jobs.get(model) ?? jobs.set(model, []).get(model)).push({
            file,
            text: b.text,
            speaker: v.speaker ?? 0,
            rate: v.rate ?? 1,
          });
      }
  for (const [model, list] of jobs) {
    // One Piper run per voice model and pace (a run loads the model once).
    for (const rate of new Set(list.map((x) => x.rate))) {
      const lines = list
        .filter((x) => x.rate === rate)
        .map((x) => JSON.stringify({ text: x.text, speaker_id: x.speaker, output_file: x.file }))
        .join('\n');
      run(
        tool('piper'),
        [
          '--model',
          toolInfo(model).path,
          '--json-input',
          '--length_scale',
          String(1 / rate),
          '--quiet',
        ],
        {
          input: `${lines}\n`,
        },
      );
    }
  }
  for (const v of Object.values(out)) {
    if (!existsSync(v.file)) throw new Error(`Piper did not write ${v.file}`);
    v.seconds = +mediaSeconds(v.file).toFixed(3);
  }
  return out;
}

/** Rhubarb mouth cues for each line (cached next to the wav). Adds .cues to `lines`. */
export function lipSync(sb, lines, faces) {
  for (const s of sb.scenes)
    for (const sh of s.shots)
      for (const b of sh.beats) {
        const l = lines[b.id];
        if (!l || b.kind !== 'dialogue' || !faces.has(b.character)) continue;
        const json = l.file.replace(/\.wav$/, '.cues.json');
        if (!existsSync(json)) {
          const txt = l.file.replace(/\.wav$/, '.txt');
          writeFileSync(txt, l.text);
          run(tool('rhubarb'), ['-q', '-f', 'json', '-o', json, '--dialogFile', txt, l.file]);
        }
        l.cues = JSON.parse(readFileSync(json, 'utf8')).mouthCues.map((c) => ({
          start: c.start,
          value: c.value,
        }));
      }
  return lines;
}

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

/** One WAV with every voice line, effect and the music of each scene at its time. */
export function mixAudio(plan, outWav) {
  const events = [];
  for (const s of plan.scenes) {
    const len = s.frames / plan.fps;
    if (s.music) {
      const f = audioFile(s.music.id);
      const prev = events.findLast((e) => e.music);
      // The same track in the next scene carries on instead of starting again.
      if (f && prev?.file === f && Math.abs(prev.at + prev.music - s.offsetSeconds) < 0.05)
        prev.music += len;
      else if (f)
        events.push({ file: f, at: s.offsetSeconds, volume: s.music.volume ?? 0.25, music: len });
    }
    for (const a of s.audio) {
      const f = a.file ?? audioFile(a.id);
      if (f) events.push({ file: f, at: a.at, volume: a.volume ?? 0.8 });
    }
  }
  const groups = audioGroups(events);
  const inputs = groups.flatMap((g) =>
    g.loop ? ['-stream_loop', '-1', '-i', g.file] : ['-i', g.file],
  );
  const filters = [];
  const labels = [];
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
      filters.push(`${outs[j]}${music}volume=${e.volume},adelay=${ms}:all=1[e${labels.length}]`);
      labels.push(`[e${labels.length}]`);
    });
  });
  const total = plan.seconds;
  filters.push(
    `${labels.join('')}amix=inputs=${labels.length}:normalize=0:duration=longest,apad,atrim=0:${total.toFixed(3)},alimiter=limit=0.9[out]`,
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
  return { file: outWav, events: events.length };
}

// ----------------------------------------------------------------- video
/** Rendered scene frames -> one numbered sequence -> MP4 with the audio track. */
export function encode(plan, framesRoot, audioWav, outMp4, { step = 2 } = {}) {
  const seq = join(framesRoot, '_seq');
  rmSync(seq, { recursive: true, force: true });
  mkdirSync(seq, { recursive: true });
  let n = 0;
  for (const s of plan.scenes) {
    const dir = join(framesRoot, s.id);
    for (const f of readdirSync(dir)
      .filter((x) => x.endsWith('.png'))
      .sort()) {
      const dst = join(seq, `f_${String(++n).padStart(6, '0')}.png`);
      try {
        linkSync(join(dir, f), dst);
      } catch {
        copyFileSync(join(dir, f), dst);
      }
    }
  }
  const fps = plan.fps / step;
  run(tool('ffmpeg'), [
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
  ]);
  rmSync(seq, { recursive: true, force: true });
  return { file: outMp4, frames: n, fps, seconds: +mediaSeconds(outMp4).toFixed(2) };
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
