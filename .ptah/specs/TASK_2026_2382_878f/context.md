# TASK_2026_2382_878f — Classify and honor provider lane limits

Type BUGFIX, depth Partial (diagnose > implement > verify > review). Worktree `.claude-worktrees/lane-provider-failures`,
branch `fix/lane-provider-failures`, base main `81cc24f29d0`.

## Evidence (dev machine, 2026-12-02, read-only)

Sources: `~/.ptah/state/ptah.sqlite` `lane_outcome_records` (7 days), `~/.config/Ptah/logs/Ptah Electron-2026-12-02.log`,
agy logs `~/.gemini/antigravity-cli/log/acp-server-*.log`, `ptah_agent_list` plan limits.

7-day lane outcomes: codex 464 delivered / 1 timeout; antigravity 86 delivered / 91 user-stop / 13 bad-output;
claude 54 delivered / 48 usage-limit; kimi 2 delivered.

1. **agy third-party quota is recorded as bad-output.** Every antigravity failure since 2026-12-01 18:41 UTC.
   Review lanes request `claude-opus-5-5-medium` on agy. agy's own log:
   `transport error (ResourceExhausted, HTTP 429): Third-party quota reached. Please switch to Gemini models or upgrade
   your subscription to increase your limits. Resets in 124h20m32s.: RESOURCE_EXHAUSTED (code 429)`.
   agy exits 0 after ~2 s; Ptah records `completed`, `no-deliverable`, `bad-output`. 12 of the last 40 agy sessions.
   - `limits/lane-limit-classifier.ts:49` `ANTIGRAVITY_LIMIT_REGEX` requires `RESOURCE_EXHAUSTED … reset after <dur>`;
     the current wording is `… Resets in <dur>` so it never matches even if the text reaches Ptah.
   - Unknown: whether agy sends the error over ACP at all (existing test `antigravity-cli.adapter.acp.spec.ts:931`
     assumes an ACP error). Needs a live repro; it is free because the pool is exhausted.
2. **Known limits are not honored by lane selection.** `ptah_agent_list` already shows antigravity
   `Claude and GPT models · Weekly 100%, resets 2026-12-07 14:49 UTC` but "not confirmed (last reset unknown)", so
   state is `unknown` and review selection still picks agy with a Claude model. claude shows `limits not tracked`;
   after a usage-limit stop (reset Dec 4 13:00 UTC known) review lanes kept choosing claude (22 failures on Nov 30,
   3 on Dec 1).
3. **`ptah_inspect` schema rejected by antigravity.** `vscode-lm-tools/.../tool-description.builder.ts:651` advertises
   JSON-schema pattern `^(?!-)[A-Za-z0-9._/-]{1,200}$`; agy's validator rejects lookahead (`invalid parameter schema`),
   so the lane makes 0 tool calls. 5 of the last 40 agy sessions. zod at `nav/inspect.ts:32` uses the same regex.
4. (Dropped) review deadline stops recorded as `user-stop`: fixed by `56c15e89117` (Nov 30). All 91 user-stops are
   from older builds; a codex deadline on Dec 1 19:19 was recorded as `timeout`.

## Decisions
| # | Decision | Evidence | Reversible |
|---|---|---|---|
| D1 | Drop item 4. | Records after the fix show `timeout`. | yes |
| D2 | Lanes on codex; review by kimi. | codex confirmed room; antigravity broken by items 1/3; claude weekly limit until 2026-12-04T13:00Z. Routing reminder suggested antigravity, overridden for that reason. | yes |
| D3 | Do not change the 480 s review lane window. | Out of scope; timeouts are now visible as data. | yes |

## Lanes
- Lane A (codex) — `libs/backend/cli-agent-runtime/**`: item 1 + limit memory part of item 2.
- Lane B (codex) — `libs/backend/vscode-lm-tools/**`, `libs/backend/review-core/**`, `apps/ptah-electron/src/services/review/**`,
  `scripts/lane-health.mjs`: item 3, review-side selection part of item 2, diagnostic script.
