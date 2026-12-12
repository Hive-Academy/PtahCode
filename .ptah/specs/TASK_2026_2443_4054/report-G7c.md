# G7c · TASK_2026_2443_4054 · GitHub #1732

Implemented D-34, D-35, D-41 and the D-43 carrier extension approved by the coordinator. No commit or push.

## Changed files

All paths below are relative to `libs/backend/cli-agent-runtime/src/lib/cli-agents/`.

- `lane-completion-outcome.ts`
- `lane-completion-outcome.spec.ts`
- `limits/lane-owner.resolver.ts`
- `limits/plan-limit-owner-discovery.service.ts`
- `limits/plan-limit-owner-discovery.service.spec.ts`
- `cli-adapters/antigravity-cli.adapter.ts`
- `cli-adapters/antigravity-cli.adapter.acp.spec.ts`
- `cli-adapters/cli-adapter.interface.ts`
- `cli-detection.service.ts`
- `agent-process-manager.service.ts`
- `agent-process-manager.service.spec.ts`
- `limits/lane-limit-lookup.service.ts`
- `limits/lane-limit-lookup.service.spec.ts`

## Outcome

- The agy adapter derives a credential owner once from the same forLaunch value supplied to ACP. Optional host injection goes through CliDetectionService. The handle carries only the opaque launchOwner. CLI sign-in bypasses the key and owner lookup.
- The process manager passes the launch binding at spawn and on exit lookup, excludes Gemini API from remembered CLI owners and quota evidence, and rejects late owner replacement. Lookup leaves an unbound API row unresolved. The resolver accepts a validated gemini-api credential reference only.
- Completion records the selected agy connection, billing mode and API-only owner key. It uses G7a's shared providerSessionUsagePrice for observed single-model usage, preserves reported amounts and subscription coverage, and leaves absent prices unknown. No pricing from requested model aliases.
- Discovery uses the session ledger link after rotation and the current slot only for the selected card. A distinct known spend-only entry has the exact credential key, provider and kind, with no plan windows. Spend reads are deduplicated by owner. Timeouts preserve the entry and flag incomplete discovery. CLI plan reads remain independent.

## Focused checks

Final results, run sequentially in the worktree. Jest covered the five specs listed above. ESLint covered all 13 files.

- Jest exited 0. 5 of 5 suites passed, 601 of 601 tests passed, 0 snapshots, 10.015 s. Node emitted a module-loading warning for jest.config.ts before Jest ran successfully.
- Both TypeScript commands exited 0 with no output.
- ESLint exited 0 with 0 errors and 5 warnings. agent-process-manager.service.ts had no-explicit-any at 841, max-lines at 908 and no-empty-function at 3938. lane-completion-outcome.spec.ts had no-non-null-assertion at 50. plan-limit-owner-discovery.service.ts had max-lines at 917.
- ptah_get_diagnostics on the 13 files, severity error, reported 0 errors.

```bash
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts
```

## Open issues and scope

No remaining G7c blocker. The original carrier gap is resolved. A host without an owner resolver leaves Gemini spend unattributed. Session discovery relies on G7a registering the launch owner. Existing Codex home discovery and the separate Codex batch remain outside this Gemini change. Tests used fake ACP transport, sentinel values and mock ledgers. No live Electron, account, billing or full workspace checks ran. The brief required no skills.
