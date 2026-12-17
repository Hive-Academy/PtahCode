# Code Logic Review — TASK_2026_2486_35d5, round 4

## Summary

**REVISE** · 5/10 · 1 blocking, 0 serious, 2 moderate findings.

The observed Antigravity payload and ordinary legacy wrappers work. That keeps the score above 3–4. A generic input can still enter persisted metadata, and two server collisions prevent a 7–8. The examples below are static traces of the working tree. The focused suites passed.

All short file references below are under `libs/shared/src/lib/tool-guidance/`.

## Blocking issues

### 1. Legacy input.name can still supply part of a persisted key (a)

At `tool-call-classify.ts:394-399,441-443`, a `tool_call` with `toolInput = { name: 'mcp__secret.env__x' }` resolves the legacy name. The parser at `tool-call-classify.ts:175-180` returns `secret.env`. Classification correctly reports `mcp:secret.env`. At `tool-call-summary.ts:203-207,111-114`, the second lookup returns the wrapper name, but the prefix comes from classification. The resulting key is **mcp__secret.env__tool_call**. The ASCII check accepts it. Main persisted only `tool_call`. The same path exists for `use_tool`.

This violates the explicit exclusion of generic `name` from metadata even though nested `Arguments` are never copied. The test at `tool-call-summary.spec.ts:83-84` uses an unqualified name and misses the prefix. Keep the legacy lookup for counters. Derive the key's namespace independently from permitted fields, or retain the wrapper key when only the legacy field identifies the tool. Assert serialized absence of the marker for both wrappers, including a conflicting explicit server.

## Serious issues

None additional.

## Moderate issues

### 2. A literal Antigravity tool can merge with a real Ptah key (b)

The inputs at `tool-call-classify.spec.ts:43-46` now classify as GitHub. Recording either shape reaches `tool-call-summary.ts:111-114`, where the qualified-name shortcut returns `mcp__ptah__grep` unchanged. Record a direct `mcp__ptah__grep` as well and the two calls share one entry at `tool-call-summary.ts:123-127,232`. Errors also merge at `tool-call-summary.ts:297-299`. Aggregate server totals remain correct.

Limit the shortcut to provider forms where the qualifier is authoritative. For both Antigravity forms expect `mcp__github__mcp__ptah__grep` after full validation. Extend the separation test at `tool-call-summary.spec.ts:56-72` to cover calls and errors.

### 3. Parenthesized third-party servers can count as Ptah (c)

The specified double-underscore and wrapper examples pass at `tool-call-classify.spec.ts:49-52`. The existing parenthesized form at `tool-call-classify.spec.ts:132` has a separate path. For `MCP(ptah_lane) search`, `tool-call-classify.ts:182` stops at the underscore and returns `ptah`. The revised resolver at `tool-call-classify.ts:425-427,444` promotes that partial value to Ptah. Main also truncated the name, but counted it as third-party `mcp:ptah` (main `tool-call-classify.ts:382-385`). This newly inflates Ptah usage and can establish a false first success. Parse the complete parenthesized server and test `ptah_lane`, `ptah_docs` and `ptah` separately.

## Data flow and compatibility

- `tool-call-classify.ts:381-401,436-450` restores legacy lookup for the two wrappers and excludes it for `call_mcp_tool`. Antigravity ignores embedded qualifiers for classification. Explicit `ptah_lane` selects Ptah there. Other providers retain qualified-name precedence.
- **(d) passes.** `tool-call-summary.ts:93-100` has main's two-argument signature and validation behavior. Only the private recording path unwraps titles for keys. The resolver's third argument defaults to false. Repository search found only the two internal calls at `tool-call-classify.ts:441` and `tool-call-summary.ts:111`.
- `scripts/agent-usage/tool-call-share.ts:83-87,94-107` validates bare server names and counts by classification. `scripts/agent-usage/agent-output-blob.reader.ts:64-79` validates persisted keys and cannot separate previously merged entries. `libs/backend/cli-agent-runtime/src/lib/cli-agents/tool-call-summary.ts:1-13` directly re-exports the compatible shared functions.

## Five logic questions

1. **How can failure look successful?** The totals at `tool-call-summary.ts:209-232` balance even when two tools share one key (finding 2).
2. **Which action exposes it?** Using a third-party server with an underscore in the parenthesized form can credit Ptah (finding 3).
3. **Which input produces a wrong answer?** A qualified legacy `name` supplies a persisted prefix (finding 1).
4. **What if a dependency fails?** These helpers are synchronous. Invalid JSON falls back to the original value at `tool-call-classify.ts:363-378`. A missing result remains unknown at `tool-call-summary.ts:210-211,240-247`.
5. **What was unspecified?** Conflicting legacy aliases changed precedence. Main preferred `server` over `serverName` at line 375. `tool-call-classify.ts:442` now prefers `serverName`. No conflicting live payload was established.

## Decisions

I treated persisted key separation as part of server attribution because `tool-call-summary.ts:102-106` promises it and the separation test enforces it. A counters-only interpretation would miss finding 2. This review decision is reversible and changes no source.

## Verification

Compared the four full files and uncommitted diff against HEAD `f5d2e6a70b` and checked main with git show and diff. Task evidence came from `task.md` and `context.md:9-19`. No separate task description, implementation plan or style review was present.

- Shared classifier and summary Jest suites passed, 126 tests.
- Agent usage share and blob reader Jest suites passed, 20 tests.
- Ptah diagnostics reported zero errors and warnings for the four TypeScript files.
- No live provider replay or backend runtime suite was run. The three counterexamples are outside the executed assertions.
