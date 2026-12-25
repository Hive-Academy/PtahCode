REVISE

# Review of implementation-plan.md (TASK_2026_2589_2d61)

The architecture is sound: explicit tab target, one durable admission before the engine, negotiated profile 2, two numbered log views. The citations are very accurate, the waves do not overlap, and the merge barrier holds. The plan is not ready to hand to lanes. Two batches would not compile when merged, the quit question cannot appear on the most common Linux quit path, and several shared files and contracts have no owner.

| Severity | Count |
|---|---|
| Blocking | 2 |
| Serious | 11 |
| Moderate | 8 |
| Minor | 4 |

All fixes are edits to the plan. None needs a new design round. One simplification (S-A) needs the user's decision.

**Method.** I read the plan, requirements and decisions, and sampled the design spec, design re-review 1, the inventory and the research. I expanded every write set with a script and compared it with the disk, the other batches, each wave and the three barrier branches. I checked about 60 anchors by reading the code, and 531 line anchors of the call index with a script. I ran no builds, tests or SDK probes. E0 results were not final, so I did not use them. Paths use the plan's root letters.

## Blocking

### B1. T1 and Q0 cannot merge green: the remote-access method registry has no owner
- **Plan:** rows T1 (line 340) and Q0 (line 347). Q0 says nine files "keep the registry, allowlist and fixtures atomic".
- **Evidence:**
  - `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts:702` ends with `as const satisfies Record<RpcMethodName, RemoteMethodPolicy>`. A new RPC name without a row is a type error. No batch writes any file in `remote-access`.
  - `libs/backend/cli-engine/src/lib/rpc/rpc-surface.spec.ts:106-135` lists every `machines:*` method as absent on the CLI host. No batch owns that list.
  - The registry also decides browser reach. `machines:session.start` and its neighbours are `SHARED` (lines 484-496). Copying a neighbour's row for `machines:chat` would open profile 2, Full Auto included, to the remote browser. The plan denies that at line 235.
- **Change:**
  - Add `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts`, its spec, and `libs/backend/cli-engine/src/lib/rpc/rpc-surface.spec.ts` to **T1** and **Q0**.
  - State the values: `'machines:chat': HOST_ONLY` and `'config:chat-waits': HOST_ONLY`.
  - Add `remote-rpc-gate.spec` as an extra check. Q0 must decide if the CLI host serves or excludes `config:chat-waits`.

### B2. Closing the last window on Linux or Windows quits before anyone can be asked
- **Plan:** Q2 (line 357) guards `before-quit` "with authenticated window reply", and line 274 intercepts `E/main:378-420`.
- **Evidence:**
  - `apps/ptah-electron/src/windows/main-window.ts:103` handles `close` without `preventDefault`, so the window is destroyed.
  - `apps/ptah-electron/src/main.ts:519-523` and `services/tray/tray.service.ts:344-348` then call `app.quit()` from `window-all-closed` on every non-darwin system.
  - `before-quit` therefore fires with no renderer. The outcomes are a silent quit (breaks 12.8 and the draft protection of 12.4) or, with the plan's "handle lost renderer and stay open", an app that runs without a window. The user's PC is Linux.
- **Change:**
  - Add `E/windows/main-window`, its spec, and `E/services/tray/tray.service` to **Q2**.
  - Contract: the last window's `close` event is prevented and enters the same single-flight quit decision as `app.quit()`. The window is destroyed only after the decision. If the renderer is dead, use a native main-process dialog built from the durable main ledger. Never stay open without a window.
  - Add tests for window X, tray Quit, menu Quit, `reloadWindow` relaunch (`electron-platform-commands.ts:44-49`) and OS session end, which stops nothing.

## Serious

### S1. The new preferences cannot be saved
- **Plan:** Q1 and Q3 save close, quit and wait preferences. No row owns the setting keys.
- **Evidence:** `C/handlers/settings-rpc.handlers.ts:288-293` refuses every key for which `isFileBasedSettingKey` is false. The allow-list is in `libs/backend/platform-core/src/file-settings-keys.ts:105,598`, which is in no write set. The plan does not name any key.
- **Change:** Name the keys, for example `remoteSessions.onClose`, `remoteSessions.onQuit`, `chat.questionWaitMs` and `chat.approvalHookWaitMs`. Give `file-settings-keys.ts` and its spec to **Q0** with defaults. Make Q1 depend on Q0. State which keys go through `settings:set` and which through `config:chat-waits`. Main must be able to read `onQuit`.

### S2. The engine port has no answer, end or wake contract, but four lanes build against it
- **Plan:** lines 320-336. "Answers and policy changes use registered work-scoped resolvers" is the whole contract. R4, S1, S2 and C1 implement it in different lanes, and S1 and S2 run in parallel.
- **Evidence:** `EngineHandle` has only `ready`, `submit`, `change` and `stop`. `emit` carries only `Card | Live`. There is no path for a permission or question answer, a next-question wait, the resolved session ID, a turn end or outstanding background work. R4 cannot release a slot exactly once from this port.
- **Change:** Freeze these before R4 starts, in the plan:
  - `answer(requestId, value: Permission | { answers: Answers }, by): Promise<Card>`
  - `setQuestionWait(ms: number | null): Promise<void>`
  - `emit(item: Card | Live | { kind: 'session', sessionId } | { kind: 'turn-ended', reason } | { kind: 'background', outstanding: number } | { kind: 'wake' })`
  - Name one owner file for the engine-side equivalent type that S1 and S2 share. Either S2 depends on S1, or S1 lands the type first.

### S3. A background wake on a full machine has no defined result
- **Plan:** line 255: "A wake that needs a new turn must acquire capacity."
- **Evidence:** The worker frees the slot when a turn becomes `awaiting-background` or `sleeping` (`H/commands/remote-sessions.ts:48-53`, `R/session-driver.ts:266-283`). The engine then wakes itself. The plan does not say if that wake is refused, delayed, or runs above the limit. Refusing it loses work that the user chose to keep running (12.6). Research topic 8 recommends that background work keeps the slot, which conflicts with the plan.
- **Change:** Choose one rule. Recommended: a wake of already admitted work always runs and is counted, so `used` may exceed `limit`, and only new starts and sends are refused. This matches "a lower value stops nothing" in 2.10. Add the case to `R/+capacity-race.spec`: limit 1, session A sleeping, session B running, A wakes.

### S4. A send that never reached the worker leaves the tab locked, or can run twice
- **Plan:** line 253: "Missing receipt alone proves nothing." Only starts get an explicit way out ("Start again").
- **Evidence:** If the socket drops before the worker reads a `session.continue`, `operation.get` returns `null` forever. No rule unlocks Send for a continue. If a lane unlocks it on `null`, a frame that is still being processed from the old socket can run after the user sends again. `P/client/worker-client.ts:354-373` uses connection-local call IDs, so nothing else fences it.
- **Change:** Make the lookup fence the operation. Under the admission mutex, `operation.get` with an unknown ID writes a tombstone `refused/NOT_FOUND`, and a later command with that ID returns the tombstone. A `null` then becomes a definite refusal: the draft returns and Send works. Tests in R2 and R3: get before the late command, command before get, and both across a restart.

### S5. The frozen 2.1.4 evidence lives in a git-ignored folder
- **Plan:** line 11 puts `frozen-v1.json` in `.ptah/tmp/2589/`. R1, H2 and V1 rely on the "frozen old parser" and "real released parser and client".
- **Evidence:** `.gitignore:239` ignores `.ptah/tmp/`. No batch commits a fixture, so CI cannot run the tests for 9.2, 9.3 and 9.6.
- **Change:** Give **P1** a committed fixture folder, for example `P/testing/v2.1.4/` with the client, reducer, frame and method sources from tag `electron-v2.1.4` (the tag exists), one captured log and one saved cursor, plus a checksum test. A lint-ignore entry may be needed. R1, H2, V1 and Z use this path.

### S6. Nobody connects the new cards, because their host template belongs to another lane
- **Plan:** A5 owns the card components and the transcript. A4 owns `chat-view.component{,.html}`. Both run in the same wave, and A8 does not own `chat-view`.
- **Evidence:** The transcript, question card, permission card and composer are all placed in `A/components/templates/chat-view.component.html:72,251,262,276`. `chat-input.component` belongs to A3, also in that wave.
- **Change:** Either make A4 depend on A3 and A5, or freeze the inputs and outputs of the four components in A1 and let A4 bind them. Also add the inline permission host `A/components/molecules/tool-execution/tool-call-item.component.ts:118` to A5, or state that a remote tab never renders it.

### S7. Barrel files and settings screens without an owner
- **Evidence and change:**

| File | Why it is needed | Give to |
|---|---|---|
| `B/../index` | Explicit named exports (lines 11-70). `+tab-owner` is invisible to A1, B1 and others without it | D1 |
| `S/../index` | C must import `+local-wait-policy`. S2's `+prompt-settlement` is also needed outside S | Q0, and S2 after S1 |
| `S/di/register` and tokens | New injectable engine services, checked by di-lint on push | S1 or C1, or state that they are plain classes |
| `M/../index` | `chat-connection` and `controller-receipts` for E and V1 | M1 |
| `E/di/phase-4-handlers` | Builds `MachinesService` with an explicit options object (lines 289-306). The installation UUID and receipt store need a path there | M2 |
| `H/commands/status` | `runningEndpoint` copies only host, port, pid and machineId (lines 56-61), so it drops a second admin port | H1 |
| `B/confirmation-dialog.service` | Result is only confirmed or not, and a new dialog cancels the open one. 12.1 needs three outcomes | Q1 |
| `U/molecules/compact-session/compact-rail-card.component` | Design-spec row 2.2 names it for the machine label | A6 |

### S8. The screens for machine state, watch-only, old versions and "full" are in no row
- **Plan:** The proof table gives 7.x to A6, I2 and V1, gives 8.x to M1, I2 and A4, and gives 9.4-9.5 to M2, I3, Z and LAST. The work belongs in `chat-view`, which only A4 writes. Row A4 names none of it.
- **Evidence:** Requirements 7.1-7.5, the table of requirement 8, 9.4, 9.5 and 2.10 ("say so, name the limit, keep the draft and offer the setting"). The existing pieces, `I/utils/machine-banners.ts` and `I/components/reconnect-banner/`, are not in I2's `services` export and are not mentioned.
- **Change:** Add a batch **A9** (UI, after A4) that owns a new `+remote-state-banner.component` and spec, with the ordered first-blocker rule of 7.5, every row of requirement 8, the re-pair action, the watch-only holder, the 2.1.4 text, and the FULL text with its settings link. A4 keeps the composer. Add I3 to the proof row of 2.10.

### S9. A pending start cannot change its mode
- **Plan:** line 148: `'session.mode.set': [Session & Command & …]` requires a `sessionId`.
- **Evidence:** Requirement 3.3 applies a mode change at once, also during a running turn. 8.8 makes a start without an ID a long-lived, reachable state with cards and no time limit. `Admission` and `EngineHandle.change` already work by `Ref`.
- **Change:** Accept `Command & { target: Ref | Session, revision, mode }`. Also define `generation` once. The plan uses it in `Ref`, `Live`, `session.mode.set` and `connectionGeneration` without saying what increases it. If it is per turn, a mode change on an idle session gets `STALE`. Use `Live.revision` for mode changes. Add a test: Ask to Full Auto while a start without an ID waits on a card.

### S10. The bell cannot represent remote work
- **Plan:** A7 writes only its own files, `N` and two handlers.
- **Evidence:** `F/services/attention.types.ts` requires `workspacePath: string` on every item and has no machine or work reference. A7 would have to put a remote path in a field that local code uses to switch workspaces. `A/services/chat-attention-source.service.ts` builds the live items and is also not owned.
- **Change:** Add both files to A7, and an optional `remote?: { machineId, workspaceId, workId, generation, requestId }`. Test that a remote item never triggers a local workspace switch.

### S11. The isolation test finds leaks that no batch may fix
- **Plan:** A8 runs the full local-call check but owns eight files. A1 and A2 own eight more. The index lists about 80 callers.
- **Evidence:** Many callers are root services that react to the active tab or to a workspace, not to `chat-view`: `change-set.store.ts:357-369`, `session-git-stats.store.ts:201,281`, `canvas-inspector-dock.component.ts:64`, and `artifact.store.ts:56`, which uses the tab ID and not the session ID. A null `claudeSessionId` stops some of them, but not all.
- **Change:** Run the check once at the end of A1 with a fake remote tab. Record per caller "safe because session ID is null", "guarded in chat-view" or "needs a guard". Give the last group to one named batch **A1b**. Do not leave this to A8.

## Moderate

| # | Finding | Evidence | Change |
|---|---|---|---|
| M1 | The renderer appears to supply `controllerId`, because `MachineCall` contains `Command` | Plan 90, 219-235 | The IPC input omits `controllerId`. Main adds it. T1 test: a supplied value is refused |
| M2 | `Work`, `Card.outcome` and `Live.changedBy` send other clients' `controllerId` to every peer. That ID is part of the receipt key | Plan 96, 103, 116, 251 | Send `mine: boolean` and a display name. Keep raw IDs in the worker |
| M3 | No test checks that tokens, admin key or prompts stay out of the worker journal, receipts and logs. T1 tests only renderer responses | Plan 47 "avoid persisting prompt copies" | Add a sentinel scan of journal, receipts, `endpoint.json` and log output to V1 |
| M4 | The six fixed limits have a paragraph but no owner | Plan 398 | 200,001 characters: A4. 100 requests: H2 and A5. 64 and 64: R3. 600 s, 60 s and 59.5 min: S2. 2.1.4 timers: V1 |
| M5 | 9.8 needs update notes. Z and LAST write only `worker.md` | Plan 362, 415 | Name the release-notes file or PR text and put it in LAST |
| M6 | P1 waits for all of E0, but only probe 4 can change the wire format. Probe 2 holds real one-hour timers | Plan 306, 16 | P1 needs probe 4. S1 needs 1 and 3. S2 needs 2. R2 needs 5 |
| M7 | The Electron visual gate has no writer for its scenarios | No `apps/ptah-electron-e2e` file in any row | Add one spec with a fake worker to A8 |
| M8 | The "parallel" waves often edit one project: R1 with R2, H1 with H2, S1 with S2, A1 with A2, A3-A7 with Q1. CLAUDE.md forbids a check of a project while another lane edits it | Plan 298, 366 | State the check window per pair, or give each lane its own worktree. Correct the critical path |

## Minor

1. The index row `voice-input.service.ts` `voice:transcribe` 206-215 points to the wrapper method. The literal is in `live-voice/.../transcribe-approved.ts`. Line 404 of the plan says so.
2. D1 must state that the new target field on `TabState` is optional. About 50 frontend files refer to that type.
3. PR 2 holds 23 batches in one review. Consider a split after C1, while everything is still dormant.
4. S1's row should name the replaced line: `session-control.service.ts:798` writes the level before the SDK confirms it.

## 1. Citation check

- **Files:** every existing file in every write set exists. Every file proposed as new does not exist. No wrong path.
- **Call index:** 530 of 531 line anchors contain the named method within one line. The exception is Minor 1.
- **Read by hand, all correct:** P/version:13-60, P/methods:37-58, 120-125, 188, 379-387; P/frames:34-48, 306-311, 501-545; P/client/worker-client:354-373; R/connection:268-275; R/worker-methods:45-85; R/worker-authorizer:17-35; R/worker-session-index:4-34 (one workspace per session ID, confirmed); R/fan-out:18-44; R/pending-permissions:30-55; R/session-driver:388-404, 494-520; R/worker-server:7-42; R/worker-service:75-97; H/remote-sessions:48-57, 364-394, 603-651; H/serve:238-295; H/admin-client:17-55; H/admin-handlers:135-143; H/dispatch:151-167; M/machine-connection:420-446, 671-705; M/machines-service:1661-1706; S/permission-mode-map:22-30; S/session-control:798; S/session-query-executor:1856-1866; S/sdk-permission-handler:187, 1396-1406, 1663-1682; S/ask-user-question:29, 196-226; both approval gates; C/live-turn-settings:18-53; C/config-rpc:452-507, 589-592; F/autopilot-state:285-307; B/tab-manager:1532-1599; A/closed-tab-session-ender:53-82; A/chat-view.html:244-276; E/main:378-420; E/shutdown:683-698; T/rpc-config:51-65; T/rpc.types:4557; C/manifest:660-666.
- **Claim that holds:** `timeoutAt: 0` is safe for the current reducer (`I/services/session-event-reducer.ts:428`) and approval block (line 248). Both read it as "no deadline".
- **Claim that is incomplete:** T1 says it registers "atomically". The manifest follows `MACHINES_RPC_METHOD_NAMES`, but the remote-access registry does not (B1).

## 2. Requirement coverage

Every ID from 1.1 to 12.14 appears in the proof table. These have no batch that does the work, or no test that would fail:

| ID | Gap | Finding |
|---|---|---|
| 2.2 | Compact card not owned | S7 |
| 2.8, 4.2 | Test exists, fixes have no owner | S11 |
| 2.10 | FULL message and settings link in chat | S8 |
| 3.3, 3.8 | Mode change before the session ID | S9 |
| 5.3 | No remote identity on bell items | S10 |
| 5.5, 5.12, 12.3, 12.8 | Preferences cannot be saved | S1 |
| 7.1-7.5, 8.1-8.6, 9.4, 9.5 | Chat screens in no row | S8 |
| 8.3 | No exit after a lost continue | S4 |
| 9.2, 9.3, 9.6 | 2.1.4 fixture not committed | S5 |
| 9.8 | Update notes | M5 |
| 12.4, 12.8 | Window close | B2 |
| Fixed limits | No test owner | M4 |

All other IDs have a batch and a usable pass condition.

## 3. Batches, boundaries and barrier

- **Overlap:** no file is written twice inside a declared wave. All 24 files with more than one writer are in different waves in a valid order.
- **Missing dependencies:** A4 on A3 and A5 (S6), S2 on S1's shared type (S2), Q1 on Q0 (S1).
- **Merges that would not pass:** T1 and Q0 (B1).
- **Nx boundaries:** no violation found. M specs may import R, as `machine-connection.integration.spec.ts:18` does. V1 must not import H (`scope:cli`) from M or R. Full-stack tests belong in H. Say so in V1.
- **`tsconfig.base.json`:** no change needed, all new files are in existing libraries.
- **Barrier: holds.** I compared P1, P2, R1-R4, H1, H2, M1 and I1 with PR 1974 (399 files), PR 1985 and the local branch `fix/child-follows-parent-permission` (18 files). No common file. Both PRs are still open, and the child branch has no remote copy. PR 1974 changes `worker.md`, which only Z and LAST write. It does not change the Claude SDK version, so E0 results stay valid.
- After the barrier, 15 batches touch files changed by those branches. PR 1974 rewrites large parts of `session-query-executor`, `session-stream-pump` and `sdk-permission-handler`, so the G4 and G5 ranges will move. The plan's rule to find them again is necessary.

## 4. Correctness and security scenarios

| Scenario | Result |
|---|---|
| Wrong machine or workspace, same session ID on two machines | Covered by the contract and the A/B/local fixture |
| Duplicate execution after a lost reply | At most once per command holds. The exit is missing (S4) |
| Slot leaked or released twice | Good for starts. Port and wake undefined (S2, S3) |
| Lost approval or question | Claim before the resolver, unknown shown. Good |
| Mode races | Good after the session ID. Gap before it (S9) |
| Worker restart during a turn | Good, no replay of SDK calls |
| App quit | B2 |
| Revoke | Good: access ends, work stays, operator can end it |
| 2.1.4 in both directions | Good design. Evidence not reproducible in CI (S5) |
| Grants limit workspaces | Good: checked at entry, commit and delivery, including work without a session ID |
| Token or key in renderer or log | Renderer covered. Worker files and logs not tested (M3), browser reach undefined (B1) |

## 5. Rows a developer cannot build from the row alone

| Row | What is missing |
|---|---|
| R4, S1, S2, C1 | Port methods for answer, end, wake and wait change (S2, S3) |
| R3, H1 | How the second admin address is published and read |
| A4 | States, texts and component contracts (S6, S8) |
| Q1, Q2, I3 | "Separate typed shell actions" (line 229) have no type. Define `RemoteExit`, `RemovalDecision` and the quit messages between main and window |
| Q0, Q3 | Setting keys, allowed hook times and where the values are stored |
| A8 | About 50 move rows in one spec file. List the row-to-test names, or let A4-A7 each own theirs |
| M2 | "Per-view lease": owner, release on tab close and renderer reload |

P1, P2, R1, R2, M1, I1, D1, B1, A2, A3, A6, V1 and LAST are clear enough with the fixes above.

## 6. Simplification

| # | Proposal | Saves | Condition |
|---|---|---|---|
| S-A | Do not build profile 2 for the old Machines session screens. Show them only for 2.1.4 workers. For an updated worker, show "Open in chat". LAST removes them before v2.1.5 ships, so no user would get that extra work | Most of I3, the `origin: 'machines'` variant, parts of C1 and Z, the two-view tests | **User decision:** changes 10.4 and part of 5.2, 5.5 and 3.13 for that short period. A1 and 2.1.4 behavior stay as they are |
| S-B | Move the new contract files before the barrier: `T/types/rpc/remote-chat.types` and `D/{chat-target,chat-intent}`. Then M2's adapter and I2 can also start early. Only `rpc.types.ts`, the secrets fixture and `chat-types.ts` conflict with PR 1974 | Two to three steps of the critical path while the PRs are open | None. `machines:chat` is still registered after the barrier |
| S-C | Remove the `part` transport fragments (line 178) from stage 1. Page the attach reply, and refuse visibly when one item is above 1 MiB (`P/frames.ts:38`). No requirement asks for fragments, and they add a second reassembly path | Part of P1, P2 and R3 | Measure the largest tool result in E0 probe 4. If real items exceed 1 MiB, keep the fragments |
| S-D | Merge Q0 and Q3 into one waits batch. Same lane, both edit `ask-user-question.service` | One batch | Keep the RPC and registry in one commit |
| S-E | Tie the E0 probes to their batches (M6) | P, R and M work starts at once | None |

I found no other safe cut. The plan's own list of possible later items is honest about its small savings.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| B2 is Blocking | Blocking or Serious | It hits the usual quit path on the user's own system and breaks 12.8 completely | Yes |
| S-A is a user choice, not a finding | Finding or choice | Decision row 30: a cut from stage 1 needs the user | Yes |

## Needed for approval

1. Fix B1, B2 and S1-S11 in the plan: write sets, the port contract and the new state-screen batch.
2. Ask the user about S-A.
3. Apply M1-M8, or state why not.
4. Add the final E0 results. A failed probe 1, 2 or 3 changes S1 and S2.

A short check of these changes is enough. A second full review is not necessary.

**Confidence:** high for B1, B2, S1 and S5-S8, which I confirmed in code. Medium for S3 and S11, because the runtime effect depends on engine behavior and on the state after PR 1974.
