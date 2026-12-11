VERDICT: REVISE

Round 2 review of Revision 1 of `implementation-plan-addendum-worker.md`. Read-only. Nothing was built or run.
The revision resolves most of round 1. It introduces 1 new Serious issue (the heartbeat) and 3 smaller ones.

## 1. Round 1 findings

| # | Round 1 finding | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Gating on the current state and health | Resolved | W6 (plan lines 298-360) keys on `caughtUpAtMs IS NULL`. This is sound. `saveImportStatus` keeps omitted fields (`usage-cursor-repository.ts:229-238`, the `provided()` flags). `recordImportError` writes only `state`, `lastError` and `lastPassAtMs` (`usage-reconciliation.service.ts:441-445`). So `caughtUpAtMs` survives an `error`. Batch 20 adds a pinning spec. Health now only adds notes. |
| 2 | A stale `caught-up` undercounts | Not resolved | The tail design is right, but its watermark is wrong. See N1. |
| 3 | `esm-bundle-gate.spec.ts` and `test.dependsOn` | Resolved | Plan W3 lists 6 places. Batch 23b holds `project.json` and the gate spec, with the gate spec in its checks. This matches `esm-bundle-gate.spec.ts:154-164, :244-268` and `project.json:582-592`. Packaging is correct: `electron-builder.yml:28-29` ships `**/*`. |
| 4 | Repository identity backfill | Resolved, with N3 | `onPassChanged` is wired to `runOnce` (`repository-identity-backfill.service.ts:81`, single-flight). Batch 24 has the spec. |
| 5 | `reflect-metadata` import order | Resolved | Guard first, then `reflect-metadata`, then everything else. Composition spec cases are added. |
| 6 | A3 and WAL checkpoint inside a commit | Resolved, with N2 and a note | `wal-autocheckpoint-pragma.ts` exists. Batch 18b adds an opt-in perf spec on `node:sqlite` (same engine family). That is acceptable. The byte-budget rule is only as binding as someone running the perf spec. |
| 7 | Batch table | Resolved | `expected-resolvable.ts` is moved into Batch 24. The batches are file-disjoint and have 6 files or fewer. 23b has 2 files and 24b has 5. 18b only creates a file in persistence-sqlite. Order is 23, then 23b, then 24. |

## 2. New issues

### N1. Serious: the heartbeat advances `lastPassAtMs` past data that is not yet imported
- Evidence:
  - Plan Component 4, "Heartbeat": the service writes `lastPassAtMs = now` at the end of every
    pass for providers that have caught up.
  - W6's tail window starts at `lastPassAtMs - 10 min`, and the tail is skipped when
    `now - lastPassAtMs < 2 min`.
  - A pass is partial. It visits at most 16 files and 4 MiB (`usage-reconciliation.service.ts:99-102,
    :337, :357`). A cycle spans many passes, each with a continuation delay. A file that gained
    data after the cycle's earlier scan of it is not re-read until the next cycle reaches it.
  - `completeCycle` already writes `lastPassAtMs: now` at the cycle end (`:473`).
- Scenario: a provider has 300 session files. A pass at 12:00 covers files 1-16 and writes
  `lastPassAtMs = 12:00`. A turn is appended to file 200 at 11:50. It is not in the ledger. The
  tail starts at 11:50 only because of the 10 min overlap. If the cycle is slower than 10 min (a
  big Grok or OpenCode history, a locked DB, a worker restart) the tail starts after the missing
  turn, and the turn is neither imported nor read live.
- Impact: this is the silent undercount from round 1 finding 2, again. It is worse because the
  number looks fresh, so the `stale` note and the tail skip both say "nothing to read".
- Fix:
  - The coverage watermark is the start time of the last completed cycle (`cycleStartedAtMs`
    in `completeCycle`), not the end of any pass.
  - Do not heartbeat mid-cycle. If a fresh signal is wanted, write a separate "worker alive"
    field and keep the watermark separate.
  - The tail then spans at most one cycle plus the overlap. That is a bounded live read.
  - Add specs: a multi-pass cycle with new data in an unvisited file is still in the tail.

### N2. Moderate: the tail never reads the part of the window before the import horizon
- Evidence:
  - `IMPORT_HORIZON_MS` is 90 days (`usage-reconciliation.service.ts:109`). `windowStartMs` is
    `firstPass - 90 d` (`:475`).
  - In ledger mode the live reader covers `[max(since, lastPassAtMs - 10 min), until)` only.
  - Revision 0 had the same hole, but the plan now leaves it explicit.
- Impact: if the dashboard can query a window longer than 90 days, the first catch-up drops the
  older months that the base live reader showed. The status carries `coverageStart` only as a
  label.
- Fix: confirm the maximum range in the dashboard. If it is longer than 90 days, extend the live
  reader to `[since, windowStartMs)` with the same `match: 'any'` dedupe. Otherwise state the
  limit in the status reason.

### N3. Moderate: the debounced backfill can run continuously during a long import
- Evidence: plan W3, and `onPassChanged` (lines 635-648). The debounce is "at most once per 30 s
  after a `changed: true` pass". During a first import, passes with `changed: true` repeat every
  few seconds for hours. `runPass` pages all unresolved rows with git probes. Its probe cache is
  local to each run (`repository-identity-backfill.service.ts:92`).
- Impact: this is not the "same cost as the hourly pass". It is a near-continuous main-thread
  read, probe and write loop competing for the write lock with the worker. It contradicts D17's
  spirit.
- Fix: make it trailing-edge (run after N quiet seconds, with no `changed` pass) or use a floor
  of 5 min between runs, plus one final run when the worker reports an idle pass. Add a spec for
  the cadence.

### N4. Minor: the tail dedupe depends on A4 and has a small cross-call race
- A4's check (one fixture through both the live source and the collector) is the right test.
  Its ±1 s fallback is fine.
- The aggregate read and the dedupe check are separate reads. A turn imported between them is
  dropped from the tail and absent from the aggregate. It is one turn, and it self-heals on the
  next call. Document it.

## 3. Specific questions

- `caughtUpAtMs` gating: sound, apart from N1 and N2. There is no double count in live mode,
  because replay rows are excluded. There is none in ledger mode, because the tail drops any
  turn that a live or replay row already holds.
- WAL change: no starvation and no unbounded WAL growth.
  - `PASSIVE` never blocks writers.
  - The main connection keeps its default auto-checkpoint on `sessions.sqlite`
    (`session-store-database.ts:15-20`), so checkpoints still happen there.
  - A dead or idle worker leaves checkpointing to the main connection.
  - The WAL file does not shrink without a close or a `TRUNCATE`. After a big import it can stay
    large on disk until the app closes. Minor. A kill after the 2 s wait leaves frames for the
    next open to recover, which is safe.
- Batches 18b and 23b: file-disjoint, correctly placed, and checked. 18b is opt-in
  (`PTAH_PERF_SPECS=1`), so CI will not enforce A3. That is acceptable if the batch report
  records the numbers.

## 4. Required before approval
1. Fix N1 (the watermark). The other findings are Moderate and can be taken in the same
   revision: N2, N3.
