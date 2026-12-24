# Context

Final docs and dry-run plan for release v2.1.5.

- Branch: `docs/release-2-1-5-final`. Base: `main` at `c28b156795`.
- Release notes: `release-notes-v2.1.5.md` (GitHub release body format).
- PR 1969 body draft: `pr-1969-body.md`. Do not edit PR 1969 without the user.
- User docs: `apps/ptah-docs`.
- Dry-run plan and Linux checklist: `.ptah/tmp/release-2-1-5-plan.md` (not tracked).
- Source drafts: task `TASK_2026_2586_1029`.

## State

- Do not push before the parent session sends a message.
- Docs describe PR 1985 and PR 1974 before their merge. Check them again after the merge.
- Scope change: the New Project blueprints are in the release
  (`feat/new-project-flow-blueprints-nopi`, checked at `36f11c289c`, no pull request yet).
  Replace `BLUEPRINT_PR` in the release notes and the PR 1969 body draft.
- Push after PRs 1985, 2000, 1974, 2015 and the blueprint PR are in `main`, and after a
  message from the parent session.
- `new-project-start.webp` comes from the Electron pictures of task `TASK_2026_2581_3947`.
  Those pictures are older than the last `main` merge of the blueprint branch.
- PR 1974 adds its own Unsloth page. It says "supported Linux desktop app", but the PR offers Pi on three systems.

## Not covered by new docs

- Plan limits board (Dials and Bars views).
- Persistent browser profile.
- Screenshots of the blueprint pages. No existing picture shows them.
