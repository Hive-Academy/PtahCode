# TASK_2026_2486_35d5 — Fix round 1

All requested changes passed focused verification. The lane prohibits native Git, and ptah_inspect exposes diff statistics only. I reviewed the six changed source and test regions against review-logic.md. I could not read a literal git diff.

Shared files are in `libs/shared/src/lib/tool-guidance/`. Profile files are in `libs/backend/acp-runtime/src/lib/profiles/`.

| Finding | Disposition and evidence | Spec coverage |
| --- | --- | --- |
| M1 | Fixed in tool-call-summary.ts:98–104,197. Validate the full namespaced MCP key, preserve qualified names and bucket invalid keys under `mcp:other`. | tool-call-summary.spec.ts:55,74 covers both GitHub collisions and overflow after composition. |
| M2 | Fixed in antigravity-acp-profile.ts:194,219,240–245. Read-only generic MCP calls require the lane server. Generic edits stay refused. | antigravity-acp-profile.spec.ts:264–270 adds lane and GitHub reads in both modes. Lines 279,338 retain generic and ordinary edit coverage. |
| M3 | Fixed in tool-call-classify.ts:425–432. Serverless Antigravity MCP calls use `mcp:unknown` and native-other with null nativeClass after Ptah detection. | tool-call-classify.spec.ts:30–40 adds title and envelope cases. Line 15 retains title-only Ptah. |
| M4 | Fixed with defensive comments. context.md:20–22 describes the request without a verbatim toolCallId. No captured payload was invented. | antigravity-acp-profile.spec.ts:263,280 and tool-call-classify.spec.ts:14,30,42,54,66,83 and tool-call-summary.spec.ts:54,73,80. |
| m1 | Fixed in tool-call-classify.ts:390. Only ToolName, toolName and tool supply wrapper identifiers. | tool-call-summary.spec.ts:77 rejects the secret.env name field. |
| m2 | Fixed and documented in tool-call-classify.ts:405–408. Qualified names win over conflicting server fields. | tool-call-classify.spec.ts:84 adds the conflicting codex server. |
| m3 | Fixed in tool-call-classify.ts:401. Discovery requires an Antigravity MCP server directory and a JSON filename. | tool-call-classify.spec.ts:53–55,66–74 covers title paths and unrelated Gemini paths including tmp. |
| m4 | Fixed in tool-call-classify.ts:385–386. JSDoc records title precedence over ToolName. | Documentation only as requested. |
| m5 | Fixed in tool-call-classify.ts:409. Recognize the full lane prefix. | tool-call-classify.spec.ts:85 adds execute_code. |
| m6 | Declined code change as requested. Historical summaries remain unchanged. New calls recorded at tool-call-summary.ts:197–205 can increase measured Ptah use without an adoption change. | No migration or new spec requested. |

## Decisions

For m1 I chose the explicit field list over restricting identifier punctuation. It excludes the ambiguous name field while preserving valid tool punctuation. This is reversible in resolveMcpToolName. M1 composes keys in the existing normalization helper called by recordToolCall so the final length check runs there.

## Checks

Ptah diagnostics reported 0 errors and 0 warnings across the six files. Both Jest runs emitted a Node warning loading the TypeScript config as an ES module and completed successfully.

```text
$ npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/tool-guidance/tool-call-classify.spec.ts libs/shared/src/lib/tool-guidance/tool-call-summary.spec.ts
PASS (exit 0)
Test Suites: 2 passed, 2 total
Tests:       118 passed, 118 total

$ npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts
PASS (exit 0)
Test Suites: 1 passed, 1 total
Tests:       83 passed, 83 total

$ npx tsc --noEmit --project libs/shared/tsconfig.lib.json
PASS (exit 0)
(no output)

$ npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json
PASS (exit 0)
(no output)

$ npx eslint libs/shared/src/lib/tool-guidance/tool-call-classify.ts libs/shared/src/lib/tool-guidance/tool-call-classify.spec.ts libs/shared/src/lib/tool-guidance/tool-call-summary.ts libs/shared/src/lib/tool-guidance/tool-call-summary.spec.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts
PASS (exit 0)
(no output)
```
