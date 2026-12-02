#!/usr/bin/env node
/**
 * Command-line client for ScreenFlow Studio — lets an agent in a terminal
 * (Claude Code, Codex, a script) start the editor and call its tools:
 *
 *   node apps/web/mcp/sf-cli.mjs start [--autopilot] [--headless] [--port 3000]
 *   node apps/web/mcp/sf-cli.mjs status
 *   node apps/web/mcp/sf-cli.mjs list
 *   node apps/web/mcp/sf-cli.mjs call get_project_info
 *   node apps/web/mcp/sf-cli.mjs call inspect_video_frames '{"timestamps_ms":[2000]}'
 *   node apps/web/mcp/sf-cli.mjs batch edits.json     # [["tool", {args}], ...] over ONE connection
 *
 * batch    runs many tool calls in order, about 50x faster than one `call`
 *          each; stops at the first error (--keep-going to continue);
 *          --json prints the full results as one JSON array.
 * start    makes sure the web server runs and a browser tab is connected to
 *          the agent bridge, so tools work with nobody clicking anything.
 *          --autopilot  full control: apply edits and export without asking
 *                       (only when this command starts the server)
 *          --headless   no visible browser window
 *          --profile    browser profile folder (projects live in the browser;
 *                       default ~/.screenflow/editor-browser)
 *          --browser default   use your normal browser instead
 * Text results go to stdout; images are saved as JPEG files (paths printed).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const argv = process.argv.slice(2);
const [cmd, name, json] = argv;
const here = dirname(fileURLToPath(import.meta.url));
const webDir = join(here, '..');
const stateDir = join(homedir(), '.screenflow');
const infoPath = process.env.SCREENFLOW_BRIDGE_INFO || join(stateDir, 'agent-bridge.json');
const flag = (k) => argv.includes(`--${k}`);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function bridgeInfo() {
  try {
    const info = JSON.parse(readFileSync(infoPath, 'utf8'));
    return typeof info.url === 'string' && typeof info.token === 'string' ? info : null;
  } catch {
    return null;
  }
}

async function reachable(url, timeoutMs = 3000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.status < 500;
  } catch {
    return false;
  }
}

/** Bridge status, or null when the server/token is not usable. */
async function bridgeStatus(base) {
  const info = bridgeInfo();
  if (!info || (base && info.url !== base)) return null;
  try {
    const res = await fetch(`${info.url}/api/agent-bridge/status`, {
      headers: { authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(3000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

function chromeBinary() {
  const candidates =
    platform() === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ]
      : platform() === 'win32'
        ? [
            // Chrome: machine-wide or per-user install. Edge ships in Program Files (x86).
            [process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'],
            [process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'],
            [process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'],
            [process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'],
            [process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'],
          ]
            .filter(([root]) => root)
            .map((parts) => join(...parts))
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return process.env.SCREENFLOW_CHROME || candidates.find((c) => c && existsSync(c)) || null;
}

function openTab(url) {
  if (opt('browser', '') === 'default') {
    const opener =
      platform() === 'darwin' ? 'open' : platform() === 'win32' ? 'explorer' : 'xdg-open';
    spawn(opener, [url], { detached: true, stdio: 'ignore' }).unref();
    return 'your default browser';
  }
  const chrome = chromeBinary();
  if (!chrome)
    throw new Error('Chrome/Edge not found. Set SCREENFLOW_CHROME or use --browser default.');
  const profile = opt('profile', join(stateDir, 'editor-browser'));
  mkdirSync(profile, { recursive: true });
  const args = [
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    // Background tabs must keep working: an agent drives this tab unattended.
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    ...(flag('headless')
      ? ['--headless=new', '--window-size=1600,1000']
      : ['--window-size=1600,1000']),
    url,
  ];
  spawn(chrome, args, { detached: true, stdio: 'ignore' }).unref();
  return `${flag('headless') ? 'headless ' : ''}Chrome (profile ${profile})`;
}

async function start() {
  const port = Number(opt('port', 3000));
  const base = `http://localhost:${port}`;
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });

  if (await reachable(base)) {
    console.log(`web server: already running at ${base}`);
    if (flag('autopilot'))
      console.log(
        '  note: --autopilot only applies when this command starts the server. For a running server, turn on “Full control” in the AI panel, or stop it and run start again.',
      );
  } else {
    spawnSync(process.execPath, [join(webDir, 'scripts', 'copy-mediapipe.mjs')], { cwd: webDir });
    const next = join(webDir, 'node_modules', 'next', 'dist', 'bin', 'next');
    if (!existsSync(next))
      throw new Error(
        `Dependencies are missing. Run \`${
          platform() === 'win32'
            ? 'powershell -ExecutionPolicy Bypass -File scripts\\setup.ps1'
            : 'bash scripts/setup.sh'
        }\` first.`,
      );
    const prod = flag('prod') && existsSync(join(webDir, '.next', 'BUILD_ID'));
    const log = join(stateDir, 'web-dev.log');
    const out = openSync(log, 'a');
    spawn(process.execPath, [next, prod ? 'start' : 'dev', '--port', String(port)], {
      cwd: webDir,
      detached: true,
      windowsHide: true, // a detached process on Windows otherwise gets its own console window
      stdio: ['ignore', out, out],
      env: {
        ...process.env,
        // ";" on Windows, ":" elsewhere — a wrong separator corrupts the first PATH entry.
        PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`,
        ...(flag('autopilot') ? { SCREENFLOW_AUTOPILOT: '1' } : {}),
      },
    }).unref();
    process.stdout.write(
      `web server: starting (${prod ? 'production build' : 'dev'}; log ${log}) `,
    );
    // The first request compiles the start page, which can take minutes on a
    // slow disk (Windows, OneDrive folders). Each probe waits up to 60 s for
    // that page instead of aborting after 3 s and probing again; give up after
    // 5 minutes overall.
    let up = false;
    const deadline = Date.now() + 300_000;
    while (!up && Date.now() < deadline) {
      await sleep(1000);
      up = await reachable(base, 60_000);
      process.stdout.write('.');
    }
    console.log(up ? ' ready' : ' FAILED');
    if (!up) throw new Error(`The web server did not start; see ${log}`);
  }

  let status = await bridgeStatus(base);
  if (!status?.editorConnected) {
    console.log(`browser: opening ${base} in ${openTab(`${base}/?agent=1`)}`);
    for (let i = 0; i < 90 && !status?.editorConnected; i++) {
      await sleep(1000);
      status = await bridgeStatus(base);
    }
  }
  if (!status?.editorConnected)
    throw new Error(
      'No browser tab connected to the bridge. Open the editor in Chrome and turn on “Agent control” on the start page or in the AI panel.',
    );
  console.log(
    `bridge: connected (${status.projectId ? `project “${status.project}” open` : 'dashboard, no project open'}); full control ${status.autopilot ? 'ON' : 'off'}`,
  );
}

async function withClient(fn) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(here, 'screenflow-mcp.mjs')],
    env: { ...process.env },
  });
  const client = new Client({ name: 'sf-cli', version: '1.1.0' });
  await client.connect(transport);
  try {
    await fn(client);
  } finally {
    await Promise.race([client.close(), sleep(2000)]);
  }
}

/** Many calls over one connection: [["tool", {args}], ...] or [{tool, args}, ...]. */
async function batch(file) {
  const raw = file === '-' ? readFileSync(0, 'utf8') : readFileSync(file, 'utf8');
  const calls = JSON.parse(raw).map((c) => (Array.isArray(c) ? { tool: c[0], args: c[1] } : c));
  let failed = 0;
  const results = [];
  await withClient(async (client) => {
    for (const [i, c] of calls.entries()) {
      const r = await client.callTool({ name: c.tool, arguments: c.args ?? {} }, undefined, {
        timeout: 20 * 60_000,
      });
      const line = r.content
        .map((x) => (x.type === 'text' ? x.text : '[image]'))
        .join(' ')
        .replace(/\s+/g, ' ')
        .slice(0, 160);
      results.push({
        tool: c.tool,
        isError: !!r.isError,
        text: r.content.map((x) => (x.type === 'text' ? x.text : '')).join('\n'),
      });
      if (!flag('json'))
        console.log(`${r.isError ? 'ERR' : ' ok'} ${i + 1}/${calls.length} ${c.tool} → ${line}`);
      if (r.isError) {
        failed++;
        if (!flag('keep-going')) break;
      }
    }
  });
  // --json: full results as one JSON array (for scripts that read tool output).
  if (flag('json')) console.log(JSON.stringify(results));
  if (failed) process.exitCode = 1;
}

function printResult(tool, r) {
  const outDir = join(tmpdir(), 'screenflow-cli');
  mkdirSync(outDir, { recursive: true });
  let i = 0;
  for (const c of r.content) {
    if (c.type === 'text') console.log(c.text);
    else if (c.type === 'image') {
      const p = join(outDir, `${tool}-${Date.now()}-${i++}.jpg`);
      writeFileSync(p, Buffer.from(c.data, 'base64'));
      console.log(`[image saved] ${p}`);
    }
  }
  if (r.isError) process.exitCode = 1;
}

try {
  if (cmd === 'start') await start();
  else if (cmd === 'status')
    await withClient(async (client) =>
      printResult('status', await client.callTool({ name: 'screenflow_status', arguments: {} })),
    );
  else if (cmd === 'list')
    await withClient(async (client) => {
      const { tools } = await client.listTools();
      for (const t of tools) console.log(`${t.name} — ${t.description.split('. ')[0]}`);
    });
  else if (cmd === 'batch' && name) await batch(name);
  else if (cmd === 'call' && name)
    await withClient(async (client) =>
      printResult(
        name,
        await client.callTool(
          { name, arguments: json ? JSON.parse(json) : {} },
          undefined,
          // Exports, imports and transcription can take many minutes.
          { timeout: 20 * 60_000 },
        ),
      ),
    );
  else {
    console.log(
      'usage: sf-cli.mjs start [--autopilot] [--headless] [--port N] | status | list | call <tool> [json-args] | batch <calls.json|-> [--keep-going]',
    );
    process.exitCode = 2;
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
