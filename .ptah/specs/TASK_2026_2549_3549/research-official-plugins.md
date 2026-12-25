# Pi packages and coding-agent access · 21 December 2026

Yes. Two community Pi extensions can ask Codex App Server to do work. Ptah already has a Codex lane.  
No official Pi–Codex plugin was found. OpenAI’s plugin is for Claude Code.  
Pi’s Codex login gives Pi a model. It does not start Codex.  
OpenAI documents plan access for local open-source apps, with different rules for different login paths.  
Pi’s maintainers publish an experimental Claude Code extension on GitHub.  
Google lists Pi for its Ultra pilot. That listing does not cover Ptah.  
For Ptah, keep the Codex lane and use provider keys for Pi inference.

## 5. What you can install in Pi

**OFFICIAL · Pi maintainers.** [Pi’s directory](https://pi.dev/packages) says “Extensions, skills, prompt templates and themes for Pi, published to npm.” See `pi-coding-agent/docs/packages.md:3-12,65-78`. A package can declare resources under `pi` or use standard directories. The npm keyword `pi-package` enables discovery. `pi install` also accepts Git and local paths. Gallery inclusion alone says nothing about endorsement.

[Official only](https://pi.dev/packages?official=1) returned “Official packages 2 packages” and “Official: made by Earendil”. Both list mitsuhiko as author. Neither connects a coding agent.

| OFFICIAL Pi package | npm latest and UTC date | Licence | Purpose | Ptah Pi today |
| --- | --- | --- | --- | --- |
| [@earendil-works/pi-voice](https://pi.dev/packages/@earendil-works/pi-voice) | [0.2.0 · 2026-10-16](https://registry.npmjs.org/@earendil-works/pi-voice) | MIT | “Local speech-to-text” | No |
| [@earendil-works/pi-radius](https://pi.dev/packages/@earendil-works/pi-radius) | [0.1.19 · 2026-10-01](https://registry.npmjs.org/@earendil-works/pi-radius) | Not found, gallery says “unknown”, npm omits it | “Radius provider, web search, and API access” | No |

**OFFICIAL · Pi maintainers, Git distribution.** [earendil-works/pi-claude-code](https://github.com/earendil-works/pi-claude-code) documents `pi install https://github.com/earendil-works/pi-claude-code`. Its [manifest](https://github.com/earendil-works/pi-claude-code/blob/main/package.json) declares `@earendil-works/pi-claude-code` 0.1.0, MIT. [Tagged release](https://api.github.com/repos/earendil-works/pi-claude-code/releases) not found. [Latest commit](https://github.com/earendil-works/pi-claude-code/commit/d5b5e04c314d3452d357174d16d10dda34daa2d2) 2026-11-05. [Scoped directory entry](https://pi.dev/packages/@earendil-works/pi-claude-code) and [npm record](https://registry.npmjs.org/@earendil-works/pi-claude-code) returned 404. Use the Git identity to distinguish it from the unrelated [unscoped TUI](https://pi.dev/packages/pi-claude-code) described as “Claude Code-style TUI”. No support in Ptah today. See §3.

**COMMUNITY · all 12 rows.** Package names link to the gallery descriptions. Version links give the npm registry records used for `dist-tags.latest`, `time[version]`, licence and maintainers. The publisher column uses gallery author and npm maintainer, including releases uploaded by GitHub Actions. These are publisher claims about behavior. No package was run.

| COMMUNITY package | Publisher | Latest · UTC date | Licence | What it does | Ptah Pi today and fit |
| --- | --- | --- | --- | --- | --- |
| [@thoth-agents/pi-askcodex](https://pi.dev/packages/@thoth-agents/pi-askcodex) | eremesng | [4.0.0 · 2026-12-13](https://registry.npmjs.org/@thoth-agents/pi-askcodex) | MIT | “codex app-server --stdio” powers `codex__ask`. Codex owns tools and sandbox alongside Pi’s current provider. | No. Use existing lane |
| [codex-plugin-pi](https://pi.dev/packages/codex-plugin-pi) | imblanker | [0.2.1 · 2026-08-21](https://registry.npmjs.org/codex-plugin-pi) | Apache-2.0 | “wraps the Codex app server” via local `codex` for review and delegation. Uses Codex login or key. Port of OpenAI’s Claude Code plugin. | No. Use existing lane |
| [pi-codex-app-server](https://pi.dev/packages/pi-codex-app-server) | kohnoselami | [0.1.2 · 2026-10-14](https://registry.npmjs.org/pi-codex-app-server) | Apache-2.0 | “calls Pi on the other” side of Codex JSON-RPC. Codex-compatible clients drive Pi, which runs the tools. | No. Different server role |
| [pi-codex-project-history](https://pi.dev/packages/pi-codex-project-history) | merteraslan | [0.1.1 · 2026-12-10](https://registry.npmjs.org/pi-codex-project-history) | MIT | “queries the local Codex App Server” for saved chats, commands and files. Read-only history, no delegation. | No. Separate history permission |
| [@cortexkit/pi-openai-auth](https://pi.dev/packages/@cortexkit/pi-openai-auth) | ismeth | [1.29.3 · 2026-12-20](https://registry.npmjs.org/@cortexkit/pi-openai-auth) | MIT | “overrides Pi's built-in `openai-codex` provider” for Plus/Pro accounts and routing. Model access only. | No. Hold for terms |
| [pi-claude-bridge](https://pi.dev/packages/pi-claude-bridge) | elidickinson | [0.13.3 · 2026-12-09](https://registry.npmjs.org/pi-claude-bridge) | MIT | “through the official Agent SDK” as a Claude subscription provider. The publisher’s permission opinion is not Anthropic policy. | No. Hold for terms |
| [@gotgenes/pi-anthropic-auth](https://pi.dev/packages/@gotgenes/pi-anthropic-auth) | gotgenes | [3.9.0 · 2026-12-11](https://registry.npmjs.org/@gotgenes/pi-anthropic-auth) | MIT | “Claude Pro/Max OAuth” compatibility for Pi’s Anthropic provider. Direct subscription path. | No. Exclude direct OAuth |
| [@skdev-ai/pi-gemini-cli-provider](https://pi.dev/packages/@skdev-ai/pi-gemini-cli-provider) | skdev-ai | [0.1.2 · 2026-03-31](https://registry.npmjs.org/@skdev-ai/pi-gemini-cli-provider) | MIT | “via the A2A” Gemini CLI server with MCP tools and existing Google AI Pro login. Targets GSD-2. | No. Verify compatibility and terms |
| [pi-agy-acp](https://pi.dev/packages/pi-agy-acp) | fdkevin | [0.2.10 · 2026-12-10](https://registry.npmjs.org/pi-agy-acp) | MIT | Uses “official, locally installed agy CLI” signed into Google through ACP. Pi executes tool calls. Lists Pi 1.5.x. | No. Review proxy rule and version |
| [pi-acp-provider](https://pi.dev/packages/pi-acp-provider) | r-dson | [2.1.2 · 2026-12-18](https://registry.npmjs.org/pi-acp-provider) | MIT | Runs an “ACP agent as a Pi model” over stdio, offers tools via MCP. Requires a compatible agent or adapter. | No. Prefer host lanes |
| [pi-subagents](https://pi.dev/packages/pi-subagents) | nicopreme | [0.91.0 · 2026-12-20](https://registry.npmjs.org/pi-subagents) | MIT | “focused child Pi session” delegation and workflows. No Codex login supplied. | No. Prefer host lanes |
| [pi-mcp-adapter](https://pi.dev/packages/pi-mcp-adapter) | nicopreme | [7.0.1 · 2026-11-04](https://registry.npmjs.org/pi-mcp-adapter) | MIT | “Use MCP servers with Pi” for tools. No App Server translation documented. | No. Outside native tool plan |

**Why every package says no.** `apps/ptah-electron/src/di/pi/pi-worker.ts:329-343,545` disables external discovery and supplies host factories. `decisions.md:19-21` requires a sandbox before extension support and a later allowlist. Installing in standalone Pi would not change Ptah. Fit notes are recommendations.

**Search coverage.** Searched [codex](https://pi.dev/packages?q=codex), [app server](https://pi.dev/packages?q=app+server), [openai](https://pi.dev/packages?q=openai), [claude](https://pi.dev/packages?q=claude), [anthropic](https://pi.dev/packages?q=anthropic), [gemini](https://pi.dev/packages?q=gemini), [google](https://pi.dev/packages?q=google), [antigravity](https://pi.dev/packages?q=antigravity), [acp](https://pi.dev/packages?q=acp), [subagent](https://pi.dev/packages?q=subagent), plus narrower queries and direct listings. This is a selection. Also checked [Earendil repositories](https://api.github.com/orgs/earendil-works/repos?per_page=100), [npm scope results](https://registry.npmjs.org/-/v1/search?text=%40earendil-works%2F&size=250), vendor GitHub searches and installed docs, examples and dist. No vendor-published Pi plugin for these three providers found there.

**OFFICIAL · Pi SDK packages.** Local paths starting with `pi-` below are relative to `node_modules/@earendil-works/`. Root `package.json:92-94` pins AI, coding agent and MCP. All eight installed siblings report 1.10.0 in their respective `package.json:3`.

- `pi-ai` implements providers and `pi-agent-core` runs the tool loop (each `README.md:1-5`). `pi-coding-agent` hosts them. Its `docs/extensions.md:3352,3387` lists Claude rules loading and a subagent example. `examples/extensions/subagent/index.ts:1-6` launches a separate Pi process per child.
- `pi-mcp/README.md:1-5` and `pi-coding-agent/docs/mcp.md:1-7` describe an MCP client over stdio or HTTP. Separate official ACP or subagent packages not found in the above scope search or at [pi-acp](https://registry.npmjs.org/@earendil-works/pi-acp) and [pi-subagents](https://registry.npmjs.org/@earendil-works/pi-subagents) (404). The remaining installed packages cover code execution, schemas, telemetry and UI (respectively `pi-codemode`, `pi-schema`, `pi-telemetry`, `pi-tui`, each `README.md:1-5`).

## 1. Codex and the direction of control

- **OFFICIAL · OpenAI.** [App Server](https://developers.openai.com/codex/app-server) exposes “authentication, conversation history, approvals, and streamed agent events”. Codex runs the [agent loop](https://openai.com/index/unlocking-the-codex-harness/) coordinating “the user, the model, and the tools”. Pi → Codex is possible through either of the first two community packages. The reverse adapter speaks the protocol to Codex clients while Pi runs the loop. An official integration in either direction was **not found** in §5’s searches.
- **OFFICIAL · OpenAI.** [codex-plugin-cc](https://github.com/openai/codex-plugin-cc) says “Use Codex from inside Claude Code for code reviews or to delegate tasks to Codex.” It wraps the local App Server and uses Claude Code’s `/plugin install`. Native Pi support not found in its README or Pi’s package docs. The Pi port is community work. [OpenAI’s MCP migration notice](https://developers.openai.com/codex/guides/agents-sdk) says “The `codex mcp-server` command and the standalone `codex-mcp-server` binary have been removed.” App Server speaks its own JSON-RPC protocol. The notice also calls the command experimental.
- **OFFICIAL · Pi maintainers.** `pi-coding-agent/docs/subscriptions.md:45-52` distinguishes `openai-codex` (ChatGPT Codex limits) from `openai` plan sign-in (API models). The former streams model responses from ChatGPT’s backend, leaving tools and the loop with Pi. See `pi-ai/dist/providers/openai-codex.js:8-19` and `pi-ai/dist/api/openai-codex-responses.js:476-480`. The latter registers a client dynamically (`pi-ai/dist/auth/oauth/openai-chatgpt.js:12,206,235`).
- **OFFICIAL · Pi and OpenAI.** An OpenAI key selects the developer API at `api.openai.com/v1` (`pi-coding-agent/docs/providers.md:35-40`, `pi-ai/dist/providers/openai.js:9-27`). OpenAI describes [“usage-based access”](https://developers.openai.com/codex/auth). A key used by Pi leaves Pi in control. A key used by Codex can fund a Codex turn.

## 2. OpenAI plan terms

**OFFICIAL · OpenAI.** The following adds evidence to `provider-policy.md:13-30`. A statement specifically dated **after 19 December** was not found in searches of OpenAI developer docs, Help Center, changelog and public statements for 20–21 December. These are current pages, not a claim that the policy changed this weekend.

- **Existing App Server authentication.** [Auth endpoints](https://learn.chatgpt.com/docs/app-server#auth-endpoints) says “If you’ve built a local or open-source application using Codex app-server authentication, you can continue using it” and excludes “commercial or hosted services”. It recommends migrating to Sign in with ChatGPT.
- **Open-source plan flow.** [Quickstart](https://developers.openai.com/siwc/quickstart) says “ChatGPT plan usage is available to all open-source partners and selected private clients.” The [cookbook](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt) clarifies “Identity-only integration is currently offered to a select group of commercial partners.” This explains the narrower [client-ID page](https://developers.openai.com/siwc/request-client-id) mentioning “a select group of commercial partners”.
- [Open-source guide](https://developers.openai.com/siwc/token-sharing-open-source) covers “open-source and locally hosted apps” and points paid or remotely hosted apps to an interest form. It requires user authorization and a stable host ID. [Preview limits](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) cover “`https://api.openai.com/v1`, both directly and through Codex app-server”. [App Server setup](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) specifies a “Responses API” provider.
- **Direct Pi Codex login.** Express coverage of Pi’s direct ChatGPT backend route was **not found** in those sources or the [Codex plan help page](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan). Keep that question separate. For keys, [Services Agreement §2.2](https://openai.com/policies/services-agreement/) includes “the right to use OpenAI’s API to integrate the Services into Customer Applications”.

## 3. Claude

**OFFICIAL · Pi maintainers.** Correct the blanket reading of `provider-policy.md:8,45`. Standalone Pi’s subscription table omits Claude (`pi-coding-agent/docs/subscriptions.md:28-43`), yet `pi-ai/README.md:1884`, `pi-ai/dist/providers/anthropic.js:69-72` and `pi-ai/dist/auth/oauth/anthropic.js:232-233` expose Pro/Max OAuth. Keys are documented at `pi-coding-agent/docs/providers.md:35,71-73`. Separately, [Earendil’s experimental extension](https://github.com/earendil-works/pi-claude-code) runs signed-in `claude -p` for inference. “Pi still handles conversation history, approvals, compaction, and tool execution.” This is Pi-published. Anthropic endorsement of this extension was not found.

**OFFICIAL · Anthropic.** [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) says “Anthropic does not permit third-party developers to offer Claude.ai login into their own applications” or “to route requests through Free, Pro, Max, or Ultra plan credentials”. It separately describes users signing into the unmodified Claude Code binary. Product hosts must meet commercial terms, preserve auth options and leave authentication and billing to each user. It also bars intermediating credentials. No specific ruling on Earendil’s relay found there.

[Agent SDK guidance](https://platform.claude.com/docs/en/agent-sdk/overview) says “Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products”. Use a Console key or supported cloud. [October billing update](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) says “the Claude Agent SDK and `claude -p` still draw from your subscription limits” when signed into a plan. Billing and permission to offer login are separate questions.

## 4. Gemini

**OFFICIAL · Pi maintainers.** Gemini key and Vertex Cloud key or Application Default Credentials are built in (`pi-coding-agent/docs/providers.md:40,229-240`, `pi-ai/dist/providers/google.js:7-12`). Gemini CLI and Antigravity built-ins were removed (`pi-coding-agent/CHANGELOG.md:2899,2949`). Pi added `/login google-ai-ultra` (`CHANGELOG.md:58,64`, `docs/subscriptions.md:60-75` in that package). `pi-coding-agent/README.md:97-99`, `dist/core/model-runtime.js:91` and `pi-ai/README.md:1927` explain that Pi’s OAuth client is Pi-only. An embedding app needs its own approved client.

**OFFICIAL · Google.**

- [Ultra pilot](https://ai.google.dev/gemini-api/docs/google-ai-plan-in-other-apps#faq-unlisted-apps) lists Pi by Earendil for eligible personal accounts. Ptah was not listed. “Using unlisted apps, unofficial plugins, or proxies violates our Terms of Service”. The pilot applies unpaid-service data terms. A new client ID alone does not establish pilot eligibility.
- [Gemini CLI terms](https://geminicli.com/docs/resources/tos-privacy/) say “Directly accessing the services powering Gemini CLI” with third-party software “is a violation of applicable terms and policies”.
- [Antigravity FAQ](https://antigravity.google/docs/faq/) says “you may not use Antigravity entitlements or credentials” directly in third-party tools and prohibits a raw model proxy. “Running the unmodified Antigravity harness through its supported interfaces is permitted”, including ACP or subagent use. No package-specific clearance found.
- [Gemini API terms](https://ai.google.dev/gemini-api/terms#use-restrictions) specify “professional or business purposes, not for consumer use” and paid services for clients made available in the EEA, Switzerland or UK. Review deployment and regional restrictions before rollout.

## 6. Ptah routes in this worktree

Static assessment of the Electron Pi chat, as distinct from the standalone Pi CLI adapter (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts:6-17`). Terms entries summarize the cited sources above, without a legal determination. Work estimates are recommendations. `P/` means `apps/ptah-electron/src/di/pi/`. `L/` means `libs/backend/cli-agent-runtime/src/lib/cli-agents/`.

| Route | Technically possible | Terms status | Exists in Ptah Pi today | Smallest work |
| --- | --- | --- | --- | --- |
| Codex App Server lane | Yes, separate Codex turn | §2 existing local/open-source route with exclusions | Yes in code, subject to lane availability and policy. `P/pi-tools.ts:263-266`, `P/pi-gate.ts:30,119-135`, `L/agent-process-manager.service.ts:523-550`, `apps/ptah-electron/src/di/codex-lane-composition.ts:408`, `L/cli-adapters/codex/codex-app-server-lane.adapter.ts:265-268,1194-1203` | Reuse the approved codex lane. No extension needed. |
| Pi openai-codex login | Yes in Pi | §2 direct endpoint coverage not found | No. `P/pi-connection.ts:42-47`, `P/pi-protocol.ts:187` | Hold. If cleared, add host OAuth, refresh, account binding and Codex Responses transport. |
| OpenAI key | Yes | §2 developer API agreement | No native OpenAI selection. `P/pi-connection.ts:42-47,372-379` limits the compatible route to the local selection | Add a fixed OpenAI key source, consent, pricing and validated requests. Reuse supported completions where compatible or add Responses. |
| Claude subscription | OAuth code or CLI bridge exists | §3 direct login restricted, binary conditions separate | No. `P/pi-connection.ts:42-47,116-119`, `decisions.md:16` | Keep excluded. Assess any unmodified CLI lane separately. |
| Anthropic key | Yes | §3 recommended developer route | Yes. `P/pi-connection.ts:116-119,372-374,698-703` | Use existing key and consent path. |
| Gemini key | Yes | §4 API restrictions apply | No. `P/pi-connection.ts:42`, `P/pi-protocol.ts:187` | Add Google key source, consent, Gemini request and stream handling, usage and pricing. |
| Gemini login | Ultra in approved apps | §4 Pi listed, Ptah not found. CLI tokens restricted | No. `P/pi-connection.ts:42`, `P/pi-protocol.ts:187` | Seek Google inclusion and a separate client first. Then add host OAuth and Gemini transport. |

Ptah’s own Codex chat also starts native turns (`libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.ts:246-249`). Preserve selected-key consent and lane approval rules (`decisions.md:15-23,31-34`). This was a read-only review of sources. No login, install, live test or package execution.
