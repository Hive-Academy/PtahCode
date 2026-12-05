# Main chat provider inventory

> Superseded runtime count: this first lane report incorrectly says there are two main-chat runtime families. The verified router has three: `claude-sdk`, `codex-app-server`, and `provider-session`. Use `main-chat-inventory-correction.md` for the runtime map; preserve this report as the original probe output.

## Scope and conclusion

The product has two distinct main-chat runtime families: Codex (its native app-server runtime) and ACP-backed agents (including Claude and Antigravity, plus other ACP profiles). “Claude” can mean Claude Code/ACP or the separate Anthropic API provider; the picker/runtime path determines which one is active. Provider cards and CLI subtask agents are not all main-chat runtimes.

The common delivery gap to investigate is the first-turn MCP catalog: the audited call paths show configuration and prompt construction, but do not establish an awaited, usable `tools/list` result before submitting the first user turn across all families. Treat actual visibility/timing in provider SDKs as unknown unless the host code explicitly proves it. A narrow common host contract should provide a fully resolved instruction bundle and a readiness-gated set of host tools at session creation, independent of provider-specific prompt/MCP wiring.

## Picker and runtime families

- The getting-started docs describe Claude Code and Codex as main connections; other providers are configured as provider/model connections. See `apps/ptah-docs/src/content/docs/getting-started/first-launch.md:10` and `apps/ptah-docs/src/content/docs/getting-started/signing-in.md:23-26`.
- ACP runtime explicitly carries request instructions into `openAcpProviderSession`; ACP session setup injects them through profile metadata when supported, otherwise prefixes the first prompt. `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts:12-13,148`; `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:19-23,1314-1319,1502-1506`.
- Antigravity advertises a system-prompt append hook; tests assert `session/new` metadata delivery. Profiles without the hook fall back to prompt prefix. `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts:565-610`; restore behavior is separately restricted at `657-661`.
- ACP is a family, not synonymous with Antigravity: the runtime takes a profile, and ACP live/runtime tests cover other agents (for example the Grok fixtures). ACP profile behavior is therefore provider-specific.
- Codex has a separate runtime and prompt fields (`systemPrompt`, `developerPrompt`, `baseInstructions`, `developerInstructions`), evidenced by `libs/backend/codex-runtime/src/lib/codex-runtime.types.ts:90` and `libs/backend/codex-runtime/src/lib/codex-runtime.spec.ts:3083-3114`. Resume tests verify current instructions are sent: `3123-3145`.
- Other supported API/model providers (Anthropic API, OpenAI-compatible, OpenRouter, Ollama/LM Studio, etc.) should not be presumed to use the Codex or ACP main-chat runtime. Their existence as connection/model choices is documented at `apps/ptah-docs/src/content/docs/getting-started/index.mdx:31-32`; the inspected evidence does not prove those adapters implement first-class main chat with this host-instruction/MCP contract. Mark their exact main-chat path and instruction delivery **unknown**, pending router/adapter tracing.

## Instruction sources and MCP

Ptah’s documented managed MCP setup writes its server entry to workspace agent configuration; Claude uses `.mcp.json`, Codex `.codex/config.toml` (trusted project, otherwise home), and Antigravity `.agents/mcp_config.json` plus user config. `apps/ptah-docs/src/content/docs/mcp-and-skills/external-callers.md:28-33`. That proves configuration delivery, not that the provider has connected or fetched a usable catalog before turn one.

ACP instructions have an explicit runtime path, including fallback prompt-prefix delivery when the profile has no metadata hook (`acp-session-runtime.ts:1314-1319,1502-1506`). Antigravity’s metadata hook is tested (`acp-provider-session-runtime.spec.ts:566-610`). ACP fixture traces show MCP initialization events and a prompt sent shortly after an initialized event for one observed Grok session, but fixtures are provider-specific evidence, not a general readiness guarantee (`libs/backend/acp-runtime/src/lib/__fixtures__/grok-p1-ptah-mcp-search-use-tool.ndjson:24-30`).

Codex prompt fields and resume behavior are evidenced by its runtime tests, but these findings do not establish project guidance discovery or a catalog barrier at first turn. The project guidance question must distinguish explicit host-injected text from provider-native filesystem discovery (for example, agent instruction files): merely configuring MCP or setting a working directory does not prove guidance was loaded.

## First-turn catalog status

| Family | First-turn instructions | MCP delivery evidence | Wait for usable catalog? |
|---|---|---|---|
| Codex | Dedicated system/developer prompt fields; resume sends current instructions (`codex-runtime.spec.ts:3083-3114,3123-3145`) | Managed config path documented (`external-callers.md:31`) | **Not proven** by inspected evidence; runtime-side discovery/readiness remains unknown. |
| ACP / Antigravity | Profile metadata hook or prompt prefix; Antigravity hook tested (`acp-provider-session-runtime.spec.ts:566-610`; `acp-session-runtime.ts:1502-1506`) | Managed config documented (`external-callers.md:32`); ACP can expose MCP through the agent | **Not proven as a cross-profile host barrier**. One fixture records initialization before prompt (`grok-p1...ndjson:24-30`); does not establish universal behavior or Antigravity catalog usability. |
| Claude Code / ACP | ACP rules above when launched through ACP; exact picker-to-profile route should be verified | `.mcp.json` documented (`external-callers.md:29`) | **Unknown** beyond ACP code; provider-native connection timing is not a host guarantee. |
| API/model providers | Exact active main-chat adapter and instruction path not established in this inventory | No universal MCP wiring established | **Unknown**. |

“Not proven” means no inspected host code/test establishes the required awaited usable catalog before initial turn; it does not claim the provider runtime never loads tools. `tools/list` catalog readiness and the provider’s internal discovery are distinct facts.

## Narrowest common host contract

Add a provider-neutral `MainChatSessionContext` at the host/runtime boundary with:

1. `instructions`: resolved Ptah-first lane policy plus applicable project guidance, explicitly ordered and delivered as the provider’s highest-priority supported instruction channel (with a documented fallback when a provider has no such channel).
2. `tools`: a validated catalog snapshot and a `ready` result; do not submit turn one until either a usable catalog is ready or a typed unavailable/timeout result is explicitly handled.
3. `workspace`: canonical workspace identity/root for project guidance and MCP scoping.
4. Provenance/readiness metadata sufficient to distinguish “configured” from “connected and catalogued.”

Adapters remain responsible for translating this contract into Codex prompts, ACP metadata/prompt prefixes, or other provider APIs. Keep the contract small: it need not standardize provider tool-call protocols, only instruction bundle, workspace scope, and pre-turn readiness outcome. This closes the common host guarantee without assuming provider runtime behavior.
