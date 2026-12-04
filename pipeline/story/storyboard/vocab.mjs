/**
 * The words the storyboard engine understands, in one place: actions the
 * Blender director can perform, emotions the face rigs can show, camera
 * language, times of day, moods and the keywords that suggest sound effects,
 * visual effects and music. The parser reads scripts with it and the checks
 * use it to say what is and is not supported.
 */

/**
 * Actions the director (blender/engine/director.py) performs. `clip` is the
 * library animation it plays and `layer` how it plays: "base" replaces the
 * whole body (idle, walk, sit), "full" plays over it (pick up, punch),
 * "upper" moves the arms and head (wave, talk), "add" adds body language on
 * top. `travel` actions move the character to `to` at `speed` m/s;
 * `seconds` is the default length; `use` names the environment
 * interactive it needs (a seat, ladder or door); `hits` makes the target
 * react; `hold` is how long a look or listen lasts without delaying what
 * the character does next.
 */
export const ACTIONS = {
  idle: { clip: 'idle', seconds: 1.0 },
  walk_to: { clip: 'walk', travel: true, speed: 1.4, needs: ['to'] },
  run_to: { clip: 'run', travel: true, speed: 3.6, needs: ['to'] },
  sprint_to: { clip: 'sprint', travel: true, speed: 5.8, needs: ['to'] },
  enter: { clip: 'walk', travel: true, speed: 1.4, needs: ['to'] },
  exit: { clip: 'walk', travel: true, speed: 1.4, needs: ['to'] },
  jump: { clip: 'jump', layer: 'full', seconds: 1.25 },
  fall: { clip: 'fall', layer: 'base', needs: ['to'] },
  climb: { clip: 'climb', layer: 'base', needs: ['to'], use: 'ladder', speed: 0.9 },
  sit: { clip: 'sit_down', layer: 'full', needs: ['to'], use: 'seat', seconds: 1.0 },
  stand_up: { clip: 'stand_up', layer: 'full', seconds: 1.0 },
  wave: { clip: 'wave', layer: 'upper', seconds: 2.0 },
  point: { clip: 'point', layer: 'upper', seconds: 1.5 },
  beckon: { clip: 'beckon', layer: 'upper', seconds: 1.7 },
  cheer: { clip: 'cheer', layer: 'upper', seconds: 2.0 },
  clap: { clip: 'clap', layer: 'upper', seconds: 1.5 },
  think: { clip: 'think', layer: 'upper', seconds: 2.0 },
  nod: { clip: 'nod', layer: 'upper', seconds: 1.0 },
  shake_head: { clip: 'shake_head', layer: 'upper', seconds: 1.25 },
  shrug: { clip: 'shrug', layer: 'upper', seconds: 1.35 },
  facepalm: { clip: 'facepalm', layer: 'upper', seconds: 1.8 },
  cross_arms: { clip: 'cross_arms', layer: 'upper', seconds: 2.0 },
  hands_on_hips: { clip: 'hands_on_hips', layer: 'upper', seconds: 2.0 },
  look_around: { clip: 'look_around', layer: 'upper', seconds: 2.5 },
  talk: { clip: 'talk', layer: 'upper', seconds: 2.0 },
  listen: { clip: 'listen', layer: 'upper', seconds: 0, hold: 2.5 },
  look_at: { seconds: 0, hold: 2.0, needs: ['target'] },
  turn_to: { seconds: 0.4, needs: ['target'] },
  swing: { clip: 'swing', layer: 'upper', seconds: 1.0 },
  aim: { clip: 'aim', layer: 'upper', seconds: 2.0 },
  punch: { clip: 'punch', layer: 'full', seconds: 0.85, needs: ['target'], hits: true },
  kick: { clip: 'kick', layer: 'full', seconds: 1.1, needs: ['target'], hits: true },
  block: { clip: 'block', layer: 'full', seconds: 1.5 },
  hit_react: { clip: 'hit_react', layer: 'full', seconds: 0.9 },
  knock_down: { clip: 'knockdown', layer: 'full', seconds: 1.5 },
  get_up: { clip: 'get_up', layer: 'full', seconds: 1.7 },
  pick_up: { clip: 'pick_up', layer: 'full', seconds: 1.35, needs: ['item'], inventory: 'gain' },
  give: {
    clip: 'give',
    layer: 'upper',
    seconds: 1.5,
    needs: ['item', 'target'],
    inventory: 'give',
  },
  drop: { clip: 'drop', layer: 'upper', seconds: 1.0, needs: ['item'], inventory: 'lose' },
  hold: { seconds: 0, needs: ['item'] },
  place: { clip: 'place', layer: 'full', seconds: 1.2 },
  mine: { clip: 'mine', layer: 'full', seconds: 2.25 },
  push: { clip: 'push', layer: 'full', seconds: 1.25 },
  open_door: { clip: 'open_door', layer: 'upper', seconds: 1.5, needs: ['target'], use: 'door' },
  close_door: { clip: 'open_door', layer: 'upper', seconds: 1.5, needs: ['target'], use: 'door' },
  emote: { seconds: 0, hold: 2.5, needs: ['emotion'] },
};

/** Body language added on top of whatever a character does, per emotion (engine/moves.py EMOTION_BODY). */
export const EMOTION_BODY = {
  scared: 'cower',
  surprised: 'startle',
  sad: 'slump',
  happy: 'bounce',
  angry: 'tense',
};

/** Verbs in script prose -> action. Order matters: the first match wins per word. */
export const VERBS = [
  [
    /^(walk|walks|walked|walking|stroll|strolls|wander|wanders|head|heads|go|goes|step|steps|move|moves|approach|approaches|return|returns|follow|follows)$/,
    'walk_to',
  ],
  [/^(sprint|sprints|sprinting|dash|dashes|bolt|bolts)$/, 'sprint_to'],
  [/^(run|runs|ran|running|rush|rushes|race|races|hurry|hurries|charge|charges)$/, 'run_to'],
  [/^(enter|enters|arrive|arrives|appear|appears|emerge|emerges)$/, 'enter'],
  [/^(leave|leaves|exit|exits|disappear|disappears)$/, 'exit'],
  [/^(climb|climbs|climbed|climbing|scale|scales|clamber|clambers)$/, 'climb'],
  [/^(fall|falls|fell|tumble|tumbles|plunge|plunges)$/, 'fall'],
  [/^(jump|jumps|jumped|leap|leaps|hop|hops|bounce|bounces|vault|vaults)$/, 'jump'],
  [/^(sit|sits|sat|sitting|perch|perches)$/, 'sit'],
  [/^(wave|waves|waved|waving|greet|greets)$/, 'wave'],
  [/^(point|points|pointed|pointing|indicate|indicates)$/, 'point'],
  [/^(beckon|beckons|gesture|gestures|motion|motions)$/, 'beckon'],
  [/^(cheer|cheers|celebrate|celebrates|celebrating|whoop|whoops|fist-pumps)$/, 'cheer'],
  [/^(clap|claps|clapping|applaud|applauds)$/, 'clap'],
  [/^(nod|nods|nodded|nodding|agree|agrees)$/, 'nod'],
  [/^(shrug|shrugs|shrugged)$/, 'shrug'],
  [/^(facepalm|facepalms)$/, 'facepalm'],
  [
    /^(think|thinks|ponder|ponders|wonder|wonders|scratch|scratches|frown|frowns|consider|considers)$/,
    'think',
  ],
  [/^(listen|listens|listening|hear|hears)$/, 'listen'],
  [/^(punch|punches|punched|jab|jabs)$/, 'punch'],
  [/^(kick|kicks|kicked)$/, 'kick'],
  [/^(block|blocks|guard|guards|parry|parries|defend|defends)$/, 'block'],
  [/^(flinch|flinches|stagger|staggers|recoil|recoils)$/, 'hit_react'],
  [/^(mine|mines|mining|dig|digs|digging)$/, 'mine'],
  [/^(build|builds|building|place|places|stack|stacks)$/, 'place'],
  [/^(open|opens|opened|unlock|unlocks)$/, 'open_door'],
  [/^(close|closes|closed|shut|shuts)$/, 'close_door'],
  [/^(push|pushes|shove|shoves)$/, 'push'],
  [
    /^(swing|swings|chop|chops|strike|strikes|hit|hits|attack|attacks|slash|slashes|smash|smashes|break|breaks)$/,
    'swing',
  ],
  [/^(aim|aims|aiming|shoot|shoots|fire|fires)$/, 'aim'],
  [/^(watch|watches|eye|eyes|study|studies|observe|observes)$/, 'look_at'],
  [/^(turn|turns|face|faces|look|looks|glance|glances|spin|spins|stare|stares)$/, 'turn_to'],
  [/^(pick|picks|grab|grabs|take|takes|collect|collects|find|finds|lift|lifts)$/, 'pick_up'],
  [/^(give|gives|hand|hands|pass|passes|toss|tosses|offer|offers)$/, 'give'],
  [/^(drop|drops|lose|loses|lost|throw|throws)$/, 'drop'],
  [
    /^(talk|talks|say|says|explain|explains|shout|shouts|whisper|whispers|call|calls|yell|yells|reply|replies|ask|asks)$/,
    'talk',
  ],
  [/^(stand|stands|wait|waits|pause|pauses|rest|rests|stop|stops|freeze|freezes)$/, 'idle'],
];

/** Words after a character's name that are not actions (descriptions, not verbs). */
export const NOT_VERBS = new Set(
  'is are was were has have had seems seem feels feel gets got looks smiles grins laughs sighs gasps blinks also still just finally suddenly quickly slowly then and or but with who that the a an to of in on at its his her their'.split(
    ' ',
  ),
);

/** Emotions the face rigs can show (engine/faces.py EXPRESSIONS). */
export const EMOTIONS = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'surprised',
  'thinking',
  'scared',
  'smug',
];

/** Words -> emotion. Used for parentheticals "(excited)" and prose "Kip looks worried". */
export const EMOTION_WORDS = {
  happy:
    'happy excited cheerful glad joyful delighted laughing laughs grinning grins smiling smiles relieved proud thrilled amused playful upbeat',
  sad: 'sad upset gloomy disappointed sighing sighs tearful crying sorry glum',
  angry: 'angry annoyed furious mad frustrated grumpy irritated',
  surprised: 'surprised shocked amazed astonished gasps gasping stunned startled wow',
  thinking: 'thinking thoughtful curious confused puzzled unsure wondering hmm skeptical',
  scared: 'scared afraid nervous worried terrified frightened anxious panicked panicking',
  smug: 'smug confident cocky teasing sly sarcastic',
  neutral: 'calm neutral flat quiet deadpan',
};
const EMO_INDEX = Object.fromEntries(
  Object.entries(EMOTION_WORDS).flatMap(([e, ws]) => ws.split(' ').map((w) => [w, e])),
);
export const emotionOf = (word) => EMO_INDEX[String(word).toLowerCase()] ?? null;

/** Time of day words -> lighting preset (engine/presets.py LIGHTING). */
export const TIME_OF_DAY = [
  [/\b(dawn|sunrise|daybreak)\b/i, 'dawn', 'golden_hour'],
  [/\b(sunset|dusk|evening|twilight|golden hour)\b/i, 'sunset', 'golden_hour'],
  [/\b(night|midnight|moonlight|dark)\b/i, 'night', 'night'],
  [/\b(overcast|cloudy|rain|rainy|storm|stormy|fog|foggy)\b/i, 'overcast', 'overcast'],
  [/\b(cave|dungeon|underground|mine shaft|cellar)\b/i, 'underground', 'dungeon'],
  [/\b(inside|interior|indoors|room)\b/i, 'interior', 'interior_warm'],
  [/\b(neon|arcade)\b/i, 'neon', 'neon_dusk'],
  [/\b(morning|noon|midday|afternoon|day|daytime|sunny)\b/i, 'day', 'day'],
];

/** Weather and air in a scene heading -> scene.world (engine/world.py). */
export const WEATHER_WORDS = [
  [/\b(rain|rainy|raining|drizzle|storm|stormy|downpour)\b/i, { weather: 'rain', fog: 0.012 }],
  [/\b(snow|snowy|snowing|blizzard)\b/i, { weather: 'snow', fog: 0.01 }],
  [/\b(fireflies|firefly)\b/i, { weather: 'fireflies' }],
  [/\b(autumn|fall leaves|falling leaves|windy)\b/i, { weather: 'leaves' }],
  [/\b(embers|ash|burning)\b/i, { weather: 'embers' }],
  [/\b(dusty|dust)\b/i, { weather: 'dust' }],
  [/\b(fog|foggy|mist|misty|haze|hazy)\b/i, { fog: 0.035 }],
];

/** Scene mood -> library music loop. */
export const MOODS = [
  [
    /\b(danger|creeper|monster|zombie|chase|chased|trap|scary|tense|tension|hide|hiding|lava|storm|threat|alarm)\b/i,
    'tense',
    'shared.music.tension-loop',
  ],
  [
    /\b(race|racing|jump|jumps|adventure|explore|exploring|quest|battle|fight|run|runs|escape|obby|treasure|journey)\b/i,
    'adventurous',
    'shared.music.adventure-loop',
  ],
  [/./, 'calm', 'shared.music.calm-loop'],
];

/** Prose keywords -> sound effect. */
export const SFX_WORDS = [
  [
    /\b(mine|mines|mining|break|breaks|breaking|smash|smashes|crumble|crumbles)\b/i,
    'shared.sfx.block-break',
  ],
  [/\b(place|places|build|builds|stack|stacks|land|lands|thud)\b/i, 'shared.sfx.block-place'],
  [/\b(coin|coins|collect|collects|ding|reward|level up|win|wins|treasure)\b/i, 'shared.sfx.chime'],
  [/\b(pop|pops|poof|picks up|grabs)\b/i, 'shared.sfx.pop'],
  [/\b(magic|spell|sparkle|sparkles|glow|glows|enchant|enchanted)\b/i, 'shared.sfx.magic'],
  [/\b(crash|crashes|impact|slam|slams|bang|boom|explosion|explodes)\b/i, 'shared.sfx.impact'],
  [/\b(click|clicks|button|switch|lever)\b/i, 'shared.sfx.click'],
  [/\b(shot|shots|shoots|gunfire)\b/i, 'shared.sfx.stylized-shot'],
  [/\b(whoosh|swoosh|swing|swings|leap|leaps|jump|jumps|zoom|zooms)\b/i, 'shared.sfx.whoosh'],
];

/** Prose keywords -> visual effect. */
export const VFX_WORDS = [
  [/\b(sparkle|sparkles|sparkling|glitter|magic|spell|shimmer|shimmers)\b/i, 'shared.vfx.sparkles'],
  [/\b(fire|flame|flames|campfire|burn|burns|burning)\b/i, 'shared.vfx.fire'],
  [/\b(smoke|poof|puff)\b/i, 'shared.vfx.smoke_puff'],
  [/\b(dust|explosion|explodes|crash|crashes)\b/i, 'shared.vfx.dust_burst'],
  [/\b(glow|glows|glowing|orb)\b/i, 'shared.vfx.glow_orb'],
  [
    /\b(block breaks|breaks the block|mines the block|mines a block|crumble|crumbles)\b/i,
    'shared.vfx.block_break',
  ],
  [/\b(muzzle flash)\b/i, 'shared.vfx.muzzle_flash'],
];

/** Camera language -> shot size (engine/presets.py SHOTS). Longest phrases first. */
export const SHOT_WORDS = [
  [/\bextreme close[- ]?up\b/i, 'extreme_closeup'],
  [/\bextreme wide\b|\bestablishing\b|\baerial\b/i, 'extreme_wide'],
  [/\bmedium close[- ]?up\b/i, 'medium_close'],
  [/\bclose[- ]?up\b|\bcloseup\b|\bcu\b/i, 'closeup'],
  [/\bmedium\b|\bwaist\b/i, 'medium'],
  [/\bfull shot\b|\bfull[- ]body\b/i, 'full'],
  [/\bwide\b|\blong shot\b/i, 'wide'],
];
export const MOVE_WORDS = [
  [/\b(push(es)? in|dolly in|zoom(s)? in|move(s)? in)\b/i, 'dolly_in'],
  [/\b(pull(s)? (back|out)|dolly out|zoom(s)? out)\b/i, 'dolly_out'],
  [/\b(orbit|orbits|circle|circles|around)\b/i, 'orbit'],
  [/\b(crane up|rise|rises|lift(s)? up|tilt(s)? up)\b/i, 'crane_up'],
  [/\b(crane down|descend|descends)\b/i, 'crane_down'],
  [/\b(track|tracks|truck|pan|pans|slide|slides)\b/i, 'truck'],
  [/\b(follow|follows|following|tracking shot)\b/i, 'follow'],
  [/\b(handheld|shaky|shake)\b/i, 'handheld'],
  [/\b(static|locked off|still)\b/i, 'static'],
];
export const SHOT_SIZES = [
  'extreme_wide',
  'wide',
  'full',
  'medium',
  'medium_close',
  'closeup',
  'extreme_closeup',
];
export const MOVES = [
  'static',
  'dolly_in',
  'dolly_out',
  'orbit',
  'crane_up',
  'crane_down',
  'truck',
  'follow',
  'handheld',
];
/** Cinematic camera presets (engine/cameras.py DEFAULTS): what a preset sets when the shot leaves it out. */
export const CAMERA_PRESETS = {
  establishing: { size: 'extreme_wide', elevation: 22 },
  closeup: { size: 'closeup', elevation: 3 },
  over_shoulder: { size: 'medium_close' },
  tracking: { size: 'full' },
  first_person: { size: 'medium', lens: 28 },
  third_person: { size: 'full', lens: 30 },
  reveal: { size: 'wide' },
  slow_dolly: { size: 'medium', move: 'dolly_in', amount: 0.1 },
  orbit: { size: 'full', amount: 70 },
  action: { size: 'full', lens: 22, elevation: -8 },
};
/** Presets placed from a character, not from an angle round the subject: no occlusion turn. */
export const BODY_CAMERAS = new Set(['over_shoulder', 'tracking', 'first_person', 'third_person']);
export const PRESET_WORDS = [
  [/\bover[- ]the[- ]shoulder\b|\bots\b/i, 'over_shoulder'],
  [/\bfirst[- ]person\b|\bpov\b|\bpoint of view\b/i, 'first_person'],
  [/\bthird[- ]person\b|\bgame camera\b/i, 'third_person'],
  [/\btracking\b|\btracks alongside\b/i, 'tracking'],
  [/\breveal\b|\breveals\b/i, 'reveal'],
  [/\bestablishing\b/i, 'establishing'],
  [/\bslow (dolly|push)\b/i, 'slow_dolly'],
  [/\borbit(s|ing)?\b/i, 'orbit'],
  [/\baction cam(era)?\b|\bshaky\b/i, 'action'],
];

/** Camera angle around the subject, in degrees (0 = in front of it). */
export const ANGLES = {
  front: 0,
  three_quarter_left: 35,
  three_quarter_right: -35,
  left: 90,
  right: -90,
  back: 180,
  over_shoulder: 155,
};
export const ANGLE_WORDS = [
  [/\bover[- ]the[- ]shoulder\b|\bots\b/i, 'over_shoulder'],
  [/\bfrom behind\b|\bback view\b/i, 'back'],
  [/\bprofile\b|\bside view\b/i, 'left'],
  [/\bthree[- ]quarter\b/i, 'three_quarter_left'],
];
export const ELEVATION_WORDS = [
  [/\blow[- ]angle\b|\bfrom below\b|\bheroic\b/i, -12],
  [/\bhigh[- ]angle\b|\bfrom above\b/i, 35],
  [/\btop[- ]down\b|\bbird'?s[- ]eye\b|\boverhead\b/i, 85],
];

/** Speech rate for estimates before any audio exists (Piper's default pace). */
export const WORDS_PER_SECOND = 2.6;
export const LINE_PAD_SECONDS = 0.35;

/** Normalise a line for fidelity comparisons: case, quotes, dashes and spacing. */
export const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[“”"]/g, '"')
    .replace(/[‘’`]/g, "'")
    .replace(/[—–]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

export const words = (s) => (String(s).match(/[\p{L}\p{N}']+/gu) ?? []).length;

/** Edit distance (for "did you mean Kip?" on misspelt names). */
export function levenshtein(a, b) {
  a = a.toLowerCase();
  b = b.toLowerCase();
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}

export const slug = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'untitled';
