# Mute superseded lane cards and find lane deliverables

Branch `fix/lane-report-stale-cards`.

## Problem

1. Chat lane cards ("Failed", "Timed out", "Incomplete · no deliverable") stayed red or amber
   after the same work was retried or resumed and finished.
2. A lane reported a deliverable MISSING although the file existed: with a task folder, a relative
   path was checked only under that folder, but the lane writes relative to its working directory.

## Decisions

- The completion envelope tag carries the host facts: `cli-session-id`, `completed-at` and
  `deliverable-checks` (`[declared, state, places]` per declared path). The renderer decides
  "Superseded" from these only, never from text or arrival order. A notice without them is
  never marked and marks nothing.
- A card is superseded by a finish of the same agent id or CLI session with a strictly later
  `completed-at`. A card that lacked a file needs a later run that wrote that same file
  (identity = the places the host looked at).
- A directory is never a deliverable file. The disk check reads both candidates.
- Dropped: an "earlier turn" rule (needed chat-streaming queue state).
- Child-session cards carry no facts and are never superseded (safe direction).
