# Design changes after the independent review

An independent design review by another model family ran in phase 1. Its notes are not part of
the repository. This table lists each point in our own words and what changed.

| Finding | Action | Where |
| --- | --- | --- |
| C1 / C4 / M6 two block-or-page rules, overlapping thresholds, layer overlap | Fixed: one form table with numeric caps, owned by the hint (rows 4-5), hook (row 4) and switch (all rows) | design.md 5.1, switch v4 section 1, mock-up intro note |
| C2 `$prs` / `$ci` scope, polling, second CI truth | Fixed: bound to this remote and the session's branches; reuse `github-review.adapter.ts` ETag client; refresh only on explicit Refresh; `$sessions.ci` is a join; empty checks read `not run`. Verified `listOpenPulls` exists (`github-review.adapter.ts:263`) | design.md 8 |
| C3 in-place page update safety | Fixed: session-scoped ids, sandbox/CSP unchanged, visible version line, "Open full page" above 1600 px | design.md 9 |
| M1 rank order types values | Partly: sources stay at rank 3 behind the switch and the page kit, because the parent set that order; the `$tests` bug is new rank 0; charts stay late | design.md 3 |
| M2 `$tests.passed` shows 0 | Confirmed in `shots/current/8-source-no-data-*`; added as rank 0 bugfix | design.md 3 |
| M3 decision card contract | Fixed: radiogroup, no preselect, append to existing composer text, frozen card inert, one per answer | design.md 3.1, mock-up caption |
| M4 correction loop drops the answer | Fixed: result line and risk lines of the first reply stay | design.md 7.1 |
| M5 states missing in mock-up | Fixed: new section 7 "States" (loading, live, stale, empty, unknown with reason, invalid after correction, other hosts) | mock-up publish copy |
| M7 a11y and min width | Fixed: chart text summary + data table required in v4; board header no longer `aria-hidden`; pages work from 360 px (stricter than the 390 px acceptance) | switch v4 section 2, mock-up |
| M8 forced 3-5 numbers | Fixed: "up to 5 numbers that the sources actually have" | switch v4 section 2 |
| M9 patterns with fixed values and decision line | Fixed: decision line optional; percent computed from "n of m"; sources named generically | switch v4 sections 4, 7 |
| M10 panel answers | Fixed: a panel answer keeps line 1 and the risk lines | switch v4 section 1 |
| M11 text fallback only when publish is missing | Fixed: row 2 of the form table (no ptah-ui hint = text form) | switch v4 section 1 |
| M12 id before the tool has one | Fixed: "A new publish is a new page" until the tool accepts an id | switch v4 section 1, design.md 9 |
| m1 / m2 rank mismatch, duplicate header | Fixed | design.md 3 |
| m3 `status $tasks blocked` not in contract | Recorded as open detail 7 | design.md 3.2 |
| m4 page-kit figure unmeasured | Kept, marked "estimate, not measured" | design.md 10 |
| m7 workspace-relative paths | Fixed | switch v4 section 4 |
| m8 look rules repeat the skill | Kept on purpose: the switch is the only text that is always present when ON; the skill loads on demand | — |
| Test over-claims 1-8 | Fixed: corrections section in results-v2.md | style-test/results-v2.md |
| Re-run a small test on v3/v4 with one real page | Not run in phase 1 (paid calls kept to the planned 24). Proposed as the first step of phase 2 PR 1, before any default-ON decision | report to parent |
| Mock-up shows no designed HTML report page | Not built: the user has already seen such a page (the parent's status dashboard). The intro note explains that report requests still get a page | mock-up intro |
| Phone shots are a frame, not Electron at 390 px | Stated in the intro note; phase 2 acceptance requires real Electron and remote-client shots at 390 px | design.md 3.1b |
