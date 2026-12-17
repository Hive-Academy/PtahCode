# TASK_2026_2486_35d5 · B1 implementation report

All 191 focused tests passed. Both TypeScript projects passed. ESLint exited successfully with a skipped module-boundary rule because the project graph was unavailable.

## Files changed

- `libs/shared/src/lib/tool-guidance/tool-call-classify.ts` — Resolve MCP titles, envelopes, quoted fields, explicit server identity and schema reads.
- `libs/shared/src/lib/tool-guidance/tool-call-classify.spec.ts` — Cover the captured shapes, quoted and serialized inputs, other servers and regular reads.
- `libs/shared/src/lib/tool-guidance/tool-call-summary.ts` — Resolve the tool identifier before applying the existing safe-key checks. The parent authorized this sixth file.
- `libs/shared/src/lib/tool-guidance/tool-call-summary.spec.ts` — Pair command results with calls and check totals, safe keys and argument exclusion.
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts` — Check generic MCP requests against the lane server in rawInput or input. Preserve qualified name and Run title matching.
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts` — Exercise plan and auto-edit grants and refusals for other or missing servers, execute and edit kinds.

## Behavior

The captured schema read and search produce two calls, one Ptah call and one native discovery, zero substitutable file reads and zero unresolved outcomes after both command results. Explicit github attribution overrides the Ptah name prefix. The installed ACP SDK declares ToolCallUpdate.rawInput as optional unknown, so the matcher checks fields at runtime. Only ptah_lane or its JSON-quoted equivalent qualifies for generic requests with kind other or absent.

## Decisions

- Used the existing direct identifier `ptah_search_files` as the common key. Existing tests preserve direct identifiers without adding a namespace. The change is localized to name resolution before validation. Arguments and paths stay out of summary keys.
- Verified `scripts/agent-usage/agent-output-blob.reader.ts:69` classifies by name alone. A Ptah-prefixed title suffices for telemetry. Granting permission requires server evidence. No scripts changed.
- Kept ordinary auto-edit file grants while excluding generic MCP requests from that shortcut so an edit kind cannot bypass the lane check. The regression test covers this distinction.
- The optional typescript-advanced-types skill was unavailable locally. The dependency index remained in progress during impact checks.

## Focused verification

Ptah diagnostics on the six changed files returned zero errors and zero warnings. Both Jest runs emitted a Node module-loading warning for their TypeScript configs and completed successfully.

### Shared Jest — PASS (exit 0)

```sh
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/tool-guidance/tool-call-classify.spec.ts libs/shared/src/lib/tool-guidance/tool-call-summary.spec.ts
```

```text
(node:2797581) Warning: Failed to load the ES module: /home/<user>/projects/PtahCode/.claude-worktrees/fix-antigravity-mcp-call-classify-0427d9c1d9f5/libs/shared/jest.config.ts. Make sure to set "type": "module" in the nearest package.json file or use the .mjs extension.
(Use `node --trace-warnings ...` to show where the warning was created)

Test Suites: 2 passed, 2 total
Tests:       110 passed, 110 total
Snapshots:   0 total
Time:        0.63 s, estimated 1 s
Ran all test suites within paths "libs/shared/src/lib/tool-guidance/tool-call-classify.spec.ts", "libs/shared/src/lib/tool-guidance/tool-call-summary.spec.ts".
```

### ACP Jest — PASS (exit 0)

```sh
npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts
```

```text
(node:2797607) Warning: Failed to load the ES module: /home/<user>/projects/PtahCode/.claude-worktrees/fix-antigravity-mcp-call-classify-0427d9c1d9f5/libs/backend/acp-runtime/jest.config.ts. Make sure to set "type": "module" in the nearest package.json file or use the .mjs extension.
(Use `node --trace-warnings ...` to show where the warning was created)
Test Suites: 1 passed, 1 total
Tests:       81 passed, 81 total
Snapshots:   0 total
Time:        1.497 s, estimated 4 s
Ran all test suites within paths "libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts".
```

### Shared TypeScript — PASS (exit 0)

```sh
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
```

No output.

### ACP TypeScript — PASS (exit 0)

```sh
npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json
```

No output.

### ESLint — PASS (exit 0)

```sh
npx eslint libs/shared/src/lib/tool-guidance/tool-call-classify.ts libs/shared/src/lib/tool-guidance/tool-call-classify.spec.ts libs/shared/src/lib/tool-guidance/tool-call-summary.ts libs/shared/src/lib/tool-guidance/tool-call-summary.spec.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts
```

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
```
