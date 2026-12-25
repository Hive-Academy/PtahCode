REVISE

## Major

1. **A live turn is reported as interrupted.** `apps/ptah-electron/src/di/pi/pi-history.ts:1146-1166,481-493`

   Read the chat from a second view while a tool is awaiting approval. The offline reader skips the writer lock and always allocates an array for `rows`. That makes `(lock || rows)` truthy even with a live writer. Replay invents a cancelled result for each pending tool and an interrupted completion. The actual operation may still finish. The read leaves disk unchanged, so a later read can contradict the first one.

   Consult the host's writer state for this binding before synthesizing an end. Return the committed prefix with the turn open while a writer owns it, or return busy when ownership is uncertain. Test the same unfinished journal with a live writer and after that writer disappears. Keep the existing single end for a persisted stop.

2. **The offline journal open can block Electron main before validation.** `apps/ptah-electron/src/di/pi/pi-composition.ts:716-725`, `apps/ptah-electron/src/di/pi/pi-history.ts:783-787,987-999`

   A damaged profile with a FIFO at the expected journal path and an existing index can hang opening a saved chat indefinitely. The synchronous read-only open waits for a writer before the regular-file and inode checks run. Also, the directory check is separate from both path lookups. Final-component no-follow does not pin the previously checked parent. The offline path skips the private Pi parent check in `pi-connection.ts:137-145`.

   Use a nonblocking no-follow open and verify the descriptor is a private regular file before reading. Pin the validated private Pi and history directories for both lookups using the existing Linux descriptor pattern. Test non-regular files and a changed parent. I found no direct cross-chat disclosure from changing a native ID alone.

## Moderate

3. **Recovery silently hides a damaged final record.** `apps/ptah-electron/src/di/pi/pi-history.ts:724-740,1171`, `apps/ptah-electron/src/di/pi/pi-composition.ts:720-725`

   A valid completed turn followed by a bad final checksum looks exactly like a clean journal. The loader sets `corruptTail`, but composition returns only `.stream`. An unterminated suffix breaks the loop without setting a warning at all. The new assertion in `pi-history.spec.ts:220-225` expects identical output for both tails. A subsequent writable restore can truncate the suffix without the reader ever learning that history was lost.

   Surface a fixed recovery notice alongside the verified prefix for a damaged final record or abandoned partial write, as required by `implementation-plan.md:291`. Distinguish an in-progress append first. Assert the notice and unchanged disk contents.

4. **Restart can pass after unsolicited or duplicate work.** `apps/ptah-electron-e2e/src/specs/chat/pi-live.main.ts:157-170`, `apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts:294-299,356-360,372-374,405-407,413-433`

   If reopening repeats the prior inference or tool call before the recall prompt, the restart fetch hook allows it and the test takes its baseline after the work. Even two completed recall turns satisfy the greater-than check. Counting one journal file and finding old answers does not establish a single continuation of the original journal.

   Capture the journal identity and counts before closing. Compare them on restart and immediately before sending, with zero new inference requests or tool results during reopen. Require exactly one new completed prompt turn on the same journal and one new recall answer. Keep identity comparisons in memory.

5. **The final shutdown falls outside the leak check.** `apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts:643-675,683-685`, `apps/ptah-electron-e2e/src/specs/chat/pi-live.main.ts:299-303`

   A log flushed during the second app's shutdown can contain sensitive data while the test reports a clean scan. The last scan runs inside the app before close, then the test removes the profile. A late detection by the in-process output monitor also cannot change the already returned result.

   Keep output monitoring through process exit and run a final setup-owned scan of the disposable files after close, before cleanup. Return only aggregate results and retain unconditional cleanup. Exercise this with a synthetic value written at shutdown.

6. **Compaction summaries appear as ordinary assistant answers.** `apps/ptah-electron/src/di/pi/pi-history.ts:423-424,540-542`

   Reopen a compacted chat. The projection identifies a summary as compaction, then the fallback emits its full text as an assistant delta. A user can mistake the model's internal summary for a reply. Emit a distinct, fixed compaction notice and keep the full summary in the SDK restore context. Test replay of a compacted turn followed by a normal answer.

## Evidence and limits

- Reviewed the 20 tracked files in the uncommitted HEAD diff. Excluded untracked files from the change review. Used the requested background documents for context.
- The router, metadata, journal index and stored owner checks reject ordinary workspace and chat mismatches. The policy change accepts descendants while the bridge and operation resolver still receive the selected workspace. I found no broader tool root, reasoning-field exemption from serialized byte or capacity checks, or arbitrary provider text in the new public error mapping.
- Focused Jest passed 213 tests in eight suites, including Electron history, composition and inference (83), RPC history, open requests and failures (59), and platform file settings (71).
- Static review only for the live probe, filesystem races, crash timing and rendered behavior. No app, build, e2e, real provider, keyring, credential or full compatibility checks. No type-check or lint run.
