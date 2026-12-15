# Code review — TASK_2026_2462_5686

Reviewer: independent code-logic review (Claude, a different model family from the author).
Scope: the complete uncommitted diff (12 tracked files) plus the new untracked
`plan-limit-tiles.reasons.spec.ts`. No source, test or configuration file was changed.

## Verdict
REVISE

One Serious finding (Finding 1). The R1 (Ollama Cloud) and R3 (second Claude account) fixes
are correct and well tested. The R2 (Grok) card shows the wrong reason with the snapshot that
the backend really produces.

Count: Blocking 0, Serious 1, Moderate 0, Minor 3.

## Findings

### 1. Grok cards now say "No open session" in place of the no-source explanation

- **Severity**: Serious
- **Where**:
  - `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts:140`, `:155`, `:159-161`
  - `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:162-164`
  - `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:267-269`, `:296-304`
- **What**: The diff makes all three places fall back to `unavailableReason` when `statusReason`
  is absent, also for `status === 'no-usage-source'`. The backend attaches
  `unavailableReason: 'no-open-session'` to every Grok read that has no `cliSessionId`
  (`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:515-521`). Discovery never
  supplies a `cliSessionId` for Grok: the `cli-store` entry is
  `entryFor(ownerForCliStore('grok'), 'cli-store')`
  (`plan-limit-owner-discovery.service.ts:590-593`). The `cli-store` source runs before the
  `session` and `lane` sources, and `add()` keeps the first entry per owner key (`:276-287`),
  so this entry always wins. A lane run on Grok records the same owner
  (`lane-owner.resolver.ts:157-160`, `ownerForCliStore('grok')`). Thus, in production, every
  Grok owner snapshot in `input.owners` is `no-usage-source` + `no-open-session`, and every
  Grok card now uses `NO_OPEN_SESSION_LABEL` as its reason.
- **Why it matters**:
  - A Grok lane that runs in the current chat gets the visible card notice
    "No open session to read this account’s usage from." while the session is open. Before
    the diff, that card had no notice. Its tooltip said "Grok does not report plan limits.
    Showing usage from this machine." This is a false statement in a normal configuration.
  - The new R2 supplement card (Grok CLI installed, no lane) shows the same visible notice. It
    tells the user that an open session would let Ptah read this account. Grok has no account
    quota source by design, so the honest reason ("does not report plan limits" /
    "No usage source") is lost. The tooltip (`usageOnly.reason`) is replaced too.
  - The `no-usage-source` status tile `value` becomes the full sentence, so the stats summary
    plan tile for a Grok session owner shows that sentence as its value.
- **Proof**:
  - `provider-limit-card-vm.spec.ts`, new test "keeps a no-session explanation beside a live
    hit", builds exactly the production shape (`grok`, `no-usage-source`,
    `unavailableReason: 'no-open-session'`) and asserts
    `usageOnly.reason === NO_OPEN_SESSION_LABEL`. With no live hit, `input.notice` is `null`
    (the status tile is filtered out for `no-usage-source`), so
    `notice = reasonNotice = NO_OPEN_SESSION_LABEL` (lines 155 and 159-161).
  - `stats-limit-view-model.spec.ts`, new test "explains Grok without quota or invented
    usage", asserts the opposite text ("does not report plan limits"). It passes only because
    its fixture `snapshot(grok, { status: 'no-usage-source', windows: [] })` omits the
    `unavailableReason` that the backend always sends. The two new tests disagree about the
    same production snapshot. The existing inspector test "keeps the generic no-source wording
    for an owned Grok without a reason" (`inspector-limits-lanes.component.spec.ts:197`) also
    uses the unrealistic fixture, so it cannot catch this.
  - `batch-B-D-report.md` claims "Grok shows its no-source explanation". That claim is true only
    for the test fixture.
- **Suggested fix**: Do not use `no-open-session` as the reason when
  `status === 'no-usage-source'` (keep `statusReason` only there), or keep the
  "does not report plan limits" sentence and append the session note. Add a view-model test
  with the real `cli-store` Grok shape (`no-usage-source` + `no-open-session`), with and
  without a Grok lane run.
- **Note**: `batches.md` Batch B asks to "use `planLimitReasonLabel` for `unavailableReason`
  when `statusReason` is absent". The defect is that this rule was also applied to the
  no-usage-source path, where `no-open-session` describes only the local accounting read and
  not the plan source.

### 2. Ledger-only Claude owners with windows gain an "Unavailable" tile with a double period

- **Severity**: Minor
- **Where**: `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:314-334`
- **What**: For `service-unavailable` + `unavailableReason: 'no-open-session'` with windows,
  `reason` is now `NO_OPEN_SESSION_LABEL`, so `windowCount > 0 && !reason` is false. The
  `no-open-session` branch at line 315 requires `!windowCount`, so control falls to line 326
  and emits a status tile with `value: 'Unavailable'`. Its detail line is
  `Plan usage could not be read: No open session to read this account’s usage from..`
  (`NO_OPEN_SESSION_LABEL` ends with a period and the template adds one more).
- **Why it matters**: The session stats summary (`session-stats-summary.component.html:446`
  renders every `vm.planTiles` entry) now shows "Usage · Unavailable" beside the last-known
  windows of a Claude session owner that has no open session. The module rule at
  `stats-limit-view-model.ts:24-27` says such an owner "is shown as that owner's last-known
  evidence ... never as a live read failure". The inspector card is not affected visually,
  because a card row renders only the card.
- **Proof**: Trace `statusTiles` with `status: 'service-unavailable'`,
  `unavailableReason: 'no-open-session'`, `windowCount: 1`. The reasons spec "explains
  historical evidence without an open session" reaches this path but checks only the card.
- **Suggested fix**: For `no-open-session` with windows, emit no status tile (the card notice
  still comes from `providerLimitCardVm`, line 155) or a neutral tile, and do not add a period
  after a label that already ends with one.

### 3. A `usage-budget-exhausted` owner is never reloaded automatically

- **Severity**: Minor
- **Where**: `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:357-364`
  with `libs/frontend/core/src/lib/services/plan-limits.store.ts:68-72`
- **What**: The new `statusReason: 'usage-budget-exhausted'` is in neither `BACKOFF_REASONS`
  nor `TIMED_RETRY_REASONS`, and `unreadSnapshot` sets no `retryAfter`. The store schedules no
  reload for that owner. It waits for the next push or the next pull.
- **Why it matters**: Not a regression (before the diff this path had no reason and no retry
  either), and the snapshot is correctly non-cacheable. The store is out of scope by
  `batches.md`. Record it as a follow-up so that R3's "nothing retries" symptom does not
  return through this path after a slow discovery.
- **Proof**: `inBackoff()` returns `false` for this reason. The new snapshot test "reports
  exhausted budget without starting a read and retries the next pull" proves only that a
  manual pull reads again.
- **Suggested fix**: Follow-up task: add `usage-budget-exhausted` to the store's backoff set,
  or document that it waits for the next pull.

### 4. Outdated deadline documentation in the snapshot service

- **Severity**: Minor
- **Where**: `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:11-12`
- **What**: The header still says each owner reads under "3 s, or 12 s for Codex and
  Antigravity cold starts". A stored-profile Claude account now also gets 12 s.
- **Why it matters**: Documentation only. A reader of the header does not learn that a slow
  stored-profile probe can hold the whole snapshot for up to 12 s.
- **Proof**: Lines 350-353 of the same file.
- **Suggested fix**: Add the stored Claude account to the header sentence.

## Risks checked and cleared

1. **`sharedActivePoolKey` now gets the whole group** — Cleared. `providerRow` is reached from
   the lane path only when `ownerKeys.length === 1 && !hasUnownedRun`
   (`stats-limit-view-model.ts:120-121`). Then every run has `quotaOwner.key === ownerKey`, so
   the old filter was the identity. The supplement passes `[]`, which gives `null` as before.
2. **Status-tile prefix filter can admit another owner's tile** — Cleared. Every `plan-status:`
   tile in `ownerPlan` comes from `sessionPlan` with `sessionOwnerKey: ownerKey`: its id is
   `plan-status:${snapshot.owner.key}` (snapshot found by that key) or
   `plan-status:${ownerKey}` (no snapshot). `plan-status:none` needs a `null` key, which never
   reaches `providerRow`. `mergePlans` merges only scopes of one owner. Allowance tiles
   (`plan-allowance:`) stay excluded. The added `kind === 'status'` guard is stricter.
3. **Supplement duplicates** — Cleared. `represented` holds the session owner key and every
   run owner key (also owners of mixed groups) before the supplement loop runs, so order does
   not matter, and `represented.add` stops a repeated key. A supplement row of another owner
   has tile ids with its own key, so `repeatsSession` never hides it, and an empty-window card
   is never hidden (`provider.windows.length > 0` is false). One accepted case: an Ollama
   Cloud lane run with no recorded owner gives an "untracked" row next to the configured
   key's card. That is by design (rule R7: an unowned run borrows no owner).
4. **`available` + `statusReason`** — Cleared. `available` still returns `[]` first
   (`plan-limit-tiles.ts:314`), so an available owner neither loses nor gains a tile. Only a
   non-available owner with windows and a reason gains a tile (intended for R3; see Finding 2
   for the `no-open-session` case).
5. **`Previous reading` text** — Cleared. `observedAt` is non-null only when windows exist and
   the card is not usage-only. A null snapshot has no windows. `no-usage-source` is always
   usage-only, so `observedAt` is `null`. `stale` holds cached windows, so "Previous
   reading" is correct. A card cannot claim a reading without a window observation.
6. **Timer order (`reject` before `abort`)** — Cleared. Both calls run in the same timer
   callback, before any microtask, so `controller.signal.aborted` is `true` when the `catch`
   block runs. If the read rejects synchronously on abort, the timeout rejection was already
   queued first. Either way the `catch` block runs with an aborted signal and chooses
   `cli-timeout`.
7. **12 s allowance and the 24 s budget** — Cleared. Owner reads run in parallel
   (`Promise.all`, line 294), so slow stored accounts do not add up or starve other owners.
   Discovery gets `deadlineAt - RESERVED_READ_MS` (12 s), so reads start with at least 12 s
   left, and each read is capped by `Math.min(allowanceMs, deadlineAt - now)`. Both timeout
   paths call `onFallback`, which sets `cacheable = false`. The test "times out stored Claude
   ... retries the next pull" proves the next pull reads again. Residual effect: after a 12 s
   discovery and a 12 s read, `sessionOwners` has no time left, but that affects only native
   Codex and provider-session sessions and existed for Codex and Antigravity before.
8. **`rememberClaudeProbe` and `retryAfter`** — Cleared. `account-unverified` and
   `sourceInvalid` are excluded (line 196). The memo key `claudeProbeSourceKey` starts with
   `target.ownerRef.key` (line 762-776), so no reading or cooldown can move to another account.
   A stale probe (`current.seq > seq`) returns its own reading without writing, which is the
   same value the caller returned before. The Claude CLI reader emits only `cli-timeout`,
   `cli-parse-failed`, `cli-unavailable` and `account-unverified`, so no sign-in failure gets
   an automatic retry.
9. **`ollamaCloudEntry`** — Cleared. `ownerForProviderKey` marks a keyless owner with
   `unknownReason: 'missing-api-key'` in a `WeakMap` keyed by the owner object
   (`provider-owner.resolver.ts:350-365`, `:397-403`). The shared `getCloudOwner` promise
   passes that same object to `known()`, which copies `detailsFor(owner).unknownReason` into
   the snapshot. The selected-provider path is unchanged for a credential owner and for a
   keyless owner without a cloud decision (`entryFor`, as before). With a keyless cloud
   decision it becomes a `known` `unsupported-config` entry instead of a `read` that resolved
   to `unsupported-config`, which is the same result without a credential lookup.
   `fromSource` returns before calling `read()` when no time remains, so `getCloudOwner` starts
   only inside a source deadline. `getSelection()` is synchronous
   (`decision-model.config.ts:194`). `discoverSelectedProvider` keeps the old path (no
   `getCloudOwner`); this is a harmless divergence.
10. **Privacy** — Cleared. No new log line, error message or fixture holds a credential,
    token path, real email or home path (fixtures use `/fixture/stored`, `b@x\0`). A keyless
    owner still cannot reach a read. No new endpoint was added. Note: users with a stored
    `ollama-cloud` key and no agent now get the existing Ollama Cloud usage request; that is
    the purpose of R1. Each discovery now also reads the `ollama-cloud` secret slot to hash it.
11. **Scope** — Cleared. `git status` shows no change to `plan-limit.types.ts`,
    `evidence-precedence.ts`, any RPC type or contract file, or `plan-limits.store.ts`.
12. **Tests** — See "Test quality".

## Callers outside the diff

`ptah_lsp_references` ran as a text scan against the main checkout. It returned noise for
`PlanOwnerOrigin` and failed for `providerLimitCardVm`, so `ptah_grep` confirmed those two.

| Changed exported symbol | Callers outside the diff | Still behaves |
| --- | --- | --- |
| `buildStatsLimitViewModel` | `libs/frontend/chat/src/lib/services/session-stats/session-stats-source.ts:292` (passes `owners: limitsSnapshot.owners`, the whole snapshot); component specs | Yes. The supplement now lists Ollama Cloud and Grok owners from that list. Only `inspector-limits-lanes.component.ts:48` reads `providerLimits`. Its spec passes (15/15, run below). |
| `sessionPlan` (status tile behavior) | `stats-limit-view-model.ts` only; `plan-limits-review-fixes.spec.ts` | Yes, except Finding 2 for the stats summary. |
| `providerLimitCardVm` | `stats-limit-view-model.ts:168`, `:192` only | Yes, except Finding 1. |
| `PlanOwnerOrigin` (new `'configured-provider'`) | Re-export at `libs/backend/cli-agent-runtime/src/index.ts:59` | Yes. No code switches on `origin`. `matchesConnection` and `matchesRefreshOwner` do not read it. |
| `PlanLimitOwnerDiscoveryService` constructor (new optional last parameter) | tsyringe DI; `plan-limit-owner-discovery.service.spec.ts:124`; `plan-owner-read.accounts.spec.ts:339` | Yes. In the accounts spec, `ownerForProviderKey: jest.fn()` returns `undefined`, so the new source throws in `ollamaCloudEntry` and `fromSource` drops it. That spec filters by `origin === 'session'`, so it is unaffected. |
| `PlanLimitsSnapshotService`, `PlanUsageService` | No public signature change (`readOwner`, `unreadSnapshot`, `rememberClaudeProbe` are private) | Yes. |

Focused check run: `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand
--coverage=false --runTestsByPath .../inspector-limits-lanes.component.spec.ts`: 15 passed,
exit 0 (log: `.ptah/tmp/review-inspector-spec.log`). No other check was run.

## Test quality

Tests that would still pass with the fix reverted:

- `stats-limit-view-model.spec.ts` "skips owners represented by runs or the session" and
  "excludes unrelated ledger owners" (with no supplement there are no extra rows). They are
  valid guards against over-inclusion, not proof of R1 or R2.
- `provider-limit-card-vm.spec.ts` "prefers the credential reason over no session".
- `plan-limit-tiles.reasons.spec.ts` "keeps the healthy weekly reading independent".
- `plan-limits.store.spec.ts` "reloads once for a Claude timeout and replaces only the expired
  allowance". The store did not change, and the fixture adds `cli-timeout` and `retryAfter`
  by hand. It proves nothing about the backend fix. The real `readOwner` timeout snapshot has
  no `retryAfter`, so the store uses its 30 s fallback, which no test covers.
- `plan-usage.service.spec.ts` "never schedules an unverified stored account or substitutes
  session A" (the old code never set `retryAfter`). A valid guard.
- `plan-limit-owner-discovery.service.spec.ts` "omits unconfigured cloud with decision %s".

Tests on fixtures that the backend does not produce:

- "explains Grok without quota or invented usage": the fixture lacks
  `unavailableReason: 'no-open-session'` (see Finding 1).
- "uses Grok local totals once with or without a matching run": Grok `localUsage` exists only
  when a target carries `cliSessionId` (`plan-usage.service.ts:502-504`), and discovery never
  supplies one. The new Grok local-totals branch in `usageOnlyVm`
  (`provider-limit-card-vm.ts:121-125`) has no production path today. It invents no numbers,
  so this is not a defect, but the R2 claim "real local token and cost totals when present"
  is not reachable in the inspector.

Tests that do prove the fixes: snapshot "keeps a four-second stored Claude reading" (fails
with a 3 s allowance), "times out stored Claude ..." (`cli-timeout` and non-cacheable),
"reports exhausted budget ..."; plan-usage "keeps no-open-session and exposes a retryable idle
probe cooldown", "reports each stored probe retry instant ...", "recovers stored B ...";
discovery "reads one stored key with decision undefined", "lists a keyless cloud decision
without a read", "keeps a selected keyless cloud decision known ..."; view model "shows Ollama
Cloud without a lane", "explains a missing Ollama Cloud API key"; reasons spec `it.each` and
"explains historical evidence without an open session".

## Regression coverage gaps

- The real `cli-store` Grok snapshot (`no-usage-source` + `no-open-session`) in the view model
  and the inspector, with and without a Grok lane run (Finding 1).
- Session stats summary `planTiles` for an owner that has windows and a reason, including the
  `no-open-session` tile text (Finding 2).
- A read that rejects with `AbortError` when the signal aborts: the timeout test uses a promise
  that never settles.
- The store reload for the real `readOwner` timeout snapshot (no `retryAfter`, 30 s fallback).
- `usage-budget-exhausted` gets no automatic reload (Finding 3).
- `discoverSelectedProvider` with a keyless cloud decision still returns a `read` entry, while
  the aggregate path returns `known`.
- An Ollama Cloud lane run with no recorded owner next to the configured-key supplement card.
