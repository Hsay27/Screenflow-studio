import type { ScreenflowApi } from '../shared/ipc';

declare global {
  interface Window {
    screenflow: ScreenflowApi;
  }
}

export {};
