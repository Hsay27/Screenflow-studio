# LocalBridge: direct desktop → web editor transfer

"Open in Web Editor" can hand a finished recording straight to the web editor
through a short-lived HTTP server on the recorder's machine, so the user does
not have to pick the project folder. The folder import stays available as the
fallback, and the folder is still revealed on every click.

Implementation: `apps/desktop/src/main/bridge.ts` (Node `node:http` and
`node:crypto` only). Tests: `apps/desktop/src/main/__tests__/bridge.test.ts`
(unit, against the real server) and `apps/desktop/e2e/features.spec.ts`
("Open in Web Editor hands the project over the LocalBridge").

## Lifecycle

| Event                                                                           | Effect                                                                                                       |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| "Open in Web Editor" with **Settings → Send recordings directly…** on (default) | Starts the server if it isn't running (bound to `127.0.0.1`, port `0` = OS-assigned) and creates a new grant |
| No request for **10 minutes**                                                   | Server stops; all grants are dropped. A download still streaming postpones the shutdown                      |
| Setting turned off                                                              | Server stops immediately                                                                                     |
| App quit (`will-quit`)                                                          | Server stops                                                                                                 |
| Server fails to start, setting off, or editor URL not http(s)                   | Old behavior: the editor opens with `?import=<id>` and no fragment                                           |

A **grant** is `{ token, projectId, expiresAt }`:

- `token`: 32 random bytes (`crypto.randomBytes`), lowercase hex (64 chars).
- `projectId`: the one project this token can read.
- `expiresAt`: creation time + 10 minutes.

At most 4 grants are kept (the oldest is dropped). Expired grants are pruned.
Grants live only in memory.

## Hand-off URL

The recorder opens the user's browser at:

```
${editorUrl}/?import=<projectId>#bridge=<port>&token=<token>&project=<projectId>
```

Example: `http://localhost:3000/?import=2026-11-04_10-45-12_ab12cd#bridge=53817&token=9f…e2&project=2026-11-04_10-45-12_ab12cd`

- The fragment keys are in this order: `bridge` (decimal port), `token` (64 hex
  chars), `project` (project id, `[A-Za-z0-9][A-Za-z0-9_-]{0,127}`).
- The token is in the **fragment** because browsers never send fragments to
  servers, and they don't appear in server logs or `Referer`. The editor
  should read `location.hash` once and then remove it
  (`history.replaceState`) so the token doesn't stay in history.
- `?import=<projectId>` stays in the query as before, so an editor without
  bridge support still shows the folder-import prompt.

## Endpoints

Base URL: `http://127.0.0.1:<port>` (`http://localhost:<port>` is also
accepted). Everything else returns `404`.

| Method    | Path                                    | Response                                                                                                                                                 |
| --------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`     | `/v1/projects/<projectId>/manifest`     | `200`, the exact `project.json` text, `Content-Type: application/json`                                                                                   |
| `GET`     | `/v1/projects/<projectId>/files/<file>` | `200`, the file streamed with `Content-Type` (`video/webm`, `image/webp`, `application/json`, otherwise `application/octet-stream`) and `Content-Length` |
| `OPTIONS` | either path above                       | `204` CORS preflight (no token needed)                                                                                                                   |

`<file>` must appear in `referencedFiles(manifest)` from
`@screenflow/project-format`: the track files plus `files.thumbnail`,
`files.events` and `files.edit` when they are set. Any other name gets `404`,
including `project.json` itself (use `/manifest`) and anything containing `/`,
`\`, `..` or NUL. Path segments are matched on the raw URL and then
percent-decoded once, so `..%2F`, `%2e%2e%2f` and double-encoded variants
never resolve to a path. The project id must pass `isSafeId`, and paths are
resolved with `safeJoin` inside the recordings directory. The manifest must
parse as a valid project, or the response is `404`.

All responses carry `Cache-Control: no-store` and
`X-Content-Type-Options: nosniff`. HTTP Range requests are not supported; each
file is sent whole.

## Security checks (in order)

1. **Host:** the `Host` header must be exactly `127.0.0.1:<port>` or
   `localhost:<port>`. Otherwise the response is **421**. This blocks DNS
   rebinding, because a rebinding page sends its own hostname. A missing Host
   is rejected by Node's parser with 400.
2. **Origin:** if an `Origin` header is present, it must equal the origin of
   `settings.editorUrl` (scheme + host + port, e.g. `http://localhost:3000`).
   Otherwise the response is **403** with no CORS headers. Requests without an
   `Origin` (non-browser clients) still need a token.
3. **Method:** only `GET` and `OPTIONS` are allowed. Anything else, including
   `HEAD`, gets **405** with `Allow: GET, OPTIONS`.
4. **Route:** an unknown path or an invalid project id gets **404**.
   `OPTIONS` on a valid route returns **204** here.
5. **Token:** `Authorization: Bearer <64 lowercase hex>` must match an
   unexpired grant for **that** `projectId`. The comparison is constant-time
   (`crypto.timingSafeEqual` against every grant, with no early exit).
   Otherwise the response is **401** with `WWW-Authenticate: Bearer`. A token
   for project A can't read project B.
6. **Files:** a project that isn't readable, or a file that isn't listed in
   the manifest, gets **404**.

CORS headers are sent only when the request's `Origin` matches the editor
origin. They are also sent on 401/404, so the editor can read the status:

```
Access-Control-Allow-Origin: <editor origin>      (never "*")
Access-Control-Allow-Headers: authorization
Access-Control-Allow-Methods: GET, OPTIONS
Access-Control-Allow-Private-Network: true        (Chrome Private Network Access preflight)
Access-Control-Max-Age: 600
Vary: Origin
```

## Web-editor client sketch

```ts
const hash = new URLSearchParams(location.hash.slice(1));
const port = Number(hash.get('bridge'));
const token = hash.get('token');
const projectId = hash.get('project');
history.replaceState(null, '', location.pathname + location.search); // drop the token
if (port && token && projectId) {
  const base = `http://127.0.0.1:${port}/v1/projects/${encodeURIComponent(projectId)}`;
  const headers = { Authorization: `Bearer ${token}` };
  const manifestText = await (await fetch(`${base}/manifest`, { headers })).text();
  // parseManifest(manifestText) → for each referencedFiles(manifest):
  const res = await fetch(`${base}/files/${encodeURIComponent(file)}`, { headers });
  // stream res.body into OPFS; on any failure fall back to the folder picker.
}
```

Failure modes the editor should handle by falling back to folder import:

- connection refused (the bridge stopped or the app quit)
- 401 (the grant expired or was replaced; click "Open in Web Editor" again)
- 403 (the editor runs on an origin other than the recorder's
  `Settings → Web editor URL`)
- 404

## Threat model notes

- **Other websites in the browser:** they can't read anything. The origin
  isn't allowed (403, no CORS headers), they don't have the token, and a
  DNS-rebinding hostname fails the Host check.
- **Other local processes** running as the same user could also read the
  recordings folder directly, so the bridge doesn't widen their access. A
  process can still only fetch the one granted project, and only with the
  token.
- **Token exposure:** the token lives in memory and in the browser URL
  fragment for the hand-off. It's never logged: the diagnostics log redacts
  64-hex strings and `token=` values.
- **Scope:** no write endpoints and no directory listings. The bridge exposes
  only files the manifest lists.
