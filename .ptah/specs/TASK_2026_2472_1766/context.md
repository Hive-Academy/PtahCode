# Task Context - TASK_2026_2472_1766

## User Request

Fix GitHub issue #1766 of the open-source PtahCode repository
(upstream Hive-Academy/PtahCode), end to end, and deliver a pull request.

Issue: "fix(agent-sdk): route log should describe the child env, not the
profile override". Follow-up to the CodeRabbit thread on #1763 (Minor,
accepted). The log at `sdk-query-options-builder.ts` (~2051) reads
`credential` and `endpoint` from `effectiveAuthEnv`; `options.env` is composed
from the workspace resolution (~2149-2153) and does not merge a non-named
profile's `authEnvOverride`.

## Task Type

BUGFIX

## Complexity

Small - one builder, one route-summary type, one spec file.

## Strategy

Worktree `.claude-worktrees/agent-sdk-route-log`, branch
`fix/agent-sdk-route-log`, based on main. Implement, run the focused specs,
scoped lint/typecheck and the `--related` test target, then commit, push to the
`fork` remote and open the upstream PR.

## Facts

- #1758 provider-id flattening is already on main
  (`c6bf0b84f3 refactor(auth-providers,agent-sdk): one provider id per
  connection`), verified with `git merge-base --is-ancestor`; no rebase needed.
- The Nx project owning the files is `@ptah-extension/agent-sdk`
  (`libs/backend/agent-sdk/project.json`).
