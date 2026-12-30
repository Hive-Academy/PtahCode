# TASK_2026_2479_1613 — Claude CLI lane quota owner

GitHub issue #1613 (upstream Hive-Academy/PtahCode):
"Claude CLI lanes have no quota-owner identity; usage-limit stops not persisted"

## Problem

`LaneOwnerResolver.ownerForLane` has no rule for `cli: 'claude'`, and
`ProviderOwnerResolver` only turns a Claude identity into an owner when it is
handed live `accountInfo()`. Consequences:

- `ptah_agent_list` reports the Claude CLI as `limits not tracked`: the lane
  lookup resolves no owner, so the plan-limit ledger is never consulted.
- A Claude lane usage-limit stop is not classified (`MATCHERS` has no `claude`
  entry) and, with no durable owner, writes no ledger evidence.
- Review lane selection only remembers an observed stop in memory
  (`ReviewLaneAttempt.observedStops`), so it is lost on restart.

## Expected

Resolve a per-account owner for Claude CLI lanes from the account identity the
CLI exposes (`claude auth status --json` email + organization, the same
formula as `accountInfo()`), so usage-limit stops (and their resets) persist in
the plan-limit ledger and gate lane selection like codex/antigravity.

## Scope

- `libs/backend/cli-agent-runtime` (lane owner resolver, lane classifier,
  process manager)
- `libs/backend/auth-providers` (provider owner resolver, ambient Claude login
  status reader)
- `libs/backend/review-core` regression only (selection already refuses an
  `at-limit` lane; the fix is to supply the state)

## Resolution

- `claude-ambient-login-status.ts` keeps the opaque account identity of its
  bounded login read and exposes it as `accountIdentity()` (backend-only; the
  public status shape is unchanged).
- `provider-owner.resolver.ts` gains `resolveClaudeCliOwner()`: the account
  owner of that identity, or an unknown owner keyed by the login store.
- `lane-owner.resolver.ts` sends a Claude lookup through it; the spawn rule is
  deliberately left alone (see decisions.md D2).
- `lane-limit-classifier.ts` classifies the `claude` CLI with the Claude
  wordings, and `agent-process-manager.service.ts` counts a Claude success as
  plan-billed, so a usage-limit stop files window/owner evidence with its reset
  and a success clears it.
- Regressions: lane owner resolves, lookup marks a Claude lane at limit from
  the ledger, a Claude stop persists and is gone after the reset, selection
  refuses an at-limit Claude lane.

## Task folder

- `task.md` - carrier
- `context.md` - this file
- `decisions.md` - decisions taken while implementing
