# Batches

Order follows `implementation-plan.md`, "Handoff for decomposition". One writer per file. Lanes run focused checks only and do not commit.

## Phase 1

| Batch | Owner set | Depends on | State |
| --- | --- | --- | --- |
| 1A | Admission: typed open, profile switches, pool branch | - | done, checked by the coordinator |
| 1B | Gate: permission table, four host operations | 1A types | done, reviewed, committed |
| 1C | Sources: model source, inference send with fake keys, grant double | 1A types | done, reviewed, committed |
| 1D | Runtime: protocol, isolation, supervision, fixture sink | 1A types | done, reviewed, committed |
| 1E | Worker: pinned SDK, ESM bundle, relays | 1D protocol, dependency installed | done, reviewed, committed |
| 1F | Launch order: `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` and its focused specs | 1A | done, reviewed, committed |
| 1R | Independent code-logic review of the phase 1 diff | 1A to 1F | approved. 1A was reviewed later (`review-1a.md`): approved, its two moderate points (release of live Pi chats on disable, more pool tests) go to 2D-H |

## Phase 2

| Batch | Owner set | Depends on | State |
| --- | --- | --- | --- |
| 2A | Bridge: dependency builder, native list and call surface, typed diagnostics and skill reader, `pi-tools`, `pi-prompt` | 1B ports | done, reviewed, committed |
| 2B | History: the real durable journal in `pi-history`, not only a fixture, to avoid a second version in phase 3 | 1D journal port | done, reviewed, committed |
| 2C | Lane policy: Pi provenance and approved values in the host call context (decisions 18 and 19) | 1B card | done, reviewed, committed |
| 2D | Coordinator: composition of runtime, gate, sources, journal, bridge | 1D, 1E, 2A to 2C | 2D-W delivered and read by the coordinator (`batch-2dw-report.md`), 2D-H delivered (`batch-2dh-report.md`). Fix round done (`fix-2d-report.md`). Related tests, lint, typecheck and worker typecheck pass |
| 2R | Independent review of the phase 2 diff | 2A to 2D | approved after one fix round (`review-2dh.md`, `review-2dw.md`, `rereview-2d.md`). Follow-ups from `rereview-2d.md`: M1 (reopen after an unconfirmed stop), m2, m4, m5 |

## Review and fix rounds (2026-12-20)

Codex wrote the code. Claude reviewed it.

| Batches | Reviews | Result |
| --- | --- | --- |
| 1B to 1F, 2B | `review-1bcf.md`, `review-1de-2b.md`, `rereview-phase1.md` | approved. The four moderate findings of the second review are fixed in `fix-phase1-r2-report.md` |
| 2C | `review-2c.md`, `review-3a-2cfix.md` part 2 | approved |
| 2A | `review-2a.md`, `rereview-2a.md` | approved. One moderate and the local minor points go to 2D-H |
| 3A | `review-3a-2cfix.md` part 1 | approved after the fixes in 2D-H (checked in `review-2dh.md`) |

2D has two lanes with separate files and one fixed contract: 2D-W (worker, protocol, runtime) and 2D-H (composition, connection, Gate, tools).

### 1F: plan gap found by the 1A lane, confirmed in code

`startSession` runs the account gate (line 1426), the MCP running check and port read (1430 to 1435) and `ensureRegisteredForSubagents` (1443) before it calls `launchSdkSession`. The prepare step resolves user MCP servers (2034). The approved plan does not list this file.

Work: resolve the Pi profile before these steps and skip them for Pi only. Check the continue and resume paths for the same order. Acceptance: a Pi start and a Pi resume leave the account, MCP readiness, registration and user server spies untouched; the order and results for all other providers do not change.

## Live proof (relayed user approval, 2026-12-19)

Run in an isolated dev instance as soon as one full chat path exists, before the settings screen.

- Path: open a Pi chat, get an answer, run a file tool, run a shell tool with approval, deny a tool call and confirm that it has no effect, stop in the middle, reopen the chat.
- Then the scorecard on the local Unsloth model: 10 jobs, 5 runs each. Report model failures and harness failures separately.
- Isolation: own user-data and state folders, no write to the user's database or settings, start under the verify lock, close after the test. Never restart or close the user's main Ptah.
- Watch memory and GPU. Unload the model after the test. No paid request, no model download, no Studio configuration change.
- Key: the user directly allowed the Unsloth Studio key file for the local Pi live test (decision 23). This is an exception for this test only. The setup code copies the key file directly into the secret storage of the dev instance. No agent reads or prints it. It never appears in a command line, log, transcript, fixture, screenshot, commit or message.
- Key use: only the local Unsloth server, only model status, load, unload and inference. Remove it from the dev instance after the test and scan the logs for it.
- Live check: the Pi process, its environment, its messages and its files never contain the key.
- The product flow does not change: key entry and consent in the app stay mandatory. Test them in the dev instance, and do not report a test click as user consent.
- The path needs phase 2 (tools, persistence) and the consent and journal parts of phase 3.

### Results, 2026-12-20

| Check | Result |
| --- | --- |
| Scripted run, fake key and scripted server, final code | 7 of 7 runs pass: cancel, simple, read, bash, deny, stop, resume, restart, disable, exit, leaks |
| Real local model, build before the last review fixes | cancel, simple, read, bash, deny, resume, restart, exit and leaks pass. `stop` and `disable` have no valid result |
| Reason for `disable` | The system ran out of memory and stopped the model server during the step |
| Reason for `stop` | Not known. The turn ended as failed after about 6 s. The test now records the public reason |
| Seen once in the scripted runs | `resume` stopped after 31 s in the first run after a build. Not seen again in 40 or more later runs. Cause not known |

Reviews: `review-tab-fixround-claude.md` approved. `review-small-codex.md`, `rereview-small-codex.md`, `final-small-codex.md`: all points fixed or deferred below. The last five fixes follow the third review and wait for the review of the whole diff.

Deferred:
- A save in the app can overwrite an outside edit of settings.json made less than 50 ms before. Existing fault of `PtahFileSettingsManager`, own task.
- Codex chats keep the old tab after a chat moves (`tab-move-report.md`). Existing fault, own task.
- Run no other heavy check while the local model is loaded.

## Notes for later phases

- Phase 3, settings: when the host check says that Pi is not supported, show one line with the reason (decision 25). Do not hide it without an explanation there. The provider list for chats still omits Pi.

## Coordinator joins after 1B to 1F

- Root manifest: pin `@earendil-works/pi-ai` and `@earendil-works/pi-mcp` to 1.10.0 next to `pi-coding-agent`, after PR #1945 is on `main` and merged here. Generate the lockfile in a temporary folder.
- Runtime to Sources: the runtime inference port passes a JSON object and `preparePiRequest` expects the serialized string. Serialize the validated body once in the composition adapter, so that the checked and the sent bytes are the same.
- Phase 1 opens with an empty catalog and history. The worker supplies the four coding tools. Phase 2 fills both from the host.
- Host check from `pi-operations.ts`: use it in composition before Pi is offered (decision 25).
- Small tool profile: the plan offers `edit` as `{path, oldText, newText}`. The gate accepts `edits[]` only. Check that the worker or the host converts it.
- 1E read by the coordinator: no blocking defect. The worker offers the real `edits[]` schema of Pi, which the gate accepts, so phase 1 needs no `edit` conversion. Rerun the worker tests after the 1D fixes, because both use `pi-protocol.ts`.
- 1E limit: the relay refuses a request body over 1 MiB and the turn then fails without a clear reason. Align it with the 1C limit and give the reason.
- Protocol change from 2A: `open.catalog[]` entries get `deferred: boolean`. 1D adds the field. 2D registers the catalog in the worker, with deferred entries inactive until `tool_search` of the SDK activates them.
- Join 2A with 2C: each Pi dispatch runs inside `AgentSpawnEnvironment.withPiCall({ ownerId, chatMode, card?, check }, dispatch)`. 2C owns the context, 2A uses it. 2D checks that `card` is the exact card that `PiGate` approved.
- 2D and 2R check: a missing `piCall` context means a non-Pi caller, so a Pi dispatch that is not wrapped would get the normal lane rules. Prove that every path of the native bridge is wrapped.
- 2D uses `AgentProcessManager.previewPiLane(owner, request)` to build the card before approval. `SessionSpawnerService.previewPiChild(request)` is ready for later.
- Phase 3, open work (decision 28): child session host with `piChildRoute`, `startApprovedChild`, `sendApprovedChild`, and the check at the delayed send.
- 2B first version rejected by the coordinator: a stopped or failed turn broke the chat, ordinary source text was refused as a secret, and aborted Pi messages were refused. The lane was resumed with a fix list. 2D joins for the journal: `create`, `beginTurn`, `endTurn`, `pending`, `settle`, `close`.
- The same question applies to the Gate and to Sources: check in 2D that no filter there refuses ordinary source text.
- 2D protocol change from 2A: `open.promptProfile: 'small' | 'full'`. The worker offers `PI_SMALL_EDIT_SCHEMA` for `edit` when it is `small` and forwards the original arguments. The host resolver of 2A converts them to `edits[]` before the Gate.
- 2D join from 2A: the Gate adapter catches resolver and operation errors and returns `{ outcome: 'failed', output: '', errorText: piToolRefusalReason(error) }`, so that the runtime relays the reason to the model. A user denial and a cancellation stay separate outcomes. The Gate also refuses an input over 1 MiB without a reason before the bridge runs: give it a public size reason. The worker steps for catalog registration, aliases, inactive entries and `tool_search` are in `batch-2a-report.md`.
- 2D join from 2C: the `previewInstruction` callback forwards the routed `ptahCliId` to `AgentProcessManager.previewPiLane`, so that the model gets the refusal "Use a cli lane from ptah_agent_list without a ptahCliId" before a card is shown.
- Follow-up for `ptahCliId`: `PtahCliRegistry.spawnAgent` builds the proxy and calls `ClaudeSdkLaneRunner.run` before the namespace gets a handle. Both files need the approval check at the launch. The methods and checks are in `batch-2c-report.md`.
- 1D fix round, from the 1C fix lane: add `'key-too-short': ['auth-required', 'Anthropic keys must be at least 16 characters']` to the failures map in `pi-isolation.ts` and cover it in `pi-runtime.spec.ts`. Until then the exhaustive map does not compile.
- Bridge follow-up after the 2C fix (files of 2A, start it when both lanes are complete): (a) `previewPiLane(owner, request)` returns `Promise<PiInstruction>`; (b) pass model, modelTier, effort, role, files, deliverables, taskFolder and timeout at the top level of the request; (c) call `AgentSpawnEnvironment.rejectPiHostChoices(args)` before the schema removes fields; (d) forward the canonical `card.folder`; (e) `PiHostOperation.execute` gets a third argument `lease`, and the bridge passes it unchanged to `withPiCall`.
- 2D join for the Gate: the fourth `PiGate` constructor argument is `(approved: Readonly<PiGateAuthority>) => 'valid' | 'stopped' | 'closed' | 'disabled' | 'mode-changed' | 'capability-changed' | 'revoked'`. It reads the persistent state of the chat and the turn, which does not depend on the worker process.
- 2D, request size: the 1D fix sets the working window to min(loaded, 1 MiB / 16) = 65,536 tokens for every model. Raise the request cap to 4 MiB in `pi-protocol.ts` and in the limit of `pi-inference.ts` together, so that windows up to 262,144 tokens work. Test a 128k and a 200k window.
- 2D, tool deadline: the runtime gives every tool except bash 90 s. `ptah_run_check` and similar tools need the bash limit.
- Phase 3, open work from 2C: (a) `SessionChildStartStore` must store and restore the approved card before child sessions are offered. (b) Lanes addressed with `ptahCliId` (Ptah CLI agents) are refused for Pi, because that separate start path cannot confirm the approved adapter. The user asked for all CLI lanes, so this must be closed before the task is complete. Until then the refusal names the supported `cli` lanes.
