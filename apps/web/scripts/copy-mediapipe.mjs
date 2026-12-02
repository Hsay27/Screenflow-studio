// Serve MediaPipe's WASM runtime from our own origin (no CDN): copies the
// files that ship with @mediapipe/tasks-vision into public/mediapipe/wasm.
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const dst = join(here, '..', 'public', 'mediapipe', 'wasm');
mkdirSync(dst, { recursive: true });
cpSync(src, dst, { recursive: true });
console.log('mediapipe wasm →', dst);
