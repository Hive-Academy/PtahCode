## Verdict
APPROVED

## Check

Defect 2 is fixed. Both home-mismatch paths use `homeConfirmedMissing()`. At `codex-account-probe.ts:440–455`, `lstatSync` checks the link itself, so a dangling home symlink returns false. Only ENOENT confirms absence.

The tests at `codex-account-probe.spec.ts:287–309` simulate EACCES and a successful symlink lookup. Both assert a home-stage failure without `homeMissing`. Static review found no other probe regression. Tests were not run.

## Notes

Defect 3 remains an accepted follow-up and was not re-examined.
