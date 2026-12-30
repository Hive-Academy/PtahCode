# Context: Stop the macOS git-real-git CI job from failing for lack of a runner (TASK_2026_2672_1a24)

GitHub issue: #1986. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

`git-real-git` includes `macos-latest` on every open-PR push, with no path or affected-project filter, so PRs get failed checks that no code change can fix.

## Where in the code

- `.github/workflows/ci.yml:405-424`

## Acceptance

1. The macOS leg runs only when it can get a runner and the change affects git code (or on a schedule), and a missing runner does not fail the PR.
2. The decision is documented in the workflow.

## Priority

P3, medium value.
