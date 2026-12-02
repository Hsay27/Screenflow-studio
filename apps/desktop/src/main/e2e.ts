/**
 * TEST-ONLY switches for the Playwright suite. Every helper here returns the
 * "off" value unless `SCREENFLOW_E2E=1`, so none of it affects normal runs.
 */

export type FakePermission = 'screen-denied' | 'mic-denied';

/**
 * `SCREENFLOW_E2E_FAKE_PERMISSIONS` is a comma list of `screen-denied`,
 * `mic-denied`; honoured ONLY when `SCREENFLOW_E2E=1`.
 */
export function e2eFakePermissions(env: NodeJS.ProcessEnv = process.env): Set<FakePermission> {
  if (env.SCREENFLOW_E2E !== '1') return new Set();
  return new Set(
    (env.SCREENFLOW_E2E_FAKE_PERMISSIONS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s): s is FakePermission => s === 'screen-denied' || s === 'mic-denied'),
  );
}
