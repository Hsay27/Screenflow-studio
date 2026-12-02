'use client';

import {
  AudioLines,
  Captions,
  ClipboardList,
  UserRound,
  Download,
  Film,
  ImageIcon,
  MousePointer2,
  Sparkle,
  Type,
  Video,
  Wand2,
  ZoomIn,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { editor, type ToolId } from '@/lib/editor/state';
import { useStore } from '@/lib/store';
import { AudioPanel, CaptionsPanel, MediaPanel, TextPanel } from './panels/ContentPanels';
import { PersonPanel, PlanPanel } from './panels/CreatorPanels';
import { ExportPanel } from './panels/ExportPanel';
import { BackgroundPanel, CameraPanel, CursorPanel, EffectsPanel } from './panels/StylePanels';
import { AutoZoomPanel, ManualZoomPanel } from './panels/ZoomPanels';

const TOOLS: {
  id: ToolId;
  label: string;
  icon: ComponentType<{ className?: string }>;
  panel: ComponentType;
}[] = [
  { id: 'media', label: 'Media', icon: Film, panel: MediaPanel },
  { id: 'auto-zoom', label: 'Auto Zoom', icon: Wand2, panel: AutoZoomPanel },
  { id: 'manual-zoom', label: 'Manual Zoom', icon: ZoomIn, panel: ManualZoomPanel },
  { id: 'cursor', label: 'Cursor', icon: MousePointer2, panel: CursorPanel },
  { id: 'background', label: 'Background', icon: ImageIcon, panel: BackgroundPanel },
  { id: 'camera', label: 'Camera', icon: Video, panel: CameraPanel },
  { id: 'audio', label: 'Audio', icon: AudioLines, panel: AudioPanel },
  { id: 'captions', label: 'Captions', icon: Captions, panel: CaptionsPanel },
  { id: 'text', label: 'Text', icon: Type, panel: TextPanel },
  { id: 'effects', label: 'Effects', icon: Sparkle, panel: EffectsPanel },
  { id: 'person', label: 'Person', icon: UserRound, panel: PersonPanel },
  { id: 'plan', label: 'Plan', icon: ClipboardList, panel: PlanPanel },
  { id: 'export', label: 'Export', icon: Download, panel: ExportPanel },
];

export function Sidebar() {
  const tool = useStore(editor, (s) => s.tool);
  const active = TOOLS.find((t) => t.id === tool) ?? TOOLS[1]!;
  const Panel = active.panel;
  return (
    <div className="flex min-h-0 shrink-0 border-r border-border bg-surface">
      <nav
        className="flex min-h-0 w-16 flex-col items-center gap-0.5 overflow-y-auto border-r border-border py-2"
        aria-label="Tools"
      >
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => editor.setState({ tool: t.id })}
            aria-label={t.label}
            aria-current={t.id === tool ? 'page' : undefined}
            title={t.label}
            data-testid={`tool-${t.id}`}
            className={`flex w-14 flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-[10px] leading-tight transition ${t.id === tool ? 'bg-accent/15 text-fg ring-1 ring-accent/40' : 'text-fg-muted hover:bg-surface-2 hover:text-fg'}`}
          >
            <t.icon className="h-4 w-4" />
            {t.label}
          </button>
        ))}
      </nav>
      <div className="w-[280px] overflow-y-auto" data-testid="tool-panel">
        <div className="border-b border-border px-4 py-3 text-sm font-semibold">{active.label}</div>
        <Panel />
      </div>
    </div>
  );
}
