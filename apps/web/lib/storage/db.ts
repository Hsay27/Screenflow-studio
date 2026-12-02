/**
 * Tiny promise wrapper over IndexedDB. Holds project METADATA only (manifest,
 * events, edit state, history, AI session memory, small thumbnails). Large
 * media lives in OPFS (see opfs.ts) — never in IndexedDB records or React state.
 */
import type { HistoryEntry } from '@screenflow/edit-engine';
import type { ProjectEdit, ProjectEventsV1, ProjectManifest } from '@screenflow/project-format';
import type { ShotPlan } from '../plan/shot-planner';

export interface AiSessionMemory {
  instructions: { at: string; text: string }[];
  preferences: Record<string, string>;
  approvedPlans: { at: string; summary: string; ops: number }[];
}

export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /** OPFS folder holding this project's media (shared by duplicates). */
  mediaKey: string;
  manifest: ProjectManifest;
  events: ProjectEventsV1 | null;
  edit: ProjectEdit;
  history: { past: HistoryEntry[]; future: HistoryEntry[] };
  thumbnail: Blob | null;
  durationMs: number;
  ai: AiSessionMemory;
  /** Opt-in local Whisper transcript (times in SCREEN source ms). */
  transcript?: {
    model: string;
    language: string | null;
    device: string;
    createdAt: string;
    segments: { start: number; end: number; text: string }[];
  } | null;
  /** Shot-list plan for this video (planner panel) and which shots are filmed. */
  plan?: { plan: ShotPlan; done: number[]; createdAt: string } | null;
}

export interface ExportRecord {
  id: string;
  projectId: string;
  fileName: string;
  createdAt: string;
  format: string;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  bytes: number;
  validation: string;
}

export interface AssetRecord {
  id: string;
  projectId: string;
  name: string;
  type: string;
  kind: 'music' | 'background' | 'image' | 'video';
  bytes: number;
  mediaKey: string;
  file: string;
}

const DB_NAME = 'screenflow-studio';
const DB_VERSION = 1;
type StoreName = 'projects' | 'exports' | 'assets';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects'))
        db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('exports')) {
        const s = db.createObjectStore('exports', { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
      }
      if (!db.objectStoreNames.contains('assets')) {
        const s = db.createObjectStore('assets', { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
  return dbPromise;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

export async function dbGet<T>(store: StoreName, key: string): Promise<T | undefined> {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).get(key)) as Promise<T | undefined>;
}

export async function dbAll<T>(store: StoreName): Promise<T[]> {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).getAll()) as Promise<T[]>;
}

export async function dbByIndex<T>(store: StoreName, index: string, value: string): Promise<T[]> {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).index(index).getAll(value)) as Promise<T[]>;
}

export async function dbPut<T>(store: StoreName, value: T): Promise<void> {
  const db = await openDb();
  await wrap(db.transaction(store, 'readwrite').objectStore(store).put(value));
}

export async function dbDelete(store: StoreName, key: string): Promise<void> {
  const db = await openDb();
  await wrap(db.transaction(store, 'readwrite').objectStore(store).delete(key));
}
