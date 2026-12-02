import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// Keep the test server's bridge info away from the user's real
// ~/.screenflow/agent-bridge.json (a running editor would lose Claude Code).
process.env.SCREENFLOW_BRIDGE_INFO ??= join(tmpdir(), 'screenflow-e2e', 'agent-bridge.json');

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
  use: {
    actionTimeout: 15_000,
    baseURL: 'http://localhost:3100',
    // Uses the locally installed Google Chrome (no browser download needed).
    channel: process.env.PW_CHANNEL ?? 'chrome',
  },
  webServer: {
    command: 'pnpm next start --port 3100',
    url: 'http://localhost:3100',
    reuseExistingServer: false,
    // Deterministic by default; SF_REAL_CLAUDE_CODE=1 lets the editor use the local Claude Code CLI.
    env: {
      SCREENFLOW_AI_BACKEND: process.env.SF_REAL_CLAUDE_CODE === '1' ? 'auto' : 'none',
      SCREENFLOW_BRIDGE_INFO: process.env.SCREENFLOW_BRIDGE_INFO,
    },
    timeout: 60_000,
  },
});
