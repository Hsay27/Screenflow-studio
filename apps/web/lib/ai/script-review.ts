/**
 * Script review — the mistakes top creators warn about most (from analyzing
 * 100 content-creation reels): a generic opener instead of a hook, filler
 * words, a pile of calls to action, and a slow first line.
 */
export interface ScriptLine {
  start: number;
  end: number;
  text: string;
}

export interface ScriptIssue {
  kind: 'generic-opener' | 'slow-hook' | 'filler' | 'too-many-ctas' | 'no-cta' | 'vague';
  at: number | null;
  message: string;
}

const GENERIC_OPENERS = [
  /^(hi|hey|hello)( (guys|everyone|everybody|friends|there))?\b/i,
  /\bwelcome back\b/i,
  /^(so,? )?(today|in this video|in today's video)\b/i,
  /^(so|okay|ok|alright|um|uh)[,.\s]/i,
  /^(my name is|i'?m [a-z]+ and)\b/i,
];
const FILLERS = /\b(um+|uh+|erm|you know|i mean|basically|actually|literally|kind of|sort of)\b/gi;
const CTAS = [
  /\bfollow\b/i,
  /\bcomment\b/i,
  /\b(share|send this)\b/i,
  /\bsave (this|it)\b/i,
  /\blink in (my )?bio\b/i,
  /\bsubscribe\b/i,
  /\blike (this|the) (video|reel)\b/i,
];
const VAGUE = /\b(be consistent|just post|work hard|stay motivated|provide value|be authentic)\b/i;

export function reviewScript(lines: ScriptLine[]): {
  issues: ScriptIssue[];
  score: number;
  summary: string;
} {
  const issues: ScriptIssue[] = [];
  const text = lines.map((l) => l.text.trim()).filter(Boolean);
  if (!text.length) return { issues, score: 0, summary: 'No transcript or captions to review.' };
  const first = lines[0]!;
  if (GENERIC_OPENERS.some((r) => r.test(first.text.trim())))
    issues.push({
      kind: 'generic-opener',
      at: first.start,
      message: `Opens with a generic line ("${first.text.trim().slice(0, 50)}"). Start with the hook — the benefit, a warning or a bold claim — and cut the greeting.`,
    });
  const firstWords = first.text.trim().split(/\s+/).length;
  if (first.end - first.start > 4000 || firstWords > 18)
    issues.push({
      kind: 'slow-hook',
      at: first.start,
      message:
        'The first line runs longer than ~3–4 s. Viewers decide in 1–3 s: make the hook one short sentence.',
    });
  let fillerCount = 0;
  let firstFiller: number | null = null;
  for (const l of lines) {
    const m = l.text.match(FILLERS);
    if (m) {
      fillerCount += m.length;
      firstFiller ??= l.start;
    }
  }
  if (fillerCount >= 3)
    issues.push({
      kind: 'filler',
      at: firstFiller,
      message: `${fillerCount} filler words (um, basically, you know…). Cut them — jump cuts hide the edits.`,
    });
  const ctaLines = lines.filter((l) => CTAS.some((r) => r.test(l.text)));
  const ctaKinds = new Set(
    lines.flatMap((l) => CTAS.filter((r) => r.test(l.text)).map((r) => r.source)),
  );
  if (ctaKinds.size >= 3)
    issues.push({
      kind: 'too-many-ctas',
      at: ctaLines[0]?.start ?? null,
      message: `${ctaKinds.size} different calls to action (follow, comment, share, link…). Keep ONE clear CTA — e.g. "Comment KEYWORD" or "Save this".`,
    });
  else if (ctaKinds.size === 0)
    issues.push({
      kind: 'no-cta',
      at: null,
      message:
        'No call to action. End with one: "Comment KEYWORD and I’ll send you…", "Save this", or "Part 2 tomorrow".',
    });
  const vague = lines.find((l) => VAGUE.test(l.text));
  if (vague)
    issues.push({
      kind: 'vague',
      at: vague.start,
      message: `Vague advice ("${vague.text.match(VAGUE)![0]}"). Creators warn vague tips fail — give a specific example, number or step.`,
    });
  const score = Math.max(0, 100 - issues.length * 18);
  return {
    issues,
    score,
    summary: issues.length
      ? `${issues.length} thing(s) to fix before posting.`
      : 'Strong: hook first, clean delivery, one clear CTA.',
  };
}
