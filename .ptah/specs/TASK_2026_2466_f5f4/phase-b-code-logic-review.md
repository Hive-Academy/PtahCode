VERDICT: REVISE (3 defects)

# Code Logic Review — `TASK_2026_2466_f5f4` (Phase B)

## Summary

| Metric              | Value                                |
| ------------------- | ------------------------------------ |
| Overall score       | 6/10                                  |
| Assessment          | NEEDS_REVISION                        |
| Blocking issues     | 0                                     |
| Serious issues      | 2                                     |
| Moderate issues     | 1                                     |
| Failure modes found | 3                                     |

Scope examined: the full diff `origin/feat/remote-browser-access..HEAD` (26 files, all
batches 14–16: capability snapshot build/transport, bridge validation, renderer capability
service, folder-add fallback, and the six chat-ui/chat/command-center consumers), plus the
Phase A base it calls into (`remote-capability-registry.ts`, `remote-redactions.ts`,
`artifact-rpc.handlers.ts`, `artifact.schemas.ts`, `recent-workspaces.service.ts`,
`electron-layout-persisted-state.ts`). I read every changed production file in full and
spot-checked 5 of the ~8 touched spec files in depth (`vscode.service.spec.ts`,
`electron-layout.service.spec.ts`, `bridge.spec.ts`, `command-rail-display.component.spec.ts`,
`display-window.component.spec.ts`) by tracing whether each new test actually exercises the
real production code path.

## Five logic questions

### 1. How does this fail silently?

- `isAvailableRemotely` (`vscode.service.ts:218-224`) is fail-closed against the **full**
  `unavailable` list when the snapshot validates, but fail-closed against only the 5
  hardcoded `BROWSER_FALLBACK_METHODS` (`vscode.service.ts:6-12`) when the snapshot is
  missing/`incomplete`. For any method outside that curated 5 — every `host-only` and
  `desktop-admin` method in `remote-capability-registry.ts` — a degraded snapshot makes
  `isAvailableRemotely(method)` return `true` with no indication anything was ever
  uncertain. See Serious Issue 1.
- The `window.open` remote fallback (`command-rail-display.component.ts:507-514`,
  `display-window.component.ts:215-222`) performs no protocol check of its own. If a
  future `openExternal` caller ever passes an unvalidated URL (the current two callers
  both pre-validate via `ArtifactOpenLinkMessageSchema`'s `http/https` refine, so there is
  no live path today), the link just opens — no error, no refusal, nothing visibly wrong.
  See Serious Issue 2.

### 2. What user action produces unexpected behaviour?

- On a remote browser, clicking "Add Folder" does not open any picker or list. It silently
  adds the most-recently-used recent workspace that is not already open and switches to it
  (`electron-layout.service.ts:390-405`). This matches an explicit design decision recorded
  in `batches.md:701-716` ("picks the first recent entry not already open" — the
  coordinating session's own call, not a lane deviation), so it is not a defect, but there
  is no toast/label telling the user which folder was added or why a dialog did not appear
  — see "What is missing" below.
- Clicking a link in a `displayWindow` or command-rail artifact panel from a remote client
  whose capability snapshot degraded (e.g. transient malformed `auth:ok` frame) opens the
  link in a new browser tab via `window.open` instead of going through the host, even
  though the user has no way to tell the two code paths apart from the UI.

### 3. What input data produces a wrong answer?

- A capability snapshot whose `unavailable[].method` names an `RpcMethodName` not present
  in `REMOTE_METHOD_POLICIES` (a hypothetical backend/typing bug) passes the bridge's loose
  structural validation (`typeof entry.method === 'string'`) and is carried through
  unchanged; `isAvailableRemotely` simply never matches it. Harmless today, but it shows the
  bridge validates *shape*, not *membership* — acceptable for a browser-side trust boundary
  that cannot know the registry, but worth noting as the reason Issue 1 exists on the
  renderer side instead.
- A degraded/incomplete snapshot plus a call to `isAvailableRemotely('workspace:removeFolder')`
  (or any other host-only method never explicitly tested) returns `true` — the wrong answer
  for "can this remote client reach this method." No current caller asks this question, but
  the function's public signature (`method: string`) invites it.

### 4. What happens when a dependency fails?

- `workspace:listRecent` rejecting or returning a non-success result inside
  `addFolderFromRecent` is correctly caught by the outer `addFolder()` try/catch and reported
  as `'failed'` (`electron-layout.service.ts:338-388`); both the rejected-promise and the
  non-success-result cases are exercised by real tests
  (`electron-layout.service.spec.ts:1719-1796`, verified against production code, not a
  mocked short-circuit).
- `artifacts:openLink` RPC failure/rejection on the *host-reachable* path still shows
  `showLinkError()` as before; this diff does not touch that branch.
- A malformed or missing `auth:ok.capabilities` field (dependency: the WS host) is handled
  defensively by `validateCapabilities` in `bridge.js:432-463`, with 12 distinct malformed
  shapes covered by `bridge.spec.ts:255-277` (missing, null, wrong type, array, wrong
  version, non-array `unavailable`, null entry, missing `method`, non-string `method`,
  wrong `permissionCeiling`, `alwaysAllow: true`, `alwaysAllow: 0`) — all correctly fall back
  to the exact restrictive `{ incomplete: true, permissionCeiling: 'auto-edit', alwaysAllow:
  false }` shape, never to `undefined` and never to a partially-trusted object. This is the
  one piece of this diff I can affirmatively clear: the validation is defensive and the
  fallback is unconditional.

### 5. What is missing that the requirements never mentioned?

- A mechanism (test or type-level) tying `BROWSER_FALLBACK_METHODS`
  (`vscode.service.ts:6-12`) to the registry's actual `browser()` entries
  (`remote-capability-registry.ts:56-60`), so the two lists cannot silently diverge.
- Any client-visible explanation of *why* "Add Folder" on a remote client behaves
  differently from the desktop native dialog (no toast, no label distinguishing "added from
  recents" vs. "picked by you").
- A test exercising the `window.open` fallback with anything other than a known-good
  `https://` URL (no `javascript:`, `data:`, or `http:`-vs-attacker-controlled-scheme case
  in either `command-rail-display.component.spec.ts` or `display-window.component.spec.ts`).

## Failure modes

### Fail-open capability check beyond the curated five methods

- Trigger: a developer adds a 6th `remote-fallback`/`via: 'browser'` entry to
  `REMOTE_METHOD_POLICIES` (or any other consumer calls `isAvailableRemotely` with a
  `host-only`/`desktop-admin` method name) while the client's capability snapshot is
  missing or `incomplete` (transient network issue during `auth:ok`, or a future bridge
  regression).
- Symptom: the UI element that should be disabled stays enabled; the user attempts an
  action the host will refuse. No error until the RPC round-trip comes back (if the
  consumer even checks the RPC result).
- Evidence: `libs/frontend/core/src/lib/services/vscode.service.ts:6-12,218-224` versus
  `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts:56-60`; no cross
  reference exists (`grep -rn "BROWSER_FALLBACK_METHODS"` returns only the one file).
- Current handling: none — the degraded branch is intentionally restrictive only for the 5
  names known at the time this code was written.
- Recommendation: either derive `BROWSER_FALLBACK_METHODS` from a shared constant exported
  by `@ptah-extension/shared` (single source of truth with the registry), or change the
  degraded-snapshot default to fail-closed for every method except a short allowlist of
  methods known safe without a snapshot (the inverse of today's logic), or add a unit test
  that fails the build if a `remote-fallback`/`via:'browser'` registry entry's method name
  is absent from `BROWSER_FALLBACK_METHODS`.

### `window.open` fallback has no client-side URL re-validation

- Trigger: any future `openExternal(url)` caller that does not already route `url` through
  `ArtifactOpenLinkMessageSchema`'s `http/https` refine (today's two callers both do, so
  this is latent, not live).
- Symptom: a non-`http(s)` URL (e.g. `javascript:`, `data:`, `file:`) would be handed
  directly to `window.open` on a remote client, with no refusal — the exact case
  `isSafeExternalUrl` (`artifact-rpc.handlers.ts:18-26`) exists to prevent on the host path.
- Evidence: `libs/frontend/command-center/src/lib/components/command-rail-display.component.ts:506-514`;
  `libs/frontend/chat/src/lib/components/templates/display-window/display-window.component.ts:213-222`;
  contrast with `libs/backend/rpc-handlers/src/lib/handlers/artifact-rpc.handlers.ts:79-94`.
  The class doc comment at `display-window.component.ts:29-38` still asserts "Links go
  through `artifacts:openLink` (the main-process allowlist), never `window.open`" — directly
  contradicted by the code 3-14 lines below it.
- Current handling: none in the new fallback; defense-in-depth from the host-side allowlist
  is unconditionally skipped on this path.
- Recommendation: call the same (or an equivalent client-side) `isSafeExternalUrl`-style
  protocol check immediately before `window.open`, and update the stale class comment.

### Capability snapshot is shallow-frozen on the browser side

- Trigger: any script with execution in the remote-client page (a future XSS elsewhere, a
  compromised dependency) after the capability snapshot has loaded.
- Symptom: `window.ptahConfig.remoteCapabilities.unavailable` (and its entries) can be
  mutated in place — e.g. emptied — making every previously-blocked method appear
  available, with no runtime error.
- Evidence: `apps/ptah-electron/src/assets/remote-access/bridge.js:434-465` —
  `Object.freeze` is applied only to the top-level `buildConfig(...)` return value; neither
  `validateCapabilities`'s return value nor its `unavailable` array/entries are frozen.
  Contrast with `libs/backend/remote-access/src/lib/policy/remote-capability-snapshot.ts:13-31`,
  which deep-freezes the equivalent host-side structure for exactly this reason.
- Current handling: none; relies entirely on no other page script ever running.
- Recommendation: deep-freeze (or structurally clone + freeze) the validated capabilities
  object and its `unavailable` array/entries before assigning them into
  `window.ptahConfig`, matching the backend convention.

## Blocking issues

None found.

## Serious issues

### 1. `isAvailableRemotely` is fail-open for any method outside the hardcoded 5 when the snapshot is degraded

- File: `libs/frontend/core/src/lib/services/vscode.service.ts:218-224`
- Scenario: snapshot missing or `incomplete` (network hiccup during pairing, or a future
  registry addition not mirrored here) + a consumer checks availability of a method not in
  `BROWSER_FALLBACK_METHODS` (any `host-only`/`desktop-admin` method, or the 6th
  browser-fallback method whenever one is added).
- Impact: the UI reports the action as available when the host will refuse it — exactly the
  failure mode this whole feature exists to prevent. Not exploitable today because the only
  two production callers (`artifacts:openLink`, `workspace:addFolder`) are both in the
  hardcoded set, but the function is public, generically named, and designed for reuse by
  future consumers who will reasonably assume it is a general-purpose, always-fail-closed
  gate.
- Fix: see Failure Modes above — tie the hardcoded set to the registry, or flip the default.

### 2. Remote `window.open` fallback bypasses the host's URL-protocol allowlist with no local backstop

- File: `libs/frontend/command-center/src/lib/components/command-rail-display.component.ts:506-514`;
  `libs/frontend/chat/src/lib/components/templates/display-window/display-window.component.ts:213-222`
- Scenario: any future caller of `openExternal` that has not already restricted `url` to
  `http(s)` (today's two emitters both do, via `ArtifactOpenLinkMessageSchema`), or any
  change that loosens that schema later.
- Impact: a `javascript:`/`data:`/`file:` URL would be opened directly by the browser
  instead of being refused the way `isSafeExternalUrl` refuses it on the host path — the
  class comment this code sits under explicitly, and now incorrectly, promises this cannot
  happen.
- Fix: re-validate the protocol immediately before `window.open`, and correct the stale
  `display-window.component.ts` doc comment.

## Moderate and minor issues

- Moderate: `apps/ptah-electron/src/assets/remote-access/bridge.js:434-465` —
  `remoteCapabilities` and its `unavailable` entries are not frozen, unlike the backend's
  deep-frozen equivalent; a page-script compromise (out of this feature's direct threat
  model, but cheap to close) could rewrite the snapshot in place.
- Minor: no test in `command-rail-display.component.spec.ts` or
  `display-window.component.spec.ts` exercises a non-`http(s)` URL through the new
  `window.open` fallback; both use `https://example.com` only.
- Minor: `electron-layout.service.ts:390-405`'s silent auto-pick of a recent workspace
  gives the user no feedback distinguishing it from a deliberate choice — acceptable per the
  recorded design decision, worth a follow-up toast/label.

## Data flow

1. `WsHost` builds the frozen `RemoteCapabilitySnapshot` once per process
   (`remote-capability-snapshot.ts:13-37`) from `REMOTE_METHOD_POLICIES`, and attaches it to
   every `auth:ok` frame (`ws-host.ts:134-137`) — OK, verified against
   `ws-host.spec.ts:88-101` which checks the live frame equals `buildRemoteCapabilitySnapshot()`.
2. The browser bridge receives the frame over the network and validates `capabilities`'
   shape before trusting it (`bridge.js:432-463`) — OK, 12 malformed-input cases covered,
   fallback is unconditional and matches the documented restrictive shape.
3. `buildConfig` freezes the *top-level* config object and assigns it to
   `window.ptahConfig` — gap: nested `remoteCapabilities` is not itself frozen (Moderate
   issue above).
4. Angular's `VSCodeService` reads `window.ptahConfig` once at `initialize()`
   (`vscode.service.ts:159-162`) into a signal; `remoteCapabilities` and `isAvailableRemotely`
   are thin getters over that signal — OK for the startup path; reconnect-time refresh of
   this signal is unchanged pre-existing (Phase A) behaviour, out of this diff's scope.
5. `isAvailableRemotely(method)` — OK for a valid snapshot (checks the full list); gap for a
   degraded snapshot and an unlisted method (Serious Issue 1).
6. Consumers (`electron-layout.service.ts`, `command-rail-display.component.ts`,
   `display-window.component.ts`, `autopilot-popover.component.ts`,
   `permission-request-card.component.ts`, `compact-session-callout.component.ts`,
   `chat-attention-source.service.ts`) gate their UI/behaviour on `isRemoteClient` directly
   (for "Always allow"/"yolo", which are not RPC-method-shaped) or on `isAvailableRemotely`
   (for `artifacts:openLink`/`workspace:addFolder`) — OK, each call site matches its
   method's actual registry policy today.
7. The `window.open` fallback and `addFolderFromRecent` execute without re-validating their
   inputs against the same checks the bypassed host path used to apply — gap (Serious Issue
   2 for the URL case; no equivalent gap found for the folder case, which is correctly
   filtered server-side by `RecentWorkspacesService.list()`'s existence check).

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Remote client told which host RPC methods it cannot reach | COMPLETE | Snapshot build/transport/validation all correct and tested |
| UI surfaces degrade instead of letting the user try a refused action | PARTIAL | True for the two wired call sites (`artifacts:openLink`, `workspace:addFolder`) and the two non-RPC gates (yolo, Always allow); the general-purpose `isAvailableRemotely` primitive is not safe for a third, not-yet-written call site in the degraded-snapshot case |
| Bridge validates frame input before trusting it | COMPLETE | Shape validation thorough; no deep-freeze of the accepted value |
| Browser-native fallback for `artifacts:openLink` | PARTIAL | Works for current callers; omits the protocol re-check the host path provides |
| Browser-native fallback for `workspace:addFolder` | COMPLETE | Matches the explicit, recorded design decision; correctly handles RPC failure/rejection |

Implicit requirements not addressed: synchronization between the renderer's hardcoded
browser-fallback method list and the backend registry; user-visible distinction between an
auto-picked recent workspace and a user-chosen one; deep immutability of the browser-side
capability snapshot, matching the backend's own convention for the same data.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Malformed/missing `auth:ok.capabilities` | YES | `validateCapabilities` falls back to the fixed restrictive shape | None — thoroughly tested |
| `isAvailableRemotely` for a listed method, valid snapshot | YES | Checked against full `unavailable` list | None |
| `isAvailableRemotely` for an unlisted, non-browser-fallback method, degraded snapshot | NO | Returns `true` unconditionally | Serious Issue 1 |
| `workspace:listRecent` rejects or returns non-success | YES | Outer try/catch returns `'failed'`, tested | None |
| All recent workspaces already open | YES | Returns `'cancelled'`, tested | None |
| Non-`http(s)` URL into the `window.open` fallback | NO | No protocol check before `window.open` | Serious Issue 2 |
| Page script mutating `remoteCapabilities` post-load | NO | Only the top-level config object is frozen | Moderate issue |
| Desktop client (not remote) | YES | `isAvailableRemotely` short-circuits `true`; `isRemoteClient`-gated UI stays unaffected | None |

## Verdict

- Recommendation: REVISE
- Confidence: HIGH
- Top risk: `isAvailableRemotely`'s degraded-snapshot branch is fail-open for every method
  outside five hardcoded names; nothing stops a future caller or a future registry change
  from silently relying on it for a host-only or desktop-admin method, which is precisely
  the "user tries an action the host will silently refuse" failure this feature exists to
  prevent.
- What a robust implementation would add: (1) a single source of truth (or an enforced
  equivalence test) between `BROWSER_FALLBACK_METHODS` and the registry's `browser()`
  entries, or a fail-closed default for unknown methods in the degraded branch; (2) a
  client-side protocol re-check before every `window.open` fallback, restoring the
  defense-in-depth the removed code path documented; (3) a deep-frozen (not just
  shallow-frozen) capability snapshot on the browser side, matching the backend's own
  convention for the same data structure.
