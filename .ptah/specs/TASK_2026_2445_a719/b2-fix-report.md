# B2 review fixes for D10

This supersedes the original B2 report. The unattended policy now applies only to auto-edit Claude lanes whose prompt routing id fails SessionId parsing. Ask retains its callback and monitor warning. Valid session routes, plan and yolo keep their prior handling.

## Files changed

- libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts
- libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts
- libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts
- libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.spec.ts
- libs/backend/cli-agent-runtime/src/lib/di/register.ts

The adapter's pure claudeLaneBashAllowlist helper removes git add, commit and push prefixes and adds npx jest, npx tsc and npx eslint once each. Its dedicated unit tests cover configured prefixes, duplicates and empty lists. The builder supplies the same effective cwd for the policy and SDK options, including certified named routes. Logging includes the deadline, timeout denial and early delivery failure, with separate wording for a configured zero window.

DI checks registry availability before offering the policy. Missing registry preserves the legacy monitor path. With a workspace provider, both the allowlist and permissionDenyWindowMs come from readSessionChildSettings on each registration. Otherwise DI uses the existing default list and SESSION_CHILD_PERMISSION_DENY_WINDOW_MS.fallback (60 seconds). No settings or agent-sdk edits were needed.

## Verification

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.spec.ts libs/backend/cli-agent-runtime/src/lib/di/register.agent-process-manager.smoke.spec.ts libs/backend/cli-agent-runtime/src/lib/di/register.ptah-cli-registry.smoke.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.spec.ts libs/backend/cli-agent-runtime/src/lib/di/register.ts
```

- All 150 tests across four focused suites passed. Node emitted an ESM warning while loading the Jest config and continued successfully.
- Both TypeScript projects passed. ESLint exited 0 with seven pre-existing non-null assertion warnings in the adapter spec.
- The real handler and registry allowed git status, npx jest and an in-root Write without prompting. With a live owner record, git commit, git push and an outside Write produced monitor requests with the configured 12-second test deadline and were denied after simulated timeout. A separate test confirmed denial on missing owner parent id. Tests also cover ask, routable auto-edit, missing policy dependency, certified cwd, startup failure and abort.

## Residual risks

The SDK requires a running owner record with parentSessionId and a valid startedAt to deliver a monitor request (sdk-permission-handler.ts lines 590–607). Without that record, it can deny before the configured deadline. No live Electron session was exercised. A syntactically valid resumed id still bypasses registration regardless of tab liveness. The filter removes the specified prefixes only. Broad custom child entries such as bare git can still authorize subcommands through SDK prefix matching. Other child entries such as npm run remain as requested.

