/**
 * Shot-list planner: idea or script → hooks, structure, and a shot per line,
 * following what top creators teach (see docs/CREATOR_RESEARCH.md):
 * hook first (said + written), one idea per section, a new angle at each
 * section, b-roll in wide → medium → close → detail order, one clear CTA.
 */
import { reviewScript, type ScriptIssue } from '../ai/script-review';

export type PlanFormat =
  'talking-head' | 'tutorial' | 'screen-tutorial' | 'vlog' | 'b-roll' | 'podcast-clip';

export const PLAN_FORMATS: { id: PlanFormat; label: string }[] = [
  { id: 'talking-head', label: 'Talking-head reel' },
  { id: 'tutorial', label: 'Tutorial / how-to (camera)' },
  { id: 'screen-tutorial', label: 'Screen tutorial (app / desktop)' },
  { id: 'vlog', label: 'Vlog / story' },
  { id: 'b-roll', label: 'B-roll / cinematic montage' },
  { id: 'podcast-clip', label: 'Podcast / interview clip' },
];

export type ShotType =
  | 'wide'
  | 'medium'
  | 'close-up'
  | 'extreme close-up'
  | 'detail'
  | 'POV'
  | 'overhead'
  | 'screen'
  | 'b-roll insert'
  | 'hero';

export interface Shot {
  n: number;
  section: string;
  shot: ShotType;
  /** What is said (or happens) in this shot. */
  line: string;
  /** Suggested on-screen text (hook headline, step label, CTA…). */
  onScreen: string | null;
  seconds: number;
  note: string;
}

export interface ShotPlan {
  format: PlanFormat;
  topic: string;
  structure: string;
  hooks: string[];
  shots: Shot[];
  totalSeconds: number;
  cta: string;
  checklist: string[];
  review: ScriptIssue[];
}

const STOP = new Set(
  'the a an and or but to of in on at for with from this that is are was be it you your i my we our how what why when make get can will just'.split(
    ' ',
  ),
);

function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 1);
}

function keyPhrase(text: string): string {
  const words = text
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w.toLowerCase()));
  return words.slice(0, 5).join(' ') || text.slice(0, 40);
}

/** Hook lines in the patterns that recur most across the analyzed reels. */
export function hookIdeas(topic: string): string[] {
  const t = topic.trim().replace(/[.!?]+$/, '');
  const k = keyPhrase(t).toLowerCase();
  return [
    `Stop doing ${k} like this ✕ — do this instead`,
    `How to ${t.charAt(0).toLowerCase()}${t.slice(1)} in 3 steps`,
    `Nobody tells you this about ${k}`,
    `I tried ${k} for 30 days — here’s what happened`,
    `3 ${k} mistakes killing your results`,
  ];
}

const SECTIONS: Record<PlanFormat, { structure: string; names: string[] }> = {
  'talking-head': {
    structure: 'Hook → Problem → Solution → CTA',
    names: ['Hook', 'Problem', 'Solution', 'CTA'],
  },
  'podcast-clip': {
    structure: 'Hook (strongest line) → Context → Payoff → CTA',
    names: ['Hook', 'Context', 'Payoff', 'CTA'],
  },
  tutorial: {
    structure: 'Result first → Steps → Result again → CTA',
    names: ['Result first', 'Steps', 'Result', 'CTA'],
  },
  'screen-tutorial': {
    structure: 'Result first → Steps (zoom on each click) → Result → CTA',
    names: ['Result first', 'Steps', 'Result', 'CTA'],
  },
  vlog: {
    structure: 'Teaser → Setup → Story beats → Payoff → CTA',
    names: ['Teaser', 'Setup', 'Story', 'Payoff', 'CTA'],
  },
  'b-roll': {
    structure: 'Establish → Process → Details → Hero → Outro',
    names: ['Establish', 'Process', 'Details', 'Hero', 'Outro'],
  },
};

const SHOT_CYCLE: Record<PlanFormat, ShotType[]> = {
  'talking-head': ['close-up', 'medium', 'close-up', 'b-roll insert'],
  'podcast-clip': ['close-up', 'medium', 'close-up'],
  tutorial: ['medium', 'overhead', 'close-up', 'detail'],
  'screen-tutorial': ['screen', 'screen', 'close-up'],
  vlog: ['wide', 'medium', 'close-up', 'POV', 'detail'],
  'b-roll': ['wide', 'medium', 'close-up', 'extreme close-up', 'hero', 'POV'],
};

const CTA_WORDS = /\b(comment|follow|save|share|subscribe|link in bio|dm)\b/i;

export function planShots(input: {
  topic: string;
  script?: string;
  format: PlanFormat;
  targetSeconds?: number;
}): ShotPlan {
  const format = input.format;
  const topic = input.topic.trim() || sentences(input.script ?? '')[0] || 'your topic';
  const target = Math.max(10, Math.min(600, input.targetSeconds ?? 40));
  const hooks = hookIdeas(topic);
  const spec = SECTIONS[format];
  let lines = sentences(input.script ?? '');
  const scripted = lines.length > 0;
  if (!scripted) {
    // No script yet: placeholders that teach the structure.
    const points = Math.max(1, Math.min(5, Math.round(target / 12)));
    lines =
      format === 'b-roll'
        ? [
            'Wide shot of the place',
            'Hands starting the work',
            'Close details of the process',
            'The finished result',
            'Walk out / logo',
          ]
        : [
            hooks[1]!,
            ...(format.includes('tutorial')
              ? ['Show the finished result for 2 seconds.']
              : [`Why ${keyPhrase(topic).toLowerCase()} is hard for most people.`]),
            ...Array.from(
              { length: points },
              (_, i) => `Point ${i + 1}: one specific, concrete tip with an example.`,
            ),
            'Comment "GUIDE" and I’ll send you the full checklist.',
          ];
  }
  const hasCta = CTA_WORDS.test(lines[lines.length - 1] ?? '');
  const cta = hasCta ? lines[lines.length - 1]! : 'Comment “GUIDE” and I’ll send it to you';
  if (!hasCta && format !== 'b-roll') lines = [...lines, cta];

  // Assign lines to sections: first = hook, last = CTA, the rest spread evenly.
  const names = spec.names;
  const sectionOf = (i: number): string => {
    if (i === 0) return names[0]!;
    if (format !== 'b-roll' && i === lines.length - 1) return names[names.length - 1]!;
    const middle = names.slice(1, format === 'b-roll' ? names.length : -1);
    const span = Math.max(1, lines.length - (format === 'b-roll' ? 1 : 2));
    return middle[Math.min(middle.length - 1, Math.floor(((i - 1) / span) * middle.length))]!;
  };
  const cycle = SHOT_CYCLE[format];
  let step = 0;
  let prevSection = '';
  let cyc = 0;
  const shots: Shot[] = lines.map((line, i) => {
    const section = sectionOf(i);
    if (section !== prevSection) cyc++; // new angle at every section
    prevSection = section;
    let shot = cycle[(cyc + i) % cycle.length]!;
    if (section === 'Hook' || section === 'Result first' || section === 'Teaser')
      shot = format === 'b-roll' ? 'hero' : format === 'screen-tutorial' ? 'screen' : 'close-up';
    if (section === 'CTA') shot = format === 'screen-tutorial' ? 'close-up' : 'medium';
    if (section === 'Establish') shot = 'wide';
    if (section === 'Hero') shot = 'hero';
    if (section === 'Details') shot = i % 2 ? 'extreme close-up' : 'detail';
    const words = line.split(/\s+/).length;
    const seconds = Math.max(1.5, Math.round((words / 2.6) * 10) / 10);
    let onScreen: string | null = null;
    if (i === 0) onScreen = format === 'b-roll' ? null : hooks[1]!;
    else if (section === 'Steps' || /^point \d|^step \d|^\d[.)]/i.test(line))
      onScreen = `STEP ${++step}`;
    else if (section === 'CTA') onScreen = cta;
    const note =
      section === 'Hook'
        ? 'Say the hook in the first 2 s AND show it as a headline; start mid-energy, no greeting.'
        : section === 'CTA'
          ? 'One call to action only; never end on a black frame.'
          : shot === 'b-roll insert'
            ? `Cut away to b-roll of “${keyPhrase(line)}” while the voice continues.`
            : shot === 'screen'
              ? 'Zoom on the exact button/panel; speed through typing and loading.'
              : section === 'Result first'
                ? 'Show the finished result before any step ("Want this?").'
                : 'Change angle or crop vs. the previous section; keep something changing every ~3 s.';
    return { n: i + 1, section, shot, line, onScreen, seconds, note };
  });
  const totalSeconds = Math.round(shots.reduce((n, s) => n + s.seconds, 0));
  const checklist = [
    'Phone at eye level, 9:16, 4K if possible; clean the lens.',
    'Light: face a window, or one soft LED in front at 45°.',
    'Record the hook 3 different ways — pick the best in the edit.',
    'Leave ~1 s of silence before and after each take (easier jump cuts).',
    format === 'b-roll' || format === 'vlog'
      ? 'For each action: wide → medium → close → detail → POV (get more than you need).'
      : 'Get 2–3 b-roll clips per point (hands, screen, product, place).',
    'Change angle or distance at each new section.',
    'Mark the key word of each line *like this* in captions for keyword captions.',
  ];
  return {
    format,
    topic,
    structure: spec.structure,
    hooks,
    shots,
    totalSeconds,
    cta,
    checklist,
    review: scripted
      ? reviewScript(
          shots.map((s, i) => ({
            start: i * 3000,
            end: i * 3000 + s.seconds * 1000,
            text: s.line,
          })),
        ).issues
      : [],
  };
}

/** Plain-text shot list (copy / print). */
export function planAsText(p: ShotPlan): string {
  return [
    `SHOT LIST — ${p.topic}`,
    `Format: ${PLAN_FORMATS.find((f) => f.id === p.format)?.label} · ${p.structure} · ~${p.totalSeconds}s`,
    '',
    'Hook options:',
    ...p.hooks.map((h) => `  • ${h}`),
    '',
    ...p.shots.map(
      (s) =>
        `${String(s.n).padStart(2, ' ')}. [${s.section}] ${s.shot.toUpperCase()} (~${s.seconds}s)\n    ${s.line}${s.onScreen ? `\n    On screen: ${s.onScreen}` : ''}\n    → ${s.note}`,
    ),
    '',
    'Before you film:',
    ...p.checklist.map((c) => `  ☐ ${c}`),
  ].join('\n');
}
