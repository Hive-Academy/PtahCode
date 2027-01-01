---
id: TASK_2026_2492_1668
status: in_review
type: DEVOPS
title: 'ci(sync-release-branch): open a PR into release/* instead of pushing'
depends_on: []
created: '2026-12-16T00:00:00.000Z'
updated: '2026-12-16T00:00:00.000Z'
description: >-
  Issue #1668: the release ruleset requires a pull request and GITHUB_TOKEN
  cannot bypass it, so the sync workflow must push its sync commit to a
  throwaway branch and open a PR into release/<target>. It never merges the
  PR and never dispatches a deploy or publish workflow; a person does both.
labels:
  - ci
  - release
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here: prose belongs in ./context.md. -->

GitHub issue #1668: `sync-release-branch.yml` cannot push to `release/*`; it must open a PR instead.

Full context and decisions live in [./context.md](./context.md) and [./decisions.md](./decisions.md).
