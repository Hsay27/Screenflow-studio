'use client';
/**
 * Editor state. Every project change goes through `apply()` (or a gesture),
 * which runs validated edit operations, records undo history and schedules
 * autosave. AI plans are previewed as a transient proposal before commit.
 */
import {
  EditHistory,
  applyOperations,
  describeOperation,
  normalizeClips,
  outputDuration,
  type EditContext,
  type EditOperation,
} from '@screenflow/edit-engine';
import { parseEdit, type ProjectEdit } from '@screenflow/project-format';
import { createRenderModel, type RenderModel } from '@screenflow/video-engine';
import type { ProjectRecord } from '../storage/db';
import { getProject, saveProject } from '../storage/projects';
import { createStore } from '../store';

export type ToolId =
  | 'media'
  | 'auto-zoom'
  | 'manual-zoom'
  | 'cursor'
  | 'background'
  | 'camera'
  | 'audio'
  | 'captions'
  | 'text'
  | 'effects'
  | 'person'
  | 'plan'
  | 'export';

export type SelectionKind = 'zoom' | 'text' | 'caption' | 'blur' | 'clip';
export interface Selection {
  kind: SelectionKind;
  id: string;
}

export interface Proposal {
  ops: EditOperation[];
  summary: string;
  descriptions: string[];
  edit: ProjectEdit;
  source: 'ai' | 'auto-edit';
}

export interface EditorState {
  project: ProjectRecord | null;
  edit: ProjectEdit | null;
  ctx: EditContext | null;
  model: RenderModel | null;
  history: EditHistory;
  historyVersion: number;
  playhead: number;
  playing: boolean;
  selection: Selection[];
  tool: ToolId;
  pxPerSec: number;
  saveStatus: 'saved' | 'saving' | 'unsaved' | 'error';
  previewQuality: 'full' | 'half' | 'quarter';
  showSafeArea: boolean;
  drawMode: null | 'focus-zoom' | 'blur';
  proposal: Proposal | null;
  /** Claude's staged-but-not-yet-proposed edit, shown live in the preview. */
  aiDraft: ProjectEdit | null;
  toast: { kind: 'info' | 'error'; text: string } | null;
  gesture: { before: ProjectEdit } | null;
  aiOpen: boolean;
  /** Keyboard-shortcuts overlay. */
  helpOpen: boolean;
}

export const editor = createStore<EditorState>({
  project: null,
  edit: null,
  ctx: null,
  model: null,
  history: new EditHistory(),
  historyVersion: 0,
  playhead: 0,
  playing: false,
  selection: [],
  tool: 'auto-zoom',
  pxPerSec: 80,
  saveStatus: 'saved',
  previewQuality: 'half',
  showSafeArea: false,
  drawMode: null,
  proposal: null,
  aiDraft: null,
  toast: null,
  gesture: null,
  aiOpen: false,
  helpOpen: false,
});

function modelFor(edit: ProjectEdit, project: ProjectRecord): RenderModel {
  return createRenderModel(edit, project.events, project.durationMs);
}

export function contextFor(project: ProjectRecord): EditContext {
  return {
    durationMs: project.durationMs,
    sourceWidth: project.manifest.source.captureSize.width,
    sourceHeight: project.manifest.source.captureSize.height,
    clicks: project.events?.clicks ?? [],
    pointer: project.events?.pointer ?? [],
  };
}

export async function loadProject(id: string): Promise<ProjectRecord | null> {
  const project = await getProject(id);
  if (!project) return null;
  // Re-validate stored edits so new schema fields get their defaults.
  const reparsed = parseEdit(project.edit);
  const stored = reparsed.ok ? reparsed.value : project.edit;
  const edit = {
    ...stored,
    clips: normalizeClips(stored.clips, project.durationMs, stored.extras ?? []),
  };
  editor.setState({
    project,
    edit,
    ctx: contextFor(project),
    model: modelFor(edit, project),
    history: EditHistory.from(project.history),
    historyVersion: 0,
    playhead: 0,
    playing: false,
    selection: [],
    saveStatus: 'saved',
    proposal: null,
    aiDraft: null,
    gesture: null,
  });
  return project;
}

// ------------------------------------------------------------------ autosave

let saveTimer: ReturnType<typeof setTimeout> | null = null;

async function persist(): Promise<void> {
  const { project, edit, history } = editor.getState();
  if (!project || !edit) return;
  editor.setState({ saveStatus: 'saving' });
  try {
    const record: ProjectRecord = { ...project, edit, history: history.toJSON() };
    await saveProject(record);
    editor.setState({ project: record, saveStatus: 'saved' });
  } catch (e) {
    editor.setState({
      saveStatus: 'error',
      toast: { kind: 'error', text: `Autosave failed: ${(e as Error).message}` },
    });
  }
}

export function scheduleSave(): void {
  editor.setState({ saveStatus: 'unsaved' });
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void persist(), 600);
}

export async function flushSave(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    await persist();
  }
}

export async function updateProjectRecord(patch: Partial<ProjectRecord>): Promise<void> {
  const { project } = editor.getState();
  if (!project) return;
  const record = { ...project, ...patch };
  editor.setState({ project: record });
  await saveProject(record);
}

// ------------------------------------------------------------------ editing

function setEdit(edit: ProjectEdit): void {
  const { project, playhead } = editor.getState();
  if (!project) return;
  const model = modelFor(edit, project);
  editor.setState({ edit, model, playhead: Math.min(playhead, model.outputDurationMs) });
}

/** Apply operations as one undoable step. Returns an error message on failure. */
export function apply(
  ops: EditOperation[],
  label?: string,
  source: 'user' | 'ai' = 'user',
): string | null {
  const { edit, ctx, history } = editor.getState();
  if (!edit || !ctx || ops.length === 0) return null;
  try {
    const next = applyOperations(edit, ops, ctx);
    history.push({
      label: label ?? ops.map(describeOperation).join('; '),
      source,
      before: edit,
      after: next,
    });
    setEdit(next);
    editor.setState((s) => ({ historyVersion: s.historyVersion + 1, aiDraft: null }));
    scheduleSave();
    return null;
  } catch (e) {
    const msg = (e as Error).message;
    editor.setState({ toast: { kind: 'error', text: msg } });
    return msg;
  }
}

/** Live-preview operations during a drag/slider gesture; commit with endGesture(). */
export function previewGesture(ops: EditOperation[]): void {
  const s = editor.getState();
  if (!s.edit || !s.ctx) return;
  const before = s.gesture?.before ?? s.edit;
  if (!s.gesture) editor.setState({ gesture: { before } });
  try {
    setEdit(applyOperations(before, ops, s.ctx));
  } catch {
    // ignore invalid intermediate states while dragging
  }
}

export function endGesture(label: string): void {
  const { gesture, edit, history } = editor.getState();
  if (!gesture || !edit) return;
  editor.setState({ gesture: null });
  if (gesture.before === edit) return;
  history.push({ label, source: 'user', before: gesture.before, after: edit });
  editor.setState((s) => ({ historyVersion: s.historyVersion + 1 }));
  scheduleSave();
}

export function cancelGesture(): void {
  const { gesture } = editor.getState();
  if (!gesture) return;
  setEdit(gesture.before);
  editor.setState({ gesture: null });
}

export function undo(): void {
  const { history } = editor.getState();
  const e = history.undo();
  if (!e) return;
  setEdit(e.before);
  editor.setState((s) => ({
    historyVersion: s.historyVersion + 1,
    toast: { kind: 'info', text: `Undid: ${e.label}` },
  }));
  scheduleSave();
}

export function redo(): void {
  const { history } = editor.getState();
  const e = history.redo();
  if (!e) return;
  setEdit(e.after);
  editor.setState((s) => ({
    historyVersion: s.historyVersion + 1,
    toast: { kind: 'info', text: `Redid: ${e.label}` },
  }));
  scheduleSave();
}

/** Revert the most recent AI edit (only if it is the latest change). */
export function undoLastAiEdit(): string {
  const { history } = editor.getState();
  const last = history.past[history.past.length - 1];
  if (!last) return 'Nothing to undo.';
  if (last.source !== 'ai') {
    const ai = history.lastAi();
    return ai
      ? `The latest change was made by the user ("${last.label}"); undo that first or ask the user.`
      : 'No AI edit to undo.';
  }
  undo();
  return `Reverted AI edit: ${last.label}`;
}

// ------------------------------------------------------------------ proposals (AI / auto edit)

export function propose(
  ops: EditOperation[],
  summary: string,
  source: Proposal['source'],
): string | null {
  const { edit, ctx } = editor.getState();
  if (!edit || !ctx) return 'No project open';
  try {
    const next = applyOperations(edit, ops, ctx);
    editor.setState({
      proposal: { ops, summary, descriptions: ops.map(describeOperation), edit: next, source },
      aiDraft: null,
    });
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

export function acceptProposal(): void {
  const { proposal } = editor.getState();
  if (!proposal) return;
  editor.setState({ proposal: null });
  apply(
    proposal.ops,
    `${proposal.source === 'ai' ? 'AI' : 'Auto edit'}: ${proposal.summary}`,
    'ai',
  );
}

export function rejectProposal(): void {
  editor.setState({ proposal: null, aiDraft: null });
}

/** Edit/model to render: the proposal preview when one is pending. */
const proposalModels = new WeakMap<ProjectEdit, RenderModel>();
export function displayed(s: EditorState): { edit: ProjectEdit | null; model: RenderModel | null } {
  if (s.proposal && s.project) {
    let m = proposalModels.get(s.proposal.edit);
    if (!m) {
      m = modelFor(s.proposal.edit, s.project);
      proposalModels.set(s.proposal.edit, m);
    }
    return { edit: s.proposal.edit, model: m };
  }
  if (s.aiDraft && s.project) {
    let m = proposalModels.get(s.aiDraft);
    if (!m) {
      m = modelFor(s.aiDraft, s.project);
      proposalModels.set(s.aiDraft, m);
    }
    return { edit: s.aiDraft, model: m };
  }
  return { edit: s.edit, model: s.model };
}

export function outputLength(): number {
  const { edit } = editor.getState();
  return edit ? outputDuration(edit.clips) : 0;
}

export function toast(kind: 'info' | 'error', text: string): void {
  editor.setState({ toast: { kind, text } });
}
