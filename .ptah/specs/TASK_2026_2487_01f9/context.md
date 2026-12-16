# TASK_2026_2487_01f9 — Context

Status: in progress (started 2026-12-16). Created from a memory investigation on 2026-12-14.

## Gate 0.1
- Preference source: user request 2026-12-16 ("use our cli lanes heavily") + memory (lanes in yolo). Mode: `enabled`. Approval: `lane-review`; phases 4-5 implementation additionally wait for user approval.
- Lanes: codex (room, 8% weekly), antigravity Gemini (28%), grok, claude, llama code (room), unsloth intern. kimi AT LIMIT (monthly, resets 2026-12-25 00:00 UTC) - skipped.
- User answers: BYO providers = OpenAI-compatible + Voyage + Cohere + Jina; defaults = medium quality budget; BYO covers memory and code index. See decisions.md.

## Evidence (live system, Ptah uptime ~30 h, 5-6 sessions, each with child sessions and lanes)

Ptah process tree: **5.7 GB RSS**.

| Process | RSS | Notes |
|---|---|---|
| Main process | 1.30 GB | `[anon:v8-sandbox]` 538 MB, `partition_alloc` 205 MB, mmap of `ptah.sqlite` 117 MB |
| ~12 agent CLIs (claude x9, codex x2, agy, grok) | ~2.3 GB | 150-260 MB each; expected per session/lane |
| Renderer | 458 MB | Heap snapshot: only 96 MB JS heap (36 MB compiled code), 2,585 detached nodes (0.26 MB) |
| Embedder worker (ONNX, `ptah-embedder-worker`) | 380 MB | Transient, 5 min idle teardown |
| Watch host (`@parcel/watcher`) | 281 MB | 13,764 inotify watches across 14 worktrees |
| GPU + other utilities | ~0.6 GB | |

Sources: `~/.config/Ptah/logs/Ptah Electron-2026-12-14.log` (64 MB, 439k lines),
`~/.config/Ptah/logs/ptah-hang.log`, renderer heap snapshot
`/home/<user>/projects/Heap-20261214T222200.heapsnapshot`.

## Workstreams

### W1 — TypeScript diagnostics worker runs inside the main process (highest memory win)
- `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.ts:364` uses `node:worker_threads`;
  heap shares the 4 GB V8 cage with main (comment at `:151`). Limits: scoped 1024 MB, unscoped 1792 MB.
- 2026-12-14: 44 scoped runs, avg heap 654 MB, max 1005 MB; 26x "exceeded its memory cap".
- Idle terminate after 60 s (`IDLE_TERMINATE_MS`), but freed pages tend to stay in main RSS.
- Goal: run it in an Electron `utilityProcess` (pattern: tree-sitter, embedder, search, WAL checkpoint workers;
  see `apps/ptah-electron/src/di/tree-sitter-worker-composition.ts`). Keep a worker_threads fallback for non-Electron hosts (VS Code, CLI).
- First confirm with a main-process heap snapshot: add a diagnostic (e.g. `v8.writeHeapSnapshot`) reachable from a debug command.

### W2 — SQLite WAL never shrinks (`ptah.sqlite-wal` = 1.79 GB, DB = 1.78 GB)
- Checkpoints catch up (`walFrames 456269 = checkpointedFrames 456269`) but only `wal_checkpoint(PASSIVE)` runs
  (`libs/backend/persistence-sqlite/src/lib/wal-checkpoint/wal-checkpoint-worker-runtime.ts:62`), and no
  `journal_size_limit` is set (`libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:~110`).
  With readers always open (sessions, search worker, lanes) the WAL never restarts at offset 0, so it grows.
- WAL grew 1.38 GB -> 1.88 GB in one day; ~145 "slow statement" warnings (60+ ms transactions).
- Goal: set `journal_size_limit` (e.g. 64 MB); when caught up, run a bounded `RESTART`/`TRUNCATE` checkpoint
  with a short busy timeout; log the outcome; add a stall test. Also review `mmap_size = 256 MiB`.
- Also check: the DB itself is 1.78 GB — find the largest tables (likely tool events / memory / code symbols) and confirm retention runs (`memory retention run finished: status partial, reason governor-busy` repeats in the log).
- Old `*.pre-migration-*.sqlite` backups in `~/.ptah/state` (170-190 MB each) are never pruned.

### W3 — Embedder, reranker, and code models are out of date
- Current: `Xenova/bge-small-en-v1.5` (embedder, `libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.ts:60`,
  `embedder-worker.ts:148`), `Xenova/ms-marco-MiniLM-L-6-v2` (cross-encoder reranker, `embedder-worker.ts:225`).
  Find the code-search embedding path (code symbol index) and list its model too.
- Goal: research current small local ONNX models (embedding, reranker, code embedding) with quality/size/latency
  numbers; pick replacements; add a re-embed migration (vector dimension change -> rebuild vec0 tables) with progress UI.
- Embedder worker restarted 170 times in `ptah-hang.log` (idle teardown). Revisit idle window / batching.

### W4 — Bring-your-own model APIs for vector memory (new feature)
- Let users choose: built-in local ONNX (default) | local server (Ollama / LM Studio, OpenAI-compatible
  `/v1/embeddings`) | hosted API (OpenAI, Voyage, Cohere, Jina, Gemini, Mistral...) for embeddings and reranking.
- Reuse the existing provider/key storage in Settings > Providers where possible; keys never leave the main process.
- Per-provider vector dimension and index namespace; switching model triggers a re-index, not silent mixing.
- Privacy: hosted providers send memory/code text off the machine; require explicit opt-in per workspace.
- Fallback to local model on API failure/rate limit; budget and timeout reuse the `memory-rerank.ts` deadline logic.

### W5 — Log volume
- Top INFO sources today: `SdkPermissionHandler` 21k, `SessionLifecycle` 12k, `CodeSymbolIndexer` 5.7k,
  `SubagentBudgetMonitor` 4.4k lines. Move per-turn/per-permission routine lines to DEBUG; keep warnings.

### W6 — Renderer minor
- Large tool outputs stored 2-3 times as separate strings (stream events + message state):
  `ptah_inspect` results (~52 KB each), review text, compaction summaries (~104 KB each). Share one copy.

## Out of scope
- Console errors from deleted worktrees and stale sessions: TASK_2026_2488_404a.

## Suggested phases (one PR each)
1. W2 + DB retention/backups pruning (persistence-sqlite)
2. W1 (TS diagnostics to utilityProcess) + main heap snapshot diagnostic
3. W5 log volume
4. W3 research report -> model swap + re-embed migration
5. W4 BYO embeddings/reranker providers (UI + backend), depends on phase 4 abstractions
6. W6 renderer dedupe

| Phase | Task ID | PR | State |
|---|---|---|---|
| 1 | TASK_2026_2487_01f9 | #1887 | in_review |
| 2 | TASK_2026_2487_01f9 | #1888 | in_review |
| 3 | TASK_2026_2487_01f9 | #1883 | in_review |
| 4 | TASK_2026_2487_01f9 | #1901 | in_review |
| 5 | TASK_2026_2487_01f9 | | approved, after phase 4 |
| 6 | TASK_2026_2487_01f9 | #1891 | in_review |

## Lane limits recorded
- 2026-12-16 12:10 UTC: grok (family grok) — weekly usage limit reached, resets in ~2 days (~2026-12-18). Phase 3 moved to `llama code` (ollama-cloud). Skip grok for this run.
- 2026-12-16: llama code (ollama-cloud) — run failed with ECONNREFUSED (connection, not a limit). Phase 3 moved to a second codex lane.
