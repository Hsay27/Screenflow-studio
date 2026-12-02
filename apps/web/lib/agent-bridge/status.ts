'use client';
/**
 * Connection state of the agent bridge, in its own small module so the
 * dashboard and the toolbar can show it without loading the editor/AI code.
 */
import { createStore } from '../store';

export interface BridgeState {
  enabled: boolean;
  connected: boolean;
  calls: number;
  message: string | null;
  /** The user's "Full control" switch (apply and export without asking). */
  autopilot: boolean;
  /** The web server was started with SCREENFLOW_AUTOPILOT=1. */
  serverAutopilot: boolean;
  /** Most recent tool call from the agent, for the live status display. */
  lastTool: string | null;
  lastSummary: string | null;
  lastAt: number;
}

export const claudeBridge = createStore<BridgeState>({
  enabled: false,
  connected: false,
  calls: 0,
  message: null,
  autopilot: false,
  serverAutopilot: false,
  lastTool: null,
  lastSummary: null,
  lastAt: 0,
});

export const BRIDGE_KEY = 'screenflow.claudeBridge';
export const AUTOPILOT_KEY = 'screenflow.autopilot';

/** Read the remembered switches before the bridge code is loaded. */
export function readRememberedSwitches(): { bridge: boolean; autopilot: boolean } {
  try {
    return {
      bridge: localStorage.getItem(BRIDGE_KEY) === '1',
      autopilot: localStorage.getItem(AUTOPILOT_KEY) === '1',
    };
  } catch {
    return { bridge: false, autopilot: false };
  }
}
