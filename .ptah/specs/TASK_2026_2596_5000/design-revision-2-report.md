# Design revision 2 report - TASK_2026_2596_5000

Scope: the open items of the round 1 re-review (design-spec-review.md). The flow is unchanged. H = `prototype/index.html`, D = `design-spec.md`. Check names refer to `.ptah/tmp/r2_check.js` (Playwright Chromium, static file).

| Item | Change | Location | Check result |
| --- | --- | --- | --- |
| 2 | The detached result reads `res.full` and shows the destination ("is copied to <path>"). It stays until the open succeeds or the user dismisses it | H `LATE`, `opTile`, `openPath`, `resume`; D section 5 "Leaving and returning" | PASS: Clone, Skip, Keep running, completion, Back shows owner/name and path, no "undefined"; a failed open keeps the result |
| 3 | Open it, Open again, Retry opening and clone-only retry all run the access check. No Continue while it checks or asks. A departure keeps the question (Project shows it again; Home and Project show Review). Not now stays declined | H `showResult`, `gitOpen`, `askTile`, `discard`, `go`, `project`; D "Git access" | PASS: listed, pasted, created, clone-only and open-only paths; Keep running, return, Open it; Skip then Back; Home Review; Not now then Check again |
| 8 | "Clone it instead" opens the clone picker with the repository selected, never Create. A retained destination is shown; "Clone again" no longer restores an unseen folder | H `cloneinstead`, `cloneagain`, `resume`; presets `n-unknown`, `n-namesake` now carry a chosen folder; D work table | PASS: no Create button; Clone again starts stage 1 at the shown path; with no folder nothing starts |
| 9 | One manual block and one open state for each provider. Guide and "Do it myself" have different focus keys | H `cli` (`S.man[id]`, `guide:<id>`); D components table | PASS: one `#man-copilot`, both controls agree; no duplicate ID or focus key in any preset, also with disclosures open |
| 10 | Example Codex is v0.180.0. New preset `l-codex-old`: version guidance and Check again, no key button until the result is needs-key. The empty note comes from the rows | H `LANE`, `cli`, `recheckl`; D section 5C | PASS: old, then re-detect, then Add API key; in `l-none` a Copilot install gives a lane with Test, focus on Test, no empty note |
| 12 | Focus restoration fixed with item 9; the consent focus rule is kept (item 3) | H as items 3 and 9; D section 8 | PASS: focus stays on Guide and on Do it myself; the question takes focus. The 61 checks in `capture.js` also pass |
| Body copy | 14/20 for action, consent and consequence sentences (H1). Labels, hints, states, metadata and the step subtitle stay 12/16 | H `.say`, `.note`, dialog text; D type table | PASS: 10 sampled sentences compute to 14px/20px |
| Compact chat tooltip | "Back to chat" has the shared tooltip on hover and keyboard focus at 560px and below | H bar, `.chatbtn`; D icons table | PASS at 480px: hover and Tab focus |

## Whole-file checks

| Check | Result |
| --- | --- |
| `r2_check.js` | 50 passed, 0 failed, 96 presets |
| `capture.js` | 61 passed, 0 failed; no script errors, overflow, unnamed or small controls, or text below 4.5:1 |
| Horizontal overflow, 1280 and 480px, both themes | none |
| Main views at 1280x800 | all fit (scroll height 800px, also `k-consent`, `g-signedout`, `c-switch`) |
| Still scrolling at 1280x800 | More options 834px, organizations failed 884px, failed lane install with log 811px, open lane guide 837px |
| Sticky footer | visible in every preset, theme and width |

## Looked at

Contact sheets of views with changed text: installing, switch confirmation, Git question, create form, failed lane, clone-only retry, gh missing, old Codex, detached result and no lanes (1280px); Git question, failed connection, failed lane, detached result and the tooltip (480px). The old Codex row still said "Needs an OpenAI key"; it now says "Needs a newer Codex". Not every captured image was opened.

## Limits

No Electron run, screen reader, build or product test. The prototype holds one unsettled Git question and one detached result at a time; D requires the host to keep them for each repository.
