# Re-review: task-description.md (round 2, final)
Verdict: APPROVED
Reviewer family: codex

## Blocking 1 — RESOLVED (§§2.1, 3.1–3.4, 8.3)

§8.3 scopes pending and `pr-lookup-failed` to discovery without a repository-scoped merged record and expressly preserves both legacy carrier cases on manual Harvest. Its regression case requires a task with a readable merged record and a verified merged folder to stay completed and run eligible feeds when the fresh PR lookup fails.

## Blocking 2 — RESOLVED (§§1.7, 8.3, Decisions row 7, Handoff)

Automatic discovery requires task-specific evidence supporting exactly one PR before creating a store record or starting close-out. §1.7(a) and (b) require zero new records, zero close-out runs and a `no-pr-association` count for an unrelated merged PR whose branch inherited the task folder and for ambiguous candidates. §1.7(c) requires automatic close-out for a uniquely supported association. §8.3 applies the same discovery gate to backfill.

## New contradictions

None. §2.1 supplies the artifact verification used by §8.3. §§3.9 and 3.11 keep equal-latest APPROVED and REVISE evidence without a valid final rejection unresolved and eligible for later reconciliation. §8.5 carries the corresponding reason vocabulary while §§1.7 and 8.3 govern when discovery reasons apply.

## Notes for the architect

- Apply the completion precedence across the Full loop. Repository-scoped merged records govern completion, and both legacy carrier paths remain eligible under their stated conditions. Keep every `task.md` byte-identical (§3.5).
- Verify learning-relevant artifacts against the merged folder for every selected copy, including local `main` (§2.1).
- Apply the unique association gate to automatic scan, PR poll and backfill. Preserve the explicit manual close-out path (§§1.7, 8.3).
