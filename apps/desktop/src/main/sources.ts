import { desktopCapturer, screen, type DesktopCapturerSource, type Display } from 'electron';
import { physicalSizeOf, type DisplayGeometry } from '@screenflow/shared';
import type { CaptureSource } from '@shared/ipc';

export function displayGeometry(d: Display, primaryId: number): DisplayGeometry {
  const rotation = ([0, 90, 180, 270] as const).find((r) => r === d.rotation) ?? 0;
  return {
    id: String(d.id),
    label: d.label || undefined,
    bounds: { ...d.bounds },
    workArea: { ...d.workArea },
    scaleFactor: d.scaleFactor,
    rotation,
    physicalSize: physicalSizeOf(d.bounds, d.scaleFactor),
    isPrimary: d.id === primaryId,
  };
}

/**
 * Enumerate capturable screens and windows. Screen sources are matched to
 * Electron displays via `display_id` (falls back to enumeration order when
 * the platform does not report it).
 */
export async function listCaptureSources(): Promise<
  Map<string, { source: DesktopCapturerSource; info: CaptureSource }>
> {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 480, height: 300 },
    fetchWindowIcons: false,
  });
  const displays = screen.getAllDisplays();
  const primaryId = screen.getPrimaryDisplay().id;
  const screenSources = sources.filter((s) => s.id.startsWith('screen:'));

  const map = new Map<string, { source: DesktopCapturerSource; info: CaptureSource }>();
  for (const s of sources) {
    const kind = s.id.startsWith('screen:') ? 'screen' : 'window';
    let display: DisplayGeometry | null = null;
    if (kind === 'screen') {
      const byId = displays.find((d) => String(d.id) === s.display_id);
      const byIndex =
        screenSources.length === displays.length ? displays[screenSources.indexOf(s)] : undefined;
      const d = byId ?? byIndex;
      if (d) display = displayGeometry(d, primaryId);
    }
    // Skip our own recorder window.
    if (kind === 'window' && s.name === 'ScreenFlow Studio') continue;
    const thumb = s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL();
    map.set(s.id, {
      source: s,
      info: {
        id: s.id,
        name: kind === 'screen' && display ? screenLabel(display, s.name) : s.name,
        kind,
        thumbnailDataUrl: thumb,
        display,
      },
    });
  }
  return map;
}

function screenLabel(d: DisplayGeometry, fallback: string): string {
  const base = d.label || fallback || 'Display';
  const res = `${d.physicalSize.width}×${d.physicalSize.height}`;
  return `${base}${d.isPrimary ? ' (Primary)' : ''} · ${res}`;
}
