import type { ProjectEdit } from '@screenflow/project-format';

export interface HistoryEntry {
  label: string;
  source: 'user' | 'ai';
  before: ProjectEdit;
  after: ProjectEdit;
  at: string;
}

/**
 * Snapshot-based undo/redo. Edit state is small JSON, so storing before/after
 * snapshots is simple, exact and lets the AI's "undo last AI edit" restore
 * precisely what existed before that edit.
 */
export class EditHistory {
  past: HistoryEntry[] = [];
  future: HistoryEntry[] = [];

  constructor(private readonly limit = 200) {}

  push(entry: Omit<HistoryEntry, 'at'>): void {
    this.past.push({ ...entry, at: new Date().toISOString() });
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  undo(): HistoryEntry | null {
    const e = this.past.pop();
    if (!e) return null;
    this.future.push(e);
    return e;
  }

  redo(): HistoryEntry | null {
    const e = this.future.pop();
    if (!e) return null;
    this.past.push(e);
    return e;
  }

  /** Most recent AI-originated entry still applied (for undo_last_ai_edit). */
  lastAi(): HistoryEntry | null {
    for (let i = this.past.length - 1; i >= 0; i--)
      if (this.past[i]!.source === 'ai') return this.past[i]!;
    return null;
  }

  toJSON(): { past: HistoryEntry[]; future: HistoryEntry[] } {
    return { past: this.past, future: this.future };
  }

  static from(
    data: { past: HistoryEntry[]; future: HistoryEntry[] } | null | undefined,
    limit = 200,
  ): EditHistory {
    const h = new EditHistory(limit);
    if (data) {
      h.past = data.past.slice(-limit);
      h.future = data.future.slice(-limit);
    }
    return h;
  }
}
