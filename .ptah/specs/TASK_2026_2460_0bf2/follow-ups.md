# Follow-ups — plan-limit card visual redesign (TASK_2026_2460_0bf2)

Work this task records but deliberately leaves out of pull request #1797. The merge rule of the
coordinating session: only a verified Critical or Major finding blocks the merge, so a Minor
finding raised after the last accepted fix is recorded here instead of fixed in the same pull
request.

## F1 — `formatResetSpan` rounds up across a unit boundary

**Source:** PtahCode Review on `1286a869f9`, Minor, "Keep sub-minute and sub-hour resets below
their unit boundaries". Verified against the code.

**Where:** `libs/shared/src/lib/utils/plan-limits/limits-format.ts:136`.

```ts
const minutes = Math.round((resetsAt - now) / MS_PER_MINUTE);
if (minutes < 1) return '<1m';
if (minutes < 60) return `${minutes}m`;
```

Rounding to the nearest minute before the unit is chosen moves the span to the next unit early:

| Time left | Printed | Correct |
|---|---|---|
| 40 s | `1m` | `<1m` |
| 59 min 40 s | `1h` | `59m` |
| 23 h 59 min 40 s | `1d` | `23h` |

The figure overstates the remaining time by less than one unit, in both densities. It is a
display-only defect of the compact status column; `formatResetRelative`, which the detail and the
tooltip print, is not affected, because it tests the raw millisecond span.

**Fix:** choose the unit from the elapsed duration with `Math.floor`, keep every positive span
below one minute as `<1m`, and cover the boundaries just below and at one minute, one hour and
one day. `formatResetSpan` has a direct test in
`libs/shared/src/lib/utils/plan-limits/limits-view.spec.ts` ("writes a compact reset span for the
row status column"), so the boundary cases belong beside it.

**Scope:** `libs/shared` only; no template and no capture change.

## F2 — The `success` meter fill measures 2.85:1 against the dark track

Pre-existing, identical on `main`, recorded in full in `contrast-measurements.md`. Below WCAG SC
1.4.11, and `--ptah-meter-track` is global to every meter in the product, so the fix is a token
change with its own review.
