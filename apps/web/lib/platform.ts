/**
 * The user's operating system as seen from the browser, for labels only
 * ("Movies" vs "Videos", "Finder" vs "File Explorer", ⌘ vs Ctrl). The editor
 * runs on the same machine as the web server, so this matches where files go.
 */
export type ClientOs = 'mac' | 'windows' | 'other';

export function osFromUserAgent(ua: string): ClientOs {
  if (/Windows/i.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  return 'other';
}

export function clientOs(): ClientOs {
  return typeof navigator === 'undefined' ? 'other' : osFromUserAgent(navigator.userAgent);
}

/** Name of the folder exports are saved into (see lib/server/save-export.ts). */
export function videosFolderName(os: ClientOs): string {
  return os === 'mac' ? 'Movies' : 'Videos';
}

export function fileManagerName(os: ClientOs): string {
  return os === 'mac' ? 'Finder' : os === 'windows' ? 'File Explorer' : 'file manager';
}

/** Key label for the main modifier: ⌘ on macOS, Ctrl elsewhere. */
export function modKey(os: ClientOs): string {
  return os === 'mac' ? '⌘' : 'Ctrl+';
}

/** Last part of a macOS or Windows path. */
export function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Replace the home folder at the start of a path with "~" (macOS, Linux or Windows). */
export function shortenHome(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
}
