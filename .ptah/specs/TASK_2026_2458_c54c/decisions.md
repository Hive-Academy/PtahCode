# Decisions - TASK_2026_2458_c54c

| # | Decision | Evidence / source |
| --- | --- | --- |
| D1 | Type FEATURE, depth Full | Host `Routing:` reminder (rules): taskType=FEATURE, depth=Full |
| D2 | Ship as opt-in mode inside the Electron app, not a separate product | CLAUDE.md "Electron first"; renderer already uses one `window.vscode` message channel (`apps/ptah-electron/src/preload.ts:20-30`) |
| D3 | Phased PRs P1-P4, Tailscale via `tailscale serve`, remote = desktop minus yolo | User, AskUserQuestion 2026-12-12 |
| D4 | Integration branch `feat/remote-browser-access` from `origin/main` (cbebb27f31); phase PRs target it and are merged by the orchestrator after green CI + clean review; final PR to `main` is left to the user | User answer "create a main feature branch first and then work of it and merge to it"; CLAUDE.md forbids agent merges into `main` |
| D5 | Branched from `origin/main`, not local `main` | Local `main` fast-forward aborted: uncommitted user changes to `CLAUDE.md` and `.gitignore` in the main checkout. Left untouched |
| D6 | Lanes `enabled`, approval mode `lane-review` | No stored preference; codex/grok/claude spawnable |
| D8 | Remote prompts may run in a session the desktop set to yolo; only selecting yolo is blocked (task-description Clarification 1) | User, AskUserQuestion 2026-12-12 |
| D7 | Run `research` in parallel with `plan` (not after plan-review) | Research is a codebase/tooling survey independent of requirement wording; saves one round trip. Architecture consumes both |
| D9 | Gate 1 round 1 = REVISE (codex, 14 findings: 3 blocking, 7 serious). Findings 1 and 3 spot-checked and confirmed. Revise round 1 sent to the plan lane (claude opus) | `task-description-review.md`; `file-settings-keys.ts:112`; RFC 6265 §8.5 |
| D11 | R-PG-04: between phases, sync `origin/main` into `feat/remote-browser-access` through a sync PR that targets the integration branch, merged only after green CI + clean review (same rule as phase PRs). No direct pushes, nothing merged into `main` | User merge authorization covers the integration branch only (D4); a PR keeps CI as the gate |
| D12 | Revision 2 (claude opus, 14/14 findings resolved, 0 rejected) sent to codex for Gate 1 round 2 | Spot-check: no `Set-Cookie` rule (task-description.md:430), SEC-24 (1183), R-P1-21 matrix (694) |
| D13 | Gate 1 round 2 = REVISE (7 resolved, 7 partial; new: 1 blocking, 4 serious, 4 moderate). Final revise round sent to a fresh claude opus lane (resume refused: account conflict). If round 3 still has open blockers, the coordinator decides at the cap; it does not run a third revise round | `task-description-review.md` round 2 |
| D14 | Gate 1 PASSED (lane-review): codex round 3 APPROVED revision 3. 5 non-blocking architecture notes carried into architecture (P3 stream proof, loopback listener-bound tokens, 180 s freshness = suspension, codexAutoApprove stays refused, P1 exit evidence) | `task-description-review.md` round 3 |
| D15 | Run design (U1–U4) and P1 architecture in parallel. Architecture owns host transport/security; it consumes the design spec only for UI wiring, which batches pick up after Gate 1.7 | Saves a round trip; disjoint outputs (`design-spec.md` vs `implementation-plan.md`) |
| D16 | Design uses an 8-character `XXXX-XXXX` pairing code, not 6 digits (coordinator brief error) | task-description.md SEC-05 (line 1361) |
| D17 | Gate 1.7 round 1 = REVISE (codex: 3 blocking, 7 serious, 2 moderate). Revision sent to a claude opus CLI lane (the designer subagent hit its context budget) | `design-spec-review.md` |
| D18 | Gate 1.7 PASSED (lane-review): codex round 3 APPROVED design-spec.md revision 3. Implementation notes in `design-spec-review.md` go into the UI batch briefs (B8b/B9). Rendered checks run later in Electron only | `design-spec-review.md` round 3 |
| D19 | Architecture lane delivered `implementation-plan.md` (B1–B10). Gate 2 review sent to codex. Tailscale is not installed on this machine: the P1 second-device exit check (plan §5.4) needs the user before the P1 PR merges | `implementation-plan.md` header, §2 note 5 |
| D20 | Gate 2 round 1 = REVISE (codex: 4 blocking, 8 serious, 2 moderate). F1 confirmed in code (replay recorder taps desktop RPC calls). Revision sent to a fresh claude opus architect lane (previous lane near its token budget) | `implementation-plan-review.md`; `ipc-bridge.ts:604-607` |
| D21 | Gate 2 round 2 = REVISE (7 resolved, 7 partial, 8 required revisions). Final revise round sent to a fresh claude opus architect lane. At the cap, the coordinator decides: remaining non-security items become batch-brief notes; an open security blocker stops the flow and goes to the user | `implementation-plan-review.md` round 2 |
| D22 | Gate 2 round 3 = REVISE with 4 findings, each with an exact required change. Both lane revise rounds used, so the coordinator wrote them into `implementation-plan.md` as binding overrides R4-1..R4-4, then sent a confirmation-only check of those 4 rules to codex. No user decision needed: the reviewer specified each change | `implementation-plan-review.md` round 3 |
| D23 | Gate 2 PASSED: codex confirmation APPROVED R4-1..R4-4 (R4-3 after one coordinator fix: salted `cid#` log references for client IDs). Planning set committed (0bb1302738). Implementation W1 = B1 on a codex lane | `implementation-plan-review-r4.md` |
| D24 | Repo git config has `user.name` = an email and no `user.email`. Commits pass the identity of the user's own `origin/main` commits per command (`git -c user.name=... -c user.email=...`); the user's git config stays unchanged | `git config --list --show-origin` |
| D25 | P1 merge prerequisite: S0/E1 (does `tailscale serve` keep `Host`?) must be measured on a Tailscale host; this machine has none. `unmeasured` blocks the merge (plan §6 B10 step 2). The user runs it before the P1 merge | plan §5.4, D19 |
| D26 | One `cid#` salt per process (R4-3): `rpc-handlers` owns `clientIdReference` (B4). `remote-access/log.ts` (B2) takes it by injection; B6 wires the real function. `remote-access` -> `rpc-handlers` is allowed, the reverse is not | `eslint.config.mjs:324-329`, plan §3.1 |
| D27 | B4 also guards `config:model-set`, because it writes `autopilot.enabled` | B4 lane report |
| D28 | Known interim failure: `apps/ptah-electron/src/di/rpc-surface.spec.ts` ("excludes nothing", "serves every method owned by the live manifest") fails until the Electron host profile registers `host.remoteAccess` (B6/B7). The B6/B7 briefs must make it pass. No push before then | `.ptah/tmp/p1-b8-jest.log`, B1 manifest entry |
| D29 | `remote-access` was missing from the Nx `lint`/`test` plugin includes (`nx.json`); fixed in the B2 commit so CI runs them. Coordinator ran `nx reset` once, which cleared the shared Nx cache (no data loss, slower next runs) | `nx show project` before/after |
| D30 | B10 reviews: UI review (codex) 12 findings, all fixed in ea09ea718a. Logic/security review (claude) 1 blocking (clearing a lane default resolves to yolo), 1 moderate, 5 minor: sent to a codex fix lane with the UI backend follow-up | `code-review-ui.md`, `code-review-logic-security.md` |
| D31 | Remote `always_allow` answers keep desktop behavior in P1 (user decision "same as desktop"); P2 decides whether to map it to allow-once or add rule creation to the remote ceiling | logic review finding 7, R-P2-03 |
| D32 | `ci.yml` runs only for PRs into `main` (no `workflow_dispatch`), so phase PRs into the integration branch get no CI. Without changing the shared workflow, the coordinator opened draft CI-mirror PR #1793 (same head, base `main`, "do not merge") as the CI gate for #1792; it closes after #1792 merges. Alternative for the user: add the integration branch to `ci.yml` | `.github/workflows/ci.yml:3-6` |
| D10 | Stopped a resume lane that routed to sonnet/low and respawned it on opus: the plan route is opus/xhigh, and the revision is security-critical | Gate 0.1 routing table below |

## Gate 0.1 routing (routeId 00c45106-1252-4140-b1e6-133656de84c4)

| Phase | do.tool | Executor | Confidence | decidedBy | Warnings |
| --- | --- | --- | --- | --- | --- |
| plan | ptah_agent_spawn | claude opus xhigh | low | evidence | cold-evidence, limit-unknown |
| plan-review | ptah_agent_spawn | codex gpt-6.3-astra medium | high | evidence | effort-below-policy |
| research | ptah_agent_spawn | codex gpt-6.3-astra low | low | limit | cold-evidence |
| architecture | ptah_agent_spawn | claude opus xhigh | low | evidence | cold-evidence, limit-unknown |
| arch-review | ptah_agent_spawn | codex gpt-6.3-astra medium | high | evidence | effort-below-policy |
