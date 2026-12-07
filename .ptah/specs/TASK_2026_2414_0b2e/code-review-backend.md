VERDICT: APPROVED

# Independent code-logic review — commit e31d8d4c0c (TASK_2026_2414_0b2e, P5a B1-B3)

Reviewer stance: adversarial, evidence-based. Every hunt item from the brief was traced in the
post-commit source, not just the diff. Focused tests were re-run in this worktree (results below).

## Verification evidence

- `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath task-link-resolver.spec.ts git-task-folder-visibility.service.spec.ts task-index.service.spec.ts` — 3/3 suites, 161/161 tests PASS.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath tasks-rpc.handlers.spec.ts session-rpc.handlers.spec.ts session-organization-rpc.handlers.spec.ts` — 3/3 suites, 547/547 tests PASS.
- `npx jest --config libs/backend/session-organization/jest.config.ts --runInBand --coverage=false --runTestsByPath session-organization.service.spec.ts` — 1/1 suite, 92/92 tests PASS.
- Lint/typecheck were not re-run (lane rules); the implementation notes record PASS for all touched projects, and the jest runs compile the changed sources.

## Hunt item 1 — security of the root admission: CLEAN

`resolveTaskRoot` (`tasks-rpc.handlers.ts:1547`) admits only on exact equality of
`realpath(requested)` vs `realpath(registered worktree path)`, normalised and lower-cased on
win32 (`canonicalPath`, `tasks-rpc.handlers.ts:158-167`). Verified:

- **Traversal / subdirectory**: equality is against the worktree ROOT, so `..` tricks and
  subdirectories fail closed. Tested ("a subdirectory of the sibling", "an unregistered
  directory", "a path that does not exist" → UNAUTHORIZED_WORKSPACE).
- **Symlinks / junctions**: both sides are `realpath`ed, so a link pointing AT a registered
  worktree resolves to the same identity and gains nothing — the returned `root` is the
  REGISTERED spelling (`normalizeWorkspaceRoot(worktree.path)`), never the caller's.
- **Windows case**: lower-cased on both sides; `realpath` also expands 8.3 short names.
- **Write methods**: grep-verified all 20 root-resolution call sites — only the five reads
  (`get` 705, `getDigest` 724, `getArtifact` 754, `readFolderMarkdown` 777,
  `listFolderEntries` 787) use `resolveTaskRoot`; board/sweep/bulkUpdateStatus/create/reindex
  and every other method keep `resolveRoot`. Refusal of write/bulk methods on a sibling root is
  spec'd (`tasks-rpc.handlers.spec.ts` "refuses the sibling worktree").
- **Hygiene worktrees**: skipped in `findSiblingWorktree` (`tasks-rpc.handlers.ts:1585`) and in
  the resolver's candidates (`task-link-resolver.ts:90-92`). A detached-HEAD hygiene worktree
  would slip the branch-prefix check, but it is still a registered worktree of the repository —
  the prefix rule is policy, not a security boundary.
- **Containment below the root**: all five reads bottom out in `ContainedTaskFolder.open`
  (`contained-task-folder.ts:40-58`) — single-segment taskId, lstat-directory per level,
  realpath containment, no-follow bounded reads. Solid.
- Residual (accepted, pre-existing pattern): a TOCTOU swap of the admitted directory between
  admission and read is re-contained per read by `ContainedTaskFolder`, and the RPC peer is the
  local renderer.

## Hunt item 2 — sibling reads stay index-free: CLEAN

- `getDetail` (`task-index.service.ts:455`), `readArtifact` (503), `readFolderMarkdown` (527),
  `listFolderEntries` (543) are pure disk reads; none touches `ensureStarted`, the watcher, the
  README writer or the SQLite store. `TaskDigestService.getDigest`
  (`task-digest.service.ts:148,189`) reads via `openContainedTask` plus in-memory caches only.
  `isTaskMerged` → `statusOverlay.mergedTaskIds` is a read-only set lookup.
- The `scope === 'open'` gate on `ensureStarted` is asserted by specs
  (`index.ensureStarted not.toHaveBeenCalled()`), and the index spec proves a notify on an
  unstarted root creates no watcher and no writes.
- The resolver path calls `index.list(workspaceRoot)` only for the OPEN root — identical to the
  pre-change `findMissingTaskIds` behaviour; `describeWorktrees` is git-list + directory reads,
  no fetch/ls-tree (spec asserts subcommands == ['worktree']).
- `notifyStatusOverlayChanged` gate (`task-index.service.ts:228-231`): both production callers
  (task-end-hook activation, close-out) notify the main root; the gate prevents a
  subscriber-driven `list(sibling)` → `ensureStarted(sibling)` → watcher+README cascade (D18/N1).

## Hunt item 3 — resolver correctness: SOUND, with two low findings

Keying, the removed-worktree deviation, the failure-vs-missing distinction, the unbound-resolver
fallbacks, and the in-flight/refresh cache race are all correct and spec'd (S1.1-S1.6, N2,
20-link single-scan, refresh-overlap identity guard at
`git-task-folder-visibility.service.ts:329-334`). Findings below.

## Findings

1. **Low — stale-cache false "missing" window in the resolver.**
   `task-link-resolver.ts:84-87` uses the cached `describeWorktrees` answer (60 s TTL,
   `git-task-folder-visibility.service.ts:65`) and, unlike `resolveTaskRoot`
   (`tasks-rpc.handlers.ts:1562-1566`), has no `{ refresh: true }` retry. A task folder created
   in a worktree within the TTL can be reported `missing: true` (when main lacks it and
   `listed: true`) until the cache expires — a brief return of the exact symptom this commit
   fixes. Self-heals; strictly better than the pre-change behaviour, which never resolved
   worktree tasks at all.

2. **Low — `pathKey` does not canonicalise symlinks/junctions.**
   `task-link-resolver.ts:48-51` normalises case and separators but not links/8.3 names, unlike
   the admission path's `canonicalPath`. A stored `sessionWorktreePath` spelled through a
   symlink is misclassified as removed (`task-link-resolver.ts:102-106`); if main also holds the
   folder, the link resolves `main-worktree-removed` with `root` = main, so the sidebar reads
   the merged (possibly older) copy while the live worktree has newer documents. Narrow — Ptah
   records the path it registered — but the asymmetry with the admission path is worth a
   comment at minimum.

3. **Low — the notify gate drops the refresh push after a failed first start.**
   `task-index.service.ts:294` un-latches `started` when the first start cannot write the index;
   from then on `notifyStatusOverlayChanged` (228-231) is a no-op for that root. An open view
   that listed during the failed-start window therefore gets no `tasks:changed` after a
   close-out/merge until some other event triggers a re-list. No data is lost — `list()` merges
   the overlay fresh at read time (428-432) — only the push. The doc comment's invariant ("no
   subscriber holds state for such a root") does not hold in exactly this window.

4. **Info — the handlers rely on the resolver's "never throws" contract without a local catch.**
   `session-organization-rpc.handlers.ts:396` and `session-rpc.handlers.ts:854` call
   `resolve()` bare; a throw would fail an already-committed mutation's result or the whole
   `session:list`. The contract holds today (readMainIds catches;
   `worktreeListOutput`/`scanSpecsDir` catch everything because no deadline options are passed
   down), but the S1.6 guarantee is imported, not local. A defensive try/catch returning
   `undefined` answers would make it robust to future resolver edits.

5. **Info — `describeWorktrees` runs with no visibility deadline.**
   `git-task-folder-visibility.service.ts:316-341` passes no `TaskVisibilityCreateOptions`, so
   `withinVisibilityDeadline` (164-170) is a pass-through; git keeps `DEFAULT_GIT_TIMEOUT_MS`,
   but a hung filesystem read (network drive) would hang `session:list`. Same shape as the
   pre-existing option-less `listBeyondWorkspace` path, so not a regression.

6. **Info — test gaps around the security core and the new edges.** Existing coverage is strong
   (traversal/subdirectory/unregistered/nonexistent/hygiene refusal, refresh retry,
   listed:false fallback, no-port fallback, write-method refusal, N2 per-pair resolution,
   S1.5/S1.6, one-scan-per-page, DI resolution). Not pinned by any test:
   (a) win32 case-variation admission through `canonicalPath`'s lowercase branch;
   (b) admission through a junction/symlink pointing at a registered worktree — the realpath
   mechanism IS the security boundary and only plain directories are exercised;
   (c) a `sessionWorktreePath` spelled differently from git's output (trailing slash,
   backslashes, case) in the resolver — `pathKey`'s matching behaviour is unpinned;
   (d) finding 3 (notify dropped after failed start) and finding 1 (stale-cache window).

## Score

**9 / 10.** The admission rule fails closed on every vector I could construct, the index-free
sibling read chain is verified end to end, the resolver's pair-keyed semantics and
failure-vs-missing distinctions are exactly as specified and well tested (800 focused tests
re-run green). Deductions: the two low correctness edges (findings 1-2), the failed-start push
gap (finding 3), and the unpinned win32/symlink admission tests on the security-critical path
(finding 6a/6b).
