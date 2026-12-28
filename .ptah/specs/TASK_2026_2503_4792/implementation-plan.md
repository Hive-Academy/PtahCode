# Phase D implementation plan — one PR

Parent TASK_2026_2484_b68b/context.md:81–114 records 223 API calls across compaction in one SDK turn,
24–29 child edits per turn and a 53k startup floor. Count tool invocations separately from API requests.
Paths below use A = libs/backend/agent-sdk/src/lib, H = A/helpers, B = H/session-budget,
C = libs/backend/cli-agent-runtime/src/lib/session-children, M = libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core,
P = plugins/ptah-core/skills. Line numbers refer to the current worktree.

## 1. Put the fix brief where both sides see it

- Edit P/orchestration/SKILL.md:8–10,33–35,178–182 and references/lane-assignment.md:10–24,38–43.
  Replace the single-file shortcut. A coordinator or child receiving fixes sends the edits to a permitted
  implementation lane via ptah_agent_spawn, even for several changes in one file. Allow direct work only
  for one known, localized edit requiring no exploration, where role and review rules allow it.
  Preserve Gate 0.1, pins, disclosed fallback, independent review and the post-cap stop rule
  (P/agent-lanes/SKILL.md:81–88,251–254). Command Center still cannot edit.
- For fix requests in ptah_session_start.task AND ptah_session_send.message, give the parent a template
  `Fix <outcome>. Write <paths>. Read <paths:lines>. Verify <exact focused command>.`
  Pass that brief through to the lane. Report missing scope to the parent before expanding it.
  In M/session-tools.ts:73–109 replace redundant introductory wording with a short fix-brief cue on both
  tools, keeping combined description length flat or smaller. Preserve modes, safety and routing details.
  This reaches parents without the skill. Keep the free-text schema and non-fix messages unchanged.
- Add one sentence beside C/session-child-contract.ts:45–55 covering initial and later parent fixes,
  the same bounded exception and lane brief. Children may spawn lanes, never nested sessions.
  C/session-spawner.service.ts:1356–1379,4021–4055 composes normal and successor prompts via
  C/session-child-contract.ts:82–106. Preserve slash-first order. send at 1565–1619,1652–1685 forwards
  request.message unchanged in both branches. Avoid prefixing every steer or guessing intent by regex.
  Risk after compaction or on existing children is loss of the contract, hence the repeated parent brief.
- Edit the shipped plugin first and copy both files byte-for-byte to .claude/skills/orchestration/.
  scripts/validate-orchestration-skill.ts:146–174,218–239,1150 treats the plugin as primary and checks
  mirror paths and bytes (npm run validate-skill, .github/workflows/ci.yml:99–100). It does not generate them.
  Regenerate content-manifest.json:4,61,82 via node scripts/generate-content-manifest.js, then use --check
  (hash includes file bytes at 134–155). Preserve the 300-line skill target.
- Test C/session-child-contract.spec.ts:26–40 exact text, C/session-spawner.service.spec.ts:1832–1858,
  3069–3144 ordinary/slash starts, successor and verbatim busy/idle sends. Extend M/session-tools.spec.ts:54–109
  for both cues, unchanged schemas and combined size. Check multi-fix vs one-edit examples in skill validation.

## 2. Warn once at 60 main-thread tool calls

- Reuse A2 (#1834). H/live-session-stats-publisher.ts:194–209,334–393 folds assistant usage including
  subagents and pushes growing estimates before UI throttling. A/sdk-agent-adapter.ts:2878–2926 guards
  owner token, active turn and real ID. B/session-budget.service.ts:218–245,280–296,466–530 maintains
  a monotonic live stage with authoritative result totals. B/session-budget-handoff.ts:65–92,110–129
  posts once across handoff/limit and settles delivery or boundary fallback. Keep this state independent.
- Use SDK chat main threads as the coordinator proxy, including ordinary tabs, Command Center and child
  chats on start, warm/cold resume and slash paths (A/sdk-agent-adapter.ts:1409,1730,1985,2557).
  Only command-center has an explicit role (libs/shared/src/lib/types/ai-provider.types.ts:16).
  Risk is an occasional hint in hands-on chats. Restricting to that role misses the observed child.
  Exclude nested SDK agents and separate CLI, Codex app-server and ACP streams without these hooks.
- Add an optional callback in H/stream-transformer.ts:230–244,769–821 beside livePublisher.observe.
  On keyed root assistant frames only (!hasParentToolUse), forward nonempty tool_use IDs through
  budgetStreamCallbacks with the same active/ID guards. Usage deltas can miss calls or include agents.
  Ignore partial events, results and replayed IDs. Count parallel blocks separately even if tools fail.
- In B/session-budget.service.ts:105–130,218–245,670–695 use a lazy per-entry Set capped at 60 with
  the existing enabled and live-owner guards. On first reaching 60 post “60 tool calls this turn.
  Delegate remaining edits with a narrow brief or hand off at the next milestone.” Stop counting there.
  Independent of autoHandoffAtLimit. Never change stages, block, interrupt, or trigger a handoff.
- H/main-thread-notice-queue.ts:64–94 and H/post-tool-use-hook-handler.ts:97–103,176–200,225–248
  already join notices into additionalContext on the next non-aborted main PostToolUse. Fail open.
  Delivery can lag or expire without another result. No retry or boundary escalation for this hint.
  At B/session-budget.service.ts:341–352,380–384,432–452 reset on stream end/terminal, release and disposal.
  Withdraw only this pending text on teardown. Retain across compaction. H/session-lifecycle-manager.ts:629–641
  settles before pump wake. Avoid resetting from clearEstimate or a late result during a newer turn.
- Extend H/stream-transformer.live-stats.spec.ts:467–523, A/sdk-agent-adapter.spec.ts:3787–3866,
  B/session-budget.service.spec.ts:422–535 and H/post-tool-use-hook-handler.spec.ts for 59/60/61,
  parallel/repeated IDs, no usage, nested agents, concurrent sessions, stale owners, disabled budget,
  compaction, interruption and next-turn reset. Assert coexistence with handoff, unchanged output and continue.

## 3. Startup floor audit and follow-up

- H/sdk-query-options-builder.ts:402–445,1196–1228,1917–1930,2062,2614–2676 combines claude_code
  (environment, project instructions, skill discovery) with provider identity, Ptah core, optional UI,
  user/style/enhanced text, memory/corpus and selected phase/skill bodies. ptah-full builds separate blocks.
  A/prompt-harness/ptah-core-prompt.ts:27–118 has 5,335 literal characters after unescaping, plus the
  generated substitution block. Its spec:21–23 caps the rendered core at 9,000 characters. CLAUDE.md:1–232
  measures 16,708 characters. Counts use LF joins without trailing newline.
- Counted 28 .claude/skills/*/SKILL.md and 10 P/*/SKILL.md with overlap. Orchestration alone is 22,354
  characters over 276 lines when loaded. Discovery does not imply injection of every body.
- H/sdk-query-options-builder.ts:1812–1850,2094–2123 supplies built-ins and MCP configuration.
  M/effective-tool-list.ts:102–263 has 76 build*Tool calls before host, namespace, profile, capability,
  cron and phase filters. This lane exposed 81 ptah_ entries with 114,130 description/signature characters
  including wrappers. Neither count measures eager Claude schemas or reproduces the 53k transcript.
- Limit savings here to concise replacements in §1. Defer trimming schemas, preset, discovery and skill
  bodies until matched cold starts compare first-request input plus cache reads/writes, append lengths
  and eager tools (H/stream-transformer.ts:778–792). Removing tools risks routing and cache stability.
  Compare root Edit/Read/Bash counts, lane spawns and weighted usage including lanes on similar fix turns.
