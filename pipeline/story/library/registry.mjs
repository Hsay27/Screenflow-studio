/**
 * The asset registry: every asset in ~/.screenflow/assets/library/<id>/ has an
 * asset.json record. This module validates records, writes the registry.json
 * index, checks file hashes, and checks that built cast members still match
 * their character sheets.
 *
 * Record (asset.json):
 *   id          "<game|shared|cast>.<kind>.<name>" for library assets, "cast.<id>" for characters
 *   version     integer, bumped whenever a file's hash changes
 *   kind        one of KINDS
 *   name, description, tags[]
 *   games       game profile ids this asset suits, or ["*"] for every game
 *   source      { type: procedural|download|import, generator?, recipe?, seed?, url?, homepage?, retrieved? }
 *   license     { spdx, name, commercial: boolean, notes? }
 *   attribution credit line (required when the licence asks for credit), else null
 *   files[]     { role, path (relative), format, sha256, bytes }
 *   rig?        { skeleton, type, bones: {canonical: rig bone}, height, faceUnit, facing, ... }
 *   cast?       { sheet, sheetSha256, inputs: { assetId: { version, sha256[] } } }
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SF_HOME = process.env.SCREENFLOW_HOME || join(homedir(), '.screenflow');
export const LIB = join(SF_HOME, 'assets', 'library');
export const INDEX = join(LIB, 'registry.json');

export const KINDS = [
  'character',
  'rig',
  'skin',
  'texture',
  'expression',
  'viseme',
  'environment',
  'building',
  'map',
  'weapon',
  'tool',
  'prop',
  'accessory',
  'animation',
  'lighting',
  'camera',
  'vfx',
  'sfx',
  'music',
  'ambience',
  'model',
];
export const SOURCE_TYPES = ['procedural', 'download', 'import'];
const ID_RE = /^[a-z0-9-]+(\.[a-z0-9_-]+)+$/;
const SHA_RE = /^[0-9a-f]{64}$/;
// Licences that require a credit line wherever the asset is used.
const NEEDS_CREDIT = /\bCC-BY/;

/**
 * Hashes that define an asset's content. Blender writes .blend files with
 * run-specific bytes, so when a GLB of the same model exists the .blend is left
 * out: versions and cast locks change only when the content does.
 */
export function stableHashes(files) {
  const hasGlb = files.some((f) => f.role === 'glb');
  return files.filter((f) => !(hasGlb && f.role === 'blend')).map((f) => f.sha256);
}

export const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
export const sha256Text = (text) => createHash('sha256').update(text).digest('hex');

/** Problems with a record, as strings (empty when valid). */
export function validate(rec) {
  const errs = [];
  const need = (cond, msg) => cond || errs.push(msg);
  need(rec && typeof rec === 'object', 'record is not an object');
  if (!rec || typeof rec !== 'object') return errs;
  need(typeof rec.id === 'string' && ID_RE.test(rec.id), `bad id ${JSON.stringify(rec.id)}`);
  need(Number.isInteger(rec.version) && rec.version >= 1, 'version must be an integer >= 1');
  need(KINDS.includes(rec.kind), `unknown kind ${JSON.stringify(rec.kind)}`);
  need(typeof rec.name === 'string' && rec.name.length > 0, 'name is required');
  need(Array.isArray(rec.games) && rec.games.length > 0, 'games must be a non-empty list');
  need(Array.isArray(rec.tags ?? []), 'tags must be a list');
  const s = rec.source ?? {};
  need(SOURCE_TYPES.includes(s.type), `source.type must be one of ${SOURCE_TYPES.join(', ')}`);
  if (s.type === 'download')
    need(/^https:\/\//.test(s.url ?? ''), 'downloads need an https source.url');
  const l = rec.license ?? {};
  need(typeof l.spdx === 'string' && l.spdx.length > 0, 'license.spdx is required');
  need(typeof l.name === 'string' && l.name.length > 0, 'license.name is required');
  need(typeof l.commercial === 'boolean', 'license.commercial must be true or false');
  if (NEEDS_CREDIT.test(l.spdx ?? ''))
    need(
      typeof rec.attribution === 'string' && rec.attribution.length > 0,
      `${l.spdx} needs an attribution line`,
    );
  need(Array.isArray(rec.files) && rec.files.length > 0, 'files must be a non-empty list');
  for (const f of rec.files ?? []) {
    need(typeof f.role === 'string' && f.role, `file without role: ${JSON.stringify(f)}`);
    need(
      typeof f.path === 'string' &&
        f.path &&
        !f.path.includes('..') &&
        !/^([a-z]:|[\\/])/i.test(f.path),
      `file path must be relative inside the asset folder: ${f.path}`,
    );
    need(SHA_RE.test(f.sha256 ?? ''), `file ${f.path} has no sha256`);
    need(Number.isInteger(f.bytes), `file ${f.path} has no size`);
  }
  if (rec.rig) {
    need(typeof rec.rig.skeleton === 'string', 'rig.skeleton is required');
    need(rec.rig.bones && typeof rec.rig.bones === 'object', 'rig.bones must be a map');
  }
  if (rec.kind === 'character' && rec.id.startsWith('cast.'))
    need(rec.cast && typeof rec.cast.inputs === 'object', 'cast members need a cast lock');
  return errs;
}

/** Every record in the library (folders with an asset.json), sorted by id. */
export function scan(lib = LIB) {
  if (!existsSync(lib)) return [];
  const out = [];
  for (const name of readdirSync(lib).sort()) {
    const p = join(lib, name, 'asset.json');
    if (!existsSync(p)) continue;
    let rec;
    try {
      rec = JSON.parse(readFileSync(p, 'utf8'));
    } catch (e) {
      out.push({ id: name, _errors: [`asset.json is not valid JSON: ${e.message}`] });
      continue;
    }
    const errors = validate(rec);
    if (rec.id !== name) errors.push(`folder ${name} holds record ${rec.id}`);
    out.push({ ...rec, _errors: errors });
  }
  return out;
}

export function get(id, lib = LIB) {
  const p = join(lib, id, 'asset.json');
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

/** Recompute file hashes; returns problems (missing or changed files). */
export function verify(rec, lib = LIB) {
  const errs = [];
  for (const f of rec.files ?? []) {
    const p = join(lib, rec.id, f.path);
    if (!existsSync(p)) errs.push(`${rec.id}: missing ${f.path}`);
    else if (sha256(p) !== f.sha256)
      errs.push(`${rec.id}: ${f.path} changed since it was recorded`);
  }
  return errs;
}

/** Write asset.json for files already in the asset folder (Node-made assets, e.g. audio). */
export function writeAsset(id, fieldsIn, files, lib = LIB) {
  // id, version, files and createdAt are owned here, never taken from the caller.
  const { id: _id, version: _version, files: _files, createdAt: _created, ...fields } = fieldsIn;
  const dir = join(lib, id);
  mkdirSync(dir, { recursive: true });
  const withHashes = files.map((f) => {
    const p = join(dir, f.path);
    return { ...f, sha256: sha256(p), bytes: statSync(p).size };
  });
  const prev = get(id, lib);
  const same =
    prev && JSON.stringify(stableHashes(prev.files)) === JSON.stringify(stableHashes(withHashes));
  const rec = {
    id,
    version: prev ? (same ? prev.version : prev.version + 1) : 1,
    ...fields,
    createdAt: prev?.createdAt ?? new Date().toISOString(),
    files: withHashes,
  };
  const errs = validate(rec);
  if (errs.length) throw new Error(`invalid record ${id}: ${errs.join('; ')}`);
  writeFileSync(join(dir, 'asset.json'), JSON.stringify(rec, null, 2));
  return rec;
}

/** Write registry.json: one summary line per asset, for search and for tools. */
export function writeIndex(lib = LIB) {
  const recs = scan(lib);
  const assets = recs.map((r) => ({
    id: r.id,
    version: r.version,
    kind: r.kind,
    name: r.name,
    games: r.games,
    tags: r.tags ?? [],
    license: r.license?.spdx,
    commercial: r.license?.commercial,
    attribution: r.attribution ?? null,
    source: r.source?.type,
    url: r.source?.url ?? null,
    files: Object.fromEntries((r.files ?? []).map((f) => [f.role, f.path])),
    rig: r.rig
      ? {
          skeleton: r.rig.skeleton,
          type: r.rig.type,
          height: r.rig.height,
          humanoid: r.rig.humanoid,
        }
      : undefined,
    errors: r._errors.length ? r._errors : undefined,
  }));
  const index = {
    generatedAt: new Date().toISOString(),
    library: lib,
    count: assets.length,
    assets,
  };
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, 'registry.json'), JSON.stringify(index, null, 2));
  return index;
}

/** Library ids a character sheet refers to (any string value that names an asset). */
export function sheetInputs(sheet, lib = LIB) {
  const ids = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object')
      Object.entries(v).forEach(([k, x]) => !k.startsWith('_') && walk(x));
    else if (typeof v === 'string' && v.includes('.') && existsSync(join(lib, v, 'asset.json')))
      ids.add(v);
  };
  walk(sheet);
  return [...ids].sort();
}

/**
 * Is the built cast member still what its sheet describes? Compares the sheet
 * hash and the version and hashes of every asset it uses with the lock that
 * was written when it was built.
 */
export function castStatus(sheetText, lib = LIB) {
  const sheet = JSON.parse(sheetText);
  const rec = get(`cast.${sheet.id}`, lib);
  if (!rec) return { id: sheet.id, state: 'not-built', reasons: ['never built'] };
  const reasons = [];
  if (rec.cast?.sheetSha256 !== sha256Text(sheetText)) reasons.push('sheet changed');
  const lock = rec.cast?.inputs ?? {};
  for (const id of sheetInputs(sheet, lib)) {
    const now = get(id, lib);
    if (!lock[id]) reasons.push(`${id} is new`);
    else if (JSON.stringify(lock[id].sha256) !== JSON.stringify(stableHashes(now.files)))
      reasons.push(`${id} changed (v${lock[id].version} -> v${now.version})`);
  }
  return {
    id: sheet.id,
    state: reasons.length ? 'stale' : 'current',
    version: rec.version,
    reasons,
  };
}
