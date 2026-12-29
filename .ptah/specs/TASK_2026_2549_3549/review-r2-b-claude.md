# Code Logic Review, round 2, lane B (Pi fork and rewind): `TASK_2026_2549_3549`

Score 6/10. Assessment: NEEDS_REVISION. 0 blocking, 1 serious, 6 moderate, 3 minor.

Paths: `pi/` means `apps/ptah-electron/src/di/pi/`. Checks: `pi/pi-history.spec.ts` run here, 36 passed. Other specs not rerun. The findings come from reading the code; none was reproduced by a new test. Windows and macOS were not run.

## Serious

### S1. A rewind can stop half done and then cannot be repeated

- Where: `pi/pi-checkpoints.ts:151-154`, `:208-227`; `libs/frontend/chat/.../chat-view.component.ts:2133-2135`.
- Scenario: Pi edits `a.ts` and `b.ts`. `b.ts` then becomes read-only. Both preview passes open with `O_RDONLY`, so both pass. The write pass restores `a.ts`, then fails to open `b.ts`. The user sees only "Rewind failed: Changed or unsafe files: b.ts". Nothing says that `a.ts` was restored. A retry refuses the whole batch, because `a.ts` no longer matches `afterHash`.
- The same applies to a full disk during the in-place write (`:163-176`): the file is left partly old and partly new.
- Smallest fix: in the preview of a real rewind, open with the same flags as the write (and check the parent is writable for a delete). In `restore`, treat a file that already equals `before` as done. Name the restored files in the error.

## Moderate

### M1. A failed or stopped write blocks every rewind that includes it

- Where: `pi/pi-operations.ts:148-156`, `pi/pi-checkpoints.ts:158`, `:200-203`.
- Scenario: the checkpoint is written before the worker writes. The write fails or the turn is stopped. The file still equals `before`, not `after`, so the whole batch is refused. A later good edit of that file also breaks the chain check.
- No data is lost.
- Smallest fix: skip a file whose content already equals `before`. In the chain, when the next row has the same `before` as the previous row, drop the previous row.

### M2. One partial checkpoint append disables rewind and fork for that chat

- Where: `pi/pi-checkpoints.ts:72-73`, `:92-98`.
- Scenario: the disk fills during an append. The partial line stays. `read` throws on it, and later appends are joined to it. Rewind and fork (which copies checkpoints) then fail for ever.
- Smallest fix: note the file size before the append and truncate back to it on error. In `read`, ignore an unterminated last line.

### M3. Checkpoints have no size bound

- Where: `pi/pi-checkpoints.ts:118-120`, `:72`, `:128-132`.
- Scenario: each edit stores the whole old file (up to 1 MB). 200 edits of a 500 KB file give about 100 MB. Rewind and fork read it all synchronously in the main process. A very large file cannot be read as one string.
- Smallest fix: store the full `before` only for the first change of a file in a user turn, and a `beforeHash` for the later ones.

### M4. Checkpoints keep stored keys that the journal redacts

- Where: `pi/pi-checkpoints.ts:119`, `pi/pi-history.ts:1483`.
- Scenario: Pi edits an env file that holds a provider key. The raw key is copied into `userData/pi/history`, and again into each fork. The file is private (0600) and is deleted with the chat.
- Smallest fix: if `redactText(original) !== original`, record the change as not restorable (like bash) and do not store the text.

### M5. One missing workspace folder stops all Pi fork, rewind and delete cleanup

- Where: `pi/pi-branch.ts:85`.
- Scenario: a second open folder was deleted or is on an unplugged drive. `realpathSync` throws for it. The delete path only logs a warning, so the journal and checkpoints stay on disk.
- Smallest fix: skip a root that cannot be resolved, as `pi/pi-composition.ts` already does in its history root check.

### M6. "Rewind failed" after the files were already restored

- Where: `chat-view.component.ts` (commit, then `forkSession` at `:2143`), `pi/pi-branch.ts` (`createPiChoiceCopier`).
- Scenario: the key of the chat's provider was removed, or its endpoint changed, since the last attach. The dry run passes and the files are restored. The fork then fails with "Pi journal: mismatch". The message does not say that the files changed.
- Smallest fix: in this branch of the renderer, add "Files were restored" to the error for Pi (or check the choice in the dry run).

## Minor

- m1. `pi/pi-checkpoints.ts:199` keys files by exact string. On Windows and macOS, two spellings of one file make two entries, and the rewind is refused. No data is lost. Fix: compare by device and inode, or lower-case the key on those systems.
- m2. Only bash sets the "cannot be restored" warning. Writes by other tools (MCP tools, spawned agents) are not mentioned.
- m3. `PiHistoryError` reaches the RPC catch as an uncoded "Failed to fork session: Pi journal: busy" and is sent to Sentry. Fix: map it to `RpcUserError` with a shared code.

## Answers

1. Data loss: no path found that overwrites or deletes content Pi did not write. A changed file, a user-changed file that Pi created, a symlink, a swapped parent symlink, a hard link, a path outside the root and a broken edit chain are all refused. BOM and CRLF are restored from the raw text; the expected CRLF form matches Pi's rule. Dry run changes no workspace file (it only creates the journal lock file, and the history folder if absent). Defects: S1, M1.
2. Fork: the source journal and checkpoints are only read. The cut ends the turn, keeps later revisions, and keeps only earlier checkpoints. No grant is copied; only the choice, under the new owner. A failed choice copy, checkpoint copy or metadata write removes the new journal (a `.lock` file remains). Attach of a cut fork was checked by reading and the existing spec, not live.
3. RPC checks: the same session id check, workspace authorization and account gate run first, then ownership is checked in the metadata, the journal and the saved choice. `rewindFiles` stays host-only and `forkSession` shared, as for Claude. The relaxed message id check applies only to Pi and is used only for comparison. Non-Pi sessions take the same SDK calls; only the order of authorization and message id validation changed.
4. Windows and macOS: undefined open flags combine to a number. Private mode is skipped on Windows. The stored workspace path keeps the caller's spelling, so the hashes match. See m1. Not run on either system.
5. Removal: checkpoints are deleted with the journal. See M3, M4, M5.
6. Renderer: for Pi, rewind is enabled when idle, there is no "delete original" box, and a failed commit stops the fork. Other providers keep their old behaviour. See M6.

## Check of the fixes

Assessment: NEEDS_REVISION. 0 blocking, 1 serious, 3 moderate (M3 rest, N2, N3), 3 minor. No path was found that loses or overwrites a user's content. `pi/` means `apps/ptah-electron/src/di/pi/`. Run on Linux: `pi-checkpoints` 7, `pi-operations` 24, `pi-gate` 81, `pi-history` 37, all passed. The RPC and renderer specs were not run. Windows and macOS were not run.

### Old findings

- S1: fixed. All files are checked for write access before the first write (`pi/pi-checkpoints.ts:254-263`, `:335-361`), each restore is an atomic rename (`:206-226`), a restored file is skipped on retry (`:250`), and the error names restored files (`:346-353`).
- M1: fixed. A file equal to `before` is skipped (`pi/pi-checkpoints.ts:250`); the last preimage is accepted (`:252`, `:304-310`).
- M2: fixed. A partial line is truncated before and after a failed append (`pi/pi-checkpoints.ts:109-134`) and ignored on read (`:70`).
- M3: partly fixed. The full text is stored once per file per user turn (`pi/pi-checkpoints.ts:173-176`). There is still no total bound, and `read` loads the whole file synchronously as one string (`:69`).
- M4: fixed. A protected change stores only the path (`pi/pi-history.ts:1489-1499`, `pi/pi-checkpoints.ts:160-163`), and that file is excluded and named (`:287-290`, `:320-330`).
- M5: fixed. A root that cannot be resolved is skipped (`pi/pi-branch.ts:85-92`).
- M6: fixed. The message starts with "Files were restored" when a commit ran (`chat-view.component.ts`, Pi branch of `!forkResult.isSuccess()`).
- m1: fixed for existing files, by reading only (`pi/pi-checkpoints.ts:141-152`, `:173`, `:293`).
- m2: fixed. The warning names shell commands and other tools and is always returned (`pi/pi-checkpoints.ts:273-274`, `:324`).
- m3: fixed. `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/pi-branch.ts:17-58` maps the errors; `session-rpc.handlers.ts` rethrows `RpcUserError` for fork and rewind.

### Protected folders in auto-edit (`RUNS_CODE`, `confirm`)

The normal spellings of `.git`, `.husky`, `.vscode`, `.idea` and `.claude` show a card, in any letter case. A link that points into one of them is followed and also shows a card. The renderer and the approval presentation do not answer the card by themselves. Three spellings or layouts still write with no card.

The wait for the card keeps the checks: after the reply, `checkCommit` runs, then `execute` checks the resolved path, the file identity, size, time and content again before it records the checkpoint (`pi/pi-operations.ts:151-164`). A mode change or the 120 s limit cancels the request (`pi/pi-gate.ts:334-375`).

### New findings

- N1, serious (Windows). Scenario: an auto-edit chat writes `VSCODE~1/tasks.json`, `HUSKY~1/pre-commit` or `CLAUDE~1/settings.json`. On a volume with 8.3 names these are the real folders. `canonical` uses the JavaScript `realpathSync` (`pi/pi-operations.ts:70`), which keeps the short name, and `RUNS_CODE` (`:124-125`) knows only `git~1`. No card is shown. The regex result was checked here; the Windows resolution was not run. Smallest fix: build the tested path with `realpathSync.native` of the existing part, which returns long names.
- N2, moderate (all systems). Scenario: `.vscode`, `.claude` or `.husky` is a link to another folder in the workspace (for example `.claude -> ai/claude`). `confirm` tests only the resolved target (`pi/pi-operations.ts:178-180`), so a write to `.claude/settings.json` shows no card. Smallest fix: also test `relative(roots[0], requested)`; keep the test of the target.
- N3, moderate (macOS, not verified on macOS). Scenario: `.vſcode/tasks.json` or `.huſky/pre-commit` (U+017F) folds to the real folder on a case-insensitive APFS volume; HFS+ also ignores characters such as U+200C in `.git`. The regex matches neither. Smallest fix: test `path.normalize('NFKC').replace(/\p{Cf}/gu, '')`. `realpathSync.native` from N1 also covers existing folders.
- N4, minor. The atomic restore gives the file a new inode, so owner, ACL and extended attributes are lost. A crash in `replace` leaves a `.pi-<uuid>` file with the old content in the workspace (`pi/pi-checkpoints.ts:206-226`).
- N5, minor. No test in `pi/pi-gate.spec.ts` covers `confirm` in auto-edit mode.
- N6, minor (scope note). Other files that can start programs show no card in auto-edit, for example `.mcp.json` and `*.code-workspace`. They are outside the stated folder list.

## Coordinator response

- **S1, M1, M2, M4 to M6, m1 to m3:** fixed by the lane and confirmed above.
- **M3:** the repeated copies are gone. No total limit was added, because a silent limit would remove the user's way back. The data goes away with the chat.
- **N1, N2, N3 and the two other file names:** fixed in `pi-operations.ts`. The host tests the requested and the final path after normalization, and any Windows short name shows the card. Tests added, including the gate.
- **Owner, ACL and extended attributes after a restore:** accepted. The content and the mode are restored.
