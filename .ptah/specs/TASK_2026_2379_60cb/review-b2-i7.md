# Review B2 part 2 (I7 + finding 22) — cli-agent-runtime

Verdict: REVISE (one Serious, two Moderate, minor notes). Focused run: classifier, lookup and process-manager specs, 446 tests pass.

## Answers to the judged points

1. Failure path: OK for pools. The pool key comes from the actual `tracked.info.model` (`agent-process-manager.service.ts` ~4700, `laneLimitEvidence` 254-256). Reset order is explicit error, then newest future pool reading (preferred window kind), then a 15-minute named cooldown with `resetSource: 'estimated'`. An unmapped model on a pool provider stays owner-wide, and the sibling-pool reading is ignored (`classifier.ts:261`). Legacy single-pool providers keep `classification.modelScope`.
2. Success path: OK. `successScope` uses the same pool key, so a sibling success cannot clear a pool mark. Every mark now carries a `resetsAt`, and `clearUnknownResetEvidence` (`plan-limit-ledger.rules.ts:212-221`) only clears marks without a reset. So no success, same-pool or otherwise, can clear an owner-wide mark any more. This is safe, but it makes the clear-on-success path dead for error-derived marks.
3. Finding 22: OK. Owner order is supplied, then real resolved, then remembered same-lane, then unknown resolved or synthetic. The ledger-only snapshot uses status `no-usage-source`. Grok and Kimi keep `planOwnerRead`, because grok was removed from the no-source set. No new IO: `lastLaneOwner` and `snapshotFor` are synchronous and in memory. No cross-account leak: the Copilot per-run unknown key is not spread, and the test covers marked, other, run1 and run2 owners.
4. Tests mostly assert real behaviour: owner isolation, pool sibling unmarked, reset sources.

## Findings

| # | Severity | File:line | Issue | Fix |
|---|----------|-----------|-------|-----|
| 1 | Serious | `limits/lane-limit-classifier.ts:269-276` (spec updated at `lane-limit-classifier.spec.ts` ~173-181, opencode case) | The 15-minute estimated cooldown is applied to every provider and pattern, not only pool providers. `grok-free-usage` (rolling 24h, no reset by design), `grok-balance-exhausted` (lasts until top-up), `opencode-free-usage`, `ollama-429` and unparsed Claude/Codex marks used to persist until a success cleared them. They now expire after 15 minutes, so the router re-offers an exhausted lane and fails again. Success-clearing no longer applies, because the mark has a reset. The requirement (task-description 661-664, plan I7) scopes the cooldown to the pool path. | Apply the cooldown only when `usesPools`. Keep the legacy "no reset" evidence for other providers, or, if the global cooldown is deliberate, use a longer lane-specific cooldown and record it as a Decision. Restore the old grok, opencode and ollama expectations. |
| 2 | Moderate | `lane-limit-classifier.ts:287-299` | For a legacy windowed failure (Claude/Codex with a window key but no parsed reset), `...reset` now writes `resetsAt: now+15m, resetSource: 'estimated'` onto the window itself. The UI and ledger then show an invented reset as the window's reset. `latestResetWindow` also falls back to `candidates[0]` of a different kind, so a 5h failure can take the weekly reset or the reverse (line 315). | Put the estimate only on `exhaustion`. Leave `window.resetsAt` untouched on legacy windows. Return no reading unless the kind matches, or the provider has a single kind. |
| 3 | Moderate | `lane-limit-classifier.ts:302-316` | The pool reading is chosen by newest `observedAt`. Antigravity errors carry no window kind, so with a 5h and a weekly window in the same pool (ties or near-ties) the pick is arbitrary. A 5h reset can be chosen while the weekly is the one exhausted, which underestimates the block. | Prefer the window with the highest used percent. If none is known, use the latest `resetsAt`. Add a two-window test. |
| 4 | Minor | `agent-process-manager.service.ts` ~4700 | `snapshotFor?.(...)` is read on every limit failure whose error has no reset, with no test that a throw is contained. The surrounding `try`/`catch` makes it safe. | Optional: assert the ledger-write-failed path logs and records nothing. |
| 5 | Minor | `lane-limit-lookup.service.ts` `ownerOf` | The shared `copilot-cli:copilot-acp` unknown owner (`lane-owner.resolver.ts:57`) is now read from the ledger for Copilot. No writer records under it today (per-run keys are used), so it is harmless. If someone later records under it, evidence would spread across accounts. | Add a comment, or skip the ledger read for `identityKind === 'unknown'` owners that are not run-scoped. |

No blocking issues. After fix 1 (and ideally 2) the batch is approvable.

## Orchestrator resolution

All five findings fixed by the implementing lane (`b2-i7-fix-report.md`): cooldown limited to
pool providers with old expectations restored; estimate only on exhaustion with kind match;
pool reading ranked by used percent then latest reset; contained snapshot throw tested; shared
Copilot placeholder owner uses empty synthetic evidence. Orchestrator rerun of the classifier,
process-manager and lookup specs passed (see commit).
