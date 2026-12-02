import { describe, expect, it } from 'vitest';
import { e2eFakePermissions } from '../e2e';

describe('e2e-only permission override', () => {
  it('is ignored unless SCREENFLOW_E2E=1', () => {
    expect(e2eFakePermissions({ SCREENFLOW_E2E_FAKE_PERMISSIONS: 'screen-denied' }).size).toBe(0);
    expect(
      e2eFakePermissions({ SCREENFLOW_E2E: '0', SCREENFLOW_E2E_FAKE_PERMISSIONS: 'mic-denied' })
        .size,
    ).toBe(0);
  });
  it('parses known values only', () => {
    expect([
      ...e2eFakePermissions({
        SCREENFLOW_E2E: '1',
        SCREENFLOW_E2E_FAKE_PERMISSIONS: 'screen-denied, mic-denied,camera-denied',
      }),
    ]).toEqual(['screen-denied', 'mic-denied']);
  });
});
