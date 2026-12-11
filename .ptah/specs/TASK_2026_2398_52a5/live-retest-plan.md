# Ptah Dev live provider parity retest

Build under test: the final integration worktree revision, recorded after all scoped checks. Workspace: preserved `codex-live-fixture` at `297d9ecca5` with its workspace-only MCP server, authored skill source, project guidance and role markers. The separate `codex-mcp-provider-parity-smoke` build worktree remains untouched.

Use the same Ptah Dev build for all rows. For main chat, select the provider and model in the composer and verify the displayed selection before send. For lanes, pass the model explicitly where supported and record the requested and observed model separately. Each prompt should ask for a real `ptah_task_list` or `ptah_grep` call, the `parity_echo` call with expected reply `quartz-bridge-824`, and the project-guidance marker `copper-orchard-619`; a textual claim alone does not count as a tool call.

| Surface | Model control | Required evidence | Distinct blocker |
| --- | --- | --- | --- |
| Codex main | `gpt-6-luna` explicitly in composer | Ptah call, installed echo, guidance, active catalog | Paid call/tool delivery |
| Claude main | `claude-haiku-5-5` explicitly in composer | Same, plus native authored skill invocation | Default setting previously ran Opus |
| Antigravity main | `gemini-4-hydrogen-low` explicitly in composer | Same if authenticated | Prior agy sign-in failure |
| Codex CLI lane | `gpt-6-luna` requested | Ptah call, echo, guidance, role, native skill availability | Catalog timeout versus model/tool choice |
| Claude CLI lane | `claude-haiku-5-5` requested | Same, native Skill invocation | SDK catalog timing |
| Grok CLI lane | Configured live model recorded | Encoded gateway alias listed and called, guidance marker, role | Separator/catalog defect versus model choice |
| Antigravity CLI lane | `gemini-4-hydrogen-low` requested | Same if authenticated | Prior agy sign-in failure |
| Kimi main/CLI | Configured model recorded | Transcript/tool evidence if available | Prior blank main and no-evidence lane are not MCP failures |

Authored skill name is `parity-fixture-proof` and expected marker is `violet-finch-372` (`setup.md:14-18`). Set workspace skills to All, refresh harness, confirm `.claude/skills/parity-fixture-proof/SKILL.md` and `.agents/skills/parity-fixture-proof/SKILL.md` preserve the skill name and marker (the native projection may normalize frontmatter quoting), then invoke natively. Also check the command picker catalog after switching main-chat providers; a source-file read alone does not prove native skill invocation.

For a Codex CLI lane, test native skill activation in a separate turn whose first token is a slash skill command. The lane intentionally omits skill instructions from its regular task prompt, so mentioning `$parity-fixture-proof` later in an MCP probe is not a native invocation. The read-only fixture skill `/parity-fixture-proof` forbids file writes; use the projected authored skill `/parity-authored-live-20261205` when the test requires a child-written proof artifact. Keep the skill test separate from the MCP probe.

Record per row: build revision, exact requested/observed model, workspace root, MCP configured/initialized/catalog served/tool called evidence, guidance marker, skill invocation, and user approval outcome if prompted. Sanitize evidence: no token, environment value, raw log, full transcript or paid response body. Use the deterministic fixture reply only. Do not publish a live review.
