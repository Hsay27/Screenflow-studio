import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { Settings } from '@shared/ipc';

export const DEFAULT_SETTINGS: Settings = {
  shortcuts: {
    toggleRecording: 'CommandOrControl+Shift+R',
    togglePause: 'CommandOrControl+Shift+P',
  },
  hideWindowWhileRecording: false,
  countdownSeconds: 3,
  editorUrl: 'http://localhost:3000',
  allowDirectTransfer: true,
};

const StoredSettingsSchema = z.object({
  shortcuts: z.object({ toggleRecording: z.string(), togglePause: z.string() }),
  hideWindowWhileRecording: z.boolean(),
  countdownSeconds: z.number().int().min(0).max(10),
  editorUrl: z.string(),
  allowDirectTransfer: z.boolean(),
});

export class SettingsStore {
  private current: Settings = structuredClone(DEFAULT_SETTINGS);

  constructor(private readonly file: string) {}

  async load(): Promise<Settings> {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as unknown;
      const merged = { ...DEFAULT_SETTINGS, ...(raw as object) };
      const parsed = StoredSettingsSchema.safeParse(merged);
      if (parsed.success) this.current = parsed.data;
    } catch {
      // Missing or corrupt settings → defaults.
    }
    return this.get();
  }

  get(): Settings {
    return structuredClone(this.current);
  }

  async save(next: Settings): Promise<void> {
    this.current = structuredClone(next);
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.current, null, 2));
    await rename(tmp, this.file);
  }
}
