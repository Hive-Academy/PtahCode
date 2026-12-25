# Task description: Pi as a built-in Ptah harness

Revision 3, after `requirements-review.md` and `requirements-review-2.md` (APPROVED). Revision 4 adds criteria 17 to 19, relayed from the user by the Command Center on 2026-12-19.

## Goal

A user selects "Pi" as the chat harness, selects Unsloth or an API provider, and gets an agent whose native tools are Pi's coding tools (`read`, `bash`, `edit`, `write`) plus Ptah's tools.

## Scope

1. A built-in `ProviderSessionRuntime` on the Pi SDK, in a crash-isolated process. The host process keeps tool dispatch, approvals and secrets.
2. A native tool bridge: Ptah tool definitions become Pi tools and call the existing dispatcher, with no HTTP and no MCP client.
3. Model sources (protocol matrix): OpenAI-compatible chat completions and Anthropic-compatible messages, for providers stored in Ptah, including Unsloth Local and custom endpoints. Any other provider is refused with a clear message. Each endpoint states if a key is required.
4. Orchestration: the model starts, messages and reads CLI lanes, ACP lanes included, with the existing `ptah_agent_*` tools, and gets their completion signals.

## Out of scope

- The Claude Agent SDK or the Codex app server as a model source for Pi. Both are agent loops.
- Subscription credentials in Pi. See `provider-policy.md`.
- Changes to the Pi CLI lane. VS Code host support.
- Third-party gateway tools (the user's own MCP servers) in the first delivery.
- A local model that selects models or subscriptions for other tasks.

## Acceptance criteria

### Tool bridge

1. With Ptah's HTTP MCP server stopped, the model request contains the four Pi tools and the initial `ptah_*` set. Pi has no MCP attachment, no Ptah token and no external binary.
2. **Caller authority.** The host builds each `tools/list` and `tools/call` request. Pi supplies only a tool name and arguments.
   - The host sets `_callerBinding` (kind `session`), `_callerCapability`, `_callerSessionId`, `_callerWorkspaceRoot`, `_callerToolProfile` and `_abortSignal` from a live session record. `_callerCapability` is always explicit, because the dispatcher treats an absent value as `privileged` (`protocol-dispatcher.ts:991-1000`).
   - A missing, mismatched, stale or closed session identity is refused before dispatch. Reserved fields inside arguments have no effect.
   - The serialized request envelope has the same 1 MiB bound as HTTP. Tests cover just below, at and above it.
   - Tests: a restricted session does not list `ptah_agent_spawn`, and a forced call is denied. A privileged session can spawn.
3. The bridge and the HTTP server share one construction of the dispatcher dependencies. Result budgets, disabled tools and workspace checks give the same results on both paths: a test records an HTTP baseline, then replays the same fixtures with HTTP stopped. Tool-level `isError` and protocol errors both reach Pi as errors.
4. The architecture names the initial direct tools and a token ceiling for the full first request, without project instructions. All other eligible Ptah tools are discoverable and callable on demand under the same rules.

### Permissions and secrets

5. The architecture has a table of allow, prompt or deny for plan, ask, auto-edit and yolo, across read, edit/write, shell, on-demand calls, code execution and delegation. One decision occurs per call. A denial, timeout, cancellation or gate fault runs nothing. A restricted chat cannot gain rights through the permission of a lane that it starts.
6. Pi's process and its `bash` children start from an allowlisted environment. Tests with synthetic secrets find none in shell children, renderer events, logs, history or Pi files. A provider key goes only to its selected endpoint.
7. Pi reads nothing from `~/.pi` or project `.pi/`, and loads no ambient extension.

### Session behavior

8. Two chats at the same time, in different roots with the same file names and with different models and permission modes, do not affect each other's files, output, approvals, usage, cancellation or history.
9. Stream order, interrupt, steer by turn ID, compaction and usage work. A forced compaction with a small context keeps a planted fact after a restart, and usage equals the scripted totals. A failed open and a provider error during a stream each give one clear outcome while Pi stays alive. After a restart, history loads without running tools, and the session resumes with its context and no duplicate turn. Deleted or corrupt state and a closed root give a visible recovery, never another session.
10. If Pi stops or hangs during a stream, an approval or a tool call, Electron stays responsive, the turn ends exactly once, pending host work is cancelled, and a new turn can start.

### Orchestration

11. During a turn, the model starts an ACP lane and messages it. The completion arrives without polling or a user prompt, tested once with the parent idle and once with it busy, and the model then reads the matching result with `ptah_agent_read`. Delivery occurs once, with the correct agent ID and verdict, and only in the chat that started the lane. Tests cover a failed lane, a missing deliverable, a closed and reopened chat, and an unavailable lane. If delivery fails, the state is visible and the result stays readable.

### Product

12. Disabling Pi stops new chats, ends active workers safely, and keeps history readable and other provider selections unchanged. ACP profiles and the Pi CLI lane still work.
13. The Pi version is pinned exactly. The packaged Electron size delta is measured when the user authorizes a package run; until then it is reported as unverified.
14. Settings and chat scenarios pass in Electron in both themes, with before and after images, as `CLAUDE.md` requires.
15. Live Unsloth check, with a key that the user enters in the UI: streamed output, one native Ptah call and one Pi file edit on a fixture. Evidence is redacted.

### Added by the user (revision 4)

17. **Internal tools.** Ptah tools are internal Pi tools, not only the tools that Ptah's MCP server has today. The architecture says plainly which parts of a `handleMCPRequest` call are still MCP-shaped (JSON-RPC envelope, MCP schemas, text-only results). It compares this with typed Pi tools that call the Ptah services directly, and recommends one for each tool group. The comparison covers schemas, streaming, cancel, errors, permissions and result size. Criteria 2, 3 and 5 hold for both kinds: a typed tool does not skip caller policy, workspace checks, budgets or approvals.
18. **Prompt and skills.** `harness-prompt.md`, written for the user in simple words, has one real example of a final prompt and covers:
    - the layers and their order: Pi base, Ptah core, workspace rules, memory, role;
    - the skill method, with name and description in the prompt and full text on demand as the starting proposal;
    - which tools are always present and which load on demand;
    - a token budget for each layer. Each number is marked measured (with the method) or estimated;
    - a small profile for local models and a full profile for strong models. An earlier local run on the Claude Agent SDK harness had a first request of 26,656 tokens (server count), 30 direct tools and 129 deferred names, which was too much (TASK_2026_2541_4be7 `audit.md:94-99,114`). Pi is measured separately.
19. **Scorecard.** `scorecard.md` defines, before any run, a test that shows if the Unsloth model can use this harness:
    - tasks with results that code can check: correct tool, valid arguments, file read and edit, search, use of a skill, recovery after a tool error, a denied permission, and a short multi-step task;
    - models: the current Unsloth adapter, the untuned base model if both can be served, and one strong reference model;
    - at least 5 runs per task and model, with success rate, invalid calls, steps, tokens and time;
    - reuse of `tools/mcp-bench` and `scripts/nav-benchmark` where they fit, with reasons;
    - a pass mark, fixed before the run.
    The live run is in phase 4 and needs the user's approval.

20. **Keys.** Ptah passes a provider key to Pi only when the user selects that provider for that chat, and passes only that key. The provider screen has the one-line Claude subscription text of `provider-policy.md`. Pi offers no subscription login.
    - **Consent in the app.** The first time that the user selects a key provider for a Pi chat, Ptah shows which stored key Pi will use (provider and masked form) and that use costs money. The user confirms or cancels. Local providers with no cost say so.
    - The host stores the consent per provider and key revision. A new or changed key asks again. The user can withdraw it in settings.
    - The host refuses to release a key without a stored consent. A model, a lane, a tool call, an RPC from another session, or a scheduled job cannot give consent.
    - Development and automated tests use fake keys only.
21. **Provider registry.** A new provider with a supported protocol needs a data entry, not new product code. The first release has Unsloth Local and Anthropic by API key. OpenAI and Gemini by API key come next. A test adds a fixture provider with data only.
22. **Usage and cost.** Each Pi chat shows its tokens and estimated cost, marked as an estimate. A model with no known price shows "unknown", not zero. An optional spend limit stops the chat before the next model request after the limit is reached, says why, and lets the user raise it. The plan states what Pi reports (`SessionStats` has tokens and `cost`, `agent-session.d.ts:204-221`) and how lanes that the chat starts are counted.
23. **Pi extensions.** Off by default and not in the first release. The architecture fixes the rule now: an allowlist, approval by the user with source and exact version shown, and renewed approval when the version or content changes. An extension cannot bypass Ptah's permission check or read stored keys. If code inside Pi's process cannot be kept from the active chat's key or from that check, the plan says so and proposes a safe boundary. The reviewer tests this claim.

### Optional

16. (Postponed, decision 20.) An `edit` or `write` result carries new diagnostics of the changed file within a set time. A failed lookup keeps the edit successful and says that diagnostics are unavailable.

## Phases

Contract decisions are made in the architecture, before phase 1.

| Phase | Content | Exit check |
|---|---|---|
| 1 | Pinned SDK, crash-isolated Electron worker, typed open, model sources, clean environment, host send with fake keys and a host-only grant double, Gate and host read/bash/edit/write | 5, 6, 7, 10 with scripted providers, simulated delegation and no UI. Require refusal without grant, forced compaction and leak scans. Exercise hostile IPC for 23 without claiming OS confinement. |
| 2 | Real dispatcher, typed diagnostics and skill reader, on-demand discovery, lane policy enforcement and fixture persistence | 1, 2, 3, 4, 8, 17 with HTTP stopped after baseline. Verify parent attribution and exact approved mode with a fake lane. |
| 3 | Electron chat profile, two launch providers, persistent consent and UI, usage and spend limit, history, resume, lane delivery, settings and disable | 9, 12, 14, 18, 20, 21, 22 and delivery through the actual chat adapter. |
| 4 | ACP lane scenario, live Unsloth, scorecard v2 and authorized package size comparison | 11, 13, 15, 19. Record missing prerequisites as unverified. |
