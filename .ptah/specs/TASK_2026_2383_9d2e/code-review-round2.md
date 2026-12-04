# Code Review Round 2 — TASK_2026_2383_9d2e (fix round for CL-1..CL-11)

Re-review of the fix round only, against `code-review.md` findings CL-1..CL-11 and the
coordinator's scope in `decisions.md` O31. READ-ONLY: no source edited, no git writes.
Fix-round delta was isolated by extracting each file's content from `review-diff.patch`
and diffing it against the worktree (tracked files: `git diff HEAD` hunks vs patch hunks).

## Verdict: APPROVE

All seven ordered fixes (CL-1..CL-7) are implemented as specified and covered by new or
extended specs; the coordinator's CL-9 consolidation is behavior-identical; the three
accepted findings (CL-8, CL-10, CL-11) match O31. The fix-round delta is exactly scoped —
no unrelated file changed. No new defects found.

## Fix-round delta (verified complete)

Changed vs the reviewed patch state: `review-stage-card.component.ts`,
`review-status-sync.component.ts`, `review-failure-callout.component.ts`,
`review-cause-summary.component.ts`, `review-cause-presentation.ts` (+ the
cause-presentation, cause-summary and status-sync specs), new specs
`review-stage-card.component.spec.ts` and `review-failure-callout.component.spec.ts`,
backend `review-status-sync-read.ts` + `review-query.repository.ts` (CL-9), and
`parity-inventory.md` row 4 wording (CL-11). Every other file in the patch is byte-identical
to the reviewed state, including `review-lane-card.component.ts` (CL-10 accepted) and the
status-sync written branch (CL-8 accepted).

## Per-finding results

| ID | Status | Evidence |
| --- | --- | --- |
| CL-1 (limit-check chip on card) | Resolved | `review-stage-card.component.ts:64-66` renders a warn badge with ShieldOff "Ran without a limit check" when `stage().stop?.limitCheckSkipped`, independent of the cause badge. Spec `review-stage-card.component.spec.ts:26-33` asserts badge text and icon. Consistent with the summary note aggregation (`review-cause-presentation.ts:48-52`). |
| CL-2 (card countdown for usage-limit) | Resolved | `review-stage-card.component.ts:62,82-83,97`: detail via shared `usageResetDetail(resetAt, now)`; `(in <ptah-countdown>)` only when `Date.parse(resetAt) > now`. Spec `:35-47` covers future (countdown + "(in "), past ("Limit reset at", none) and null ("Reset time unknown", none). Matches design 5.1 "Resets 18:00 (in 1h 12m)". |
| CL-3 (sanitized sync.error in retrying/failed) | Resolved | `review-status-sync.component.ts:18,32,40`: error line rendered only when `stale` (retrying/failed), truncated to 160 with full-text `title` via the shared `truncateReviewDetail`; superseded short-circuits before the error branch (`review-cause-presentation.ts:88`). Spec `review-status-sync.component.spec.ts:13-30` asserts line order (label → Retry at → error), 160-cut + title, and error omission for superseded; `:41-45` asserts the error line in the failed state. |
| CL-4 (duplicate sr-only announcement) | Resolved | `review-cause-summary.component.ts:23-32`: both `sr-only` spans removed from cause and note rows; the visible badge label, lanes and detail are now the single accessible text. Spec `review-cause-summary.component.spec.ts:18-29` asserts label/detail present and `.sr-only` absent in both row types. No colour-only cue introduced. |
| CL-5 (callout countdown for past retry) | Resolved | `review-failure-callout.component.ts:15,35`: retry time always shown; countdown gated on `retryAt !== null && Date.parse(retryAt) > now`. Spec `review-failure-callout.component.spec.ts:12-27` covers past (no countdown, exact "Retry after HH:MM") and future (countdown). Numeric `[headingLevel]="3"` retained (`:11`). |
| CL-6 (card reason 160 + title) | Resolved | `review-stage-card.component.ts:67,99` routes `vm.reason` through the same `truncateReviewDetail` helper (`review-cause-presentation.ts:22-24`) used by the cause rows (`:63`); `[title]` binds the full text only when cut. Spec `review-stage-card.component.spec.ts:17-24` asserts exactly 160 visible chars and the full title. Masked non-lens fallback ('Review stage failed', 20 chars) is unaffected. |
| CL-7 (badge at total 0 + ≥16 guard) | Resolved (per O31 scope) | `review-cause-summary.component.ts:17-19` hides the lens badge when `causeLensCount` is null or `total === 0`; `review-cause-presentation.ts:79` returns null at `stages.length >= 16`, the identical guard to `lensCount` (`review-run-metrics.ts:27`), so the two lens counts can no longer disagree on capped runs. Specs: `review-cause-presentation.spec.ts:10-15` (15/16/17 stages), `review-cause-summary.component.spec.ts:30-37` (non-lens-only cause → heading without badge). Residual, outside the O31 fix scope: a notes-only summary still heads "Why lanes stopped" (was in CL-7's problem text, not its fix column) — nit, team-leader call. |
| CL-8 (written-state placement) | Accepted (O31) | Unchanged: `review-status-sync.component.ts:12-13` renders the written row with description + raw `syncedState`. Follow-up polish per O31. |
| CL-9 (duplicated redact regexes) | Resolved | One exported `redactReviewText` at `review-status-sync-read.ts:6-9` with the three patterns character-identical to the removed copy; `review-query.repository.ts:10,41` imports it (`const redact = redactReviewText`) and the old 4-line local copy is deleted. All call sites (`listFindings`, `listPublishedTitles`, status-sync read) unchanged. Behavior identical: `statusRow` types `error_summary` as `string \| null` (`sqlite-review.repository.ts:31`), so the new `typeof === 'string'` guard is equivalent to the old `?.` chain; slice(0, 300) and kind classification unchanged. No new import edge (the module already imported `readReviewStatusSync`). Backend specs unchanged and still valid. |
| CL-10 ("{n} findings" lens-card line) | Accepted (O31) | Unchanged: `review-lane-card.component.ts:13-15,23`. |
| CL-11 (parity row 4 wording) | Resolved | `parity-inventory.md:17` now reads 'Title "PR #N title" with visible "PR #N" (design §9; was sr-only "PR")…' — matches the shipped header. No code change needed. |

## New findings

None.

## Regression checks on the fix patterns

- Future-only countdown guards: card (`stage-card:97`), summary row (`cause-summary:45`)
  and callout (`failure-callout:35`) all use `Date.parse(...) > now`; past/unknown values
  render text without a countdown in every path.
- 160-char title treatment is one shared helper used by cause rows, the card reason and
  the status-sync error line — the same string can no longer render at two lengths.
- Error line appears only in retrying/failed; waiting, written and superseded never show it.
- a11y: no live region, heading level, focus or Escape behaviour touched; the removed
  sr-only spans eliminate a double announcement without removing information.
- Spec changes are purely additive (new `it` blocks + one strengthened `it.each`
  assertion); no existing assertion was weakened or deleted.

## Checks run (lane-permitted only)

| Check | Result |
| --- | --- |
| `npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath <5 changed detail specs + review-run-detail.component.spec.ts>` | 6 suites, 51 tests, all pass, 0 snapshots (matches lane-fix1-report) |
| `npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json` | clean |
| `npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json` (CL-9 files) | clean |
| `npx eslint <10 changed frontend files + 2 backend files>` | 0 errors; 6 `explicit-member-accessibility` warnings (cause-summary, failure-callout, status-sync `run`/`view` properties) — pre-existing pattern, same count as the fix report |

Not run (lane limits): nx typecheck-templates (all new template branches are exercised by
the passing TestBed specs, which compile and render them); SQLite-backed suites (O21,
accepted); Electron visual check (code-level review only — the new chip, countdown and
error-line rendering is verified in DOM specs, not on screen).

## Residual observations (not findings)

- A countdown whose deadline passes while the pane is open holds at "0s" until the run
  input changes — the O26-accepted staleness, now shared by the card and callout; the
  countdown component itself stays live.
- Other pre-existing copies of similar token-redaction patterns exist outside this diff
  (`review-artifact.writer.ts:41`, `review-artifact.reader.ts:56`,
  `review-checks.service.ts:20`); CL-9 covered only the pair this task introduced.
