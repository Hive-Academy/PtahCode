# B1 resolver report

D9 supersedes the provider-specific rule. Fresh and resumed auto-edit lanes under a yolo parent inherit yolo with permissionSource parent-plan only when the manifest supports that network pair. Explicit plan and ask handling are unchanged. Ask under yolo still raises PARENT_FULL_AUTO_REFUSES_PROMPT.

## Files changed

Under `libs/backend/cli-agent-runtime/src/lib/cli-agents/`

- `cli-lane-policy-resolver.ts` checks the yolo pair in the common parent policy path and preserves the selected network and its source.
- `agent-spawn-environment.service.ts` logs one info line per raise with CLI, requested and resolved levels.
- `cli-lane-policy-resolver.spec.ts` covers fresh and resumed requests, Codex sandbox translation, ceilings, network compatibility, unavailable modes and OpenCode.

## Adapter findings

These results follow the adapter manifests, the shared Ptah CLI contract and lane-spawn-policy.ts. Each raise below assumes a yolo parent and network allow.

| CLI | Result for auto-edit |
| --- | --- |
| claude | SDK acceptEdits with tool prompts becomes bypassPermissions. |
| ptah-cli | Same SDK mapping as Claude. |
| codex | workspace-write becomes danger-full-access. Network deny retains workspace-write. |
| opencode | Native auto-edit is unsupported. The non-yolo argv path removes --auto. D9 selects supported yolo with --auto and permission allow before validation. |
| antigravity | ACP accept-edits becomes ACP auto with --dangerously-skip-permissions. |
| copilot | ACP read and edit approvals become full tool approvals. |
| kimi | ACP auto becomes ACP yolo. |
| cursor | Scoped edits are unverified. Yolo selects agent mode with sandbox disabled. |
| grok | Scoped edits are unverified. Yolo selects --always-approve. |
| pi | Neither mode is verified. No raise occurs and existing validation rejects auto-edit. |

The parent clarified that the existing Codex ask ceiling takes priority over the original D9 example. Codex lacks ask support, so an ask parent caps auto-edit at plan with network deny. An auto-edit parent retains workspace-write. Explicit Codex plan under yolo keeps spawn attribution and network deny.

## Focused checks

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts
```

- Jest passed 116 tests across two suites after a transient B2 adapter type error cleared. Node warned about loading the Jest config as an ES module.
- Both TypeScript checks passed.
- ESLint exited 0 with one existing preserve-caught-error warning at agent-spawn-environment.service.ts line 565. The module boundaries rule skipped because no cached project graph was available.

## Residual risks

D9 grants full provider access for compatible lanes, including Codex and adapters that lack native auto-edit. Unsupported network pairs still follow normal validation. The checks exercised policy resolution and caller tests without live provider or Electron launches. The log line was reviewed in source and has no dedicated assertion.
