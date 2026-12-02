import { describe, expect, it } from 'vitest';
import { rawSubstitutionCheck } from './frame-checks';

describe('rawSubstitutionCheck', () => {
  it('passes when the export is clearly closer to the composite than to the raw frame', () => {
    expect(rawSubstitutionCheck(4.1, 17.6, 18)).toMatchObject({ ok: true });
  });

  it('fails when the export is the unedited recording', () => {
    // Export equals the raw frame, while the composite (padding, background) is far from it.
    const r = rawSubstitutionCheck(30, 0.5, 30);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('raw-source diff 0.5');
  });

  it('does not fail a correct full-bleed export over a flat screen', () => {
    // Measured on a 9:16 pan-only short: export vs composite 2.0, vs raw 5.0, composite vs raw ~5.
    const r = rawSubstitutionCheck(2.0, 5.0, 5.2);
    expect(r.ok).toBe(true);
    expect(r.detail).toContain('not conclusive');
  });

  it('still fails near the margin when the composite is distinguishable from raw', () => {
    expect(rawSubstitutionCheck(6, 9, 12).ok).toBe(false);
  });
});
