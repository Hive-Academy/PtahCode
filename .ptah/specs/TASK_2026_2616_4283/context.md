# Context

GitHub issue 2016 and its comment "Contract additions from building the first app". Program
task for Spaces. This task is milestone 1.

Coordinator: child session "Spaces: MCP Apps host (#2016)" in worktree
`.claude-worktrees/feat-spaces-mcp-apps-2f9c65e50d0a`, branch `feat/spaces-mcp-apps`.

## Phase 1 (this start)

Security evidence and the plan only. No product code until the parent session approves.

Deliverables: `task-description.md`, `security-evidence.md`, `implementation-plan.md`,
`plan-review.md` (independent review and answers).

## Earlier work reused

- TASK_2026_490_583c: research (`research-mcp-apps.md`, `ptah-integration-seams.md`,
  `defect-register.md`).
- TASK_2026_496_fc4a: one owner for each upstream connection, `strictMcpConfig: true`
  (`spike-report.md`).
- TASK_2026_497_debb: containment comparison and the 17 attack pages (`fixtures/`).
- TASK_2026_491_e0da (merged): shell permission policy and frame navigation guard.
- The shipped artifact container: `apps/ptah-electron/src/artifacts/artifact-protocol.ts` and
  `apps/ptah-electron-e2e/src/specs/artifacts/artifact-containment.spec.ts`.

## Execution

- Approval mode for document gates: `user` through the parent session (phase 1 stops for
  approval).
- Lanes: the account limit is shared. Few subagents. Plan review by another model family if
  `ptah_agent_list` shows one, else a reviewer subagent with only the plan and the issue.

## Program phases

| Phase | Task | Pull request | State |
| --- | --- | --- | --- |
| Milestone 1, phase 1 (evidence and plan) | TASK_2026_2616_4283 | none yet | in progress |
