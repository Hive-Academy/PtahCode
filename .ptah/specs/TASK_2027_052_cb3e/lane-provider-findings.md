# Provider reads on the child session path

Line numbers are of the worktree after this change unless marked `HEAD`.
Short names: `CSS` = `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`,
`ROUTER` = `chat-slash-command-router.service.ts` (same folder), `PROFILE` = `chat-runtime-profile.service.ts`
(same folder), `WPR` = `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts`,
`SPAWNER` = `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts`,
`ADAPTER` = `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts`,
`BUILDER` = `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts`.

## (a) What #2286 fixed vs. reads that were still wrong

### Fixed by #2286 (ok in HEAD)

| Read                                                             | Keyed by                                             | Verdict                                                                                                                       |
| ---------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `BUILDER:1875-1888` auth scope, `assertSdkAuthProvider`          | `authWorkspaceOf` (workspaceId, then projectPath)    | ok. Before #2286 this was the worktree path. It is the throw that failed after the worktree existed, so it matches the report |
| `ADAPTER:1392-1400` bot runtime check                            | `authWorkspaceOf`                                    | ok                                                                                                                            |
| `ADAPTER:2284-2289` resume, `ADAPTER:3257-3264` slash relaunch   | config workspaceId, then stored metadata workspaceId | ok                                                                                                                            |
| `session-control.service.ts:862,874` live roots for a key change | `authWorkspaceOf`                                    | ok                                                                                                                            |

### Still wrong in HEAD, fixed here

| #   | Read (HEAD)                                                                                                                                                                | Wrong key                                                                                                               | Fix                                                                                                                                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `listAgentChildModels` (`CSS:2359,2366`), `isNamedAccountParent` (`CSS:2396`), `resolveAgentChildModel` (`CSS:2430,2457`), `startAgentChildSession` (`CSS:2721,2729,2757`) | The root from `SPAWNER:1873`. For a parent that runs in a worktree this is the WORKTREE path (see "Root of the parent") | `childAuthRoot` (`CSS:2361`): the workspaceId of the live parent, else of its stored record, else the given root. The child also stores that workspaceId, so its resume is right |
| 2   | Model default in `prepareAgentChildSession` (`CSS:2661`) and `launchSdkSession` (`CSS:3941`): `selectedModel.get()`                                                        | The FOCUSED workspace                                                                                                   | New `ModelSettings.selectedModelForPath(path)`                                                                                                                                   |
| 3   | Model default on resume (`CSS:6969`) and slash relaunch (`ROUTER:450`)                                                                                                     | The FOCUSED workspace                                                                                                   | `selectedModelForPath(stored workspaceId)`                                                                                                                                       |
| 4   | Resume without a runtime profile (`CSS:7011`), same in `ROUTER`, and `assertPreparationProvider` on resume (`CSS:7029`)                                                    | Worktree path                                                                                                           | Stored workspaceId. Electron always has the runtime profile, so the first two concern other hosts                                                                                |
| 5   | `codex-legacy-session-settings.ts:38` live model, effort and permission settings                                                                                           | `projectPath` (worktree) first                                                                                          | workspaceId first. A "save for this workspace" from a child now writes to the workspace, as native Codex already does                                                            |

Reads 2 and 3 could not change the provider: `resolveStoredModel` replaces a model of another provider by
`default`. They gave the wrong model (the model of the focused project, or `default` in place of the stored one).

### Root of the parent

- `SPAWNER:1870` `resolveRoot` -> `agent-spawn-environment.service.ts:859` -> `McpCallerWorkspaceResolver`
  (bound in `apps/ptah-electron/src/di/phase-3-storage.ts:197`).
- The resolver returns the root declared in the MCP URL, else the session workspace. Both are the cwd:
  `BUILDER:3415` writes `/workspace/<cwd>`, and `session-registry.service.ts:756` returns `projectPath`.
- So a parent in a worktree yields the worktree path. The wiring itself is correct: lanes and git work need the
  cwd. Only the provider lookup must map it, so `apps/ptah-electron` is not changed.
- Depth is 1 (`SPAWNER:881`), so this needs a parent that is not a registered child and has a stored workspaceId
  that differs from its cwd.
- A tab opened ON a worktree folder has the worktree as its own workspace. Its child follows that tab.

### Other reads checked

| Read                                                                                       | Verdict                                                                                                  |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `SPAWNER:1474,1796` root and worktree are passed as separate fields                        | ok                                                                                                       |
| `child-chat-session-host.adapter.ts:151-260` passes model, roots and parent id unchanged   | ok                                                                                                       |
| `PROFILE` `prepare`: `config.workspaceId`, identity workspaceId, then projectPath          | ok                                                                                                       |
| `WPR:309` `resolveExecutionProfile`, `WPR:519` profile build                               | ok, both use the given path                                                                              |
| `active-provider-resolver.ts:93-142` workspace, app, global for the given path             | ok                                                                                                       |
| `workspace-scope-resolver.ts` `readForPath` exact path hash                                | ok; callers must give the workspace                                                                      |
| `provider-env-resolver.ts:115` scope provider                                              | ok, the scope comes from `BUILDER`                                                                       |
| `CSS` `gateAccount` on send and resume: session id only                                    | ok, it uses the stored binding                                                                           |
| Send to a live child                                                                       | ok, no provider read; the running query is used                                                          |
| Pi consent by worktree path (`savedPiChildConsent`)                                        | ok, consent is per folder and not a provider read                                                        |
| `sdk-model-service.ts:752` `getSupportedModels` uses the focused provider in its cache key | not changed: it is used only when no isolated profile exists and the shared env serves the same provider |

## (b) The explicit `model` argument

Path: `child-setting-resolution.ts` `resolveChildModel` -> `CSS:2451` `resolveAgentChildModel` ->
`SPAWNER:1814` `model: resolvedModel` -> adapter `params.model` -> `CSS` `startAgentChildSession`
`options.model` -> `launchSdkSession` `currentModel` (`CSS:4015`, `modelIsStored = false`) -> `PROFILE` `prepare` ->
`WPR:309` `requestedModel`.

1. **Does it reach the launch?** Yes, no step drops it. The new spec checks it from the admission to
   `startChatSession`.
2. **Workspace Claude, model `claude-opus-5-5`:** Claude wins, runtime `claude-sdk`. `WPR:320-323` selects the
   runtime from the workspace provider and never reads the model. In the report the admission used the workspace
   (Claude) and passed, and then `BUILDER` read the worktree (global Codex) and threw the Codex message. The
   argument was not ignored; the provider read failed. No Codex chat ran: the announced tab showed that error.
3. **Workspace Codex, model `claude-opus-5-5`:** refuse and name both. A switch would use another account and
   billing than the workspace setting, and a tab does not switch either (`WPR:390`, `WPR:498`).

Wrong in HEAD, fixed here:

- With a Codex workspace EVERY explicit model was refused, also a valid Codex id: the admission built a Claude
  profile, which throws for Codex (`WPR:918`), and the refusal text was "Codex chat requires a host with the
  native Codex runtime". Now `admitNativeRuntimeModel` (`WPR:909`) checks the cached catalog of the provider.
  Without a cached catalog it refuses only Claude models and the native runtime checks the rest.
  This also applies to provider sessions (Antigravity, Grok, Pi). Pi still requires its saved consent model.
- A refusal did not name the provider. Every refusal now names the workspace provider and the model, for example:
  `model "claude-opus-5-5" is not available for the workspace provider Codex (subscription). ...`

## Specs

- `chat-session-child-provider.spec.ts` (new): real scope, provider, profile, runtime and model settings. Workspace
  Claude, global Codex, another project focused, child in a worktree. With the HEAD version of `CSS`, 8 of 9 tests
  fail. The ninth (parent in the workspace, explicit model) passes, because that read was already right.
- `settings-core.spec.ts` and `codex-legacy-session-settings.spec.ts`: one test each.

## Decisions

- Map the parent root in `ChatSessionService`, not in the spawner. The spawner root also decides the checkout
  location and the policy lineage, which must stay the cwd. Reversible.
- `selectedModelForPath` also serves `chat:start` and the resume of normal tabs, which share the code. The result is
  the same when the tab belongs to the focused workspace, and correct when it does not.

## Not fixed

- Pi approval for a parent in a worktree: `prepareChild` gets no parent id (`SPAWNER` `preparePiStart`), so
  `prepareAgentChildSession` cannot map the root. Preparation uses the worktree's provider, and a
  mismatch with the start is refused (fails closed). Fix: pass the parent session id in the `prepareChild` input
  (`cli-agent-runtime`, outside the write set).
- The registry record and the tab descriptor of such a child still name the worktree as its workspace
  (`SPAWNER:1717`). This affects where it is listed, not its provider.
- `listAgentChildModels` still returns an empty list for a Codex workspace, so the router keeps the default model.
- `chat-carry-over.service.ts:704` and the bot and gateway launches still read the focused model. They are not on
  the child path.
