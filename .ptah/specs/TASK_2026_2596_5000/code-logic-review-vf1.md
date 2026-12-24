# Code logic review: VF1 (first review)

Reviewed-Run: subagent:a50832f530c6098d4
Reviewer family: Claude (Opus)

R = `libs/frontend/onboarding/src/lib/ready/`, C = `libs/frontend/chat/src/lib/settings/`.
Blocking 0, Serious 0, Moderate 2, Minor 2. All found by reading; none reproduced.

## Open defects
### D1. Moderate: the status live regions leave the accessibility tree while empty
- Where: `C/providers/cli-setup/cli-setup-action.component.ts:118-123`; `C/providers/cli-setup/cli-setup-guide.component.ts:115-120`.
- Sequence: open Connect or the cards, press Install (or Copy in the manual view). Before, whitespace kept the `p` rendered, so the region existed before its text.
  Now it is truly empty, `empty:hidden` gives `display: none`, and the region appears in the same change as its first text.
- Effect: a live region that appears together with its text is often not announced. "Installing. This can take a few minutes.", a first start failure and
  "Copied" can be silent. The page announcer does not cover these texts (`R/ready-connection-step.page.ts:380-392`). No screen reader was run.
- Fix: keep `[textContent]`, replace `empty:hidden` with `empty:sr-only`. It is absolutely positioned, so it takes no row, and it stays in the tree.
  Assert the class in the test: the present test checks only that the node is empty.

### D2. Moderate: on Connect, "choose Do it myself" can name a control that is not shown
- Where: `C/providers/cli-setup/cli-setup-action.component.ts:461-469,722-727`; `R/provider-panel.component.ts:300-310,333-343`.
- Sequence: a CLI is missing, Details is closed, press Install, and the host refuses (`no-installer`) or the call fails (`unavailable`, also an RPC timeout).
  There is no failed run, so `failedInstall()` is false and the direct "Do it myself" link is not rendered. The other one is inside the closed Details.
- Effect: the text sends the user to a control that is not on the screen. After `no-installer` the row also has no Install or Retry, so this text is the only guidance.
  The report calls item 13 complete for these two failures. The new test covers only a run with status `failed`.
- Fix: in the panel, bind `[manualLabel]="failedInstall() || expanded() ? 'Do it myself' : 'Do it myself in Details'"`. Add a test for `no-installer` with Details closed.

### D3. Minor: the log can still show twice after a cancelled run
- Where: `C/providers/cli-setup/cli-setup-guide.component.ts:297-301` against `cli-setup-action.component.ts:130,363-367`.
- Sequence: cancel an install that wrote lines, press Install again, and the call fails with `unavailable`. The run stays `cancelled`, but `startFailure` makes `retry()` true,
  so the action shows the log. The guide tests only the run status, so with the manual view open it shows the same log too (Connect and cards).
- Effect: item 10 returns in this state. No text is lost.
- Fix: accept and record it, or share the start failure through `CliInstallStateStore` and use one condition in both components.

### D4. Minor: the `unavailable` text names "Install for me", which Connect and the cards do not have
- Where: `C/providers/cli-setup/cli-setup-action.component.ts:726-727`. Sequence as in D2 with `unavailable`. The button there is "Install", then "Retry".
- Fix: outside `legacy`, use "Ptah could not start the install.", then the hint.

## Checked, no defect
| Subject | Evidence |
| --- | --- |
| Log in other states | Running, failed and timeout: the action has it. Cancelled and succeeded: the guide keeps it. Refused card: `besideAction` is false, so the guide has it |
| Commands | The extra commands moved into their own method. In the catalog only Windows CMD (Claude, Antigravity) is such a command; both stay reachable, now also on the cards |
| Settings wizard | Both uses take the full guide with default inputs. It keeps "use a command below", all commands, its log and the `self-start` alignment |
| Defaults | `manualLabel`, `headingLevel` 3 and `besideAction` false keep the old result for a host that sets nothing, except the corrected failure text |
| Cards | `primary` false and "Guide" are set; the Guide button exists on every card, also after a refusal |
| Headings, landmark | The app root has the `main`; the frame is now a `div`. Connect: h1, then h2. Cards: h3 under the h3 of the strip, as before |
| Heading focus | The shell finds `h1[tabindex="-1"]` in the outlet container, not through `main`. Unchanged |
| Connection name | Every provider kind has an option, so `connectionOption` does not throw here; "other" and "loading" keep their own name |
| E2E and test IDs | No spec selects the removed `main`. `v2-surfaces.shot.ts:29` uses the `main` role, and one landmark is safer for it. No test ID was removed |

## Tests
- Run here: onboarding, 4 changed specs, 55 passed; chat, 3 changed specs plus `cli-orchestration-matrix`, 89 passed.
- By reading, each new behavior test fails on the old code. The panel order test guards new class names only; it does not prove the wrap.
- Items 2, 9 and 11 have no test. That is correct for style changes and leaves them to the visual check.

## Limits
No build, app, screen reader or old-code test run. Colors, layout and the temporary capture file were not reviewed.

Verdict: REVISE
