# Code-logic review — TASK_2026_2418_e311 (P3 doctor batch + hygiene, B1–B3)

Reviewer: Ptah code-logic lane. Scope: the UNCOMMITTED working-tree diff on
`feat/task-doctor-batch` (stacked on unmerged PR #1697). B4 (renderer dialog) is
out of scope. References: implementation-notes.md (this folder);
`task-staleness-phase0` spec TASK_2026_2412_64ac — batches.md (P3 §), Comp 7/8/9
of implementation-plan.md, decisions.md rows 15/46, task-description.md
§0c.1–0c.7 / §X1.1–X1.4.

## Verdict

**APPROVED** — 2 LOW findings, 2 NITs. No blocking issues.

The destructive-git surface — the highest-scrutiny area of this phase — is
implemented to plan Comp 7 / D6 and is proven by tests, including a temp-repo
integration spec that runs real git: guards 1–5 each refuse independently, both
deletion paths use compare-and-delete `git update-ref -d <ref> <expected-oid>`
(never `branch -D`), `abortPrepared` is reachable only through a process-local
prepare token, the only force-removal sits behind four guards, and every
failure direction fails closed. User-facing refusal/failure messages carry no
absolute paths and no raw git output (the adapter's specs assert both).

## Focus-area audit (per lane brief)

| Area | Result |
|---|---|
| Hygiene adapter guards 1–5 | Each refuses independently; spec `task-hygiene-git.adapter.spec.ts` it.each over 12 refusal cases asserts guard name, no `update-ref`, no removal, no path in message. Integration spec re-proves push-without-`-u` and dirty-worktree refusals against a real repo. |
| Compare-and-delete | `deleteBranch()` (`task-hygiene-git.adapter.ts:444-458`) runs `update-ref -d refs/heads/<branch> <expectedSha>`; unit spec asserts the expected sha in args; integration spec asserts the branch is gone and the commit still reachable by sha. No `branch -D` anywhere (spec asserts). |
| `abortPrepared` scope | Token from a process-local `Set`; forged token refused (`guard: token`, spec). Identity re-validates stamp/branch/baseSha/path; tip must equal `baseSha`; worktree HEAD must be on the branch; only then `removeManagedWorktree(force:true)` + compare-and-delete. `commit()` releases the token, so a committed worktree can never reach this path. |
| No force / no `-D` | `discardCommitted` uses `removeManagedWorktree(force:false)` (guard 5 lives in the helper: lease, lock refusal, dirty/untracked refusal, junction unlink before `git worktree remove`). |
| Refusal on any git failure | Guard 4 fails closed: `for-each-ref` non-empty or errored, upstream exists, any other branch contains the commit, base unreadable, or `merge-base --is-ancestor` exits ≠ 1 (covers ≥128 errors) → `DISCARD_REFUSED`. `merge-base` git errors reuse the "already on base" wording — misleading text, safe direction (observation, not a finding). |
| `addManagedWorktree` startPoint (F14) | Trailing optional `options?: { startPoint }`; `resolveCheckoutBase` verifies `startPoint` instead of `HEAD` when creating; `worktree add -b <branch> -- <path> <sha>` and the recorded pending-checkout `baseSha` follow; existing callers unchanged (tsc green on both call sites' projects). Spec covers default HEAD and explicit start point. |
| Argument injection / path containment | Every git call is an argument array. `commit()` validates each path: under `.ptah/specs/`, no `..` segment, not absolute (`task-hygiene-git.adapter.ts:234-241`); service builds paths by join. Stamp is regex-gated (`^\d{8}-\d{6}$`) before any ref/string interpolation in prepare/discard/undo/describeBatch. RPC params are zod `.strict()` with size caps; `folderName` goes through `isSingleTaskPathSegment` in the writer; roots go through `resolveRoot` (open folder only + `isAuthorizedWorkspace`). |
| Error-message hygiene | Adapter `refused()`/failure messages audited — none embed paths or stderr (stderr goes to the logger). RPC `guard()` rethrows `RpcUserError`, logs the original, and surfaces a generic message (spec: "ENOENT D:/secret/path" never reaches the renderer). Deliberate exception per Comp 9: the `rollback-refused` item names the worktree. |
| Doctor batch logic (`task-doctor.service.ts`, `task-writer.service.ts`) | `planCarrierRepairs` is read-only, sorts deterministically, skips dot folders, drops proposals that do not re-parse (0c.6) and unparseable-YAML carriers. `replaceCarrier` re-reads before write and refuses `TASK_CONFLICT` on byte mismatch; `INVALID_CARRIER` is checked before any write; per-carrier serialization via the existing `carrierMutations` funnel. PI-3 resolved per decisions.md row 46: `notify` only on `replaceCarrier`/`adoptFolder`; `updateStatus`/`updateMetadata` untouched. |
| Batch service (`task-hygiene-batch.service.ts`) | Plan reads only, TTL 15 min, one-shot apply, deduped row ids, X1 chunking oldest-first under `queueCap` (skipped `queue-cap`), per-row previewed-bytes compare (`changed-since-preview`/`not-on-base`), one failing item never aborts the batch (X1.4), commit subject + `Ptah-Hygiene:` trailers per Comp 9, empty apply and commit failure → `abortPrepared` only (never `discardCommitted`, F4.2), rollback refusal reported as a `rollback-refused` item, Undo/diff re-derive via `describeBatch` with host-subject + trailer-shape checks and the recorded-sha equality check in-process, Undo hidden when `published`. |
| RPC schemas / allowlist / auth / DI | Zod strict schemas for all four methods; `RpcMethodRegistry` + runtime `RPC_METHOD_ENTRIES` allowlist both extended; manifest `tasksHygiene` entry with `requires: []` (null port answers `HYGIENE_UNAVAILABLE` on hosts without the adapter); `phase-4-handlers.ts` registers the singleton and names it in the logged list; `expected-resolvable.ts` lists both tokens; `register.ts` binds the null port only when not already registered; composition rebinds one adapter instance (`useValue`) reading settings lazily through `TASK_END_TOKENS.SETTINGS_READER` and running git through `SDK_PROCESS_SPAWNER` when bound. |

## Findings

| # | Severity | File:line | Issue | Evidence | Suggested fix |
|---|---|---|---|---|---|
| 1 | LOW | `libs/backend/task-specs/src/lib/task-doctor.service.ts:481` | In the frontmatter-block branch, `proposal.title` is `headingTitle \|\| folderName`, but when the carrier already has a frontmatter `title:` (hasTitle true) the repaired carrier keeps that title (`updateFrontmatter` does not patch it). The proposal metadata ("Title the repaired carrier carries", interface doc ~line 140) then disagrees with the repaired carrier for frontmatter-branch repairs with no `# heading` — the dialog row shows the folder name instead of the real title. | Fixture `TASK_2026_893_6b26` in the spec has `title: Arabic` in frontmatter and no body heading; `proposedText` retains `Arabic` while `proposal.title` would be the folder name. The spec's per-fixture title assertion only runs for `no-frontmatter` fixtures, so this is untested. Display-only; no acceptance criterion violated. | In the frontmatter branch, prefer the parsed frontmatter title when `hasTitle` (extract from the js-yaml data already available via `parseTaskFile`/matter), else `headingTitle \|\| folderName`. |
| 2 | LOW | `libs/backend/task-specs/src/lib/task-doctor.service.ts:449-500` + `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:186-188` | A carrier with a valid status but a missing/invalid title parses as excluded `missing_title`; the repair fixes the title but records an empty `defects` list. Consequences: (a) the row's `changes` list is empty, so the dialog lists a repair with no defect chip (0c.1 says each listed carrier shows its defect); (b) a terminal `proposedStatus` is not counted for X1 because `defects.some(d => d !== 'bom')` is false, even though deviation 4's rationale (an excluded carrier appears on the board after repair) applies. Both directions err safe (fewer runs; 0c.6 still holds via the re-parse check). | `DoctorBatchCarrierDefect` has no title value, so the planner cannot express the defect; `becomesTerminal` gates on non-`bom` defects. Not one of the nine §1.3 shapes; narrow edge. | Add a `title-missing` value to `DoctorBatchCarrierDefect` (shared union, `changes`, and count it in `becomesTerminal`), or explicitly skip such carriers in P3 and leave them to a later phase with a documented decision. |
| 3 | NIT | `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.ts:180` | `throw new Error('The task hygiene batch failed unexpectedly.')` omits `{ cause: error }`; eslint `preserve-caught-error` warns (the only new-code warning in the diff). The original is logged server-side first, so nothing is lost from logs — only the thrown error's cause chain. | Sibling `bots-rpc.handlers.ts:122` throws with `{ cause: error }`; eslint output shows 8 warnings, 0 errors, 7 of them pre-existing (verified against `git show HEAD` line counts and the composition file's pre-existing warnings). | Add `{ cause: error }` to match the sibling pattern and clear the warning. |
| 4 | NIT | `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:561-567` | If `abortPrepared` refuses after `removeManagedWorktree` succeeded but compare-and-delete failed (adapter guard `branch-moved` — ref moved between the tip check and `update-ref`), the reported item says the worktree "could not be removed; remove it by hand", which misdescribes the residual state (worktree gone, branch kept). Requires an in-process racing writer to the same repo; message-only. | Adapter tip check (`task-hygiene-git.adapter.ts:286-289`) runs before removal; `deleteBranch` (:444-458) throws `branch-moved` after a successful removal. | Pass the `HygieneError` message through (adapter messages are already sanitized), or word the item generically, e.g. "The hygiene worktree or branch could not be fully removed; finish by hand." |

Observations (not findings): `unpublishedProblem` maps a `merge-base` git error to the "already on the base branch" message — misleading wording, fail-closed refusal; `describeBatch` propagates `PREPARE_FAILED` when the base is unreadable, which `verifyBatch` surfaces as `GIT_HISTORY_UNREADABLE` (Undo/Diff unavailable) — fail-closed; both acceptable.

## Acceptance mapping

- **0c.1** — `planCarrierRepairs` + nine §1.3 fixtures with exact `proposedText`; defects/status asserted per fixture. ✔ (finding 1/2 are display/taxonomy gaps only)
- **0c.2** — adoption rows carry `evidence: { kind: 'adoption', inferredStatus, inferredFrom }`; adopt writes `status_inferred: true` (service spec asserts both). ✔
- **0c.3** — plan reads only; spec asserts no `writeFile` and no `prepare` during plan. ✔
- **0c.4** (as amended by Comp 9) — subset apply writes only selected rows in the worktree; open root byte-identical (snapshot spec); reversibility via `tasks:hygieneUndo` → guarded `discardCommitted`. ✔
- **0c.5** — folder names never renamed; spec asserts no `rename` call. ✔
- **0c.6** — every `proposedText` re-parses (per-fixture `parseTaskFile` assertions); `planCarrierRepairs` drops any proposal that does not. ✔
- **0c.7 / X1.1** — `plannedCloseOutRuns` = min(terminal defaults, queueCap), 0 when hook disabled; spec asserts 4, capped 2, and 0. ✔
- **X1.2** — chunking with queueCap 2 and 3 terminal rows (rest skipped `queue-cap`, oldest first); hook-disabled applies without chunking. ✔
- **X1.3** — `autoRemoveMergedWorktreeAndBranch` cannot fire: the hygiene branch has no session link (per plan; no session link is created anywhere in this diff). ✔
- **X1.4** — failed items listed with reason/message; batch continues and commits the rest. ✔
- **Comp 7 acceptance** — guards refuse independently; `update-ref -d` carries the old sha; unknown token refused; push-without-`-u` → `DISCARD_REFUSED`; main checkout `git status` unchanged after prepare → commit → Undo; existing `addManagedWorktree` callers unchanged (default-parameter addition; tsc green). ✔
- **PI-3 (row 46)** — `notify` added only to `replaceCarrier`/`adoptFolder`; `updateStatus` and `updateMetadata` untouched, matching the decision over plan Comp 8's wording. ✔

## Checks run in this review (this worktree, focused only)

| Command (jest: `--runInBand --coverage=false --runTestsByPath`, `NODE_OPTIONS=--max-old-space-size=6144`) | Result |
|---|---|
| task-specs `hygiene/task-hygiene-batch.service.spec.ts` | 24 passed |
| task-specs `task-doctor.service.spec.ts` | 36 passed |
| task-specs `task-writer.service.spec.ts` | 26 passed |
| rpc-handlers `handlers/tasks-hygiene-rpc.handlers.spec.ts` | 8 passed |
| rpc-handlers `host-profile/manifest.spec.ts` | 12 passed |
| shared `types/rpc/host-source-registry.contract.spec.ts` | 5 passed |
| vscode-core `utils/worktree-node-modules.spec.ts` | 13 passed |
| ptah-electron `di/task-hygiene-git.adapter.spec.ts` | 24 passed |
| ptah-electron `di/task-hygiene-git.adapter.integration.spec.ts` (real git, temp repos) | 4 passed |
| ptah-electron `di/task-end-hook-composition.spec.ts` | 34 passed |
| `tsc --noEmit` — task-specs lib+spec, rpc-handlers lib, shared lib, vscode-core lib+spec, ptah-electron app+spec | all exit 0 |
| `eslint` (24 changed/new files) | 0 errors, 8 warnings (7 pre-existing; finding 3 is the only new-code warning) |

Not run (per lane rules / out of scope): `npm run verify`, any nx target, build/serve/e2e;
`@nx/enforce-module-boundaries` (eslint skipped it — no project graph; CI lint covers);
`degradation-audit` / `di-lint` (nx/pre-push only); `resolve-handler-plan.spec.ts`
(known OOM history, unrelated to this diff); `container.smoke` / `rpc-surface`
(implementer ran them: 101/20 passed). Full CI remains the final gate.

## Deviations confirmed against implementation-notes

All eight P3.B2 deviations are implemented as documented (`resolveBase` on the port,
`{ok}|{ok:false,error}` wrapping, `closeOutHookEnabled`, `becomesTerminal` BOM
exception, body lifting with unchanged bytes, Electron handler registration,
`ageDays` from `mtime`, `commitsRead: 0`). P3.B3 matches its notes, including the
second-pass no-source-change check.
