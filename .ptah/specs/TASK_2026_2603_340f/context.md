# Context

Type: BUGFIX. Depth: Minimal (implement, then independent review).

## Problem

On Linux, without a Tailscale operator, `tailscale serve --bg` is refused.
Ptah saved an ownership record before the add. The rollback found a free port,
reported `mapping-changed` and kept the record. The view then showed
"Unresolved exposure" and hid the `permission-denied` step.
A second defect hid the same step: the one-minute check replaced
`permission-denied` with `ready`, because status reads need no permission.

## Decisions

- Only a refused add (the command exited with an error) followed by a verified free
  port clears the record. The first version cleared on any free port. The review
  showed that this is unsafe: `{}` is also the status while no tailnet is loaded,
  and a killed add can still complete.
- `ExposureController` keeps `permission-denied` until the next enable or until the
  port is no longer free. It does not keep an `unknown` failure.
- No renderer template or style changed, so no visual check is necessary.
- The coordinator made the edit. A lane from another model family reviews it.
- The router replaced the pinned other-family lane with a Claude lane (`pin-not-user-named`). Review family: same family, weaker evidence.
- A refused add clears the record only when no record existed before the add. A refused
  retry of an earlier add that timed out keeps the record: the earlier add can still
  complete, and the record is the only way to remove its mapping.
- After a sign-out during a refused add, the permission cause is published at once
  (`ExposureController.activate`), not after the next monitor check.
