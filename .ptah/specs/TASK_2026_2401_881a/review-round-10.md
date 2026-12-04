# Review round 10 — Codex ledger model lookup

Verdict: **REQUEST_CHANGES**

Scope: round-9 behavior in the uncommitted tree on `fix/pricing-usage-providers` at `c5fb84389b`. Round 8 stays the approved baseline in `review-round-9.md`. This pass reads the current `codex.source.ts`, `codex.source.spec.ts`, `usage-summary.service.ts`, and `usage-summary.service.spec.ts` bodies and checks them against `fix-round-9-report.md`. No source or spec file was edited.

Skills: `ui-ux-designer` and `angular-frontend-patterns` are not in this session. This round does not change UI. The `review` skill's GitHub orchestrator does not match this lane's single markdown deliverable.

Checks, on this Windows host:

- `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts` — 2 suites, 48 tests, 0 failed, 32.2 s.
- `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` — exit 0.
- `npx eslint` on the four round-9 files — exit 0, 0 errors, 1 warning at `usage-summary.service.ts:279` (`sourceAborted` unused). The round-9 report already records that warning.

A separate Node probe, using the same `createReadStream` options as `readRolloutModel`, truncated a head fixture to 128 MiB in 2 ms, stopped after 16,384 bytes, observed `stream.closed === true` before the caller continued, and deleted the file immediately.

## Findings

### 1. Medium — a failed sibling rollout still confirms the native id

- File: `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:50`
- Also: `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:59`

`readLedgerModels` merges every successful `readRolloutModel` for a filename id (`:49`). A throw while opening or reading one match is swallowed (`:50-53`) and the walk continues. After a full non-aborted walk, any truthy model for that id is written into the process-lifetime map (`:56-64`).

That is incomplete evidence. The newest copy is the file Codex is most likely to have open, and the walk visits newest days first. If that copy throws and an older copy returns `gpt-5`, the id is cached as `gpt-5`. A later successful read of the newer file cannot change or clear it until eviction at 20,000 entries or process exit. The round-9 report says an unreadable id stays eligible for a retry, and that only confirmed results are cached. `null` (two models, or two files that disagree) correctly skips the cache via `if (!model) continue`. A throw does not.

`codex.source.spec.ts:61-80` covers two different ids, one of which throws. It does not cover two files that capture the same id.

Suggested fix: remember every id whose open or read threw, and skip the cache write for those ids. Keep returning a model already accepted from a readable sibling for the current call. Add a fixture with the same native id in two day folders, force one stream to error, and assert the second `readLedgerModels` opens the failed path again.

### 2. Low — the 128 MiB fixture reserves the full size on NTFS

- File: `libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts:47`

`fs.truncate(file, 128 * 1024 * 1024)` finished in 2 ms in the probe, and the Jest file passed, so the test is not timing-bound. `GetFileInformationByHandleEx` `FileStandardInfo.AllocationSize` was 134,217,728 bytes. On this NTFS volume the extension is a full reservation, not a sparse hole. Linux `ftruncate` on ext4/xfs leaves a hole; Windows CI pays 128 MiB of free space until `afterEach` deletes the temp directory. The early-stop assertion only needs the file to be larger than one 16 KiB chunk. The cap test at `:83-93` already uses a 512 KiB file and expects `bytesRead === 256 * 1024`.

Suggested fix: truncate the early-stop fixture to just over 256 KiB, or mark the handle sparse (`FSCTL_SET_SPARSE` plus a zero range) before using a 128 MiB logical size. Keep the `bytesRead < 256 * 1024` assertion.

## Checked

### Filename match

`rolloutThread` (`codex.source.ts:15`) anchors `rollout-YYYY-MM-DDTHH-MM-SS-`, captures the remainder before `.jsonl`, and requires an exact `missing.has(threadId)` (`:44-45`). A shorter requested id does not match a longer suffix (`…-abc` does not select `…-abcd.jsonl`). The capture is not an `includes` test. `session_meta.payload.id` must still equal that capture (`:145-148`); a filename hit whose payload id differs returns `undefined` and does not enter the merge. `usage-summary.service.spec.ts:613-647` still covers `wrong-id` / payload `different-id`, two models on `conflicting`, and a missing file. That test passed.

The replay collector's `ROLLOUT_RE` lowercases a trailing UUID. This lookup compares filename and payload with case-sensitive equality. Codex session ids used by the live ledger are lowercase UUIDs in the standard timestamp filename, which this pattern captures whole.

### Bounded head stream

`createReadStream` uses `end: MODEL_HEAD_BYTES - 1` (inclusive 256 KiB), `highWaterMark: 16 * 1024`, and the caller signal (`codex.source.ts:135`). Returning from the `for await` closed the fd before the async function resolved in the probe (`destroyed` and `closed`, immediate `fs.rm` succeeded). `bytesRead` stayed 16,384 after the early stop. The cap spec's exact 256 KiB expectation passed on Windows. A final line is parsed only when `bytesRead < MODEL_HEAD_BYTES` (`:164`), so a record cut by the cap is left unread.

The first chunk that already contains a verified id and at least one model returns immediately (`:161-162`) after every complete line in that chunk has been applied. A second model that begins in a later chunk inside the 256 KiB head is not treated as a conflict, and a single model from the first chunk can be cached. `fix-round-9-report.md` states that stop rule and that later model changes are outside this lookup. Two models in the same small head still become `null`; the summary spec's `conflicting` row stayed `__unattributed__`.

### Conflict, cache, and home

Disagreement across files sets the id to `null` (`:49`). `null` and a missing id are not stored (`:59`). The map records only after the walk finishes with the signal still live (`:56`), so an abort returns whatever was already found and leaves the cache unchanged. Eviction drops the oldest inserted key at 20,000 (`:60-63`). `home` is fixed in the constructor (`:26`) and the map lives on that instance (`:25`). A second `CodexSource` for another home has its own map.

### Per-file and directory errors

A bad file is skipped (`:50-53`). `readRolloutDirectory` turns `ENOENT` into an empty day and rethrows other directory errors (`:169-175`). The spec expects `ENOTDIR` when `sessions` is a file (`codex.source.spec.ts:98-101`). That test passed here.

### Five-second budget and the parent signal

`takeBudget` (`usage-summary.service.ts:71-73`) returns `AbortSignal.timeout(ms)`, or `AbortSignal.any([parent, deadline])` when the RPC signal exists. The lookup uses that signal both as the `readLedgerModels` argument and as the `untilAborted` deadline (`:159-160`). `CODEX_MODEL_BUDGET_MS` is 5,000 (`:21`). Source reads keep their own 10 s controllers (`:77-98`). On this path, an aborted model signal adds `Codex model lookup time budget` and does not price the legacy rows (`:161-166`). A parent abort still selects ledger `time-budget` at `:234` before the valuation-reason sentence. `usage-summary.service.spec.ts:675-696` aborts the mocked 5 s signal from a microtask and still expects the Antigravity row to be `model-priced`. That test passed. Node 24 / Electron 44 provide `AbortSignal.any`.

### CI timing

The deadline spec does not wait 5 s. The cold-lookup spec's 5 s `AbortSignal.timeout` did not abort; the suite exited 0. The error spec injects a stream error instead of `chmod`, which matches a host where the test process owns the file. Jest compared the retry map as `accepted` then `unreadable`, which is the cache insertion order from the `Set`, independent of `readdir` order.
