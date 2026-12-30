# TASK_2026_2646_36a8 — Make agent messages visual

## Request
The user wants agent answers as dashboards that they can read at one look (strong hierarchy, symmetry, charts and progress, white space, few words), and a new output style for it. The parent session coordinates; this child session does phase 1 (research and design, no product code), then reports. The user chooses before phase 2 builds anything.

## Phase 1 files
| File | Content |
| --- | --- |
| `research-inventory.md` | Every block, limit, host and failure mode today, with file:line evidence |
| `research-external.md` | Other products and generative UI systems, output-style platform rules, design and reliability sources (cited) |
| `design.md` | Principles, situation gaps, ranked component set with contracts, what not to build, rule layers |
| `style-visual-reports.md` | Draft "Visual reports" output style |
| `style-test/` | Prompts, validator (real parser), A/B run with a low-cost model, results |
| `mockup/index.html` | Self-contained mock-up: 5 situations, today vs proposed, dark/light, desktop/390 px |
| `shots/current/` | Electron screenshots of today's blocks (git-ignored PNG/JPG) |
| `review/` | Independent review from another model family |

## Decisions so far
- Extend ptah-ui and the declarative-dashboard renderer; no model-written inline HTML.
- The style ships as a Ptah-owned built-in with a body (the Claude binary knows only its own built-in names): inject path for Claude, `outputStyleBody` for Codex and provider sessions.
- The hint text "Blocks alone never suffice for reports" and the hook text conflict with the style; phase 2 PR 1 changes both together with the style.
- Revision 3 (user choice through the parent): the user's interim personal style "Visual Reports" (user tier, written by the parent; not edited here) is the baseline for the built-in. Same name. A report is always a designed page; blocks for everything smaller. Page kit + templates (design.md 10), personal-file plan (11). The hint/hook change is withdrawn. 7 findings on the interim file went to the parent.
- Earlier: output styles are exclusive. design.md section 6 compares a full style (A) with a "Visual reports" switch that works with any style (B). Recommendation: B. The user decides.
- Revision 6 (parent, user requirement): decision log, design.md section 13 and rank 8b (own PR after the first blocks). Mock-up section 8 (`#s8`, built by `mockup/build-publish.cjs`, shots by `mockup/shoot-decisions.cjs`), invented data only. The interim real data in the main checkout `.ptah/tmp/decisions/` is read-only and never copied. Open user choice: default of the full-auto setting "record questions as decisions".
- Orchestrator points (revision 2 of design.md): block feedback with one correction per turn through the Stop hook (7.1); one readable text form for VS Code, CLI, bots, copy and voice (7.2); `$sessions`, `$prs`, `$ci`, `$tasks` ranked high, plus `ptah_report_data` for pages (8); in-place page update by id (9); Haiku calls kept to 16 (1 repetition).

## File ownership by other sessions (tell the parent before a change)
- TASK_2026_2647 (remote client): permission-request-card, question-card, agent-card-permission, composer-compact-bar, chat-input, `vscode.service.ts` ("disable while not connected").
- The remote-open session, slice A3 (remote open of pages, Markdown files and display surfaces): `artifact-viewer.component.ts`, `display-panel.component.ts` change there first.
- Mobile epic (PRs #2075, #2076, chat library), bots PR #2084, Memory page: no shared file planned in phase 1.

Phase 2 items that touch these files: decision card (fills the composer: chat-input, composer-compact-bar), page update in place (artifact-viewer), display-panel changes for new blocks, and any `vscode.service.ts` host check. Each needs a message to the parent first.

## Lanes
- style-test: codex lane (phase style-test), runs Claude Haiku through the `claude` CLI in a /tmp sandbox.
- mock-up: ui-ux-designer subagent (route: design subagent).
- shots-current: visual-reviewer subagent. The route chose a grok lane, but lanes must not build; Electron screenshots need a build, so a subagent runs it.
- review: grok lane (different family), after the mock-up and the test results.

## Phase 2 order (parent decision, 2026-12-29; replaces the earlier order)
Phase 1 is accepted. User rule: take the recommended option, record it, do not block. User choices (can still change): 1(a) switch, default OFF; 2(a) page kit + host sources + status board first; 3(a) a click on a decision option fills the message box.

One PR each. Each PR starts from the latest `origin/main` in its own worktree and branch. Each PR is small enough for one review. Two PRs can run in parallel only when their files are disjoint.
| PR | Content | State |
| --- | --- | --- |
| 0 | `$tests` shows `0` when no test run was detected: every scalar reads "not detected" (TASK_2026_2651, PR #2186) | in review |
| 1 | switch + gate in code (user-facing sessions only, design.md 12) + form table | todo |
| 2 | page kit + templates, including the decision log page | todo |
| 3 | `$sessions` / `$prs` / `$ci` + status board + `ptah_report_data` + wider `$tests` detection (verify, `ptah_run_check`, lanes; design.md 8) | todo |
| 4 | decision log: store, tools, waiting count, reply from the page (design.md 13) | todo |
| 5+ | update by stable id (after slice A3), block feedback, steps + verdict, text form, decision card, `$tasks`, the rest | todo |

Paid model calls: none without a new approval from the parent. The user tries the style in a real chat; the parent forwards the feedback.
Mock-up: do not publish it again only for the decision log screen. PR 4 shows it in Electron. The last published mock-up artifact stays as it is.

### Mock-up notes from the parent (rules for all product work)
- Row order: what needs the user comes first (as the status board does).
- A review verdict never shows "Error:". Its state is "Do not merge yet". "Error" means that something in Ptah failed.
- Never show internal source names ("from $sessions · $prs · $ci"). Show "Live from Ptah, 21:40".
- "Block source" goes in a menu, not below each message.
- A needed decision is the strongest element on the screen, stronger than a warning box.
