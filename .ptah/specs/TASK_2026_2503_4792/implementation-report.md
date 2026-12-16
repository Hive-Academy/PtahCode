# TASK_2026_2503_4792 implementation report

## Changes

- Updated the plugin orchestration skill and lane-assignment reference, copied both to the .claude mirror and regenerated content-manifest.json. SKILL.md remains 276 lines and the opening is shorter. Coordinators and child sessions delegate fixes unless one bounded edit is permitted. Several edits in one file still warrant delegation.
- Added the write paths, read ranges and focused verify command to the fix guidance for ptah_session_start and ptah_session_send. The child contract applies the rule to initial and later fixes, including successor sessions. Briefs remain free text. The combined tool descriptions fit the previous size. No change to schemas, slash handling, permissions or message delivery.
- Added a guarded stream observer beside A2 live usage. It forwards root assistant tool_use IDs from the matching SDK session and stats generation through the active adapter record. SessionBudgetService keeps at most 60 distinct IDs per turn, across compactions and parallel blocks. At the threshold it posts once through MainThreadNoticeQueue.
- The notice reads “At least 60 tool calls requested this turn. Consider delegating remaining edits or handing off at the next milestone.” It counts requests regardless of outcome. It neither blocks tools nor changes budget stages, totals or handoff routing. A main-thread PostToolUse can deliver it alongside other notices. Undelivered hints expire at turn end. Stream teardown withdraws the hint and releases its count.

## Focused verification

- Jest with project configs, --runInBand --coverage=false --runTestsByPath passed all 654 tests across seven suites. agent-sdk passed 337 (session-budget.service, stream-transformer.live-stats, sdk-agent-adapter, post-tool-use-hook-handler). cli-agent-runtime passed 187 (session-child-contract, session-spawner.service). vscode-lm-tools passed 130 (session-tools) after fixing the adapter dependency type. One inline snapshot passed.
- npx tsc --noEmit --project passed for each affected project's tsconfig.lib.json. The initial Ptah diagnostics tool exhausted its 1 GB limit, so these direct checks ran serially.
- npx eslint on 12 changed TypeScript files exited 0 with six warnings in existing oversized files or unrelated lines. The module-boundary rule skipped because no cached project graph was available. No Nx invocation.
- npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts scanned 5,164 files with zero unsuppressed sites.
- node scripts/generate-content-manifest.js and its --check passed with 222 plugin files. Both warned that libs/backend/agent-generation/templates/agents is absent. The manifest diff only updates the hash and timestamp.
- npm run validate-skill passed all 25 files including byte parity, zero errors or warnings.

## Scope and limitations

SDK main threads are the coordinator proxy, so ordinary SDK chats, Command Center and SDK children are eligible when session budgeting is enabled. Nested agents and separate CLI, Codex app-server and ACP streams are excluded. Automatic handoff need not be enabled. A turn with no subsequent main-thread tool result can end without displaying the hint.

Section 3 remains deferred. No live session cost measurement, workspace-wide verification, commit, push or PR.
