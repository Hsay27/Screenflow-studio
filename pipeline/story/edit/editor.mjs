/**
 * A ScreenFlow Studio editor of our own: its own port, browser profile and
 * bridge file, full control on, never the editor you are using.
 *
 *   const ed = await startEditor({ profile, bridgeInfo, headless })
 *   ... editEpisode(plan, { bridgeInfo: ed.bridgeInfo }) ...
 *   ed.stop()   // only the server and browser started here
 *
 * The browser profile is where the projects live (in the browser's private
 * storage): keep it to open the projects again later and edit them by hand.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
const WEB = join(REPO, 'apps', 'web');

export async function freePort(start) {
  for (let p = start; p < start + 50; p++) {
    const busy = await fetch(`http://localhost:${p}/`, { signal: AbortSignal.timeout(1500) })
      .then(() => true)
      .catch(() => false);
    if (!busy) return p;
  }
  throw new Error('no free port');
}

/** Build the web app when there is no build yet (or when asked). */
export function ensureBuild({ force = false, log = console.log } = {}) {
  if (!force && existsSync(join(WEB, '.next', 'BUILD_ID'))) return false;
  log('building the web app');
  execFileSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['--filter', '@screenflow/web', 'build'],
    { cwd: REPO, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  return true;
}

/** Processes started for this editor: the web server on its port and the browser with its profile. */
export function stopStarted({ port, profile }) {
  if (process.platform === 'win32') {
    // The browser: every process with this profile folder on its command line.
    // The server: whatever listens on this port, if it is a Next.js server.
    const ps = `
$prof = '${profile.replace(/'/g, "''")}'
$ids = New-Object System.Collections.ArrayList
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($prof) } | ForEach-Object { [void]$ids.Add([int]$_.ProcessId) }
foreach ($c in @(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue)) {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"
  if ($p -and $p.CommandLine -match 'next') { [void]$ids.Add([int]$p.ProcessId) }
}
$n = 0
foreach ($id in ($ids | Select-Object -Unique)) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue; $n++ }
"stopped $n process(es)"`;
    // -EncodedCommand: a multi-line script with quotes survives Windows argument quoting intact.
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    return spawnSync('powershell.exe', ['-NoProfile', '-EncodedCommand', encoded], {
      encoding: 'utf8',
      windowsHide: true,
    }).stdout.trim();
  }
  const out = [];
  for (const pattern of [profile, `next start --port ${port}`]) {
    const r = spawnSync('pkill', ['-f', pattern]);
    out.push(`${pattern}: ${r.status === 0 ? 'stopped' : 'none'}`);
  }
  return out.join('; ');
}

/**
 * Start a separate editor with full control. opts: { profile, bridgeInfo,
 * port (first port to try, default 3217), headless (default true), log }.
 * -> { port, profile, bridgeInfo, stop() }
 */
export async function startEditor(opts) {
  const log = opts.log ?? console.log;
  ensureBuild({ log });
  const port = await freePort(opts.port ?? 3217);
  mkdirSync(opts.profile, { recursive: true });
  log(
    `starting a separate editor on port ${port} (full control${opts.headless === false ? '' : ', headless'})`,
  );
  try {
    execFileSync(
      process.execPath,
      [
        join(WEB, 'mcp', 'sf-cli.mjs'),
        'start',
        '--port',
        String(port),
        '--prod',
        '--autopilot',
        ...(opts.headless === false ? [] : ['--headless']),
        '--profile',
        opts.profile,
      ],
      { stdio: 'inherit', env: { ...process.env, SCREENFLOW_BRIDGE_INFO: opts.bridgeInfo } },
    );
  } catch (e) {
    // Half started: stop what came up before reporting the failure.
    log(`cleanup: ${stopStarted({ port, profile: opts.profile })}`);
    throw e;
  }
  return {
    port,
    profile: opts.profile,
    bridgeInfo: opts.bridgeInfo,
    stop: () => stopStarted({ port, profile: opts.profile }),
  };
}
