# Design revision 1 report

Input: design-spec-review.md (round 0, REVISE), decisions.md G1-G8, and the user's visual direction relayed by the coordinator. No finding was rejected.

| Item | Result | Changed | Checked |
| --- | --- | --- | --- |
| 1 | Applied | Spec 5B "One submit path". Prototype `problem()`, `submit()`, `pasted()`, `nameErr()`, folder picker | 8 checks: `-foo` + Enter, no folder by Enter and by click, unwritable folder, `org/..`, reserved name, picker dismissed, valid create |
| 2 | Applied | Spec 5 "Leaving and returning". Prototype `leave()`, dialog, `cancelOp()`, `finishOp()`, background tile | 17 checks: five exits with Escape, focus after a stage change, keep, cancel, stop failure, completion while open |
| 3 | Applied | Spec 5B "Git access". Prototype `access()`, `checkAcc()` | 5 checks: listed, pasted and created repository ask first; Check again after Not now allows nothing; Allow verifies |
| 4 | Applied | Spec 5B GitHub table. Prototype `ghGate()`, `signedIn()`, `discard()`; new states browser, refused, oldgit, manual, unknown-store | 2 checks for cleared codes and a late approval. Failure variants beyond the integrity check are text only |
| 5 | Applied (G7) | Spec 4 "Strip states", 5 "Leaving and returning". Prototype `strip()`, Home link, `advance()`, accounts-fail | 4 checks. Landing and link rules cite T2; text only |
| 6 | Applied | Spec 5A. Prototype `confirmBox()`, `provCard()`, workspace scope, save lock, stale, unreadable | 5 checks |
| 7 | Applied | Spec 5B local folder table. Prototype `openPath()`, `folderCard()` | 3 checks. Replaced requests: by code, not scripted |
| 8 | Applied | Spec 5B "Work" and submit tables. Prototype `result()`; new states noaccess, disk, namesake, absent, orgs-fail | Rendered in all theme and width passes. The Check GitHub outcomes were not clicked by script. Expired auth uses "Sign in again" |
| 9 | Applied | Spec 4 reuse table, 5A. Prototype `assisted()`, `manual()`, timers per provider, moving bar without a percentage | 4 checks: one Install, working method buttons, cancel leaves other installs running, same run on Connect and CLI tools |
| 10 | Applied (G6) | Spec 5C. Prototype `cli()`; new states guide, signin, partial, readfail, empty none | 6 checks: Continue and Skip visible at 1280 and 480 without a scroll. Codex below 0.177.3 and Claude repair are text only |
| 11 | Applied | Spec 5D. Prototype `home()`; new states status-fail, openfail | 4 checks |
| 12 | Applied | Spec 5 focus columns, section 8. Prototype `render()`, `follow()`, unique focus keys, alert region | 3 checks, with the keyboard path, plus focus targets in 1-7. No screen reader test |
| 13 | Applied | Spec 7. Prototype wrap and truncate rules | Overflow pass with an 85-character name on Project, Clone, cloning, Create and Home at both widths: none |
| 14 / G6 | Applied | Spec 3, 5C, 7. Compact Add more cards, sticky action bar. Continue ended at 1208px before; the CLI tools page is now 687px high | Same 6 checks as finding 10; heights in spec 7 |
| Note 15 | Applied (G5) | Spec 3: "at most three columns", one-column rows, reason in the bar. State `c-fifth-open` | Looked at the fifth provider expanded, light, 1280 |
| Note 16 | Applied | Spec 4 tokens (glass line, spacing, focus offset, caption), 7 (720 and 560 boundaries), 9 (claim and limits) | New rendered contrast pass; it found real failures (3.2:1), which are fixed |
| Note 17 | Applied | Spec 6 rules. Headings name the goal, one manual link, one review line, one disabled reason | Looked at the GitHub, create and empty Home states |
| Open questions | Resolved as answered | Spec 12 | - |
| User direction | Applied | Spec 1, 3, 4 (glass roles, tokens, icons), 7. Real scene image embedded; page is 397 KB. Vendor marks and lucide icons. 12px smallest text, 32 and 24px controls | Heights measured: all default main views fit 1280x800; four opened states do not (spec 7). Before and after: `prototype/screenshots/compare/`. Reduced transparency measured and looked at |

"Checks" are the scripted checks of `prototype/capture.js`: 61 passed, 0 failed. No Electron run, screen reader test or product test was made.
