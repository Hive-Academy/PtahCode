# Code-logic re-review — PR #1703 review-fix commit d7a2c2b82c

Branch: `feat/git-merged-evidence` · Task: TASK_2026_2417_5971 · Date: 2026-12-07
Scope: read-only re-review of commit `d7a2c2b82c` ("fix(task-specs,rpc-handlers,tasks-ui):
address PR 1703 review findings") against the fix table in
`implementation-notes.md` ("PR #1703 review round") and the original CodeRabbit
comments in `.ptah/tmp/rc-1703-full.md`.

## Verdict: APPROVED

All eight valid P2 review comments are fixed correctly, with specs that lock each
fix. No regressions found in the changed code or at any call site. Two minor
findings (one comment-only) and three observations below; none blocking.

## Per-fix verification

| # | Comment | Fix in d7a2c2b82c | Verified |
|---|---|---|---|
| 1 | 4825649756 warm-up latch → empty report | Handler drops the index path entirely; `tasks:gitReconcileReport` always scans carriers read-only (`tasks-evidence-rpc.handlers.ts:85`, `index` dep removed). The latch re-check race and the `index.list()` store-read-failure masking are both structurally impossible now. | ✔ spec "always scans the carriers read-only …" |
| 2 | 4825649824 unreadable carrier reported as complete | `excluded` entries with `reason === 'unreadable'` now fail the report with `CARRIERS_UNREADABLE` (`tasks-evidence-rpc.handlers.ts:88-99`); typed exclusion `missing_title` etc. stays a complete report. New union member documented as report-only (`rpc-tasks-evidence.types.ts:26-31`); no consumer switch exists on `TaskGitEvidenceErrorCode`, additive change is safe. | ✔ specs "returns CARRIERS_UNREADABLE …", "reports a malformed …" |
| 3 | 4825649829 unreadable `.ptah/specs` reported as empty | Scanner sets additive `specsDirUnreadable?: true` on both the `exists()` throw (`task-scanner.service.ts:157`) and the `readDirectory()` throw (`:170`); absent folder still returns a successful empty result (`:159-161`). Only the handler reads the flag; the other two `scan()` consumers (`task-index.service.ts:1043` warm-up, `registry-generator.service.ts:50`) ignore it, unchanged behaviour. | ✔ specs "flags an existing .ptah/specs …", "specs folder cannot be enumerated", "absent specs folder" |
| 4 | 4825649837 task-token ending boundary | `TASK_TOKEN_RE` gains closing `\b` (`git-evidence-classifier.ts:71`). `TASK_2026_2412__draft` no longer matches `TASK_2026_2412`; ids before punctuation/whitespace/newline still match (spec pins both). | ✔ spec "rejects a prefix of a longer word token …" |
| 5 | 4825649850 failing refresh spawns git per request | New `retryAfter` map (`git-merged-evidence.service.ts:82`): `peekStrong` only schedules a background refresh when due **and** past `retryAfter` (`:127`); failure sets `now + EVIDENCE_REFRESH_MS` (`:138`, `:141`), success clears it in `recordPeek` (`:156`). Last good strong set is untouched on failure (0d.8). Explicit `read()` stays unthrottled by design. | ✔ specs "throttles background retries …", "throttles a never-read root …" |
| 6 | 4825649865 unvalidated `origin/HEAD` | `baseBranch` now probes every candidate (`origin/HEAD` target, `main`, `master`) with `rev-parse --verify --quiet <ref>^{commit}` and returns the first that resolves, sha included (`git-merged-evidence.service.ts:206-224`); dead `revParse` removed. Dangling `origin/HEAD` falls through to local `main`. | ✔ spec "skips an origin/HEAD that names a deleted remote branch …" |
| 7 | 4825649899 digest cache blind to deciding-commit move | New `TaskIndexService.mergeObservation()` returns `{merge, git}` from one read (`task-index.service.ts:574-579`); the digest signature adds `decidingCommit(merged, taskId)` (`task-digest.service.ts:228-231`) and the projection reuses the same observation (`:316`), so signature and projection can never pair different commits. `mergeKnowledge` kept as a thin wrapper (back-compat, spec at `:2054`). | ✔ spec "misses the cache when the deciding git commit moves …" |
| 8 | 4825649939 feed drops `'overlay'` | `TasksChangedFeed` accepts `'overlay'` (`tasks-changed-feed.service.ts:19`). `notifyStatusOverlayChanged` maps upper-cased git ids to listed folder names via one store read, unknown ids pass through, store failure → `[]` (`task-index.service.ts:265-279`). Consumer sweep confirmed: `TasksStore` raw relay refreshes on any reason (`tasks-store.service.ts:1185-1212`); chat inspector matches `folderNames` exactly (`session-task-reader.ts:284-294`); `session-auto-link` (`:333`), `task-end-transition-detector` (`:289`), Electron activation (`:190`) ignore `'overlay'`; `tasks-rpc.handlers.ts:1630-1636` broadcasts every reason verbatim; the feed is the only reason validator in the repo. | ✔ specs "publishes an overlay push", "maps upper-cased overlay IDs …", "widens to the whole root …" |

Non-P2 comments (4825649878, 4825649885, 4825649904, 4825649917, 4825649927 —
P5a-owned files) were correctly left untouched.

## Findings

| # | Severity | File:line | Issue | Evidence | Fix |
|---|---|---|---|---|---|
| 1 | Minor | `libs/backend/task-specs/src/lib/task-index.service.ts:262-263` | The comment claims a store-read failure returning `[]` means "subscribers treat [it] as the whole root, so no view misses the change". That is only true for `TasksStore`. The chat inspector — the subscriber this mapping was added for — treats a *present-but-empty* `folderNames` as "not my folder" and skips: `session-task-reader.ts:293` (`[].includes(folder)` is false → early return). Only an *absent* `folderNames` refreshes unconditionally (pinned by `session-task-reader.spec.ts:604-613`, which has no empty-array case). Impact is limited to the store-failure path and matches how the inspector already handles `reindex` pushes with `folderNames: []` (pre-existing on main), so this is a wrong rationale, not a new regression. | Code trace above; reader spec cases "absent folder names → refresh: true", "an unlisted task folder → refresh: false" | Either reword the comment ("whole root for board consumers; the chat inspector skips, same as `reindex`"), or make the failure path fire without `folderNames` (inspector refreshes on absent), or add an empty-array refresh case to the reader. Non-blocking. |
| 2 | Minor | `libs/backend/task-specs/src/lib/git-evidence/git-merged-evidence.service.ts:213` | Candidate duplication: when `origin/HEAD` short-resolves to exactly `main` or `master`, `candidates` contains that branch twice (e.g. `['main','main','master']`). Harmless — the loop returns on the first successful probe, so the duplicate is only probed when the branch does not resolve, adding one extra 10 s-timeout git call in an already-failing path. | `configured === 'main'` ⇒ `['main','main','master']` | Dedupe with `[...new Set(candidates)]`. Optional. |

## Observations (no action required)

- **Report cost (accepted tradeoff):** `tasks:gitReconcileReport` now always parses
  every carrier (`TaskScannerService.scan`, O(carriers) file reads) instead of
  reading the derived SQLite index. On-demand report only, documented decision in
  `implementation-notes.md:192-194`; scan results are fresher than the store and
  carrier parity is spec-pinned (`carrierStatus: 'in_review'` used raw).
- **`retryAfter`/`peeks` lifetime:** both maps grow per root with no eviction —
  identical lifecycle to the pre-existing `peeks` map; bounded by the number of
  workspace roots a session touches.
- **`mergeObservation` reads git evidence even when close-out already matched**
  (`task-index.service.ts:577`): the read is only needed when the verdict is
  `'git'`. This is identical to the old `mergeKnowledge` behaviour, and the digest
  path strictly improves from two git reads to one, so no regression — a future
  micro-optimization only.

## Checks run (focused only; NODE_OPTIONS=--max-old-space-size=6144, --runInBand)

- Jest: task-specs `git-merged-evidence.service.spec` + `git-evidence-classifier.spec`
  41/41; `task-scanner.service.spec` + `task-status-overlay.spec` 42/42;
  `task-index.service.spec` + `task-digest.service.spec` 130/130 (index 104, digest 26 —
  matches notes); `git-merged-evidence.integration.spec` 4/4; rpc-handlers
  `tasks-evidence-rpc.handlers.spec` 10/10; tasks-ui `tasks-changed-feed.service.spec`
  4/4. Total 231 passed, 0 failed.
- `tsc --noEmit`: `task-specs/tsconfig.spec.json` 0 errors;
  `rpc-handlers/tsconfig.spec.json` 0 errors (needed 6 GB — first run hit a V8 heap
  abort, matching the notes); `shared/tsconfig.lib.json` 0 errors;
  `tasks-ui/tsconfig.spec.json` shows the same 12 pre-existing errors as the notes
  (component specs + shared BigInt targets) — none in files touched by this commit.
- ESLint on all 16 changed/new .ts files: 0 errors, 4 warnings, all pre-existing or
  deliberate (the handler's `preserve-caught-error` rethrow is documented in the
  notes; `task-scanner.service.ts:150` `no-useless-assignment` exists unchanged at
  the parent commit; `max-lines` and a spec non-null assertion pre-date the commit).

## Residual risk

None identified beyond finding 1's failure-path staleness (inspector only, same as
main's `reindex` handling) and the accepted always-scan cost. The renderer
`'overlay'` delta path and badge remain the deferred P2.B4 renderer half, as scoped.
