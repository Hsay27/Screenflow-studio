'use client';
/**
 * Client for the desktop app's loopback transfer service ("LocalBridge").
 * The desktop opens the editor with `#bridge=<port>&token=<token>&project=<id>`
 * (fragment → never sent to any server). Files are pulled from 127.0.0.1 with
 * a short-lived bearer token scoped to one project, only after the user
 * explicitly clicks import. The folder-picker import remains the fallback.
 */
import { MANIFEST_FILE, parseManifest, referencedFiles } from '@screenflow/project-format';

export interface BridgeGrant {
  port: number;
  token: string;
  projectId: string;
}

let lastGrant: BridgeGrant | null = null;

/**
 * Read the bridge grant from the URL fragment and remove it from the address
 * bar. Idempotent: repeated calls (React StrictMode runs effects twice in
 * development) return the grant that was already taken.
 */
export function takeBridgeGrant(): BridgeGrant | null {
  if (typeof window === 'undefined') return null;
  if (!window.location.hash) return lastGrant;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const port = Number(params.get('bridge'));
  const token = params.get('token') ?? '';
  const projectId = params.get('project') ?? '';
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return lastGrant;
  if (!/^[a-f0-9]{32,128}$/i.test(token) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(projectId))
    return lastGrant;
  // Remove the token from the address bar/history.
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  lastGrant = { port, token, projectId };
  return lastGrant;
}

/** Forget the grant once it has been used or dismissed. */
export function clearBridgeGrant(): void {
  lastGrant = null;
}

async function get(grant: BridgeGrant, path: string): Promise<Response> {
  const res = await fetch(
    `http://127.0.0.1:${grant.port}/v1/projects/${encodeURIComponent(grant.projectId)}${path}`,
    {
      headers: { authorization: `Bearer ${grant.token}` },
      cache: 'no-store',
    },
  );
  if (res.status === 401)
    throw new Error(
      'The desktop transfer link expired. Click “Open in Web Editor” in the recorder again, or import the folder manually.',
    );
  if (!res.ok) throw new Error(`Desktop transfer failed (${res.status}).`);
  return res;
}

/** Fetch the manifest and every referenced file from the desktop app. */
export async function fetchFromBridge(
  grant: BridgeGrant,
  onProgress?: (file: string, fraction: number) => void,
): Promise<Map<string, File>> {
  let manifestText: string;
  try {
    manifestText = await (await get(grant, '/manifest')).text();
  } catch (e) {
    if (e instanceof TypeError)
      throw new Error(
        'Could not reach the ScreenFlow Studio desktop app. Make sure it is still running, or import the folder manually.',
      );
    throw e;
  }
  const parsed = parseManifest(manifestText);
  if (!parsed.ok) throw new Error(`Invalid project from desktop app: ${parsed.message}`);
  const files = new Map<string, File>([
    [MANIFEST_FILE, new File([manifestText], MANIFEST_FILE, { type: 'application/json' })],
  ]);
  const names = referencedFiles(parsed.value);
  for (let i = 0; i < names.length; i++) {
    const name = names[i]!;
    onProgress?.(name, i / names.length);
    const res = await get(grant, `/files/${encodeURIComponent(name)}`).catch((e: Error) => {
      // Optional files may be absent; the importer reports missing media.
      if (/\(404\)/.test(e.message)) return null;
      throw e;
    });
    if (!res) continue;
    const blob = await res.blob();
    files.set(name, new File([blob], name, { type: res.headers.get('content-type') ?? '' }));
  }
  onProgress?.('done', 1);
  return files;
}
