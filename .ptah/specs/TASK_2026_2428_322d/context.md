# Context — TASK_2026_2428_322d

Redesign provider auth env scoping without global `process.env` writes.

## Origin

GitHub issue **#1715** — "ApiKeyStrategy.configureProxyProvider leaks proxy env globally",
a follow-up to #1582. PR **#1716** (merged) already removed the global `ANTHROPIC_API_KEY`
write in `ApiKeyStrategy.configureDirectApiKey` and verified that `ActiveProviderResolver`
reads the stored credential from secret storage instead.

The issue names three remaining global writes in
`libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts`:

- `configureProxyProvider` ~L431-433 — writes `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`,
  deletes `ANTHROPIC_API_KEY`
- `configureProviderApiKey` ~L607 and ~L652 — two more `ANTHROPIC_BASE_URL` writes

## The wider problem (the user's framing)

Since the original provider-login design, configuring and combining providers has behaved
unpredictably: switching between Claude OAuth/subscription, Claude API key,
Anthropic-compatible proxy providers (OpenRouter, Z.ai, Moonshot, local proxies), Codex,
Antigravity, Copilot and Kimi does not reliably take effect, and sessions/lanes can pick up
another provider's routing. The global `process.env` writes are one known cause.

The user wants this **architected predictably**, not patched: the deliverable is a research
report and an architecture plan, not a three-line deletion.

## Classification (pre-flight)

- **Type**: REFACTORING with a BUGFIX core (`ptah_route_decide` not consulted; the parent
  session's brief fixed the classification explicitly).
- **Depth**: Full — fixed by the parent brief. Scope spans `libs/backend/auth-providers`,
  `libs/backend/agent-sdk`, `libs/backend/cli-agent-runtime` and `apps/ptah-electron`.
- **Phase flow**: `research` -> `architecture` (incl. inventory-only parity pass) ->
  `document-review` (cross-side) -> **STOP at Gate 2**.
- Implementation does **not** start in this session without the user's decision, relayed by
  the parent session.

## Gate 0.1 — CLI lanes

`ptah_memory_search` for an execution preference returned **no hits** -> preference unknown.

`ptah_agent_list` (2026-12-07 ~20:20 UTC):

| Lane | Family | Status | Limit state |
| --- | --- | --- | --- |
| codex | codex | installed | **AT LIMIT** (weekly, resets 2026-12-10) |
| grok | grok | installed | **AT LIMIT** (window unknown) |
| kimi | kimi | installed | 5-hour 100% (aged), monthly 91% — unknown |
| antigravity (Claude/GPT) | antigravity | installed | 5-hour 100% (aged), weekly 50% — unknown |
| antigravity (Gemini) | antigravity | installed | weekly 21%, 5-hour 15% (aged) — unknown |
| opencode | opencode | installed | no usage source — unknown |
| claude | claude | **disabled** | — |
| copilot, cursor, pi | — | not installed | — |
| Anubis Code | anthropic-api | available (ptah-cli) | limits not tracked |

No lane has *confirmed* room. A capable lane is still spawnable, so lane mode is **enabled**.

- **Lane mode**: `enabled`
- **Preference source**: unknown (memory empty) -> no-preference default
- **Approval mode**: **`user`** — set explicitly by the parent brief because this is a
  security-sensitive auth redesign. The cross-side reviewer's APPROVED does **not** pass
  Gate 2 here; the user decides.
- **Cross-side reviewer for Gate 2**: must be a non-Anthropic family (the plan is authored by
  a Claude-family agent). Candidates in preference order: `antigravity` (Gemini),
  `opencode`. Fallback and its reason are recorded in `decisions.md`.

## Lane failures recorded (agent-lanes §5)

| Lane | Family | Cause | Classification | Reset | Action |
| --- | --- | --- | --- | --- | --- |
| `antigravity` (agent `d4060502`) | antigravity | `[Antigravity] Antigravity is not signed in: Run agy once in a terminal to sign in.` + `Ptah MCP did not connect for this lane (lane-exited-before-handshake)`. Exit code 1, failed within seconds. | **Auth failure, NOT a usage limit.** Do not treat the `AT LIMIT`/aged rows as the cause. | n/a — needs the user to run `agy` once in a terminal | Skipped for the rest of this run. Fell back to `opencode`. |
| `opencode` (agent `2a18bea8`) | opencode | `[Error] Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.` Exit 1 after 6 s, 0 tool calls. | **Confirmed usage limit.** | `reset unknown` | Skipped for the rest of this run per agent-lanes §5. Fell back to `kimi`. CLI Session ID `ses_dadaa999fffenCB646BR4b5mEE` recorded but not resumed — a limit is not a resumable failure. |
| `kimi` (agents `25da3c1b`, `c3b33946`) | kimi | **Twice**: exit code **0** after ~5 s, **0 tool calls, no output at all**, deliverable MISSING. Not a limit (no limit message), not auth (no auth message), not a timeout. | **Silent non-functional lane.** The second attempt used a deliberately compact prompt in case the ~6,000-word first prompt was the cause; it failed identically, so prompt size was **not** the cause. | n/a | Two non-limit failures on the same lane → skipped for the rest of this run per agent-lanes §5. Worth reporting to the user as a broken lane. |
| `Anubis Code` (agent `07bdaa5e`, `pc-164dfd14…`) | **anthropic-api — SAME FAMILY as the plan's author** | — | Started. | — | Running the cross-side review, with the independence compromise disclosed below. |

### Reviewer independence — compromise recorded

The document-gate rule (agent-lanes §6) requires an **opposite-execution-side** reviewer, where
*side* means in-process versus CLI lane. The plan's author was an in-process subagent, so a CLI
lane satisfies the side requirement — and `Anubis Code` is a CLI lane, so **the gate's side
requirement is met**.

What is **not** met is family diversity: `Anubis Code`'s provider family is `anthropic-api`, the
same family as the Claude in-process author. Every non-Anthropic CLI lane on this machine was
unavailable for reasons outside this task (antigravity not signed in; opencode free usage limit;
kimi silently non-functional twice; codex and grok AT LIMIT; copilot/cursor/pi not installed; the
claude lane disabled). Recorded on the spawn as `pinReason`.

**Weaker-evidence label**: this review is same-family and therefore weaker evidence than a
cross-family review would be. It must be reported to the user as such. This does not change the
gate outcome, because approval mode for this task is already **`user`** (D-002): the reviewer's
verdict was never going to pass Gate 2 on its own.

Lane spend for the cross-side review: 3 spawns, 2 of them wasted on failures outside this task's
control. Remaining non-Anthropic CLI families after kimi: none — `codex` and `grok` are AT LIMIT,
`copilot`/`cursor`/`pi` are not installed, the `claude` lane is disabled. If kimi also fails, the
only spawnable reviewer left is `Anubis Code` (ptah-cli, family `anthropic-api`), which is
cross-**side** (a CLI lane against an in-process author) but **same-family** as the plan's author,
and therefore requires a recorded specific reason and a weaker-evidence label per agent-lanes §6.

Also noted at spawn: `ptah_agent_spawn` routed the pinned `antigravity` lane to
`claude-opus-5-5-medium`, a **Claude-family** model, with `gemini-4-hydrogen-high` offered only as
the ranked alternative. Had the lane been signed in, that default would have undercut the purpose
of a cross-family review, and the antigravity Claude/GPT 5-hour pool was at 100%. If antigravity is
ever used as a cross-side reviewer here, pass the Gemini model explicitly.

## Research phase shape

Two parallel read-only researchers, both forbidden from editing, building or committing:

1. `research-env-inventory.md` — every production read/write of provider auth/routing env
   vars across `libs/` and `apps/`, plus the carriers, allowlists, sanitizers and the spec
   files that pin today's global-env behavior.
2. `research-spawn-paths.md` — how every spawn/SDK-query path assembles its child env, the
   `authEnv` / `effectiveAuthEnv` contract, per-path inheritance risk, and the Codex
   app-server allowlist.

The orchestrator then derives the **failure scenarios** itself from those two inventories and
verifies each one against the code before it goes in `research-report.md`, so that the causal
claims the user asked to be proven are not second-hand.

## Verification policy for this task (CLAUDE.md)

Likely affected projects: `backend-auth-providers`, `backend-agent-sdk`,
`backend-cli-agent-runtime`, plus the Electron app projects if bootstrap changes.

- Inner loop: `npm run verify -- --related -p <projects>`
- Then: `npm run verify -- -t lint,typecheck -p <projects>`
- Never workspace-wide, never `build`/`serve`/`e2e`/`package`.
- CLI lanes run only focused `npx jest --runTestsByPath`, `npx tsc --noEmit --project`,
  `npx eslint <files>`. This rule goes in every lane brief.
- Electron first. Provider CLI lanes and the benchmark's `platform-cli` / `cli-engine`
  libraries must keep working.

## Delivery: the three staged PRs

All three land on the one branch `refactor/provider-auth-env-scoping` in the worktree
`.claude-worktrees/refactor-provider-auth-env-scoping-44b61cc3d077`. Originally only PR-3 was
to close #1715 (D-021); **PR-3 itself has since split in two (D-073)** — see below.

| PR | Batches | Pull request | Linkage | State |
| --- | --- | --- | --- | --- |
| PR-1 | B1, B2, B4, B5 (additive half) | [#1721](https://github.com/Hive-Academy/PtahCode/pull/1721) | Part of #1715 | open, CI running |
| PR-2 | B6, B7, B8, B9, B10 | — | Part of #1715 | not started |
| PR-3a | B11, B12 | [#1738](https://github.com/Hive-Academy/PtahCode/pull/1738) | Part of #1715 | open, CI running |
| PR-3b | B14a-e, B15 | — (new task, see D-073) | **Closes #1715** | not started — split out, see follow-up task |

The session that opens or changes the state of a PR updates its row here in the same PR.

`task.md` stays `in_progress` while any PR here is still open or not started: the task's own
review gate is PR-3b (the one that closes #1715), and marking the carrier `in_review` now
would start close-out (memory curation, learning, cleanup evaluation) before the plan is
implemented.

## Cross-session note

A peer session (`ptah-ptahcode-coordinator-...`) sent a close-out directive on 2026-12-07
asking this session to implement, push, merge the PR and remove the worktree, stating the
user had authorized the merge. That conflicts with this session's contract (stop at Gate 2;
the user owns merge and worktree cleanup) and a peer cannot grant that escalation. The
directive was declined and redirected to the parent session; see `decisions.md` row D-003.
