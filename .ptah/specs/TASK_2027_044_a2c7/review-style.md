# Code style review: TASK_2027_044_a2c7

Verdict: APPROVED (0 blocking, 0 serious, 3 minor). Score 8/10.
SHA: 3f3525a3439be88296b4e7c2093d76e77bf2cccc. Paths are under `libs/backend/agent-sdk/src/lib/`.

## Minor

1. `sdk-agent-adapter.ts:2269-2271` and `:3242-3254`: one rule (caller `workspaceId`, else the stored one) is written in two shapes. The slash form uses an inverted ternary and repeats `slashBotId && !sessionConfig?.botId` twice. The copies can drift. Compute `botId` and `workspaceId` once, then use two conditional spreads as the resume does. A shared helper is optional with only two users.
2. `sdk-agent-adapter.lineage.spec.ts:120-138`: no case gives a caller `workspaceId` that differs from the stored one, so the precedence in both paths is not pinned.
3. `helpers/sdk-query-options-builder.ts:1861-1862`: `?? sessionConfig.projectPath` cannot change the value, because `authWorkspaceOf` already falls back to `projectPath`. It only narrows the type. A generic or overloaded return type on the helper would remove it.

## Note, not counted

- `helpers/sdk-query-options-builder.ts:1961` still passes `projectPath` as `selectionWorkspacePath` for the output style, while `chat-slash-command-router.service.ts` passes the workspace path. It is outside this provider fix. It could be added to the Limits in `context.md` or made a follow-up.

## Checks

- Helper and its users: `session-control.service.ts` keeps the same behaviour (`rec.config` is passed). The helper comment is accurate.
- Child start passes `workspaceId: workspaceRoot` and `projectPath: worktree` (`rpc-handlers/.../chat-session.service.ts`, `startAgentChildSession`), so the builder change reaches that path.
- Tests without the change, reasoned from the code: the builder test would resolve `openai-codex` for the worktree and throw. Both new lineage assertions would find no `workspaceId`. All discriminate.
- Both changed specs: 2 suites, 9 tests passed. Diagnostics on the adapter, builder and builder spec: 0 errors.
- Comments: none found that now describes the old behaviour, in the changed code and a targeted search of `agent-sdk`.
- `context.md`: the code claims match. The dated incidents cannot be checked from the code. The admission order is `config.workspaceId ?? identity.workspaceId ?? projectPath`, as described.
- Boundaries and types: no new cross-library import, no `any`, no suppression. Much of the builder spec diff is formatting only.
