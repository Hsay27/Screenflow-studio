// Unit tests for the story toolchain helpers: pnpm story:test
// No tools or GPU needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chooseProfile } from './hardware.mjs';

const repo = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const machine = (over = {}) => ({
  cpu: { name: 'Test CPU', cores: 8, threads: 16 },
  ramGiB: 32,
  gpus: [],
  disks: [{ drive: 'C:', freeGiB: 300, sizeGiB: 500 }],
  battery: null,
  ...over,
});
const nvidia = (name, vram, cc, free = vram - 500) => ({
  name,
  vendor: 'nvidia',
  vramTotalMiB: vram,
  vramFreeMiB: free,
  computeCap: cc,
});

test('an 8 GB RTX laptop GPU gets EEVEE 1080p finals and OptiX for Cycles', () => {
  const p = chooseProfile(
    machine({ gpus: [nvidia('NVIDIA GeForce RTX 4060 Laptop GPU', 8188, '8.9')] }),
  );
  assert.equal(p.tier, 'mid');
  assert.equal(p.cyclesDevice, 'OPTIX');
  assert.deepEqual([p.final.engine, p.final.width, p.final.height], ['EEVEE', 1920, 1080]);
  assert.deepEqual([p.preview.engine, p.preview.width], ['EEVEE', 1280]);
  assert.equal(p.threads, 14); // two threads left for the editor and the encoder
});

test('a 16 GB card renders finals in Cycles on the GPU', () => {
  const p = chooseProfile(machine({ gpus: [nvidia('NVIDIA GeForce RTX 4080', 16376, '8.9')] }));
  assert.equal(p.tier, 'high');
  assert.deepEqual([p.final.engine, p.final.device, p.final.denoise], ['CYCLES', 'OPTIX', true]);
});

test('pre-RTX NVIDIA falls back to CUDA; AMD-only to HIP; no GPU to a small CPU preview', () => {
  assert.equal(
    chooseProfile(machine({ gpus: [nvidia('GeForce GTX 1060', 6144, '6.1')] })).cyclesDevice,
    'CUDA',
  );
  const amd = chooseProfile(machine({ gpus: [{ name: 'AMD Radeon RX 7600', vendor: 'amd' }] }));
  assert.deepEqual([amd.tier, amd.cyclesDevice], ['low', 'HIP']);
  const cpu = chooseProfile(machine());
  assert.deepEqual([cpu.tier, cpu.cyclesDevice, cpu.preview.width], ['cpu', 'CPU', 960]);
  assert.ok(cpu.notes.some((n) => /slow/.test(n)));
});

test('the biggest NVIDIA GPU wins over an integrated one', () => {
  const p = chooseProfile(
    machine({
      gpus: [
        { name: 'AMD Radeon(TM) Graphics', vendor: 'amd' },
        nvidia('NVIDIA RTX A2000', 12288, '8.6'),
      ],
    }),
  );
  assert.equal(p.gpu, 'NVIDIA RTX A2000');
  assert.equal(p.tier, 'high');
});

test('warns about battery power, low free VRAM, low RAM and a full disk', () => {
  const p = chooseProfile(
    machine({
      ramGiB: 8,
      battery: { percent: 40, onAC: false },
      gpus: [nvidia('NVIDIA GeForce RTX 3050', 4096, '8.6', 1200)],
      disks: [
        { drive: 'C:', freeGiB: 5, sizeGiB: 256 },
        { drive: 'D:', freeGiB: 400, sizeGiB: 1000 },
      ],
    }),
  );
  const notes = p.notes.join('\n');
  assert.match(notes, /battery/);
  assert.match(notes, /1200 MiB VRAM free/);
  assert.match(notes, /8 GiB RAM/);
  if (!process.env.SCREENFLOW_HOME) assert.match(notes, /5 GiB free on C:/); // SF_HOME lives on C: by default
});

test('every downloadable tool in the installer is pinned to a version and a SHA-256', () => {
  const ps = readFileSync(join(repo, 'scripts', 'install-story-tools.ps1'), 'utf8');
  const entries = ps.split(/\n\s*@\{ id = /).slice(1);
  assert.ok(entries.length >= 9);
  for (const e of entries) {
    const id = e.match(/^'([\w-]+)'/)[1];
    assert.match(e, /version = '[^']+'/, `${id} has a version`);
    if (/kind = '(zip|files|blender-addon)'/.test(e)) {
      const urls = [...e.matchAll(/url = /g)].length;
      const hashes = [...e.matchAll(/sha256 = '[0-9a-f]{64}'/g)].length;
      assert.ok(urls > 0 && urls === hashes, `${id}: every URL has a SHA-256`);
      assert.doesNotMatch(e, /\/latest\b|releases\/latest/, `${id} is not a moving "latest" link`);
    }
  }
});

test('the Python lock pins every package with hashes', () => {
  const lock = readFileSync(join(repo, 'pipeline', 'story', 'requirements.lock'), 'utf8');
  const blocks = lock.split(/\n(?=[a-z0-9])/i).filter((b) => /==/.test(b));
  assert.ok(blocks.length >= 2);
  for (const b of blocks) {
    assert.match(b, /^[a-z0-9-]+==[\w.]+/i);
    assert.match(b, /--hash=sha256:[0-9a-f]{64}/, `${b.split(' ')[0]} has a hash`);
  }
  for (const pin of ['fake-bpy-module-5-2==20260730', 'pytest==9.2.0'])
    assert.ok(lock.includes(pin), pin);
});
