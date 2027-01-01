# Context

## Follow-ups from the Codex rollout model and cache-write fix (branch fix/codex-usage-attribution-2)

Recorded for a later task; none is a regression against main in token counts.

- Same-width in-place edit of a rollout with the same inode and an unchanged last 4 KB: the remembered model can be stale (totals are read from the file, so token counts are right).
- A withheld model has no reason code: a malformed head line in the model lookup returns no model and no diagnostic reaches the caller.
- Model beyond the 1 MiB search bound after a restart, or after the 256-entry state eviction, is saved as unattributed for good. Options: a longer accounted search, or an "undecided" marker that still lets the head lookup apply.
- A cache-write baseline beyond the bound counts as 0 for one row (split between input and cache writes only).
- The first line is read up to 64 KB on every collect (main read 4 KB) and is not counted in the pass byte budget.
- New rows of an existing thread now carry the workspace key from the first line; older rows of the same thread stay null. Confirm that a replay row and a live lane row of one thread are not both counted in workspace analytics.
- A same-size mtime change during a collect throws "File changed" and is retried on the next pass.
- Direct reader: resumed threads are missing from day-only queries (needs a walk of older day folders with an mtime filter, a budget and partial reporting); a token_count with info null counts as malformed (also on main); rows whose model was withdrawn no longer schedule a lookup, but the lookup budget can still be spent on legacy rows.
