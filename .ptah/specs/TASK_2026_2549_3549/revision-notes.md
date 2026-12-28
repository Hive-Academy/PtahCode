# Architecture revision · TASK_2026_2549_3549

Decisions 17–21 govern this revision. Section names below refer to [implementation-plan.md](implementation-plan.md) unless another document is named.

| Finding | Change and location |
|---|---|
| B1 | Runtime and Gate describe host bash controls and decision 21. A command can read user files and open local ports. A missing sandbox alone does not block bash. |
| B2 | [Scorecard v2](scorecard.md), Ten jobs, Budget and Coordinator changes freeze ten direct names and four fixture-eligible deferred names. K discovers ptah_skill_read then loads stamp and edits in four steps including stop. L keeps 40 lines in one newText, three steps. The caps are 27 requests per sweep, 135 per model, 405 with all three or 270 without B. |
| B3 | Sources, Worker auth invariant through Forced-compaction fixture, covers prompt, summaries and retries. Pi gets only an inert marker when auth is required. The recognized runtime summary branch can omit auth (SDK agent-session.js:292–324). Test fake-key absence, fact retention and usage after restart. |
| S1 | Runtime IPC table and Sources restrict inference replies to correlation ID, status and filtered body chunks. Test reflected secrets across chunk boundaries and exclude all headers. |
| S2 | Sources, phase 1 and AC6 require the real host send path with fake keys on both protocols. An absent host grant yields zero outbound key lookups and zero sends. |
| S3 | Worker and Bridge preflight deferred schemas with the pinned pi-mcp predicate, reverse safe aliases on main and refuse unmappable schemas. AC4 tests exact-name search and next-turn invocation on both protocols. |
| S4 | Runtime retains decision 17, distinguishes IPC checks from OS confinement and requires confinement before extension support. |
| S5 | Gate, Bridge, file manifest and AC16–17 follow decision 20. Keep typed diagnostics and skill reading. Route memory and other eligible tools through the dispatcher. Postpone typed memory and automatic edit diagnostics. Hide and deny browser tools and execute_code in every mode. |
| M1 | [Harness prompt](harness-prompt.md), One complete example, prefers two declared readers and uses tool_search for others. Token budgets and Bridge reflect the new measurement below. |
| M2 | Sources and Harness prompt require a visible refusal at open if binding instructions, output and one framed tool result cannot fit. The compact example exceeds the 1,024-token allowance by 26. |
| M3 | Handoff and File manifest by phase assign one writer per file. Admission owns pool and composition, Worker owns worker wiring. Gate implements all four host operations in phase 1 with the permission check. |
| M4 | Gate, Bridge and AC5/11 apply decisions 18–19. A user can explicitly approve a higher mode per eligible instruction. The launched mode must equal the displayed and approved mode. Block hidden raises and plan or restricted delegation. Preserve non-Pi policy. |
| M5 | History and AC9/12 route Pi reads to an injected journal reader before live acquisition. Test disabled and damaged chats, verified prefixes and recovery with zero worker or model calls. |
| N1 | Worker cites package.json:95–97 and separates K/index.d.ts:20,26,34 for session creation, tool definitions and search. |
| N2 | Harness prompt retains ordered layers, on-demand skill loading and measured versus estimated labels. M1 and B2 reconcile the example and scoring rules. |
| N3 | Scorecard retains Claude by API key, 45/50 overall, 4/5 per job and category, 5/5 on denial and zero tolerance for workarounds. Wilson intervals remain descriptive. |

## Proposed replacement for the task-description.md phase table

| Phase | Content | Exit check |
|---|---|---|
| 1 | Pinned SDK, crash-isolated Electron worker, typed open, model sources, clean environment, host send with fake keys and a host-only grant double, Gate and host read/bash/edit/write | 5, 6, 7, 10 with scripted providers, simulated delegation and no UI. Require refusal without grant, forced compaction and leak scans. Exercise hostile IPC for 23 without claiming OS confinement. |
| 2 | Real dispatcher, typed diagnostics and skill reader, on-demand discovery, lane policy enforcement and fixture persistence | 1, 2, 3, 4, 8, 17 with HTTP stopped after baseline. Verify parent attribution and exact approved mode with a fake lane. |
| 3 | Electron chat profile, two launch providers, persistent consent and UI, usage and spend limit, history, resume, lane delivery, settings and disable | 9, 12, 14, 18, 20, 21, 22 and delivery through the actual chat adapter. |
| 4 | ACP lane scenario, live Unsloth, scorecard v2 and authorized package size comparison | 11, 13, 15, 19. Record missing prerequisites as unverified. |

## Checks and remaining evidence

The workspace gpt-tokenizer counted the reconstructed JSON using the tool table’s exact short descriptions. The system text measures 353 tokens. Compact and fuller arrays measure 638 and 1,328, complete bodies 1,050 and 1,740, and bodies without workspace, memory, role or skills 874 and 1,564. These are local comparisons. The four deferred names in the scorecard fix a repeatable restricted fixture. Production eligibility remains session-specific.

No design finding remains open. The phase table is applied in task-description.md. Implementation, scripted fixtures, actual wire and server counts, live models, ACP regressions, Electron screenshots and package measurements remain unverified. No model calls or production edits were made.
