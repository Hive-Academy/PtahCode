APPROVED

# Code Logic Re-Review: TASK_2026_2603_340f

## Summary

| Metric              | Value    |
| ------------------- | -------- |
| Overall score       | 7/10     |
| Assessment          | APPROVED |
| Blocking issues     | 0        |
| Serious issues      | 0        |
| Moderate issues     | 1        |
| Minor issues        | 2        |
| Failure modes found | 3        |

All five earlier findings are addressed. The remaining findings are narrow. It is 7 and not higher
because the refused-add clear is still wider than a permission refusal (finding R1) and no test
covers it with an earlier record. It is not lower because no likely path loses an ownership record.

Paths are under `libs/backend/remote-access/src/lib/`.

## Earlier findings

| # | Result | Evidence |
| - | ------ | -------- |
| 1 Empty status clears the record | Resolved for the reported paths | `removeRecord` again keeps the record when the port reads free (`tailscale/serve-mapping.ts`, `mapping-changed`). Only a refused add clears (`:192-197`). See R1 for the narrow remainder. |
| 2 Killed add clears the record | Resolved | `!result.failure` excludes timeout, overflow and exec failures (`tailscale/serve-mapping.ts:193`). A spec covers the timeout case. |
| 3 `unknown` failure stays | Resolved | Only `permission-denied` sets `addDenied` (`service/exposure-monitor.ts:428`). The next assessment replaces an `unknown` diagnostic. |
| 4 Sign-out during a refused add | Resolved, with residual R2 | The assignment now precedes the `isCurrent` return (`service/exposure-monitor.ts:427-429`). |
| 5 False `mapping-removed` log | Resolved | `service/exposure-monitor.ts:473`. A real removal still logs. |

## Failure modes and findings

### R1. Moderate: a non-permission error can clear an earlier record on an empty status

- Location: `tailscale/serve-mapping.ts:192-197`
- Trigger: `refused` accepts every non-zero exit. `previous` can be a record for a mapping that exists.
- Sequence:
  1. `previous` is a record for an existing mapping (kept at quit, or after a restart).
  2. `tailscale status` reports the node as ready.
  3. The user signs out of Tailscale or stops it before the `serve status` read. That read returns `{}`, so the port is `free`.
  4. Line 137 calls `add` with `previous`. The command exits 1 because the node is not running.
  5. The read after the add returns `{}`. The report uses the DNS name from before the add, so it is `verified` and `free`.
  6. Line 197 stores `ownership: null`.
- Symptom: the earlier mapping stays in the Tailscale profile and returns with it. Ptah no longer owns it and shows it as a manual mapping. It does not remove it on disable or quit.
- Current handling: the record is dropped without a removal or a warning.
- Recommendation: also require `diagnostic.state === 'permission-denied'` (or `https-disabled`, if that must stay clear of the unresolved state). Do not restore `previous` instead: a record kept by the original bug would then show the unresolved state again.
- Likelihood: low. The state must change between two consecutive CLI calls.

### R2. Minor: after a sign-out during the add, the cause appears only at the next check

- Location: `service/exposure-monitor.ts:427-429`
- Sequence: the add runs, the user selects "Sign out all devices", the add is refused. Line 429 returns before the diagnostic reaches `view.tailscale`. The view keeps `ready` and `local-only`, which gives the setup-failed state without the operator command. The monitor corrects it after one check interval (60 s).
- Recommendation: if the listener is the same and `addDenied` is true, set `view.tailscale.state` before the return.

### R3. Minor: no spec covers a refused add with an earlier record

- Location: `tailscale/serve-mapping.spec.ts`
- The new specs use `setup(null, ...)`. No spec has a non-null `previous`, or a non-zero exit that is not a permission refusal. Both decide whether R1 is intended behavior.

## Five logic questions

1. Silent failure: R1 drops a record without a message (`tailscale/serve-mapping.ts:197`).
2. Unexpected user action: a sign-out during the add delays the cause (R2).
3. Wrong answer from input: `{}` from an unloaded tailnet reads as `free` in the refused branch (R1).
4. Dependency failure: a killed or failed-to-start command keeps the record (`:193`). An unreadable status after the add gives a report that is not `verified`, so the record stays. A failed `ownership: null` write rejects, and the record stays.
5. Not in the requirements: a user who already has a record from the original bug and keeps remote access off still sees the unresolved state until the next enable. The enable then heals it through the refused add. This follows from the conservative design and is not counted as a finding.

## Checks for defects from the revision

- `addDenied` reset: a startup assessment clears it, so it does not cross a disable and enable cycle (`service/exposure-monitor.ts:235-236`). A preflight always assesses before it activates.
- `addDenied` wrongly cleared: a free or unreadable port keeps it. `manual`, `owned` and `conflict` clear it. A later `apply` that does not reach `add` sets it to false, and then no refusal is current.
- Stale generation: a refused add made no mapping, so to clear the record on a stale request is safe. The result kind is still `stale`.
- Old listener: the assignment requires `bound` and the same listener.
- Shutdown: the change adds no new await after the queue work except one settings write inside the mapping queue. Queue order is unchanged.
- Killed add, then `assess`: the record stays `applying`, so the `removed` rule (which requires `applied`) does not clear it.

## Data flow

1. Save the `applying` record: OK.
2. Run the add: OK.
3. Read `serve status`: `{}` is ambiguous (R1).
4. Refused: clear the record. Otherwise verify and remove: OK.
5. Store the denied cause: OK.
6. Publish the view: delayed after a sign-out (R2).
7. Next check keeps the cause: OK.

## Tests

The two focused specs pass: 2 suites, 68 tests (`remote-access.service.spec.ts`,
`serve-mapping.spec.ts`). I ran them before a session pause. The production diff is unchanged in
content since then. I ran no lint or type check.

## Limits

- I ran no Tailscale command. R1 comes from a code trace.
- I did not check the exit behavior of each supported Tailscale version.
- On Windows, a process that something else ends can report a numeric exit code and count as refused. I did not verify this.

## Verdict

- Recommendation: APPROVE
- Confidence: MEDIUM
- Top risk: the refused branch trusts any non-zero exit with an empty status (R1).
- What a robust implementation would add: the diagnostic condition on `refused`, a spec with an earlier record, and an immediate view update on the sign-out path.
