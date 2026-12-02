# Desktop recorder: cursor & click tracking, webcam, system audio

This covers Milestone 2 (input tracking) and Milestone 7 (webcam + system audio)
in `apps/desktop`.

## Cursor & click tracking

### What gets recorded

| Data                     | Source                                                        | Notes                                                                                                                                                                                                                               |
| ------------------------ | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cursor position          | `screen.getCursorScreenPoint()` polled at about 60 Hz in main | A sample is stored when the cursor moves, and at least every 250 ms while it is still. DIP screen points.                                                                                                                           |
| Mouse down/up            | `uiohook-napi` global hook, `mousedown`/`mouseup` only        | Button map: 1 = left, 2 = right, 3 = middle, anything else = other. `clicks` becomes `clickCount`. The position is read with `getCursorScreenPoint()` when the event arrives, so it is in the same DIP space as the polled samples. |
| Scroll                   | `uiohook-napi` `wheel`                                        | `rotation × amount`. Direction 4 maps to `deltaX`, everything else to `deltaY`.                                                                                                                                                     |
| Display geometry changes | `screen` `display-metrics-changed` for the captured display   | Written to `events.geometry`.                                                                                                                                                                                                       |

**No keyboard data.** The app never subscribes to `keydown`, `keyup` or `input`,
and the hook adapter (`src/main/input-hook.ts`) has no keyboard API. Be aware
that libuiohook still installs one OS-level event tap that sees every input
event, including keys. The app drops those events without listening to or
storing them. Unit tests check that only `mousedown`, `mouseup` and `wheel` get
subscribed, and that nothing key-related is persisted.

### When tracking runs

Tracking runs only when all of these hold:

- the source is a **display** (not a window),
- its geometry is known,
- the **Track cursor & clicks** option is on (the default; it is saved with the
  other recording options).

`SessionManager.start()` creates the tracker through a `TrackerFactory`. In the
app that factory is `createTracker` in `src/main/index.ts`.

The tracker stops the hook and the polling, and drops any late events, in these
cases:

- pause (resumed on resume)
- stop (finalize)
- abort
- renderer crash (`render-process-gone` calls `suspendForQuit`)
- app quit (`before-quit` calls `suspendForQuit`, and `will-quit` calls
  `stopTrackingSync()` and `forceStopMouseHook()`)

If the hook can't be used, tracking falls back to the cursor only and the
reason is saved in `manifest.inputTracking.reason`. The hook is unusable when:

- macOS Accessibility is not trusted (checked with
  `isTrustedAccessibilityClient(false)` before the hook is touched),
- the native module fails to load,
- `start()` throws.

### Timebase

Both processes use **absolute ms** = `performance.timeOrigin + performance.now()`.

1. Main stamps every raw event with absolute ms.
2. The renderer reports these times over `session:timing`
   (`{sessionId, event: 'media-started' | 'paused' | 'resumed', atAbsMs}`,
   validated with zod):
   - when the screen `MediaRecorder` actually started (`start` event
     `timeStamp + performance.timeOrigin`),
   - every pause and resume.

   Main journals these times for crash recovery and pauses or resumes the
   tracker.

3. `session:finalize` carries the authoritative
   `timing: {screenStartAbsMs, activeIntervals[]}`.
4. At finalize, `buildEventsFile` maps each event onto the pause-free media
   timeline: `mapAbsToMedia` walks the active intervals and drops events that
   fall before the start, inside a pause, or after the stop. It then adds the
   screen track's `offsetMs`, so `t` is on the project timeline whose origin is
   `manifest.sync.originMs`.
5. Positions are normalized with `screenPointToNormalized` from
   `@screenflow/shared` against the captured display's `bounds` (DIP; negative
   origins are fine) that were active when the event happened. Values can fall
   outside 0..1 when the cursor is on another display. `meta.captureBounds` is
   the bounds at recording start.

### Files, memory, recovery

- Raw events are buffered in memory and appended once a second to
  `.inprogress/<id>/events.partial.ndjson`, one compact array per line.
  Unflushed entries are capped at 200k as a safety net.
- On finalize or recovery, `buildProject` reads the partial file (torn lines
  are skipped), builds events.json v1, validates it with `parseEvents`, writes
  it atomically (tmp + rename), and deletes the partial file. It also sets:
  - `manifest.files.events = 'events.json'`
  - `inputTracking = {enabled: true, pointer, clicks, pointerSampleHz: 60, reason?}`
  - `capabilities.autoZoom = 'available'` when there are cursor samples
- Window captures, tracking turned off, or no data give
  `inputTracking.enabled = false` with a reason,
  `capabilities.autoZoom = 'unavailable'` with a reason, and `files.events = null`.
- Crash recovery uses the journaled `timing` (screen start plus pauses,
  open-ended) and the last tracker status saved in `session.json`.

### Permissions and UI

- `PermissionsInfo.accessibility`:
  - macOS: `isTrustedAccessibilityClient(false)`, which never prompts
  - Windows: `granted`
  - Linux: `unknown`
- The picker shows a **Track cursor & clicks** toggle and a status line.
- On macOS without Accessibility the picker also shows two buttons:
  - **Enable click tracking** calls `isTrustedAccessibilityClient(true)`. This
    is the only call that shows the system prompt, and it only runs on that
    click.
  - **Open settings** opens
    `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility`.
- Permissions are re-read when the window regains focus.
- For window captures, or when permission is missing, the picker notes that
  manual zoom still works.

## Webcam

- The picker has a camera selector. **No camera** is the default; the list
  comes from `enumerateDevices()` `videoinput` entries.
- On macOS the app first calls `systemPreferences.askForMediaAccess('camera')`
  through IPC `permissions:request-camera`. This is skipped when
  `SCREENFLOW_FAKE_MEDIA=1`, because Chromium's fake devices never open a real
  camera.
- Capture uses `getUserMedia` at up to 1280×720 and 30 fps (ideal = max). It is
  recorded as a separate `webcam.webm` (VP9/VP8) by its own `MediaRecorder`.
- In the manifest the track has kind `webcam`, with `video` dimensions and the
  device label. The journal keeps the dimensions so recovery can fill them in.
- A small live preview shows while recording. It reuses the same stream, so
  there is no second capture.
- `release()` stops the camera tracks.

## System audio

- Turn on **Record system audio**. The renderer then requests
  `getDisplayMedia({audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false}})`,
  and main's display-media handler answers with `audio: 'loopback'` on Windows
  and macOS.
- If the capture fails with audio (and not because permission was denied), the
  renderer retries video-only.
- If no audio track comes back, the UI says _"System audio isn't supported on
  this system — recording continues without it."_
- The audio is recorded as a separate `system-audio.webm` (kind
  `system-audio`), and `capabilities.systemAudio = true` is set only when that
  track exists.

**Observed on this machine** (macOS 26 arm64, Electron 45.2.2), no Chromium
feature flags needed:

- `getDisplayMedia` returned an audio track labeled "System audio"
  (`deviceId: loopback`, 48 kHz, 2 channels).
- A 0.03-amplitude tone played by the page was captured at peak 0.030.
- The silent control run gave peak 0.

Turning on `MacLoopbackAudioForScreenShare`, `MacSckSystemAudioLoopbackOverride`
or `MacCatapLoopbackAudioForScreenShare` changed nothing, so the app sets no
switches. Older macOS versions (before ScreenCaptureKit audio) are untested.
They should hit the fallback path and show the message above.

## Build and packaging

- `electron.vite.config.ts` keeps `externalizeDeps: false`, so everything is
  bundled. It adds `rollupOptions.external: ['uiohook-napi']` only for the main
  process.
- `src/main/input-hook.ts` loads the module lazily with
  `createRequire(__filename)('uiohook-napi')`, because the main bundle is CJS.
- `uiohook-napi` is the only production `dependency`. electron-builder 26
  collects it and its runtime dependency `node-gyp-build` into `app.asar` with
  pnpm's layout. It logged "falling back to environment detection … npm" and
  still worked.
- `electron-builder.yml` has
  `asarUnpack: ['**/node_modules/uiohook-napi/prebuilds/**']`, and
  electron-builder's smart-unpack unpacks the whole package. The libuiohook C
  sources are excluded.

Verified with an unsigned build:

```
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --config electron-builder.yml --mac --dir --arm64
```

I then launched `release/mac-arm64/ScreenFlow Studio.app` with Playwright
`_electron.launch({executablePath})`. From the main process (`app.evaluate`):

- `app.isPackaged === true`
- `uiohook-napi` resolved to `app.asar/node_modules/uiohook-napi/dist/index.js`
- `node-gyp-build` resolved inside `app.asar`
- the `.node` binary loaded from `app.asar.unpacked`
- `uIOhook.start()` and `stop()` succeeded

All 7 platform prebuilds currently ship (84–172 KB each). They could be filtered per platform later.

## Tests

- **Unit tests** (`src/main/__tests__/input.test.ts`) cover:
  - interval building and time mapping with pauses
  - dropping events before the start, during pauses and after the stop
  - normalization against negative-origin displays, including points off the
    display
  - geometry changes
  - `parseEvents` validity
  - the hook lifecycle with an injected fake hook: start, pause, resume and
    stop; listeners removed; no keyboard subscriptions; events delivered late
    while paused are dropped
  - falling back to the cursor only when the hook is missing or fails to start
  - periodic flushing
  - SessionManager integration: finalize writes `events.json` and sets
    `autoZoom: 'available'`; crash recovery rebuilds `events.json`; window
    capture or tracking off produces no `events.json`; abort stops the hook
- **E2E** (`e2e/recorder.spec.ts`): the test
  `records real clicks, cursor, webcam and system audio` records the real
  primary display with:
  - a fake mic and fake camera
  - system audio on
  - `e2e/helpers/mouse.swift` posting 11 real left clicks, 700 ms apart, on the
    timer text inside the recorder window. It checks every target is inside the
    window bounds first.

  The Swift helper is compiled with `xcrun swiftc`. It tries each Command Line
  Tools SDK in turn, because the default SDK can be newer than the compiler.
  The click part is skipped off macOS or when Accessibility isn't trusted.
  Main exposes `globalThis.__screenflowE2E`, but only when `SCREENFLOW_E2E=1`.
  The test uses it to assert the hook runs during recording and is stopped
  afterwards. Set `SF_E2E_EXPORT_DIR` to keep the finished project.
