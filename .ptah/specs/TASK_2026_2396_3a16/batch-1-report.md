# Batch 1 report

## Changes

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/inspect-base-pattern.ts:11` already contains the requested fix on the supplied branch. The incident reported `^(?!-)[A-Za-z0-9._/-]{1,200}$`. The checked-in replacement is `^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,199}$`. The schema builder at `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts:652` and the runtime Zod validator at `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/inspect.ts:33` both read that source. The first position excludes the hyphen, and the remaining 0–199 positions allow the original character set.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts:975` extends the recursive guard to inspect actual HTTP `tools/list` responses and the stdio catalog. It flags lookaround, backreferences, possessive quantifiers, atomic groups and Unicode property-value assignments. It reports the tool name and schema path for each match.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts:1109` exercises the required positive and negative `base` values against the advertised pattern and the runtime regex.

## Audit

The inventory came from a temporary traversal of the same inputs as the guard. The counts below include each occurrence in each response. The Antigravity cases exercised `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts:215` through the dispatcher. Compaction dropped some occurrences and introduced zero new pattern strings.

| Catalog | Tools | Pattern values |
| --- | ---: | ---: |
| HTTP Apps with cron-write approval | 88 | 146 |
| HTTP Apps with Antigravity compaction | 88 | 114 |
| HTTP provider lane | 80 | 4 |
| HTTP Antigravity lane | 80 | 4 |
| HTTP report-only lane | 40 | 1 |
| HTTP report-only lane with Antigravity compaction | 40 | 1 |
| Stdio | 12 | 1 |

| Tool | Schema field | Unique paths | Pattern | RE2-safe |
| --- | --- | ---: | --- | --- |
| `ptah_inspect` | `base` | 1 | `^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,199}$` | Yes |
| `ptah_task_create` | `requestId` | 1 | `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$` | Yes |
| `ptah_surface_update` | `id`, `parentId`, `componentId` | 31 | `^[A-Za-z0-9][A-Za-z0-9._-]*$` | Yes |
| `ptah_surface_update` | `propertyNames` | 105 | `^[A-Za-z_][A-Za-z0-9_-]*$` | Yes |
| `ptah_surface_update` | `resultId`, `key` | 5 | `^[A-Za-z0-9][A-Za-z0-9._:-]*$` | Yes |
| `ptah_surface_get_state` | `surfaceId` | 1 | `^v1:[A-Za-z0-9][A-Za-z0-9._:-]*$` | Yes |
| `ptah_session_start` | `taskId` | 1 | `^TASK_\d{4}_\d{3,}(?:_[0-9a-f]{4})?$` | Yes |
| `ptah_run_check` | `project` | 1 | `^[A-Za-z0-9@/_.][A-Za-z0-9@/_.-]{0,119}$` | Yes |
| `run_check` | `project` | 1 | `^[A-Za-z0-9@/_.][A-Za-z0-9@/_.-]{0,119}$` | Yes |

Repeated `ptah_surface_update` paths are grouped by pattern text. The raw audit at `.ptah/tmp/schema-audit.log` records every path in each catalog, followed by the synthetic guard fixture. The inventory covers shipped Ptah schemas. Configured gateway tools supply their own schemas at runtime. RE2 syntax was checked against the documented operators and limits. [Go regexp/syntax](https://pkg.go.dev/regexp/syntax#hdr-Syntax)

## Tests

- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts` passed. 1 suite and 104 tests passed, 0 failed. Log at `.ptah/tmp/schema-jest.log`. An instrumented run of the same suite also passed 104 tests and captured the inventory in `.ptah/tmp/schema-audit.log`.
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` passed with exit 0 and zero diagnostics. Log at `.ptah/tmp/schema-tsc.log`.
- `npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts` passed with exit 0 and zero lint errors. The `@nx/enforce-module-boundaries` rule was skipped because there was no cached project graph. Log at `.ptah/tmp/schema-eslint.log`.
- Ptah diagnostics twice returned an unchecked result after its 45-second wait. Jest compiled and ran the modified spec, and the requested standalone TypeScript check passed.

## Decisions

- Kept the shared `base` pattern in place. The reported lookahead and the checked-in equivalent were the relevant options. Both schema and runtime already use the equivalent, so a production edit would duplicate work. The spec changes are reversible.
- Extended the existing spec and used the production dispatcher for HTTP and the production catalog builder for stdio. A separate test catalog would need to track tool registration and Antigravity projection independently. The dispatcher also covers authorization filters, with cron-write approval enabling the full Apps surface. This test choice is reversible.

## Follow-ups

The verification exercised catalog generation in Jest. A live Antigravity startup check remains outside the requested verification scope.
