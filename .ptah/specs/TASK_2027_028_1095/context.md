# Add the host path for remote chat, dormant

Child of the program task `TASK_2026_2589_2d61` (remote machine sessions in the normal chat window). This task is
PR 2 of 4: host contracts through batch C1, dormant, with no visible controls. The "Run on machine" picker is PR 3.

- Plan, design, batch reports and reviews: `../TASK_2026_2589_2d61/` (`batches/*.md`, `decisions.md`).
- Open blockers for PR 3: `../TASK_2026_2589_2d61/batches/C1.md`, "Open items for PR 3".
- Phase table of the program: `../TASK_2026_2589_2d61/context.md`.

## Follow-ups from the last review (low severity, for PR 3)

1. **Plan flip can be lost** (`libs/backend/agent-sdk/src/lib/remote-admission.ts`, `this.recording = { next, planning: null }`, line 647). When the record of change A times out and change B then starts its own record, a plan-mode flip that the CLI reported while A's recording was open is dropped, because A's late `endRecording` is a no-op. `live.planning` can be stale until the next flip; edits stay denied. Fix: carry `planning` over from the previous recording when a new one starts.
2. **Retired lease IDs have no bound** (`libs/backend/remote-machines/src/lib/chat-ipc.ts`, `retire`, lines 703-706; cleared at `dropDocument` line 711 and `dispose` line 945). Left as is on purpose: the set is per document, one short string per closed view, renderer lease IDs are never reused, and the set is cleared when the page reloads. A bound that drops the oldest ID would reopen the repeated-detach hole for that ID, so the bound needs a test and belongs to PR 3 with the picker, when views open and close often.
3. **Plan file exception: limits that remain** (`libs/backend/agent-sdk/src/lib/permission/plan-file.ts`). The exception now covers only a new file, or a file that the result of an edit of the same CLI session proved to be created by it and that is still the same file on the disk. Everything else needs the permission callback. Limits: the claims live in the worker process, so after a restart, or on a file system without a birth time, an existing plan needs the callback; a name is held only between sessions of one worker. PR 3 check with one real CLI turn in Plan, with a second edit of the plan (C1 item 12).
