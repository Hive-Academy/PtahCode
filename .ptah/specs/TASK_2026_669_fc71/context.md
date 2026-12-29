# Context
Source: HANDOFF.md follow-up 6 (PR 725 review, Moderate).
- `autopilot-state.service.ts` keeps per-session write counters in a map that is never pruned.
  Long-running hosts grow the map by one entry per session.
- Expected: delete the entry on session release; add a spec.

## Cancelled (2026-12-29)

Issue #2166 closed as not planned. Each released session leaves only one small counter, with no shown effect on host performance.

Issue and task sync (goal G7). It can be opened again when there is new evidence.
