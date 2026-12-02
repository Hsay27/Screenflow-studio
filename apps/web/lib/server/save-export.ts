/**
 * Save a finished export into the user's videos folder — ~/Movies/ScreenFlow
 * Studio on macOS, %USERPROFILE%\Videos\ScreenFlow Studio on Windows (the
 * same folder the desktop recorder writes to) — with its real name (browsers
 * name in-memory videos after random blob IDs; automated browsers rename
 * every download). Server-side, loopback only; never overwrites.
 */
import { execFile } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { NextRequest } from 'next/server';

/** Where finished exports go on this OS (macOS: Movies, Windows/Linux: Videos). */
export function exportDirFor(platform: NodeJS.Platform, home: string): string {
  return join(home, platform === 'darwin' ? 'Movies' : 'Videos', 'ScreenFlow Studio');
}

export const EXPORT_DIR = exportDirFor(process.platform, homedir());

/** The command that shows `path` selected in the OS file manager. */
export function revealCommand(
  platform: NodeJS.Platform,
  path: string,
): { file: string; args: string[]; verbatim: boolean } {
  if (platform === 'darwin') return { file: 'open', args: ['-R', path], verbatim: false };
  // explorer.exe parses its own command line and wants /select,"<path>" exactly,
  // so the arguments are passed verbatim instead of being re-quoted by Node.
  // Only paths inside EXPORT_DIR with sanitized names (no quotes) reach this.
  if (platform === 'win32')
    return { file: 'explorer.exe', args: [`/select,"${path}"`], verbatim: true };
  return { file: 'xdg-open', args: [dirname(path)], verbatim: false };
}

export function isLoopback(req: NextRequest): boolean {
  const host = (req.headers.get('host') ?? '').split(':')[0];
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (!origin) return req.headers.get('sec-fetch-site') === 'same-origin';
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function safeBaseName(name: string | null): string {
  return (
    (name ?? 'export')
      .replace(/\.(mp4|webm)$/i, '')
      .replace(/[^\w .()-]+/g, '')
      .trim()
      .slice(0, 100) || 'export'
  );
}

export async function saveExport(
  body: ReadableStream<Uint8Array>,
  name: string | null,
  contentType: string,
): Promise<{ path: string; bytes: number }> {
  const ext = contentType.includes('webm') ? 'webm' : 'mp4';
  const base = safeBaseName(name);
  await mkdir(EXPORT_DIR, { recursive: true });
  let path = join(EXPORT_DIR, `${base}.${ext}`);
  for (let i = 2; existsSync(path); i++) path = join(EXPORT_DIR, `${base} (${i}).${ext}`);
  let bytes = 0;
  const limit = 8e9;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, c) {
      bytes += chunk.byteLength;
      if (bytes > limit) c.error(new Error('too large'));
      else c.enqueue(chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(body.pipeThrough(counter) as never),
      createWriteStream(path, { flags: 'wx' }),
    );
  } catch (e) {
    await rm(path, { force: true });
    throw e;
  }
  return { path, bytes };
}

/** Reveal a saved export in Finder / File Explorer (only files inside EXPORT_DIR). */
export async function revealInFileManager(path: string): Promise<boolean> {
  if (!existsSync(path)) return false;
  const real = await realpath(path);
  const dir = await realpath(EXPORT_DIR).catch(() => EXPORT_DIR);
  if (dirname(real) !== dir || !/\.(mp4|webm)$/i.test(basename(real))) return false;
  const { file, args, verbatim } = revealCommand(process.platform, real);
  // explorer.exe exits with code 1 even on success, so the result is ignored.
  await new Promise<void>((resolve) =>
    execFile(file, args, { windowsVerbatimArguments: verbatim }, () => resolve()),
  );
  return true;
}
