# TASK_2026_2261_63e3: bots program context

## Phase table

Updated 2026-12-29 by TASK_2026_2695_12f6. Check open pull requests before you trust a state.

| Phase                                      | Task ID             | Pull request                                                                                                        | State                                                    |
| ------------------------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 1: audit, record and manual editor         | TASK_2026_2274_eb79 | #1433                                                                                                               | merged                                                   |
| 2a: bot-private memory ownership           | TASK_2026_2391_c203 | #1649                                                                                                               | merged                                                   |
| 2b: conversation, run history and rollover | TASK_2026_2642_0d0c | #2084                                                                                                               | in review (delegation from a chat to a bot is not in it) |
| 3a: schedules and dispatch                 | none yet            | none                                                                                                                | not started                                              |
| 3b: gateway messages and approvals         | none yet            | none                                                                                                                | not started                                              |
| 4: agent bot drafts and team builder bots  | TASK_2026_2695_12f6 | PR 1 (tools, draft store, review card) not open yet; PR 2 (team builder) and PR 3 (legacy designer adapter) planned | in progress                                              |

Side fix: #1848 (`fix/bot-workspace-root-casing`, legacy workspace-root casing on Windows) is open.
