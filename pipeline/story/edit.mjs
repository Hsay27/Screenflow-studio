#!/usr/bin/env node
/**
 * Edit a rendered animated episode in ScreenFlow Studio and export it.
 *
 *   pnpm story:board render <board.json> --quality preview --clips     # scene clips + edit plan
 *   pnpm story:edit <render dir | clips/edit-plan.json> [--name "Project name"]
 *                   [--brand brand.json] [--resolution 720p|1080p] [--file name.mp4]
 *                   [--no-export] [--bridge-info path]
 *
 * Talks to the editor through its MCP server (start it with
 * `node apps/web/mcp/sf-cli.mjs start`, --autopilot for full control).
 * With full control the edit is applied, exported to the ScreenFlow Studio
 * videos folder and validated; without it the edit is proposed in the editor
 * for you to apply. Either way the project stays editable by hand.
 * Branding: ~/.screenflow/brand.json (see docs/STORY_EDIT.md).
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { editEpisode } from './edit/workflow.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const flag = (k) => argv.includes(`--${k}`);
const target = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
if (!target) {
  console.log(
    'usage: pnpm story:edit <render dir | edit-plan.json> [--name n] [--brand f] [--resolution 720p|1080p] [--file f.mp4] [--no-export]',
  );
  process.exit(2);
}
const planFile = target.endsWith('.json')
  ? resolve(target)
  : join(resolve(target), 'clips', 'edit-plan.json');
if (!existsSync(planFile)) {
  console.error(
    `${planFile} not found: render with --clips first (pnpm story:board render <board> --clips)`,
  );
  process.exit(2);
}
const report = await editEpisode(planFile, {
  name: opt('name'),
  brand: opt('brand'),
  resolution: opt('resolution', '720p'),
  exportName: opt('file'),
  export: !flag('no-export'),
  bridgeInfo: opt('bridge-info'),
  log: (m) => console.log(m),
});
writeFileSync(join(planFile, '..', 'edit-report.json'), `${JSON.stringify(report, null, 2)}\n`);
if (report.validation && !report.validation.ok) process.exitCode = 1;
