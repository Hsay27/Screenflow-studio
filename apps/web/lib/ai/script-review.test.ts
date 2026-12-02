import { describe, expect, it } from 'vitest';
import { reviewScript } from './script-review';

const L = (...t: string[]) => t.map((text, i) => ({ start: i * 2500, end: i * 2500 + 2400, text }));

describe('reviewScript', () => {
  it('flags the classic mistakes', () => {
    const r = reviewScript(
      L(
        'Hey guys, welcome back to my channel',
        'So um basically today I want to, you know, talk about reels',
        'Just be consistent and um post every day',
        'Follow me, comment below, and check the link in bio',
      ),
    );
    const kinds = r.issues.map((i) => i.kind);
    expect(kinds).toEqual(
      expect.arrayContaining(['generic-opener', 'filler', 'too-many-ctas', 'vague']),
    );
    expect(r.score).toBeLessThan(40);
  });

  it('passes a tight script with one CTA', () => {
    const r = reviewScript(
      L(
        'Your reels die at second two. Here is why.',
        'Number one: your first frame has no text.',
        'Fix it with a five word headline.',
        'Comment HOOK and I will send you my templates.',
      ),
    );
    expect(r.issues).toEqual([]);
    expect(r.score).toBe(100);
  });
});
