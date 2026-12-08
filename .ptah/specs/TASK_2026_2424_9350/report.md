# TASK_2026_2424_9350 — report

## Summary of the fix
Containment used `path.resolve(p.replace(/\\/g,'/'))` on every OS. On POSIX `\` is a file-name
character, so `/ws/a\b/../../private` was judged `/ws/private` (inside) while fs saw `/private`.
Now (previous lane, reviewed here):
- `path-containment.ts` `normalize`: `path.win32.resolve` (+ `\`→`/`, lowercase) for `win32`,
  `path.posix.resolve` otherwise. Lexical-only, separator-boundary and win32 case fold kept.
- `normalize-workspace-root.ts`: trailing-separator strip only uses host separators.
- `workspace-authorization.ts`: `sameWorkspaceRoot` uses `path.posix` / POSIX trailing regex off
  win32; `isAuthorizedWorkspace` gains a `platform` param (default host) forwarded to containment.
- `ptah-api-builder.service.ts`: a relative caller-declared root is refused.
- `type-script-diagnostics-provider.ts`: scope containment root = `path.resolve(workspaceRoot)`
  instead of the `\`→`/` cache-key form.

## Review verdict on the previous lane's diff: ACCEPT, no defects found
- win32 not widened: `path.win32.resolve(p)` equals old `path.resolve(p.replace(\→/))` on a
  Windows host (both separators are already equivalent there); win32 fold/boundary unchanged.
  `normalizeWorkspaceRoot` and `sameWorkspaceRoot` behave identically on win32.
- POSIX: legitimate paths are unchanged. Only paths holding a literal `\` change, and they now
  match what `fs` / `path.posix.resolve` do (a `\` file name inside the root stays allowed,
  `\..\` traversal is refused). The `normalizeWorkspaceRoot` change fixes a related
  `/ws/..\` → `/ws/..` (parent) strip.
- Note: `path.win32.resolve` on a non-Windows host resolves relative input against `process.cwd()`;
  only reachable from tests with `platform:'win32'` and absolute inputs, so no impact.

## `workspace-path-guards.ts` `normalize`
NOT affected: it is `path.resolve(candidate)` (host module), with no `\`→`/` rewrite, and a
host-only lowercase. Comment in path-containment said it "mirrors" it; there is no shared bug.
No change made.

## Caller audit
"Exposed before" = raw input authorised then the same string reaches fs/git/spawn through a
normaliser that disagreed with containment. "Closed" = after the mechanism fix, containment and
the downstream normaliser both use the host path rules. Raw strings handed directly to the OS
(fs/spawn cwd) were never reinterpreted by `\`→`/`; the lexical `..` vs physical `..` (symlink)
gap is the documented pre-existing lexical contract, not part of this defect.

| # | Caller (file:line) | Authorized | Then used for | Exposed before | Closed now |
|---|---|---|---|---|---|
| 1 | rpc-handlers/handlers/tasks-rpc.handlers.ts:1585, 1636 (`resolveRoot`) | raw `requested` | normalizeWorkspaceRoot → task-folder fs | yes | PR #1703 patches (not edited); mechanism fix also closes |
| 2 | rpc-handlers/handlers/tasks-evidence-rpc.handlers.ts (`resolveRoot`) | raw root | evidence reads | yes | PR #1703 (not edited); mechanism fix also closes |
| 3 | rpc-handlers/chat/session/session-folder.ts:39,47 | supplied / physical | session cwd (spawn) | yes if normalised by `path.resolve` elsewhere | yes (same module) |
| 4 | rpc-handlers/chat/session/resume-working-directory.ts:38 | persisted path | resume cwd | no (raw to OS) | yes |
| 5 | rpc-handlers/chat/session/chat-session.service.ts:1214,1786,1796 | workspacePath/root/cwd | SDK cwd, fs | no–yes (resolve users) | yes |
| 6 | rpc-handlers/chat/session/chat-runtime-profile.service.ts:230 | candidate | cwd | no | yes |
| 7 | rpc-handlers/handlers/analytics-rpc.handlers.ts:85 | workspace | analytics key/fs | yes (key via normalizeWorkspaceRoot) | yes (normalizeWorkspaceRoot fixed) |
| 8 | rpc-handlers/handlers/enhanced-prompts-rpc.handlers.ts:299,542,654 | workspacePath | prompt fs | no–yes | yes |
| 9 | rpc-handlers/handlers/memory-rpc.handlers.ts:622,675,807,1065 | workspaceRoot | memory store key | yes (key normalised) | yes |
| 10 | rpc-handlers/handlers/session-rpc.handlers.ts:409→518,617,1490,1732 | workspacePath | session listing/fs | no–yes | yes |
| 11 | rpc-handlers/handlers/session-organization-rpc.handlers.ts:252,374 | workspacePath | session org fs | no–yes | yes |
| 12 | rpc-handlers/handlers/setup-rpc.handlers.ts:660 (+915,1623 findOpenWorkspaceRoot) | workspacePath | agent-generation fs | no–yes; find* uses sameWorkspaceRoot (fixed) | yes |
| 13 | rpc-handlers/handlers/harness-rpc.handlers.ts:507,669,1197 (findOpenWorkspaceRoot) | requestedRoot | returns the OPEN folder string (not raw) | no | yes |
| 14 | rpc-handlers/harness/config/harness-proposal-store.service.ts:191,231 ; harness-proposal-turn-attribution.service.ts:56 | sameWorkspaceRoot | compare only | yes (compare disagreed on `\`) | yes |
| 15 | rpc-handlers/bots/bot-workspace-authorizer.ts:36 ; bot-source-reader.ts:145 | sameWorkspaceRoot | returns open folder / compare | yes (compare) | yes |
| 16 | rpc-handlers/handlers/chat-rpc.handlers.ts:475-476,555 | workspaceRoot vs active | session spawner cancel | no–yes | yes |
| 17 | rpc-handlers/handlers/editor-rpc.handlers.ts:208 | root | launcher.openWorkspace(root) (spawn arg) | no (raw to OS) | yes |
| 18 | rpc-handlers/handlers/git-root-resolver.ts:302-310 | requested (already platform-driven, `paths.resolve`) | git cwd | no | yes |
| 19 | rpc-handlers/handlers/workspace-file-path.ts:55,83,261,356,358 | resolved path (resolved first) | fs read | no | yes |
| 20 | rpc-handlers/handlers/file-link-root-policy.ts:462,480 | target | link open | no (realpath roots) | yes |
| 21 | rpc-handlers/handlers/wizard-generation-checkpoint.service.ts:361-368 | manifest paths | fs under output dir | yes (manifest raw) | yes |
| 22 | vscode-lm-tools/code-execution/mcp-caller-workspace-resolver.ts:69 | declared root | returned as workspace key | yes (key via normalizeWorkspaceRoot) | yes; relative declared still resolved vs cwd (risk below) |
| 23 | vscode-lm-tools/code-execution/ptah-api-builder.service.ts:1620 | declared root | outcome key builder (`\`→`/`, no resolve) | yes | yes — relative roots refused, test added |
| 24 | vscode-lm-tools/code-execution/mcp-core/spawn-bypass-audit.ts:22 | spawn cwd | key compare | yes (compare) | yes |
| 25 | workspace-intelligence/diagnostics/type-script-diagnostics-provider.ts:507,661 | diagnostics files | report | yes (containment root form) | yes — root now `path.resolve(workspaceRoot)` |
| 26 | workspace-intelligence/diagnostics/language-aware-diagnostics-provider.ts:616 | resolved file | report | no | yes |
| 27 | workspace-intelligence/diagnostics/external-checkers/go-vet-checker.ts:351,495,570,808,810 ; go-vet-consent-store.ts:383,393 ; go-binary-resolver.ts:181,182,209 | resolved/realpath files | spawn go vet | no (realpath/resolve first, platform param) | yes |
| 28 | platform-core/workspace-watch/workspace-watch-batch-relay.ts:93 | host change.path | event forward | no | yes |
| 29 | platform-electron/artifacts/electron-artifact-store.ts:74,90,101 | source | copy fs (realpath re-check) | no | yes |
| 30 | cli-agent-runtime/**: agent-spawn-environment.service.ts:626, review-deliverable.reader.ts:77, child-worktree.provisioner.ts:243,410,500, session-handoff.service.ts:1294,1318, session-spawner.service.ts:1171,1438,3209,4414,4428 | realpath'd or raw paths | spawn/worktree/fs | no for realpath'd; raw ones go straight to OS | yes |
| 31 | agent-sdk/helpers/sdk-query-runner.service.ts:422,425 (isUnsafeWorkspacePath) | requested | SDK cwd | no (guard uses host `path.resolve`) | n/a — not affected |
| 32 | rpc-handlers session-folder.ts:40,48 / resume-working-directory.ts:45 / chat-session.service.ts:1018 / chat-runtime-profile.service.ts:236 (isUnsafeWorkspacePath) | candidate | cwd | no | n/a — not affected |
| 33 | apps/ptah-electron/src/services/electron-browser-capabilities.ts:93 (`sameWorkspaceRoots`, different helper) | roots | compare | out of scope (not these helpers) | n/a |
| 34 | libs/frontend/chat (`sameWorkspaceRoot`, renderer-local helper) | — | UI compare only | not a security boundary | n/a |

Rows 1-2 are patched on PR #1703 and were not edited here. No caller needed an extra source
change beyond rows 23 and 25 (already done). Rows with "no–yes" depend on whether a downstream
module calls `path.resolve`/`normalizeWorkspaceRoot`; the mechanism fix makes all of them agree.

## Tests added (previous lane, verified present and passing)
- path-containment.spec.ts: POSIX backslash traversal refused, literal `\` file name inside root
  allowed, win32 both separators / case fold / boundary, driven by `platform`.
- workspace-authorization.spec.ts: `isAuthorizedWorkspace` / `sameWorkspaceRoot` platform vectors.
- task-specs normalize-workspace-root.spec.ts: POSIX trailing `\` not stripped.
- ptah-api-builder.service.spec.ts: relative declared root refused.
- Diagnostics provider: NO new test. The containment-root change in
  `type-script-diagnostics-provider.ts` is covered only by its existing spec (55/55 pass); a POSIX
  root holding a literal `\` is not exercised (coordinator correction; the earlier line claimed it).

## Check results (focused, run in this worktree)
`npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <spec>`
- platform-core path-containment.spec.ts: 22/22 pass
- rpc-handlers workspace-authorization.spec.ts: 24/24 pass
- task-specs normalize-workspace-root.spec.ts: 6/6 pass
- vscode-lm-tools ptah-api-builder.service.spec.ts: 58/58 pass
- workspace-intelligence type-script-diagnostics-provider.spec.ts: 55/55 pass

`npx tsc --noEmit --project libs/backend/<p>/tsconfig.lib.json` for platform-core, rpc-handlers,
task-specs, vscode-lm-tools, workspace-intelligence: all exit 0.
`npx eslint <9 changed files>`: 0 errors, 1 pre-existing max-lines warning
(ptah-api-builder.service.ts). Spec tsconfigs were not type-checked separately (jest compiled them).
No `nx`, `verify`, build or workspace-wide run was used.

Coordinator inner loop (main session): `npm run verify -- --related -p` platform-core, rpc-handlers,
task-specs, vscode-lm-tools, workspace-intelligence → 5/5 tasks succeeded;
`npm run verify -- -t lint,typecheck -p` (same 5) → 10/10 tasks succeeded.

## Open risks
- Lexical-only contract remains: symlink/junction inside a root pointing outward passes
  (TASK_2026_191 F1); out of scope.
- `resolveCallerWorkspaceRoot` still accepts a relative declared root (containment resolves it
  against cwd). Only the api-builder path refuses it; consider refusing in the resolver too.
- Audit rows marked "no–yes" are by reading call sites, not per-caller tests; CI for dependent
  projects (rpc-handlers broader suite, cli-agent-runtime) was not run locally.
- tasks-rpc / tasks-evidence resolveRoot rely on PR #1703 landing.


## Round 2 update
Superseded in part by report-round2.md: containment on POSIX now requires both the legacy (`\`->`/`) and host readings to agree; normalizeWorkspaceRoot and sameWorkspaceRoot changes from round 1 were reverted (tolerant behaviour kept, no key migration). Audit rows that said "closed by host-only reading" are closed by both-must-agree instead; caller verdicts are unchanged.
