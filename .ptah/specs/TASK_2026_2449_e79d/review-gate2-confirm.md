# Gate 2 scoped confirmation · TASK_2026_2449_e79d

| Item | Status | Evidence |
|---|---|---|
| 1 · Candidate set and count | Resolved | `implementation-plan.md:1221–1250,1922–1927,1951–1960,2082` uses the opening count for dialog copy only. Acceptance freezes the fresh candidates and N. An empty set announces “No finished sessions to close” without dispatch. Each close rechecks eligibility. |
| 3 · Lookup budget | Resolved | `implementation-plan.md:1209–1217,1265–1280,2017` uses the computed facts map for needs, finished counts and rechecks. The production spec retains the limit of 50 total index reads for 50 tiles. |
| Minor · Call assertions | Resolved | `implementation-plan.md:1950–1955,2032` asserts `clearFinishedView` at opening and confirmation, then `clearFinishedCheck` once before each dispatch. |

The edits agree with `task-description.md:535–546` and `design-spec.md:123,355–357`. The plan preserves per-tab refusals and announces actual closures once using the confirmation count and known skip reasons (`implementation-plan.md:1178–1188,1239–1249`).

APPROVED
