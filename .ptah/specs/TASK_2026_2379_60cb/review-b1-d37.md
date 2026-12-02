# B1 dogfood 37 — cross-side review

Reviewer: codex lane `ab6306b7` (plan mode, read-only). The lane could not write this file, so
the orchestrator recorded its verdict from the lane report.

## Verdict: REVISE (1 major) → resolved

| # | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| 1 | major | `tool-description.builder.spec.ts:1023` checked only an isolated stdio run-check schema. The real stdio tools/list comes from `buildMcpMvpTools()` (`stdio-mcp-server.service.ts:172`), including the separately built `session_submit` inputSchema (`tool-builders.ts:163,216`). | The stdio case now walks `buildMcpMvpTools()`. The tool-set type accepts `readonly MCPToolDefinition[]`. |

Reviewer notes: the shared pattern, Zod validation and requested boundary cases look correct from
source. The reviewer could not run Jest (read-only sandbox, haste-map EPERM).

## Orchestrator verification after the fix

- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath .../mcp-core/tool-description.builder.spec.ts`:
  1 suite, 95 tests passed.
- `npx eslint .../mcp-core/tool-description.builder.spec.ts`: exit 0 (module-boundary rule
  skipped: no cached project graph).
