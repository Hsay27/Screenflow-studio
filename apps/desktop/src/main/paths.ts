import { isAbsolute, join, relative, resolve } from 'node:path';

export const INPROGRESS_DIR = '.inprogress';

/**
 * Resolve `child` inside `root`, rejecting anything that escapes it
 * (`..`, absolute paths, separators in ids, NUL bytes).
 */
export function safeJoin(root: string, ...segments: string[]): string | null {
  for (const s of segments) {
    if (!s || s.includes('\0') || s === '.' || s === '..') return null;
  }
  const target = resolve(root, ...segments);
  const rel = relative(resolve(root), target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  return target;
}

/** Ids we generate are `[A-Za-z0-9_-]`; reject anything else outright. */
export function isSafeId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id);
}

export function inProgressDir(recordingsDir: string): string {
  return join(recordingsDir, INPROGRESS_DIR);
}

/** Folder name for a finalized project, e.g. `2026-11-04_10-45-12_ab12cd`. */
export function projectFolderName(startedAt: Date, sessionId: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const d = startedAt;
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  return `${stamp}_${sessionId.replace(/[^A-Za-z0-9]/g, '').slice(0, 6)}`;
}
