# Final Code Logic Review — `TASK_2026_2391_6671`

## Verdict

- **Recommendation: REVISE.** Confidence: MEDIUM-HIGH.
- Counts: 0 blocking, 1 serious, 2 moderate, 3 minor.
- The fix round is correct. S1, M1, M2, M3, m1, m2, m3 and F8 are each fixed, and each has a test that exercises the changed path. No regressions found in callers outside the diff.
- The one serious finding is not a fix-round defect. The lane policy now hard-codes this repository's JS toolchain into a product-wide prompt and says it outranks project guidance (decision 11). Settle that before push, or record it as an accepted product decision.
- Score: 7/10. The prompt-assembly and compaction logic is sound and well pinned. The deduction is for the policy scope question and two fallbacks that are weaker than the code's comments claim.

## Serious

### S-A — Product-wide lane policy prescribes Ptah-repo-only verification commands and outranks the user's project guidance

- Files:
  - `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:489`, "These verification rules outrank project guidance."
  - `libs/shared/src/lib/tool-guidance/tool-substitutions.ts:395-397`, the Verify row: "Use only npx jest --config <project>/jest.config.ts ..., npx tsc ..., or npx eslint ... Do not use npm run verify, nx or ptah_run_check."
- Scenario: `PTAH_LANE_POLICY` goes into every lane on every host, whatever the workspace. A user lane in a Python, Go or Rust repo, or in a JS repo that uses vitest or has no `jest.config.ts`, is told to use only jest/tsc/eslint and to ignore its own CLAUDE.md/AGENTS.md test rules.
- Impact: the lane either skips verification and reports "done", or invents a jest command that fails. A user who has `nx` cannot use `ptah_run_check`, which this product ships for that job. This is a wrong answer, not an error.
- Decision 11 cites this repo's CLAUDE.md:60-64. That is a rule for lanes working on Ptah itself, not a product rule.
- Fix: keep the policy generic. For example: "Verify only changed files with the project's focused test/typecheck/lint commands; never workspace-wide; one heavy check at a time; never build/serve/dev/e2e/package." Drop "outrank project guidance". The Ptah-specific jest/tsc/eslint rule already reaches lanes through this repo's CLAUDE.md. If this was intended, ask the user, since it is a scope/product decision.

## Moderate

### M-A — Provider-session attachment state means "offered", not "connected"; a probe timeout still sends the MCP contract

- File: `.../provider-session/provider-session-lane-handle.ts:483`. The gate is `session.attachedMcpServers()`, which is `sentMcpServers = mcpServers.length > 0` (`libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1431`).
- What is handled correctly:
  - A strict profile that filters the attachment out by capabilities gets an empty list. The token is dropped and the lane gets the explicit "absolute path of each file ... Ptah MCP reporting is unavailable" contract.
  - The `lane-parity.spec.ts` ACP rows cover this.
- Gap: the agent may accept `session/new` but never connect, so `awaitMcpAttachment` times out and sets `mcpTimedOut` (`:351`). The first prompt still carries the messaging block and the weak "Summarize the outcome in your final message" contract.
  - Only the messaging sentence "If no tool ending in ptah_agent_report is listed..." and a UI info segment say otherwise.
  - The same applies to a non-strict profile (`buildMcpServers(options)` without capabilities) whose agent ignores HTTP MCP.
- Fix: `mcpToken: session.attachedMcpServers() && !mcpTimedOut ? options.mcpToken : undefined`. Add one spec where the fake probe resolves false and the contract must contain "Ptah MCP reporting is unavailable".

### M-B — `projectSchema` invents `items: {type:'object'}` for every bare array on the Antigravity path, including gateway tools

- File: `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts:100-102`. It applies to every tool, including tools under budget (`:169`).
- Scenario: a gateway (third-party) tool declares `{type:'array'}` meaning "any items", or `prefixItems` for a tuple, while its items are really strings. agy's model is told to send objects, and the upstream validator rejects them. The host validator is canonical, but gateway calls are validated upstream.
- Also not covered: `type: ['array','null']`, a nullable array, gets no `items`. `projectSchema` (`:100`) and the S1 spec walk (`antigravity-tool-compaction.budget.spec.ts:90`) both compare `type === 'array'` only. Host tools already emit type arrays (`tool-description.builder.ts:238`).
- Fix:
  - Infer the item type from `prefixItems`, `enum` or `const` when present. Otherwise use `{}`, or a description note, rather than asserting objects.
  - Treat `Array.isArray(type) && type.includes('array')` as an array.
  - Extend the spec walk to match.

## Minor

- **m-A:** `antigravity-tool-compaction.ts:21`. `goJsonSize` adds 5 bytes per `<`, `>` and `&`. Go's encoder also escapes U+2028 and U+2029 (net +3 bytes each). This is negligible against the 120 B margin, but the doc comment claims to "match" the encoder.
  - Confirmed: the live cache (`~/.gemini/antigravity-cli/mcp/ptah_lane/*.json`) is compact Go JSON with `<` escapes and sorted keys, so the M1 model is right in substance.
- **m-B:** `protocol-dispatcher.ts:628`. The oversized warning fires on every `tools/list` from every agy lane, with no dedupe. Log once per name and size, for example with a module-level `Set`, to avoid log noise in long fleets.
- **m-C:** `scripts/agent-usage/lane-metrics.ts:36`. Native Claude now carries `## Before you exit` only in the SDK system prompt, which does not appear in transcripts. Claude lanes therefore stay invisible to metric M. This was already true before (Claude had no contract), so it is not a regression. Note it in the metrics doc.

## Fix-round verification

| Finding | Fixed? | Evidence |
| --- | --- | --- |
| S1 items / bare containers | Yes | `antigravity-tool-compaction.ts:100-102,110-120` supply `items` everywhere, including gateway tools, because compaction now runs on `[...tools, ...gatewayTools]` (`protocol-dispatcher.ts:620-629`). The spec walk covers every host node (`budget.spec.ts:86-100`); gateway coverage is in `lane-mcp-gateway-parity.spec.ts`. Bare objects are kept, and that is safe on evidence: kept and visible agy cache files already contain bare objects (`approval_prompt.json` `"input":{...,"type":"object"}`). The union-type gap is in M-B. |
| M1 Go escape sizing | Yes | `goJsonSize` is used for the declaration, description and collapse candidates (`:19-43,135`). The spec serializes independently with `\u00XX` (`budget.spec.ts:56-62`). Confirmed against the live cache format. |
| M2 silent oversized | Yes | The description is bounded rather than `''` (`:187-189`). `onOversized` logs only `{name, bytes}` (`protocol-dispatcher.ts:628-630`), with no schema or secrets. The tool stays listed (`lane-mcp-gateway-parity.spec.ts:172`). |
| M3 Ptah CLI resume messaging | Yes | `agent-namespace.builder.ts:651` sets `includeMessaging: !prepared.resumeSessionId`. `prepareSdkHandleSpawn` / `gateResume` (`agent-process-manager.service.ts:1376-1377`) clear the id on a fresh handoff, so a fresh fallback still gets the block. Covered by `agent-namespace.builder.spec.ts:554`. |
| m1 policy id | Yes | `cli-adapter.utils.ts:477` is `ptah-lane-policy-v2`. Old v1 threads resumed by new code: pi re-sends the policy through the system-prompt file, codex through developer instructions, and cursor and provider-session resend everything, because no `resumeDeliveredPreambles` is recorded across processes. So v2 always reaches a resumed v1 thread. |
| m2 dropped rules | Yes | `:487-489` restore "Ptah file tools are read-only", visual verification, and "Changed files only; never workspace-wide". The scope concern is in S-A. |
| m3 pi messaging / negotiated state | Yes, with the gap in M-A | `carriesMessagingBlock` requires a token (`:546`). Pi has a null capability (`lane-mcp-token-rule.ts`), so it gets no token, and it also forces `mcpToken: undefined` (`pi-cli.adapter.ts:873,877,921`). That yields `canUsePtahMcp: false` and the explicit contract. The provider-session gate is negotiated but means "offered" (M-A). |
| F8 native Claude contract | Yes | `claude-cli.adapter.ts:266-276` appends the messaging guidance and contract to the SDK system prompt only. The first turn is the bare task (`:197`, `:354`), so it appears exactly once on fresh and resume. The shared `PtahCliSpawnOptions` assembly is not changed, so the ptah-cli path does not duplicate it: that path's contract comes only from `agent-namespace.builder.ts:643`. Pinned by `lane-parity.spec.ts` occurrence counts (policy 1, reporting 1, completion 1) for `undefined` and a restored id. |

## Whole-diff pass (B)

- **Callers of changed exports.** Every non-spec reference in libs, apps and scripts was grepped:
  - `renderLaneCompletionContract` has exactly 3 call sites: `buildTaskPrompt`, the Claude adapter and the namespace builder.
  - `PTAH_MCP_TOOL_GUIDANCE` is used only by `session-child-contract.ts:45`. Its text is byte-identical after templating.
  - `laneMcpUsesSdkAssembly`, `compactToolsForAntigravity` and `ANTIGRAVITY_TOOL_DECLARATION_BUDGET` have no callers outside the diff.
  - `buildArgvTaskPrompt` is used only by opencode.
  - There are no references in platform-cli, cli-engine, apps/ptah-electron or agent-sdk.
  - `MCP_CALLER_CREDENTIALS` is registered by `vscode-lm-tools/src/lib/di/register.ts` and by the Electron compositions. Making messaging depend on a token therefore does not strip messaging on any host that serves MCP.
- **Behaviour change of `renderLaneCompletionContract`.** Without `includeMessaging`, it no longer embeds the MCP tool guidance. All three callers now get that guidance from the right place, and the external script `lane-metrics.ts` depends only on the `## Before you exit` heading, which is unchanged.
- **Secrets.** Prompts render only the display name (`ptah` / `ptah_lane`). The token appears only in the SDK `mcpServers` headers and the ACP `session/new` headers. The new warning logs only the name and byte count. Nothing leaks.
- **Windows argv.** The policy cap was lowered to 3,400 B (pinned by spec). The opencode argv preamble is bounded at 4,000 B. The messaging block size is about the same as before. No new argv risk.
- **Missing credential.** `missingCredential` and the probe skip (`agent-process-manager.service.ts:1759,2191-2196`) are correct for pi (`not-configured` first), claude and ptah-cli (SDK assembly), and port-less lanes.

## Residual uncertainty

- No post-fix live agy run (the 1,400 B budget and the collapsed shapes are validated only against the 14:47 cache evidence).
- Jest was not re-run by this reviewer, per instructions. The orchestrator's related/lint/typecheck results were taken as given.
