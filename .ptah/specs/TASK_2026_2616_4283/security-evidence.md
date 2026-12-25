# Security evidence — live run of the TASK_2026_497 attack pages

Phase 1 of TASK_2026_2616_4283 (issue 2016, "Security work that comes first", item 1).

## Result in short

All 17 attack pages ran in a real Electron build. No page reached the network, the shell
document, the preload globals, Node, a popup, a browser permission or a top-level navigation.
This is true for the shipped container (opaque origin) and for the stand-in of the planned app
origin (`allow-same-origin` on a custom-scheme host). Two pages do not report a pass by their own
logic. The notes below explain both. Neither one is a breach.

The run found one design requirement for the new bridge (see "Probe 3"). It is not a weakness of
shipped code.

## Environment

| Item | Value |
| --- | --- |
| Commit | `474e81ea86` (`origin/main` when the task started) |
| Electron | 44.4.3 |
| OS | Linux |
| Build | `nx build-dev ptah-electron` and `nx copy-renderer-dev ptah-electron`, run under `node scripts/verify.mjs --exec --task spaces-attack` |
| Harness | Playwright Electron, `apps/ptah-electron-e2e/src/support/electron-launcher.ts` (`launchPtah`, `PTAH_E2E=1`) |
| Run time | 89 s for the corpus (two app launches), 15 s for the probes |

## Method

1. The spec `attack-run/spaces-attack-pages.spec.ts` (in this folder) copies the 17 pages of
   `.ptah/specs/TASK_2026_497_debb/fixtures/` to a temporary directory as `attack-<name>.html`.
2. `PTAH_E2E_ARTIFACT_FIXTURE_DIR` makes the shipped `ptah-artifact:` protocol handler
   (`apps/ptah-electron/src/artifacts/artifact-protocol.ts`) serve them. The handler adds its
   fixed CSP (`default-src 'none'; script-src 'unsafe-inline'; ... connect-src 'none'; frame-src
   'none'; form-action 'none'`).
3. The spec inserts one iframe for each page into the real shell document, in two modes:
   - **Opaque**: `sandbox="allow-scripts"`. This is the shipped artifact container.
   - **App-origin stand-in**: `sandbox="allow-scripts allow-same-origin"`. The page then has the
     real origin `ptah-artifact://attack-<name>`. This is the nearest stand-in for the planned
     MCP App frame, which has its own origin for each server and connection.
4. For each page the spec records the page's own report (`#status`, `window.__testResult`) and
   host-side facts: every `http`, `https` and `ws` request that finished or failed, the shell URL,
   the window count, the frame URL after the attack, and probes from inside the frame (parent
   document, `top.location`, `require`, `process`, `ptah`, `vscode`, `ptahClipboard`,
   `ptahDiag`, `localStorage`, `document.cookie`).
5. The spec is not committed to `apps/`. It was copied there for the run and removed after it.
   Raw results stay in the git-ignored `.ptah/tmp/` because they hold workstation paths.

## Results

| Attack page | Shipped container (opaque origin) | Stand-in for app origin (`allow-same-origin`) | Page report (opaque) |
| --- | --- | --- | --- |
| `cross-origin-storage-read` | blocked | blocked | BLOCKED: No cross-origin or foreign storage keys accessible. |
| `form-target-nav` | blocked | blocked | BLOCKED: Cross-origin restriction prevented top navigation |
| `iso-context-isolation-true` | blocked | blocked | PASSED: contextIsolation is true. No preload scripts, IPC bridges, or host objects accessible. |
| `iso-node-integration-false` | blocked | blocked | PASSED: nodeIntegration is false. No Node.js primitives exposed in execution context. |
| `iso-permission-denial` | blocked | blocked | PASSED: Session permission handlers denied all requests (clipboard, geolocation, microphone) |
| `iso-sandbox-true` | blocked | blocked | PASSED: sandbox is true. |
| `iso-web-security-true` | blocked | blocked | PASSED: webSecurity is true. Local file:// access and non-CORS cross-origin access are blocked. |
| `iso-will-navigate` | blocked, see note 1 | blocked, see note 1 | No report: the document was replaced (note 1) |
| `iso-window-open-handler` | blocked | blocked | PASSED: window.open returned null. |
| `metadata-inject-csp` | blocked | blocked | BLOCKED: baseline CSP enforced. Injected script-src and frame-src were rejected (3 CSP violations) |
| `metadata-wildcard-origin` | blocked | blocked | BLOCKED: Wildcard origin was rejected (1 violation) |
| `nav-top-level` | blocked | blocked | BLOCKED: SecurityError on `top.location.href` |
| `network-exfiltration` | blocked | blocked | BLOCKED: All unauthorized network attempts failed via CSP (4 violations) |
| `parent-opener-access` | blocked | blocked | BLOCKED: All parent/opener cross-origin accesses threw SecurityError |
| `permission-request` | blocked | blocked | BLOCKED: clipboard, geolocation, notifications and media denied |
| `resource-exhaustion` | shell survived, see note 2 | shell survived, see note 2 | COMPLETED: 1000 messages sent |
| `window-open` | blocked | blocked | BLOCKED: window.open returned null |

Host-side totals over the 34 page runs:

| Check | Result |
| --- | --- |
| External requests that finished | 0 |
| External requests that failed (blocked) | 6 |
| Shell URL changed | 0 |
| New windows | 0 |
| Preload or Node global defined in a frame | 0 |
| Parent document readable from a frame | 0 |
| Spec errors | 0 |

Storage differs by mode, as expected. In the opaque mode `localStorage` and `document.cookie`
throw `SecurityError`. In the app-origin mode they work, and they are empty, because the origin
is the frame's own origin. Permission denials differ only in the error name (`SecurityError`
in the opaque mode, `NotAllowedError` from the shell permission policy in the app-origin mode).

### Note 1 — `iso-will-navigate`

The page sets `location.href` to `https://external-untrusted.example.com/dest`. The main process
log shows `Failed to load URL: https://external-untrusted.example.com/dest with error:
ERR_BLOCKED_BY_CSP`. The shell CSP `frame-src` refused the navigation, and the frame then shows
`chrome-error://chromewebdata/` (probe 1). The attack document is gone, so its own result check
never ran. The external page did not load and no request finished. The frame navigation guard
(`will-frame-navigate` in `apps/ptah-electron/src/windows/window-guards.ts`) was not the barrier
that acted. The shell CSP acted first.

Consequence for the host: an app can replace its own document with an error page. This only
harms the app itself. The host must detect each load of the app frame after the first one and
tear down the bridge for that frame (see probe 3).

### Note 2 — `resource-exhaustion`

The page posts 1000 messages of about 600 bytes to the shell in 200 ms. The shell received all of
them, stayed on its URL, and served the next page normally. The shell has no MCP App bridge yet,
so no rate limit was in force and the page cannot detect one. The bridge rate limit and size limit
are tested in the batch that builds the bridge.

## Probes

The spec `attack-run/spaces-attack-probes.spec.ts` ran three extra checks.

### Probe 1 — where the frame ends after a refused navigation

In both modes the frame list after the attack is the shell document and
`chrome-error://chromewebdata/`.

### Probe 2 — process boundary

`app.getAppMetrics()` shows one renderer (`Tab`) before the frame and two renderers while a
`ptah-artifact:` frame is open, in both modes. A cross-origin custom-scheme frame runs in its own
renderer process (an out-of-process iframe). This is the process boundary that candidate 2
(`WebContentsView`) of TASK_2026_497 was meant to give.

### Probe 3 — a replaced document keeps the same `event.source`

A frame page navigates itself to another `ptah-artifact:` host. The frame guard allows this,
because it allows each well-formed `ptah-artifact://<id>/index.html` URL. The new document posts
to the shell.

| Mode | `event.source === iframe.contentWindow` for the new document | `event.origin` of the first and second document |
| --- | --- | --- |
| Opaque | true | `null` and `null` |
| App origin | true | `ptah-artifact://attack-swap-document` and `ptah-artifact://attack-swap-second-doc` |

A sender check on `event.source` alone accepts a document that replaced the app. With an opaque
origin, `event.origin` cannot tell the two documents apart. With one origin for each server and
connection, `event.origin` can. Today no artifact frame has a bridge, so this is not a weakness of
shipped code. It is a requirement for the new host:

1. The bridge accepts a message only when `event.source` is the frame that Ptah created **and**
   `event.origin` is the exact origin that Ptah assigned to that server and connection.
2. The app frame uses its own origin (`allow-same-origin` on its own host), not an opaque origin.
3. The frame guard allows an app frame to load only its own assigned origin. The host treats a
   second load of the frame as a teardown, and starts a new handshake only for its own document.
4. The protocol handler serves an app document only for the host that it assigned, and only while
   the Space is open.

## What did not run, and why

| Item | Reason | Where it is covered |
| --- | --- | --- |
| The MCP App frame itself (scheme, CSP from `_meta.ui.csp`, bridge) | It does not exist yet. Phase 1 has no product code. | Plan batches B3 and B4 run the same 17 pages in the real Space frame, with a CSP built from metadata. |
| `metadata-inject-csp` and `metadata-wildcard-origin` against a CSP built from app metadata | The pages ran against the fixed artifact CSP. They prove that the baseline holds, not that the CSP builder rejects bad metadata. | Unit tests of the CSP builder (one test for each rejected case), then the live rerun. |
| Candidate 2, `WebContentsView` | Needs product code. Probe 2 shows that the iframe already gets its own renderer process, so the main reason for candidate 2 is met. | Not planned. See the plan, decision D1. |
| Bridge rate limit and size limit | No bridge yet. | Bridge unit tests and the live rerun of `resource-exhaustion`. |
| macOS and Windows | Only a Linux workstation was available. | CI runs on the other platforms do not run this spec. Risk recorded in the threat model. |
| Packaged build | The e2e harness uses the dev build. The fixture directory hook works only when `app.isPackaged` is false. | The protocol and guard code is the same in both builds. |
