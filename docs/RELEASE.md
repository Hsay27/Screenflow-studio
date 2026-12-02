# Desktop release, signing and diagnostics

## Building installers

```bash
cd apps/desktop
npx electron-vite build
# Unsigned (works anywhere; no keychain lookup):
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --config electron-builder.yml --mac dmg
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --config electron-builder.yml --win nsis --x64
# Fast directory builds for smoke tests:
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --config electron-builder.yml --dir
```

Output goes to `apps/desktop/release/`. The icon is `apps/desktop/build/icon.png`
(1024×1024, generated without extra dependencies). electron-builder derives
`icon.icns` and the Windows `.ico` from it.

### Windows from macOS (observed 2026-11-04, electron-builder 26.18, Darwin 25.6 arm64)

- `--win --x64 --dir` **works without Wine**. electron-builder edits the exe
  resources itself; the log shows "updating asar integrity executable
  resource". `release/win-unpacked/ScreenFlow Studio.exe` is a PE32+ x86-64
  GUI binary.
  `resources/app.asar.unpacked/node_modules/uiohook-napi/prebuilds/win32-x64/uiohook-napi.node`
  is present, and the asar contains `out/main/index.js`,
  `node_modules/uiohook-napi/dist/index.js` and `node_modules/node-gyp-build`.
- `--win nsis --x64` **also works without Wine**. It downloads NSIS and 7-Zip
  and produces `ScreenFlow Studio Setup 0.1.0.exe` (≈116 MB, a Nullsoft
  self-extracting PE32) plus its `.blockmap`.
- Neither build was **run** on Windows from this machine. Real Windows
  verification (installer, capture, the click hook) still has to happen on a
  Windows box or in the `release.yml` CI job.

## Signing and notarization (env-driven)

Nothing is hard-coded. Without credentials the build is unsigned, and it must
stay that way for local and CI smoke builds.

| Purpose                | Variables                                                                                                                                                                                          | Notes                                                                                                                                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS signing          | `CSC_LINK` (path/URL/base64 of a Developer ID Application `.p12`), `CSC_KEY_PASSWORD`                                                                                                              | Or a Developer ID identity already in the login keychain. Hardened runtime and `build/entitlements.mac.plist` are already configured                                                                                                        |
| macOS notarization     | `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` — **or** `APPLE_API_KEY` (path to `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` — **or** `APPLE_KEYCHAIN_PROFILE` (+ `APPLE_KEYCHAIN`) | electron-builder 26 notarizes automatically after a successful signature when one of these complete sets is present. `mac.notarize` is intentionally **unset** (`false` would disable it). A partial set fails the build with a clear error |
| Windows Authenticode   | `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` (or `CSC_LINK` + `CSC_KEY_PASSWORD`)                                                                                                                       | `.pfx`/`.p12`. SHA-256 with an RFC 3161 timestamp (`win.signtoolOptions`). EV/HSM certificates need a custom `win.signtoolOptions.sign` hook (not configured)                                                                               |
| Force unsigned (macOS) | `CSC_IDENTITY_AUTO_DISCOVERY=false`                                                                                                                                                                | Skips keychain identity discovery                                                                                                                                                                                                           |

Without signing:

- **macOS:** Gatekeeper blocks the downloaded app ("unidentified developer").
  Users must right-click → Open or clear the quarantine flag. Screen
  Recording and Accessibility grants are tied to the code signature, so an
  unsigned or re-signed build may need to be granted again after each update.
- **Windows:** SmartScreen shows "Windows protected your PC" until the
  certificate builds reputation.

## CI release workflow

`.github/workflows/release.yml` runs on tags `v*` (and manually):

1. macOS (`--mac dmg`, arm64 and x64 per `electron-builder.yml`) and Windows
   (`--win nsis --x64`) jobs: install, typecheck, unit tests, build, package
   with `--publish never`.
2. Secrets are optional. If a secret is empty, its variable is unset, so
   electron-builder doesn't see a "configured but empty" credential. With no
   certificates the artifacts are built unsigned.
3. Artifacts are uploaded. On tags, a **draft** GitHub release is created with
   the `.dmg`, `.exe` and `.blockmap` files.

Repository secrets used (all optional): `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`,
`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`,
`APPLE_API_KEY_BASE64` (contents of `AuthKey_XXXX.p8`, base64), `APPLE_API_KEY_ID`,
`APPLE_API_ISSUER`, `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`.

The workflow has not been run yet.

## Local diagnostics log

The recorder writes a local, rotating log. It's never uploaded.

- **Location:** `app.getPath('logs')/screenflow.log`. On macOS that's
  `~/Library/Logs/ScreenFlow Studio/`. On Windows it's
  `%APPDATA%\ScreenFlow Studio\logs\`. You can also use **Settings → Open logs
  folder** (IPC `app:open-logs`). Test runs that set `SCREENFLOW_USER_DATA` log
  to `<userData>/logs`, and `SCREENFLOW_LOGS_DIR` overrides the location.
- **Rotation:** at about 2 MB the file becomes `screenflow.1.log` (the older
  one moves to `.2`). Three files are kept in total, and writes are
  synchronous, so the line for a crash reaches disk.
- **Contents:**
  - app start (version, Electron, platform) and quit
  - session start (session id, source kind, track names, capture size,
    whether tracking is on) and finalize (project id, duration, stop reason,
    pause count)
  - abort, recover and low-disk refusals
  - IPC handler failures, untrusted senders and invalid payloads (channel name
    only)
  - `uncaughtException` and `unhandledRejection`
  - `render-process-gone` and `child-process-gone`
  - shortcut registration problems and bridge start/stop
  - renderer `window.onerror` and `unhandledrejection` reports
- **Renderer errors** arrive over the validated, fire-and-forget IPC
  `log:renderer-error`
  (`{kind: 'error'|'unhandledrejection', message ≤2000, source? ≤500, line?, column?, stack? ≤8000}`).
  Duplicates are collapsed, and the renderer sends at most 10 per minute.
  Main enforces **20 per minute** and logs one "N suppressed" line for the
  rest. The source URL is kept only for `app://` scripts; anything else is
  reduced to its origin.
- **Never logged:**
  - keyboard data (none exists)
  - bridge tokens: they're never passed to the logger, and as a backstop
    64-hex strings, `Bearer …` and `token=…` are redacted
  - paths from untrusted input: the home directory is replaced with `~`, and
    entries are capped at 8000 characters
- **Behavior change:** because main now handles `uncaughtException`, an
  uncaught main-process error is logged instead of Electron's default error
  dialog.

## E2E switches (test-only)

These have an effect only when `SCREENFLOW_E2E=1`:

- `SCREENFLOW_E2E_FAKE_PERMISSIONS=screen-denied[,mic-denied]` makes
  `getPermissions()` report `denied` (and the microphone request return
  `false`). Permission deep links are recorded instead of opening System
  Settings.
- `globalThis.__screenflowE2E` gives read-only introspection: hook and
  tracking state, bridge state, recorded deep links and the log file path.

The unit test `e2e-flags.test.ts` checks that the override is ignored when
`SCREENFLOW_E2E` isn't set.
