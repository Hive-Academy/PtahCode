# Batch B4 report

**Stopped on a production defect.** Native Claude receives its Ptah server and lane policy, but its SDK system prompt and first user turn omit both MCP reporting guidance and the completion contract. The failing regression expects one copy of each and sees zero. I reported the defect to the parent through `ptah_agent_report`. No production code was changed.

## Tests added

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts` contains four passing cases. It sends authenticated requests to the loopback HTTP server with the real caller token registry, dispatcher, caller policy, and gateway. A fake upstream supplies a small `ping` tool and an oversized declaration. Untagged and Antigravity-tagged privileged callers list the same host and gateway names and both can call `ping` with the same arguments. The untagged response establishes that the larger fixture really exceeds the budget. Every declaration in the tagged response fits the budget. Read-only and lane-report creds expose no gateway tools, and the gateway-absent configuration returns host tools for both privileged callers.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-parity.spec.ts` contains two passing SDK ownership cases and one failing native Claude case. The ownership rows pin the Claude and ptah-cli manager token rules at SDK assembly. The Claude case uses real spawn-option assembly and reads the prompt and configuration handed to a fake SDK runner. It verifies one privileged credential, one `ptah` HTTP server with the credential, and one `PTAH_LANE_POLICY` block before failing on the two missing instruction blocks.

## Defect and remaining coverage

`claude-cli.adapter.ts:196` constructs the first turn from `input.task`, and the ambient path seeds the SDK mailbox from that turn at line 344. The manager adds plan-mode text where applicable at `agent-process-manager.service.ts:1651`. Shared SDK assembly adds the lane policy at `ptah-cli-spawn-options.service.ts:262`. The custom ptah-cli namespace appends the completion contract with reporting guidance separately at `agent-namespace.builder.ts:641`. Native Claude bypasses that path.

The other adapter rows, restored-context checks, Pi attachment assertion, and custom ptah-cli attachment assertion remain pending because the batch directed work to stop at a production defect. No live vendor CLI was started.

## Decisions

- Exercised the real HTTP-to-dispatcher path and gateway with a fake upstream client. A fake gateway would leave the real routing and upstream name translation untested. A loopback upstream MCP server could replace the client fixture without changing the contract asserted by the tests.
- Checked native Claude instructions across the SDK system prompt and first user turn. Checking only a single string would make a particular delivery channel mandatory. The assertion allows either SDK channel and pins the combined count.

## Verification

Commands ran from the assigned worktree.

```bash
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-parity.spec.ts
```

Gateway Jest exited 0.

```text
Test Suites: 1 passed, 1 total
Tests:       4 passed, 4 total
Snapshots:   0 total
Time:        17.365 s
```

CLI runtime Jest exited 1. Both Jest runs emitted Node's ESM config-loading warning.

```text
Expected: {"completion": 1, "reporting": 1}
Received: {"completion": 0, "reporting": 0}

Test Suites: 1 failed, 1 total
Tests:       1 failed, 2 passed, 3 total
Snapshots:   0 total
Time:        11.42 s
```

```bash
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-parity.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts
```

Both TypeScript checks exited 0 with no compiler output. ESLint exited 0 and reported the following for both projects.

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          @nx/enforce-module-boundaries
```

Scoped `ptah_get_diagnostics` reported both files unchecked on the first attempt and retry. Its TypeScript check returned “still running after 45s” both times. The two focused `tsc` commands above completed successfully.
