**APPROVED**

| Item | Verification |
| --- | --- |
| Major 1 | Fixed for the running pump. `bot-run-pump.ts:275–289,786–823` retries the rejection and returns `PERSISTENCE_UNAVAILABLE` if it cannot commit. Dispatch skips unresolved IDs and retries before claim (`bot-run-pump.ts:398–413,629–652`). Duplicate requests retry cleanup (`bot-conversation.service.ts:192–203`). If the process exits before commit, recovery can dispatch the uncertain reservation (`bot-run-pump.ts:58–68`). |
| Major 2 | Fixed. `bot-conversation.service.ts:487–521` checks the active run and maps only an interrupted outcome during steering to `steered`. Natural completion and failure keep their state and FIFO order (`bot-run-queries.ts:42–46`). A later successful interrupt cannot overwrite a terminal state (`bot-run-pump.ts:300–309`, `sqlite-bot-run-repository.ts:432–436`). |

## Findings

No new blockers or majors confirmed in the reviewed diff.

Both focused Jest suites passed, 36 tests total. Regression coverage includes `bot-run-pump.spec.ts:1131,1206,1306` and `bot-conversation.service.spec.ts:1796,1862,1952`.
