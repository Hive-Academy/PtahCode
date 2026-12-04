# Task Context - TASK_2026_2394_6a2a

## User Request
Follow-up to TASK_2026_2393_b8a9 ("those not fixed ?? when we will target them ?"): fix the tool
calls that return the user-denial text with no user denial and leave sessions idle.

## Task Type
BUGFIX

## Complexity
Complex (root cause not yet proven)

## Strategy
BUGFIX, Full depth. Flow: research -> batch -> implement -> review -> tests -> completion.

## CLI Lanes
Lanes enabled; codex implements (memory `orchestration-lane-role-preference`); antigravity is
unusable until its tool-schema failure is fixed. Code review by a different family.

## Evidence (incident survey, 2026-12-03)
- Session A: two parallel calls (`ptah_agent_status`, `Read`) right after a background-wait
  completion notification both returned "The user doesn't want to take this action right now. STOP
  what you are doing and wait for the user to tell you how to proceed." The user then wrote "who
  told u to stop".
- Session B: a foreground `gh pr checks` Bash call returned "The user doesn't want to proceed with
  this tool use ... Correction to the text above: this call was stopped while running, not refused
  before it ran ... No permission prompt was involved."
- Memory: a standalone Claude Agent SDK repro (9 runs) did not reproduce it, so the cause is
  probably in Ptah's host setup (interrupt/abort calls, hooks, permission callbacks). Not proven.

## Relates to
TASK_2026_2393_b8a9 (PR #1646).
