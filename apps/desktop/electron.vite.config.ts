import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Inject the renderer Content-Security-Policy. Production is strict
 * (no inline/eval scripts, no remote origins). Dev additionally allows the
 * Vite HMR websocket and the inline React-refresh preamble.
 */
function cspPlugin(): Plugin {
  return {
    name: 'screenflow-csp',
    transformIndexHtml(html, ctx) {
      const dev = Boolean(ctx.server);
      const directives = [
        "default-src 'self'",
        dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: sfmedia:",
        "media-src 'self' blob: mediastream: sfmedia:",
        "font-src 'self' data:",
        dev ? "connect-src 'self' ws://localhost:* http://localhost:*" : "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ');
      return html.replace(
        '<!-- CSP -->',
        `<meta http-equiv="Content-Security-Policy" content="${directives}" />`,
      );
    },
  };
}

export default defineConfig({
  main: {
    // Bundle everything (incl. workspace packages and zod) so the packaged
    // app needs no JS node_modules — EXCEPT the native mouse hook, which must
    // be loaded from disk at runtime (it ships a .node binary). Every other
    // dependency is a devDependency and therefore bundled.
    build: {
      externalizeDeps: false,
      outDir: 'out/main',
      rollupOptions: { external: ['uiohook-napi'] },
    },
    resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  },
  preload: {
    build: {
      externalizeDeps: false,
      outDir: 'out/preload',
      rollupOptions: { output: { format: 'cjs' } },
    },
    resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  },
  renderer: {
    root: 'src/renderer',
    build: { outDir: 'out/renderer' },
    resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
    plugins: [react(), tailwindcss(), cspPlugin()],
  },
});
