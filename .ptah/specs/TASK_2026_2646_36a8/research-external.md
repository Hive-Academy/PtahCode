# External research: visual agent reports (TASK_2026_2646)

Retrieved 2026-12-28. "(search summary)" means the claim comes from a search digest of the linked page, which was not read directly. "(unverified)" means it could not be confirmed. "Inference" is this report's own reading. Fetched pages were read through a summarising fetch tool, so check exact wording before quoting it.

## 1. How other systems emit UI

| Product | Contract | Fallback | Streaming | Data provenance rule | Accessibility |
| --- | --- | --- | --- | --- | --- |
| MCP Apps (SEP-1865) | Tool points to `ui://` HTML, sandboxed iframe, JSON-RPC over postMessage | Tools MUST still return meaningful `content` | Partial tool input, best-effort JSON | `content` for model, `structuredContent` for UI, not added to model context | None found in spec |
| OpenAI Apps SDK | MCP Apps plus optional `window.openai` | Inherits MCP `content` (inference) | Not examined | `structuredContent` seen by model and widget; `_meta` widget only | WCAG AA contrast, alt text, text resize |
| A2UI v1.0 | Declarative JSON against a component catalog | Placeholders for missing references; invalid payload reported back to agent | Stream of JSON messages, progressive render | Structure separate from data model; no tool-only rule found | `label`, `description`, `live`, `hidden` |
| Vercel AI SDK UI | Developer components bound to tool calls | `output-error` state; example renders nothing for other states | Tool part states | Component props are the tool output | Developer's job |
| AG-UI / CopilotKit | Event protocol; static, declarative or open-ended UI | Not found | Typed JSON events | Not found | Not found |
| Thesys C1 / OpenUI | Model writes a UI DSL; client components | Not found | Progressive | Not found | Not found |
| Adaptive Cards | Declarative JSON, versioned | Unknown elements dropped; per-element `fallback`/`requires`; `fallbackText` | Not found | Not found | `speak`, input labels |
| Slack Block Kit | JSON blocks, 50 per message | Top-level `text` | Not examined | Not found | Screen readers read `text`, not blocks |
| Claude inline visuals | Model-written HTML in the reply | Not documented | Not documented | None stated | None stated |
| Claude Code artifacts | Self-contained HTML page under strict CSP | Local HTML file if publishing unavailable | Republish in place | Session data or viewer's own connectors | Not stated on the page |

### Claude
- Inline visuals (beta, announced March 2026) are temporary, appear in the reply, and Claude decides when to create one; artifacts are persistent and in a side panel. [claude.com/blog/claude-builds-visuals](https://claude.com/blog/claude-builds-visuals)
- They are built with HTML, can be saved as .svg/.html or as an artifact, and do not render on iOS or Android. [Help center](https://support.claude.com/en/articles/13979539-custom-visuals-in-chat-and-cowork)
- Artifacts: strict CSP, scripts only from listed CDNs, `fetch`/XHR/WebSocket to your API fails, 23 MiB cap, HTML costs more tokens than terminal text. Connector-backed pages should carry a fallback message in each live section. Off by default in the Agent SDK. [code.claude.com/docs/en/artifacts](https://code.claude.com/docs/en/artifacts)

### MCP Apps
- "Servers SHOULD provide text-only fallback behavior for all UI-enabled tools"; "Tools MUST return meaningful content array even when UI is available". [Spec 2026-01-26](https://raw.githubusercontent.com/modelcontextprotocol/ext-apps/main/specification/2026-01-26/apps.mdx)
- Views "MUST NOT rely on partial arguments for critical operations"; hosts MUST build CSP from declared domains and MUST NOT allow undeclared ones. Same spec.
- Security layers: iframe sandbox, predeclared templates, auditable JSON-RPC, user consent. Client support listed: Claude, Goose, VS Code Insiders, ChatGPT. [MCP blog, 2026-01-26](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/)
- `@mcp-ui/client` is a host-side implementation. [Overview](https://modelcontextprotocol.io/extensions/apps/overview)

### OpenAI
- Inline cards: at most two actions, "No deep navigation or multiple views within a card", avoid internal scrolling; use visual modes only when they improve the workflow. [UI guidelines](https://developers.openai.com/apps-sdk/concepts/ui-guidelines.md)
- `structuredContent` versus `_meta` visibility (search summary). [Apps SDK reference](https://developers.openai.com/apps-sdk/reference)
- Canvas is a side workspace for editing writing and code, with sandboxed React/HTML preview (search summary). Its current status is (unverified): a third-party article says it was replaced by inline blocks in 2026. [Help center](https://help.openai.com/en/articles/9930697)

### A2UI
- v1.0 is marked current (created 2026-06-08, updated 2026-12-15). Some repository text still calls v0.9.1 production (search summary). [Spec](https://a2ui.org/specification/v1.0-a2ui/)
- Prompt, generate, validate loop: invalid output returns `VALIDATION_FAILED` with `surfaceId`, `path` and a one-sentence `message`. Same spec.
- Renderers draw placeholders for missing references and buffer until `root` exists; nesting limits fail closed; `openUrl`-type functions run only on a user gesture. Same spec.
- Behaviour for an unknown component type: (unverified).

### Vercel, AG-UI, Thesys
- AI SDK UI renders components from tool parts (`input-available`, `output-available`, `output-error`). [Docs](https://ai-sdk.dev/docs/ai-sdk-ui/generative-user-interfaces)
- AI SDK RSC (`streamUI`) "is marked as experimental" and not recommended for production. [Migration guide](https://ai-sdk.dev/docs/ai-sdk-rsc/migrating-to-ui)
- AG-UI is the event transport and A2UI a UI spec used with it; CopilotKit and AG-UI docs label the three UI categories differently (search summary). [CopilotKit guide](https://dev.to/copilotkit/the-developers-guide-to-generative-ui-in-2026-1bh3), [AG-UI docs](https://docs.ag-ui.com/introduction.md)
- C1 returns a UI spec in its own DSL, rendered by a React SDK, with progressive rendering (search summary). [docs.thesys.dev](https://docs.thesys.dev/guides/how-c1-works)

### Adaptive Cards and Slack
- A renderer MUST ignore unknown element types and continue, MUST return `fallbackText` for a newer card version, and shows no actions when interactivity is unsupported. [Renderer spec, updated 2025-07-03](https://learn.microsoft.com/en-us/adaptive-cards/rendering-cards/implement-a-renderer)
- `requires` + `fallback` handle missing features (search summary). [TextBlock schema](https://learn.microsoft.com/adaptive-cards/schema-explorer/text-block)
- "Screen readers default to the top-level `text` field". [chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage)
- Block Kit now has plan (tasks with status), data visualization, alert and task card blocks. [Block Kit](https://docs.slack.dev/block-kit/)

### Coding agents and status tools
- Copilot: session status, live logs, commits link back to logs, draft PR description updated during work (search summary). [Session docs](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/track-copilot-sessions)
- Cursor cloud agents attach videos, screenshots and logs to PRs; embedding in PR descriptions is opt-in (search summary). [Capabilities](https://cursor.com/docs/cloud-agent/capabilities)
- Devin: PR states such as "CI failing", "Changes requested", "Ready to merge"; default PR description is one Summary section (search summary). [Devin Review](https://docs.devin.ai/work-with-devin/devin-review), [PR templates](https://docs.devin.ai/integrations/pr-templates)
- Linear health: On track, At risk, Off track, plus "no update" (search summary). [Docs](https://linear.app/docs/initiative-and-project-updates)
- Vercel states include QUEUED, BUILDING, READY, ERROR, CANCELED, BLOCKED (search summary). [CLI list](https://vercel.com/docs/cli/list)
- Windsurf was not examined.

## 2. Claude Code / Agent SDK output styles

Sources: [output-styles](https://code.claude.com/docs/en/output-styles) and [modifying-system-prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts) (undated, live docs).

- **File:** Markdown with YAML frontmatter, in `~/.claude/output-styles`, `.claude/output-styles` (every level from cwd to repo root, closest wins), the managed-settings directory, or a plugin's `output-styles/`.
- **Fields, all optional:** `name` (default: file name), `description`, `keep-coding-instructions` (default `false`), `force-for-plugin` (plugin styles only; overrides the user's `outputStyle`). Misspelled fields are silently ignored; unparseable YAML loads with no fields.
- **Built-ins:** Default, Proactive, Concise, Explanatory, Learning. The docs describe no way to add a built-in; a product can ship a file or plugin style (inference).
- **Effect:** the style's instructions are sent with every request. The SDK page lists "Output style instructions" among system reminders that Claude Code adds to the conversation, outside the system prompt.
- **What it replaces:** only the built-in software-engineering section (scoping changes, comments, verifying work), when `keep-coding-instructions` is not `true`. Tool guidance and safety stay. That section exists only in the full system prompt; on the shorter prompt the field has no effect. `CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT=0` forces the full prompt.
- **SDK activation:** `settings: { outputStyle: "Name" }` (not a top-level option). File styles load only when `settingSources` includes `'user'` or `'project'`. The name is case-sensitive in settings.
- **SDK prompt:** with no `systemPrompt` the SDK uses a minimal prompt; `{type:'preset', preset:'claude_code', append}` gives the full preset plus text.
- **Timing:** a switch applies from the next message (v2.1.251+). Edited style files need a restart in the terminal. A changed `append` on a resumed session is not seen until compaction.
- **Scope:** main conversation and forks only; other subagents use their own prompt.
- **Limits:** "nothing enforces it". No size limit is documented (unverified whether one exists). Style text adds input tokens.

## 3. Report and dashboard design

- **Result first:** present "the most important information ... first"; readers can stop early. [NN/g, 2018-02-11](https://www.nngroup.com/articles/inverted-pyramid/)
- **At-a-glance:** dashboards should use preattentive encodings; length and position beat area and angle (search summary). [NN/g](https://www.nngroup.com/articles/dashboards-preattentive/)
- **Bullet graph:** Few's replacement for gauges: a featured measure, comparative marker and qualitative ranges; use a dot, not a bar, when the scale does not start at zero (search summary of a third-party copy, rev. 2013). [Spec](https://www.telerik.com/docs/default-source/blogs-docs/bullet_graph_design_spec-pdf)
- **Sparkline:** "small, high resolution graphics embedded in a context of words, numbers, images" (search summary). [Tufte, 2004](https://www.edwardtufte.com/notebook/sparkline-theory-and-practice-edward-tufte/)
- **Color:** WCAG 2.2 SC 1.4.1 (Level A): "Color is not used as the only visual means of conveying information". Pair status color with text and icon. [W3C](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)
- **Charts:** need a two-part text alternative (short description plus the essential information, often a data table), preferably visible to all. [W3C WAI, 2026-04-08](https://www.w3.org/WAI/tutorials/images/complex/)
- **Tables:** `th`/`td`, `scope`, and usually a caption. [W3C WAI, 2023-02-16](https://www.w3.org/WAI/tutorials/tables/)
- **Honest comparisons:** no primary source was retrieved on KPI baselines. Showing period and baseline beside every delta is a recommendation by inference.

## 4. LLM reliability and token cost

- Small local models, 14 tasks: schema validity 78.6% to 92.9% unconstrained, 100% with constrained decoding; semantic errors persisted. [arXiv 2609.23742, 2026-09-20](https://arxiv.org/abs/2609.23742) (preprint; not frontier models).
- Animation specs versus free HTML/JS: specs had 25-48% fewer answer tokens, but with reasoning on, total output fell significantly only for the largest Claude model, and no model was significantly faster. HTML pages were valid after one repair in 95-100% of jobs; one small model produced valid specs in only 33%. A format learned in context can cost reliability. [arXiv 2610.32129, 2026-10-23](https://arxiv.org/abs/2610.32129) (single-author preprint; animation domain, not dashboards).
- OpenUI Lang reports 4,800 tokens versus 10,180 (json-render) and 9,948 (C1 JSON) over seven scenarios. Vendor benchmark, and it compares DSLs, not HTML. [README](https://raw.githubusercontent.com/thesysdev/openui/main/README.md)
- Claude structured outputs constrain the API's direct JSON response; refusal or token limit can still break it, and some values are not enforced. [Docs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs). A fenced block inside prose is not covered by this (inference), so client-side validation and fallback are still needed.
- No published invalid-output rate for frontier models emitting UI DSLs inside chat prose was found (searched once, extended).

## Local facts that bear on this (repository, read 2026-12-28)

- `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-ui-hint.ts`: the Electron hint sends "reports, dashboards or visual views" to a published HTML artifact and says "Blocks alone never suffice for reports"; `routeSurfaceRequest` injects the same per turn. It already has host-supplied refs (`$diff $tests $usage $agents $limits`).
- `libs/backend/output-styles/src/lib/built-in-output-styles.ts` lists only the SDK binary's styles (default, Explanatory, Learning, Proactive; no Concise). A Ptah-shipped style is not expressible as one of these entries.
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts`: styles activate by flag (`settings.outputStyle`) or, on proxy providers for user-tier files, by appending the body to the preset.

## Implications for Ptah

1. Resolve the direct conflict first: "Visual reports" says answer with dashboards, while the current hint and per-turn hook say blocks never suffice for reports. One rule must decide block versus HTML artifact.
2. Ship the style with `keep-coding-instructions: true`; otherwise coding guidance is dropped on the full prompt.
3. A Ptah "built-in" needs its own delivery (shipped body, file or plugin) on both the flag and inject paths; decide what non-Claude lanes such as Codex get.
4. Keep the style text short and concrete: when to use a block, when plain text, result first. It is advisory, not enforcement.
5. Define one fallback: unknown component is skipped, invalid block shows readable text. Do not show raw DSL (Adaptive Cards, MCP Apps, Slack pattern).
6. Validate on the client and return short, path-specific errors to the agent (A2UI pattern); test the dialect's validity rate per provider rather than assume it.
7. Extend host-supplied refs to PR/CI, tasks and phases, and visibly distinguish host data from model-typed values. None of the sources read states a tool-only value rule for model-authored blocks.
8. Status is always icon plus text plus color; every chart has a text summary and reachable data table; deltas name their baseline.
9. Keep decision cards to few choices (OpenAI: two actions per card), act only on user click, and have a text form of the choices.
10. Do not justify blocks on token savings alone; measure block versus HTML on real Ptah reports.

## Not examined / open

- Fallback behaviour of AG-UI and C1; Windsurf; Teams/Copilot-specific Adaptive Card rules; A2UI unknown-component rule.
- Smallest experiment for open reliability question: run a fixed set of report prompts per provider and count parse failures, schema failures and wrong values.
