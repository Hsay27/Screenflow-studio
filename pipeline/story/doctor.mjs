#!/usr/bin/env node
/**
 * Check the story engine's local toolchain: every dependency, path, version
 * and checksum, plus a real run of each tool.
 *
 *   node pipeline/story/doctor.mjs           # quick checks (~20 s)
 *   node pipeline/story/doctor.mjs --deep    # also render a Blender frame, export
 *                                            # Mineways' test world, round-trip a
 *                                            # Roblox mesh and speak with SAPI (~1 min)
 *   node pipeline/story/doctor.mjs --json    # machine-readable result
 *
 * Exit code 1 when any check FAILs. WARN = works, but something needs a look.
 * The expected versions are the ones pinned in scripts/install-story-tools.ps1.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROFILE_PATH, inspect } from './hardware.mjs';
import { SF_HOME, TOOLS_JSON, ffprobe, manifest, mediaSeconds, run } from './tools.mjs';

const args = process.argv.slice(2);
const deep = args.includes('--deep');
const asJson = args.includes('--json');
const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const results = [];
const scratch = mkdtempSync(join(tmpdir(), 'sf-doctor-'));

function record(group, name, status, detail) {
  results.push({ group, name, status, detail });
  if (!asJson) {
    const mark = { OK: ' ok ', WARN: 'WARN', FAIL: 'FAIL', INFO: 'info' }[status];
    console.log(`[${mark}] ${group.padEnd(9)} ${name.padEnd(26)} ${detail}`);
  }
}
async function check(group, name, fn) {
  try {
    const r = await fn();
    if (Array.isArray(r)) record(group, name, r[0], r[1]);
    else record(group, name, 'OK', r);
  } catch (e) {
    record(
      group,
      name,
      'FAIL',
      String(e.message ?? e)
        .split('\n')
        .slice(0, 4)
        .join(' | '),
    );
  }
}
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const out = (file, a, o) => {
  const r = run(file, a, o);
  return `${r.stdout ?? ''}${r.stderr ?? ''}`;
};

/** Versions pinned in the installer, so drift between script and disk shows up. */
function pinned() {
  const ps = readFileSync(join(repo, 'scripts', 'install-story-tools.ps1'), 'utf8');
  const map = {};
  for (const m of ps.matchAll(/id = '([\w-]+)'; version = '([^']+)'/g)) map[m[1]] = m[2];
  return map;
}

// ---------------------------------------------------------------- repo (Node, pnpm)
await check('repo', 'node', () => {
  const v = process.versions.node;
  const [maj, min] = v.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 12)) throw new Error(`Node ${v}: the repo needs 22.12+`);
  return `v${v} (${process.execPath})`;
});
await check('repo', 'pnpm', () => {
  const want = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).packageManager.split(
    '@',
  )[1];
  const shell = process.platform === 'win32';
  const got = out(shell ? 'cmd.exe' : 'pnpm', shell ? ['/d', '/c', 'pnpm', '-v'] : ['-v']).trim();
  return got === want ? `${got} (pinned)` : ['WARN', `${got}, repo pins ${want}`];
});
await check('repo', 'dependencies installed', () => {
  const marker = join(repo, 'node_modules', '.modules.yaml');
  if (!existsSync(marker)) throw new Error('run pnpm install');
  const lock = statSync(join(repo, 'pnpm-lock.yaml')).mtimeMs;
  return statSync(marker).mtimeMs >= lock - 1000
    ? 'node_modules matches pnpm-lock.yaml'
    : ['WARN', 'pnpm-lock.yaml is newer than node_modules: run pnpm install'];
});

// ---------------------------------------------------------------- manifest
let m = null;
await check('tools', 'tools.json', () => {
  m = manifest();
  return `${Object.keys(m.tools).length} tools in ${TOOLS_JSON}`;
});
if (!m) {
  record('tools', 'install', 'FAIL', 'run: pnpm story:setup (or pnpm story:tools)');
  finish();
}
const pins = pinned();
for (const id of Object.keys(pins)) {
  await check('tools', `${id} pinned`, () => {
    const t = m.tools[id];
    if (!t) throw new Error(`not installed (pinned ${pins[id]}): pnpm story:tools -Only ${id}`);
    if (t.version !== pins[id])
      throw new Error(
        `installed ${t.version}, installer pins ${pins[id]}: rerun pnpm story:tools -Only ${id}`,
      );
    if (id !== 'mcprep' && !existsSync(t.path)) throw new Error(`missing: ${t.path}`);
    return `${t.version}`;
  });
}

// ---------------------------------------------------------------- each tool, run for real
const T = (id) => m.tools[id]?.path;
await check('blender', 'headless + GPU', () => {
  const expr = [
    'import bpy, sys, json, gpu, addon_utils',
    // In background mode the gpu module starts with the first render: do a tiny one.
    's = bpy.context.scene; s.render.engine = "BLENDER_EEVEE"',
    's.render.resolution_x = s.render.resolution_y = 16; bpy.ops.render.render()',
    'p = bpy.context.preferences.addons["cycles"].preferences',
    'devs = {}',
    'for k in ("OPTIX", "CUDA", "HIP"):',
    '    try:',
    '        p.compute_device_type = k; p.get_devices(); devs[k] = [d.name for d in p.devices if d.type == k]',
    '    except TypeError: pass',
    'print("DOCTOR " + json.dumps({"v": bpy.app.version_string, "py": sys.version.split()[0], "gpu": gpu.platform.renderer_get(), "backend": gpu.platform.backend_type_get(), "cycles": devs, "mcprep": addon_utils.check("MCprep_addon")[1]}))',
  ].join('\n');
  // Not --factory-startup: the portable config (with MCprep) must load.
  const log = out(T('blender'), ['-b', '--python-exit-code', '1', '--python-expr', expr]);
  const line = log.split(/\r?\n/).find((l) => l.startsWith('DOCTOR '));
  if (!line) throw new Error(`no report from Blender: ${log.slice(-300)}`);
  const b = JSON.parse(line.slice(7));
  globalThis.blenderFacts = b;
  if (!b.v.startsWith(pins.blender)) throw new Error(`runs ${b.v}, pinned ${pins.blender}`);
  const optix = b.cycles.OPTIX?.length ? `OptiX: ${b.cycles.OPTIX[0]}` : 'no OptiX';
  const onIntegrated = /radeon|intel|llvmpipe|basic render/i.test(b.gpu) && !/nvidia/i.test(b.gpu);
  const msg = `${b.v}, Python ${b.py}; EEVEE on ${b.gpu} (${b.backend}); Cycles ${optix}`;
  return onIntegrated ? ['WARN', `${msg} — EEVEE picked the integrated GPU`] : msg;
});
await check('blender', 'portable mode', () => {
  const dir = join(dirname(T('blender')), 'portable');
  return existsSync(dir)
    ? `settings kept in ${dir}`
    : ['WARN', 'no portable/ folder: Blender would use %APPDATA% settings'];
});
await check('blender', 'MCprep + tracking off', () => {
  if (!globalThis.blenderFacts?.mcprep)
    throw new Error('MCprep not enabled: pnpm story:tools -Only mcprep');
  const addons = join(dirname(T('blender')), 'portable', 'scripts', 'addons', 'MCprep_addon');
  const tracker = JSON.parse(readFileSync(join(addons, 'MCprep_addon_tracker.json'), 'utf8'));
  const patched = readFileSync(join(addons, 'tracking.py'), 'utf8').includes(
    'ScreenFlow: obey saved setting',
  );
  if (tracker.enable_tracking !== false || !patched)
    throw new Error(
      `tracking not disabled (enable_tracking=${tracker.enable_tracking}, patched=${patched})`,
    );
  return `${m.tools.mcprep.version} enabled; usage tracking off (patched)`;
});
await check('ffmpeg', 'ffmpeg + ffprobe', () => {
  const v = out(T('ffmpeg'), ['-hide_banner', '-version']).split('\n')[0];
  if (!v.includes(pins.ffmpeg.split(' ')[0])) throw new Error(`${v} (pinned ${pins.ffmpeg})`);
  const enc = out(T('ffmpeg'), ['-hide_banner', '-encoders']);
  const missing = ['libx264', 'aac', 'libvpx'].filter((e) => !enc.includes(` ${e} `));
  if (missing.length) throw new Error(`missing encoders: ${missing.join(', ')}`);
  const pv = out(ffprobe(), ['-hide_banner', '-version']).split('\n')[0];
  return `${v.split(' Copyright')[0]}; ${pv.split(' Copyright')[0].replace('ffprobe version ', 'ffprobe ')}; libx264/aac/libvpx`;
});
await check('rhubarb', 'version', () => {
  const v = out(T('rhubarb'), ['--version']).trim();
  if (!v.includes(pins.rhubarb)) throw new Error(`${v} (pinned ${pins.rhubarb})`);
  return v.split('\n').pop();
});
await check('piper', 'speak (LibriTTS-R)', () => {
  const voice = m.tools['voice-libritts'];
  const json = voice.path + '.json';
  const meta = JSON.parse(readFileSync(json, 'utf8'));
  const wav = join(scratch, 'piper.wav');
  run(T('piper'), ['--model', voice.path, '--speaker', '200', '--output_file', wav], {
    input: 'Doctor check.',
  });
  const s = mediaSeconds(wav);
  if (!(s > 0.3)) throw new Error(`speech too short: ${s}s`);
  return `${s.toFixed(2)} s of speech; voice trained for Piper ${meta.piper_version ?? meta.dataset ?? '?'}, ${meta.num_speakers} speakers`;
});
await check('piper', 'voice checksums', () => {
  const pinnedHashes = [
    ...readFileSync(join(repo, 'scripts', 'install-story-tools.ps1'), 'utf8').matchAll(
      /libritts_r-medium\.onnx(\.json)?"; sha256 = '([0-9a-f]{64})'/g,
    ),
  ];
  const dir = m.tools['voice-libritts'].dir;
  for (const [, isJson, h] of pinnedHashes) {
    const f = join(dir, `en_US-libritts_r-medium.onnx${isJson ?? ''}`);
    if (sha256(f) !== h) throw new Error(`checksum mismatch: ${f}`);
  }
  return `${pinnedHashes.length} files match the pinned SHA-256`;
});
await check('mineways', 'program', () => {
  const exe = T('mineways');
  return `${exe} (${(statSync(exe).size / 1e6).toFixed(1)} MB)`;
});
await check('python', 'uv', () => {
  const v = out(T('uv'), ['--version']).trim();
  if (!v.includes(pins.uv)) throw new Error(`${v} (pinned ${pins.uv})`);
  return v;
});
await check('python', 'venv', () => {
  const py = T('python');
  const v = out(py, [
    '-c',
    'import platform, sys; print(platform.python_version(), sys.prefix)',
  ]).trim();
  if (!v.startsWith(pins.python)) throw new Error(`${v} (pinned ${pins.python})`);
  const lock = readFileSync(join(repo, 'pipeline', 'story', 'requirements.lock'), 'utf8');
  const want = [...lock.matchAll(/^([a-z0-9-]+)==([^\s\\]+)/gm)].map((x) =>
    `${x[1]}==${x[2]}`.toLowerCase(),
  );
  const frozen = out(T('uv'), ['pip', 'freeze', '--python', py]).toLowerCase().replace(/_/g, '-');
  const missing = want.filter((w) => !frozen.split(/\r?\n/).includes(w));
  if (missing.length)
    throw new Error(`venv out of sync with requirements.lock: ${missing.join(', ')}`);
  const pytest = out(py, ['-m', 'pytest', '--version']).trim();
  return `Python ${v.split(' ')[0]}; ${want.length} locked packages in sync; ${pytest}`;
});
await check('tts', 'Windows SAPI voices', () => {
  if (process.platform !== 'win32') return ['INFO', 'not Windows'];
  const voices = out('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    join(repo, 'pipeline', 'say-win.ps1'),
    '-ListVoices',
  ])
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => l.split('\t')[0]);
  if (!voices.length) throw new Error('no voices installed (Settings > Time & language > Speech)');
  return voices.join(', ');
});

// ---------------------------------------------------------------- machine
await check('machine', 'render profile', () => {
  if (!existsSync(PROFILE_PATH)) return ['WARN', 'none yet: node pipeline/story/hardware.mjs'];
  const p = JSON.parse(readFileSync(PROFILE_PATH, 'utf8'));
  const gpus = inspect().gpus.map((g) => g.name);
  if (p.gpu && !gpus.includes(p.gpu))
    return ['WARN', `profile made for ${p.gpu}, not present now: rerun hardware.mjs`];
  return `tier ${p.tier}: preview ${p.preview.engine} ${p.preview.width}x${p.preview.height}, final ${p.final.engine} ${p.final.width}x${p.final.height}, ${p.threads} threads`;
});
await check('machine', 'disk space', () => {
  const hw = inspect();
  const d = hw.disks.find((x) => x.drive.toUpperCase() === SF_HOME.slice(0, 2).toUpperCase());
  if (!d) return ['INFO', 'unknown drive'];
  return d.freeGiB < 20
    ? ['WARN', `${d.freeGiB} GiB free on ${d.drive}`]
    : `${d.freeGiB} GiB free on ${d.drive}`;
});
await check('optional', 'Roblox Studio', () => {
  const base = join(process.env.LOCALAPPDATA ?? '', 'Roblox', 'Versions');
  const hit =
    existsSync(base) &&
    readdirSync(base).find((v) => existsSync(join(base, v, 'RobloxStudioBeta.exe')));
  return hit
    ? `installed (${hit})`
    : ['INFO', 'not installed: only needed to import the FBX that export_roblox.py writes'];
});
await check('optional', 'Minecraft (Java)', () => {
  const saves = join(process.env.APPDATA ?? '', '.minecraft', 'saves');
  return existsSync(saves)
    ? `${readdirSync(saves).length} world(s) in ${saves}`
    : ['INFO', 'not installed: Mineways can only export its built-in test world'];
});

// ---------------------------------------------------------------- deep: real outputs
if (deep) {
  const blender = (script, a) =>
    out(T('blender'), [
      '-b',
      '--factory-startup',
      '--python-exit-code',
      '1',
      '--python',
      join(here, 'blender', script),
      '--',
      ...a,
    ]);
  await check('deep', 'Blender demo frame', () => {
    run(process.execPath, [
      join(here, 'demo.mjs'),
      '--frames',
      '60-60',
      '--tts',
      'none',
      '--out',
      join(scratch, 'demo'),
    ]);
    const rep = JSON.parse(readFileSync(join(scratch, 'demo', 'report.json'), 'utf8'));
    const b = rep.steps['blender render'];
    return `1 frame in ${b.renderSeconds}s on ${b.device}`;
  });
  await check('deep', 'Mineways → Blender', () => {
    const obj = join(scratch, 'mw.obj');
    const script = join(scratch, 'test.mwscript');
    const lines = [
      'Minecraft world: [Block Test World]',
      'Set render type: Wavefront OBJ absolute indices',
      'Selection location min to max: -10, -64, -10 to 100, 319, 100',
      `Export for rendering: ${obj}`,
      'Close',
    ];
    if (process.platform !== 'win32') return ['INFO', 'Mineways is a Windows program'];
    writeFileSync(script, lines.join('\r\n') + '\r\n'); // Windows paths and CRLF, as Mineways expects
    run(T('mineways'), ['-m', '-s', 'none', script]);
    if (!existsSync(obj)) throw new Error('Mineways wrote no OBJ');
    const log = blender('import_mineways.py', [obj, join(scratch, 'mw.png')]);
    const line = log.split(/\r?\n/).find((l) => l.startsWith('MINEWAYS_OK'));
    if (!line) throw new Error(log.slice(-300));
    const [, objs, tris, mc] = line.split(' ');
    return `test world: ${objs} objects, ${tris} triangles, MCprep materials: ${mc}`;
  });
  await check('deep', 'Roblox FBX round trip', () => {
    const log = blender('export_roblox.py', [join(scratch, 'roblox', 'test.fbx'), '--self-test']);
    const line = log.split(/\r?\n/).find((l) => l.startsWith('ROBLOX_OK'));
    if (!line) throw new Error(log.slice(-300));
    const [, meshes, tris, tex, studs] = line.split(' ');
    return `${meshes} meshes, max ${tris} tris (limit 20000), textures ≤ ${tex} px, ${studs} studs`;
  });
  await check('deep', 'SAPI speech', () => {
    if (process.platform !== 'win32') return ['INFO', 'not Windows'];
    const wav = join(scratch, 'sapi.wav');
    run('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(repo, 'pipeline', 'say-win.ps1'),
      '-OutFile',
      wav,
      '-Text',
      'Doctor check.',
    ]);
    return `${mediaSeconds(wav).toFixed(2)} s WAV`;
  });
}
finish();

function finish() {
  rmSync(scratch, { recursive: true, force: true });
  const fails = results.filter((r) => r.status === 'FAIL').length;
  const warns = results.filter((r) => r.status === 'WARN').length;
  if (asJson)
    console.log(JSON.stringify({ ok: fails === 0, fails, warns, deep, results }, null, 2));
  else
    console.log(
      `\n${fails ? 'FAILED' : 'OK'}: ${results.length} checks, ${fails} failed, ${warns} warning(s)${deep ? '' : ' (add --deep for render/export tests)'}`,
    );
  process.exit(fails ? 1 : 0);
}
