# PR #1681 second review · TASK_2026_2406_be15

## 1. Major · Wake-up-only handoffs

`libs/backend/cli-agent-runtime/src/lib/session-children/handoff-sdk-work.ts:9` requests `includeWakeups: false`. The existing hold interface accepts the option. This matches the status RPC and excludes both ScheduleWakeup and CronCreate while preserving the unknown-inventory fallback.

The backend caller audit found four consumers of the helper under `libs/backend/cli-agent-runtime/src/lib/session-children/`: admission and predecessor retirement in `session-handoff.service.ts:1001` and `:1453`, plus hard-stop verification and child handoff inventory in `session-spawner.service.ts:1922` and `:4215`. The direct status read in `libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts:116` already uses the same option.

Regression spec: `libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.spec.ts:1712` models a wake-up visible in the default inventory and verifies successful handoff and predecessor closure.

## 2. Minor · Budget monitor attribution after reload

`libs/shared/src/lib/utils/lane-envelope.ts:19` defines the shared CLI id and display name. The history label at line 160 and the live origin in `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-handoff-delivery.ts:35` use those constants. The shared utilities barrel exports them at `libs/shared/src/lib/utils/index.ts:19`.

Regression spec: `libs/shared/src/lib/utils/lane-envelope.spec.ts:198` parses a budget-monitor handoff envelope and checks the displayed sender is “Ptah budget monitor”.

## Extra reads

Read the root CLAUDE.md verification rules, checked for AGENTS.md, inspected the shared barrel and neighboring compaction imports, and searched backend source and specs for both inventory APIs. Additional search hits included the watchdog implementation and specs, acknowledgement and spawner specs, slash-resume specs, and status RPC specs. The watchdog classifies both scheduling tools together at `libs/backend/agent-sdk/src/lib/helpers/no-activity-watchdog.ts:18`.

## Check results

All six focused commands exited 0. Jest ran with PTAH_MCP_HEADER_0 unset. Logs are under `.ptah/tmp/`.

| Check | Result | Log |
| --- | --- | --- |
| Jest, session-handoff.service.spec.ts | 97 passed | F3-jest-cli-agent-runtime.log |
| Jest, lane-envelope.spec.ts | 28 passed | F3-jest-shared.log |
| tsc --noEmit, cli-agent-runtime | Passed | F3-tsc-cli-agent-runtime.log |
| tsc --noEmit, shared | Passed | F3-tsc-shared.log |
| tsc --noEmit, agent-sdk | Passed | F3-tsc-agent-sdk.log |
| ESLint, six changed TypeScript files | Passed | F3-eslint.log |
