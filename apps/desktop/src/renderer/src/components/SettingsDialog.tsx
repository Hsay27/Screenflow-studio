import { FileText, X } from 'lucide-react';
import { useState } from 'react';
import type { Settings } from '@shared/ipc';
import { useRecorder } from '../lib/store';
import { Banner, Button, Label } from './ui';

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { settings, setSettings } = useRecorder();
  const [draft, setDraft] = useState<Settings | null>(settings);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (!draft) return null;

  const save = async () => {
    setError(null);
    const r = await window.screenflow.updateSettings(draft);
    if (!r.ok) {
      setError(r.message);
      return;
    }
    setSettings(r.value);
    setSaved(true);
    setTimeout(onClose, 400);
  };

  const input =
    'w-full rounded-lg border border-border bg-surface-2 px-2.5 py-2 font-mono text-xs text-fg outline-none focus:border-accent';

  return (
    <div
      className="absolute inset-0 z-20 flex items-end bg-black/50 backdrop-blur-sm"
      role="dialog"
      aria-label="Settings"
    >
      <div className="no-drag w-full rounded-t-2xl border-t border-border bg-surface p-5">
        <div className="mb-4 flex items-center justify-between">
          <div className="text-sm font-semibold">Settings</div>
          <Button variant="ghost" className="px-2 py-1.5" aria-label="Close" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Start / stop</Label>
              <input
                className={input}
                value={draft.shortcuts.toggleRecording}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    shortcuts: { ...draft.shortcuts, toggleRecording: e.target.value.trim() },
                  })
                }
              />
            </div>
            <div>
              <Label>Pause / resume</Label>
              <input
                className={input}
                value={draft.shortcuts.togglePause}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    shortcuts: { ...draft.shortcuts, togglePause: e.target.value.trim() },
                  })
                }
              />
            </div>
          </div>
          <p className="-mt-2 text-[11px] text-fg-subtle">
            Electron accelerator syntax, e.g. CommandOrControl+Shift+R, Alt+F9.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Countdown (s)</Label>
              <input
                type="number"
                min={0}
                max={10}
                className={input}
                value={draft.countdownSeconds}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    countdownSeconds: Math.max(0, Math.min(10, Number(e.target.value) || 0)),
                  })
                }
              />
            </div>
            <div>
              <Label>Web editor URL</Label>
              <input
                className={input}
                value={draft.editorUrl}
                onChange={(e) => setDraft({ ...draft, editorUrl: e.target.value.trim() })}
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm text-fg-muted">
            <input
              type="checkbox"
              checked={draft.hideWindowWhileRecording}
              onChange={(e) => setDraft({ ...draft, hideWindowWhileRecording: e.target.checked })}
            />
            Hide this window while recording (control from tray/menu bar or shortcuts)
          </label>
          <label className="flex items-start gap-2 text-sm text-fg-muted">
            <input
              type="checkbox"
              className="mt-1"
              data-testid="toggle-direct-transfer"
              checked={draft.allowDirectTransfer}
              onChange={(e) => setDraft({ ...draft, allowDirectTransfer: e.target.checked })}
            />
            <span>
              Send recordings directly to the web editor
              <span className="block text-[11px] leading-relaxed text-fg-subtle">
                “Open in Web Editor” starts a temporary server on this computer only (127.0.0.1)
                that gives the editor a one-time, 10-minute key for that single recording. Nothing
                is uploaded. When off, you choose the recording folder in the editor yourself.
              </span>
            </span>
          </label>
          <div className="flex items-center justify-between gap-3 text-[11px] text-fg-subtle">
            <span>Diagnostics log (stays on this computer; no keyboard data or keys).</span>
            <Button
              variant="secondary"
              className="shrink-0 px-2.5 py-1 text-xs"
              data-testid="open-logs"
              onClick={() => void window.screenflow.openLogsFolder()}
            >
              <FileText className="h-3.5 w-3.5" /> Open logs folder
            </Button>
          </div>
          {error && <Banner tone="error">{error}</Banner>}
          <Button variant="primary" onClick={() => void save()}>
            {saved ? 'Saved' : 'Save settings'}
          </Button>
        </div>
      </div>
    </div>
  );
}
