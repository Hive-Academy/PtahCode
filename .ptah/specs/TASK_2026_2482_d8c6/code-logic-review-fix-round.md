# Code-Logic Review — fix round recheck (TASK_2026_2482_d8c6)

Reviewer: claude-family. Scope: only the 11 findings of `code-logic-review.md`, read against the
current uncommitted working tree. Read-only. No check was run (the coordinator reports that the
focused test, lint, typecheck and typecheck-templates checks pass).

## Verdict: APPROVED

Both Serious findings are fixed. All local Minor findings are fixed. The three deferrals in
`decisions.md` (13a, 13b, 13c) are accurate. The two observations at the end are not blocking.

## Findings

| # | Sev. | Result | Evidence |
|---|------|--------|----------|
| 1 | Serious | fixed-correctly | `plan-limit-card.component.ts:352-359` (`primaryRowLabel`) and `:197`; `plan-limit-row.component.ts:262,268,146-149`. `pickPrimaryRow` returns the row object from `pool.rows` (`limit-primary.ts` `pickFromPools`), so `candidate.rows.includes(row)` finds the correct pool, also for the `inUse?.exhausted` fallback. A multi-pool card now shows "Weekly · Gemini". The pool name is visible beside a `c.status` badge that names a different pool. Single-pool cards keep the bare label. The label is `break-words` in dense mode, so the pool name is never truncated. |
| 2 | Serious | fixed-correctly | `plan-limit-card.component.ts:185` `[reasonClamped]="c.notice !== usage.reason"` uses the same equality as the notice gate at `:232`. `plan-limit-usage-rows.component.ts:92-93,184` removes both clamps when the input is `false`. When the notice is hidden, the reason shows in full. When the notice is shown, the full text stays in the notice paragraph. Specs cover both sides (`plan-limit-usage-rows.component.spec.ts:74-87`, `plan-limit-card.component.spec.ts:432-449`). |
| 3 | Minor | correctly-deferred | `decisions.md` 13a. The note is accurate: `hasRealUsageEvidence` (`plan-limit-card.component.ts:367-372`) still follows `design-spec.md` §1 plus cells/spend rows, and the conflict with `parity-inventory.md` is a design decision, not a code defect. |
| 4 | Minor | status-badge half: fixed-correctly; dimmed/stripes half: correctly-deferred | `plan-limit-badge.component.ts:193-200`. `stale` is now checked before tone, so a stale `warn` row keeps "Stale". An `err` tone with no row badge now gets "At limit". Row badges still win first, so a real `limit-reached` badge is not replaced. Spec: `plan-limit-ring-row.component.spec.ts:76-96`. `decisions.md` 13c is accurate: `ptah-ring` has no `dimmed`/`stripes` input. |
| 5 | Minor | correctly-deferred | `decisions.md` 13b. Accurate: `plan-limit-ring-row.component.ts:75` still uses `measuredPercent ?? percent`, and the bar and `pickFromPools` use `percent`. |
| 6 | Minor | fixed-correctly | `plan-limit-ring-row.component.ts:80-84`. Same logic as `plan-limit-row.component.ts:290-294`: `?.` guard, `'unknown'` for an empty array, `Math.round`. |
| 7 | Minor | fixed-correctly | `plan-limit-ring-row.component.ts:41-55`. The button renders only `@if (r.detail)`. Otherwise a plain span keeps the reset text and its label. The region is gated on `detailsOpen() && r.detail`. `aria-controls` points to `detailsId` only while the region exists. |
| 8 | Minor | fixed-correctly | `plan-limit-metric.component.ts:248` caption is `break-words`. `plan-limit-pool.component.ts:86` folded button is `break-words`. `plan-limit-usage-rows.component.ts:105,140` cell and spend `dt` are `break-words`. No `truncate` remains on these paths. |
| 9 | Minor | fixed-correctly | `plan-limit-row.component.ts:114-116`. The edge is an `inset` `box-shadow`. It takes no layout space, so the label, bar and status columns stay aligned. The selector still uses the row's own `data-state`. |
| 10 | Minor | fixed-correctly | `plan-limit-card.component.ts:200-208`. The fallback row no longer prints `c.title`. It shows "—", the caption (or "No reading"), and `c.status`. Spec: `plan-limit-card.component.spec.ts` "renders an explicit fallback ... for a null primary". |
| 11 | Minor | fixed-correctly | `plan-limit-card.component.ts:383-392`. `headerStatus()` returns `null` whenever `showMetric()` is true. A quiet tile always has `showMetric()` true (`quiet` requires `hasRealUsageEvidence`, which makes `showMetric` true for a card with no pools). Only one `plan-limit-primary` and one `plan-limit-status` can exist. No badge is lost: the metric shows `statusBadge()`, which is `c.status` or `USAGE_ONLY_BADGE`. |

## Observations (not blocking, no change required for this round)

1. Dead branch: `plan-limit-card.component.ts:390` `if (this.quiet()) return USAGE_ONLY_BADGE;`
   cannot run, because `quiet()` implies `showMetric()` and line 389 returns first. Remove it in a
   later cleanup.
2. Test gaps: no spec asserts the pool-named headline label of finding 1, and no spec asserts a
   single `plan-limit-primary` in the quiet tile of finding 11. The code is correct by reading.
   Add these two assertions when convenient.
3. Finding 4 wording: an `estimate-only` row at 100% now reads "At limit", and the badge title
   says "Limit reached." The provider did not report exhaustion for that row. This is a word,
   which fixes the "color alone" gap. The estimate cue on the ring is part of the 13c deferral.
4. Finding 1 layout: in the dense 3.5rem label column, "Weekly · <long pool name>" wraps over
   several lines and makes the headline row taller. The text stays visible. Check this in the
   mandatory Electron visual review.
