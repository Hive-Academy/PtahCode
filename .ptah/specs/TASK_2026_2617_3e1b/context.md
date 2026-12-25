# Context - TASK_2026_2617_3e1b - Mobile view and responsive layout (epic)

## User request (literal, 2026-12-25)

> I would like u to start epic to fix our mobile view and responsiveness as basically its very bad
> on mobile the vertical sidebars like workspaces and sessions takes a lot of space on mobile also
> top bar is not responsive as well

## Scope

- Target: the renderer `apps/ptah-extension-webview` as the remote browser client shows it on a
  phone (paired through Remote access), and a narrow Electron window, which uses the same layout.
- Not a target: the VS Code extension host. Not in scope: the separate mobile-first PWA of
  `TASK_2026_858_f7b9` (relation recorded in `relatesTo`). This epic fixes the existing renderer.
- Desktop layout at and above the `expanded` breakpoint (1024 px) stays unchanged.
- Release v2.1.5 has priority. Nothing from this epic goes into v2.1.5. Implementation starts only
  on the parent session instruction of 2026-12-25. PR 1974 blocks only the B5 cards.

## Classification

- Type: FEATURE (program / epic). Depth: Full (unclear scope, many files, new UI patterns).
- Phase 1 flow used here: analyze (visual + code audit) -> design -> plan -> STOP for user review.
- Pack: software. UI redesign: `design` -> user Gate 1.7 before any `batch` / `implement`.

## Gate 0.1 (lanes and approval mode)

- Parent instruction: work alone, at most one subagent at a time, normal routing for any CLI lane,
  no pinned CLI. The user reviews the design before implementation.
- Approval mode for Gates 1.7 and 2: `user` (explicit parent instruction: "The user reviews the
  design first"). A lane review, if one runs, is advisory input to the user gate.

## Program phase table

| Phase | Batch / scope | Task ID | Pull request | State |
| --- | --- | --- | --- | --- |
| 1 | Audit, design specification, implementation plan (this folder) | TASK_2026_2617_3e1b | with B1 | approved by user 2026-12-25 |
| 2 | B1 Breakpoints, layout state split, overflow guard test | TASK_2026_2619_d42a | #2025 | in review, stays open until PR 1969 merges |
| 3 | B2 Mobile shell: top app bar and navigation drawer | - | - | not started |
| 4 | B3 Sessions and workspaces in the navigation drawer | - | - | not started |
| 5 | B4 Tablet and narrow window: overlay drawers, git dock as sheet | - | - | not started |
| 6 | B5 Chat, composer, permission and question cards | - | - | implemented, coordinator verification pending |
| 7 | B6 Canvas detail, inspector, split panes | - | - | not started |
| 8 | B7 Tasks, Reviews, Machines on phone | - | - | not started |
| 9 | B8 Apps, Bots, Analytics, Voice on phone | - | - | not started |
| 10 | B9 Settings, dialogs, menus, toasts | - | - | not started |

The session that changes the state of a phase updates its row in the same pull request.

## Documents in this folder

- `visual-audit.md` - measured results from the real remote client (and Electron window).
- `audit.md` - consolidated audit table (severity, file:line, screenshot) with code findings.
- `design-spec.md` - breakpoints, navigation pattern comparison and recommendation, drawers,
  top bar, one-panel rule, state separation.
- `implementation-plan.md` - batches B1-B9, one PR each.
- `decisions.md` - decisions with evidence.
- Screenshots: `audit/*.png` (git-ignored, local only).
