# Batch B + D report — TASK_2026_2462_5686

## Status
B: complete. D: complete.

## Files changed

- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts` — Append eligible owners and reuse single-owner row construction.
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts` — Show specific causes, Grok local totals and the previous observation age.
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts` — Keep typed causes with old windows and identify a missing key. Pass local usage explicitly to avoid a non-null assertion.
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts` — Exercise eligibility, identity, usage and deduplication.
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts` — Exercise reason precedence and active hits.
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts` — Exercise historical Claude readings and the healthy account.
- `libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` — Exercise bounded timeout recovery with two accounts.
- `.ptah/specs/TASK_2026_2462_5686/batch-B-D-report.md` — Record results and limitations.

## Batch B — what I did

Collected full session and run owner keys, including owners in mixed groups. After run rows, each unseen Ollama Cloud or Grok key gets one row and enters the same set. A repeated key is skipped even without windows. Row IDs use `provider:owner:${key}`. The account chip remains display-only. The session plan helper preserves owner, scope and window IDs for the inspector's existing all-tiles-match filter.

The shared row builder uses an unscoped plan for a supplement, with no active lane pool or lane subtotal. Grok shows its no-source explanation and empty pools. Local CLI totals take priority over any overlapping run subtotal. Request-metered data cannot supply token or cost figures. Missing Cloud credentials get an explicit notice. A live hit remains visible alongside the reason.

## Batch D — what I did

Status tiles carry the label for statusReason, then unavailableReason. The shared helper supplies NO_OPEN_SESSION_LABEL for no-open-session. Stale data without a typed cause retains the refresh failure notice. A failed read with windows says “Previous reading” using the newest observation. Available readings retain “Updated”. The shared reset classifier, scope merge, evidence merge, store and RPC contract are unchanged.

## Tests added

`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts`

- **shows Ollama Cloud without a lane** failed first. Verifies one row with real windows and no lane subtotal.
- **explains a missing Ollama Cloud API key** failed first. Checks the visible card notice.
- **skips owners represented by runs or the session** passed initially. Checks a run and both session owner cases.
- **explains Grok without quota or invented usage** failed first. Checks the explanation, empty windows and pools, and absence of percentages.
- **uses Grok local totals once with or without a matching run** failed first. Checks exactly one summary with the recorded cost and tokens.
- **deduplicates repeated keys while keeping distinct Cloud credentials** added during review. Checks identical suffixes and different full keys.
- **excludes unrelated ledger owners** passed initially. Checks Codex exclusion.

`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts`

- **keeps a no-session explanation beside a live hit** failed first. Checks both the notice and usage reason.
- **prefers the credential reason over no session** passed initially. Checks API-key precedence.
- **explains an unavailable account even without local usage** failed in a follow-up red run. Checks the standalone fallback.

`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts`

- **shows %s with the previous observation after reset** failed first for cli-timeout, account-unverified and usage-budget-exhausted. Checks exact labels, 49m observation age, No reading and null percent.
- **explains historical evidence without an open session** failed first. Checks the shared sentence and previous age.
- **keeps the healthy weekly reading independent** passed initially. Checks 36%, normal age and no notice.

`libs/frontend/core/src/lib/services/plan-limits.store.spec.ts`

- **reloads once for a Claude timeout and replaces only the expired allowance** passed before implementation. Uses the existing zero-jitter mock. Checks the expired B window before retryAfter, fresh B and unchanged A at the deadline, then no further reload for ten minutes. Existing cap and carry tests also passed.

## Checks run

1. `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts` — Red before implementation, 9 failed and 79 passed (exit 1).
2. `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` — Baseline passed, 56 tests (exit 0).
3. `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts` — 3 failed and 85 passed, incorrect barPercent assertion (exit 1).
4. `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json` — Failed TS2322 nullable reason (exit 2).
5. `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` — Passed (exit 0).
6. `npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` — Passed with existing non-null assertion warning (exit 0).
7. `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts` — Passed, 89 tests (exit 0).
8. `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` — Passed, 56 tests (exit 0).
9. `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json` — Passed (exit 0).
10. `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` — Passed (exit 0).
11. `npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` — Passed (exit 0).
12. `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts` — Follow-up red, 1 failed and 89 passed (exit 1).
13. `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts` — Passed, 90 tests (exit 0).
14. `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json` — Passed (exit 0).
15. `npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` — Passed (exit 0).

## Decisions

- Use full owner keys for the supplement. A chip can collide and empty cards have no comparable windows. Reversible in the row builder.
- Prefer snapshot totals over summing local and lane data because the periods may overlap. Keep lane-only totals when local data is absent. Reversible in the adapter.
- Use a previous-reading label for unavailable evidence. No attempt time can be inferred from observedAt. Keep generic refresh text for untyped stale reads. Reversible in the card and tile helpers.
- Use the existing retry path. The timeout fixture passed before renderer changes. No new polling or changes to the retry reason set.
- All four requested workspace skills were available. This changes existing view models only. No template, prototype or new visual design was needed.

## Extra reads

The failed reset assertion led to `libs/shared/src/lib/utils/plan-limits/limits-view.ts` lines 411–493. The exported field is percent. Also checked the shared plan-limits index, limits-format.ts, format-elapsed.ts, lane-tiles.ts signatures, package.json Angular version, CLAUDE.md and the four workspace skill files.

## Left undone / risks

No live application, screenshot or backend integration check. Used only synthetic snapshots. ESLint skipped module-boundary checks because the cached project graph was unavailable. Ptah diagnostics across test projects reported 125 errors, including two existing issues in untouched parts of the store spec (empty first.resolve call and assignment through a readonly sessionOwners index). The rest were sibling diagnostics. Both requested library type checks passed.

Concurrent changes visible in Git status, left untouched by this lane

- `libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts`
- `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts`

## Clarifications Needed

None.
