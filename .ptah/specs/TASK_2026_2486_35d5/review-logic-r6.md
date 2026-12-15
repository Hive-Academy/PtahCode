# Code Logic Review — TASK_2026_2486_35d5, round 6

**APPROVED** for the three round-five fixes. **8/10**. No blocking or serious issues. One moderate edge case remains outside the three reproductions.

## Data flow and regression evidence

Paths below are relative to `libs/shared/src/lib/tool-guidance/`.

1. **Legacy wrapper metadata leak closed.** `tool-call-classify.ts:413-421` returns undefined for both legacy wrappers before inspecting their inputs. `tool-call-summary.ts:123-124` normalizes the raw wrapper directly. Even when classification takes a server from generic `name`, it cannot prefix a valid wrapper key. `tool-call-summary.spec.ts:147-165` covers both wrappers with simultaneous `name` and `tool`, with and without an explicit server, and checks serialized output.
2. **Wrapper-named literal fixed.** A supplied `ToolName` equal to `call_mcp_tool` is distinguishable from an absent field. Both title and envelope produce `mcp__github__call_mcp_tool` at `tool-call-summary.ts:123-130`. The test at `tool-call-summary.spec.ts:167-183` verifies both calls together. Lines 117–144 also verify that qualified-looking literals stay separate from real Ptah calls and errors.
3. **Explicit Ptah precedence restored.** `tool-call-classify.ts:473-486` handles Antigravity separately. For other calls, a Ptah prefix or explicit Ptah server wins before parsing. Parsed case is preserved and parsed `ptah` alone stays third-party. `tool-call-classify.spec.ts:57-74,161-180` covers parenthesized servers and both directions of the qualifier conflict.

## Moderate observation

At `tool-call-summary.ts:16,100-105,125-127`, a literal tool named `mcp:other` passes the identifier regex but equals the fallback bucket. Two Antigravity servers reporting that literal would share the bucket. This pre-existing shortcut limits the broader claim that every literal is namespaced. If the provider permits that spelling, distinguish validation failure from a validated literal before composition and test both servers. No such provider payload was established.

## Five logic questions

1. **Silent failure?** The bucket collision above preserves totals while losing per-server separation.
2. **Unexpected user action?** Calling a tool named like the wrapper now gives identical title and envelope keys.
3. **Wrong input?** The mixed legacy fields from round five now leave only the wrapper key. The remaining ambiguous spelling is described above.
4. **Dependency failure?** Resolution is synchronous. Malformed JSON falls back to the original value at `tool-call-classify.ts:383-399`. Missing tool metadata retains the raw wrapper at `tool-call-summary.ts:124`.
5. **Unspecified behavior?** The provider's support for literal fallback names remains unverified.

## Decisions and verification

The verdict covers the requested round-five fixes. All three have direct passing regressions and the new lookup removes the legacy data path structurally. The unresolved bucket ambiguity keeps the score below 9. I used the earlier main comparison and excluded formatting changes.

Focused Jest passed 133 shared tests and 20 agent-usage tests. The bucket observation is a static trace. No live provider replay, Git commands or source edits.
