# First-call context in a Ptah-hosted Claude Agent SDK session

## Method

The parent model totals **31,943 tokens by chars/4**. A second tokenizer changes the six reviewed blocks by only −45 tokens combined. Start with metadata-only measurement and a conservative CLAUDE.md trim. Workspaces that need neither proxy server can save ~1,080 tokens through existing settings.

- Run `node .ptah/tmp/context.cjs` from this worktree. It counts JS string length / 4, rounded per row. It transpiles pure TS builders in memory, resolves template substitutions, reads Markdown frontmatter and uses compact JSON. The last column of each string measurement now uses gpt-tokenizer (o200k_base), as in libs/backend/tool-output-reducers/src/lib/token-measure.ts:8,52. This is a cross-check. Only Claude API usage can establish the actual count. No session launch or transcript access. No production files changed.
- Model a coding session with the Claude Code preset, tool search, IDE and SQLite capabilities, verified project discovery, STE, Electron UI hint and this project's generated guidance. Exclude custom identity, user system text, phase additions and named corpus. These are assumptions about the measured population.
- `.ptah/tmp/context-catalog.json` snapshots the attached Ptah catalog. Use its qualified names and descriptions stripped of the CLI declaration and shared server footer, plus source-built input schemas. Eight descriptions use the live language lists. Count the server handshake once. This lane's catalog is evidence of available tools, not a capture of Claude's request.
- Paths below use A = `libs/backend/agent-sdk/src/lib`, Q = `A/helpers/sdk-query-options-builder.ts`, M = `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core`, C = `libs/backend/cli-agent-runtime/src/lib/session-children`, S = `libs/shared/src/lib/tool-guidance`. G = `libs/backend/agent-generation/src/lib/services`, R = `libs/backend/rpc-handlers/src/lib/chat/session`, L = `libs/backend/cli-agent-runtime/src/lib`.
- External references use D = `node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts` and B = `node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude` (SDK 0.3.329). B lines count LF bytes through embedded JS from file start. Minified function names identify the relevant branches. Estimates from compiled source are especially uncertain.

## Measured breakdown table

Q:402–445 builds the append through `A/prompt-harness/ptah-instruction-bundle.ts:22`. Q:2614–2676 adds memory and returns the preset. The SDK separately supplies tools and reminders. Rows marked conditional count only when enabled. Subtotals below the table do not add another copy.

| First-call part | Chars or basis | Chars/4 | Assembly and conditions |
|---|---:|---:|---|
| External Claude Code preset prose | ~12,000 | ~3,000 | Q:2672–2675, B:2109008–2109039. 15,797 source chars across alternative prompt functions. Assume ~¾ rendered including environment. Excludes all tools and attachments. |
| Ptah core | 8,759 | 2,190 | A/prompt-harness/ptah-core-prompt.ts:27–118. See split below. |
| ptah-ui | 657 | 164 | A/prompt-harness/ptah-ui-hint.ts:12–17, Q:2842–2848. Electron coding with ptahUiFence enabled. |
| STE | 3,110 | 778 | .claude/output-styles/simplified-technical-english.md:7–end. Q:433–436,463–474,510–552,2078–2093. Style body once through flag or append, 625 o200k, zero if inactive. |
| Project guidance | 6,847 | 1,712 | .ptah/analysis/ptah-extension/enhanced-prompt.md:1–71. SDK uses G/enhanced-prompts/enhanced-prompts.service.ts:967–982 getEnhancedPromptContent when enabled, R/chat-session.service.ts:2037 and Q:437–439. Assumes full artifact. |
| Workspace Memory Snapshot | 914 example | 229 | A/helpers/memory-prompt-injector.ts:85–88,336–396. Ten 60-char subjects, five 20-char names with 3-digit counts. Empty returns zero. |
| Agent types | 5,474 modeled | 1,369 | .claude/agents/*.md:2–5, B:2110777 PAi/J3o. 14 names and descriptions cost 641. Tools suffixes add 728, including long deny lists such as code-logic-reviewer.md:5. Excludes SDK and user agents. |
| Ptah MCP instructions | 478 | 120 | M/protocol-dispatcher.ts:561, M/server-instructions.ts:64–123 derive a short second mapping from the core. |
| Built-ins up front | ~37,200 | ~9,300 | Q:1812–1823,1844–1851,2094–2097. External model below. |
| Built-ins deferred | 167 example | 42 | 16 candidate names only, conditional on feature availability and tool search. |
| Ptah eager definitions | 24,403 | 6,101 | M/effective-tool-list.ts:102–263, M/protocol-dispatcher.ts:614–629,713–745,805–826. 21 qualified JSON objects. |
| Remaining host names | 1,918 | 480 | 58 ptah_* plus execute_code and approval_prompt in lane catalog. Permission tool may be hidden. |
| Zernio names | 2,239 | 560 | 57 via M/gateway-tool-bridge.ts:218–236 and M/protocol-dispatcher.ts:631–652. |
| DaVinci Resolve Lua names | 722 | 181 | 15 via same gateway. Both counts include mcp__ptah__ prefix and newline separators. |
| Workspace skills and commands | 4,722 + 889 | 1,403 | 28 skills (1,181) plus seven commands (222). Q:502,550,1917–1925. |
| Root CLAUDE.md | 16,709 | 4,177 | CLAUDE.md:1–232, Q:1943–1952, B:2108338. One SDK reminder body after duplicate exclusions. |
| User email reminder | 347–432 | 108 | B:2108338 userEmail. Dummy user@example.org, 87 or 108 depending on privacy wording. Zero without identity. |
| Attribution | ~120 | ~30 | B:2099467 billing header estimate. Git author and PR strings at B:2108370,2108404 are inside Bash below. No separate Ptah attribution body identified. |
| **Parent total** | **combined deferred names rounded once** | **31,943** | All 132 deferred MCP names together are 4,881 chars or 1,220 by /4 and 1,795 o200k tokens. Individual rounded rows add one more. |
| Child contract only | 2,741 example | +685 | C/session-child-contract.ts:26–81,90–97 and C/session-spawner.service.ts:1357–1373,4055–4080. Part of user turn, after a slash command or before ordinary text. One absolute deliverable, current worktree, empty allowlist, 60 s. Includes 126 tokens from C/../cli-agents/ptah-mcp-tool-guidance.constant.ts:4–11. |

**Core split.** In ptah-core-prompt.ts, lines 68–73 introduce Ptah (56). Lines 27–48 inserted at 74 cost 1,248 including 856 for the generated substitution block (S/tool-guidance.render.ts:96–126, S/tool-substitutions.ts:88) and 392 for surrounding instructions. Lines 76–88 cost 419 for agents and lanes, 89–97 AskUserQuestion 140, 98–102 discipline 66, 103–110 orchestration 159, 111–114 Git 43, 115–118 formatting 60. Rounding accounts for a one-token difference.

**Eager MCP accounting.** M/tool-description.builder.ts:116–2450 and M/session-handoff-ack.tool.ts:11–19 produce 12,552 schema chars plus 10,285 description chars = 22,837 (~5,709 tokens). Qualified names, JSON keys and escaping add 1,566 chars. Excludes transport metadata. Per-definition estimates below include that wrapper. Names omit ptah_. The script stubs supportedLanguagesFor at .ptah/tmp/context.cjs:4. Live descriptions restore language text, but the context_enrich_file language enum at M/tool-description.builder.ts:2156 remains empty, slightly undercounting schemas.

| Group | Definitions and tokens |
|---|---|
| Always marked when listed (16) | workspace_analyze 78, search_files 159, inspect 316, read_symbol 358, grep 583, ast_analyze 278, context_enrich_file 394, get_diagnostics 284, get_dependents 233, get_symbol_index 398, relevance_rank_files 133, agent_list 97, agent_spawn 1,218, agent_read 242, agent_status 156, session_handoff_ack 119 |
| IDE (+3) | lsp_references 213, lsp_definitions 238, get_dirty_files 65 |
| SQLite (+2) | code_search_symbols 334, memory_search 205 |

M/../mcp-http/http-mcp-server.service.ts:261–262 gates these independently. Without IDE, 18 cost ~5,585. Without SQLite, 19 cost ~5,562. Apps has three additional eager tools. Namespace and caller restrictions can remove tools before marking. B:2106000 Qgt honors alwaysLoad under normal search. Disabled search can expose schemas instead of just names. Electron binds IDE capabilities at apps/ptah-electron/src/di/phase-3-storage.ts:211.

**Built-in estimate.** D:766–979,1134–2710 define Agent, Bash, Edit, Read, Write, Glob, Grep and AskUserQuestion inputs. Deduplicating trimmed lines within each interface avoids counting expanded question tuples repeatedly (~2,334 tokens). Add Skill and ToolSearch, schema structure and wrappers (~377 assumed). Estimated description text is ~6,589 tokens. The script measures source windows and assigns explicit fractions for mutually exclusive lean, standard and example branches. These fractions are judgment calls. In particular Agent (B:2110777 onward, 40%) contributes ~2,107, Bash with Git (B:2108404–2108507, 75–85%) ~2,191. This ten-tool scenario can vary by model and permissions.

B:2105989–2106000,2108898,2111100,2114127,2114633,2114809,2115000,2115184 show search and shouldDefer logic. Modeled deferred candidates are WebFetch, WebSearch, NotebookEdit, EnterPlanMode, ExitPlanMode, TaskStop, TaskCreate/Get/Update/List, TodoWrite, CronCreate/List/Delete, Monitor and SendMessage. Availability can be mutually exclusive. A/helpers/claude-builtin-catalog.ts:40–77,141–162,245–263 separately denies Workflow, ReportFindings, PushNotification, DesignSync and Enter/ExitWorktree by default. Denied tools cost zero.

**Skills.** B:2109069,2111405 formats available names and descriptions as reminder bullets, subject to budget. Read .claude/skills/*/SKILL.md:2–3 and .claude/commands/*.md:2, exclude disable-model-invocation, cap descriptions at 200. Bodies load separately. Q:750,1824–1833,1924–1937,2091–2092 gates discovery and bundled skills. Unverified policy can disable all skills. The 26 plugin skills and seven commands under plugins/* would add ~1,375 if separately installed and listed. Do not assume duplicate discovery.

**Tokenizer cross-check.** Reproduced research-review.md:20–24 with the same strings. All other breakdown rows retain chars/4 for comparison.

| Component | Chars/4 | o200k_base | Chars per o200k token |
|---|---:|---:|---:|
| CLAUDE.md | 4,177 | 4,039 | 4.14 |
| Ptah core | 2,190 | 2,183 | 4.01 |
| Project guidance | 1,712 | 1,784 | 3.84 |
| STE | 778 | 625 | 4.98 |
| 21 eager definitions | 6,101 | 5,707 | 4.28 |
| 132 deferred names | 1,220 | 1,795 | 2.72 |
| **Six blocks** | **16,178** | **16,133** | |

Separately encoded name groups cost 828 for Zernio, 255 for DaVinci and 710 for the remaining host tools. Joining groups changes token boundaries. The two proxies together represent about 1,080 tokens. STE savings fall to 625 where the style can actually be omitted.

## Reconciliation

- The parent model combines 19,463 tokens of repository and catalog components with 12,480 estimated external tokens. A comparable child totals **32,628** before its task. Q:1549–1554,2626–2643 can instead use A/prompt-harness/ptah-full-prompt.ts:8–34. Its 400-token preamble replaces the assumed 3,000 preset, with core retained once.
- Against **38,000–55,000** measured, the parent leaves **6,057–23,057** unexplained, or **11,057–19,057** at 43k–51k. Swapping in the six o200k counts yields 31,898. Even a hypothetical 10–15% increase across that entire estimate for Claude tokenization adds only ~3.2–4.8k. The remaining ~6.3–15.9k in the median band points primarily to missing attachments and uncertainty in external tool and preset estimates.
- Missing inputs include actual user task, SDK built-in and personal agents, user/plugin skills, other server instructions, git/environment, reminder framing and selected SDK branches. Q:1611,2679–2689 also injects optional query recall and symbols for non-slash requests. A named corpus can dominate independently (A/helpers/memory-prompt-injector.ts:91,416–484). API tool-use framing is unmeasured. The built-in proxy combines deduplicated .d.ts lines and assumed fractions of minified JS (.ptah/tmp/context.cjs:58–65,74–94). Neither is a wire schema.
- Historical comparison only, .ptah/specs/TASK_2026_2323_9838/prompt-context-report.md:49–66 recorded ~15.7k chars of agents, 10.5k of skills, 2.6k of MCP instructions and 2.7k of symbols. Substituting those would add ~5.1k. That benchmark also had duplicate CLAUDE.md copies. Neither its duplicates nor its old tool sizes are assumed here.

## Proposals table ranked

Rank favors high savings with low disruption. Weighted savings are equivalent uncached input tokens, **1.25 + 299 × 0.1 = 31.15** per persistent token over 300 calls. A single write with no reuse saves only 1.25×. For deferred content loaded later, use 1.25 + 0.1 × reads avoided, less lookup and reload costs. Rows are conditional and overlap. Use o200k for measured alternatives and chars/4 for unbuilt edits unless indicated.

### Ship first

**Zero-code option.** Disable Zernio and DaVinci through workspace capabilities only where unused by all workspace callers. This saves ~1,080 o200k tokens (~33,642 weighted) if both are listed. L/mcp-directory/gateway/mcp-gateway.service.ts:286–288,456–472 applies isMcpServerEnabled to calls and discovery. Keep libs/backend/platform-core/src/interfaces/mcp-gateway-caller-policy.ts:52–74 intact for interactive sessions and privileged agent lanes. Filtering the bridge at M/gateway-tool-bridge.ts:218–236 would bypass intent and risk stale gatewayNamesByScope entries (:126–135).

**Small first PR**

| Rank | Change and files | First-call saving | Weighted/session | Risk and scope |
|---:|---|---:|---:|---|
| 1 | Move explanatory lock, close-out and recovery examples from CLAUDE.md:3–70,91–170,201–232 to linked docs. Keep all prohibitions, RAM caps, verify commands, worktree and coordinator-only commit rules, Electron focus and lane-brief requirements (:6,75) inline. | 800–1,000 | 24,920–31,150 | Low after checking each mandatory rule survives. |
| 2 | Extend Q:2638–2642,2659–2670 and M/protocol-dispatcher.ts:614–652 with section lengths, profile, effective eager/deferred counts and schema bytes. Pair with first-response usage at A/message-transform/assistant-message.transformer.ts:400–423. | 0 | 0 | Low. Metadata only. Do not persist prompts, paths, emails, names or schemas. |

Record input_tokens, cache_creation_input_tokens and cache_read_input_tokens separately and sum once for the first API response. Deduplicate stream updates and exclude later calls in the turn. Distinguish host-marked counts from actual SDK placement. Compare matched parent/child and preset/enhanced runs with the same task. Mark unavailable fields unknown.

### Measure first

| Rank | Change and files | First-call saving | Weighted/session | Risk and scope |
|---:|---|---:|---:|---|
| 1 | Shorten the core mappings in S/tool-guidance.render.ts:96–126 and ptah-core-prompt.ts:27–48 only after the handshake change below. | ~600 | 18,690 | Medium. Measure substitution adherence in Claude, Codex and VS Code. |
| 2 | Offer explicit opt-in to omit STE for internal-only children using the style owners below. | ~625 | 19,469 | Medium. o200k upper bound with active STE. Preserve explicit style choices and adopted user-facing tabs. |
| 3 | Shorten agent_spawn field prose and move repeated lane examples into .claude/skills/agent-lanes/SKILL.md and out of M/tool-description.builder.ts:811–968 and core:76–88,103–110. | 500 | 15,575 | Medium. Retain permission and completion semantics. Check spawn accuracy across hosts. |
| 4 | Set skillListingMaxDescChars to 90 in both Q:502,550. Keep trigger words first. | 318 | 9,906 | Medium. o200k falls from 1,194 to 876. Benchmark trigger accuracy. |
| 5 | Trim .claude/agents/*.md:3 to 90 chars. Preserve deny lists. | 164 | 5,109 | Medium. o200k description estimate. Check agent selection. |
| 6 | Condense ptah-ui-hint.ts:12–17 plus core:89–102,111–118. Keep a short AskUserQuestion rule and link display examples. | 200 | 6,230 | Low–medium. Only for UI-enabled sessions. |
| 7 | Shorten repeated tool lookup and reporting text in C/session-child-contract.ts:39–57 for children with core present. | 150 | 4,673 | Medium. Preserve fallback, branch and approval constraints. |
| 8 | Limit memory to three subjects and two corpora in A/helpers/memory-prompt-injector.ts:85–86. | 135 | 4,205 | Medium. Sample lengths only. Retain memory search. |
| 9 | Measure context_enrich_file, get_symbol_index, relevance_rank_files and session_handoff_ack before changing M/protocol-dispatcher.ts:713–745. | ~1,000 ceiling | 31,150 ceiling | High. ~1,044 gross less names, before tool search, fallback and reloads. Keep current eagerness pending evidence. |
| 10 | Pilot a 100-token smaller guidance budget in G/prompt-designer/prompt-designer.types.ts:174–180 and generation-prompts.ts:31–70. | 0–100 | 0–3,115 | High. Check rendered size and retained rules across SDK and CLI before any default change. |
| 11 | For Claude sessions already receiving core, send a short handshake in M/server-instructions.ts and M/protocol-dispatcher.ts:561. | 90 | 2,804 | Medium. Preserve full guidance for other hosts. |
| 12 | Evaluate existing enhanced full prompt for eligible sessions at Q:1549 and A/prompt-harness/ptah-full-prompt.ts. | ~2,600 | 80,990 | High. Zero if already active. Compare safety and instruction following. |
| 13 | For restricted read-only profiles, omit Edit and Write from sessionTools in Q:1812,2094. | ~480 | 14,952 | High outside read-only work. Prose and schema estimate. Do not remove protected tools globally. |
| 14 | Leave SDK email privacy and attribution intact. Avoid any future duplicate in Q:402–445. | 0 | 0 | External. No safe host-side saving identified. |

**Handshake prerequisite (1, 3, 11).** M/server-instructions.ts:127–141 parses three Markdown columns. First derive the same capped 512-character handshake directly from S/tool-substitutions.ts:88 TOOL_SUBSTITUTIONS. Preserve identical output for Codex, VS Code and external clients. Check ptah-core-prompt.spec.ts:29, tool-guidance-drift.spec.ts:72, mcp-mandate-manifest.spec.ts:55 and server-instructions.spec.ts:137–246 before changing the table or associated guidance.

**Style ownership (2).** Resolve the opt-in at R/chat-session.service.ts:2014–2017,2048 and resume :4073–4074. R/child-chat-session-host.adapter.ts:124 supports adopted tabs. CLI lanes resolve separately at L/ptah-cli/helpers/ptah-cli-spawn-options.service.ts:247,452. Leave lanes unchanged. Handle both preset body (Q:433–436) and flag (Q:510–552,2078–2093) plus enhanced full prompt (Q:1556–1598). Q:486–488 intentionally preserves user/project .claude/settings*.json when the flag is absent. Require a verified session-local override for that fallback or retain the style and count zero savings. Never rewrite user settings.

**Eager tools (9).** TASK_2026_2299 at M/protocol-dispatcher.ts:722–726 observed ToolSearch overhead driving an agent to rg. Compare first-use frequency, lookup round trips, fallback to shell/full reads, latency and cache hits against current behavior. Check core:48 and S/tool-substitutions.ts:308,353,375. markEagerTools (:805–826) has no successor flag. Keep the list byte-stable per profile, including handoff acknowledgement, per M/effective-tool-list.ts:125–126, eager-tool-definitions.budget.spec.ts:21,82 and protocol-dispatcher.spec.ts:1660.

**Guidance ownership (10).** G/enhanced-prompts/enhanced-prompts.service.ts:967–982 returns the enabled SDK prompt. getProjectGuidanceContent (:1020–1041) extracts CLI guidance with a 64 KiB cap. buildCombinedPrompt (:1672) joins sections. Generation defaults are 1,800 tokens total and 400 per section. All four sections already face truncation (G/prompt-designer/response-parser.ts:238). Preserve Angular 22 zoneless signals, Nx boundaries, Electron and cli-engine DI wiring, Zod and Logger rules. Little overlaps CLAUDE.md.

## Open questions

- Which measured calls had the preset, enhanced route, enabled search, IDE capabilities, active STE and the full guidance artifact?
- How much of the residual remains after matching first-response usage to host section lengths and SDK-visible attachments?
- Which deferred candidates stay unused, and how often does discovery fail or lead to shell fallback?

## Revision log

All eight findings from research-review.md were fixed.

1. **Fixed** STE ownership, settings fallback and internal-only opt-in.
2. **Fixed** SDK versus CLI guidance readers, generation budgets and risk to repository rules.
3. **Fixed** proxy scope through workspace capability settings and caller policy.
4. **Fixed** deferral moved to measurement with TASK_2026_2299 and byte stability.
5. **Fixed** full tool assembly range and Electron IDE binding.
6. **Fixed** direct shared-row handshake prerequisite and cross-host checks.
7. **Fixed** reproduced o200k counts, revised savings and quantified remaining uncertainty.
8. **Fixed** style guard, flag builder, gateway wrapper and agent spawn citation ranges.
