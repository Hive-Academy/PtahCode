# P1 architecture re-review

**Verdict — REVISE**

The P1 consent boundary holds. Two response-handling issues remain. References to the plan use revision 2.

| Review 1 finding | Status | Evidence in implementation-plan.md |
|---|---|---|
| 1 · Attendance | Resolved | 14–28, 228–231, 306 withhold the flag from every production caller, including yolo children across level changes. |
| 2 · Shared subagent identity | Resolved | 22–28, 230, 306 require isolation before issuance and test the missing-ID hook gap. |
| 3 · Host names | Resolved | 261–262, 310–311, 345 reserve all ten names in both registries and test collisions with either setting. |
| 4 · Error and metadata disclosure | Not resolved | 179–183, 212–223, 255–258 fix error categories and exception handling. Valid backend IDs still contradict the callback test at 341. |
| 5 · Image persistence | Resolved | 254, 332, 362 stop both captures before port invocation and defer image delivery pending persistence and replay evidence. |
| 6 · Raster origin | Resolved | 139–146, 210, 335 use actual physical offsets and test fractional and clipped edges. |
| 7 · Prerequisites | Resolved | 217–221, 331 cover partial support, stale IDs and capability failure. Decision 14 identifies sessionless discovery. |
| 8 · Verification coverage | Resolved | 334–336, 340, 344 require per-root checks, runtime imports, an AnyKeyword walk and classification of every desktop name. |
| 9 · Commands | Resolved | 289–323 specify focused commands, file sets and separate push and PR stages. Expand the defined path abbreviations and project list before execution. |
| Citation corrections | Resolved | 48–56, 229–231, 282–285 correct the disputed claims or remove reliance on them. |

## Findings on the revisions

- **Serious — valid monitor IDs reach the callback.** Plan 95, 220 and 341 allow a backend ID such as `SECRET42` or `U0VDUkVUNDI` through validation and copying. A successful monitor list passes that text to `onToolResult` via `VLT/mcp-core/protocol-dispatcher.ts:4587–4596`. Use host-issued opaque IDs with a lookup for subsequent operations, or provide a fixed observer summary for monitor lists. Test a successful list containing a syntactically valid sentinel.
- **Moderate — the no-spool proof checks only characters.** Plan 258 overlooks the 2,000-token limit in `VLT/mcp-core/tool-result-budget.ts:55–58,226–229`. The dispatcher tests both limits and routes overflow to reduction and possible spooling (`protocol-dispatcher.ts:4624–4644,4693–4706`). With the repository's `gpt-tokenizer`, a compact success envelope for 16 monitors measured **3,936 characters and 2,015 tokens**. Each had a 64-character ID (`a1` repeated 31 times plus a two-digit index), 1920×1080 pixels, scale 1.3 and corresponding horizontal DIP bounds. Check both budgets before generic reduction and return a fixed error on overflow, or guarantee both bounds by construction. Assert intact JSON and no spool for this case.

## Cross-checks

Decision 9 holds in both requested files. `sdk-query-options-builder.ts:1722–1725,2996–3035` uses the routing ID for an interactive subject and one bearer token. Browser approval checks gateway routing. `session-spawner.service.ts:1766–1789,3502–3508,5188–5196` supplies a child tab ID and permits no policy at yolo. Neither file positively identifies an attended main tab.

B1–B4 remain file-disjoint. The new gateway, HTTP spec, settings and hook anchors match the worktree. The lock wrapper and focused Jest, TypeScript and ESLint forms are valid after expansion. This was a static command audit plus the in-memory token measurement. No verification targets ran.

No pre-consent agent path to capture or input was found. Production credentials lack the flag, discovery and dispatch require it, `execute_code` substitutes an unavailable namespace, and all production backends are null. AC 4 uses test credentials only.
