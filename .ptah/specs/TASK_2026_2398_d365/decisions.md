# Decisions

| Date | Decision | Evidence | Source |
|---|---|---|---|
| 2026-12-04 | Root cause: serial `captureFingerprints` pass inside the rebuild clock, before the scanner clock | research-report.md (measured 98% of start); live Electron run totalMs 11429 vs ~282 ms sub-timers; research-review.md confirms task-index.service.ts:859/874/876 | codex lane + claude review |
| 2026-12-04 | Proposed fix scope: option 3 (drop duplicated outer lstat) + option 1 (4 bounded workers) + `fingerprintMs` timer; decide lazy baselines (option 2) from the next live measurement | research-review.md: option 1 alone ~11 s -> ~5 s, 1+3 safe together | claude review |
| 2026-12-04 | Option 3 (drop outer lstat) not done: needs a platform-core FileSystemProvider contract change | implement-report.md | codex lane |
| 2026-12-04 | Review moderate (4-worker cap is per root; up to 2 active roots => 8 workers, no global bound) recorded as follow-up, not fixed: cannot break lane config or lose data | code-logic-review.md | claude review |
