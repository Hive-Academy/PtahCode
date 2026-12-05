# CLI lane adapter inventory

Task: TASK_2026_2402_f31d
Date: 2026-12-05
Scope: read-only inventory of the Ptah CLI lane adapters. No source file was edited. No test, build or lane run was started for this inventory.
Baseline: branch `fix/ptah-tool-adherence`, commit `710df9d97d`.

Evidence form: `path:line`. Lines are the lines read in this inventory. Items marked **Unknown** have no evidence in the code or the task notes. They need a live check or a vendor check.

---

## 1. Summary

- The catalog gate exists only in the Codex lane. `codex-app-server-lane.adapter.ts:877-895` waits for a successful `tools/list` that lists `ptah_grep`.
- The other MCP lanes wait, at most, for the MCP `initialize` handshake. The Copilot, Grok, Kimi and Antigravity lanes (ACP provider-session path) wait for `initialize` only: `provider-session-lane-handle.ts:333-337`. Claude, Cursor and OpenCode do not wait at all.
- Every gate fails open after 15 seconds. The lane starts its first turn without the Ptah catalog.
- After a timeout, the Codex lane keeps the messaging block in the first prompt. The ACP lanes remove the messaging block. This is an inconsistency (section 6, F2).
- The ACP lanes also remove the messaging block when no attachment probe is bound. That is the case outside Electron (section 6, F3).
- The probe record can be stale. The observer caches `initialize` and `tools/list` results for one hour, keyed by port and agent id (`mcp-attachment-observer.ts:25-27, 102-104, 130-131`).
- A common guarantee is feasible for "the first prompt tells the truth about the catalog". A full guarantee ("the lane never starts without the catalog") is feasible only for lanes with a verified early `tools/list`. Section 7 gives the options.
- The live first turn of the Codex gate is not verified. `test-report.md:13` says so.

---

## 2. Shared contract

| Item | Evidence |
| --- | --- |
| Lane policy constant `PTAH_LANE_POLICY`, id `ptah-lane-policy-v2` | `cli-adapter.utils.ts:477-490` |
| Policy fallback rule: retry discovery, then name the failed tool or state "catalog unavailable" | `cli-adapter.utils.ts:482-483` |
| Shared prompt builder `buildTaskPrompt`: policy, guidance, role, files, deliverable, messaging block, completion contract | `cli-adapter.utils.ts:575-654` |
| Policy omitted when `lanePolicyDelivery` is set to anything but `task-prompt`, or when a restored thread already carried it | `cli-adapter.utils.ts:596, 616-618` |
| Messaging block only when agent id, MCP port and MCP token all exist | `cli-adapter.utils.ts:546-548, 640` |
| Per-lane delivery channel type | `cli-adapter.interface.ts:166-170` |
| Per-lane input fields: `projectGuidance`, `lanePolicyDelivery`, `attachmentProbe`, `mcpPort`, `mcpToken`, `workingDirectory` | `cli-adapter.interface.ts:196-223` |
| Probe port: `waitFor` (initialize) and optional `waitForCatalog` (tools/list) | `mcp-attachment-probe.port.ts:22-38` |
| MCP wait timeout, 15 seconds | `mcp-attachment-probe.port.ts:41` |
| Probe injected into the process manager as optional | `agent-process-manager.service.ts:541-542` |
| Process manager passes the probe to SDK spawns | `agent-process-manager.service.ts:1602` |
| Process manager observes attachment after spawn. It sets warnings and does not gate the lane | `agent-process-manager.service.ts:2121-2180` |
| Production probe is the observer, bound only in Electron | `apps/ptah-electron/src/di/phase-2-libraries.ts:461-463` |
| Observer records `initialize` only when the handshake succeeds for a caller with an agent id | `http-server.handler.ts:624-637`; `mcp-attachment-observer.ts:66-80` |
| Observer records `tools/list` only when the response contains a tool named `ptah_grep` | `http-server.handler.ts:638-656` (the name check is at 647) |
| Observer `waitForCatalog` (tools/list) and `waitFor` (initialize) | `mcp-attachment-observer.ts:95-122, 124-151` |
| Per-CLI MCP token rule: `privileged` for Codex, Copilot, Cursor, Antigravity, OpenCode, Grok and Kimi. `null` for Pi. `sdk-assembly` for Claude and Ptah CLI | `lane-mcp-token-rule.ts:11-22` |
| Ptah MCP URL carries agent id and workspace path | `ptah-mcp-url.ts:47-58` |

---

## 3. Adapter inventory

Installed status comes from the `ptah_agent_list` output in this session. "Installed" does not prove that a lane works. It shows only that the CLI is found.

### 3.1 Channels: policy, guidance, MCP and gate

| Adapter (family) | Installed status | Execution path | Policy channel | Project guidance channel | MCP attachment | First-turn gate |
| --- | --- | --- | --- | --- | --- | --- |
| `codex` | Installed | Codex app-server SDK (`codex-app-server-lane.adapter.ts`) | Config key `developer_instructions`. The task prompt omits the policy: `codex-app-server-lane.adapter.ts:553-558, 1127-1139`; `codex-lane-config.builder.ts:162-165` | First task prompt only. Skipped on restored resume: `codex-app-server-lane.adapter.ts:1127-1135` (`resumeRestoresContext: true`) | Profile server `ptah`, HTTP URL, token reference: `codex-lane-profile.ts:161-175`; `codex-lane-config.builder.ts:138-150` | Waits for `tools/list` catalog, 15 s, fail-open: `codex-app-server-lane.adapter.ts:877-895` |
| `claude` | Installed | Claude Agent SDK (`claude-cli.adapter.ts`) | System prompt. The assembly includes the policy: `ptah-cli-spawn-options.service.ts:262-269`; lane contract appended: `claude-cli.adapter.ts:269-278` | Enhanced-prompts service inside the assembly: `ptah-cli-spawn-options.service.ts:258-261, 492-496`. The request field `projectGuidance` is not read (section 6, F7) | SDK option. Token rule `sdk-assembly`: `lane-mcp-token-rule.ts:20`. Delivery `initialize` or `argv`: `lane-parity.spec.ts:166-176, 185-208` | None. The first turn is the bare task: `claude-cli.adapter.ts:200, 358`. No `attachmentProbe` use in the adapter or in `lib/claude` |
| `antigravity` | Installed. Sign-in blocked per `decisions.md:4` | ACP provider-session (`antigravity-cli.adapter.ts:401`) | Task prompt. Declared channel `task-prompt`: `antigravity-cli.adapter.ts:203`; default in `buildTaskPrompt`: `cli-adapter.utils.ts:596-618` | Task prompt: `cli-adapter.utils.ts:599-602` | ACP `session/new` HTTP entry named `ptah_lane`: `antigravity-cli.adapter.ts:12-13`; `provider-session-lane-handle.ts:486-488`; `acp-session-runtime.ts:1326-1331` | `waitFor` (initialize) only, 15 s, fail-open: `provider-session-lane-handle.ts:322-370` |
| `grok` | Installed | ACP provider-session (`grok-cli.adapter.ts:251`) | Task prompt. Agent list shows `preamble/task-prompt` | Task prompt | ACP entry named `ptah`: `lane-parity.spec.ts:68, 90-95` | Same as the ACP family |
| `kimi` | Installed. Agent list shows "cli version unsupported" | ACP provider-session (`kimi-cli.adapter.ts:158`) | Task prompt. Agent list shows `preamble/task-prompt` | Task prompt | ACP entry named `ptah` | Same as the ACP family |
| `copilot` | Disabled | ACP provider-session (`copilot-cli.adapter.ts:140`) | Task prompt. Declared `task-prompt`: `copilot-cli.adapter.ts:42` | Task prompt | ACP entry named `ptah` | Same as the ACP family |
| `cursor` | Not installed | Cursor SDK run turn (`cursor-cli.adapter.ts:397-403, 632`) | Task prompt. Explicit `lanePolicyDelivery: 'task-prompt'`: `cursor-cli.adapter.ts:398, 403, 653` | Task prompt | Per-turn config with `ptahMcpServerUrl`: `cursor-cli.adapter.ts:476-490` | None. No `attachmentProbe` in the adapter |
| `opencode` | Not installed | CLI argv prompt (`opencode-cli.adapter.ts:803`) | Argv prompt. Policy kept whole, guidance trimmed: `cli-adapter.utils.ts:657-690` (`:680` says policy is immutable) | Trimmed to the 4000-byte argv budget: `cli-adapter.utils.ts:662, 685-686` | JSON MCP config with URL: `opencode-cli.adapter.ts:729-756` | None. No `attachmentProbe` in the adapter |
| `pi` | Not installed | RPC CLI (`pi-cli.adapter.ts:505-545`) | `system-prompt` through file `pi-append-system.md` when a file store and agent id exist. Otherwise task prompt: `pi-cli.adapter.ts:515-545, 893-894` | Same file, or task prompt | None. `supportsMcp` is false and `mcpPort` is ignored: `pi-cli.adapter.ts:54, 508`. Token forced to undefined: `pi-cli.adapter.ts:873` | Not applicable (no MCP) |

### 3.2 Workspace binding and permission behavior

| Adapter | Process or session cwd | MCP workspace path | Permission behavior |
| --- | --- | --- | --- |
| `codex` | `config.workingDirectory`: `codex-lane-profile.ts:156`; `codex-app-server-lane.adapter.ts:495, 550` | `options.workingDirectory`: `codex-app-server-lane.adapter.ts:551`; `codex-lane-profile.ts:168` | Approval policy is `never` for lanes: `codex-lane-config.builder.ts:126`; `codex-execution-profile.ts:201`. Sandbox from lane policy: `codex-app-server-lane.adapter.ts:510-521`. Plan maps to `read-only`: `codex-app-server-lane.adapter.ts:247-251`. Write-access preflight: `codex-app-server-lane.adapter.ts:576-584` |
| `claude` | `input.workingDirectory`: `claude-cli.adapter.ts:287, 343` | Built into the SDK URL: `lane-parity.spec.ts:172-176` | `plan`, `ask`, `auto-edit` and `yolo` map to SDK modes: `claude-cli.adapter.ts:126-130`. Yolo sets `allowDangerouslySkipPermissions`: `claude-cli.adapter.ts:309-311`. Ask and auto-edit install a routed `canUseTool` callback: `claude-cli.adapter.ts:312-331` |
| ACP family | `session/new` receives `options.workingDirectory`: `acp-session-runtime.ts:1326-1331` | `lane-mcp-attachments.ts:19-25` | Copilot sets `autoApprove` only for yolo: `copilot-cli.adapter.ts:142`. Copilot `ask` is unsupported: `copilot-cli.adapter.ts:84-88`. Grok supports only yolo (`--always-approve`): `grok-cli.adapter.ts:196-200`. Kimi supports plan and rejects ask: `kimi-cli.adapter.ts:123-127`. Antigravity sets `autoApprove` for unattended runs and refuses plan and auto-edit: `antigravity-cli.adapter.ts:22-24, 374, 406` |
| `cursor` | `options.workingDirectory`: `cursor-cli.adapter.ts:465, 485` | URL from `ptahMcpServerUrl`: `cursor-cli.adapter.ts:476-490` | Yolo is supported as "agent with sandbox disabled". Plan, ask and auto-edit are unverified: `cursor-cli.adapter.ts:314-318` |
| `opencode` | Spawn cwd. No directory flag: `opencode-cli.adapter.ts:15-19, 845, 1049` | Built with the cwd: `opencode-cli.adapter.ts:729-756` | No single yolo switch: `opencode-cli.adapter.ts:24-26`. Plan maps to `--agent plan`: `opencode-cli.adapter.ts:406-410` |
| `pi` | `options.workingDirectory`: `pi-cli.adapter.ts:634` | Not applicable | `-a` trusts project `.pi/` config: `pi-cli.adapter.ts:49-53, 612`. `autoApprove` is a no-op: `pi-cli.adapter.ts:509`. All modes unverified: `pi-cli.adapter.ts:338-342` |

---

## 4. The Codex catalog gate compared with other lanes

| Aspect | Codex (`codex-app-server-lane.adapter.ts`) | ACP provider-session lanes (`provider-session-lane-handle.ts`) | Claude | Cursor and OpenCode | Pi |
| --- | --- | --- | --- | --- | --- |
| Gate condition | Profile has server `ptah`, plus agent id, port, and a probe that has `waitForCatalog` (`:877-882`) | Probe, agent id, port, and attached MCP servers all present (`:323-329`) | None | None | No MCP |
| Readiness signal | `tools/list` that lists `ptah_grep` (`http-server.handler.ts:638-656`) | `initialize` only (`http-server.handler.ts:624-637`; `mcp-attachment-observer.ts:66-80`) | Not applicable | Not applicable | Not applicable |
| Wait point | After the thread opens, before the first turn (`:873-895`) | After session setup, before the first prompt (`:463-469`) | None | None | Not applicable |
| Timeout | 15 s (`mcp-attachment-probe.port.ts:41`) | 15 s (`provider-session-lane-handle.ts:336`) | Not applicable | Not applicable | Not applicable |
| On timeout | Info notice to the UI only (`:889-894`). Prompt is built anyway (`:1127-1139`). Messaging block kept if token exists (`cli-adapter.utils.ts:640`) | Info segment and warning log (`:350-368`). Messaging block removed from the first prompt (`:484`) | Not applicable | Not applicable | Not applicable |
| Abort during wait | Throws "aborted before its first turn" (`:896-897`) | Returns exit code 1 (`:470`) | Not applicable | Not applicable | Not applicable |
| Probe not bound | No gate. Prompt unchanged | No wait. Messaging block removed (`:323-330`, `:484`) | No gate | No gate | Not applicable |
| Tests that cover the path | Happy path, timeout continue, and wait ordering: `codex-app-server-lane.adapter.spec.ts:379-422` | Mock probe with `waitFor` only: `provider-session-lane-handle.spec.ts:389-459, 1525-1545` | `lane-parity.spec.ts:185-225` | None found | `pi-cli.adapter.spec.ts` (not read) |

Codex differs in three ways:

1. It is the only lane that waits for `tools/list`. The port method is defined at `mcp-attachment-probe.port.ts:33-38`.
2. It is the only lane that keeps the messaging block on timeout.
3. It starts the wait after the thread opens. Other lanes wait after session setup. This is the same point in practice, but the code paths differ.

---

## 5. Common guarantee: feasibility

Target guarantee: before the first turn, the lane knows whether its Ptah catalog is confirmed. The prompt states that fact.

| Option | Feasibility | Evidence and cost |
| --- | --- | --- |
| G1. One readiness state per lane, passed into `buildTaskPrompt` (ready, timed out, no probe) | Feasible now. `buildTaskPrompt` already switches the messaging block on a flag (`cli-adapter.utils.ts:640`). The policy already has the "catalog unavailable" wording (`:482`) | Small change in the shared builder and in each gate. Gives one rule for every lane |
| G2. Use `waitForCatalog` in the ACP gate (`provider-session-lane-handle.ts:333`) | Feasible in code. The signature matches the port (`mcp-attachment-probe.port.ts:33-38`) | Adds up to 15 s per ACP lane when the vendor lists tools late. Vendor timing is **Unknown** (U3) |
| G3. Make `waitForCatalog` required on the port | Feasible. The port is optional at `:33` | Test fakes that provide only `waitFor` must change: `lane-parity.spec.ts:72-75`, `provider-session-lane-handle.spec.ts:389-459`, `:1525-1539` |
| G4. Scope readiness to one run, not to port and agent id | Feasible in principle. The observer key is `port:agentId` (`mcp-attachment-observer.ts:25-27`). A per-run identity could come from the lane credential (`lane-mcp-credentials.ts:69-89`). Not verified | Needed to remove stale release (F4). Needs a check of how agent ids and credentials behave on restore (U2) |
| G5. Check a named set of required tools, not only `ptah_grep` | Feasible. The check is one string at `http-server.handler.ts:647` | The required set must come from the tool registry. That registry was not read |
| G6. Add a catalog wait before the first prompt for Cursor and OpenCode | Feasible in code, following the Codex pattern | Only useful if the CLI sends `tools/list` at start (U5) |
| G7. Catalog wait for Claude | **Not shown to be feasible.** No hook was found in the Claude path. The SDK owns the MCP connection | Needs an SDK-level check (U4) |
| G8. Pi | Already consistent. Pi has no MCP and sends no messaging block (`pi-cli.adapter.ts:873`) | No change needed |
| G9. Fail-closed on timeout (refuse the first turn) | Feasible for Codex. Risky for lanes whose vendors list tools late, since they would never start | Needs a product decision (section 8) |

Feasible common rule now: every MCP lane reports one of three states to the shared builder (G1), and uses the same preamble for each state. The lane states are: catalog confirmed, catalog not confirmed after timeout, no probe.

Full guarantee ("the lane never starts without the catalog") is feasible today only for Codex, and only if the Codex catalog timing is confirmed live (U1).

Note on the existing retry rule: the policy tells a lane to "retry discovery after connection before using native tools" (`cli-adapter.utils.ts:483`). That rule works only if the CLI refreshes its tool list during the turn. The server advertises `listChanged` at `initialize` when the notification hub is set (`http-server.handler.ts:663-664`). Whether each CLI acts on it is **Unknown** (U6).

---

## 6. Defects and divergences found in code

| ID | Finding | Evidence | Severity |
| --- | --- | --- | --- |
| F1 | ACP lanes and Codex start the first turn without the catalog after 15 s. The lane sees no Ptah tools, the state the wait is meant to prevent | `provider-session-lane-handle.ts:350-369`; `codex-app-server-lane.adapter.ts:889-894` | High |
| F2 | Codex keeps the messaging block and the Ptah instructions when the catalog is missing. ACP lanes remove the messaging block in the same case. The two lanes give the model different first prompts | `cli-adapter.utils.ts:640`; `provider-session-lane-handle.ts:484` | Medium |
| F3 | ACP lanes remove the messaging block whenever no probe is bound. The Electron app binds the probe; no other app found in `apps/` binds it. Behavior elsewhere is not tested here | `provider-session-lane-handle.ts:323-330, 484`; `phase-2-libraries.ts:461-463` | Medium |
| F4 | A cached `initialize` or `tools/list` record releases a new lane early when the port and agent id match. The record lasts one hour | `mcp-attachment-observer.ts:25-27, 102-104, 130-131`; task note `logic-review-codex.md:3` | Medium |
| F5 | Readiness means only that `ptah_grep` is listed. A partial or paged catalog passes | `http-server.handler.ts:647`; `logic-review-codex.md:5` | Medium |
| F6 | The interface comment says Codex can fall back to the task prompt. The Codex runtime value is fixed at `developer-instructions`. No fallback code was found | `cli-adapter.interface.ts:287-291`; `codex-app-server-lane.adapter.ts:1333` | Low (stale comment or unseen path) |
| F7 | Claude does not read the request field `projectGuidance`. The process manager passes it (`agent-process-manager.service.ts:1604`). Claude reads guidance from the enhanced-prompts service instead | `claude-cli.adapter.ts` (no reference); `ptah-cli-spawn-options.service.ts:258-261, 492-496` | Low (divergence; callers not checked) |
| F8 | On a restored Codex resume, project guidance is not resent. The policy and role are resent | `codex-app-server-lane.adapter.ts:1132`; `codex-lane-profile.ts:142-149`; `codex-lane-config.builder.ts:43` | Low (design choice; not verified live) |
| F9 | The Codex gate releases when the server computes `tools/list`, before the response is written. The client receives the response a little later | `http-server.handler.ts:638-660` | Low |

---

## 7. Unknown behavior

| ID | Unknown | Why it matters | How to settle it |
| --- | --- | --- | --- |
| U1 | Whether the Codex app-server sends `tools/list` before the first turn, and how long that takes | Decides whether the Codex gate ever releases early | Live first turn after an intentional restart from this worktree (`test-report.md:13`) |
| U2 | Whether agent ids and MCP ports repeat across a restore or resume | Decides whether F4 can happen in practice | Trace restore code; a live resume with logs |
| U3 | Whether Copilot, Grok, Kimi and Antigravity send `initialize` and `tools/list` during `session/new` or after the first prompt | Decides the cost of G2 and whether F1 happens | Vendor probe with the recorded ACP fixtures; live check per vendor |
| U4 | Whether the Claude SDK lists its MCP tools before the first user message | Decides whether G7 is possible | SDK check; no hook found in the code read |
| U5 | Whether Cursor and OpenCode send `tools/list` at start | Decides whether G6 is useful | Live run when those CLIs are installed; both are not installed here |
| U6 | Whether each CLI acts on `listChanged` and retries discovery mid-turn | Decides whether the retry rule at `cli-adapter.utils.ts:483` helps | Live check per CLI |
| U7 | Whether any host other than Electron binds `MCP_ATTACHMENT_PROBE` | Decides the real reach of F3 | Check each host's composition root |
| U8 | Whether a Codex fallback path to the task prompt exists | Decides whether F6 is a stale comment | Read the Codex runtime for a second delivery path |
| U9 | Whether `mcpWorkspaceRoot` and the resolved lane cwd differ in practice | Both are read from different sources (`codex-app-server-lane.adapter.ts:550-551`) | Trace `profiles.resolve` for a named or certified lane |
| U10 | Whether any caller sets request-level `projectGuidance` for Claude runs | Decides whether F7 loses content | Search callers of `AgentProcessManager.spawn` |

---

## 8. Decisions for the user

- Fail-open or fail-closed on a missing catalog. This inventory recommends fail-open with a stated state (G1). Reason: the policy already has a retry rule, and fail-closed would block lanes whose vendors list tools late. This is a product choice.
- Whether to bind the probe in hosts other than Electron, or to state that those hosts have no catalog gate.

---

## 9. Verification status

- Static read only. No test, lint, typecheck, build or lane run was started for this inventory.
- Test and verification figures in `test-report.md` (227 and 93 tests passing) come from an earlier commit. They were not run again here.
- The live first turn is not verified (`test-report.md:13`).
- Tool facts used in this inventory came from `ptah_agent_list` in this session. They describe the environment at the time of the call.

---

## 10. Source index

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/mcp-attachment-probe.port.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-mcp-token-rule.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-profile.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-config.builder.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/lane-mcp-attachments.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/grok-cli.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/kimi-cli.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cursor-cli.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-spawn-options.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/ptah-mcp-url.ts`
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/mcp-attachment-observer.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-server.handler.ts`
- `apps/ptah-electron/src/di/phase-2-libraries.ts`
- Task notes: `test-report.md`, `logic-review-codex.md`, `decisions.md`, `probe-grok.md`
