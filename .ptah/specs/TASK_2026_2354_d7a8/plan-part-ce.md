# Plan part CE - TASK_2026_2354_d7a8 (part CE-2: decision guard, badge, Batch 0 contracts)

Requirements: task-description.md R18-R20, R26-R29, R34, AC7, AC10, Scoring row "POST requests
while an Ollama model is not resident" (:100). decisions.md D16 and D24 (user-approved, R19 amended:
status probes may send `POST {}` with no `model`; no status POST names a model). Evidence from the predecessor handoff is reused
as Verified; new reads are cited inline. Paths are relative to the worktree
`D:/projects/PtahCode/.claude-worktrees/auto-lane-routing/`; `LR` = `libs/backend/lane-routing/src/lib`.

## Design

### E1. `DecisionGuard` (lib-owned singleton, `LR/decision-model/decision-guard.ts`)
- One instance per container: token `LANE_ROUTING_TOKENS.DECISION_GUARD =
  Symbol.for('LaneRoutingDecisionGuard')` (style Verified `LR/di/tokens.ts:4-14`), registered in
  `registerLaneRoutingServices` with `instanceCachingFactory` like DECISION_CALLER
  (Verified `LR/di/register.ts:70-92`). Both hosts (Electron, `cli-engine`) get it because both
  call that function (Assumption: confirm `libs/backend/cli-engine/src/lib/container.ts` calls
  `registerLaneRoutingServices`; add the token to `apps/ptah-electron/src/di/expected-resolvable.ts`).
- Applies only to `selection.kind === 'ollama'` and `'custom'`. `jev`, `ollama-cloud`,
  `structured`: `admit` returns `send` at once (no probe, no backoff; not Ollama model loads).
- State: `Map<GuardKey, GuardEntry>`, `GuardKey = normaliseBaseUrl(baseUrl) + '|' + model`
  where a tag-less model gets `:latest` (same rule as `labelMatches`, Verified
  `LR/decision-model/system-one.residency.ts:91-96`, private today; it becomes exported). Not `keyOf`
  (`LR/decision-model/decision-model.probe.ts:167-172`): it embeds the selection JSON, so an
  `ollama` and a `custom` selection of the same daemon and model would split the backoff (R34).
  Entry: `classification`, `backoffUntil: number | null` (monotonic), `loadInFlight: boolean`,
  `lastResident: boolean | null`. At most 32 entries; the oldest-touched entry is evicted.
  In-flight `/api/ps` probes are coalesced per key (one promise per key).
- Classification (R19, R34): `ollama` selection -> `ollama` always. `custom` starts
  `unclassified`. `GET {base}/api/ps` (timeout `SYSTEM_ONE_RESIDENCY_PROBE_TIMEOUT_MS` = 1000,
  Verified residency.ts:29) answers:
  - 2xx and `residentFromPsBody` != null (residency.ts:78-89) -> `ollama`, resident from body;
  - HTTP 404, or 2xx whose body is not a ps list -> `non-ollama` (sticky for the key);
  - any other HTTP status, transport failure or timeout -> classification unchanged,
    `resident = null`.
  Bearer header only when `target.apiKey` is set; the endpoint resolver already enforces R29
  (`keyTransportAllowed`, Verified `LR/decision-model/decision-endpoint.url.ts:133-137`,
  `decision-model.target.ts:274`). The guard adds no transport rule and weakens none.
- Decision function `admit(request)`, in this order:
  1. `loadInFlight` for the key -> `skip model-cold` ("load in flight"); no second load.
  2. `non-ollama`: `GET {base}/v1/models` (1000 ms). Any HTTP response -> `send` with
     `budgetMs = warmMs`; transport failure/timeout -> `skip unreachable`. No residency, no
     backoff, never cold (R28).
  3. Probe `/api/ps` (always, also during backoff: R27 "continue read-only probes").
     `resident === true` -> clear backoff, `send` with `warmMs`, `loads: false`.
  4. Backoff active (`now() < backoffUntil`) -> `skip backoff`.
  5. `resident === null` (ollama, or custom still unclassified) -> `skip unclassified` for an
     unclassified custom target, else `skip model-cold`; starts backoff (R26 null rule).
  6. `resident === false`: `loadBudget = selectRequestBudgetMs({ warmMs, coldMs, resident:
     false })` (residency.ts:55-64). `loadBudget < SYSTEM_ONE_LOAD_TIMEOUT_MS` (60_000,
     residency.ts:26) -> `skip model-cold`, start backoff (R26). The warm budget is the saved
     `decisionModelTimeoutMs` or the default (`target.timeoutMs`, `timeoutExplicit`; coldMs is
     set only when `!timeoutExplicit`, Verified `LR/pipeline/model-refine.ts:159-170`).
  7. Local only, by `isLoopbackBase(target.baseUrl)` (Verified `decision-endpoint.url.ts:123-125`),
     NOT `target.locality` (target.ts:314-317 marks a loopback cloud-tagged model remote; R28
     says loopback): `GET /api/tags`, find the entry by `labelMatches`, read `size`;
     `freeBytes = freeMemoryBytes()`. `size` missing/not a non-negative integer, `freeBytes`
     null, or `freeBytes < Math.ceil(size * 1.25)` -> `skip low-memory`, start backoff (R20).
     Non-loopback targets skip this step (memory unreadable; R26/R27 are the remote guards).
  8. Reserve atomically (steps 1-7 await, so two callers can both pass step 1). After the LAST
     await, one synchronous block with no `await` between check and set (step 1 stays as an
     early exit; `DecisionCaller` calls `settle` in a `finally`, so a reservation cannot leak):
     ```ts
     const entry = this.entryFor(key); // re-read: another admit may have changed it
     if (entry.loadInFlight) return skip('model-cold', 'load in flight');
     if (this.backoffActive(entry)) return skip('backoff', 'backoff started meanwhile');
     entry.loadInFlight = true;
     return { kind: 'send', ticket: { key, loads: true }, budgetMs: loadBudget };
     ```
- `settle(ticket, outcome)`: clears `loadInFlight`. `succeeded` -> clear backoff (R27 reset).
  `failed`/`aborted` with `ticket.loads` -> `backoffUntil = now() + DECISION_GUARD_BACKOFF_MS`.
  A failed warm request starts no backoff (no load happened).
- Backoff length `DECISION_GUARD_BACKOFF_MS = 300_000` (R27 "at least 5 minutes"). Clock seam
  `now` defaults to `performance.now()` (same default as `LR/decision-model/decision-caller.ts:203`).
- Free memory seam `freeMemoryBytes` defaults to `() => os.freemem()` from `node:os` (lib
  already imports `node:os`, Verified `LR/di/register.ts:10`). A throw or non-finite value -> null.
- Probe failures are logged at debug through `LaneRoutingLogger` with `loggableErrorName`
  (pattern Verified system-one.client.ts:271-276); a probe never throws out of `admit`.

### E2. How the five `DecisionCaller` instances call the guard
- `DecisionCallerDependencies` (Verified decision-caller.ts:22-31) gains
  `readonly guard?: DecisionGuard`, OPTIONAL during migration; `seams.guardFetch` is not added
  (the guard owns its fetch seam). Absent = pass-through: `dispatchFor` keeps today's path
  (no `admit`, client gets `defaults.coldTimeoutMs`), one warn per instance. CE-W7b makes it
  required and deletes that branch once every constructor, registration and spec passes one.
- Sites: `LR/di/register.ts:79` (resolve DECISION_GUARD; SkillRankingCallerService reuses this
  caller, register.ts:96); `ScopeCheckService` deps at register.ts:190 and `RouteDecideService`
  deps at register.ts:264 (both forward `deps` to `new DecisionCaller(deps)`:
  `LR/scope/scope-check.service.ts:83`, `LR/route-decide.service.ts:158`);
  `LR/child-session/child-setting-router.service.ts:39-43` and
  `LR/task-kind/decision-model-task-kind-classifier.ts:29` take `guard` in their deps; the
  classifier is built at register.ts:325-338 (no guard today). Assumption: the router is also
  built in `register.ts`; confirm with `ptah_lsp_references`, add its site to CE-W3 if not.
- `DecisionCaller.dispatchFor` (Verified decision-caller.ts:130-206) wraps every system-one
  `decide` in both paths: `admit` first with `warmMs` = the timeout it would send
  (non-budget: `defaults.timeoutMs`; budget path: `min(maxTimeoutMs, remainingMs())`) and
  `coldMs` = `defaults.coldTimeoutMs` (budget path: `undefined`, as today at :185). On `skip` it
  returns a `SystemOneCallFailure` without calling the factory. On `send` it builds the client
  with `timeoutMs: decision.budgetMs` (budget path: re-capped by `remainingMs()` after the
  probe) and `coldTimeoutMs: undefined`, so the client's own `/api/ps` probe
  (system-one.client.ts:253-279) never runs a second time; then `guard.settle(ticket, ...)`:
  `ok` -> `succeeded`, `cause === 'timeout'` -> `aborted`, else `failed`.
- Remove the gate's private residency probe `LR/route-decide.service.ts:443-469` and its
  `seams.residencyFetch`; the guard now covers local and remote daemons and custom targets.
  The `deadline` checks at :442 and :467 stay (the :467 one moves after the call is opened).
- Delete `openSystemOne` (`LR/pipeline/model-refine.ts:172-178`): it has no caller
  (Verified: only its declaration matches in `libs/`), and it would be a guard bypass.
- Skip transport: `SystemOneFailureCause` (system-one.client.ts:48-54) gains `'model-cold'`;
  `SystemOneCallFailure` (:61-72) gains `readonly skipped?: DecisionGuardSkipCause`.
  Mapping: `model-cold | unclassified | low-memory | backoff` -> `cause: 'model-cold'`;
  `unreachable` -> `cause: 'unreachable'`. Both already in `FALLBACK_CAUSES`
  (Verified `LR/contracts/route-decide-result.schema.ts:22-35`), so no public schema change.
  `SKIP_CAUSES` (Verified `LR/pipeline/phase-resolve.ts:21-27`) has `model-cold`, not
  `unreachable`; deliberately not added, so a guard-found unreachable renders as today's. `LR/pipeline/model-call.ts`
  (Verified :205-233) sets `sent: result.skipped === undefined`,
  `requestReason: 'guard:' + skipped` when skipped, and passes `measure` no rate sample for a
  skipped call (:211-216).

### E3. Badge and status DTO (R18, R28)
- Both DTO copies gain the optional field `routingStatus` (contracts below):
  `libs/shared/src/lib/types/rpc/rpc-agents.types.ts:324-337` and
  `LR/decision-model/decision-model.types.ts:82-96`. Optional so the RPC fallback DTO
  (`libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:801-840`) stays valid.
- Producer: `DecisionModelConfig` (constructor at `LR/di/register.ts:151-157`) takes the guard as
  a new trailing optional constructor argument; `statusForCurrent`
  (`LR/decision-model/decision-model.config.ts:313-343`) adds `routingStatus` per kind:

| Selection | Source | States |
| --- | --- | --- |
| `ollama`, `custom` classified/probed as Ollama (local or remote) | existing row `unreachable` -> `unreachable`; else `guard.probeStatus` | `loaded` (resident true), `cold` (false; R28 allows remote), `cannot-load` (false and model absent from `/api/tags`, or local memory rule fails), `unreachable`, `unknown` (null, HTTP error, failed local probe: R19) |
| `custom` non-Ollama | `GET /v1/models` via `guard.probeStatus` | `reachable` (any HTTP), `unreachable` (transport/timeout); never `cold` |
| `custom` unclassified | `/api/ps` failed | `unknown` |
| `ollama-cloud` | existing prober row (D16/D24: its `POST {}` with no `model` stays) | `ready` -> `reachable`; `unreachable` -> `unreachable`; other -> `unknown` |
| `structured`, `jev` | existing config/readiness row | `ready` -> `configured`; `no-credential`/`unreachable`/`unsupported-endpoint` -> `unavailable`; read failure -> `unknown` |
| `unset` | - | field absent |

  `probeStatus` is GET-only (`/api/ps`, `/api/tags`, `/v1/models`), updates the shared
  classification, clears backoff on resident true, never sets `loadInFlight` (R19 per D24).
- Renderer: `parseDecisionModelStatus`
  (`libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.ts:348-369`) accepts an
  absent `routingStatus` and rejects (returns `null`) a present one with an unknown `kind`,
  `target`, or a `backoffRemainingMs` that is not `null` or a non-negative finite number.
  Same file adds the pure `routingBadgeOf(status | null)` and `ROUTING_BADGE_LABELS`.
- `host-routing-setting.component.ts:161,210,313-333`: `modelConfiguredChange` /
  `readModelConfigured` are replaced in place by `routingBadgeChange = output<RoutingBadgeState>()`
  and `readRoutingBadge()`; the `unset`+`unreachable` "not read" rule (:322-324) is kept as
  `unknown`.
- `decision-matrix-page.component.ts:54`: `routingBadge = signal<RoutingBadgeState>('unknown')`;
  html :7-10 becomes `Routing model: {{ routingBadgeLabel(routingBadge()) }}`; html :131 binds
  `(routingBadgeChange)="routingBadge.set($event)"`. No new UI surface (R18).
  Labels: Off, Unknown, Loaded, `Cold — not loaded`, Cannot load, Unreachable, Reachable,
  Configured, Unavailable.

## Classifier rule table and fixtures

See plan-part-c.md

## Reminder template and examples

See plan-part-c.md

## Batch 0 contracts (part CE)

```ts
// LR/decision-model/decision-guard.ts  (export from libs/backend/lane-routing/src/index.ts)
export const DECISION_GUARD_BACKOFF_MS = 300_000;
export type DecisionGuardTargetClass = 'ollama' | 'non-ollama' | 'unclassified';
export type DecisionGuardSkipCause =
  'model-cold' | 'unclassified' | 'low-memory' | 'backoff' | 'unreachable';
export interface DecisionGuardRequest {
  readonly selection: DecisionModelSelection;   // decision-model.types.ts:65
  readonly target: DecisionEndpoint;            // decision-model.target.ts:48-71
  readonly warmMs: number;
  readonly coldMs: number | undefined;
  readonly signal?: AbortSignal;                // combined with the 1000 ms probe timeout
}
export interface DecisionGuardTicket { readonly key: string; readonly loads: boolean }
export type DecisionGuardDecision =
  | { readonly kind: 'send'; readonly ticket: DecisionGuardTicket; readonly budgetMs: number }
  | { readonly kind: 'skip'; readonly cause: DecisionGuardSkipCause; readonly detail: string };
export type DecisionGuardSettlement = 'succeeded' | 'failed' | 'aborted';
export interface DecisionGuardSeams {
  readonly fetch?: SystemOneFetch;              // system-one.client.ts:33-45
  readonly now?: () => number;
  readonly freeMemoryBytes?: () => number | null;
}
export class DecisionGuard {
  constructor(logger: LaneRoutingLogger, seams?: DecisionGuardSeams);
  admit(request: DecisionGuardRequest): Promise<DecisionGuardDecision>;
  settle(ticket: DecisionGuardTicket, outcome: DecisionGuardSettlement): void;
  probeStatus(selection: DecisionModelSelection, target: DecisionEndpoint,
    signal?: AbortSignal): Promise<DecisionRoutingStatus>;
}
// LR/di/tokens.ts
DECISION_GUARD: Symbol.for('LaneRoutingDecisionGuard'),
// LR/decision-model/system-one.client.ts
export type SystemOneFailureCause = /* existing six */ | 'model-cold';
// SystemOneCallFailure:  readonly skipped?: DecisionGuardSkipCause;
// LR/decision-model/decision-caller.ts  DecisionCallerDependencies:
//   readonly guard?: DecisionGuard;   // CE-W2..W7a; becomes `readonly guard: DecisionGuard` in CE-W7b
// LR/decision-model/ollama-catalog.schema.ts  OllamaTagEntrySchema:
//   size: z.number().int().nonnegative().optional(),
```

```ts
// Both copies: LR/decision-model/decision-model.types.ts (no Dto suffix) and
// libs/shared/src/lib/types/rpc/rpc-agents.types.ts (Dto suffix)
export type DecisionRoutingStatusKindDto =
  | 'loaded' | 'cold' | 'cannot-load' | 'unreachable'
  | 'reachable' | 'configured' | 'unavailable' | 'unknown';
export type DecisionRoutingTargetDto =
  'ollama-daemon' | 'non-ollama' | 'unclassified' | 'provider';
export interface DecisionRoutingStatusDto {
  readonly kind: DecisionRoutingStatusKindDto;
  readonly target: DecisionRoutingTargetDto;
  /** Remaining load backoff in ms; `null` when none. Never a clock value. */
  readonly backoffRemainingMs: number | null;
}
// DecisionModelStatusDto:  readonly routingStatus?: DecisionRoutingStatusDto;
// Renderer (decision-model-row.view.ts):
export type RoutingBadgeState = 'off' | DecisionRoutingStatusKindDto;
export function routingBadgeOf(status: DecisionModelStatusDto | null): RoutingBadgeState;
export const ROUTING_BADGE_LABELS: Readonly<Record<RoutingBadgeState, string>>;
```

Entry points: `DecisionGuard.admit/settle` (called only by `DecisionCaller`),
`DecisionGuard.probeStatus` (called only by `DecisionModelConfig.statusForCurrent`),
`DecisionModelConfig.getStatus` -> `agent:getConfig.decisionModel.routingStatus`,
`parseDecisionModelStatus` + `routingBadgeOf` in the renderer.

## Files and tests

Write set. CREATE: `LR/decision-model/decision-guard.ts`, `LR/decision-model/decision-guard.spec.ts`,
`LR/decision-model/__fixtures__/pass-through-guard.ts` (test-only `send`-always guard).
MODIFY: `LR/di/tokens.ts`, `LR/di/register.ts`, `LR/di/register.spec.ts`, `LR/index.ts` (lib
`src/index.ts`), `LR/decision-model/decision-caller.ts` (+ spec), `LR/decision-model/system-one.client.ts`,
`LR/decision-model/system-one.residency.ts` (export `labelMatches`),
`LR/decision-model/ollama-catalog.schema.ts`, `LR/decision-model/decision-model.types.ts`,
`LR/decision-model/decision-model.config.ts` (+ spec), `LR/pipeline/model-call.ts` (+ spec),
`LR/pipeline/model-refine.ts` (delete `openSystemOne`), `LR/route-decide.service.ts` (+ its spec),
`LR/scope/scope-check.service.ts` (+ spec), `LR/child-session/child-setting-router.service.ts`,
`LR/task-kind/decision-model-task-kind-classifier.ts`, every other spec that constructs these
(add `guard: passThroughGuard()`), `apps/ptah-electron/src/di/expected-resolvable.ts`,
`libs/shared/src/lib/types/rpc/rpc-agents.types.ts`,
`libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.ts` (+ spec),
`libs/frontend/chat/src/lib/settings/ptah-ai/host-routing-setting.component.ts` (+ spec),
`libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.{ts,html}` (+ spec).

| Spec | Fixture | Covers |
| --- | --- | --- |
| decision-guard.spec.ts | local `ollama`, `/api/ps` lists none, warm 3000, coldMs undefined; and remote daemon same | AC7, Scoring :100 - zero POST, `skip model-cold` |
| decision-guard.spec.ts | local and remote `/api/ps` transport error and HTTP 500 | AC7, R26 null rule - skip, backoff started |
| decision-guard.spec.ts | local cold, coldMs 60000, `/api/tags` size 5.8e9, free 1.9e9 / missing size / free null | AC7, R20 - `skip low-memory`; free 7.25e9 -> `send` budget 60000 |
| decision-guard.spec.ts | remote cold with coldMs 60000 | R20 - no `/api/tags` memory read, `send` |
| decision-guard.spec.ts | loopback base `http://127.0.0.1:11434`, cloud-tagged model (`target.locality === 'remote'`), cold, coldMs 60000; free below / above 1.25 x size | R20, R28 - memory rule applied: `skip low-memory` / `send` |
| decision-guard.spec.ts | fake `now`: skip at t0, admit at t0+299_999 (`backoff`), t0+300_000 (probes again) | AC7, R27 |
| decision-guard.spec.ts | backoff active, `/api/ps` resident true -> `send`, backoff cleared; `settle succeeded` clears; `settle aborted` with loads starts | R27 resets |
| decision-guard.spec.ts | custom: ps 404 -> non-ollama, `/v1/models` 401 -> send, transport -> `skip unreachable`; ps timeout -> unclassified `skip unclassified` | R19, R34, AC10 |
| decision-guard.spec.ts | two concurrent cold admits with coldMs 60000, both started before either probe resolves (deferred fetch promises) | exactly one `send` with `loads: true`; the other `skip model-cold` (load in flight); one `/api/ps` call |
| decision-guard.spec.ts | second admit started after the first's `/api/ps` resolves but before its `/api/tags` resolves | still exactly one `send` (reserve after last await) |
| decision-guard.spec.ts | `probeStatus` for each kind row of the E3 table; fetch spy | R18, R19, D16 - no POST, never `cold` for non-Ollama |
| decision-model.config.spec.ts | `getStatus` for every selection kind with one fetch spy over guard and prober | R19 as amended by D24 - no status-probe request body contains a `model` key (every POST body parses to an object without `model`) |
| decision-caller.spec.ts | three DecisionCallers sharing one guard (scope, pre-flight, gate-0.1 budget path); first skip, others within 5 min | AC7 shared backoff - factory never called |
| decision-caller.spec.ts | send path | client built with `coldTimeoutMs: undefined`, `settle` mapping |
| model-call.spec.ts | `skipped: 'backoff'` failure | `sent: false`, `requestCause: 'model-cold'`, reason `guard:backoff`, no rate sample |
| route-decide spec | gate fixture with not-resident daemon via guard fetch seam | typed `model-cold`, zero POST (replaces residencyFetch tests) |
| scope-check.service.spec.ts | guard skip | `unavailable` assessment, zero POST |
| register.spec.ts | resolve DECISION_CALLER, SCOPE_CHECK_SERVICE, ROUTE_DECIDE_SERVICE | all hold the same DECISION_GUARD instance (R34) |
| decision-model.config.spec.ts | each selection kind, guard with fake fetch | `routingStatus` per E3 table; non-loopback HTTP custom with key refused before any probe (AC10, R29) |
| decision-model-row.view.spec.ts | DTO without / with valid / with bad `routingStatus` | parse accepts, accepts, `null`; `routingBadgeOf` every state |
| host-routing-setting / decision-matrix-page specs | emitted states incl. remote `cold` and custom `reachable` | AC10 badge text, `Cold — not loaded` |

## Wiring steps for batches

Ordered; `Wn` = step CE-Wn. Each compiles alone: `guard` stays optional until CE-W7b. Projects:
`LR` = lane-routing, `shared`, `electron` = apps/ptah-electron, `chat` = frontend chat.

- W1 contracts (LR, shared): `system-one.client.ts`, `ollama-catalog.schema.ts`,
  `system-one.residency.ts`, `di/tokens.ts`, `decision-model.types.ts`, shared `rpc-agents.types.ts`.
- W1b guard (LR): `decision-guard.ts` + spec, `__fixtures__/pass-through-guard.ts`, lib `src/index.ts`.
- W2 caller, optional guard (LR): `decision-caller.ts` + spec, `pipeline/model-call.ts` + spec.
- W3 DI (LR, electron): `di/register.ts` (register DECISION_GUARD; pass it at :70-115, :184-200,
  :247-264, :325-338), `di/register.spec.ts`, `child-setting-router.service.ts` (optional guard,
  :39-43), `decision-model-task-kind-classifier.ts` (optional), electron `expected-resolvable.ts`.
- W4 gate (LR; after W3): `route-decide.service.ts` + spec, `scope-check.service.spec.ts`, `model-refine.ts`.
- W5 status (LR): `decision-model.config.ts` + spec, `di/register.ts` (:151-157).
- W6 renderer (chat): `decision-model-row.view.ts` + spec, `host-routing-setting.component.ts` + spec.
- W6b renderer (chat): `decision-matrix-page.component.{ts,html}` + spec.
- W7a specs (LR): every remaining spec constructing `DecisionCaller`, `ScopeCheckService`,
  `RouteDecideService`, the child-setting router or the task-kind classifier (incl.
  `decision-model-task-kind-classifier.spec.ts`) adds `guard: passThroughGuard()`. Assumption:
  list from `ptah_lsp_references` on those constructors; split at 6 files.
- W7b require (LR, last): `decision-caller.ts` (required; delete pass-through branch and log),
  `child-setting-router.service.ts`, `decision-model-task-kind-classifier.ts`. LR and electron
  typecheck must pass here.

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| CE2-1 | Guard key = normalised base URL + tag-normalised model, not `keyOf` | `keyOf` (selection JSON) | probe.ts:167-172 splits ollama/custom of one daemon; R34 says (baseUrl, model) | yes |
| CE2-2 | All guard skips map to existing FallbackCause `model-cold` (or `unreachable`), detail in `requestReason` | add `model-backoff`/`model-memory` to the public schema | schema.ts:22-35 and phase-resolve.ts:21-27 already handle `model-cold`; R26 names `model-cold`; avoids a public contract change | yes |
| CE2-3 | `guard` is optional during CE-W2..W7a (absent = today's path, logged once), required from CE-W7b; specs pass a pass-through test guard | required from the first step; optional forever | required at once breaks compilation at register.ts and child-setting-router.service.ts:39-43 before they are updated; optional forever silently bypasses R34 at a forgotten site | yes |
| CE2-4 | The guard picks the request budget and passes `coldTimeoutMs: undefined` | keep the client's own residency probe | avoids a second `/api/ps` per call; client logic at client.ts:253-259 becomes unused for guarded calls | yes |
| CE2-5 | Unknown HTTP statuses from `/api/ps` (401, 5xx) leave a custom target unclassified | treat every non-ps answer as non-Ollama | R19 lists 404 and "another non-Ollama response"; a 5xx Ollama must not lose its load guard | yes |
| CE2-6 | Status `POST {}` probes (no `model`) stay; `probeStatus` is GET-only | GET-only prober rewrite | D16, user-approved as D24 (R19 amended) | yes |
| CE2-8 | Local memory rule keys on `isLoopbackBase(baseUrl)` | `target.locality` | target.ts:314-317 tags a loopback cloud model remote; R28 says loopback | yes |
| CE2-9 | Reserve the load synchronously after the last await | coalesce whole admission per key | a shared promise returns one `loads: true` ticket to two senders | yes |
| CE2-7 | Delete unused `openSystemOne` | keep | no caller in `libs/`; would bypass the guard | yes |

## Lane-introduced constraints

None from this part beyond R27 and R34 as written.

## Open questions

1. `os.freemem()` reports free pages on macOS, so local loads there may always skip
   `low-memory`. Safe per R20 ("missing evidence forbids"); Electron-first (Windows) is
   unaffected. Recommendation: accept now, add a platform memory port later if macOS reports it.
2. `/api/tags` `size` is assumed to be bytes of the model file (Ollama API). The implementer
   confirms against a live `/api/tags` body fixture already used in `decision-model.catalog.spec.ts`.

## Revision 1 resolution

- Serious 1: resolved - E2 optional `guard`, CE2-3, Batch 0 excerpt, Wiring steps (W7b last).
- Serious 2: resolved - E1 step 8 sync re-check and reserve after last await, CE2-9, 2 fixtures.
- Serious 5: resolved - E1 step 7 `isLoopbackBase(target.baseUrl)`, CE2-8, loopback cloud fixture.
- Serious 7: resolved by user (D24) - header, E3, CE2-6 cite D24; no-`model` body fixture.
- Minor `unreachable`: resolved - E2 says `SKIP_CAUSES` lacks it; deliberately not added.
- Minor `labelMatches`: resolved - E1 cites residency.ts:91-96, private today, becomes exported.
