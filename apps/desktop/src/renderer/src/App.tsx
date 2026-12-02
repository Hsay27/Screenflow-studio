import { Settings2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRecorder } from './lib/store';
import { HomeView } from './components/HomeView';
import { PickerView } from './components/PickerView';
import {
  CompletedView,
  CountdownView,
  ErrorView,
  PreparingView,
  RecordingView,
} from './components/SessionViews';
import { SettingsDialog } from './components/SettingsDialog';
import { Button } from './components/ui';

export function App() {
  const state = useRecorder((s) => s.state);
  const [showSettings, setShowSettings] = useState(false);
  const [platform, setPlatform] = useState('');

  useEffect(() => {
    const store = useRecorder.getState();
    void window.screenflow.getAppInfo().then((i) => setPlatform(i.platform));
    void window.screenflow.getSettings().then((s) => store.setSettings(s));
    void store.refreshHome();

    const offShortcut = window.screenflow.onShortcut((action) => {
      const s = useRecorder.getState();
      if (action === 'toggle-pause') return s.togglePause();
      if (s.state === 'idle') void s.openPicker();
      else if (s.state === 'selecting_source') void s.startRecording();
      else if (s.state === 'countdown') void s.cancelCountdown();
      else if (s.state === 'recording' || s.state === 'paused') void s.stopRecording('shortcut');
    });
    const offTray = window.screenflow.onTrayAction((action) => {
      const s = useRecorder.getState();
      if (action === 'toggle-pause') s.togglePause();
      if (action === 'stop') {
        if (s.state === 'recording' || s.state === 'paused') void s.stopRecording('tray');
        else if (s.state === 'countdown') void s.cancelCountdown();
      }
    });
    const offDisplays = window.screenflow.onDisplaysChanged(() => {
      const s = useRecorder.getState();
      if (s.state === 'selecting_source') void s.refreshSources();
    });
    return () => {
      offShortcut();
      offTray();
      offDisplays();
    };
  }, []);

  const busy =
    state !== 'idle' && state !== 'selecting_source' && state !== 'completed' && state !== 'error';

  return (
    <div className="relative flex h-full flex-col" data-state={state} data-testid="app">
      <header
        className={`drag flex h-14 shrink-0 items-center gap-2 px-5 ${platform === 'darwin' ? 'pl-20' : ''}`}
      >
        <div className="flex items-center gap-2">
          <div className="h-5 w-5 rounded-md bg-gradient-to-br from-accent to-[#d16bf2]" />
          <span className="text-sm font-semibold tracking-tight">ScreenFlow Studio</span>
        </div>
        <div className="flex-1" />
        <Button
          variant="ghost"
          className="px-2 py-1.5"
          aria-label="Settings"
          disabled={busy}
          onClick={() => setShowSettings(true)}
        >
          <Settings2 className="h-4 w-4" />
        </Button>
      </header>

      <main className="min-h-0 flex-1">
        {state === 'idle' && <HomeView />}
        {state === 'selecting_source' && <PickerView />}
        {state === 'requesting_permissions' && <PreparingView label="Checking permissions…" />}
        {state === 'preparing' && <PreparingView label="Preparing capture…" />}
        {state === 'countdown' && <CountdownView />}
        {(state === 'recording' || state === 'paused') && <RecordingView />}
        {state === 'finalizing' && <PreparingView label="Finalizing recording…" />}
        {state === 'completed' && <CompletedView />}
        {state === 'error' && <ErrorView />}
      </main>

      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}
    </div>
  );
}
