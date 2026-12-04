# TASK_2026_2398_efcf — review runs fail with `git-timeout` (partial-clone lazy fetch)

## Symptom
Reviews tab: runs fail `Failed in Context · Git operation timed out (git-timeout)`, auto-retries stop.

## Root cause (verified on git 2.43.0, checkout `remote.origin.promisor=true`, `partialclonefilter=blob:none`)
`ReviewWorktreeService.create()` first runs `git cat-file -e <headSha>^{commit}` (60 s limit).
When the PR head commit is not local, git lazily runs
`git -c fetch.negotiationAlgorithm=noop fetch origin --filter=blob:none --stdin`
(pack header ~168k objects = whole history, no negotiation). It exceeds 60 s, the step is killed,
`timedOut` is treated as fatal (`ReviewGitTimeoutError`) and the intended targeted fallback
`git fetch --no-tags origin +refs/pull/N/head` never runs. Killed lazy fetches leave
`.git/objects/pack/tmp_pack_*` garbage (105 files / ~755 MB seen).

## Ruled out
`GIT_NO_LAZY_FETCH`/`--no-lazy-fetch` (git >= 2.44 only), `-c remote.origin.promisor=false`,
`-c protocol.allow=never`, `-c remote.origin.url=<bad>` — none stopped the hang on 2.43.

## Design
Never look up a possibly-missing commit before fetching:
1. Run `git fetch --no-tags origin +refs/pull/N/head` first (180 s). A timeout here is `ReviewGitTimeoutError`.
   A non-timeout, non-zero fetch result (offline etc.) is tolerated: continue to step 2.
2. Then `git cat-file -e <sha>^{commit}` with a SHORT timeout (10 s). Exit 0 -> proceed.
   Non-zero, `unavailable`, OR timedOut -> `ReviewGitHeadMissingError` (NOT git-timeout): after a
   fetch, a hang here means the sha is no longer on the PR ref (PR advanced) and git is lazy-fetching.
Keep `isRepositoryRootGitCommand` allowlist in `apps/ptah-electron/src/services/review/review-command-runner.ts`
unchanged (both commands are already allowed with exactly these argv shapes).

## Out of scope
Re-cloning the checkout, `git prune` of tmp packs (user's machine), worktree-add behaviour.
