REVISE

# Code Logic Review: TASK_2026_2603_340f

Score: 5/10. The refused-add path (`permission-denied`, exit code 1) is correct. The new clear in
`removeRecord` is too broad: it is not limited to a refused add, and "free" is not always proof that
no exposure exists. Two paths lose the ownership record while the mapping exists or can still appear.

| # | Severity | Location | Subject |
| --- | --- | --- | --- |
| 1 | Blocking | `serve-mapping.ts:257` | An empty status from a tailnet that is not loaded clears the record |
| 2 | Serious | `serve-mapping.ts:257`, `:195` | A killed add clears the record although the add can still complete |
| 3 | Minor | `exposure-monitor.ts:430` | An `unknown` add failure stays and shows an incorrect cause |
| 4 | Minor | `exposure-monitor.ts:428` | A sign-out during a refused add loses the cause |
| 5 | Minor | `exposure-monitor.ts:474` | The log reports `mapping-removed` when nothing was removed |

Paths: `libs/backend/remote-access/src/lib/tailscale/serve-mapping.ts` and
`libs/backend/remote-access/src/lib/service/exposure-monitor.ts`.

## Findings

### 1. Blocking: an empty status from a tailnet that is not loaded clears the record

`remove()` checks only `version` (`serve-mapping.ts:229`). `removeRecord` then supplies
`record.dnsName` as the live DNS name. Therefore `serve status` output of `{}` is always
"verified free", for any backend state and any tailnet profile.

`{}` does not prove that the mapping is gone. In the current Tailscale source:

- `ipn/ipnlocal/serve.go`, `reloadServeConfigLocked`: if the self node is not valid or no profile is
  active, the daemon sets an empty in-memory config. The saved config stays in the state store.
- The config is stored for each profile (`ServeConfigKey(CurrentProfile().ID())`).
- `client/local/serve.go`, `GetServeConfig`: a nil config becomes an empty config, so the CLI prints
  `{}` with exit code 0.

Failing sequence A (no node loaded):

1. Ptah is on with an `applied` record for port 47812.
2. The Tailscale daemon restarts and has no self node yet, for example while it is stopped,
   signed out or still in startup.
3. The user turns Ptah off. `disable()` calls `cleanup()`, then `mapping.remove()`.
4. `serve status --json` returns `{}`. The new branch clears the record and returns `nothing`.
5. The view shows "Off" (`S0`) with no warning.
6. Tailscale connects again and loads the saved config. Port 47812 forwards to 127.0.0.1:47811 again.
7. No record exists. `cleanup()` returns immediately from now on. The next enable classifies the
   mapping as `manual` and never removes it.

The same sequence applies to `start()` with `enabled: false` and a record from an earlier failed
removal, if Ptah starts before the tailnet connects.

Failing sequence B (profile change): the record belongs to tailnet A. The user runs
`tailscale switch` to tailnet B, then turns Ptah off. B returns `{}`, so the record is cleared.
After a switch back to A, the mapping is active without a record.

Before this change, both sequences kept the record with `mapping-changed`. This is a regression.
The comparison with `assess` in `context.md` does not hold: `assess` supplies the live DNS name, so a
missing name gives `unknown`.

Impact: the mapping stays on the tailnet while the view reports "Off". Ptah's Host and device checks
still protect Ptah. Another local process that uses port 47811 is exposed.

Correction: clear the record only if a live `status --json` read reports a running backend and its
DNS name equals `record.dnsName`. Otherwise return `skipped('status-unknown')`.

### 2. Serious: a killed add clears the record although the add can still complete

`add()` calls `removeRecord` for every diagnostic that is not `ready`, including
`failure: 'timeout'` and `failure: 'overflow'`. `execFile` kills only the direct child process.
Two free reads immediately after the kill do not prove that the add will not take effect.

Failing sequence:

1. `tailscale` on `PATH` is a wrapper script that starts the real CLI as a child process.
2. Serve needs consent. The CLI prints the consent URL and waits
   (`enableFeatureInteractive`, which continues to `SetServeConfig` after the user consents).
3. After 5 s, Ptah kills the wrapper. The real CLI continues to run.
4. Both status reads return `{}`. The new branch clears the record. The view shows `https-disabled`.
5. The user consents. The remaining CLI process sets the Serve mapping.
6. No record exists. Ptah shows the mapping as one that the user added (`S4M`).
   `disable()` finds no record, does no removal, and shows "Off". The mapping stays active.

I confirmed step 3 on this computer: after an `execFile` timeout with `SIGKILL` on a `/bin/sh`
wrapper, the child process still ran. I did not confirm which Tailscale installations use a wrapper.
A direct CLI has a smaller window: the daemon can apply a request that it received before the kill.

If the user disables during the add, the result is the same. The rollback clears the record, and then
`cleanup()` returns at its `!ownership` check, so the second removal attempt no longer occurs.

Before this change, the record stayed. The next check found an `owned` mapping and could recover it.

Correction: clear on free after an add only if the command completed (`failure` is not set). For a
killed add, keep the `applying` record. Return `local-only` with the diagnostic if the consent step
must stay visible, because `exposure-unresolved` hides it. A `disable()` immediately after the kill
must not clear this record on one free read either.

### 3. Minor: an `unknown` add failure stays and shows an incorrect cause

`addFailure` accepts each state that is not `ready`. A timeout without a consent URL, an `exec`
failure, or an unrecognized error text gives `unknown`.

Sequence: the add times out, and all later status reads succeed with a free port. Each check applies
`addFailure` again. The view stays in `S4` with "Ptah could not read Tailscale's status.", which is
false, until the next enable. Before this change, the next check changed the view to `S2F`.
Keep only `permission-denied` and `https-disabled`, or give `unknown` a different text.

### 4. Minor: a sign-out during a refused add loses the cause

Sequence: `enable()` runs the add. The user selects "Sign out all devices", which changes the
admission generation. The add is refused. `activate` returns `revocation-pending` at line 428, before
it stores `addFailure` or processes `cleanup`. The listener stays bound, and the view shows `S2F`
without the operator command until the next enable. The early return existed before this change, but
it defeats the new behavior. Store the failure if the listener is still the same and bound.

### 5. Minor: the log reports a removal that did not occur

`removal()` logs `result.removal?.kind ?? 'mapping-removed'`. The new `nothing` result has a null
`removal`, so each refused add logs `mapping-removed`. No `serve-off` command ran. This is incorrect
evidence in an exposure investigation. Use `result.kind` to select the event.

## Callers and consumers

- `ServeMapping.apply`: one caller, `ExposureController.activate`.
- `ServeMapping.remove`: one caller, `ExposureController.cleanup`. It is used by `disable`,
  `shutdown`, startup while off, a port conflict, and startup with a rewritten Host header.
  Finding 1 applies to these paths.
- `RemovalResult.kind`: two consumers, `ServeMapping.add` (line 193) and
  `ExposureController.removal` (line 477). Both handle `nothing` correctly, except for the log event.
- `deriveDisplayState`: a refused add gives `local-only` plus `permission-denied`, thus `S6`. Correct.

## Checked, no defect found

- Changed DNS name on a visible mapping: the host mismatch gives `conflict`, and the record stays.
- Funnel, duplicate, incomplete or unreadable status: the record stays.
- Two reads that disagree after a completed add: the second read is the later evidence. A `conflict`
  from the first read can show until the next check, which clears it.
- Stale generation after a completed add: the rollback removes an owned mapping before it clears.
- Disable, then enable: `assess(startup)` clears `addFailure`.
- Manual mapping on the managed port: `configured.kind` becomes `manual`, which clears `addFailure`.
- Manual origin on another port: `addFailure` stays, but `S5` does not show it.
- After the user runs the operator command, `S6` stays until a restart. The view text tells the user
  to quit and reopen Ptah, so this agrees with the design.

## Tests

The two focused specs pass (67 tests). They prove the refused add, the retained cause after one
check, and the reset on the next enable. These gaps remain:

- `clears the record without a command when the port is verified free` asserts finding 1 as correct
  behavior. Its events are only `version`, `serve-status`, `clear`, so no backend state is read.
- No test has a timed-out add followed by free reads. The existing timeout test uses unreadable reads.
- No test has a stopped backend, or a different live DNS name, together with an empty status.
- No test proves that `addFailure` clears when a mapping appears, or stays on an unknown status.

## Limits

- I read the Tailscale `main` branch, not each supported version from 1.52. I ran no Tailscale command.
- Findings 1 and 2 come from code traces. I did not reproduce them against a live daemon.
- The review family is the same as the author family, as `context.md` records.
