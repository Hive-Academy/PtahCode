# Phase D: delegation and per-turn ceilings

Parent program: TASK_2026_2484_b68b (context.md, sections "Added scope" and "D"). Goal: cut agent token burn.

## Scope
1. Orchestration skill and child-session prompt: a coordinator or child session that receives fix
   instructions delegates edits to a lane with a narrow brief (write set, read set), unless the fix
   is one bounded edit.
2. A per-turn tool-call ceiling advisory for coordinator sessions (for example 60 calls), with a
   hint to delegate or hand off.
3. Parent-to-child instructions carry a write set and a verify command.
4. Review the session-start context floor (53k): system prompt, tool schemas, skills list.

## Constraints
- A2 (#1834) already added in-turn budget accounting and an in-turn handoff notice. Reuse it.
- An advisory only: no hard block of a tool call.
- Do not add much always-on prompt text: each added token is resent on every call.
- One PR.
