/**
 * Recording state machine shared by the desktop renderer (UI) and main process
 * (session guard). Every transition is validated against an explicit table so
 * that invalid operations (pausing while idle, starting twice, ...) are
 * rejected instead of silently corrupting a capture session.
 */

export const RECORDING_STATES = [
  'idle',
  'selecting_source',
  'requesting_permissions',
  'preparing',
  'countdown',
  'recording',
  'paused',
  'finalizing',
  'completed',
  'error',
] as const;

export type RecordingState = (typeof RECORDING_STATES)[number];

const TRANSITIONS: Readonly<Record<RecordingState, readonly RecordingState[]>> = {
  idle: ['selecting_source'],
  selecting_source: ['requesting_permissions', 'idle'],
  requesting_permissions: ['preparing', 'selecting_source', 'error'],
  preparing: ['countdown', 'selecting_source', 'error'],
  countdown: ['recording', 'selecting_source', 'error'],
  recording: ['paused', 'finalizing', 'error'],
  paused: ['recording', 'finalizing', 'error'],
  finalizing: ['completed', 'error'],
  completed: ['idle', 'selecting_source'],
  error: ['idle', 'selecting_source'],
};

/** States in which capture hardware/streams may be held open. */
export const ACTIVE_CAPTURE_STATES: readonly RecordingState[] = [
  'preparing',
  'countdown',
  'recording',
  'paused',
  'finalizing',
];

export function canTransition(from: RecordingState, to: RecordingState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function allowedTransitions(from: RecordingState): readonly RecordingState[] {
  return TRANSITIONS[from];
}

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: RecordingState,
    readonly to: RecordingState,
  ) {
    super(`Invalid recording state transition: ${from} → ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

export function assertTransition(from: RecordingState, to: RecordingState): RecordingState {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
  return to;
}

export function isActiveCaptureState(state: RecordingState): boolean {
  return ACTIVE_CAPTURE_STATES.includes(state);
}

/**
 * Tracks *active* (non-paused) recording time using a monotonic clock.
 * Pure: the caller supplies timestamps (e.g. performance.now()).
 */
export class ActiveDurationClock {
  private accumulatedMs = 0;
  private runningSince: number | null = null;

  start(now: number): void {
    if (this.runningSince !== null) throw new Error('Clock already running');
    this.runningSince = now;
  }

  pause(now: number): void {
    if (this.runningSince === null) throw new Error('Clock not running');
    this.accumulatedMs += Math.max(0, now - this.runningSince);
    this.runningSince = null;
  }

  resume(now: number): void {
    this.start(now);
  }

  get running(): boolean {
    return this.runningSince !== null;
  }

  elapsed(now: number): number {
    return (
      this.accumulatedMs + (this.runningSince === null ? 0 : Math.max(0, now - this.runningSince))
    );
  }
}
