# Command Center gate

S-3 enforces the unchanged deny list for all callers through a module-level set. The background and main-agent browser checks keep priority and their original messages. The read budget is unchanged. S-8 returns no decision for a missing or non-string tool name.

The focused spec covers browser denial for both callers, the main-agent browser reason, Edit denial for both callers, a missing tool name and a permitted subagent session status call.

## Verification

Jest exited 0. Node warned about loading jest.config.ts as an ES module. Jest completed the requested suite.

```text
Test Suites: 1 passed, 1 total
Tests:       8 passed, 8 total
Snapshots:   0 total
Time:        0.754 s
Ran all test suites within paths "libs/backend/agent-sdk/src/lib/helpers/command-center-tools.spec.ts".
```

`npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` exited 0 with no output.

ESLint exited 0. It emitted the following warning for each file, so module boundaries remain unverified.

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
```

The tests exercise the hook directly. SDK inheritance of disallowedTools remains unverified and the gate no longer relies on it.
