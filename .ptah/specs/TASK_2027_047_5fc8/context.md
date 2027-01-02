# TASK_2027_047_5fc8 — Spaces: custom ACP agents and agent chat

Program (epic) task for GitHub issue #2287, with the remaining gaps of #2016.
Each phase below is one small pull request, delivered by its own child task
(`parent: TASK_2027_047_5fc8`). This program task has no PR branch of its own.
Commit subjects and PR titles cite the child task ID, never this program ID.
The phase table follows the form in the orchestration skill's
`references/task-tracking.md`.

## Background

- Ptah 2.2.0 runs the first real app as a Space. Its page, menu and navigation
  work. Its agent side does not. The Space agent gets only `ptah_space_get_state`
  and `ptah_space_navigate`. It cannot talk to the app's own agent. The Space chat
  (`space-chat-dock.component.ts`) is a small separate copy of the main chat.
- The issue comments propose a better route. An app that has its own agent joins
  Ptah as a custom chat agent over ACP. `acp-runtime` already runs ACP agents, but
  the list is fixed in code. `ELECTRON_PROVIDER_SESSION_PROFILES` admits only
  `antigravity`, `copilot` and `kimi`
  (`apps/ptah-electron/src/di/provider-session-composition.ts:131-135`).
- #2016 left these gaps open: `ptah/space/save-file`, `ui/update-model-context`,
  `permissions.clipboardWrite`, the "Open in app" approval card and `ui/open-link`.
  All of them answer -32601 today, or are not granted
  (`libs/shared/src/mcp-apps-contracts/space-bridge.schemas.ts:107-113`).
- Spaces are refused on paired remote devices in four places: the remote policy
  table, the Space RPC handler, the chat Space-turn check and the renderer route
  guard. The docs also say "Desktop app only"
  (`apps/ptah-docs/src/content/docs/spaces/index.md:8-9`).

## User decisions (binding, 2 Jan 2027)

- **U1. ACP route first, for all Spaces.**
  - Settings get a "Custom agent (ACP)" entry with name, icon, command, arguments
    and environment values. Secret values go in OS secure storage.
  - A generic ACP profile works only from the capabilities the agent announces.
  - A Space can name its custom agent. "Open chat" beside the app then talks to
    that agent, and each message carries the page and the selection.
  - Each agent has a "background use off" switch. It covers memory, learning,
    titles, recall into other chats, handoffs, skill learning, and other sessions
    that read the chat.
  - Ptah sends no instructions and no recalled memory to a custom agent.
  - Custom-agent permissions ALWAYS ASK the user, until the user says otherwise.
- **U2. Then the rest of #2287:**
  - an optional agent connection for each Space, covering:
    - Agent URL and key; the key is never shown to a model
    - a same-origin manifest suggestion that asks before first use
    - tools only in that Space's chat
    - progress, and Stop cancels the call
    - no retry after a timeout
    - conversation id continuation
    - speaker labels
    - answers treated as data
  - `ui/message` or `ptah/space/submit-prompt` as a request with a result
  - the main chat inside Spaces
  - layout
- **U3. Spaces are fully allowed on paired remote devices.**
  - Remove the `space:*` refusal (`remote-rpc-gate.spec.ts:112` and the gate and
    policy it tests).
  - Update the docs; "desktop only" goes.
  - App keys never reach agents or remote payloads.
- Electron is the priority host: `apps/ptah-electron`, with its renderer in
  `apps/ptah-extension-webview`. `platform-cli` and `cli-engine` keep working.

## Phases

The plan is in [implementation-plan.md](./implementation-plan.md). The user
suggested seven phases. The code needs ten, for these reasons:

- The custom agent backend and its settings screen are split. The privacy gates
  then ship before any screen can create an agent.
- The main chat inside Spaces and the layout work are split. Both rewrite the
  same Space page, and each is a large change on its own.

| Phase | PR | State | Batches |
|---|---|---|---|
| P1 custom ACP agent runtime, always-ask, prompt isolation, privacy gates (TASK_2027_077_ffaa) | #2299 | in review | 0 of 4 |
| P2 custom ACP agent settings entry and RPC | - | not started | - |
| P3 Space names its custom agent in Open chat | - | not started | - |
| P4 Spaces on paired remote devices (TASK_2027_064_2f75) | - | in progress | - |
| P5 agent connection per Space | - | not started | - |
| P6 ui/message and ptah/space/submit-prompt (TASK_2027_078_df44) | #2297 | merged | - |
| P7 main chat view and composer inside Spaces | - | not started | - |
| P8 Space layout and look | - | not started | - |
| P9 #2016 gaps: save-file, model context, clipboard, open-link, Open in app | - | not started | - |
| P10 custom ACP agent as a lane for Ptah's agents (yolo) | - | not started | - |

### Order and parallel work

- **Serial chain:** P1 → P2 → P3. P3 → P5. P6 → P7 → P8. P6 → P9. P1 → P10.
- **Can run in parallel** (their files do not overlap; details are in the plan's
  team-leader handoff):
  - P1 with P4
  - P1 with P6
  - P2 with P4
  - P2 with P6
  - P4 with P6, with care: both touch `libs/frontend/spaces`, but in different
    files
- **Must not run together:**
  - P3 with P4: both change `assertSpaceTurn` in `chat-rpc.handlers.ts`
  - P5 with P9: both change `space-host.interface.ts` and `rpc-space.types.ts`
  - P7 with P8: both change the Space page and the chat dock

## Decisions answered by the user (2 Jan 2027)

- **D1. Remote connection management: ALLOWED.** A paired remote device may add a
  Space connection and change its app key or agent key (this follows U3: full remote
  parity, no feature hidden). The key travels inbound over the token-protected
  remote link, is stored on the host, and is never sent back to a remote device or
  placed in a remote payload or in an agent's config. `space:saveConnection`
  and `space:removeConnection` become shared rows in P4, with a redaction spec.
- **D2. Remote frame origin: opaque-origin sandboxed frame.** A Space page in a
  remote browser loads in a frame with `sandbox="allow-scripts"` and no
  `allow-same-origin`, served by the remote host with the Space CSP header.
- **D3. Custom agent as a lane: ALLOWED, in yolo mode.** A custom ACP agent can run
  as a lane for Ptah's own agents. A lane runs in yolo mode, with no permission
  prompts. The always-ask rule of U1 covers chats only. This is a new phase, P10.
- **D4. Agent-connection key: host proxy only.** The key is used only by the Ptah
  host, through a proxy. It is never placed in an agent's MCP config.
- **Settings key:** `provider.customAcp.entries` (changeable by the front desk).

## Assumptions taken by the coordinator

- **A-C1.** Defining or changing a custom agent's command, arguments or environment
  (`provider:saveAcpAgent`, `provider:removeAcpAgent`, `provider:testAcpAgent`)
  stays host-only. D1 covers Space connections, not commands that the desktop
  runs. `provider:listAcpAgents` (no values) is shared, so a remote device can see
  and pick an agent. Accepted by the front desk as a default; the user can change
  it (one policy row).
- **A-C2.** The branch `feat/spaces-acp-agents-3` delivers P1 first. Other phases
  need their own branches. The parent decides how they start.
