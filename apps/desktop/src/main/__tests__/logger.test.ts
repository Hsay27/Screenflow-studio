import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RateLimiter, RotatingLogger, sanitizeLogText } from '../logger';

describe('RotatingLogger', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sf-log-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const fixed = () => new Date('2026-11-04T12:00:00.000Z');

  it('writes timestamped, levelled lines', async () => {
    const log = new RotatingLogger({ dir, now: fixed, console: false });
    log.info('app started v0.1.0');
    log.warn('low disk');
    log.error('ipc session:start failed', new Error('boom'));
    const text = await readFile(join(dir, 'screenflow.log'), 'utf8');
    expect(text).toContain('2026-11-04T12:00:00.000Z [INFO] app started v0.1.0\n');
    expect(text).toContain('[WARN] low disk');
    expect(text).toContain('[ERROR] ipc session:start failed: Error: boom');
    // Stack lines are indented continuation lines, not new entries.
    const entries = text.split('\n').filter((l) => /^\d{4}-/.test(l));
    expect(entries).toHaveLength(3);
  });

  it('rotates at maxBytes and keeps maxFiles files', async () => {
    const log = new RotatingLogger({
      dir,
      maxBytes: 1000,
      maxFiles: 3,
      now: fixed,
      console: false,
    });
    for (let i = 0; i < 200; i++) log.info(`line ${String(i).padStart(4, '0')} ${'x'.repeat(40)}`);
    const files = (await readdir(dir)).sort();
    expect(files).toEqual(['screenflow.1.log', 'screenflow.2.log', 'screenflow.log']);
    for (const f of files) {
      const size = (await readFile(join(dir, f))).length;
      expect(size, f).toBeLessThanOrEqual(1000);
    }
    // Newest lines are in the active file, older ones in .1, older still in .2.
    const active = await readFile(join(dir, 'screenflow.log'), 'utf8');
    const one = await readFile(join(dir, 'screenflow.1.log'), 'utf8');
    const two = await readFile(join(dir, 'screenflow.2.log'), 'utf8');
    expect(active).toContain('line 0199');
    const lastOf = (s: string) => Number(/line (\d{4})(?![\s\S]*line \d{4})/.exec(s)![1]);
    const firstOf = (s: string) => Number(/line (\d{4})/.exec(s)![1]);
    expect(lastOf(two)).toBe(firstOf(one) - 1);
    expect(lastOf(one)).toBe(firstOf(active) - 1);
  });

  it('continues an existing log file and accounts for its size', async () => {
    await writeFile(join(dir, 'screenflow.log'), 'y'.repeat(950));
    const log = new RotatingLogger({ dir, maxBytes: 1000, console: false, now: fixed });
    log.info('this line does not fit');
    expect((await readFile(join(dir, 'screenflow.1.log'), 'utf8')).length).toBe(950);
    expect(await readFile(join(dir, 'screenflow.log'), 'utf8')).toContain('does not fit');
  });

  it('never throws when the directory is unusable', async () => {
    await writeFile(join(dir, 'blocker'), 'file, not a dir');
    const log = new RotatingLogger({ dir: join(dir, 'blocker', 'logs'), console: false });
    expect(() => log.error('still fine', new Error('x'))).not.toThrow();
  });

  it('redacts tokens and the home directory', () => {
    const token = 'f'.repeat(64);
    const s = sanitizeLogText(
      `Authorization: Bearer ${token} #bridge=1&token=${token}&project=x at /Users/alice/secret/file.webm`,
      '/Users/alice',
    );
    expect(s).not.toContain(token);
    expect(s).not.toContain('/Users/alice');
    expect(s).toContain('~/secret/file.webm');
    expect(sanitizeLogText('a'.repeat(20_000)).length).toBeLessThan(8100);
  });
});

describe('RateLimiter', () => {
  it('allows `limit` per window and reports drops once', () => {
    let t = 0;
    const rl = new RateLimiter(3, 1000, () => t);
    expect([rl.take(), rl.take(), rl.take()].every((r) => r.allowed)).toBe(true);
    expect(rl.take().allowed).toBe(false);
    expect(rl.take().allowed).toBe(false);
    t = 1000;
    expect(rl.take()).toEqual({ allowed: true, droppedBefore: 2 });
    expect(rl.take()).toEqual({ allowed: true, droppedBefore: 0 });
  });
});
