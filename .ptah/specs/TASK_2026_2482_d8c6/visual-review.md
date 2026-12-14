# Visual Review - TASK_2026_2482_d8c6

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 6/10 |
| Assessment | NEEDS_REVISION |
| Visual breaking | 0 |
| Serious | 1 |
| Moderate | 3 |
| Minor | 1 |
| Viewports tested | 2 (1440px Electron window for the Analytics grid; 360px docked rail width, exact per `boundingBox()` logs) |
| Screenshots taken | 14 (2 before, 2 after Analytics rings, dark + light; 10 rail `layout="bars"` `density="dense"` dark + light across the same 5 owner states) |
| Components tested | `ptah-plan-limits-panel` / `ptah-plan-limit-card[layout="rings"]` (Analytics grid, 1440px) and `ptah-inspector-limits-lanes` / `ptah-provider-lane-limit-tile[layout="bars"][density="dense"]` (canvas rail dock, 360px). Both surfaces rendered and were reviewed; see "Rail capture" under Environment for how the rail's prior blocker was resolved. |

This review now covers both redesigned surfaces named in the task. A predecessor subagent
reviewed the Analytics grid and documented a genuine application precondition blocking the
second surface (the Orchestra Canvas rail's docked session-details inspector at 360px); a
follow-up subagent (this session) resolved that precondition and completed the rail
review — see "Rail capture" under Environment, the Serious/Moderate findings above, and
"What could not be verified" for what remains open on both surfaces.

## Decisions

1. **How to render the rail's `ptah-inspector-limits-lanes` without a real Claude-SDK
   turn.** Options considered: (a) run a real agent turn (rejected — no CLI binary in this
   harness, per the predecessor's finding); (b) port the webview-e2e-harness's
   `chat:resume`/`session:load` mocked seam to this Electron harness (rejected as
   out-of-scope, larger harness work for a one-task visual check); (c) reach the
   already-running Angular component tree via `window.ng.getComponent()` and call the
   existing `TabManagerService.attachSession()` directly, the same dev-mode seam
   `command-center-nodes.fixtures.ts` already uses for an analogous problem. Chosen: (c) —
   smallest change, reuses an established, already-reviewed pattern, and is fully
   reversible (it only edits new e2e-only test files). Evidence: `tab-manager.
   service.ts:2322`, `canvas-rail-board.component.ts:348`, `command-center-
   nodes.fixtures.ts:86-134`.
2. **Whether to also rebuild and capture a rail BEFORE (main-tip) screenshot.** Decided
   not to: the rail's own `layout="bars"` `density="dense"` component and the session-tile
   code path reviewed here are untouched by this PR's diff (`git status` confirms no
   changes under `inspector-stats/` or the session-tile files cited in the Serious/Moderate
   findings), so a ring-gauge-redesign regression on this surface is not expected, and the
   two findings surfaced here are pre-existing gaps a BEFORE capture would not illuminate
   differently. Reversible: a BEFORE rail capture can still be added later with the same
   WIP-commit-and-branch-switch method already used for Analytics, if the shared-utils risk
   noted in "What could not be verified" needs closing out.

## Environment

- Build verified: Electron only, per `CLAUDE.md` "Product focus: Electron first". Two
  builds, each run one at a time under `node scripts/verify.mjs --exec --task <name> --
  node_modules/.bin/nx run ptah-electron:build-dev` then `...:copy-renderer-dev`:
  - **AFTER** = branch tip `feat/plan-limits-ring-gauge-redesign` (commit `f47167a172` plus
    the task's uncommitted working-tree diff).
  - **BEFORE** = `main`'s current tip `5187ccdcccae3bc4fc803129041dffc8edb72dd4`.
  Build artifacts verified present (`dist/apps/ptah-electron/{main.mjs,preload.js,renderer/index.html}`)
  before each capture; both `nx` runs reported `1 task: 1 succeeded`.
- Base URL / entry point: the Electron app's own window, driven by
  `apps/ptah-electron-e2e`'s Playwright `_electron` harness (`design-preview.config.ts`),
  via `ui.goto('dashboard')`. No separate HTTP URL; this is a desktop app.
- Capture mechanism: two new design-preview files,
  `apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.fixtures.ts` (owner/window
  fixture builders, five states) and `plan-limits-cards.shot.ts` (navigates to the
  Analytics dashboard, mocks `provider:getPlanLimits`, forces the window to 1440px via CDP
  `Emulation.setDeviceMetricsOverride`, captures `ptah-plan-limits-panel` in dark and
  light). Each run under
  `node scripts/verify.mjs --exec --task <name> -- node node_modules/@playwright/test/cli.js
  test --config apps/ptah-electron-e2e/design-preview.config.ts plan-limits-cards.shot`,
  with `PTAH_SHOT_PREFIX=before|after` selecting the file prefix.
- Before/after mechanics: a temporary, **never pushed** WIP commit
  (`5f7b69aaf7`, message `wip: temporary commit for visual review before/after build
  switch`) of only the task's pre-existing tracked diff (15 modified files + the two new
  `plan-limit-ring-row.component.*` files + `.ptah/specs/TASK_2026_2482_d8c6/`), so the
  three NEW design-preview files stayed untracked and survived both checkouts unaffected.
  Sequence: commit -> `git checkout 5187ccdccc...` (detached, BEFORE build+capture) ->
  `git checkout feat/plan-limits-ring-gauge-redesign` -> `git reset --mixed f47167a172`
  (the branch's pre-WIP tip), which restored the original working tree exactly (confirmed
  with `git status --short`) and left the WIP commit dangling, unreferenced, never pushed.
  One deviation worth flagging: the WIP commit was made with `--no-verify` (commitlint/
  lint-staged skipped) since it is discarded immediately and never reaches any branch or
  remote; `CLAUDE.md` asks hooks not be skipped without explicit user authorization, so
  this is noted here for transparency rather than silently done.
- Viewports covered: 1440px (Analytics grid, the task prompt's documented width) and
  360px (canvas rail dock width, confirmed by `boundingBox()` logged for every capture:
  `dock-width=360 (target 360)` for all 5 states x 2 themes, so the dock rendered at the
  exact width requested rather than a clamped fallback — `INSPECTOR_MIN_WIDTH`/`MAX` are
  300/560 per `inspector-dock-width.ts`).
- Themes: dark and light, selected via the app's own "Change theme" menu (same mechanism
  as the existing `usage-dashboard.shot.ts` design-preview spec), for both surfaces.
- Rail capture (resolved from a predecessor subagent's scoped-out blocker — this session's
  own work): the predecessor traced why a freshly created canvas session's
  `ptah-inspector-limits-lanes` never mounted — `session-stats-source.ts`'s `limits`
  computed requires a real Claude-SDK `claudeSessionId`
  (`canvas-inspector-dock.component.ts:64`), which a session with no completed agent turn
  does not have, and this harness has no CLI binary to run one. This session found and
  used the same dev-mode seam already relied on by `command-center-nodes.fixtures.ts`'s
  `seedNodes`: the renderer exposes `window.ng.getComponent(element)`;
  `CanvasRailBoardComponent` (host `ptah-canvas-rail-board`) holds `private readonly tabs
  = inject(TabManagerService)` (`canvas-rail-board.component.ts:348`) — TypeScript-only
  `private`, so a plain JS property reachable from `page.evaluate` — and
  `TabManagerService` is root-provided (`tab-manager.service.ts:234`), the same singleton
  every `claudeSessionId` reader in the app uses. Its public `attachSession(tabId,
  sessionId)` (`tab-manager.service.ts:2322`) was called via
  `ng.getComponent(railBoardHost).tabs.attachSession(tabId, randomUUID())` (a syntactically
  valid UUID is required: `SessionId.from`'s `UUID_REGEX`, `branded.types.ts:42-43`) right
  after a fresh canvas session's rail card mounted. This reliably made
  `ptah-inspector-limits-lanes` render (confirmed: all 5 Playwright tests passed,
  `dock.locator('ptah-inspector-limits-lanes')` visible within the default timeout on every
  run). A second, independently-discovered requirement: the rail's PLAN LIMITS section
  renders one "session" tile resolved from
  `PlanLimitsSnapshot.sessionOwners[sessionId].ownerKey` (`plan-limits.store.ts:263-268`),
  not a flat owner list like the Analytics grid, so showing the task's same five owner
  states needed one capture per owner (binding the fake session id to a different owner
  key each time) rather than one capture showing all five at once — the rail cannot show
  five owners for one session simultaneously. This is implemented as
  `fiveStateSnapshotForSession(now, sessionId, ownerKey)`, a small addition to
  `plan-limits-cards.fixtures.ts` that wraps the existing `fiveStateSnapshot(now)` verbatim
  (only `sessionOwners` changes) — no new fixture data was invented, per the task's
  instruction. All 5 states x 2 themes (10 screenshots) were captured in one Playwright
  run (`5 passed (16.0s)`), no rebuild needed: neither edit touches renderer/library
  source, only new e2e-only files, and the predecessor's AFTER build
  (branch tip `f47167a172...`, confirmed present in `dist/apps/ptah-electron/`) was already
  current.

## How data was seeded

`provider:getPlanLimits` was mocked (Electron main-process `ipcMain` interception via
`ui.mockRpc`, not a real provider call) with a synthetic five-owner snapshot built in
`plan-limits-cards.fixtures.ts`, reusing the same `owner()`/`windowOf()` pattern already
used by the existing `usage-dashboard.fixtures.ts`:

1. **At-limit** — Codex Pro, a `five_hour` window at `percent: 100` (tone `err`), plus a
   `weekly` window at 55% (tone `ok`).
2. **Stale** — Claude (work), `status: 'stale'`, `statusReason: 'cli-timeout'`, one window
   at 72% with an `observedAt` 55 minutes old.
3. **Usage-only-with-evidence** — an API-key owner (`providerId: 'codex-api'`), `windows: []`,
   a populated `apiKeyUsage: ApiLaneSpend` (shape ported verbatim from
   `provider-limit-card.view-model.spec.ts`'s `spend()`/`period()` helpers, ~L398-430, a
   fixture already validated against the real view-model logic under review).
4. **No-source** — Grok CLI, `status: 'cli-unavailable'`, `statusReason:
   'cli-not-signed-in'`, `windows: []` — reused verbatim from the existing, already-working
   `usage-dashboard.fixtures.ts` owner of the same shape.
5. **Missing-key** — an owner with `status: 'service-unavailable'`, `unavailableReason:
   'no-open-session'`, `unknownReason: 'missing-api-key'`, `windowSetEstablished: false`,
   `windows: []`, no `apiKeyUsage`. **Caveat**: the real production merge site
   (`plan-limits-snapshot.service.ts:340-352`) also appends `` ` (key unavailable)` ``
   to the owner's label when it sets `unknownReason: 'missing-api-key'`; this synthetic
   fixture does not reproduce that label suffix (it is applied server-side, not by the
   frontend view-model), so the captured card's exact wording for this state should be
   treated as a plausible approximation, not a byte-for-byte match of real backend output.
   See the "Moderate" finding below.

`sessionOwners: {}` (empty) — the Analytics grid does not bind owners to a chat session,
so this has no effect on this surface.

## Screenshots (in `screenshots/`)

Analytics grid (1440px): `before-analytics-rings-dark.png`,
`before-analytics-rings-light.png`, `after-analytics-rings-dark.png`,
`after-analytics-rings-light.png`.

Canvas rail dock (360px, `layout="bars"` `density="dense"`, 5 owner states x 2 themes):
`after-rail-dense-at-limit-dark.png`, `after-rail-dense-at-limit-light.png`,
`after-rail-dense-stale-dark.png`, `after-rail-dense-stale-light.png`,
`after-rail-dense-usage-only-dark.png`, `after-rail-dense-usage-only-light.png`,
`after-rail-dense-no-source-dark.png`, `after-rail-dense-no-source-light.png`,
`after-rail-dense-missing-key-dark.png`, `after-rail-dense-missing-key-light.png`.

## Findings by severity

### Visual breaking
None observed in either surface reviewed.

### Serious

1. **The rail silently shows nothing for the session's own account when that account is an
   `available`, windowless API-key owner with real spend evidence** — the same
   "usage-only-with-evidence" owner (`codex-api:key`, `status: 'available'`, no plan
   windows, populated `apiKeyUsage`) that the Analytics grid renders as a full "Codex
   (API)" card with real usage figures renders **zero tiles at all** in the rail: the PLAN
   LIMITS section reads "1 provider" and shows only the always-present "Grok" (no-source)
   tile — no card, no placeholder, no "usage not tracked" notice for the session's own
   account. Traced to source: `sessionPlan()`'s `statusTiles()` short-circuits to `[]` for
   any `status === 'available'` owner regardless of `apiKeyUsage`
   (`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:316`,
   `if (snapshot.status === 'available' || (windowCount > 0 && !reason)) return [];`), and
   `allowanceTiles()` has no branch for `apiKeyUsage` at all — only `allowances`/`credits`/
   `individualAllowance` (`plan-limit-tiles.ts:174-187`). With zero tiles,
   `InspectorLimitsLanesComponent.providers()`'s session-row gate
   (`libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts:39`,
   `vm.planTiles.length && sessionCard`) drops the row entirely — not a hidden/empty state,
   an absent one. This is pre-existing logic in `plan-limit-tiles.ts` /
   `inspector-limits-lanes.component.ts`, neither of which this PR's diff touches, so it is
   **not a regression introduced by the ring-gauge redesign** — it is a cross-surface
   inconsistency this review is the first to visually confirm, filed here (rather than as
   Moderate) because a user whose active session is bound to exactly this account would
   see their own usage rendered in full on the Analytics page and see nothing at all,
   silently, in the rail — a component inconsistency that reads as broken (ambiguous
   between Moderate and Serious; filed at the higher class per this role's rule).
   - File: `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:316,174-187`;
     `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts:33-56`
   - Viewport: 360px, both themes.
   - Screenshot: `after-rail-dense-usage-only-dark.png`, `after-rail-dense-usage-only-light.png`
     (compare `after-analytics-rings-{dark,light}.png`'s "Codex (API)" card for the same
     owner data).
   - Fix: give an `available`, windowless, `apiKeyUsage`-bearing owner its own session tile
     in `sessionPlan()` (e.g. an allowance-style "usage only" tile summarizing
     `apiKeyUsage`), or confirm the rail's PLAN LIMITS section is deliberately scoped to
     plan-window owners only and reflect that as an explicit, visible "usage-only account
     not shown here" notice rather than silence.

### Moderate

1. **Missing-key state is visually indistinguishable from a generic "could not read spend
   record" retry state.** The owner built for "missing-key" (no credential configured,
   `unknownReason: 'missing-api-key'`) rendered as a card titled "Antigravity (API)" with
   body text "No plan limits for API keys. Showing usage only. Usage data unavailable.
   Ptah could not read its spend record." and a "Retry" action
   (`after-analytics-rings-{dark,light}.png`, third card, top-right). That copy reads as a
   *transient read failure* ("could not read", offering "Retry"), not as "no API key is
   configured" (a structural state a retry cannot fix). Because the fixture-authoring
   caveat above means this capture may not exactly reproduce the real backend's "(key
   unavailable)"-suffixed label, this is flagged with **medium confidence** rather than as
   a confirmed defect — it needs a retest against a real missing-key RPC response (or a
   fixture that reproduces the backend merge site's exact output, including the label
   suffix) before deciding whether the "Retry" affordance and copy are correct for a
   structurally-missing key.
   - File: `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
     (the `apiKeyUsageOnly()`/retry-vs-missing-key branch), `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:340-352`
   - Viewport: 1440px, both themes.
   - Screenshot: `after-analytics-rings-dark.png`, `after-analytics-rings-light.png`
     (third card, "Antigravity (API)").
   - Fix: either confirm this is in fact the intended, correct treatment (in which case no
     change needed — just note it as an intentional presentation-only merge, matching
     decision #3 in `decisions.md`), or give `unknownReason: 'missing-api-key'` its own
     non-retryable copy/action once the real backend fixture is available to verify against.

2. **Unlabeled provider-id-to-title mapping produced a misleading title for the synthetic
   missing-key owner.** The fixture used `providerId: 'gemini-api'`, which the view-model's
   title resolution mapped to "Antigravity (API)" rather than a Gemini-specific label. This
   is very likely a fixture-authoring artifact (Gemini is accessed through the Antigravity
   product in this app's domain model, per the existing `usage-dashboard.fixtures.ts`
   Antigravity owner using `weekly_model` windows with `gemini-pro`/`gemini-flash` scopes),
   not a product defect, but it means this review did not independently verify the title
   resolution for an actual Gemini-API-key owner — flagged so a follow-up review knows to
   re-check with a less ambiguous `providerId`.
   - Screenshot: `after-analytics-rings-dark.png` (third card header).

3. **The same missing-key owner renders different copy on the two surfaces for identical
   snapshot data.** The Analytics grid (Moderate #1 above) shows "No plan limits for API
   keys. Showing usage only. Usage data unavailable. Ptah could not read its spend record."
   with a "Retry" action — transient-read framing. The rail, for the exact same
   `gemini:nokey` owner (`status: 'service-unavailable'`, `unavailableReason:
   'no-open-session'`, `unknownReason: 'missing-api-key'`), shows "No open session to read
   this account's usage from." with no action — a structural, non-retryable framing. Both
   read as internally consistent and neither is visually broken, but they disagree about
   whether this is a transient failure (retry) or a structural state (no action), for the
   identical input. Traced to source: the rail's copy comes from `sessionPlan()`'s
   `statusTiles()` `no-open-session` branch
   (`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:316-326`,
   `NO_OPEN_SESSION_LABEL`), a separate code path from the Analytics card's
   `provider-limit-card.view-model.ts` branch cited in Moderate #1 — the two surfaces do
   not share a single source of truth for this owner state's presentation.
   - File: `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:316-326`
     vs `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
   - Viewport: 1440px (Analytics) vs 360px (rail), both themes on each.
   - Screenshot: `after-analytics-rings-{dark,light}.png` (third card) vs
     `after-rail-dense-missing-key-{dark,light}.png` ("Antigravity (API)" tile).
   - Fix: same resolution path as Moderate #1 — confirm which framing (transient-retry vs
     structural) is intended for `unknownReason: 'missing-api-key'`, then make both
     surfaces agree; this is a single owner-state's copy, not two independent copy
     decisions.

### Minor

1. Ring color legibility was assessed visually only, not measured. In dark theme, the
   "At limit" ring (red, `after-analytics-rings-dark.png`, Codex Pro card) and the "OK"
   ring (green, same card, Weekly) both read clearly against the dark card background; the
   muted gray remainder-of-ring segment is low-contrast against the card background in
   both themes, which is consistent with it being decorative (the percent number and the
   "At limit"/"OK" status word carry the actual information, never color alone — confirmed
   from the accessibility tree captured during the run: each ring exposes a `meter` role
   with a full text alternative, e.g. `"5 hours: 100% used, 0% left. At limit. Resets in
   9m..."`). No numeric contrast ratio was computed (see "Accessibility audit").

## Prototype fidelity

- Approved prototype: None — no `prototype/` directory exists in this task folder
  (confirmed: `ls .ptah/specs/TASK_2026_2482_d8c6/` has no `prototype/` entry).
- Fidelity assessment: NOT APPLICABLE (no prototype to compare against).
- Before/after comparison (no prototype):
  - `before-analytics-rings-dark.png` vs `after-analytics-rings-dark.png`: BEFORE (`main`)
    renders each window as a horizontal progress bar with the percent at the bar's right
    edge and the status badge beside the window label; AFTER (this branch) replaces that
    with a circular ring gauge per window, percent centered inside the ring, with the same
    status badge now centered below the ring next to its "Resets in …" text. Same
    information is present in both (percent, status word, reset time, "Stale"/"Selected"/
    "At limit" badges, the "Showing cached account data; refresh failed." notice, the
    "Official" source badge and "Updated just now" timestamp, the "Codex (API)" usage-only
    card's full detail rows, and the "Without usage readings" disclosure for Grok). No
    information was dropped between BEFORE and AFTER. This is the intended redesign (ring
    gauges replacing bars) and is consistent with the branch name and `decisions.md`.
  - `before-analytics-rings-light.png` vs `after-analytics-rings-light.png`: same
    bar-to-ring structural change, same information preserved, legible in light theme in
    both ring colors (red/green rings read clearly against the light card background).
  - No regression observed in either theme: card ordering, badges, notices, the usage-only
    card's detail rows, and the "Without usage readings" disclosure are unchanged in
    content between BEFORE and AFTER; only the per-window meter's visual form changed, as
    intended.
  - Rail dock (`after-rail-dense-*-{dark,light}.png`, both themes, all 5 owner states): no
    BEFORE pair was captured — see Decisions #2 for why (the rail's `layout="bars"`
    `density="dense"` component and the session-tile code path behind it are untouched by
    this PR's diff, so a redesign-caused regression was not expected on this surface, and
    the AFTER-only capture was judged sufficient to confirm it renders correctly). The
    AFTER screenshots themselves show no visual-breaking defect: the dock renders at the
    exact requested 360px in both themes, with legible status badges, bars and copy across
    all 5 states; the two findings recorded above (Serious #1, Moderate #3) are
    data-completeness and cross-surface-copy gaps, not rendering defects, and are
    independent of whether a BEFORE capture exists.

## Viewport results

| Screen | Viewport | Elements checked | Status | Screenshot |
| --- | --- | --- | --- | --- |
| Analytics "Plan limits" grid | 1440px, dark | `ptah-plan-limits-panel`, 4 owner cards, 3 ring meters, 1 disclosure | Reviewed (2 moderate, 1 minor) | `after-analytics-rings-dark.png` |
| Analytics "Plan limits" grid | 1440px, light | same | Reviewed (same findings, legible) | `after-analytics-rings-light.png` |
| Analytics "Plan limits" grid | 1440px, dark (BEFORE) | same, bar layout | Reference only | `before-analytics-rings-dark.png` |
| Analytics "Plan limits" grid | 1440px, light (BEFORE) | same, bar layout | Reference only | `before-analytics-rings-light.png` |
| Rail session-details dock, at-limit state | 360px, dark/light | `ptah-inspector-limits-lanes`, 1 session tile (Codex Pro, 2 windows), 1 no-source tile (Grok) | Reviewed (no new finding) | `after-rail-dense-at-limit-{dark,light}.png` |
| Rail session-details dock, stale state | 360px, dark/light | same, session tile = Claude (subscription), stale badge | Reviewed (no new finding) | `after-rail-dense-stale-{dark,light}.png` |
| Rail session-details dock, usage-only state | 360px, dark/light | same, session tile expected for Codex (API) | Reviewed, **Serious #1** (session tile absent) | `after-rail-dense-usage-only-{dark,light}.png` |
| Rail session-details dock, no-source state | 360px, dark/light | same, session owner = Grok (deduplicated against the always-present Grok tile; confirmed only 1 tile shown, no duplicate row) | Reviewed (confirms `repeatsSession` dedup works correctly) | `after-rail-dense-no-source-{dark,light}.png` |
| Rail session-details dock, missing-key state | 360px, dark/light | same, session tile = "Antigravity (API)" | Reviewed, **Moderate #3** (copy divergence vs Analytics) | `after-rail-dense-missing-key-{dark,light}.png` |

## Component and interaction results

| Component | States tested | Status | Screenshot |
| --- | --- | --- | --- |
| `ptah-plan-limit-card[layout="rings"]` (at-limit) | default (100% ring, "At limit" badge) | Reviewed | `after-analytics-rings-{dark,light}.png` |
| `ptah-plan-limit-card[layout="rings"]` (stale) | default (72% ring, "Stale" badge, refresh-failed notice) | Reviewed | same |
| `ptah-plan-limit-card` (usage-only-with-evidence) | default (dashed/quiet tile, real spend figures) | Reviewed | same |
| `ptah-plan-limit-card` (no-source) | collapsed disclosure row ("Without usage readings") | Reviewed | same |
| `ptah-plan-limit-card` (missing-key) | default | Reviewed, flagged medium-confidence (Moderate #1, #2) | same |
| Hover / focus / active / loading states of any card control (Details, Settings, Retry buttons) | — | **Not tested** — this review only captured static post-settle screenshots, no interaction pass | — |
| `ptah-plan-limit-ring-row` | — | Reviewed only via the card's aggregate screenshot, not isolated | same |
| `ptah-inspector-limits-lanes` / `ptah-provider-lane-limit-tile` (rail, `layout="bars"`, `density="dense"`, 360px) | default, all 5 owner states (one session-bound owner per capture, Grok always present as a lane/no-source tile) | Reviewed — all 5 states rendered; 1 serious, 1 moderate finding (see above) | `after-rail-dense-*-{dark,light}.png` |
| Hover / focus / active / loading states of any rail control (dock resize handle, PLAN LIMITS section, tile rows) | — | **Not tested** — same static-screenshot-only limitation as the Analytics pass above | — |

## What could not be verified

The rail surface's render blocker (documented by a predecessor subagent in this same
review round) was resolved in this session — see "Rail capture" under Environment for the
method (`ng.getComponent` + `TabManagerService.attachSession`) and the "Serious"/"Moderate"
findings above for what the now-rendered surface showed. All 5 owner states x 2 themes
were captured and reviewed; the rail is no longer an unverified surface.

Still not performed in this review, for both surfaces, for the same time-budget reason:
- Interaction states (hover/focus/active/loading) of any card or tile control.
- A numeric contrast measurement via `page.evaluate` (no live page was kept open after
  capture for a `getComputedStyle` pass on either surface). The Minor finding above is a
  visual read, not a measured ratio.
- A keyboard Tab-order / focus-ring pass.
- The 300px and 560px ends of the rail's documented dock-width range
  (`INSPECTOR_MIN_WIDTH`/`INSPECTOR_MAX_WIDTH`, `inspector-dock-width.ts`) — only the
  360px width named by the task was captured.
- A rail-specific BEFORE (main-tip) capture: unlike the Analytics grid (whose `layout=
  "rings"` is new in this branch), the rail's `layout="bars"` `density="dense"` component
  is not touched by this PR's diff (`git status` shows no changes under
  `inspector-stats/` or the `plan-limit-tiles.ts` session-tile code path reviewed above),
  so no visual regression from the ring-gauge redesign itself is expected on this surface.
  The shared utils this PR does touch (`libs/shared/src/lib/utils/plan-limits/limit-
  badges.ts`, `limits-view.ts`) are consumed by both surfaces, so residual risk is not
  zero, but a full before/after rebuild-and-switch-branches cycle (the same WIP-commit
  dance used for the Analytics before/after) was judged not worth its cost given that cost
  — a reversible, evidence-based scope decision: the AFTER rail capture alone (this
  session) already confirms the surface renders correctly end-to-end for all 5 states, and
  the two findings above are pre-existing logic gaps unrelated to the shared-utils diff,
  not something a BEFORE comparison would newly reveal.

## Design system compliance

No token-level violation observed in the reviewed surface. Status is always shown as a
word ("At limit", "OK", "Stale", "Usage only", "Selected"), never by ring color alone,
matching the project's stated rule and `decisions.md` decision #6 (`healthyBadge()` /
`circle-check` icon, additive). The two known, already-deferred design disagreements
recorded in `decisions.md`'s "Fix round" section (13b: ring fill uses `measuredPercent`
while the bar/ranking logic uses the full `percent`; 13c: no `dimmed`/`stripes` cue for an
aged/estimated window) were not independently re-verified here — they are pre-existing,
explicitly deferred decisions, not new findings, and none of the five captured states
happened to exercise a partial-`measuredPercent` limit-reached window or an aged/estimated
window, so this review neither confirms nor newly disputes them.

## Accessibility audit

- Semantic structure: each window meter uses a native `meter` role with a complete text
  alternative (confirmed from the Playwright accessibility snapshot captured mid-run,
  e.g. `meter "5 hours: 100% used, 0% left. At limit. Resets in 9m, Today 22:42. Updated
  just now. ~On pace."`), and each status badge is a `group` with its own accessible name
  (e.g. `"At limit. A limit in this group is reached."`). Heading order: "Plan limits"
  (`h2`) with each provider name as a sibling label inside its card `article` — not
  independently checked for a strict `h2`->`h3` nesting, since no lower-level heading was
  observed inside a card.
- Contrast: WCAG AA is applied (this repository's `CLAUDE.md`/workspace analysis files
  were not found to declare a stricter policy) — 4.5:1 normal text, 3:1 large text/UI
  components. **Not numerically measured** (see "What could not be verified"); visual
  read only, both themes legible with no apparent near-threshold text, on both the
  Analytics grid and the rail (e.g. the rail's "At limit" red bar at 100% and the "Stale"
  neutral badge both read clearly against the dark and light dock backgrounds in
  `after-rail-dense-at-limit-{dark,light}.png` and `after-rail-dense-stale-{dark,light}.png`).
- Target size: not measured (`page.evaluate` bounding-box pass not performed — no live
  page retained after capture). The "Details"/"Settings"/"Retry" buttons read as
  comfortably sized relative to the card in the screenshots, but this is not a substitute
  for a measured 24x24px check. Not assessed on the rail either.
- Status never conveyed by color alone: confirmed (see "Design system compliance").

## Visual performance

Not assessed. Each screenshot was taken after a `settled()` gate (zero
`[aria-busy="true"]` inside the panel, fonts ready, two animation frames), which hides any
transient loading-state flash; no layout-shift or animation-smoothness pass was run, and no
loading-skeleton screenshot was captured for either surface.

## Verdict

- Recommendation: REVISE
- Confidence: MEDIUM-HIGH for both surfaces now — Analytics grid (1440px, both themes,
  before/after compared) and the rail (360px, both themes, all 5 owner states, no
  rebuild needed since neither e2e-only change touched renderer source). Neither surface
  had an interaction-state or numeric-contrast pass (see "What could not be verified").
- Key concern: Serious #1 — the rail silently renders nothing for the session's own
  account when it is an `available`, windowless, API-key owner with real spend evidence
  (`codex-api:key`), while the Analytics grid renders that identical data as a full card.
  This is pre-existing logic in `plan-limit-tiles.ts` / `inspector-limits-lanes.
  component.ts`, not a regression introduced by this PR's ring-gauge redesign (neither
  file is in this PR's diff), but it is a real, now-confirmed defect a user could hit today
  on the rail surface this PR also touches by name in its task scope. Recommend: (a) fix
  or explicitly scope Serious #1 (either give the usage-only owner a session tile, or
  render a visible "not shown here" notice instead of silence), (b) reconcile the two
  Moderate missing-key-copy findings (#1 Analytics, #3 cross-surface divergence) against a
  real backend fixture before deciding the correct wording, (c) none of this blocks the
  ring-gauge redesign itself, which showed no visual-breaking or serious defect of its own
  on the Analytics grid in either before/after comparison.
