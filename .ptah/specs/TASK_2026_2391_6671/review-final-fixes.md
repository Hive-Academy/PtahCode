# Fix Re-review — `TASK_2026_2391_6671` (review-final.md findings)

Scope: the fixes for S-A, M-A, M-B, m-A and m-B, checked against decisions 13-15 and final-fix-report.md. m-C was deferred by decision 15. I read the uncommitted diff against main for the focus files and their specs. I ran no tests; the orchestrator's related tests, lint and typecheck runs were accepted as evidence.

## Verdict

- **APPROVED.** 0 blocking, 0 serious, 0 moderate, 3 minor observations (none block). Confidence: HIGH.
- Score 8/10. Every finding is fixed, and each fix has a spec that exercises the changed branch. The score is not 9 because of the minor items below: lossy tuple projection, a dedupe set with no size cap, and a no-probe fallback that is conservative but has no test.

## Per finding

| Finding | Fixed? | Test meaningful? | Regression? |
| --- | --- | --- | --- |
| S-A | Yes. The rule "outrank project guidance" is gone. The Verify row (`tool-substitutions.ts:395-397`) now reads "Use focused test, type-check and lint commands for changed files only." The policy line (`cli-adapter.utils.ts`, rendered in final-fix-report.md) defers to the workspace CLAUDE.md/AGENTS.md. `grep` finds no `jest`, `npm run verify` or `outrank project guidance` in either file. The only "outranks" left is the unrelated role-definition line, `cli-adapter.utils.ts:525,528`. | Yes. The policy content and both byte caps are pinned (2886 B against a 3400 B cap). | None. "Project-wide verify wrappers" and "nx run-many (including ptah_run_check)" name generic tool classes and a product tool, not commands from this repository. |
| M-A | Yes. `awaitMcpAttachment` returns `attached !== undefined` (`provider-session-lane-handle.ts:369`). `IMcpAttachmentProbe.waitFor` resolves `McpAttachment \| undefined` (`mcp-attachment-probe.port.ts:26-31`), so a timeout, an exit or an abort all give `false`. `mcpToken` is then dropped from the first prompt only (`:484`). Stderr redaction still uses `options.mcpToken` (`:244`). | Yes. In `provider-session-lane-handle.spec.ts`, the probe resolves `undefined` and the test asserts the 15 s budget and "Ptah MCP reporting is unavailable". `lane-parity.spec.ts:72-74` covers the connected path. | If the probe rejects, `Promise.race` rejects, and `done` (`:719-723`) records an unexpected turn error and aborts the lane. Before the fix, the lane was handled the same way, so this is not a new silent path. |
| M-B | Yes. `isArrayType` accepts `['array','null']` (`antigravity-tool-compaction.ts:79-81`). The order is `prefixItems[0]`, then `items[0]` for a draft-4 tuple, then `items`, then `{type:'object'}` (`:101-107`). `items:false` and scalar item schemas are kept. Untyped arrays get `object`, as decision 14 says: an untyped upstream array accepts objects, so the hint is valid, not wrong. In the gateway collapse, `collapseProperty` (`:117-128`) keeps the full `items`. The host path keeps only the item `type`. | Yes. `budget.spec.ts:87-132` runs with collapse true and false over tuple, prefixItems, untyped, nullable, nullable-untyped and `items:false`. The walk at `:112` now matches type arrays. | None found. |
| m-A | Yes. U+2028/2029 adds 3 bytes each (`:22-23`), and the doc now says "Approximate". | Yes. `budget.spec.ts:62,272` serializes these characters independently with Go-style escapes. | None. |
| m-B | Yes. A module-level `Set` (`protocol-dispatcher.ts:553,622-626`) warns once per name and byte count. | Yes. `lane-mcp-gateway-parity.spec.ts:172` sends repeated `tools/list` calls and expects one warning. | See observation O3. |

## Observations (minor, non-blocking)

- **O1, tuple projection is lossy (`antigravity-tool-compaction.ts:103-105`).** A heterogeneous tuple such as `[string, integer]` is advertised as `items: string`. The model may send `["a","5"]`, which the upstream validator rejects. `prefixItems` together with a rest schema in `items` loses the rest type. MCP gateway tools rarely use tuples, and the old shape already failed on agy. A follow-up could use `{anyOf: entries}`, or `{}` when the entries differ.
- **O2, no-probe hosts are conservative.** `MCP_ATTACHMENT_PROBE` is registered only in `apps/ptah-electron/src/di/phase-2-libraries.ts`. Without a probe, `awaitMcpAttachment` returns `false` (`:323-330`), so an ACP lane would get the "MCP unavailable" contract even when MCP is attached. Today this has no effect: the `cli-engine` container registers no probe and supplies no `mcpPort`. A future host that adds lane MCP without a probe would silently lose the messaging block. Consider `return session.attachedMcpServers()` when no probe is present, plus a spec.
- **O3, dedupe set has no cap.** Only declarations still over budget after full compaction are added. The key is the name plus the byte count, so growth is limited to (oversized tools × distinct sizes). Unbounded growth needs a gateway tool whose description changes size on every list, and each entry is tens of bytes. A size cap or an LRU would close it.
- **Repo-specific phrases already in the policy** (observations only, per brief): "UI/design needs ui-ux-designer and angular-frontend-patterns" names skills, and "Keep Electron first and shared-host compatibility" is Ptah product wording that every user workspace receives.

## Five logic questions (fix scope)

1. **Silent failure:** none found in the fixes. The timeout and abort paths produce the explicit fallback contract. O2 is the one silent case, and only on a host that has no probe.
2. **User action:** a gateway tool with a heterogeneous tuple gets the wrong item hint (O1).
3. **Wrong-answer input:** the same tuple case (O1). Nullable and untyped arrays are now correct.
4. **Dependency failure:** a probe timeout drops the token (tested). A probe rejection aborts the lane, as it did before the fix.
5. **Unstated requirement:** a cap on the warning set (O3), and fallback semantics for hosts without a probe (O2).

## Decisions

- No new decisions. I accepted decisions 13 (generic policy), 14 (array projection) and 15 (m-C deferred) as recorded.
