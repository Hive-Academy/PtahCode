# Code Logic Review: TASK_2027_044_a2c7

Reviewed HEAD `3f3525a343` (`git diff origin/main...HEAD`). The review started on the staged diff;
the commit appeared during the review. The committed tree differs from it only in `task.md`.

Paths below are relative to `libs/backend/`.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 8/10 |
| Assessment | APPROVED |
| Blocking issues | 0 |
| Serious issues | 0 |
| Moderate issues | 2 (neither introduced by this diff) |
| Minor issues | 2 |

The cause is confirmed and the fix closes it for start, resume and slash relaunch. The two
moderate items keep this from a 9. Both are other places where provider lookups still disagree.

## Cause

- Start: admission uses `config.workspaceId ?? identity?.workspaceId ?? config.projectPath`
  (`rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.ts:176`). The builder used
  `projectPath`. It now uses `authWorkspaceOf`
  (`agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:1861`). Correct.
- Resume and slash: admission takes the workspace from the stored identity (`metadata.workspaceId`).
  The adapter now gives the builder the same value (`sdk-agent-adapter.ts:2269`, `:3242`).
- The child env is composed only from the builder's resolution (`sdk-query-options-builder.ts:2565`),
  so this lookup selects the credentials.

## Moderate

### M1. Carry-over still resolves the provider by folder (pre-existing)

- `rpc-handlers/src/lib/chat/session/chat-carry-over.service.ts:397` and `:651` call
  `resolveActiveAuthForPath(folder)`, where `folder` is the session folder.
- Scenario: a worktree session. The workspace provider differs from the global default.
- Effect: the offer and eligibility compare against the global default, and the readiness probe
  uses the worktree as `workspaceId`. The offer can be missing or name the wrong provider.
- Not on the launch path that failed. Suggested follow-up: use the stored workspace.

### M2. Resume: admission uses the stored provider, the builder uses the current one (pre-existing)

- Admission with a stored identity serves `existingIdentity.providerId`
  (`auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts:320`, `:449`).
- The builder resolves the workspace's current provider (`sdk-query-options-builder.ts:1861-1874`)
  and composes the child env from it (`:2565`).
- Scenario: a Claude session in a worktree; the workspace later changes provider. The resume runs
  on the new provider, or is refused if that is Codex. Before this diff it used the global default,
  which could match the stored provider by chance.
- Worktree sessions now behave like folder sessions, so this is not a new defect.

## Minor

- `sdk-agent-adapter.ts:1390`: bot admission reads `projectPath`, on start and resume. A bot session
  in a worktree can be refused when the global default is Codex. `context.md` records this limit.
- `rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts:472` and
  `chat-session.service.ts` (the `resolveClaudeExecution` fallback on resume) pass the folder when
  `runtimeProfile` is absent. It is an optional dependency, so this matters only on a host without it.

## Five logic questions

1. Silent failure: a record without `workspaceId` still uses the folder and can run on the global
   default. This is the documented limit.
2. Unexpected user action: changing the workspace provider, then resuming a worktree chat (M2).
3. Wrong answer from input: blank `workspaceId` is handled (`auth-workspace.ts:12`,
   `blankToUndefined` in the adapter).
4. Dependency failure: a stored workspace that is closed is refused by admission (`authorize`,
   `chat-runtime-profile.service.ts:179`). The gateway clears the session link when its workspace
   changes (`messaging-gateway/src/lib/commands/gateway-command.service.ts:362`).
5. Missing: M1.

## Callers and wrong-provider risk

- Chat start, ptah-cli chat and gateway start pass the opened workspace. A worktree opened as its
  own workspace is stored with itself, so its own provider setting still applies.
- Agent children store the parent root, which their admission also uses.
- A fork copies the source `workspaceId` (`helpers/session-fork.service.ts:98`, `:154`).
- Only the Pi branch sends `workspaceId` on resume (`chat-session.service.ts`, resume config).
- No path found by which a caller's input selects another workspace's credentials. The value comes
  from host-written metadata.

## Side effects of `workspaceId` on resumed and relaunched records

- `getLiveWorkspaceRoots` and `getSessionIdsForWorkspace`
  (`helpers/session-lifecycle/session-control.service.ts:822-878`): resumed worktree chats now
  group under the parent, so its key or auth change retires them. This is intended.
- `apps/ptah-electron/src/di/live-chat-session-resolver.ts:19`, the legacy Codex settings reader and
  session handoff now see the parent root, as they do for a fresh child.
- Teardown events, permissions, output style and plugin lineage use `projectPath`, `cwd` or stored
  roots. They do not change.

## Data flow

1. Caller config (folder): OK.
2. Adapter adds the stored workspace: OK. A live-stream reuse returns earlier and keeps its record.
3. Builder resolves auth by workspace: OK, see M2.
4. Child env and `cwd`: OK, `cwd` is still the worktree.

## Checks and uncertainty

- Ran `sdk-agent-adapter.lineage.spec.ts` and `sdk-query-options-builder.session-env.spec.ts`:
  2 suites, 9 tests passed. The 1995 tests and `tsc` were reported by the author and not rerun.
- Not traced: one-shot runner and CLI lane internals (they do not receive these session fields),
  and live model change beyond its stored-workspace read.

## Verdict

APPROVE. Confidence: MEDIUM-HIGH. Top risk: M2.
