# Follow-ups

## Finding 4 — Client operation ID for task creation

Propagate a client-known operation ID through task creation. Correlate client send, deadline, and disconnect events with host-side phases so a timed-out caller can identify a possible late claim. Measure the actual client deadline before selecting the host reply reserve.

- Stale index.lock ownership (review finding 1, partial): Git writes the index through a delegated child, so Ptah cannot prove the writer exited. Cleanup of that path stays refused. Options: managed lock ownership by splitting registration and checkout, or writer-specific evidence. Needs a design decision.
