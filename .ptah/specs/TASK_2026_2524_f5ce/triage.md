# Triage — TASK_2026_2524_f5ce

Checked against the worktree base (`origin/main` at `48074c7019` plus 3 docs commits).
Evidence is `file:line` in this worktree.

| # | Item | Verdict | Evidence | Size | Plan |
| - | ---- | ------- | -------- | ---- | ---- |
| 1a | 2473 F1: `GitInvalidRefError` reported as retryable close-out PR lookup failure | Valid | `apps/ptah-electron/src/di/task-end-hook-composition.ts:584` (catch returns `lookupFailed: true` for every error); throw source `libs/backend/vscode-core/src/services/git/git-ref-guard.ts` via `github-pr-status.reader.ts`; consumers `task-close-out.namespace.ts:188`, `task-pr-reconcile-scan.ts:119-128` | S | Classify `GitInvalidRefError` in the adapter catch as `{ kind: 'unknown' }` (no `lookupFailed`), so the namespace takes the refusal path and the scan schedules no continuation. Tests in adapter spec; namespace and scan specs stay green. Batch A |
| 1b | 2473 F2: existing close-out run keeps its first worktree path on retry | Valid (partial) | `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts` `getOrCreateCloseOut`: path is replaced only when the stored path is the main-root placeholder (the `else if` branch) | S-M | Accept a replacement worktree path/branch for an existing linked run when the worktree and branch steps are both still `pending`/`refused` (never `running` or completed). Preserve done steps. Store spec with a concrete old path. Batch A |
| 2 | 2477: `toolUseSummary` ignores `toolUseUnknown` | Valid | `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts:714-721` counts only `supportsToolUse` | XS | Count unknown separately; "N models · tool use unknown" when all unknown, append "· K unknown" when mixed. Spec + visual check. Batch B |
| 13a | Usage-tile vs no-source branch rule (design-spec vs parity-inventory conflict) | Still open, **needs product decision** | `decisions.md` row 13a: the two task documents disagree | M | Not built. Reported to the parent |
| 13b | Ring fill uses `measuredPercent`, bar uses synthetic `percent` | Still open, **needs design decision** | `decisions.md` row 13b; reviewer says acceptable only if the design intends it | S | Not built. Reported to the parent |
| 13c | Ring has no cue for estimated/aged window | Already fixed (estimated), aged covered by the stale badge | PR #1835 (`21a65fe0c8`, `14883d55c9`): `plan-limit-ring-row.component.ts:38` renders "Estimated usage", `:80-86` gates it; `statusBadgeFor` returns `staleBadge` for aged rows (`plan-limit-badge.component.ts:107`). No dimming of the ring itself, which is a design choice | — | None. Mark covered by #1835 |
| 14a | Rail renders no tile for an available windowless API-key owner | Needs product decision | `decisions.md` row 14a (give the owner a tile or an explicit "not shown here" notice). The rail was reworked as concept "Dials" in TASK_2026_2492 since | M | Not built. Reported to the parent |
| 14b | Missing-API-key copy differs between Analytics (retryable) and rail (structural) | Needs product/copy decision | `decisions.md` row 14b | S | Not built. Reported to the parent |
| 15, 16, 20 | Fixed in PR #1833 | Already fixed | `decisions.md` rows 15, 16, 20 | — | None |
| 17 | Estimated reading below near-limit gets the healthy "OK" badge | Valid | `plan-limit-badge.component.ts:113` `row.tone === 'ok' && !row.dimmed && row.percent !== null` has no `stripes` check. The original deferral reason (an estimate-only ring would be wordless) no longer holds: PR #1835 added the "Estimated usage" text on the ring row (`plan-limit-ring-row.component.ts:38`) | S | Do not show the healthy badge for `row.stripes`. The lane must check every consumer of `statusBadgeFor` shows the estimate word where the badge is dropped; if one does not, keep that surface unchanged and report. Batch B |
| 18 | Design-preview scenarios can pass with no card rendered | Valid | `apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.shot.ts` waits only for the panel and `aria-busy` (lines 37, 83); the rail scenario waits for the section | S | Add a card-present assertion per owner state in both files. Opt-in tooling, never in CI. Batch C |
| 19 | Stale badge says "older than 15 minutes" for a provider-marked stale reading | Needs contract decision | `window-state.ts:260`, `limit-badges.ts:171`; the fix needs a new reason field on `LimitRowVm` (contract change) | M | Not built. Reported to the parent |
| 21-24 | Rows #21-#24 | **Not found** | `decisions.md` ends at row #20 on this worktree and on `origin/main` (87 lines); the PR #1833 thread has no such rows; no other spec file lists them | — | Cannot triage. Reported to the parent |
| #1806 | Keep failure cause beside stale card notice | Valid | `libs/frontend/chat-ui/.../plan-limits/provider-limit-card-vm.ts` `notice = [hitNotice, input.notice \|\| reasonNotice ...]`: `input.notice` replaces `reasonNotice` | S | Append `reasonNotice` to `input.notice` unless it already contains the cause. Spec. Batch D |
| #1807 | Mixed lane groups hide configured account cards | Valid | `stats-limit-view-model.ts:~93` adds every `run.quotaOwner.key` to `represented` before the group renders; a "Multiple accounts" card shows none of them | S | Mark an owner represented only when its card shows that owner (single-owner group). Spec with two accounts of one provider. Batch D |

## Batches (file-disjoint)

- A (backend): `apps/ptah-electron/src/di/task-end-hook-composition.ts` + spec, `sqlite-task-end.store.ts` + spec.
- B (ui): `provider-model-picker.component.ts` + spec, `plan-limit-badge.component.ts` + spec (libs/frontend/ui).
- C (e2e tooling): `plan-limits-cards.shot.ts`, `plan-limits-rail.shot.ts`.
- D (chat-ui): `provider-limit-card-vm.ts` + spec, `stats-limit-view-model.ts` + spec.

## Needs the user (not built)

13a, 13b, 14a, 14b, 19, and the missing rows 21-24.
