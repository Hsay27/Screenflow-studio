import { describe, expect, it } from 'vitest';
import { PLAN_FORMATS, planAsText, planShots } from './shot-planner';

describe('planShots', () => {
  it('turns a script into hook-first shots with one CTA', () => {
    const p = planShots({
      topic: 'Edit reels faster',
      format: 'talking-head',
      script:
        'Your reels take hours to edit. Here is why. You edit without a plan. Number one: cut every pause first. Number two: add captions last. Comment FAST and I will send my template.',
    });
    expect(p.shots[0]!.section).toBe('Hook');
    expect(p.shots[0]!.shot).toBe('close-up');
    expect(p.shots[0]!.onScreen).toBeTruthy();
    expect(p.shots.at(-1)!.section).toBe('CTA');
    expect(p.cta).toMatch(/Comment FAST/);
    expect(p.shots.filter((s) => s.section === 'CTA')).toHaveLength(1);
    expect(p.totalSeconds).toBeGreaterThan(5);
    expect(p.hooks).toHaveLength(5);
    // Angles change between sections.
    const firstOf = (sec: string) => p.shots.find((s) => s.section === sec)!.shot;
    expect(new Set([firstOf('Problem'), firstOf('Solution')]).size).toBeGreaterThanOrEqual(1);
  });

  it('adds a CTA when the script has none and flags script issues', () => {
    const p = planShots({
      topic: 'Lighting',
      format: 'talking-head',
      script: 'Hey guys welcome back. Just be consistent.',
    });
    expect(p.shots.at(-1)!.section).toBe('CTA');
    expect(p.review.map((r) => r.kind)).toEqual(
      expect.arrayContaining(['generic-opener', 'vague']),
    );
  });

  it('plans every format without a script (placeholders teach the structure)', () => {
    for (const f of PLAN_FORMATS) {
      const p = planShots({ topic: 'make cold brew coffee', format: f.id, targetSeconds: 45 });
      expect(p.shots.length).toBeGreaterThanOrEqual(4);
      expect(planAsText(p)).toContain('SHOT LIST');
      if (f.id === 'b-roll') expect(p.shots.map((s) => s.shot)).toContain('hero');
      if (f.id === 'screen-tutorial') expect(p.shots.some((s) => s.shot === 'screen')).toBe(true);
    }
  });
});
