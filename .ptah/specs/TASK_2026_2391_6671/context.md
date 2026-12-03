# TASK_2026_2391_6671 — Fix CLI lane MCP and instruction parity

## User request (2026-12-03)
"lets orchestrate a fix to address this properly and make sure everything works as expected and
also all of our instructions and tools is available to all lanes". Earlier: "make sure you share all
of our mcp server through ptah to all of our lanes and agents we use as well ... same for agy and any
other agent we have".

## Evidence (live lane self-audit, 2026-12-03, main @ 8ade1eb8a6)
Reports (git-ignored, main checkout): `/home/amun/ptah-extension/.ptah/tmp/lane-prompt-audit/{codex,antigravity,kimi}.md`

| Lane | Ptah MCP | Tools | Gateway upstream tools |
|---|---|---|---|
| codex | attached as `ptah` | 80 | none visible (no upstream servers configured) |
| antigravity (agy) | attached as `ptah_lane` | 69; missing ptah_grep, ptah_context_enrich_file, ptah_get_symbol_index, ptah_agent_spawn, ptah_agent_message, ptah_task_create/list/update, ptah_session_start, ptah_route_decide, ptah_outcome_report | none visible |
| kimi | NOT attached (`lane-exited-before-handshake` though lane ran 2m35s, 10 calls); adapter says supportsMcp=true via ACP session/new.mcpServers | 0 | 0 |
| grok | not tested: CLI not signed in (`grok login`) | - | - |

## Defects
1. kimi: Ptah MCP never attaches; lane silently continues without tools.
2. agy: 11 host tools missing from `ptah_lane` tools/list (all are READ or agent-control in
   `mcp-caller-policy.ts`; read ones should not be filtered by privilege).
3. Prompt text ("If no connected server is named `ptah` ...") in TWO_WAY_MESSAGING_GUIDANCE and the
   completion contract assumes the server name `ptah`; agy uses `ptah_lane`.
4. Gateway (`mcp-directory/gateway/*`) upstream servers must reach every lane type; untested end to end.
5. `PTAH_LANE_POLICY` (cli-adapter.utils.ts:476) says `nx test/typecheck/lint <project> --parallel=1`;
   CLAUDE.md says CLI lanes never run nx / npm run verify (only npx jest/tsc/eslint focused).
6. MCP/reporting guidance duplicated: TWO_WAY_MESSAGING_GUIDANCE + "Before you exit" contract.
7. Lane tool table lacks rows for ptah_lsp_definitions, ptah_get_dirty_files,
   ptah_relevance_rank_files, ptah_project_detect_monorepo, ptah_count_tokens, ptah_get_symbol_index.
8. agy: server instructions land in ~/.gemini/antigravity-cli/mcp/ptah_lane/instructions.md, not the prompt.
9. Headless lanes lack a "do not ask, decide" rule (agy has ask_question).
10. No test asserts per-lane-type tool and instruction parity.

## Gate 0.1
- Preference source: workspace memory (cli-lane-context-handoffs: lanes first-class, Codex implementation lane preferred).
- Lane mode: enabled. Approval mode: lane-review.
- ptah_agent_list: codex installed (room), antigravity installed, grok installed (not signed in),
  kimi installed (cli version unsupported for limits), copilot/claude disabled, cursor/opencode/pi not installed.
- Route e51f0e65-c53e-4caa-8a67-409b70b3135a: research=codex, implement=codex, review=subagent (claude, code-logic-reviewer), tests=codex.

## Phases
| Phase | Executor | State |
|---|---|---|
| research (root causes) | codex lane | done |
| batch/implement | codex lane(s) | done |
| review | code-logic-reviewer subagent | done |
| tests + live lane re-audit | codex lane + orchestrator | done |

## Incidents / follow-ups
- 2026-12-03: B3 lane `ps` output exposed the loopback Ptah MCP bearer of a separate local Claude session
  (`ptah-ptah-extension-checking-base-prompt`, PID 467440) because the bearer is in that process's argv.
  User told to restart that session to rotate the token. Follow-up task (security): keep MCP bearers out of
  child-process argv (env or config file with 0600). Not fixed in this PR.
- Follow-up: Pi MCP transport + Copilot stdio bridge (decision 10).
- 2026-12-03 live finding: the user's 3 Ptah-installed MCP servers (context7, playwright, next-devtools) were
  in a v1 `~/.ptah/mcp-installed.json`, which McpIntentStore reads as `retired` (mcp-intent-store.ts:17-22,
  D-D3): never served by the gateway, no UI notice. User decision: restore all 3 for workspace
  /home/amun/ptah-extension only. Done by the orchestrator (v2 workspace buckets, configs unchanged; backup
  `~/.ptah/mcp-installed.json.bak-v1-20261203`); prod host lists them as `ptah-intent (workspace)`.
- Follow-up (user decision): surface retired v1 servers with a Restore action (separate task, not this PR).
- Follow-up (user decision): retire Smithery connector support ("completely changed").
- Connectors: none configured on this machine (no smithery-installed.json / mcp-oauth-installed.json).
