# Code Style Review — `TASK_2026_2466_f5f4` (Phase B)

VERDICT: REVISE (5 findings)

## Summary

| Metric          | Value                                |
| --------------- | ------------------------------------ |
| Overall score   | 6/10                                 |
| Assessment      | NEEDS_REVISION                       |
| Blocking issues | 0                                    |
| Serious issues  | 3                                    |
| Minor issues    | 2                                    |
| Files reviewed  | 27 (diff vs `origin/feat/remote-browser-access`) |

Scope examined: full content of every changed file (not only changed hunks), the sibling
`remote-capability-registry.ts` it is built on, `eslint.config.mjs` boundary/size rules, and a
scoped `npx eslint` run on the eight production `.ts` files touched (0 errors, 4 pre-existing
warnings unrelated to this diff — two `no-non-null-assertion` and one `max-lines` warning already
present in `electron-layout.service.ts` before this change, one `no-empty-function` warning in
`vscode.service.ts` on an unrelated pre-existing constructor branch). `ptah_get_diagnostics`
could not complete a type-check of these files (exceeded its 1024 MB memory limit); the scoped
`eslint` run is the verification evidence used instead, consistent with this repository's
memory-safety rules against wide checks.

## Five style questions

### 1. What breaks in six months?

The browser-fallback method set now lives in three independent places that must be hand-kept in
sync with nothing that fails if they drift: `REMOTE_METHOD_POLICIES`'s `browser(...)` entries in
`libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts:56-60`, the literal
`BROWSER_FALLBACK_METHODS` set in `libs/frontend/core/src/lib/services/vscode.service.ts:6-12`,
and the same five strings again in
`libs/frontend/core/src/lib/services/vscode.service.spec.ts:313-319`. The frontend set is only a
fallback used when `remoteCapabilities` is absent or `incomplete` (see
`vscode.service.ts:219-224`), so a sixth method added to the backend `browser(...)` list later
will silently keep working *while the server is reachable* and only misbehave in the
already-degraded path — the one case hardest to notice and test.

### 2. What would a new team member misread?

A new contributor adding a sixth remote-aware action would see four different existing shapes
for "hide this when remote" in the same PR and have no way to tell which one is the convention:
a named `computed` wrapper that mirrors the service getter 1:1
(`autopilot-popover.component.ts:209`), a differently named `computed` that answers the UI
question directly (`permission-request-card.component.ts:209`), and two inline boolean
expressions embedded straight in an array-spread condition with no binding at all
(`compact-session-callout.component.ts:152`, `chat-attention-source.service.ts:201`). All four
implement exactly the same rule (`!vscode.isRemoteClient`) for the same "Always allow" action.

### 3. What does this cost to maintain?

Two components — `display-window.component.ts:215-223` and
`command-rail-display.component.ts:507-515` — carry an identical seven-line
`isRemoteClient && !isAvailableRemotely(...) → window.open(...)` fallback block, including the
same comment. A future change to the fallback's window-open flags or to the check order has two
call sites to find and no compiler or lint signal if one is missed.

### 4. Where is this inconsistent with the rest of the repository?

`REMOTE_METHOD_POLICIES` is declared `as const satisfies Record<RpcMethodName, RemoteMethodPolicy>`
(`remote-capability-registry.ts:636`) specifically so the compiler enforces that every RPC method
is classified. `BROWSER_FALLBACK_METHODS` reintroduces the exact set of methods that one
compiler-checked structure already owns, as an untyped `Set<string>` with no link back to it —
the kind of hand-duplicated list the `satisfies` constraint on the registry exists to avoid
elsewhere in this same policy area.

### 5. What would you have done differently, and why is that better rather than merely other?

Export the five browser-fallback method names from `remote-capability-registry.ts` (or derive
them from it) and import that into `vscode.service.ts`, instead of re-listing them. That removes
one of the three copies and leaves the compiler able to flag a registry change that the frontend
set did not track. For the "hide when remote" sites, standardize on the named-`computed` form used
in `permission-request-card.component.ts` (clearest at the call site) across all four, rather than
mixing bound signals and inline expressions within the same PR.

## Blocking issues

None found.

## Serious issues

### Browser-fallback method list duplicated across three files with no shared source

- File: `libs/frontend/core/src/lib/services/vscode.service.ts:6-12` (module constant
  `BROWSER_FALLBACK_METHODS`), compare `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts:56-60`
  (the five `browser(...)` policy entries) and `libs/frontend/core/src/lib/services/vscode.service.spec.ts:313-319`
  (the same five strings hardcoded a third time to test the fallback).
- Problem: the same five RPC method names are written out by hand in three independent places —
  one backend policy table, one frontend fallback constant, and one frontend test — with nothing
  that fails loudly if they diverge. The backend table is the one piece in this diff that is
  compiler-checked (`satisfies Record<RpcMethodName, RemoteMethodPolicy>`); the frontend copies
  are not connected to it at all.
- Tradeoff: as written, adding or removing a browser-fallback method on the backend has no visible
  effect on the frontend's degraded-mode behavior until someone remembers to update the other two
  lists by hand.
- Recommendation: derive `BROWSER_FALLBACK_METHODS` from the backend registry (e.g. export the
  method-name list, or the `via: 'browser'` filter, from `remote-capability-registry.ts` for the
  frontend to import), or generate it at build time, instead of re-typing it in `vscode.service.ts`.

### Identical `openExternal` remote-fallback block duplicated verbatim across two components

- File: `libs/frontend/chat/src/lib/components/templates/display-window/display-window.component.ts:215-223`
  and `libs/frontend/command-center/src/lib/components/command-rail-display.component.ts:507-515`.
- Problem: both methods carry the same guard
  (`this.vscode.isRemoteClient && !this.vscode.isAvailableRemotely('artifacts:openLink')`), the
  same `window.open(url, '_blank', 'noopener,noreferrer')` fallback, and the same doc comment
  ("Open locally when the remote host cannot handle the link."), copy-pasted rather than shared.
- Tradeoff: a change to the open-link fallback (e.g. adding `noreferrer` variants, telemetry, or a
  different host check) needs two synchronized edits with no single place that owns the rule.
- Recommendation: factor the guard-and-fallback into one helper (a method on `VSCodeService`, e.g.
  `openLinkOrFallback(url)`, or a small shared function both components call) so the policy for
  "how to open an external link when remote" exists once.

### Four different structural shapes for the same "hide when remote" rule, introduced in the same batch

- File: `libs/frontend/chat-ui/src/lib/molecules/chat-input/autopilot-popover.component.ts:209`
  (`protected readonly isRemoteClient = computed(() => this.vscode.isRemoteClient);`),
  `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:209`
  (`protected readonly alwaysAllowAvailable = computed(() => !this.vscode.isRemoteClient);`),
  `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-session-callout.component.ts:152`
  (inline `&& !this.vscode.isRemoteClient` inside an array-spread ternary), and
  `libs/frontend/chat/src/lib/services/chat-attention-source.service.ts:201`
  (inline `!this.vscode.isRemoteClient` inside the same kind of array-spread ternary).
- Problem: there was no pre-existing convention for wrapping `vscode.isRemoteClient` in a
  `computed` before this diff (confirmed by searching the whole `libs/frontend` tree) — this PR
  introduces two different binding styles and two inline uses for the exact same rule
  ("Always allow" is unavailable when remote) across four sibling files it touches in the same
  batch.
- Tradeoff: a reviewer or future contributor cannot tell from the diff which of the four shapes is
  "the" pattern for this check, which invites a fifth shape next time rather than consolidation.
- Recommendation: pick one shape — the named `computed` in `permission-request-card.component.ts`
  reads best at the call site — and use it in all four places, or push the "always-allow hidden on
  remote" decision into a single helper both the service and the components call.

## Minor issues

- `libs/frontend/core/src/lib/services/vscode.service.ts:214-216` — the public `remoteCapabilities`
  getter has no consumer in this diff besides its own `isAvailableRemotely` method
  (`vscode.service.ts:221`) and its own spec (`vscode.service.spec.ts:281`). Confirmed via a
  repo-wide search of `libs/frontend` for `remoteCapabilities` (3 matches, all in this file or its
  spec). If no other surface needs the raw snapshot yet, the field read in `isAvailableRemotely`
  could stay private; if a future consumer is anticipated, that is still speculative exposure.
- `libs/frontend/core/src/lib/services/electron-layout.service.ts:390-405` — the new
  `addFolderFromRecent` method adds 24 lines to a file this repository's own `max-lines` rule
  already flagged as over its 700-line warn threshold before this change (721 lines counted
  pre-diff via `eslint --stdin` against the base revision; 743 after). The rule is deliberately
  kept at `warn` per `eslint.config.mjs:523-534`, so this is not a gate failure, but the PR grows
  an already-flagged file rather than placing the recent-workspace fallback in a narrower
  collaborator.

## File-by-file

### `libs/shared/src/lib/types/rpc/rpc-remote-access.types.ts`

Score 9/10 — 0B, 0S, 0M. Clean, minimal `RemoteCapabilitySnapshot` interface that reuses
`RpcMethodName` and the existing `BrowserFallback`-shaped literal union rather than introducing a
new one; matches the file's existing style of plain readonly interfaces.

### `libs/backend/remote-access/src/lib/policy/remote-capability-snapshot.ts` (+ spec)

Score 8/10 — 0B, 0S, 0M. A small, single-purpose builder that memoizes one frozen snapshot and is
driven entirely by the existing `REMOTE_METHOD_POLICIES`/`REMOTE_PERMISSION_CEILING` exports,
so it cannot drift from the registry it reads (the drift risk lives on the frontend side — see
Serious issue above). The spec iterates every registry entry and asserts the inverse too
(`unavailable.size === 0` after deleting matched entries), which is a stronger test than a
fixed-list assertion would be.

### `libs/backend/remote-access/src/lib/ws/frames.ts`, `ws-host.ts` (+ spec)

Score 9/10 — 0B, 0S, 0M. `capabilities` is added to `AuthOkFrame` and populated from
`buildRemoteCapabilitySnapshot()` at the same call site as the rest of `auth:ok`'s payload; the
spec change (`ws-host.spec.ts:162-169`) asserts the full snapshot by equality rather than just
shape, matching the file's existing `toMatchObject`/`toStrictEqual` mix.

### `apps/ptah-electron/src/assets/remote-access/bridge.js` (+ spec)

Score 8/10 — 0B, 0S, 0M. `validateCapabilities` is the file's first extracted validator function
(every other `buildConfig` field is validated inline), but the nested-array shape genuinely
justifies a named helper rather than a long inline conditional, and its one comment explains a
real, non-obvious design choice (why the fallback is not simply an empty `unavailable` list)
rather than restating the code. Untyped by design, consistent with the rest of the file.

### `libs/frontend/core/src/lib/services/vscode.service.ts` (+ spec)

Score 6/10 — 0B, 2S, 1M. `isAvailableRemotely` reads naturally beside `isRemoteClient`/`isElectron`
and the method itself is sound (desktop always returns true; remote falls back to the hardcoded
set only when the snapshot is missing/incomplete). The `BROWSER_FALLBACK_METHODS` duplication and
the unused-outside-itself `remoteCapabilities` getter are the two issues above.

### `libs/frontend/core/src/lib/services/electron-layout.service.ts` (+ spec)

Score 7/10 — 0B, 0S, 1M. `addFolderFromRecent` follows the existing `addFolder` success-path
shape (push into `_workspaceFolders`, compute `newIndex`, `switchWorkspace`) closely enough to
read as the same family of code, and the new spec's `beforeEach`/`afterEach` shared-assertion
structure matches this file's existing `describe` blocks. The one issue is the file-size warning
above.

### `libs/frontend/chat-ui` components (`autopilot-popover`, `permission-request-card`,
`compact-session-callout`) and `libs/frontend/chat/.../chat-attention-source.service.ts`

Score 6/10 — 0B, 1S (shared with the "four shapes" finding above), 0M. Each individual site is
locally fine — correct guard, correct label change, consistent test additions in each spec's
existing `describe`/`it` style (e.g. `permission-request-card.component.spec.ts` adds cases to an
existing describe block rather than a new top-level one). The issue is cross-file, not per-file.

### `libs/frontend/chat/.../display-window.component.ts`, `libs/frontend/command-center/.../command-rail-display.component.ts`

Score 6/10 — 0B, 1S (the duplicated `openExternal` block above), 0M. Both replace a stale comment
("the host allowlist decides") with an accurate one and both specs
(`display-window.component.spec.ts`, `command-rail-display.component.spec.ts`) add cases that
match each file's existing mocking conventions for `rpc.call`/`vscode`.

### `libs/frontend/chat/.../remote-access-section.component.html` / `.css`

Score 8/10 — 0B, 0S, 0M. The Preview badge's CSS-drawn glyph reuses the same
`ptah-remote-access-setting .ra-glyph[data-ink=...]` scoping convention already established in
this file for the other status glyphs; the `::before`/`::after` dot-and-stem construction is new
to this file but is ordinary CSS-icon technique, not a framework or architecture concern. Not
reviewed for exact visual output (no visual check was run — this change has no renderer template
or component logic, only a static glyph swap, so it falls outside this review's style scope
rather than being waived).

### `libs/frontend/chat-ui/.../artifact-viewer.component.spec.ts`

Score 9/10 — 0B, 0S, 0M. One added `it` asserting the iframe's `sandbox` attribute, in the same
style as the surrounding tests in the same `describe` block.

## Pattern compliance

| Repository rule or nearby convention | Status | Evidence |
| --- | --- | --- |
| `@nx/enforce-module-boundaries` respected, no new `eslint-disable` of it | PASS | Scoped `npx eslint` run on all 8 changed production `.ts` files: 0 errors. |
| Cross-lib imports via `@ptah-extension/<lib>` barrel, no deep relative path into another lib's `src/` | PASS | All new imports use `@ptah-extension/shared` / `@ptah-extension/core`; no `../../../libs/...` paths introduced. |
| Runtime-agnostic libs depend on ports/tokens, not adapters | NOT_APPLICABLE | No new port or adapter touched in this diff. |
| No new `vscode-core` leak into an agnostic lib | PASS | No file in this diff imports from `vscode-core`. |
| `REMOTE_METHOD_POLICIES` stays the single compiler-checked source for per-method remote policy | FAIL | `vscode.service.ts:6-12` re-lists the same 5 methods as an unchecked `Set<string>`. |
| No new `as any` / `@ts-ignore` / unchecked assertion on a public API | PASS | Only type assertions added are `Object.keys(...) as RpcMethodName[]` (sound, since `REMOTE_METHOD_POLICIES` is `satisfies Record<RpcMethodName, ...>`) and test-only casts. |
| New comments explain WHY, not WHAT | PASS | Spot-checked `bridge.js:452`, `display-window.component.ts:214`, `command-rail-display.component.ts:506` — all state a non-obvious reason, none restate the following line. |
| Test files extend the existing `describe`/`it` structure of the file they're added to | PASS | Checked `vscode.service.spec.ts`, `electron-layout.service.spec.ts`, `bridge.spec.ts`, `permission-request-card.component.spec.ts` — new cases sit inside or beside existing `describe` blocks using the same mock/assertion style. |
| `max-lines` (700, warn) | FAIL (pre-existing, worsened) | `electron-layout.service.ts` was already over (721) before this diff; now 743. |

## Maintenance debt

- Introduced: one new backend policy-derived snapshot builder (clean, single source of truth);
  one new frontend fallback constant and getter with no compiler link back to the registry it
  mirrors; one duplicated remote-link-fallback method body; four inconsistent variants of the
  same "hide when remote" check.
- Retired: a stale, inaccurate comment on `openExternal` in two files ("the host allowlist
  decides") replaced with an accurate one.
- Net: slightly negative. The backend half of this change is a clean, single-source addition; the
  frontend half re-derives information the backend already owns in three places and settles the
  same UI rule four different ways in files edited together in this batch — exactly the kind of
  drift-prone duplication this review is meant to catch before it compounds.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH
- Key concern: the browser-fallback method set has three independent, hand-synchronized copies
  (one compiler-checked, two not), and the "hide when remote" rule is implemented four different
  ways across files touched in this same PR — both are maintainability risks this review is
  explicitly scoped to flag, independent of whether they cause a behavioral bug today.
- What a 10/10 version would do differently: export the browser-fallback method set (or a
  function to compute it) from `remote-capability-registry.ts` for `vscode.service.ts` to import
  instead of re-listing it; factor the `openExternal` remote-fallback guard into one shared helper
  used by both `display-window.component.ts` and `command-rail-display.component.ts`; and settle
  on one shape (the named `computed`) for "is this action unavailable because remote" across all
  four sites that need it.
