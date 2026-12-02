import { Menu, Tray, nativeImage, type NativeImage } from 'electron';
import type { TrayAction } from '@shared/ipc';

/** Red "recording" dot drawn in code (BGRA bitmap) — no binary assets needed. */
function recordingIcon(): NativeImage {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  const r = size / 2 - 3;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2);
      const alpha = Math.max(0, Math.min(1, r - d + 0.5));
      const i = (y * size + x) * 4;
      buf[i] = 0x5c; // B
      buf[i + 1] = 0x49; // G
      buf[i + 2] = 0xf2; // R
      buf[i + 3] = Math.round(alpha * 255);
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size, scaleFactor: 2 });
}

function fmt(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export class RecordingTray {
  private tray: Tray | null = null;
  private lastKey = '';

  constructor(private readonly onAction: (a: TrayAction) => void) {}

  update(state: string, elapsedMs: number): void {
    const active = state === 'recording' || state === 'paused' || state === 'finalizing';
    if (!active) {
      this.tray?.destroy();
      this.tray = null;
      this.lastKey = '';
      return;
    }
    if (!this.tray) {
      this.tray = new Tray(recordingIcon());
      this.tray.setToolTip('ScreenFlow Studio — recording');
    }
    const label =
      state === 'paused'
        ? `Paused ${fmt(elapsedMs)}`
        : state === 'finalizing'
          ? 'Saving…'
          : fmt(elapsedMs);
    if (process.platform === 'darwin') this.tray.setTitle(` ${label}`);
    const key = `${state}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.tray.setContextMenu(
        Menu.buildFromTemplate([
          {
            label: 'Stop recording',
            enabled: state !== 'finalizing',
            click: () => this.onAction('stop'),
          },
          {
            label: state === 'paused' ? 'Resume' : 'Pause',
            enabled: state !== 'finalizing',
            click: () => this.onAction('toggle-pause'),
          },
          { type: 'separator' },
          { label: 'Show recorder', click: () => this.onAction('show') },
        ]),
      );
    }
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }
}
