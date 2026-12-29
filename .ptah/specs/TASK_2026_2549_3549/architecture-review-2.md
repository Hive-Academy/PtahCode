APPROVED

# Architecture re-review: TASK_2026_2549_3549

Short re-review after the accepted findings were applied. Checked `revision-notes.md`, `decisions.md` rows 17–21, and the revised `implementation-plan.md`, `harness-prompt.md`, `scorecard.md` and phase table in `task-description.md`. Spot-checked the new Pi citations for B3 and N1 in the read-only 1.10.0 tree. No model server was called. `~/.pi` was not read.

## Finding status

| ID | Status | Evidence |
|---|---|---|
| B1 | Resolved | `implementation-plan.md:50,95,215` and `decisions.md:25` state host bash controls and that an approved command keeps the user's file and local-port rights. Absence of an OS sandbox does not block bash. |
| B2 | Resolved | `scorecard.md:19–23,39–48,111` freezes the production small profile: ten direct names, four fixture-eligible deferred names, `ptah_skill_read` after `tool_search`, and `{path, oldText, newText}`. Caps are 27 / 135 / 405 or 270 (`scorecard.md:92`). |
| B3 | Resolved | `implementation-plan.md:164–176,413` requires the inert marker, marker-only auth, and a stream override that drops SDK keys and headers on prompt, compaction, branch summary and retry. Runtime-branch omission of auth is specified. Source holds: `agent-session.js:292–324` returns model and thinking level alone for the recognized runtime stream, and requires or resolves auth on the other branches. Compaction still passes `request.apiKey` at `:2362–2365`. |
| S1 | Resolved | `implementation-plan.md:79,170` limits host-to-worker inference replies to correlation ID, status and filtered body chunks, and forbids `Authorization`, `x-api-key` and stored-key headers. Split-echo filtering is required at `:170,174`. |
| S2 | Resolved | `task-description.md:96`, `implementation-plan.md:174,370,413` put the host send path, fake keys and a host-only grant double in phase 1. No grant means zero outbound lookups and zero sends. Consent UI stays in phase 3. |
| S3 | Resolved | `implementation-plan.md:240–242,411` preflights deferred schemas with the pinned predicate, maps names reversibly on main, refuses unmappable catalogs, and tests exact-name `tool_search` then next-turn invocation on both protocols. |
| S4 | Resolved | `implementation-plan.md:93–99,430` keeps decision 17, states residual risk including bash, and says phase 1 IPC tests are not OS confinement. Extension support still requires a sandbox. |
| S5 | Resolved | Decision 20 is applied: typed diagnostics and `ptah_skill_read` stay; memory uses the dispatcher; typed memory, criterion 16, browser tools and `execute_code` are postponed (`implementation-plan.md:189,244,248,270–275,423–424`; `task-description.md:88`; `harness-prompt.md:87`). |
| M1 | Resolved | `harness-prompt.md:21–22,74–87` prefers declared `ptah_read_symbol` and `ptah_grep`, and sends other readers through `tool_search`. |
| M2 | Resolved | `harness-prompt.md:9` and `implementation-plan.md:63,172` refuse open or send with a visible shortfall when the loaded window cannot hold the request and both reserves. Binding rules are not trimmed. The compact example is 1,050 tokens and misses the 1,024 allowance by 26. This review did not remeasure tokens. |
| M3 | Resolved | `implementation-plan.md:375–399` assigns one writer per file in each phase. Phase 1 Gate owns all four host operations (`:383,385`). Pool and composition stay with Admission in each phase. |
| M4 | Resolved | `implementation-plan.md:190,195,201–205,412` and `decisions.md:23` require displayed mode = approved mode = launched mode, block hidden raises, and deny plan or restricted delegation. Non-Pi policy is unchanged. |
| M5 | Resolved | `implementation-plan.md:291,416` injects a journal reader before live acquisition. Disabled, corrupt, missing and closed-root reads use zero pool, worker, key or model calls. |
| N1 | Resolved | `implementation-plan.md:105` cites `package.json:95–97` and `index.d.ts:20,26,34`. Those ranges match the installed package: Node `>=22.19.0`, `createAgentSession`, tool definitions, and `createToolSearchExtension`. |
| N2 | Resolved | `harness-prompt.md` keeps ordered layers, on-demand skill loading and measured versus estimated labels. The example and scorecard now use the same small-profile tools and skill path. |
| N3 | Resolved | `scorecard.md:7,67–68,110` keeps 45/50, 4/5 per job and category, 5/5 on denial, zero tolerance for workarounds, and Claude by API key as the reference. Wilson intervals remain descriptive. |

## Decisions 19 and 20

Decision 19 differs from the original M4 proposal, which would have capped a Pi child at the chat mode. The recorded rule is sound: the card shows the resolved mode, only the user may approve a higher mode, the host launches exactly that mode, and chat rights stay unchanged. Plan and restricted chats still cannot delegate. That matches the user goal that a Pi chat can start lanes in a mode that will not stall, without a hidden raise.

Decision 20 differs from the original S5 proposal, which would also have postponed typed diagnostics. Keeping typed `ptah_get_diagnostics` and `ptah_skill_read` is sound: criterion 17 asked for internal tools, the user asked for Ptah's own tools, and both stay behind the same Gate and caller checks. Postponing typed memory, optional criterion 16, browser tools and `execute_code` still cuts the first release to the stated goals.

## Cross-document consistency

No Blocking or Serious contradiction remains among the plan, prompt, scorecard and criteria. The ten direct names match (`implementation-plan.md:232`, `harness-prompt.md:74–85`, `scorecard.md:21`). Skills load through deferred `ptah_skill_read`. Small-profile `edit` is one replacement. Capacity refusal is the same in the prompt and the plan. The phase table in `task-description.md:96–99` matches `implementation-plan.md:370–373`. Criterion 16 is marked postponed. Scorecard fixture eligibility is a restricted subset of production discovery, and the scorecard says so (`scorecard.md:22`).

## Phase 1

Phase 1 can be built and verified on its own. It owns typed open, the pinned worker, IPC, host send with fake keys and a host-only grant double, Gate, and real host `read` / `bash` / `edit` / `write` (`task-description.md:96`, `implementation-plan.md:370,381–385`). Exit checks are criteria 5, 6, 7 and 10, with scripted providers, simulated delegation, a fixture journal sink, grant refusal, forced compaction, leak scans, and hostile IPC that is not reported as confinement. Dispatcher integration, typed tools, persistent consent UI, journal resume and settings stay in later phases. File writers in phase 1 do not overlap.

## New findings

None that require REVISE.

Minor leftover, not blocking: `implementation-plan.md:366` still says to see `revision-notes.md` for proposed phase wording, while `task-description.md:96–99` already carries that table. `revision-notes.md:37` still says the proposed phase table is in the notes only. The tables themselves agree.

## Could not verify

- Token counts in `harness-prompt.md` and `revision-notes.md`.
- Pi loading inside a real Electron `utilityProcess`, package size, and Node permission-model support.
- Live Unsloth, the scorecard run, ACP regressions, and Electron screenshots.
- Contents of `~/.pi` and any real credential.
