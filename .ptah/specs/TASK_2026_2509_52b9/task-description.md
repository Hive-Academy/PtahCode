# Requirements — TASK_2026_2509_52b9

Phase P4 of TASK_2026_2505_6fb7. Read the epic `context.md` for the background and the
constraints.

## Goal

Prove that the desktop controls work on Ubuntu across the display configurations that users have.
Cover mixed DPI, multiple monitors, cancellation, and the rule that no code path forces window
focus.

## Scope

- A documented test matrix with four groups:
  1. Mixed DPI: one monitor at scale 1 and one monitor at a fractional or integer scale above 1.
  2. Multiple monitors: two or more monitors, with a monitor to the left of the origin and a
     monitor below it.
  3. Cancellation: consent refused, stop pressed during a capture, stop pressed during an input
     sequence, and user takeover during a drag.
  4. No forced focus: every scenario runs while the target window is not focused.
- Automated checks where the environment allows them. A deterministic check for the coordinate
  conversion, and a check that the source contains no focus, raise or GNOME Shell screenshot call.
- A manual procedure for each scenario that needs a physical monitor set or a human consent
  action. The procedure states the setup, the steps and the expected result.
- An evidence record per scenario: the result, the host version and the GNOME version.

## Out of scope

- Adding or changing a product feature. This phase only verifies.
- Running the full end-to-end suite.
- Windows, macOS, Linux X11, Linux KDE and Linux wlroots coverage.
- Performance measurement of the capture stream.

## Acceptance criteria

1. The matrix lists every scenario of the four groups, each with a setup, a procedure and an
   expected result.
2. On a mixed DPI setup, a pointer operation lands on the requested point on each monitor, and the
   error stays within one logical pixel.
3. On a multiple monitor setup, `listMonitors` reports each monitor, and a capture of each monitor
   returns the content of that monitor.
4. A region capture on a scaled monitor returns the requested rectangle, with no offset error.
5. Each cancellation scenario stops the operation, and every later operation reports the
   revocation reason.
6. A refused consent leaves the host stable, and starts no retry loop.
7. Every scenario passes while the target window is not focused, and no window gains focus during
   the run.
8. An automated check fails if the source gains a focus call, a raise call or a GNOME Shell
   screenshot call.
9. The evidence record holds a result for every scenario. A scenario that cannot run states the
   reason.

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Privacy: a test capture can record private data into an evidence file. | High | Capture only a test window with synthetic content. Do not commit capture images. |
| Security: a test input sequence reaches the wrong application. | Medium | Run each input scenario against a dedicated test window, and check the target before the input. |
| Consent revocation passes in a test but not for a user, because the test uses a shortcut. | Medium | Drive the revocation through the user-visible stop control, not through an internal call. |
| A monitor set with mixed DPI is not available on the test machine. | Medium | Define the setup needed for each scenario. Record a scenario that cannot run as not run, and never as a pass. |
| A manual scenario is reported as a pass without evidence. | Medium | Require the evidence record for every scenario before the task closes. |

## Dependencies

Depends on TASK_2026_2508_0b10. Last phase of the epic TASK_2026_2505_6fb7.
