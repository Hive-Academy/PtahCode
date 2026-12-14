# B1 review fixes

Implemented the logging and label fixes under D9–D11. The provider policy and network selection are unchanged.

- Both system CLI and Ptah CLI spawns pass their logger to the shared static AgentSpawnEnvironment.resolveLanePolicy method. It supplies one callback to the resolver for fresh and resumed decisions. The previous instance log was removed.
- The resolver logs the CLI, requested permission, parent and resolved level once per raise. When yolo is unavailable for the selected network, it logs the reason and network once. A legacy Codex network deny keeps auto-edit and workspace-write.
- The parent-plan source now displays as “Parent session level”. Capability text uses “Set at spawn from the parent session's level.” The plan-only explanation remains conditional on plan. Updated label assertions and resume fixtures. No old label matches remain in tracked code.

## Files changed

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-effective-capabilities.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-dispatcher.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/system-cli-lane-resumer.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-dispatcher.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/system-cli-lane-resumer.spec.ts`

## Verification

Eight focused suites passed with 823 passing tests and four skipped in vscode-lm-tools. Jest emitted a config module warning. Both projects passed library and spec type checks. ESLint exited successfully with 11 warnings on unchanged lines and zero errors.

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-effective-capabilities.spec.ts libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-permission-routing.spec.ts
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-effective-capabilities.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-dispatcher.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/system-cli-lane-resumer.spec.ts
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-dispatcher.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/system-cli-lane-resumer.spec.ts
```

## Remaining limitations

The log assertions exercise the resolver callback, with caller wiring covered by source inspection and focused caller suites. No live Electron or provider launches were run. D11 still applies when caller identity is missing and the parent level is unknown. The resolver cannot infer full auto in that case.
