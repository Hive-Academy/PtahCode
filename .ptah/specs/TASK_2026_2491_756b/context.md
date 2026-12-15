# Context

## User complaint
Command Center voice speaks a robotic English template line, `${label} ${started|completed|failed}.`,
whenever a sub-agent, child session, or CLI lane changes state. The user runs Egyptian Arabic
conversations; the orchestrator's own reply already opens with a `<!-- spoken: ... -->` block that
narrates delegations and their results in the user's language. The template line duplicates that
and adds robotic noise. Source: `status-narrator.ts:62-72`.

Investigation reference (gap G-2, out of scope items G-1/G-3/G-4/G-5 noted there):
`/home/<user>/projects/PtahCode/.claude-worktrees/research-cc-voice-release-gap-cc2264ddb079/.ptah/tmp/cc-voice-release-gap-findings.md`

## Root cause confirmed by reading the code
- `CommandWorkNode.kind` is only `root | child | agent`; `agent` covers both SDK sub-agents and
  CLI lanes (`agentKind: 'cli' | 'sdk'`). `child` covers child sessions. So every node the
  narrator can speak about is exactly the scope named in the complaint.
- `StatusNarrator` (`libs/frontend/command-center/src/lib/voice/status-narrator.ts`) is used only
  by `CommandVoiceLoop.onProjection()` (`command-voice-loop.ts:378-387`), which is called only
  from one `effect()` in `CommandCenterVoiceService` (`command-center-voice.service.ts:219-225`).
  That same effect already calls `this.store.setProjection(...)`, which drives the visual work
  tree indicator independently of the narrator. So removing narrator speech does not touch the
  visual indicator.
- Every node completion/failure the narrator could announce is a delegation the Command Center
  orchestrator is told about and replies to (with its own spoken block). So the gate in
  requirement 2 ("do not speak when the CC agent will speak its own block") covers every event
  this narrator sees. No event in this class needs a separate narrated line.
- `StatusNarrator` and the `StatusNarration` interface have no other consumer (confirmed by
  `ptah_grep`). Once the speaking call site is gone, the whole class is dead code.
- `resetNarration()` (service `pageEntered()`) and `narrator.clear()` (loop `exit()`) only reset
  narrator bookkeeping; both become dead once the narrator is gone.

## Decision (evidence-based, no new speech built)
Remove the English-template narration path entirely instead of localizing it:
- Delete `status-narrator.ts` and its spec.
- Remove `StatusNarrator` field, `onProjection()`, `resetNarration()`, and the `narrator.clear()`
  call from `CommandVoiceLoop`.
- Remove the `this.voice.onProjection(rootId)` call and the `this.voice.resetNarration()` call
  from `CommandCenterVoiceService` (keep `this.store.setProjection(...)` — the visual indicator).
- Silence plus the existing visual indicator is the whole behavior now; no replacement speech
  path is built. If a case is later found where a node transition reaches no orchestrator turn,
  that is a new proposal for the user to review (reported, not implemented here).

## Dead code removed (to list in the PR)
- `libs/frontend/command-center/src/lib/voice/status-narrator.ts` (class `StatusNarrator`,
  interface `StatusNarration`) and its spec file.
- `CommandVoiceLoop.onProjection()` and `CommandVoiceLoop.resetNarration()`.
- No dead settings were found (grepped for narration-related toggles; none exist beyond the
  removed code itself).

## Scope update from the parent session (after PR #1838 opened)

Investigation section 3b of the same findings file found that removing the template narration
alone would leave the user with **no speech at all** after the first reply, because only a
turn the Command Center page itself sends is ever armed and spoken:

- **R-1:** `onTurnBoundary` only fires when `voiceTurnToken()` holds a token, and the only
  producer of a token is `armTypedTurn`, called only from `sendCommand`. A turn the backend
  starts (a subagent task notification, an agent report, a child-session completion) produces a
  terminal pulse but is never armed, so it is never spoken — only captioned.
- **R-2:** `answerOrdinaryQuestion` and `answerPermission` route the answer but never arm a
  turn either, so the reply that follows an answered question or a permission approval is
  silent for the same reason.
- **R-3 (out of scope):** a child session's own work-tree outcome can never reach `'completed'`.
  Left alone: with R-1 fixed, the orchestrator's own completion turn on the marked tab speaks
  instead, so the child node's own state does not need to narrate.
- **R-4 and R-5:** both were specific to `StatusNarrator`/`onProjection` (drain-before-active-
  check, and epoch-cancel on a `status:<workId>` key). Removed already by the first part of this
  fix, since that whole path no longer exists.

### Fix added to this same PR

- `CommandCenterVoiceService` constructor: new effect baselines `deliveredPulseSeq` to the
  marked tab's current latest pulse the moment voice activation transitions false→true, so
  starting voice never retroactively speaks a reply that already finished before the session
  began listening.
- The turn-boundary effect no longer requires a pre-existing armed entry. When the latest
  terminal pulse for the marked tab is newer than `deliveredPulseSeq` and no armed entry governs
  it, and voice is active, it calls `armTypedTurn` retroactively (fencing on `deliveredPulseSeq`)
  so the loop's own token/`awaitingTurnToken` bookkeeping, then speaks it exactly once through the
  same `onTurnBoundary`/`abandonTurn` path as an explicit send. While voice is off, the pulse is
  marked seen (`deliveredPulseSeq` advances) without arming or speaking, so nothing speaks while
  off and nothing is spoken retroactively just because voice later turns on.
- `answerOrdinaryQuestion` and `answerPermission` deliberately do **not** call `armTypedTurn`
  themselves (an independent code-logic review caught a real bug in an earlier draft that did):
  when a question or permission interrupts a turn already `awaitingBoundary` (the normal case,
  since a question/permission arises mid-turn), `CommandVoiceLoop.armTypedTurn` silently queues
  a second arm instead of creating one. `finishTurn()` later dequeues it with a stale
  `minPulseSeq`, creating a phantom armed entry that permanently blocks the generic backend-turn
  fallback for that tab. Leaving the explicit call out is correct and sufficient: when no turn is
  in flight, the generic fallback (item above) arms and speaks the post-answer reply once its
  pulse arrives; when a turn is already in flight, that turn's own existing arm already covers
  the reply.
- Added `currentPulseSeq()`, used by `sendCommand`, to compute the `minPulseSeq` fence.
- New tests in `command-center-page.controller.spec.ts` (describe `'narrating a turn the page
  never sent (R-1, R-2)'`): a backend-started turn is spoken; a page-sent turn is spoken exactly
  once (no duplicate auto-arm); a turn after an answered question is spoken; a turn after an
  approved permission is spoken; answering a question mid-turn does not block a later
  backend-started turn (regression test for the phantom-arm bug above); nothing is spoken for a
  backend-started turn while voice is off.

## Verification plan
- `npm run verify -- --related -p command-center` after edits, then
  `npm run verify -- -t lint,typecheck -p command-center`.
- No rendered UI changed (no template/style edits) — visual indicator wiring (`setProjection`)
  is untouched, so the mandatory Electron visual check does not apply; state this in the PR test
  plan.
- Independent code-logic review of the diff before push (CLAUDE.md "complete the task through PR
  checks and review").
