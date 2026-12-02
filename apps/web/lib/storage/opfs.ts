/**
 * Local media storage in the Origin Private File System. Files are streamed
 * (constant memory) from the user's selected folder into OPFS so projects
 * survive reloads without re-selecting the folder. Nothing leaves the device.
 */

export function opfsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.storage?.getDirectory &&
    typeof FileSystemFileHandle !== 'undefined' &&
    'createWritable' in FileSystemFileHandle.prototype
  );
}

async function mediaRoot(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('media', { create: true });
}

async function folder(key: string, create: boolean): Promise<FileSystemDirectoryHandle> {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(key)) throw new Error('Invalid media key');
  return (await mediaRoot()).getDirectoryHandle(key, { create });
}

export async function writeMediaFile(
  key: string,
  name: string,
  file: Blob,
  onProgress?: (bytes: number) => void,
): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name))
    throw new Error(`Invalid file name ${name}`);
  const dir = await folder(key, true);
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  let written = 0;
  try {
    const reader = file.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await writable.write(value);
      written += value.byteLength;
      onProgress?.(written);
    }
    await writable.close();
  } catch (e) {
    await writable.abort().catch(() => undefined);
    throw e;
  }
}

export async function readMediaFile(key: string, name: string): Promise<File | null> {
  try {
    const dir = await folder(key, false);
    const handle = await dir.getFileHandle(name);
    return await handle.getFile();
  } catch {
    return null;
  }
}

export async function deleteMediaFolder(key: string): Promise<void> {
  try {
    await (await mediaRoot()).removeEntry(key, { recursive: true });
  } catch {
    // already gone
  }
}

export interface StorageEstimate {
  usage: number;
  quota: number;
  persisted: boolean;
}

export async function storageEstimate(): Promise<StorageEstimate | null> {
  if (!navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  const persisted = (await navigator.storage.persisted?.()) ?? false;
  return { usage: e.usage ?? 0, quota: e.quota ?? 0, persisted };
}

export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage.persist?.()) ?? false;
  } catch {
    return false;
  }
}
