# Fix D: prompt-isolation spec after merging origin/main

**Verdict**: spec harness fix. No defect in our gating code; no production code changed.

## Root cause

All 7 failures have one cause: `TypeError: this.modelSettings.selectedModelForPath is not a function`.

Main replaced `modelSettings.selectedModel.get()` with `modelSettings.selectedModelForPath(...)`
in `chat-session.service.ts`. Our harness still mocked only `selectedModel.get`. Main made the
same mock change in its own specs (for example `chat-session.provider-session.spec.ts`).
`childAuthRoot` and `childProviderLabel` cause none of the failures.

The errors below were printed by temporary instrumentation, since removed.

| Failing test | Observed error |
| --- | --- |
| custom: sends a first message as the user wrote it | the TypeError, in `launchSdkSession` (line 4051) |
| custom: refuses a child session when the workspace switches during the launch | the TypeError, same line; thrown before `prepare`, so 0 calls |
| custom: refuses a handoff when the workspace switches during the launch | `the session launch failed (TypeError).` (1) |
| custom: resumes a stored session with the user text only | the TypeError, returned by `chat:continue` (2) |
| built-in: appends phase and skill text on a phase launch | the TypeError, in `launchSdkSession` (line 4051) |
| built-in: starts a handoff with its text | `the session launch failed (TypeError).` (1) |
| built-in: hands the interrupted agents back after a native resume | the TypeError, returned by `chat:continue` (2) |

1. The handoff path redacts the message and reports only the error class. It uses the same
   `launchSdkSession`, and the same mock change fixes it.
2. The resume path makes its own `selectedModelForPath(authWorkspace)` call.

## Change

`libs/backend/rpc-handlers/src/lib/chat/session/chat-session.prompt-isolation.spec.ts`, one line:
`modelSettings: { selectedModelForPath: () => 'default' }`. No assertion changed.

## Gating checked against main's changes (by reading the merged code)

- Child start and child route preparation test the provider of main's new `childAuthRoot`, the
  same root that the launch uses. A parent that runs in a worktree is therefore gated on its own
  workspace provider.
- The handoff check reads the provider of `workspaceRoot`.
- The check in `launchSdkSession` still tests the provider that the launch resolved.
- Follow-ups use the stored provider of the session.

The harness uses one root for everything, so no test here covers a custom-agent parent whose
run folder differs from its workspace.

## Results

- `chat-session.prompt-isolation.spec.ts`: 25 passed, 0 failed.
- `chat-session-child-provider.spec.ts` and `chat-session.provider-session.spec.ts`: 21 passed, 0 failed.
- `tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json`: exit 0.
- `eslint` on the changed spec: exit 0.
- Not run, as instructed: `npm run verify`, `nx`.

Logs: `.ptah/tmp/p1-fixD-*.log`.

## Outside this fix

`.ptah/specs/TASK_2027_047_5fc8/implementation-plan.md` became modified in this worktree while
this fix ran. This fix did not edit it.
