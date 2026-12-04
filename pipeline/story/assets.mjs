#!/usr/bin/env node
/**
 * The gaming asset library CLI (pnpm story:assets <command>).
 *
 *   build [--game <id>|shared] [--only <id,id>] [--force]   procedural assets (Blender) + audio
 *   audio [--force]                                          procedural SFX and music (WAV)
 *   fetch [--only <id,id>] [--force]                         verified downloads from library/sources.json
 *   import <file> --id <id> --license <SPDX> --license-name <text> --commercial yes|no
 *          (--source-url <https url> | --own) [--attribution <text>] [--kind model] [--games a,b]
 *          [--name <text>] [--tags a,b] [--overrides bones.json]
 *   inspect <file> [--overrides bones.json]                  what is in a model file (rig, bone map)
 *   world <game> <file> [--out preview.png]                  import a world/map export (Mineways OBJ, Studio OBJ/FBX)
 *   cast build [<id> ...] | cast check                       consistent characters from library/cast/*.json
 *   list [--game <id>] [--kind <kind>]   show <id>   verify   index   games
 *
 * The library lives in ~/.screenflow/assets/library (never in the repo).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROFILE_PATH, chooseProfile, inspect as inspectHardware } from './hardware.mjs';
import {
  AMBIENCE,
  MUSIC,
  SFX,
  makeAmbience,
  makeMusic,
  makeSfx,
  writeWav,
} from './library/audio.mjs';
import {
  LIB,
  SF_HOME,
  castStatus,
  get,
  scan,
  sha256,
  sha256Text,
  validate,
  verify,
  writeAsset,
  writeIndex,
} from './library/registry.mjs';
import { run, tool } from './tools.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const GAMES_DIR = join(here, 'games');
const CAST_DIR = join(here, 'library', 'cast');
const SOURCES = join(here, 'library', 'sources.json');
const UA = { 'User-Agent': 'ScreenFlowStudio-story-tools/0.1' }; // no personal data

const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const flag = (k) => argv.includes(`--${k}`);
const list = (s) =>
  s
    ? s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : null;
const positional = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));

export function games() {
  return readdirSync(GAMES_DIR)
    .filter(
      (g) =>
        existsSync(join(GAMES_DIR, g, 'profile.json')) &&
        existsSync(join(GAMES_DIR, g, 'adapter.py')),
    )
    .map((g) => JSON.parse(readFileSync(join(GAMES_DIR, g, 'profile.json'), 'utf8')));
}

export function renderProfile() {
  const p = existsSync(PROFILE_PATH)
    ? JSON.parse(readFileSync(PROFILE_PATH, 'utf8'))
    : chooseProfile(inspectHardware());
  return { ...p.preview, threads: p.threads, final: { ...p.final, threads: p.threads } };
}

/** Run asset_job.py in Blender; returns the JOB_OK payload. */
export function blenderJob(job, { echo = true } = {}) {
  const dir = join(SF_HOME, 'assets', 'jobs');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${job.action}-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify(job, null, 2));
  let r;
  try {
    r = run(tool('blender'), [
      '-b',
      '--factory-startup',
      '--python-exit-code',
      '1',
      '--python',
      join(here, 'blender', 'asset_job.py'),
      '--',
      file,
    ]);
  } catch (e) {
    throw new Error(`Blender job ${job.action} failed:\n${e.message}`);
  }
  const lines = `${r.stdout}\n${r.stderr}`.split(/\r?\n/);
  if (echo) for (const l of lines) if (/^(built|cast) /.test(l)) console.log(`  ${l}`);
  const ok = lines.find((l) => l.startsWith('JOB_OK '));
  if (!ok)
    throw new Error(`Blender job ${job.action} did not finish:\n${lines.slice(-30).join('\n')}`);
  rmSync(file, { force: true });
  return JSON.parse(ok.slice(7));
}

// ----------------------------------------------------------------- audio
export function buildAudio(force = false) {
  const made = [];
  const generator = 'pipeline/story/library/audio.mjs';
  const license = {
    spdx: 'CC0-1.0',
    name: 'Original ScreenFlow procedural asset (CC0)',
    commercial: true,
    notes: 'Synthesised by code in this repository.',
  };
  const save = (id, kind, name, desc, samples, extra) => {
    if (!force && get(id)) return;
    const dir = join(LIB, id);
    mkdirSync(dir, { recursive: true });
    const file = `${id.split('.').pop()}.wav`;
    writeWav(join(dir, file), samples);
    const rec = writeAsset(
      id,
      {
        kind,
        name,
        description: desc,
        games: ['*'],
        tags: [kind],
        source: { type: 'procedural', generator, recipe: id, seed: 7 },
        license,
        attribution: null,
        ...extra,
      },
      [{ role: 'audio', path: file, format: 'wav' }],
    );
    made.push(`${id} v${rec.version}`);
  };
  for (const [k, s] of Object.entries(SFX))
    save(`shared.sfx.${k}`, 'sfx', `SFX: ${k}`, s.desc, makeSfx(k));
  for (const [k, a] of Object.entries(AMBIENCE))
    save(`shared.ambience.${k}`, 'ambience', `Ambience: ${k}`, a.desc, makeAmbience(k), {
      ambience: { loop: true },
    });
  for (const [k, m] of Object.entries(MUSIC)) {
    const out = makeMusic(k);
    save(`shared.music.${k}`, 'music', `Music: ${k}`, m.desc, out.samples, {
      music: { bpm: m.bpm, bars: out.bars, seconds: +out.seconds.toFixed(3), loop: true },
    });
  }
  return made;
}

// ----------------------------------------------------------------- downloads
async function download(url, file) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`download ${res.status} ${url}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}
const md5 = (file) => createHash('md5').update(readFileSync(file)).digest('hex');

async function fetchOne(src, providers) {
  const staging = join(SF_HOME, 'assets', 'downloads', src.id);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  if (src.provider === 'khronos') {
    const p = providers.khronos;
    const url = p.pattern.replace('{commit}', p.commit).replaceAll('{model}', src.model);
    const file = await download(url, join(staging, `${src.model}.glb`));
    const got = sha256(file);
    if (got !== src.sha256)
      throw new Error(`${src.id}: sha256 ${got} does not match the pinned ${src.sha256}`);
    return {
      path: file,
      source: {
        type: 'download',
        url,
        homepage: p.homepage,
        commit: p.commit,
        retrieved: new Date().toISOString(),
      },
      license: src.license,
      attribution: src.attribution,
      name: src.name,
    };
  }
  if (src.provider === 'polyhaven') {
    const p = providers.polyhaven;
    const files = await (await fetch(`${p.api}/files/${src.asset}`, { headers: UA })).json();
    const info = await (await fetch(`${p.api}/info/${src.asset}`, { headers: UA })).json();
    const g = files.gltf?.[src.res ?? '1k']?.gltf;
    if (!g)
      throw new Error(`${src.id}: Poly Haven has no ${src.res ?? '1k'} glTF for ${src.asset}`);
    const main = await download(g.url, join(staging, basename(new URL(g.url).pathname)));
    if (md5(main) !== g.md5) throw new Error(`${src.id}: md5 mismatch for ${g.url}`);
    for (const [rel, f] of Object.entries(g.include ?? {})) {
      if (rel.includes('..')) throw new Error(`${src.id}: unsafe path ${rel}`);
      const out = await download(f.url, join(staging, rel));
      if (md5(out) !== f.md5) throw new Error(`${src.id}: md5 mismatch for ${rel}`);
    }
    const authors = Object.keys(info.authors ?? {}).join(', ');
    return {
      path: main,
      sourceDir: staging,
      source: {
        type: 'download',
        url: `https://polyhaven.com/a/${src.asset}`,
        api: `${p.api}/files/${src.asset}`,
        retrieved: new Date().toISOString(),
      },
      license: p.license,
      attribution: `${info.name} by ${authors} (Poly Haven, CC0)`,
      name: src.name ?? info.name,
      description: info.description,
    };
  }
  throw new Error(`${src.id}: unknown provider ${src.provider}`);
}

async function fetchAll(only, force) {
  const { providers, assets } = JSON.parse(readFileSync(SOURCES, 'utf8'));
  const done = [];
  for (const src of assets) {
    if (only && !only.includes(src.id)) continue;
    if (!force && !only && get(src.id)) continue;
    process.stdout.write(`-- ${src.id} … `);
    const d = await fetchOne(src, providers);
    const r = blenderJob(
      {
        action: 'import',
        path: d.path,
        source_dir: d.sourceDir,
        id: src.id,
        kind: src.kind,
        name: d.name,
        description: d.description ?? '',
        games: src.games,
        tags: src.tags ?? [],
        license: d.license,
        attribution: d.attribution,
        source: d.source,
        overrides: src.overrides,
      },
      { echo: false },
    );
    console.log(
      `v${r.version} (${r.info.triangles} tris${r.info.armatures.length ? `, rig: ${r.info.armatures[0].humanoid ? 'humanoid' : 'custom'}` : ''})`,
    );
    done.push(src.id);
  }
  return done;
}

// ----------------------------------------------------------------- cast
function sheets() {
  return readdirSync(CAST_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const text = readFileSync(join(CAST_DIR, f), 'utf8');
      return { text, sheet: JSON.parse(text), path: `pipeline/story/library/cast/${f}` };
    });
}

function castBuild(ids) {
  const chosen = sheets().filter((s) => !ids.length || ids.includes(s.sheet.id));
  if (!chosen.length) throw new Error(`no cast sheets match ${ids.join(', ')}`);
  for (const s of chosen) {
    const missing = s.sheet.game && !games().some((g) => g.id === s.sheet.game);
    if (missing) throw new Error(`${s.path}: unknown game ${s.sheet.game}`);
  }
  return blenderJob({
    action: 'cast',
    render: renderProfile(),
    sheets: chosen.map((s) => ({ ...s.sheet, _path: s.path, _sha256: sha256Text(s.text) })),
  });
}

// ----------------------------------------------------------------- commands
function printRecord(r) {
  console.log(JSON.stringify(r, null, 2));
}

async function main() {
  const cmd = positional[0];
  switch (cmd) {
    case 'build': {
      const game = opt('game');
      const only = list(opt('only'));
      const groups = game ? [game] : ['shared', ...games().map((g) => g.id)];
      console.log(`Building ${groups.join(', ')} into ${LIB}`);
      if (!game || game === 'shared') {
        const a = buildAudio(flag('force'));
        console.log(`  audio: ${a.length ? a.join(', ') : 'up to date'}`);
      }
      const r = blenderJob({ action: 'build', games: groups, only, force: flag('force') });
      console.log(`built ${r.built.length}, already present ${r.skipped} (${r.elapsed_s}s)`);
      writeIndex();
      break;
    }
    case 'audio':
      console.log(buildAudio(flag('force')).join('\n') || 'up to date');
      writeIndex();
      break;
    case 'fetch': {
      const done = await fetchAll(list(opt('only')), flag('force'));
      console.log(
        done.length ? `fetched ${done.length}` : 'nothing to fetch (use --force to refresh)',
      );
      writeIndex();
      break;
    }
    case 'import': {
      const file = positional[1];
      if (!file || !existsSync(file))
        throw new Error('usage: import <file> --id <id> --license <SPDX> ...');
      const id = opt('id');
      const spdx = opt('license');
      const licName = opt('license-name');
      const commercial = opt('commercial');
      const url = opt('source-url');
      const missing = [
        !id && '--id',
        !spdx && '--license',
        !licName && '--license-name',
        !['yes', 'no'].includes(commercial) && '--commercial yes|no',
        !url && !flag('own') && '--source-url <https url> (or --own for your own work)',
      ].filter(Boolean);
      if (missing.length)
        throw new Error(
          `Every asset needs its origin and licence on record. Missing: ${missing.join(', ')}.\n` +
            'Only import assets you made or that are published with a licence allowing this use; ' +
            'never models or textures extracted from games.',
        );
      const overrides = opt('overrides')
        ? JSON.parse(readFileSync(opt('overrides'), 'utf8'))
        : undefined;
      const ext = extname(file).toLowerCase();
      const r = blenderJob(
        {
          action: 'import',
          path: resolve(file),
          source_dir: ext === '.gltf' ? dirname(resolve(file)) : undefined,
          id,
          kind: opt('kind', 'model'),
          name: opt('name', basename(file)),
          games: list(opt('games')) ?? ['*'],
          tags: list(opt('tags')) ?? [],
          license: { spdx, name: licName, commercial: commercial === 'yes' },
          attribution: opt('attribution') ?? null,
          source: url
            ? { type: 'download', url, retrieved: new Date().toISOString() }
            : { type: 'import', notes: 'Imported by the user as their own work.' },
          overrides,
        },
        { echo: false },
      );
      const rec = get(id);
      const errs = validate(rec);
      if (errs.length) console.warn(`warning: ${errs.join('; ')}`);
      console.log(`imported ${id} v${r.version}`);
      writeIndex();
      break;
    }
    case 'world': {
      const [game, file] = [positional[1], positional[2]];
      if (!game || !file || !existsSync(file))
        throw new Error('usage: world <game> <file> [--out preview.png]');
      const out = resolve(opt('out', join(SF_HOME, 'assets', 'jobs', `world-${game}.png`)));
      const r = blenderJob(
        { action: 'world', game, path: resolve(file), out_png: out, render: renderProfile() },
        { echo: false },
      );
      console.log(
        `${r.objects} objects, ${r.info.triangles} triangles, ${r.info.dimensions.join(' x ')} m → ${r.preview}`,
      );
      break;
    }
    case 'inspect': {
      const file = positional[1];
      if (!file || !existsSync(file)) throw new Error('usage: inspect <file>');
      const overrides = opt('overrides')
        ? JSON.parse(readFileSync(opt('overrides'), 'utf8'))
        : undefined;
      printRecord(
        blenderJob({ action: 'inspect', path: resolve(file), overrides }, { echo: false }),
      );
      break;
    }
    case 'cast': {
      if (positional[1] === 'build') {
        const r = castBuild(positional.slice(2));
        console.log(
          `built ${r.cast.map((c) => `${c.id} v${c.version}`).join(', ')} (${r.elapsed_s}s)`,
        );
        writeIndex();
      } else if (positional[1] === 'check') {
        let stale = 0;
        for (const s of sheets()) {
          const st = castStatus(s.text);
          if (st.state !== 'current') stale++;
          console.log(
            `${st.state.padEnd(9)} ${st.id}${st.reasons.length ? `  (${st.reasons.join('; ')})` : ''}`,
          );
        }
        if (stale) process.exitCode = 1;
      } else throw new Error('usage: cast build [<id> ...] | cast check');
      break;
    }
    case 'list': {
      const game = opt('game');
      const kind = opt('kind');
      const recs = scan().filter(
        (r) =>
          (!game || r.games?.includes(game) || r.games?.includes('*')) &&
          (!kind || r.kind === kind),
      );
      for (const r of recs)
        console.log(
          `${r.id.padEnd(42)} v${String(r.version).padEnd(3)} ${String(r.kind).padEnd(12)} ${String(r.license?.spdx).padEnd(22)} ${r.source?.type}${r._errors.length ? '  INVALID' : ''}`,
        );
      console.log(`${recs.length} assets`);
      break;
    }
    case 'show': {
      const r = get(positional[1]);
      if (!r) throw new Error(`not in the library: ${positional[1]}`);
      printRecord(r);
      break;
    }
    case 'verify': {
      const problems = [];
      const recs = scan();
      for (const r of recs) {
        problems.push(...r._errors.map((e) => `${r.id}: ${e}`));
        if (!r._errors.length) problems.push(...verify(r));
      }
      for (const p of problems) console.log(p);
      console.log(`${recs.length} assets, ${problems.length} problems`);
      if (problems.length) process.exitCode = 1;
      break;
    }
    case 'index':
      console.log(`${writeIndex().count} assets indexed`);
      break;
    case 'games':
      for (const g of games()) console.log(`${g.id.padEnd(12)} ${g.name}`);
      break;
    default:
      console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
      if (cmd) process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
