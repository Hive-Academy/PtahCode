Verdict: APPROVED WITH FOLLOW-UPS

# TASK_2026_2420_ca52 code-logic review, round 3

Both r2 Serious items are fixed in source. I found no new Serious defect and no data-loss path. Four Moderate and Minor follow-ups remain, and none blocks release. This is a source-inspection review. I ran no tests, because the coordinator is running them.

## r2 disposition

| r2 item | Status | Evidence |
| --- | --- | --- |
| R2-1 Serious: eviction drops the active inspector | FIXED | The reader pins its session entry in an effect (`session-task-reader.ts:546-550`). `evict()` skips entries with `pins > 0` (`session-organization-cache.store.ts` `evict`). The queued read after creation, and the one from `resolution`, now check `this.entries.get(id) === entry`, so reads are fenced by slot identity. `resolutionFor` returns `undefined` for a retired entry. The reader treats `undefined` as unknown: `lastWorktreeTaskId`, `recoveringLink` and `state` keep a recoverable card (`session-task-reader.ts:419-500`). There is no spec that mounts a pinned inspector and runs 65 lookups. See F-1. |
| R2-2 Serious: an open-but-removed worktree bypasses the guard | FIXED | `admitGuardedTaskRoot` (`task-root-admission.ts:60-85`) no longer admits by open-folder equality alone. It calls `verifyTaskRootRegistration`, which does a registration-only check (`git-task-folder-visibility.service.ts:337-424`) and denies when `registration === 'removed'` or when a known worktree is not currently `registered`. Provenance is kept host-side in `worktree-registration.ts`: `rememberWorktreeListing`, `rememberOpenedTaskWorktree`, `rememberRemovedTaskWorktree`, and `knownWorktreeOwner`. A directory recreated at a removed worktree's path has no `.git` marker, so `lstat` throws and the result is `removed`. Specs: `tasks-rpc.handlers.spec.ts:4352`, `git-task-folder-visibility.service.spec.ts:233` and `:254`. |
| R2-3 Moderate: nested legitimate workspaces rejected | FIXED | A path inside an ordinary open folder's `.git` directory returns `ordinary` (`git-task-folder-visibility.service.ts:382-384`). Admission then accepts it by containment in an open folder (`task-root-admission.ts:72`). Specs: `:4334` and `visibility.spec:233`. |
| R2-4 Moderate: retry after a null organization | FIXED | `recoveringLink` retains the prior link while the organization is `undefined` in the same context. `worktreeRefreshPeriod` then schedules `WORKTREE_RETRY_MS`, and `state` stays `unknown` with the card visible (`session-task-reader.ts:453-500`). |
| R2-5 Moderate: admission race and Open path | FIXED | The registration check is fenced by file identity before and after, and by the removal epoch (`visibility.service.ts:341-349`, `:418-424`). Admission rechecks identity and exposes `assertCurrent`. Every task I/O handler calls `assertCurrent` around `ensureStarted` and the read. `file-open` now routes flagged requests through `resolveGuardedTaskFile` with `assertCurrent` before `launcher.openFile` (`file-open-rpc.handlers.ts`). Specs: `visibility.spec:254` and `:266`. |
| R2-6 Moderate: scan amplification | FIXED | The guard uses `readRegistration`, which runs a worktree list only. It shares in-flight scans per repository and removal epoch (`registrationInFlight`, key `repository\0epoch`). The sibling task-folder inventory is no longer used for admission. Spec: `visibility.spec:266`. |
| R2-7 Moderate: Windows junction aliases | FIXED | The host canonicalizes every path with `realpath`, in `admitGuardedTaskRoot` and in `canonicalPath`. The renderer no longer filters the fallback by lexical open-path keys; `organizationLink` defers to the guarded host read. `onWorktreeRemoved` now invalidates broadly and ignores the path (`session-organization-cache.store.ts`). Spec: `tasks-rpc.handlers.spec.ts:4334` (junction alias). |
| session-rpc S1 | FIXED per the notes | `review-fixes-r2.md` records the baseline failure. I did not rerun it. |

## Findings

| ID | Severity | File and line | Defect and impact | Suggested fix |
| --- | --- | --- | --- | --- |
| F-1 | Minor | `session-organization-cache.store.spec.ts`, `session-task-reader.spec.ts` | No test covers R2-1's central scenario: a mounted, pinned inspector surviving 65 other lookups. The fix is in source, but a later change to the pin effect could regress it silently. | Add a reader or cache spec that pins one id, performs 65 lookups, and asserts the pinned entry is not retired. |
| F-2 | Minor | `worktree-registration.ts` (`owners`) | Worktree provenance exists only for worktrees listed, opened or removed during this host session. A worktree workspace that was open at app start, was never listed, is removed externally, and has a bare directory recreated at its path would be classified `ordinary` and admitted as a plain open folder. The effect is limited: a read-only look at an empty directory, with no stale task data. Separately, `owners` grows without bound and is never pruned. | Seed provenance from `.git`-file detection for every open folder at startup (`rememberOpenedTaskWorktree` already does this when a folder is opened). Prune on workspace close. |
| F-3 | Minor | `task-root-admission.ts:69` | When `verifyTaskRootRegistration` is absent, admission treats the root as `ordinary`. `resolveGuardedTaskFile` rejects the same case with `root-not-open`. The two paths disagree, but only on a host that registers no visibility service, and known worktrees stay denied there. | Make admission deny when the port lacks the method, or document the difference. |
| F-4 | Minor | `session-task-reader.ts:546` | The pin is taken in an effect, so a short window exists between the first lookup and the pin. Eviction would need 64 other lookups in that window to matter. | None required. |

No Serious or unfixed Moderate defect was found. No new regression was seen in the r2 fix diff: the wire params stay optional, and unflagged reads keep their legacy path (`resolveTaskRoot` branches on `requireRegisteredTaskRoot`).

## Checks run

- Source inspection of `session-organization-cache.store.ts`, `session-task-reader.ts`, `task-root-admission.ts`, `worktree-registration.ts`, `git-task-folder-visibility.service.ts`, `file-link-root-policy.ts`, `file-open-rpc.handlers.ts` and the `tasks-rpc.handlers.ts` diff.
- I grepped the specs for the cases named above.
- No Jest, lint, typecheck or nx runs.
