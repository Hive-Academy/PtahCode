# One notice per event (G21): plan

## Problem (measured)
One real transcript: 87 reports, 19 completions. 12 completions came within 2 minutes after a
report of the same child with the same information; 0 were joined. Each notice starts a full
parent turn and the parent answers the same thing again.

## Facts found in the code
| Fact | Where |
| --- | --- |
| A lane report with `final: true` is held up to 120 s and joined into the lane completion (`Closing report:`). Without `final` it goes at once. | `agent-report-coalescer.ts`, `agent-report-router.service.ts` `deliverOnce` |
| A child-session report ignores `final`. It is sent at once (live parent) or queued in the durable inbox (inactive parent). | `deliverSessionChildReport`, `queueSessionChildReport` |
| A child-session completion is sent at once with `adapter.sendMessageToSession`. A refusal is kept in the registry (`heldCompletion`) and handed over by the next `ptah_session_*` call. It never goes through the durable inbox. | `LaneCompletionNotifier.signalSessionChild`, `SessionSpawnerService.deliverSettle/recordDelivery/takeHeldCompletions` |
| Lane reports and lane completions go through the durable inbox. The drainer sends them with `adapter.sendMessageToSession`. | `ParentDeliveryDrainerService.drainOnce` |
| Each send is its own queued user turn in the adapter. A queued turn has a hook `renderAtDelivery()` that the stream pump calls once, synchronously, when it hands the turn to the model. A queued peer turn moves to a successor with this hook (`claimHeldPeerMessages`, `transferHeldPeerMessages`). | `session-stream-pump.service.ts`, `session-held-message-transfer.ts` |
| `parseLaneEnvelope` accepts exactly one envelope per message. | `libs/shared/src/lib/utils/lane-envelope.ts` |

## Design (revision 1, after the first independent review)

The first review rejected the first draft. Its findings 1-10 are all addressed below.

### D1 Notice gate (rule 4: busy parent, one turn)
New `ParentNoticeGate` (injectable, `cli-agents/parent-delivery/`). The drainer, the router direct
sends and the notifier child completion call `gate.send(adapter, parentSessionId, notice)` instead
of `adapter.sendMessageToSession`.

* Capability. `IAgentAdapter` gets an optional `batchesPeerNotices?(sessionId): boolean`. Only the
  Claude SDK adapter answers true for a session it owns (its pump calls `renderAtDelivery`).
  `RoutingAgentAdapter` delegates per session. Codex and provider sessions, and a host that
  lacks the method, get the old direct send (no batch, no loss). (review 1)
* Per parent session id, at most one OPEN batch. Open from the first send until the pump calls its
  `renderAtDelivery`. The head is sent once. Its hook closes the batch and returns all item texts
  in arrival order. Each item renders in its own try/catch and falls back to that item's own text,
  so one throwing renderer cannot hide the others. (review 9)
* A notice that arrives while a batch is open is appended and sends nothing. Its promise settles
  with the head send: a head failure is returned to every joined caller (the drainer retries its
  row; the router reports `delivery-failed`). Nothing is acknowledged that was not admitted.
* Dead-batch guard. After the head send resolved, a join is allowed only while
  `adapter.isSessionActive(id)` and `adapter.queuedInputCount(id) >= 1`. Otherwise the gate
  discards the batch and opens a new one. This covers a record that was removed and resumed
  under the same id, and an early return of `sendMessage` that queued nothing. During the head
  send itself (the pump awaits message creation) a join is allowed. (review 2)
* One item: the original envelope text, unchanged. Several: a header line per child
  (`Notice 2 of 3 - session auth-fix`) and the envelope text. Nothing is cut or summarised. A batch
  closes by size at 200 000 characters; the next notice opens a new batch.
* A joined message does not parse as one envelope: the chat shows it as a peer message with the
  label of the first child. A card per child is a frontend follow-up.
* Stated windows (same fate as a queued turn today, now shared by the joined items):
  - Durable lane rows are marked delivered when the send is admitted, not when the model reads
    it. A joined row has the fate of the head turn: lost if the session ends before the
    turn runs. Today a lone queued row has the same window. (review 3)
  - A joined row carries no `clientMessageId`; a row is retried only after a failed send, and then
    no join happened. (review 3)
  - Handoff: the head and its hook move to the successor. If the replay fails, the handoff
    reports only the head's preview as undelivered; joined items are not listed. Stated, not fixed
    (the pump and the transfer are outside this change). (review 4)
  - A joined notice can run before a user message that was queued after the head. Stated.
* The gate state is in memory. A host without the gate registration keeps the direct send.

### D2 Join a child report with the completion of its turn (rule 1)
* Contract. `ptah_agent_report` for a child honours `final: true` like a lane does: a closing
  report. The dispatcher passes `final` for a child (`protocol-dispatcher.ts` case
  `ptah_agent_report`), `AgentReportInput` gets `final?` on the child variant, the tool description
  and the child contract text say it (review 8; no new `kind` argument, to keep the MCP contract
  small). A report without `final` is a blocker, question or partial work and goes at once.
* Hold. A child report with `final: true` is held in `AgentReportCoalescer` under
  `session:{childSessionId}` (120 s bound). Its `deliverStandalone` always uses the DURABLE inbox
  (`queueSessionChildReport`) when the inbox exists, also for an active parent and also at
  shutdown flush (review 5).
* Join. `signalSessionChild` takes the held report after the `already-signalled` check and
  before the build. The closing report is a field of the completion subject, so every rebuild
  (`admitText`, `renderAtDelivery`, stopped variant) includes `Closing report:`. The joined
  completion is sent through the gate. On ANY refusal or throw the held report is sent alone
  through `deliverStandalone` (durable) and the completion goes on as before (held in the
  registry without the report). So the report is never only inside a held completion that a newer
  settle can replace. (review 5)
* Bound. Not joined within 120 s: the report goes alone.

### D3 Quiet completion (rules 2 and 3)
Pure `decideCompletionWake(input)` in `parent-notice-policy.ts`. It uses THIS turn's recap, passed
separately (`turnRecap`), not the carried `lastRecap`. (review 7)
Always wake: status other than `completed`; verdict other than `delivered` or `unverified`
(so `failed`, `no-deliverable`); a handoff; a stop; never started; a correction; a pause or budget
notice; a cause (timeout); the parent sent the child a message since the last thing the parent
was told (`lastParentMessageAt` after the ledger time); nothing was told before.
Otherwise quiet in two cases only:
* A. a report of this child reached the parent since the last completion signal and not more than
  120 s before the settle, and the turn recap is empty, or equals the report text after
  normalisation, or is contained in the report text (recap says nothing beyond the report).
* B. no such report, the turn recap equals the last text told, the facts (status, verdict,
  deliverable signature) equal the last woken facts, and the parent did not message since.
Not used (review 6): word overlap, "report contained in recap", "a report was delivered" as a
reason to ignore changed facts. A paraphrased recap is NOT quiet; it wakes (safe side). Residual:
a paraphrase after a blocker still wakes; a follow-up may add an explicit report kind.
Quiet sends nothing; `lastCompletion` gets `quiet: true`; `ptah_session_status` and the child list
show it. The ledger is in memory; after a restart the first completion wakes (safe direction).
A turn that only handled a notice is covered by case B (its recap repeats). No turn-origin signal
exists in the spawner.

CLI lanes and Ptah CLI lanes: a lane completion carries machine-checked facts (exit, verdict,
deliverables) and no recap, so every lane completion still wakes. Lanes get rule 1 (existing
`final: true`), rule 4 (gate) and the dedupe rules of the drainer. Decision for the parent to
overrule: lane completions are not made quiet.

### D4 Stale recap (rule 5)
The child record gets `lastRecapAt` (the settle time of the turn whose recap is stored) and
`lastParentMessageAt` (set by `ptah_session_send` to that child and when a held message is
released). A completion that shows a carried recap older than `lastParentMessageAt` says
`Last message (written before your last message to this child at <time>): ...`. A new
recap of this turn never gets the note.

### D5 Restart, tab change, handoff, second window
* Durable path unchanged: lane notices and queued or held child reports use the durable inbox with
  dedupe keys (exactly once as far as the store allows).
* Crash window. A final report held in memory is lost when the host crashes within 120 s after it
  was sent (same window lanes have). The child dies with the host; its transcript and next
  completion remain. A graceful stop flushes held reports through the durable inbox.
  The open gate batch is lost like any queued turn.
* Tab change: the gate key is the id the adapter is called with, after `forwardTarget`; owner
  checks stay before the gate call.
* Handoff: see D1; the old id and the successor id can each have a batch (at most two turns).
* Second window: same adapter, same gate.

## State table
P = parent session. Idle = no turn runs and nothing queued. Busy = a turn runs or a queued turn
was not yet handed to the model. "Join" means appended to the open batch.

| # | Event (child C) | P idle | P busy | P not active |
| --- | --- | --- | --- | --- |
| 1 | Report without `final` | Gate: send; ledger records | Gate: join or open | Durable inbox |
| 2 | Report `final: true` | Hold 120 s, then durable inbox | Same | Same |
| 3 | Completion, report held | One envelope with `Closing report`, via gate. Refusal or throw: report goes alone, durable | Join the batch | Held completion without the report; report in the durable inbox |
| 4 | Completion after a report (case A) | Quiet, recorded | Quiet | Quiet |
| 5 | Completion with a new recap or new facts | Send | Join | Held completion in registry |
| 6 | Completion failed, stopped, no-deliverable, handed-off, never started, correction, cause | Send | Join | Held completion |
| 7 | Second signal of the same turn | `already-signalled`; held report untouched | same | same |
| 8 | Notice from C2 after C1 | Opens or joins within the pump await window | Join, header per child | n/a |
| 9 | Parent messages C between report and completion | Completion wakes (parent messaged since) | same | same |
| 10 | Host restart between report and completion | Graceful: held report flushed durable. Crash: held report lost, documented | n/a | Durable rows stay; ledger empty, next completion wakes |
| 11 | Head send fails | Joined callers get the failure; the drainer retries its row | same | n/a |
| 12 | Completion then final report (report arrives after) | Report sent alone after 120 s (its own turn): one wake, late | same | durable inbox |

## Files
Add: `parent-notice-policy.ts`, `parent-delivery/parent-notice-gate.ts`, `child-notice-ledger.ts`
(+ specs), race spec `notice-join.race.spec.ts`.
Change: `agent-report-router.service.ts`, `agent-report-coalescer.ts` (key), `lane-completion-notifier.service.ts`,
`parent-delivery-drainer.service.ts`, `session-spawner.service.ts` and its port (`quiet`,
`lastRecapAt`, `lastParentMessageAt`, `turnRecap`), `di/register.ts`, `agent-adapter.types.ts`,
`sdk-agent-adapter.ts`, `routing-agent-adapter.ts`, `protocol-dispatcher.ts`,
`tool-description.builder.ts`, `session-tool-handlers.ts` (quiet in status), the child contract
text, `lane-reporting-contract.ts` (if needed).

## Limits
* No edits to voice files (G20) or to the session stream pump.
* Follow-up (not in this PR): a chat card per child for a joined message; a voice rule for joined
  notices; an explicit report kind (blocker, question, progress, closing).

## Revision 2 (second independent review: approve with changes)

Accepted and added to the design:
1. Dead-batch guard. `IAgentAdapter` gets optional `isTurnQueued?(sessionId, hook): boolean`
   (Claude adapter: `messageQueue.some(turn => turn.renderAtDelivery === hook)` on the live record;
   no pump edit). The gate checks it before a join and again after the head send resolved. If the
   hook is neither queued nor fired, the joined items are sent again as a new head. This replaces
   the `queuedInputCount >= 1` guard.
2. Ledger stamp. The ledger is stamped only when the report truly left: a direct send that
   resolved, or the drainer's `recordDelivered`. Not at row admission. Case A reads the row state.
3. Held child report flush. The flush re-runs the full child path (owner re-resolved) with a
   skip-hold flag, so a changed owner is a refusal that is recorded, not a silent drop. Rate and
   duplicate memory are written at hold time.
4. Shutdown. `AgentReportCoalescer.dispose()` has no caller today. It becomes awaitable and is
   called from the host shutdown path that already disposes the notifier or the drainer
   (named in the implementation). If no such hook exists the plan says so in the PR.
5. Existing lane loss. `signalOnce` takes the held report before `skipAcknowledged`. Take it after.
6. History. A joined message begins with `Notices while you were busy (N):` and each part has a
   `--- Notice i of N: <label> ---` line. Shared `parseJoinedLaneNotices(text)` returns the
   parsed envelopes or null. `session-replay` uses the first envelope for the peer label. The
   chat stays a plain peer message (no card). This keeps rule 6 after a restart.
7. Gate key. One canonical key per live session record, supplied by the adapter
   (`peerNoticeKey?(sessionId)`), falling back to the id.
8. Idempotency. The gate dedupes by `clientMessageId` inside a batch and passes the head's id.
9. `recordDelivery` handles `quiet` as its own branch: no held completion written, an earlier
   turn's `heldCompletion` is not cleared, `lastCompletion.quiet = true`.
10. A `:correction` re-signal never takes a held report. The report is matched by the record id.
11. Accepted limits (in the PR text): lane completions are not made quiet; Codex and provider
    parents get no batching (rule 4 holds for Claude SDK parents only).
12. `RoutingAgentAdapter` capability methods catch a failed `adapter(id)` and return false.

## Revision 3 (decision of the user: paraphrased recaps)

Recaps are mostly paraphrases of the report and children rarely set `final: true`, so text
tests and `final` alone would join few real pairs. D3 is replaced by this rule. D2 stays (it
covers the children that do set `final`).

Child sessions. A completion is QUIET by default when ALL hold:
* the child sent at least one report that truly left since the previous completion signal of that
  child (a report in this turn), whatever the recap says;
* status `completed`; verdict `delivered` or `unverified` (no missing deliverable); no cause or
  error; no open question; no pending permission; no handoff; no stop; not a correction; no
  pause or budget notice; the parent did not message the child since that report;
* the settle came at most `QUIET_AFTER_REPORT_MAX_MS` = 600 000 ms (10 minutes, one constant)
  after the last report. A child that worked longer after its last report may carry news: it wakes.
Quiet is not lost:
* the last message of the child (`turnRecap`, else the carried recap) is kept as a carried note
  `Not new, written after the report: ...`, visible in the child record, in `ptah_session_status`
  and in the UI (`lastCompletion.quiet`);
* it is handed to the parent in the next `ptah_session_*` call (the existing held-completion
  channel; a quiet completion never replaces an existing held completion) and appended to the
  next notice batch the gate renders for that parent. The next parent turn of any other origin
  (the user typing) is outside the notice path and is not hooked; the status and tool channels
  cover it.
Also quiet (rule B, kept): a turn with no report whose facts (status, verdict, deliverables) equal
the last woken facts and whose turn recap is empty, equals, or is contained in any text the parent
was already told or that is carried for this child (report text, earlier recap, carried recap).
This covers a turn that only handled a lane notice. The exact-repeat rule stays.
Always wake: failed, stopped, timeout, handed-off, missing deliverable, never started, correction,
cause, pause or budget notice, open question or pending permission, parent messaged the child,
a turn with no report and a new recap or new facts, a long gap after the last report.
Lanes: unchanged (a lane completion that directly follows a final report stays joined as today).

Replay test (invented texts, pattern of the transcript), in `notice-join.race.spec.ts`:
1. child sends a report (blocker); wake 1 (the report).
2. completion turn 1 with a paraphrase of the report: quiet, carried.
3. completion turn 2, empty turn recap ("nothing new"): quiet.
4. completion turn 3 with the old recap text again: quiet.
Expected: the parent session gets exactly one adapter message from the child; status shows three
quiet completions; the next notice batch for the parent carries the "not new" note once.
Negative cases: a failed completion, a completion 11 minutes after the report, a completion
with a new recap and no report, a missing deliverable, and a completion after a parent message
each wake once.
