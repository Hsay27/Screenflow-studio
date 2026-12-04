#!/usr/bin/env node
/**
 * Run the Python tests of the story engine (pipeline/story/tests) with the
 * pinned virtual environment from install-story-tools.ps1 (pnpm story:pytest).
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tool } from './tools.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const r = spawnSync(
  tool('python'),
  ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', join(here, 'tests'), ...process.argv.slice(2)],
  {
    stdio: 'inherit',
  },
);
process.exit(r.status ?? 1);
