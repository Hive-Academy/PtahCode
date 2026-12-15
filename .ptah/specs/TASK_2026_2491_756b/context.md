# Context

## User complaint
Command Center voice speaks a robotic English template line, `${label} ${started|completed|failed}.`,
whenever a sub-agent, child session, or CLI lane changes state. The user runs Egyptian Arabic
conversations; the orchestrator's own reply already opens with a `<!-- spoken: ... -->` block that
narrates delegations and their results in the user's language. The template line duplicates that
and adds robotic noise. Source: `status-narrator.ts:62-72`.

Investigation reference (gap G-2, out of scope items G-1/G-3/G-4/G-5 noted there):
`/home/abdo/projects/PtahCode/.claude-worktrees/research-cc-voice-release-gap-cc2264ddb079/.ptah/tmp/cc-voice-release-gap-findings.md`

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

## Verification plan
- `npm run verify -- --related -p command-center` after edits, then
  `npm run verify -- -t lint,typecheck -p command-center`.
- No rendered UI changed (no template/style edits) — visual indicator wiring (`setProjection`)
  is untouched, so the mandatory Electron visual check does not apply; state this in the PR test
  plan.
- Independent code-logic review of the diff before push (CLAUDE.md "complete the task through PR
  checks and review").
