import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Track every file handle remux.ts opens, so a test can prove each one was
// closed. A handle left for the garbage collector is an error since Node 24.
const opened: { path: string; closed: boolean }[] = [];
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle: FileHandle = await actual.open(...args);
      const entry = { path: String(args[0]), closed: false };
      opened.push(entry);
      const close = handle.close.bind(handle);
      handle.close = () => {
        entry.closed = true;
        return close();
      };
      return handle;
    },
  };
});

const { finalizeWebm, remuxToSeekableWebm } = await import('../remux');

/** A "live" WebM header with a Segment but no tracks: recognised, not remuxable. */
const BROKEN = Uint8Array.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x82, 0x81, 0x77, 0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff,
  0xff, 0xff, 0xff, 0xff, 0xff, 0x1f, 0x43, 0xb6, 0x75, 0x81, 0x00,
]);
const FIXTURE = join(import.meta.dirname, 'fixtures', 'tiny-vp8.webm'); // 1 s, 64x64 VP8

describe('remux', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sf-remux-'));
    opened.length = 0;
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('closes the output file when the remux gives up', async () => {
    const src = join(dir, 'screen.webm');
    await writeFile(src, BROKEN);
    await expect(remuxToSeekableWebm(src, join(dir, 'out.webm'))).rejects.toThrow();
    const outputs = opened.filter((o) => o.path.endsWith('out.webm'));
    expect(outputs).toHaveLength(1);
    expect(outputs.every((o) => o.closed)).toBe(true);
  });

  it('falls back without leaving the temp file or an open handle behind', async () => {
    const path = join(dir, 'screen.webm');
    await writeFile(path, BROKEN);
    const r = await finalizeWebm(path, 300);
    expect(r.method).not.toBe('remuxed');
    expect(await readdir(dir)).toEqual(['screen.webm']);
    expect(opened.every((o) => o.closed)).toBe(true);
  });

  it('remuxes a real WebM and reads its duration back', async () => {
    const path = join(dir, 'screen.webm');
    await copyFile(FIXTURE, path);
    const r = await finalizeWebm(path, 999_999);
    expect(r.method).toBe('remuxed');
    if (r.method === 'remuxed') expect(Math.abs(r.durationMs - 1000)).toBeLessThan(150);
    expect(await readdir(dir)).toEqual(['screen.webm']);
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.every((o) => o.closed)).toBe(true);
  });
});
