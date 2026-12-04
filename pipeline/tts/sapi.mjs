/**
 * Windows built-in speech (System.Speech) through say-win.ps1: free, local,
 * with measured word timings. Windows only.
 *
 *   sapiVoices()                     -> [{ name, culture, gender, age }]
 *   sapiSpeak(jobs)                  jobs: [{ text, ssml?, voice?, rate?, sampleRate?, out, words? }]
 *   sapiRate(speed)                  speed multiplier -> System.Speech rate (-10..10)
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SAY_WIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'say-win.ps1');
const PS = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SAY_WIN];

export const sapiAvailable = () => process.platform === 'win32';

/** System.Speech rate runs -10..10, and 10 is about 3x normal speed. */
export const sapiRate = (speed = 1) =>
  Math.max(-10, Math.min(10, Math.round((10 * Math.log(speed)) / Math.log(3))));

/** JSON written by Windows PowerShell 5 starts with a byte-order mark. */
export const readJsonFile = (f) => JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));

let voiceCache = null;
export function sapiVoices() {
  if (!sapiAvailable()) return [];
  if (!voiceCache) {
    const out = execFileSync('powershell.exe', [...PS, '-ListVoices', '-Json'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const v = JSON.parse(out.replace(/^\uFEFF/, '').trim() || '[]');
    voiceCache = Array.isArray(v) ? v : [v];
  }
  return voiceCache;
}

/** Speak many lines in one PowerShell process. Each job writes `out` (and `words`). */
export function sapiSpeak(jobs) {
  if (!jobs.length) return;
  if (!sapiAvailable()) throw new Error('Windows speech (sapi) is only available on Windows');
  const dir = mkdtempSync(join(tmpdir(), 'sf-sapi-'));
  const file = join(dir, 'jobs.json');
  writeFileSync(file, JSON.stringify(jobs));
  try {
    execFileSync('powershell.exe', [...PS, '-JobsFile', file], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (e) {
    throw new Error(`Windows speech failed: ${String(e.stderr || e.message).slice(0, 800)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Escape text for SSML. */
export const xml = (s) =>
  String(s).replace(
    /[<>&'"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c],
  );
