# Review: First-Call Context Research Report

**Verdict: REVISE**

The baseline model is reproducible (`node .ptah/tmp/context.cjs` matches every reported number), and most low-level citations hold. However, several top-6 proposals target the wrong code layer or file lines, mischaracterize `enhanced-prompt.md`, or overlook host/cache/adherence invariants.

## Findings

### Serious

1. **Rank 5 (STE) cites wrong edit sites and misses settings fallback** — `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts` has zero `outputStyle` references; child sessions actually resolve output styles in `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2014–2017,2048` (resume `:4073–4074`), and CLI lanes resolve them in `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-spawn-options.service.ts:247,452`. Also, `sdk-query-options-builder.ts:1556–1598` only runs on `fullPrompt` (`enhanced` preset), not the modeled `preset-append` route whose flag path is `buildFlagSettings` at `:510–552` (called `:2078–2093`). Because `:486–488` intentionally omits `outputStyle` when unset to avoid clobbering CLI settings, omitting `outputStyleName` will not suppress a user/project `.claude/settings*.json` style. Finally, child sessions can write user-facing deliverables in adopted tabs (`child-chat-session-host.adapter.ts:124`), so suppression must be opt-in for internal-only children.
2. **Rank 3 misreads `enhanced-prompt.md` and cites the wrong file** — `enhanced-prompts.service.ts:1041` (`getProjectGuidanceContent`, 64 KiB cap) feeds CLI lanes, not Claude SDK sessions (`getEnhancedPromptContent` at `:967–982`). Line `:1672` (`buildCombinedPrompt`) only joins 4 headings; generation rules and token caps live in `libs/backend/agent-generation/src/lib/services/prompt-designer/prompt-designer.types.ts:174–180` (`maxTotalTokens: 1800`, `maxSectionTokens: 400`) and `generation-prompts.ts:31–70`. Moreover, `.ptah/analysis/ptah-extension/enhanced-prompt.md:1–71` is not "generic framework advice": all 4 sections are already budget-truncated (`response-parser.ts:238`) and carry load-bearing repo rules (Angular 22 zoneless/signals, Nx module boundaries, dual Electron/`cli-engine` DI wiring, Zod/Logger); only ~2 lines duplicate `CLAUDE.md`. Cutting ~4k chars risks regressions across both Claude sessions and CLI lanes.
3. **Rank 2 targets the wrong gateway layer and risks breaking non-coding / CLI callers** — `gateway-tool-bridge.ts:218–236` (`listGatewayToolsForList`, cited as `218–234`) is a thin wrapper; per-server enablement lives in workspace capability policy at `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.ts:286–288,456–472` (`isMcpServerEnabled`), and caller access lives in `libs/backend/platform-core/src/interfaces/mcp-gateway-caller-policy.ts:52–74`. Filtering inside `gateway-tool-bridge.ts` lacks session-intent awareness, collides with the `gatewayNamesByScope` cache (`gateway-tool-bridge.ts:126–135`), and can silently hide user-enabled workspace servers from interactive sessions and privileged CLI lanes (`kind: 'agent'`, `mcp-gateway-caller-policy.ts:57–58`).
4. **Rank 6 contradicts `TASK_2026_2299` and proposes per-caller eagerness with no existing signal** — `protocol-dispatcher.ts:722–726` documents that deferring navigation tools caused a ToolSearch round-trip and fallback to `rg`. Deferring `ptah_context_enrich_file`, `ptah_get_symbol_index`, and `ptah_relevance_rank_files` also conflicts with `ptah-core-prompt.ts:48` and `tool-substitutions.ts:308,353,375`. Keeping `ptah_session_handoff_ack` eager "on successors" is not wired (`markEagerTools` at `protocol-dispatcher.ts:805–826` takes no request/successor flag) and violates the byte-stable per-profile tool list invariant (`effective-tool-list.ts:125–126`, `eager-tool-definitions.budget.spec.ts:21,82`, `protocol-dispatcher.spec.ts:1660`).

### Moderate

5. **Truncated citation for "Ptah eager definitions"** — `effective-tool-list.ts:102–154` stops mid-`buildToolDefinitions` (actual range `102–263`), omitting 15 of the 21 eager tools (`lifecycleTools` `:168`, `ide` `:180–186`, `agent` `:187–214`, `code` `:248–261`). (Confirmed: Electron binds `IDE_CAPABILITIES_TOKEN` at `apps/ptah-electron/src/di/phase-3-storage.ts:211`, so 21 eager tools on Electron is accurate.)
6. **Rank 4 understates cross-host coupling** — `server-instructions.ts:127–141` regex-parses the 3-column Markdown table from `PTAH_MCP_SUBSTITUTION_SECTION` to build the 512-char MCP `initialize` handshake consumed by Codex lanes, VS Code, and external MCP clients; `ptah-core-prompt.spec.ts:29`, `tool-guidance-drift.spec.ts:72`, `mcp-mandate-manifest.spec.ts:55`, and `server-instructions.spec.ts:137–246` pin it. Rank 4 should explicitly decouple `server-instructions.ts` to read `TOOL_SUBSTITUTIONS` directly before changing the core table.
7. **Counting method & 11k–19k gap attribution** — Measuring exact `o200k_base` tokens (`gpt-tokenizer`, same as `libs/backend/tool-output-reducers/src/lib/token-measure.ts:8,52`):
   - Markdown/prose is **at or cheaper than `/4`**: `CLAUDE.md` 4.14 chars/tok (4,039 vs 4,177), `ptah-core-prompt` 4.01 (2,183 vs 2,190), `enhanced-prompt.md` 3.84 (1,784 vs 1,712), `STE` 4.98 (625 vs 778 — STE saving is overstated ~24%).
   - Compact JSON schemas for the 21 eager tools are **4.28 chars/tok** (5,707 vs 6,101), though `context.cjs:4` mocks `supportedLanguagesFor: () => []`, slightly undercounting `ptah_context_enrich_file`'s `language` enum (`tool-description.builder.ts:2156`).
   - **Deferred tool names** are **2.72 chars/tok** (1,795 vs 1,220, +47% over `/4`), so identifier-heavy cuts like Zernio/DaVinci save *more* than reported (~1,080 o200k tokens vs 740).
   - **Gap diagnosis**: Even if Claude's tokenizer runs ~10–15% denser than o200k (~3.5 chars/tok), tokenizer error explains only ~4–5k tokens — **not 11k–19k**. The larger share is missing live attachments and rough external proxies: built-in schemas read from deduplicated `.d.ts` interfaces (`context.cjs:58–65`) plus 12 hand-guessed minified-binary fractions (`:74–94`), Anthropic API tool-use framing, built-in/user agents (`prompt-context-report.md:64` saw 15.7k chars vs 5.5k modeled), plugin/user skills (10.5k vs 5.6k), connector MCP instructions (~2.1k), first-turn `buildInitialQueryContext` recall/symbols (`sdk-query-options-builder.ts:1611,2679–2689`), git/env reminders, and user text.

### Minor

8. **Citation line slips** — `sdk-query-options-builder.ts:463–470` truncates `assertSingleOutputStylePath` (ends `:474`) and omits `buildFlagSettings` (`:510–552`); `tool-description.builder.ts:811–973` (Rank 7) overshoots `buildAgentSpawnTool` (ends `:968`; `:970–973` is `buildAgentStatusTool` JSDoc).

## Citation Spot-Check Summary

- **Correct**: `protocol-dispatcher.ts:561,614–629,631–652,713–745,805–826`; `http-mcp-server.service.ts:261–262`; `session-handoff-ack.tool.ts:11–19`; `server-instructions.ts:64–123`; `tool-guidance.render.ts:96–126`; `tool-substitutions.ts:88`; `ptah-core-prompt.ts:27–118`; `simplified-technical-english.md:7–end`; `CLAUDE.md:1–232` (and Rank 1 line bands); `sdk-query-options-builder.ts:402–445,502,550,750,1812–1823,1844–1851,1917–1925,1943–1952,2091–2097,2614–2676,2842–2848`; `session-child-contract.ts:26–81,90–97`.
- **Stale / truncated / wrong**: `effective-tool-list.ts:102–154` (truncated, needs `102–263`); `gateway-tool-bridge.ts:218–234` (ends `236`, wrong layer for Rank 2); `enhanced-prompts.service.ts:1041,1672` (wrong loader and budget site); `session-spawner.service.ts` + `sdk-query-options-builder.ts:1556–1598,463–470` (wrong STE sites); `tool-description.builder.ts:811–973` (ends `968`).

## Top-6 Hidden Risks Summary

- **Rank 1 (`CLAUDE.md`)**: Low risk *only* if hard RAM/verify caps, worktree boundaries, coordinator-only commit, and lane-brief rules (`CLAUDE.md:6,75`) stay inline; linking prohibitions risks OOMs or main-checkout edits.
- **Rank 2 (Gateway tools)**: Filtering in `gateway-tool-bridge.ts` risks breaking user-enabled workspace servers and privileged CLI lanes; prefer workspace capability toggles (`isMcpServerEnabled`).
- **Rank 3 (`enhanced-prompt.md`)**: Stripping repo-specific Angular/Nx/DI rules degrades both Claude sessions and CLI lanes (`getProjectGuidanceContent`).
- **Rank 4 (Core table)**: Breaks `server-instructions.ts` handshake parsing (Codex/VS Code/other hosts) and drift/mandate specs unless `server-instructions.ts` reads `TOOL_SUBSTITUTIONS` directly.
- **Rank 5 (STE)**: Fails to override `.claude/settings*.json` styles if only omitted from flag settings, and drops user-requested style on user-facing child tabs unless scoped to internal children.
- **Rank 6 (Defer 4 eager tools)**: Risks repeating `TASK_2026_2299` fallback to `rg`/full reads, conflicts with `ptah-core-prompt.ts:48`, and breaks byte-stable tool lists if conditional per successor.

## Recommended First PR vs. Measure First

- **Ship first (one small PR)**:
  1. **Rank 1 (conservative `CLAUDE.md` trim)**: Move explanatory lock/close-out/recovery prose and examples to linked docs while keeping all prohibitions, verify commands, and lane-brief rules inline (~800–1,000 tokens/turn, zero host/CLI risk).
  2. **First-call size telemetry** (from Open Question 2): Log section char lengths, effective eager/deferred tool counts, and first-turn API `input_tokens` / `cache_creation_input_tokens` (metadata only, no prompt content) to close the 11k–19k gap before risky cuts.
  *(Immediate zero-code win: disable unused Zernio/DaVinci servers via existing workspace capability settings instead of editing `gateway-tool-bridge.ts`.)*
- **Measure first (do not ship yet)**:
  - **Rank 6**: Measure actual call frequency and ToolSearch fallback rates on the 4 tools before changing `ALWAYS_EAGER_TOOLS`.
  - **Rank 4 & 7**: Decouple `server-instructions.ts` from Markdown table parsing first, then measure Ptah-tool adherence across Claude, Codex, and VS Code.
  - **Ranks 8, 9, 14**: Benchmark skill/agent trigger accuracy and `ptah-full-prompt` instruction-following/safety before changing defaults.
  - **Ranks 3 & 5**: Redesign against the actual owners (`prompt-designer.types.ts` budgets; `chat-session.service.ts` + explicit internal-child opt-out) before implementing.

## Re-review (round 2)

**Final Verdict: APPROVED**

1. **Finding 1 (Serious — STE sites & settings fallback): Resolved** — `research-report.md:22,101,117` now cite `chat-session.service.ts:2014–2017,2048,4073–4074`, `child-chat-session-host.adapter.ts:124`, `ptah-cli-spawn-options.service.ts:247,452`, `Q:433–436,510–552,1556–1598,2078–2093`, and `Q:486–488`, scoping omission to internal-only children with explicit override handling and a `~625` o200k ceiling.
2. **Finding 2 (Serious — `enhanced-prompt.md` & budgets): Resolved** — `:23,109,121` distinguish SDK `getEnhancedPromptContent` (`:967–982`, `chat-session.service.ts:2037`, `Q:437–439`) from CLI `getProjectGuidanceContent`, cite `prompt-designer.types.ts:174–180`, `generation-prompts.ts:31–70`, and `response-parser.ts:238`, preserve repo rules, and downgrade to a 0–100 token pilot (minor non-blocking slip: `getProjectGuidanceContent` body is `:1036–1047`, not `:1020–1041`).
3. **Finding 3 (Serious — gateway layer): Resolved** — `:85` replaces bridge filtering with workspace capability toggles (`mcp-gateway.service.ts:286–288,456–472` `isMcpServerEnabled`), preserves `mcp-gateway-caller-policy.ts:52–74`, and notes `gatewayNamesByScope` (`gateway-tool-bridge.ts:126–135`) and `~1,080` o200k savings.
4. **Finding 4 (Serious — eager tools & `TASK_2026_2299`): Resolved** — `:108,119` move deferral to measurement-first, cite `TASK_2026_2299` (`protocol-dispatcher.ts:722–726`), `core:48`, `tool-substitutions.ts:308,353,375`, no successor flag in `markEagerTools` (`:805–826`), and byte-stable per-profile invariants.
5. **Finding 5 (Moderate — truncated eager range): Resolved** — `:29,50` update to `effective-tool-list.ts:102–263` and add Electron IDE binding at `apps/ptah-electron/src/di/phase-3-storage.ts:211`.
6. **Finding 6 (Moderate — cross-host handshake coupling): Resolved** — `:100,115` gate core-table edits on deriving the 512-char handshake directly from `TOOL_SUBSTITUTIONS` (`server-instructions.ts:127–141`) and list all four pinning specs.
7. **Finding 7 (Moderate — tokenizer cross-check & gap): Resolved** — `:5,7,42,58–70,75–77,92–94` reproduce the six `o200k_base` counts, note the `context.cjs:4` / `tool-description.builder.ts:2156` stub, attribute the 6.3–15.9k residual to missing attachments and external proxies, and pair `CLAUDE.md` trimming with metadata-only telemetry (`Q:2638–2642,2659–2670`, `assistant-message.transformer.ts:400–423`).
8. **Finding 8 (Minor — citation line slips): Resolved** — fixed to `Q:463–474`, `Q:510–552`, `gateway-tool-bridge.ts:218–236`, and `tool-description.builder.ts:811–968`.
