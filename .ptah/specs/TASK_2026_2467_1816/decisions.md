# Decisions - TASK_2026_2467_1816

| # | Decision | Basis | Consequence |
| --- | --- | --- | --- |
| 1 | Align to the provider-card term `Needs key`, not the reverse. | Issue #1816 text; TASK_2026_2464 task-description T7/P6 approved `Needs key` as the one term for an absent key. | One term for one state across both surfaces. |
| 2 | Keep the status `kind: 'needs-key'` and `tone: 'warning'` unchanged. | Issue says "do not change behavior"; only the label is wording. | Icon, ink, Sign in action and grouping all stay as they are. |
| 3 | Update fixture labels in the lanes-table specs too, not just assertions derived from production code. | They all model the same needs-key status of the same table; leaving them stale keeps the old term discoverable by grep and contradicts the alignment. | Larger but purely textual diff; no test intent changes. |
| 4 | Update the e2e harness assertion but do not run e2e. | Parent brief: update entry files that assert the text; e2e is out of scope. | The harness spec is verified by lint/typecheck only; CI e2e will confirm. |
| 5 | Do not rewrite historical `.ptah/specs/**` documents that mention the old wording. | Task folders are records, not live code; repo rules keep them read-only. | Old term remains only in history, which is expected. |
| 6 | No visual check. | Pure wording change: no template, style or rendering component changed. | Parent brief explicitly waives the visual check for this alignment. |
