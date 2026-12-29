REVISE

# Architecture and security review: TASK_2026_2549_3549

Independent review of `implementation-plan.md`, `harness-prompt.md` and `scorecard.md` against revision 4 of `task-description.md`, `decisions.md`, `provider-policy.md` and `context.md`. Citations were checked in this worktree and in the read-only Pi 1.10.0 tree at `/tmp/pi-poc.qcHg9v/node_modules/@earendil-works/`. No model server was called. `~/.pi` was not read.

The control-plane split is the right shape: Electron main keeps dispatch, approvals, secrets and the journal; one `utilityProcess` per live chat runs the pinned SDK; Pi tools and Ptah tools are host-brokered. Several decision-carrying citations match the source. The package is not ready to decompose until the blocking conflicts below are resolved in the plan, the prompt and the scorecard.

## Blocking

### B1. Gate requires bash confinement that decision 17 does not provide

Evidence: `implementation-plan.md:204` requires a host bash child with "no access to Ptah data, host IPC or process memory" and says "Deny if these boundaries are unavailable." `decisions.md:21` and `implementation-plan.md:93-95` defer the OS sandbox and state that a compromised worker still has the user's file and network rights. `electron-secret-storage.ts:93` stores `secrets.json` under the storage directory, and `electron-secret-storage.ts:104-105` returns a plaintext-marked value. Default Pi bash copies the process environment (`SDK` `dist/utils/shell.js:201-211`) and spawns a local shell (`dist/core/tools/bash.js:77-81,186,290`). `AgentSession.executeBash` is a second local shell entry (`dist/core/agent-session.js:3322-3336`).

A desktop shell running as the user can read user-readable Ptah files and can open a local TCP connection. Process-group tracking, a private `HOME` and an allowlisted environment do not remove those rights. As written, either every bash call is denied, which drops a required native tool, or bash ships while the Gate text claims a boundary the first release does not enforce.

Change: Keep decision 17 for the worker. Rewrite the bash rule to the enforceable first-release boundary: host-executed command, fixed shell, argument array, allowlisted environment, workspace cwd, timeout, descendant kill, no provider key, no MCP token, no consent or spend control. State the residual risk that an approved command can still read user-readable files and reach local ports. Do not deny bash solely because OS confinement is absent. Keep OS confinement as the extension gate.

### B2. Scorecard jobs cannot be scored on the planned small profile

Evidence: `scorecard.md:11` freezes one small local profile for every model. `scorecard.md:19` sets **P** to Pi `read`, `edit`, `write`, `bash` and `ptah_grep`, and loads the skill by `read` of `skills/stamp/SKILL.md`. Job K requires that `read` (`scorecard.md:41`). Job L requires one `edits` entry (`scorecard.md:39`). The plan's direct set is ten tools, including `tool_search` and four other Ptah tools (`implementation-plan.md:221`). Skills load through `ptah_skill_read`, and Pi skill discovery stays off (`implementation-plan.md:227,262`; `harness-prompt.md:66`). The small profile advertises `edit` as `{path, oldText, newText}` (`implementation-plan.md:264`). `scorecard.md:19` says a profile mismatch must be reported, but the frozen jobs already encode the other profile. `scorecard.md:107` keeps L on the long `edits[]` form.

A correct small-profile implementation fails K and L even when the model does the right thing. Criterion 19 cannot be decided by code until the suite and the profile name the same tools, skill path and edit schema.

Change: Version the scorecard to the architecture profile before any run. Either score the small profile with `ptah_skill_read` and the single-replacement `edit` shape, or freeze a scorecard profile that actually exposes `read` of the skill file and `edits[]`. Keep job L on the schema the scored profile advertises. List the exact direct and deferred names in the manifest.

### B3. Compaction resolves an API key inside the worker

Evidence: `dist/core/agent-session.js:2362-2364` calls `_getSummarizationRequestAuth` and passes `request.apiKey` and `request.headers` into `compact()`. The same helper is used for branch summary (`agent-session.js:3504`) and bug-report summary (`agent-session.js:3730`). `prompt()` refuses to send when the provider has no configured auth (`agent-session.js:1810-1823`; `agent-session.d.ts:590-592`). The plan registers an inert nonsecret marker and a `streamSimple` override (`implementation-plan.md:164`) and says the worker holds no key (`implementation-plan.md:93,160`). It does not say that summarization auth is that same marker, or that `compact()` must ignore the key and headers it receives.

If the marker is a real key, compaction puts that key in the worker. If the marker is absent, prompt and compaction fail. Criterion 6 and criterion 20 both fail unless this path is specified.

Change: Require the inert marker to satisfy `hasConfiguredAuth` / `checkAuth`. Require the worker stream override to drop any key or auth header that Pi resolved, including compaction, branch summary and retries. Host `sendWithConsent` remains the only place the stored key is read. Add a fixture that forces compaction and asserts the worker never sees the synthetic key.

## Serious

### S1. The IPC table can put inference headers on the worker

Evidence: `implementation-plan.md:77` lists host-to-worker "inference headers/status and body chunks". `implementation-plan.md:164` says main applies real auth only at send and streams SSE bytes back. The proof of concept logged the `Authorization` header (`poc/pi-native-tools.poc.mjs:21,63`) because the key lived in the Pi process.

Change: Host-to-worker inference messages carry correlation id, status and body chunks only. Forbid `Authorization`, `x-api-key` and any stored-key header on that channel. Filter reflected secrets before the bytes cross the port, including splits.

### S2. Phase 1 cannot exit criterion 6 without the host inference path

Evidence: `task-description.md:96` puts model sources in phase 1 and exits on criteria 5, 6, 7 and 10. `implementation-plan.md:355` lets Sources "proceed", then `implementation-plan.md:357` gives Sources the launch registry, consent and host send admission in phase 3. Criterion 6 requires that a provider key goes only to its selected endpoint, and that shell children, logs and history contain no synthetic secret.

Change: Phase 1 must include the host send path, fake-key lookup and the assertion that the worker, bash children and journal never receive the key. Consent UI can stay in phase 3, but phase 1 tests must refuse a send with no grant, using a test double that only the host can satisfy.

### S3. Deferred discovery silently drops schemas Pi will not declare

Evidence: `dist/extensions/tool-search/tool.js:27-32` ranks only inactive deferred tools whose parameters pass `isMcpInputSchemaDeclarable`. `pi-mcp/dist/input-schema.js:14-34` rejects a property name outside `[a-zA-Z0-9_.-]{1,64}`. The plan requires a coverage test (`implementation-plan.md:229`) but does not name this filter. A Ptah schema with an illegal property name never appears after `tool_search`, so criterion 4 fails without a model error.

Change: Before registration, reject or reversibly rename any deferred schema that `isMcpInputSchemaDeclarable` refuses. The coverage test must call `tool_search` by exact name and then invoke the tool on the next turn, for both protocols.

### S4. Decision 17 is acceptable for the worker, and only with the residual risk left honest

Challenge: the first release loads no third-party extension. The worker is a pinned first-party closure. Model output becomes a tool request that the host can refuse. That is the same trust Ptah already places in other bundled `utilityProcess` workers. An OS sandbox is the right gate before extension code shares that process (`implementation-plan.md:97-101`).

It is not acceptable to treat IPC forgery tests as OS isolation (`implementation-plan.md:99` already says this). It is also not acceptable to claim bash children cannot read Ptah data (B1). With those two corrections, no OS sandbox in the first release is acceptable for this desktop app.

Change: Keep the residual-risk paragraph. Add the bash residual risk from B1. Keep the rule that phase 1 IPC tests are not reported as confinement.

### S5. First-release scope is larger than the user goals require

Evidence: nine components, typed service calls for diagnostics and memory, a new skill reader, optional edit diagnostics, browser and `execute_code` policy, session-child routing, usage ledger changes and settings UI (`implementation-plan.md:3,233-262,312-324`). User goals are native tools, lane orchestration, a small local prompt, user-owned data and a data registry.

Change: First release keeps host-brokered `read`/`bash`/`edit`/`write`, dispatcher-backed Ptah tools, `tool_search`, `ptah_skill_read`, consent, the two launch providers, the journal and lane delivery. Postpone typed diagnostics and memory, optional criterion 16, browser tools and `execute_code` for Pi chats. Keep the permission rows that deny those tools until they ship.

## Moderate

### M1. The sample prompt names tools the small profile does not declare

Evidence: `harness-prompt.md:21` tells the model to prefer `ptah_ast_analyze` and `ptah_context_enrich_file`. Neither is in the direct set (`implementation-plan.md:221`; `harness-prompt.md:74-85`). A local model can spend its first calls searching for tools the example already named.

Change: In the small profile, prefer only declared tools, or say that other readers are found with `tool_search`.

### M2. A 2,048-token loaded window cannot hold the measured first request

Evidence: `harness-prompt.md:5,9` measures the compact example at 1,094 tokens and says a 2,048 window leaves 1,024 for the request. `implementation-plan.md:166` repeats that the example needs at least 70 tokens removed. The 2,500 ceiling is a comparison budget, not a fit for that window.

Change: Fail the open with a visible capacity error when the loaded window cannot hold the required prompt, reserves and one tool result. Do not trim binding workspace rules silently. This review did not remeasure the token counts.

### M3. Shared files are serialized, not disjoint

Evidence: `implementation-plan.md:360` serializes `provider-session-pool.ts` and `provider-session-composition.ts` through Admission, and Worker owns `pi-worker.ts` wiring for other components. History also modifies the pool (`implementation-plan.md:270`). Phase 2 still needs Gate's four host operations while phase 1 exits on the permission table (`implementation-plan.md:355-356`).

Change: Give each phase a file list with one writer. Put the four host operations in the same phase as the permission exit check. Keep pool and composition edits in one lane per phase.

### M4. Existing lane policy can raise a child above the requested mode

Evidence: `cli-lane-policy-resolver.ts:69-80` raises `auto-edit` to `yolo` when the parent is `yolo`. `protocol-dispatcher.ts:1525-1535` forwards the spawn permission. `mcp-caller-policy.ts:118` classifies `ptah_agent_spawn` as agent-control. The plan requires an explicit child permission and a parent ceiling (`implementation-plan.md:192`). That is the right rule, and it must override the raise for a Pi parent.

Change: For a Pi-bound spawn, show and launch the resolved child mode after the Pi ceiling, and refuse a hidden raise. Leave non-Pi callers unchanged, as the plan already says.

### M5. History replay today starts a live provider session

Evidence: `provider-session-history-port.ts:48-56` acquires the pool for a history read. The plan routes Pi history to a host reader with no SDK process (`implementation-plan.md:276`). That split is required by criterion 9 and criterion 12.

Change: Keep the injected read port. A disabled or corrupt Pi chat must still read the journal, and must not open a worker or call a model.

## Minor

### N1. A few citations are off by a small range

`implementation-plan.md:105` cites `SDK/pi-coding-agent/package.json:96` for the Node floor. The engines field is at lines 95-97. `K/index.d.ts:19-26` is not session creation; `createAgentSession` is exported at line 20, and `createToolSearchExtension` is at line 34. The behaviors cited elsewhere still hold.

### N2. `harness-prompt.md` is readable, with one prompt mismatch

The layer order, skill method, direct-versus-deferred split and measured-versus-estimated labels are clear for a non-expert. The example is a real ordered prompt. It is consistent with the plan except for M1 and the scorecard skill path in B2.

### N3. Scorecard pass mark is sound once the profile matches

45 of 50, at least 4 of 5 on each job, 5 of 5 on denial, and zero tolerance for a post-denial attempt can be decided from traces and fixture trees (`scorecard.md:7,63-64`). Wilson intervals are labeled descriptive. The mark is a supervised screen, which the document already says. Code cannot decide the current jobs against the planned small profile (B2).

## Security challenges

| Challenge | Result |
| --- | --- |
| Forged, replayed or cross-chat worker request | Design binds the real port, generation nonce, sequence and host session record, and ignores retired generations (`implementation-plan.md:75,83`). Not implemented yet. IPC tests are required and are not OS isolation. |
| Missing caller capability | Absent `_callerCapability` is `privileged` (`protocol-dispatcher.ts:991-1000`). The plan always sets an explicit capability (`implementation-plan.md:218`). Required. |
| Consent without the user's click | Plan uses a window-bound native dialog and refuses a renderer flag, model text, tool approval, lane or job (`implementation-plan.md:159`). `bootstrap.ts:376-377` shows a window-bound dialog already exists. Design holds if main alone writes `pi/consent.json`. |
| Key reaches worker, shell, log or history | Host inference is the right boundary, but B3 and S1 are open. Default bash copies `process.env` (`shell.js:201-211`). |
| Spend limit bypass by concurrent or summary requests | Plan serializes sends per chat and checks every POST, including summary (`implementation-plan.md:292,295`). Compaction must use that same host send (B3). One in-flight request may still cross the limit; the plan states that. |
| Lane start gives a restricted chat more rights | Plan requires read-only capability for restricted chats and a parent ceiling (`implementation-plan.md:186,192`). Existing resolver can raise a child under a yolo parent (M4). |
| Bash calls back into Ptah | An approved shell can open local ports unless the residual risk is stated and the environment carries no MCP token (B1). ACP children still use the HTTP listener (`antigravity-cli.adapter.ts:13-14`); Pi itself must not. |

## Feasibility with Pi 1.10.0

| Need | Result |
| --- | --- |
| Host-operated read, bash, edit, write | Feasible. Each tool accepts injected operations (`read.d.ts:41-63`, `bash.d.ts:38-83`, `edit.d.ts:29-40`, `write.d.ts:17-27`). Defaults are local (`read.js:173-201`, `edit.js:79-92`, `write.js:21-47`, `bash.js:186,290`). Same-name custom tools overlay builtins (`agent-session.js:3037-3060`). Injected read still resolves the path in the worker first (`read.js:197`). Replacing `execute` is the safer host boundary, as the plan says. |
| Inference through the host | Feasible if B3 and S1 are fixed. Session stream uses `modelRuntime.streamSimple` (`sdk.js:261-271`). `registerProvider` requires `api` when `streamSimple` is set (`provider-composer.js:344-345`). Provider `streamSimple` override wins when the api matches (`provider-composer.js:378-381`). OpenAI and Anthropic clients accept `options.fetch` (`openai-completions.js:120-125,498-502`; `anthropic-messages.js:501-513`; `pi-ai/dist/types.d.ts:56-59`). `prompt()` still requires configured auth (`agent-session.js:1810-1823`). |
| Deferred tool search | Feasible. `createToolSearchExtension` registers `tool_search` inactive (`tool-search/index.js:9-11`; `index.d.ts:34`). Search activates matches for the next call (`tool.js:27-48`). S3 applies. |
| Host journal, resume, compaction | Feasible. `SessionManager.inMemory(cwd, options, entries)` exists (`session-manager.d.ts:403`). Defaults persist under the agent dir (`sdk.js:71-79`; `session-manager.d.ts:385-401`). `compact`, `abortCompaction`, `steer` and `abort` exist (`agent-session.d.ts:623-626,706,778-782`). `agent_settled` exists (`agent-session.d.ts:56-58`). Compaction auth is B3. |
| ESM in Electron `utilityProcess` | Plausible, not proven here. The package is ESM and needs Node `>=22.19.0` (`package.json:4,95-97`). Electron already builds ESM `.mjs` workers (`apps/ptah-electron/project.json:258-268`). The PoC ran Electron as Node (`context.md:23`), not `utilityProcess`. |

## Fit with existing code

`handleMCPRequest` is transport-neutral (`protocol-dispatcher.ts:474-477`). The production HTTP path builds dispatcher dependencies inside `start()` (`http-mcp-server.service.ts:307-362`), and chat start currently requires MCP readiness (`provider-session-chat-host-ports.ts:129-132`; `provider-session-start-options.ts:164-168`). The pool issues a credential and checks `mcp.some` (`provider-session-pool.ts:396-410`). The plan's branch before that preparation is required for criterion 1.

`ProviderSessionOpenRequest` still requires `binaryPath` and `mcp` (`provider-session.types.ts:78-84`). Electron composition builds ACP runtimes from `ELECTRON_PROVIDER_SESSION_PROFILES` (`provider-session-composition.ts:114-118,599-658`). The plan keeps that table ACP-only and adds Pi beside it. `PROVIDER_SESSION_PROFILE_IDS` is the five ACP ids (`provider-session-profile.types.ts:8`). Adding `pi` needs the schema and the exhaustive quota switch (`session-runtime.schemas.ts:62`; `plan-limit-owner-discovery.service.ts:566-578`).

The Pi CLI lane stays independent: no MCP, and only the OpenRouter key in lane env (`pi-cli.adapter.ts:49-54,266-271,307-311,548-553`). Lane completion already delivers through the parent drainer and chat adapter (`parent-delivery-drainer.service.ts:394-403`; `provider-session-chat-adapter.ts:539-548`). Usage pricing helpers exist (`provider-session-usage-ledger.ts:52-73`; `pricing.utils.ts:442-455`). If Admission keeps ACP literals, profile tables and CLI probes unchanged, ACP profiles, the Pi CLI lane, `platform-cli` and `cli-engine` can keep working. This review did not run those suites.

## User goals

Native tools are in the plan. Orchestration is possible, but spawn and message start deferred, and ask/auto-edit prompt on each outbound lane instruction (`implementation-plan.md:195,221`). That matches decision 18. The small prompt is the right direction, with M1 and M2. The journal is Ptah-owned and outside `~/.pi`. The launch registry is data for two providers (`implementation-plan.md:138-145`). S5 is the cut for a first release.

## Claims checked

| Claim | Result |
| --- | --- |
| `protocol-dispatcher.ts:474` `handleMCPRequest` | Holds. |
| `protocol-dispatcher.ts:991-1000` absent capability is privileged | Holds. |
| `http-mcp-server.service.ts:334` production dispatch | Holds for that file. Dependencies are built in `start()` at 307-362. |
| `provider-session.types.ts:216` runtime contract | Holds. Open request still requires `binaryPath` and `mcp` at 78-84. |
| `provider-session-profile.types.ts:8` profile ids | Holds. Five ACP ids, no `pi`. |
| `provider-session-composition.ts:599-658` ACP runtime map | Holds. |
| `mcp-caller-policy.ts:118` spawn is agent-control | Holds. |
| Pool cap 3, idle 10 min, close 5 s (`provider-session-pool.ts:35-43`) | Holds. |
| Chat open requires MCP (`provider-session-chat-host-ports.ts:131`) | Holds. |
| `pi-cli.adapter.ts:307-311` OpenRouter only | Holds. |
| `auth-secrets.service.ts:134-135,263-272` Anthropic and provider slots | Holds. |
| `electron-secret-storage.ts:93,104-105` `secrets.json` | Holds. |
| `cli-lane-policy-resolver.ts:69-80` yolo parent raise | Holds. |
| `protocol-dispatcher.ts:1141-1164` Electron auto-allow of `approval_prompt` | Holds. |
| Pi package ESM, 1.10.0, Node `>=22.19.0` | Holds. |
| `sdk.js:71-79` filesystem defaults | Holds. |
| `config.js:492-524` `PI_CODING_AGENT_DIR` and `~/.pi/agent` | Holds. |
| Tool operation injection and local defaults | Holds. |
| `system-prompt.js:81-99` opening sentence and default sections | Holds. Custom prompt replaces those sections. |
| `agent-session.d.ts:204-221` `SessionStats` | Holds. Implementation at `agent-session.js:3601-3654`. |
| `session-manager.d.ts:403` `inMemory` | Holds. |
| `createToolSearchExtension` and search activation | Holds. |
| `sdk.js:261-271` stream through `ModelRuntime` | Holds. |
| `edit.js:41-71` single-edit conversion | Holds. Advertised schema remains `edits[]` (`edit.js:16-21`). |
| `getShellEnv` copies `process.env` | Holds (`shell.js:201-211`). |
| Compaction passes `request.apiKey` | Holds (`agent-session.js:2362-2364`). |
| `resource-loader.js:284-289` `no*` flags | Holds. |
| `models-api-parser.ts:91` missing context becomes 0 | Holds. |
| `package.json:119` `gpt-tokenizer` | Holds. |
| Drainer peer send (`parent-delivery-drainer.service.ts:394-403`) | Holds. |
| History read acquires the pool (`provider-session-history-port.ts:55`) | Holds. |

## Could not verify

- Pi SDK loading inside a real Electron `utilityProcess`, packaging size, and Node permission-model support in that process.
- The body of `_getSummarizationRequestAuth`. The call sites and the `apiKey` argument are verified.
- Token counts in `harness-prompt.md`. This review did not rerun `gpt-tokenizer`.
- Live Unsloth tool calls, the scorecard run, and both-theme Electron screenshots.
- Where MCP caller tokens are stored on disk. Bash callback risk is stated from process rights and the local listener, not from a token-file read.
- ACP, Pi CLI, `platform-cli` and `cli-engine` regression suites. None were run.
- Contents of `~/.pi` and any real credential. Neither was read.
