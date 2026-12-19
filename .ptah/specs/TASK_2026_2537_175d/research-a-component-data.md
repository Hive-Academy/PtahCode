# Electron chat stats sidebar and plan limits

**The existing inspector model already computes ten-segment fills.** The ring template reads `percent`, while each cell also carries `filledSegments`, `label`, `flagGlyph`, `tooltip` and `ariaLabel` (D:43–73, P:30–57,215–249). The section legend explicitly says “Dials” (L:67–68).

## Evidence key

Paths are worktree-relative except A5. A letter followed by line numbers cites the file below.

- A5 = `/home/abdo/projects/PtahCode/.ptah/tmp/intern-replay-2026-12-19/a5`. H = A5/prototypes/parts-v4/06-limits.html, C = A5/prototypes/parts-v4/03-css-new.html, J = A5/prototypes/sample-data.v2.json, M = A5/data-model.md.
- F = `libs/frontend`, S = `libs/shared/src/lib`, B = `libs/backend/rpc-handlers/src/lib`.
- I = F/chat/src/lib/components/organisms/session-inspector/session-inspector.component (append .ts or .html).
- L = F/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts.
- Under `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/` use D = inspector-limits-dials.component.ts, P = inspector-limit-presentation.ts, V = stats-limit-view-model.ts, T = plan-limit-tiles.ts, E = stats-tile-expansion.state.ts.
- Q = S/types/plan-limit.types.ts, W = S/utils/plan-limits/window-state.ts, R = S/types/rpc/rpc-providers.types.ts.
- U = F/chat/src/lib/services/session-stats/session-stats-source.ts, K = F/core/src/lib/services/plan-limits.store.ts.

## Renderer and component contract

1. `apps/ptah-extension-webview/src/app/app.html:54–59` selects the Electron shell. It hosts the app shell, which mounts the injected canvas (F/chat/src/lib/components/templates/electron-shell.component.ts:544, app-shell.component.ts:243–244, app-shell.component.html:337–338, apps/ptah-extension-webview/src/app/app.config.ts:112,359).
2. F/canvas/src/lib/orchestra-canvas.component.ts:95 mounts the rail board. Under F/canvas/src/lib/canvas-rail/, canvas-rail-board.component.ts:313–318 binds `stats.inputs()` to the dock. canvas-inspector-dock.component.ts:62–67,125–133,193–198,239–243 selects the focused tab/session and binds stats to each inspector placement.
3. The sidebar is **SessionInspectorComponent** (`ptah-session-inspector`), with `stats = input<SessionStatsInputs | null>(null)` (I.ts:96,154,174). When `s?.limits` exists it passes limits and session ID to `ptah-inspector-limits-lanes` (I.html:155,222–228).
4. **InspectorLimitsLanesComponent** has inline template/styles, required `limits: StatsLimitViewModel` and optional `sessionId: string | null` default null. It owns the heading, count, legend, refresh notice and computed providers/cells (L:16–45,63–100).
5. **InspectorLimitsDialsComponent** (`ptah-inspector-limits-dials`) draws the SVG circles directly. TS, inline template and inline styles all live in `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-dials.component.ts` (D:16–25,56–63,191–192,303,425–430). Signal inputs are `providers = input.required<readonly InspectorLimitProvider[]>()` and `sessionId = input<string | null>(null)`. Neither component declares outputs (D:1–14,427–502, L:1–5,63–100).
6. Selector search found one production call for the dials (L:40) and one for the section (I.html:223). The shared UI imports are tooltip, usage rows and provider mark (D:2–6,19–23). The stats summary uses separate `ptah-plan-limit-tile` and `ptah-lane-usage-tile` controls (F/chat-ui/src/lib/molecules/session/session-stats-summary.component.html:447,477). A5/design-brief.md:32–34 names an older tile path.

### Interaction and exact names

- Native window, extra-meter and disclosure buttons share `aria-expanded` and click → `toggle(provider.id)`. No explicit key handlers on those buttons. Only disclosure sets `aria-controls`, with a stable per-instance panel ID. Angular `@if (open)` removes closed details. The prototype uses `hidden` (D:44–55,79–89,102–134,448–469, H:15,32). Details include all families, usage, owner lines and extra tiles (D:133–174).
- `StatsTileExpansionState` is injected optionally with local fallback, initially closed, keyed by session/host and provider ID (D:439–446,463–469,499–501, E:17–31,45–72).
- Window name is “{provider}, {optional group, }{label}, {N percent used or usage unknown}, {state words}”. Stand-in is “{provider}, no usage source, the count is unknown, not zero”. Meter is “{label}: {value}” (P:115–124,209,246–248,326, D:52,86).
- Name is provider label plus optional “ ({account})”. Disclosure says “Show every plan limit window of {name}, {N} in total”, “Show the plan limit detail of {name}” for zero real windows, or “Hide the plan limit detail of {name}” when open (D:106–119,476–496).
- Legend is “Dials show percent used per window. A dash means usage is unknown. n/a means no usage source. Select a provider for details.” (L:28–33,67–68).

## Data flow

- `injectSessionStatsSource` injects `PlanLimitsStore`. The computed `limits` needs a session ID and snapshot, calls `buildStatsLimitViewModel` with session owner, owners, runs, clock and error state, then supplies `limits` to stats inputs (U:183–185,249–268,288–305,317–325).
- `PlanLimitsStore.snapshot` exposes a read-only signal of `PlanLimitsSnapshot | null`. Pull uses `rpc.call('provider:getPlanLimits', request)`. Push validates and applies `MESSAGE_TYPES.PLAN_LIMITS_CHANGED` (`planLimits:changed`) (K:167–182,334–338,370–378, S/types/messages/message-constants.ts:201, B/handlers/plan-limits-broadcaster.ts:4–5,152).
- `ProviderGetPlanLimitsParams` has optional `providerId`, `sessionIds`, `ownerKeys`, `refresh`. `ProviderGetPlanLimitsResult = PlanLimitsSnapshot`. The handler validates parameters and calls `this.planLimits.snapshot(request)` (S/types/rpc.types.ts:1818–1821, R:266–277, B/handlers/provider-rpc.handlers.ts:325–333).
- `PlanLimitsSnapshot` has `generatedAt`, `owners`, `discoveryIncomplete?`, `sessionOwners` keyed by session ID with `PlanLimitSessionOwner.{ownerKey,modelScope}`. Each `PlanLimitOwnerSnapshot` carries `owner: QuotaOwnerRef`, `status`, `statusReason?`, `source?`, `windows: readonly PlanLimitWindow[]`, `ownerEvidence`, optional usage and cooldown (Q:152–159,247–274,291,306–323).
- `sessionPlan` calls `classifyLaneState`, which calls `classifyWindow`. `windowDetail` builds `PlanWindowDetailModel`. `inspectorPlanTiles` enriches `PlanLimitTileModel.window` with group and reset. `ProviderLaneLimitModel[]` becomes `InspectorLimitProvider[]` with grouped `InspectorLimitCell` values (T:108,565–595, S/utils/plan-limits/lane-state.ts:413, V:185–201,228–230,364–386, L:70–99, P:34–80,366–419).

## Prototype field map

| Prototype field and evidence | Live source or derivation | Evidence |
|---|---|---|
| Section label, provider count (H:3–6, J:13–14) | Literal PLAN LIMITS and `providers().length` after removing lane duplicates by tile IDs. Counts displayed rows. | L:22–27,82–93 |
| Refresh notice (J:15, absent from H:3–9) | `refreshFailed` → `refreshNotice`, separate status line | U:305, V:91,253,421–424, L:36–38 |
| Provider id, role, name, windows (J:17–24,51–58, H:9–15,38–47) | `session-provider` from session card/plan tiles, other rows from `providerLimits` with `id`, `label`, `windows`. Role inferred from origin. Multiple owners may share a row. | L:75–93, V:125–164,180–201 |
| Logo and fallback initial (H:12,166–167) | `provider.card.providerId` → `ptah-provider-mark`. “Z” derivable from label. Current default fallback is Bot. | P:400–404, D:118–119, F/ui/src/lib/native/provider-mark/provider-mark.component.ts:103–118 |
| Account discriminator (H:18,47) | `accountChip` or `accountId` from owner key suffix, usually rendered as #suffix when present. See missing facts below. | V:201,228,389–391, provider-limit-card-vm.ts:237 beside V, P:372–373 |
| Families, family heading, count/state tooltip (H:89–90,117–118, J:102–113, M:83–105) | Trimmed `PlanLimitWindow.group` → `detail.group` → `families[].group/cells` in first-seen order. Count and states derivable. Current tooltip explains family. `modelScope` exists upstream, with no scope fallback in `windowGroupOf`. | Q:92–99, V:356–362,382, P:331–359 |
| Window key, kind, full/short label (H:18–22,90–94, J:105–108) | `key: PlanWindowKey`, `kind: PlanWindowKind`, `label` → `windowKey`, `label`, `shortLabel`. Group may already prefix label. | Q:41–54,83–92, T:582–583, P:154–167,225–229 |
| Duration, inactive status, last reset (M:47–50,151–152) | `durationMins?`, `disabled?`, `lastResetAt?` on raw window. No dedicated cell fields. | Q:99–110, P:34–57 |
| Used %, amount/limit/unit, zero and unknown (H:22,143–146,172–177, M:45) | `used?: PlanLimitUsed` → `usedPercent` uses finite percent or amount/positive limit × 100. Passed reset clears displayed usage. `percent` nullable, `percentText` bare digits or empty. | Q:57–64,103, W:100–110, T:565–591, P:187–196,230–231 |
| Ten segments and fill (H:21,98–101,153, C:23–27,39) | `LEDGER_SEGMENTS = 10`. Reached fills all ten, otherwise null fills none, else floor of rounded display percent × 10/100. Prototype CSS makes unconfirmed segments hollow/dashed even with lit elements. | P:31,187–196,215–232 |
| State, color, glyph, accessible words (H:68–73,90–95,150–155, C:29–39) | `PlanWindowDetailModel.state: PlanWindowState` → visual `cell.state`, `flagGlyph`, words. ▲ and ■ supplied. Prototype ● derivable from not-confirmed, current glyph empty. | W:21–29, T:584, P:103–130,205–208,233 |
| Reset clock, countdown, unknown reset, confirmation note (H:25,47,97,105–108) | `resetsAt?`, exhaustion reset or next reset → `reset.short/full`, `resetFacts`, `note`. `lastResetAt` informs confirmation. | Q:107–111, V:369–384, T:617–623,661–685, W:268–278 |
| Reading and reset provenance (H:33–34,105–108, M:132–142) | `usedSource?`, `resetSource?`, `exhaustion.source` use `PlanLimitSource` including provider-api and provider-unofficial. `sourceChips` formats labels. Raw enum text available upstream. Owner `source` is `UsageSourceLabel`. | Q:33–38,70–77,104–111,261, T:594, S/utils/plan-limits/plan-limit-format.ts:226–245 |
| Refusal evidence/time (H:150,159) | Optional `exhaustion: OwnerLimitEvidence` has `observedAt`, `source`, optional `pattern`. Observation time is available upstream. See caveat below. | Q:67–80,111, W:135–166 |
| Disclosure, row tooltip/name, expanded detail (H:15–18,32–34,104–109) | Local expansion, `cell.tooltip` and `ariaLabel` assembled from provider, account, label, state, used text, unavailable reason, note, reset facts and source chips. Raw state/enum tokens require upstream detail. | D:48–54,102–145,463–496, P:236–248, T:581–595 |
| No five-hour reading, no-source row, reason, unknown count (H:47,172–180, J:191–194) | Inspect returned window keys and `windowSetEstablished` for completeness. Owner `status`, `statusReason`, `source` and card reason supply available diagnostics. No-source stand-in is synthetic. | Q:219–241,258–267,291, V:221–224, P:259–272,306–327,390–398 |

### Fields without a real source

**Count: 0 missing core bar fields, 2 unsupported literal tooltip facts** in the plan-limit contract. Static text, formatting and derivable values are excluded (H:18–23,150–155, P:215–249).

1. Human-readable account handle/email such as “abdo@work” (H:18,47,172). Owner key is hashed, label generic, and snapshot account contains plan type (Q:152–159,272, R:234, V:389–391).
2. “The provider refused the **last request** at 20:38” as an exact request event (H:150, J:180). Evidence records observation time, with no last-request identifier or request timestamp. The classifier can synthesize exhaustion from usage (Q:70–80, W:144–165). **UNCERTAIN** whether a particular observation coincides with a refusal.

**UNCERTAIN** whether an absent window means the account has no such allowance, or whether a CLI returned no reading for a particular empty row. Empty cells alone establish neither cause. Check `windowSetEstablished`, `source` and `statusReason` (H:47,172, Q:219–241,261–267,291, P:390–398).

## Current state and color

- **Near-limit threshold is 90%**, freshness 900,000 ms (15 minutes) (V:36–37,83–84, S/utils/plan-limits/evidence-precedence.ts:11–14). The reference’s 75% and Codex 78% warning (M:125–126, H:68) correspond to a separate usage-bar threshold (stats-tile.styles.ts:142,155 beside V).
- Priority is active exhaustion → passed reset → missing usage → estimate → stale/aged → qualifying unofficial model pool ≥90% → unconfirmed → normal threshold. Active evidence excludes estimated/expired evidence. Fresh available qualifying readings ≥100% can also yield reached under source and reset guards. Inspector rounds and caps non-reached display at 99% (W:64–84,135–184,246–278, P:187–196).
- Missing last reset yields “not confirmed” unless earlier branches apply or the provider supplies a future API reset or API zero with no reset. Known percentages still display. A dashed track marks numeric unconfirmed readings (W:268–278, T:621–623, D:59–68,339–345).
- `ok` → healthy/done, `near-limit` → warning/need, `limit-reached` → at-limit/err plus provider dot, `not-confirmed`, `aged`, `estimate-only` → unconfirmed/idle, both unknown states → muted/dash. Colors use `--state-ink-*` and `--dial-muted` (P:103–124, D:64–68,99–101,194,318–348,433–437).
- With no windows, usable usage or extra tiles replace gauges. Otherwise a muted dashed `n/a` cell has null key/percent, no caption and no filled arc. “No usage source” can come from owner status. “Limits not tracked” can be a provider message, notice or expanded owner line. Reasons render below the grid even when closed (V:128–147,221–224, provider-limit-card-vm.ts:228 beside V, P:259–272,306–327,380–411, D:59–72,79–96,161–163,180–190,342–345).

## Existing specs

- libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.spec.ts
- libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.spec.ts
- libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts
- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts
- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-tile-expansion.state.spec.ts
- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts
- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts
- libs/frontend/chat/src/lib/services/session-stats/session-stats-source.spec.ts
- libs/frontend/core/src/lib/services/plan-limits.store.spec.ts
- libs/frontend/webview-e2e-harness/src/lib/scenarios/plan-limits/plan-limits-visual.e2e.spec.ts
