// Tests for the asset library: record schema, versioning, cast locks,
// procedural audio, verified sources, game profiles and cast sheets.
// Run: node --test pipeline/story/library/library.test.mjs
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MUSIC, SFX, SR, makeMusic, makeSfx, wavBytes } from './audio.mjs';
import {
  castStatus,
  scan,
  sha256Text,
  sheetInputs,
  stableHashes,
  validate,
  verify,
  writeAsset,
  writeIndex,
} from './registry.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const GAMES = join(here, '..', 'games');
const CAST = join(here, 'cast');

const good = () => ({
  id: 'minecraft.skin.test',
  version: 1,
  kind: 'skin',
  name: 'Test skin',
  games: ['minecraft'],
  tags: [],
  source: { type: 'procedural', generator: 'test' },
  license: { spdx: 'CC0-1.0', name: 'CC0', commercial: true },
  attribution: null,
  files: [{ role: 'png', path: 'skin.png', format: 'png', sha256: 'a'.repeat(64), bytes: 10 }],
});

function tempLib() {
  return mkdtempSync(join(tmpdir(), 'sf-lib-'));
}

test('a complete record is valid', () => {
  assert.deepEqual(validate(good()), []);
});

test('records without licence, credit or origin are rejected', () => {
  const noLicense = { ...good(), license: {} };
  assert.ok(validate(noLicense).some((e) => e.includes('license.spdx')));
  const ccby = { ...good(), license: { spdx: 'CC-BY-4.0', name: 'CC BY', commercial: true } };
  assert.ok(validate(ccby).some((e) => e.includes('attribution')));
  const mixed = { ...ccby, license: { ...ccby.license, spdx: 'CC0-1.0 AND CC-BY-4.0' } };
  assert.ok(
    validate(mixed).some((e) => e.includes('attribution')),
    'any CC BY part needs credit',
  );
  const dl = { ...good(), source: { type: 'download', url: 'http://example.com/x.glb' } };
  assert.ok(validate(dl).some((e) => e.includes('https')));
  const abs = { ...good(), files: [{ ...good().files[0], path: 'C:/x/skin.png' }] };
  assert.ok(validate(abs).some((e) => e.includes('relative')));
  const up = { ...good(), files: [{ ...good().files[0], path: '../skin.png' }] };
  assert.ok(validate(up).some((e) => e.includes('relative')));
  assert.ok(validate({ ...good(), kind: 'spaceship' }).some((e) => e.includes('kind')));
  assert.ok(validate({ ...good(), id: 'Bad Id' }).some((e) => e.includes('id')));
});

test('cast members must carry a lock of their inputs', () => {
  const c = { ...good(), id: 'cast.kip', kind: 'character' };
  assert.ok(validate(c).some((e) => e.includes('cast lock')));
  assert.deepEqual(validate({ ...c, cast: { inputs: {} } }), []);
});

test('writeAsset hashes files and bumps the version only when a file changes', () => {
  const lib = tempLib();
  try {
    const dir = join(lib, 'shared.sfx.test');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.wav'), 'one');
    const fields = {
      kind: 'sfx',
      name: 'Test',
      games: ['*'],
      tags: [],
      source: { type: 'procedural' },
      license: { spdx: 'CC0-1.0', name: 'CC0', commercial: true },
      attribution: null,
    };
    const files = [{ role: 'audio', path: 'a.wav', format: 'wav' }];
    const r1 = writeAsset('shared.sfx.test', fields, files, lib);
    assert.equal(r1.version, 1);
    assert.equal(r1.files[0].sha256, sha256Text('one'));
    assert.equal(writeAsset('shared.sfx.test', fields, files, lib).version, 1);
    writeFileSync(join(dir, 'a.wav'), 'two');
    const r3 = writeAsset('shared.sfx.test', fields, files, lib);
    assert.equal(r3.version, 2);
    assert.equal(r3.createdAt, r1.createdAt, 'createdAt survives rebuilds');
    assert.deepEqual(verify(r3, lib), []);
    writeFileSync(join(dir, 'a.wav'), 'tampered');
    assert.ok(verify(r3, lib)[0].includes('changed'));
    const idx = writeIndex(lib);
    assert.equal(idx.count, 1);
    assert.equal(idx.assets[0].files.audio, 'a.wav');
    assert.equal(scan(lib)[0]._errors.length, 0);
  } finally {
    rmSync(lib, { recursive: true, force: true });
  }
});

test('a re-saved .blend alone does not bump a model that has a GLB', () => {
  const lib = tempLib();
  try {
    const dir = join(lib, 'roblox.prop.coin');
    mkdirSync(dir, { recursive: true });
    const fields = { ...good(), id: undefined, version: undefined, files: undefined, kind: 'prop' };
    const files = [
      { role: 'blend', path: 'model.blend', format: 'blend' },
      { role: 'glb', path: 'model.glb', format: 'glb' },
    ];
    writeFileSync(join(dir, 'model.blend'), 'blend-run-1');
    writeFileSync(join(dir, 'model.glb'), 'mesh');
    assert.equal(writeAsset('roblox.prop.coin', fields, files, lib).version, 1);
    writeFileSync(join(dir, 'model.blend'), 'blend-run-2');
    const r = writeAsset('roblox.prop.coin', fields, files, lib);
    assert.equal(r.version, 1, 'same GLB: same content');
    assert.deepEqual(stableHashes(r.files), [sha256Text('mesh')]);
    writeFileSync(join(dir, 'model.glb'), 'new mesh');
    assert.equal(writeAsset('roblox.prop.coin', fields, files, lib).version, 2);
  } finally {
    rmSync(lib, { recursive: true, force: true });
  }
});

test('castStatus reports sheet and input changes', () => {
  const lib = tempLib();
  try {
    const skin = join(lib, 'minecraft.skin.kip');
    mkdirSync(skin, { recursive: true });
    writeFileSync(join(skin, 'skin.png'), 'pixels');
    const skinFields = {
      kind: 'skin',
      name: 'Kip',
      games: ['minecraft'],
      tags: [],
      source: { type: 'procedural' },
      license: { spdx: 'CC0-1.0', name: 'CC0', commercial: true },
      attribution: null,
    };
    const skinFiles = [{ role: 'png', path: 'skin.png', format: 'png' }];
    const skinRec = writeAsset('minecraft.skin.kip', skinFields, skinFiles, lib);
    const sheetText = JSON.stringify({
      id: 'kip',
      game: 'minecraft',
      skin: { asset: 'minecraft.skin.kip' },
    });
    assert.deepEqual(sheetInputs(JSON.parse(sheetText), lib), ['minecraft.skin.kip']);
    assert.equal(castStatus(sheetText, lib).state, 'not-built');
    const cast = join(lib, 'cast.kip');
    mkdirSync(cast, { recursive: true });
    writeFileSync(join(cast, 'model.blend'), 'blend');
    writeAsset(
      'cast.kip',
      {
        kind: 'character',
        name: 'Kip',
        games: ['minecraft'],
        tags: [],
        source: { type: 'procedural' },
        license: { spdx: 'CC0-1.0', name: 'CC0', commercial: true },
        attribution: null,
        cast: {
          sheetSha256: sha256Text(sheetText),
          inputs: {
            'minecraft.skin.kip': { version: 1, sha256: skinRec.files.map((f) => f.sha256) },
          },
        },
      },
      [{ role: 'blend', path: 'model.blend', format: 'blend' }],
      lib,
    );
    assert.equal(castStatus(sheetText, lib).state, 'current');
    const edited = JSON.stringify({ ...JSON.parse(sheetText), rig: 'block-slim' });
    assert.deepEqual(castStatus(edited, lib).reasons, ['sheet changed']);
    writeFileSync(join(skin, 'skin.png'), 'repainted');
    assert.equal(writeAsset('minecraft.skin.kip', skinFields, skinFiles, lib).version, 2);
    const st = castStatus(sheetText, lib);
    assert.equal(st.state, 'stale');
    assert.ok(st.reasons[0].startsWith('minecraft.skin.kip changed'));
  } finally {
    rmSync(lib, { recursive: true, force: true });
  }
});

test('procedural audio is deterministic, audible and within range', () => {
  for (const name of Object.keys(SFX)) {
    const a = makeSfx(name);
    const b = makeSfx(name);
    assert.deepEqual(a, b, `${name} is not deterministic`);
    const peak = a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.ok(peak > 0.5 && peak <= 0.9, `${name} peak ${peak}`);
    assert.ok(a.length > SR * 0.02 && a.length < SR * 2, `${name} length`);
  }
  for (const [name, spec] of Object.entries(MUSIC)) {
    const m = makeMusic(name);
    assert.ok(Math.abs(m.seconds - (16 * 60) / spec.bpm) < 1e-9, `${name} is 4 bars`);
    assert.equal(m.samples.length, Math.round(m.seconds * SR));
  }
  const wav = wavBytes(new Float32Array([0, 1, -1]));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), SR);
  assert.equal(wav.readInt16LE(46), 32767);
  assert.equal(wav.length, 44 + 6);
});

test('every verified source has an id, a provider and a usable licence', () => {
  const { providers, assets } = JSON.parse(readFileSync(join(here, 'sources.json'), 'utf8'));
  const ids = new Set();
  for (const a of assets) {
    assert.ok(/^[a-z0-9-]+(\.[a-z0-9_-]+)+$/.test(a.id), `bad id ${a.id}`);
    assert.ok(!ids.has(a.id), `duplicate ${a.id}`);
    ids.add(a.id);
    assert.ok(providers[a.provider], `${a.id}: unknown provider ${a.provider}`);
    const lic = a.license ?? providers[a.provider].license;
    assert.ok(lic?.spdx && typeof lic.commercial === 'boolean', `${a.id}: licence`);
    assert.equal(lic.commercial, true, `${a.id}: must allow commercial use`);
    if (/\bCC-BY/.test(lic.spdx)) assert.ok(a.attribution, `${a.id}: CC BY needs attribution`);
    if (a.provider === 'khronos')
      assert.match(a.sha256, /^[0-9a-f]{64}$/, `${a.id}: pinned sha256`);
    if (a.provider === 'polyhaven') assert.ok(a.asset, `${a.id}: Poly Haven asset id`);
  }
  assert.match(providers.khronos.commit, /^[0-9a-f]{40}$/, 'Khronos files are pinned to a commit');
});

const gameIds = readdirSync(GAMES).filter((g) => existsSync(join(GAMES, g, 'profile.json')));

test('every game profile is a self-contained adapter', () => {
  assert.deepEqual(gameIds.sort(), ['fantasy', 'generic', 'minecraft', 'roblox', 'tactical']);
  for (const g of gameIds) {
    const p = JSON.parse(readFileSync(join(GAMES, g, 'profile.json'), 'utf8'));
    assert.equal(p.id, g);
    for (const k of ['name', 'description', 'skeleton']) assert.ok(p[k], `${g}: ${k}`);
    for (const k of ['rigTypes', 'importFormats', 'legal', 'cast'])
      assert.ok(Array.isArray(p[k]), `${g}: ${k}`);
    const src = readFileSync(join(GAMES, g, 'adapter.py'), 'utf8');
    for (const fn of ['recipes', 'build_character', 'showcase'])
      assert.match(src, new RegExp(`^def ${fn}\\(`, 'm'), `${g}: adapter defines ${fn}()`);
    for (const c of p.cast)
      assert.ok(existsSync(join(CAST, `${c}.json`)), `${g}: cast sheet ${c}.json`);
  }
});

test('cast sheets name their game, file and voice consistently', () => {
  for (const f of readdirSync(CAST).filter((x) => x.endsWith('.json'))) {
    const s = JSON.parse(readFileSync(join(CAST, f), 'utf8'));
    assert.equal(`${s.id}.json`, f);
    assert.ok(gameIds.includes(s.game), `${f}: unknown game ${s.game}`);
    assert.ok(s.name && s.description, `${f}: name and description`);
    if (s.voice) assert.equal(s.voice.engine, 'piper', `${f}: free offline voice first`);
  }
});
