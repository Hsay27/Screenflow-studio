/**
 * Finds the story-engine tools installed by scripts/install-story-tools.ps1
 * (manifest: ~/.screenflow/tools/tools.json) and runs them.
 *
 *   import { tool, run } from './tools.mjs';
 *   run(tool('ffmpeg'), ['-version']);
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SF_HOME = process.env.SCREENFLOW_HOME || join(homedir(), '.screenflow');
export const TOOLS_JSON = join(SF_HOME, 'tools', 'tools.json');

let cache = null;
export function manifest() {
  if (cache) return cache;
  if (!existsSync(TOOLS_JSON))
    throw new Error(
      `No ${TOOLS_JSON}. Install the tools first:\n  powershell -ExecutionPolicy Bypass -File scripts\\install-story-tools.ps1`,
    );
  cache = JSON.parse(readFileSync(TOOLS_JSON, 'utf8').trimStart() /* drops a BOM */);
  return cache;
}

/** Path of an installed tool (executable, or first file for voices). */
export function tool(id) {
  const t = manifest().tools[id];
  if (!t)
    throw new Error(`Tool "${id}" is not installed (run install-story-tools.ps1 -Only ${id})`);
  if (!existsSync(t.path) && !id.startsWith('mcprep'))
    throw new Error(`Tool "${id}" is listed but missing: ${t.path}`);
  return t.path;
}

export function toolInfo(id) {
  return manifest().tools[id];
}

/** ffprobe lives next to ffmpeg in the same build. */
export function ffprobe() {
  return tool('ffmpeg').replace(/ffmpeg(\.exe)?$/i, (_, ext) => `ffprobe${ext ?? ''}`);
}

/** Run a program, throw with its output when it fails. */
export function run(file, args, { input, cwd, quiet = true } = {}) {
  const t0 = Date.now();
  const r = spawnSync(file, args, {
    input,
    cwd,
    // No stdin unless we feed one, so FFmpeg never reads key commands from a pipe.
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  if (process.env.SF_TRACE)
    console.error(
      `[trace] ${Date.now() - t0} ms  ${file.split(/[\\/]/).pop()} ${args.slice(0, 6).join(' ')}`,
    );
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const tail = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().split('\n').slice(-25).join('\n');
    throw new Error(`${file} exited ${r.status}\n${tail}`);
  }
  if (!quiet) process.stdout.write(r.stdout);
  return r;
}

/** Duration of a media file in seconds (ffprobe). */
export function mediaSeconds(file) {
  const r = run(ffprobe(), [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'csv=p=0',
    file,
  ]);
  return Number(r.stdout.trim());
}
