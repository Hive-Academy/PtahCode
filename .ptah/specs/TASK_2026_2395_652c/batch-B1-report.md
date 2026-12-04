# Batch B1 report

## Files changed

- `gateway-tool-naming.ts` assigns aliases and tool names in synchronous rounds. Each round retires every candidate claimed by multiple IDs before any claimant advances. Later candidates lengthen the hash within the existing name budgets. Host tool names and the bare `ptah` alias are reserved.
- `gateway-tool-list.ts` assigns names once per endpoint and builds routes in upstream list order. It retains the debug log for skipped entries, including repeated upstream names.
- `gateway-tool-naming.spec.ts` covers literal suffix collisions, truncated-name collisions, multi-round escalation, permutations, alias and tool length limits, deduplication, host names, and compatibility.
- `mcp-gateway.service.spec.ts` verifies all three tools route to their matching upstream names in both list orders. With the parent session’s authorization, the existing host registry test now expects the suffixed tool and checks that the registered name remains unclaimed.

## Checks

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.spec.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.spec.ts` passed. Both suites passed, with 97 tests total. Node emitted a module-loading warning for the TypeScript Jest config.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` passed with exit code 0.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-list.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.spec.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.spec.ts` exited 0. ESLint skipped `@nx/enforce-module-boundaries` because its cached project graph was unavailable.

- Ptah diagnostics for the four changed files returned no result after 45 seconds on both attempts. The focused TypeScript command above completed successfully.

## Decisions

- Kept upstream list order for published tools. The resolver makes name assignment independent of claimant order, so sorting the published list would have changed an existing behavior without affecting names.
- Kept the requested finite ladders and in-memory retirement. An exhausted ladder produces no assignment, for example if every candidate is reserved. Retirement applies to one assignment and carries no history across changes to the server or tool set.

## Remaining work

No implementation work remains for B1. The host did not list the optional `javascript-typescript-jest` skill.
