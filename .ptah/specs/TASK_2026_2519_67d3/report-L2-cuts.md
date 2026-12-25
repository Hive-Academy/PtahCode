# L2 · Session-start prompt cuts

Implemented batches 5–7 with amendment A7. The release decision still depends on the coordinator’s dev A/B test.

## Rendered sizes

| Cut | Characters before → after | o200k tokens before → after | Tokens saved |
| --- | ---: | ---: | ---: |
| 5 · Core | 8,759 → 8,509 | 2,183 → 2,125 | 58 |
| 5 · Claude hint | 657 → 566 | 147 → 126 | 21 |
| 5 · Codex hint | 512 → 439 | 117 → 99 | 18 |
| 6 · Child contract | 2,718 → 2,288 | 643 → 538 | 105 |
| 7 · Memory snapshot | 475 → 235 | 132 → 59 | 73 |

Measured JavaScript string lengths and `gpt-tokenizer/encoding/o200k_base` estimates. The hints are alternatives. The core is the bare preset append, including its final newline. Child measurements use the full BASE snapshot. Memory uses the new test’s ten numbered “Workspace observation N” subjects and five “corpus-N” entries with counts N, in order. Actual savings depend on names and availability. These are local estimates, not provider usage.

## Review

- Captured the 509 passing baseline cases, including 224 distinct serialized prompts. Reviewed the rendered changes to the question and tool rules, formatting, and UI hint. All cases contain core text, so all 509 SHA-256 entries and both representative payloads changed. Reversing just these substitutions reproduced the original payloads and hashes. Routing, tool substitutions, orchestration, Git authorization and handshake code stayed unchanged.
- Both start and successor paths call the same child contract renderer. Kept the shared lane guidance unchanged. The child contract retains independent tool discovery, parent fallback, plan approval and delegation rules. The handoff, Bash, branch and deliverable lines are unchanged.
- Both memory defaults now use three observations and two corpora. Tested omitted limits against excess entries and changed the configuration override to 4/3. Explicit limits, ownership, recall and named corpus priming are unchanged.

## Changed files

- `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-ui-hint.ts`
- `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-ui-hint.spec.ts`
- `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.ts`
- `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-child-contract.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-child-contract.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/memory-prompt-injector.ts`
- `libs/backend/agent-sdk/src/lib/helpers/memory-prompt-injector.spec.ts`
- `libs/backend/memory-curator/src/lib/triggers/memory-trigger-config.ts`
- `libs/backend/memory-curator/src/lib/triggers/memory-trigger-config.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/__fixtures__/sdk-query-options-builder.golden.json`

## Focused checks

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/session-child-contract.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts
npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/triggers/memory-trigger-config.spec.ts
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/tool-guidance/tool-substitutions.spec.ts
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/tool-guidance-drift.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/server-instructions.spec.ts
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/prompt-harness/ptah-ui-hint.spec.ts libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.spec.ts libs/backend/agent-sdk/src/lib/helpers/memory-prompt-injector.spec.ts libs/backend/agent-sdk/src/lib/prompt-harness/ptah-full-prompt.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.golden.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ptah-ui-hint.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.host-data.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx eslint libs/backend/agent-sdk/src/lib/prompt-harness/ptah-ui-hint.ts libs/backend/agent-sdk/src/lib/prompt-harness/ptah-ui-hint.spec.ts libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.ts libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-child-contract.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-child-contract.spec.ts libs/backend/agent-sdk/src/lib/helpers/memory-prompt-injector.ts libs/backend/agent-sdk/src/lib/helpers/memory-prompt-injector.spec.ts libs/backend/memory-curator/src/lib/triggers/memory-trigger-config.ts libs/backend/memory-curator/src/lib/triggers/memory-trigger-config.spec.ts libs/backend/agent-sdk/src/lib/helpers/__fixtures__/sdk-query-options-builder.golden.json
```

All 15 suites passed (1,115 tests). The CLI runtime passed 189 tests including the inline snapshot, memory curator 11, shared 81, VS Code LM tools 165 and agent SDK 669 including all 509 golden cases. Earlier runs encountered transient compilation and positional argument failures in L1’s builder. The affected commands passed after L1 corrected the builder. No L1 files were edited by L2.

All three project type checks exited 0. The optional Ptah diagnostics request timed out. ESLint exited 0 with a warning that `@nx/enforce-module-boundaries` was skipped because no cached project graph was available. No workspace-wide verification, builds, dev runs or CI checks were performed in this lane.

After the coordinator confirmed L1’s TS2339 fix, I repeated the CLI runtime and VS Code LM tools commands above. All six suites passed again (189 and 165 tests respectively, including the child contract snapshot).
