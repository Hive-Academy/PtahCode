# TASK_2026_2339_2b84 — Codex/OpenCode/Pi: remove private endpoints

Phase P4 of program TASK_2026_2337_6d89. Program folder (read-only, parent worktree):
`D:/projects/PtahCode/.claude-worktrees/provider-internal-apis/.ptah/specs/TASK_2026_2337_6d89/`.

## Classification

- Type: BUGFIX (remove private/unofficial calls, fix a lane-breaking defect).
- Depth: Partial. The parent already supplied exact file:line findings and an official-replacement
  recommendation for every item (`audit/openai-opencode-generic.md`,
  `replacement-openai-opencode-pi.md`). No `plan`/`architecture` phase needed. Flow used:
  `batch` -> `implement` -> `review` -> `tests` -> `completion`.
- `ptah_route_decide` is not listed in this session's tools; depth/type picked by the pack rules.

## Gate 0.1 — CLI lanes

- `ptah_memory_search` for an execution preference returned no hits.
- `ptah_agent_list`: codex confirmed room (66% weekly, ok). antigravity spawnable but unconfirmed
  limit (73% on a 5-hour window, not confirmed). opencode installed but currently broken for every
  lane start (`--auto` passed twice, item 7) — do not use an opencode lane until item 7 lands and is
  verified. grok and Kimi Code AT LIMIT. copilot, cursor, pi not installed.
- Decision: lanes = `enabled` (a capable lane is spawnable). Approval mode = `lane-review`
  (no document gates apply to this BUGFIX flow, so this only affects the code-logic review family
  choice below).
- Executor choice: all four implementation batches run as Task subagents (`backend-developer`,
  family `claude`) rather than CLI lanes. Reason: the work is many precise, line-level removals
  across interlocking files (Codex) and needs careful judgement calls (OpenCode Go HTTP-vs-CLI
  pick); subagents keep that controllable. The independent code-logic review instead uses a CLI
  lane (`codex`, confirmed room) so the reviewer family (`codex`) differs from every family that
  wrote code in the diff (`claude`), satisfying the cross-family review rule without spending the
  Task-subagent budget twice.

## Confirmed before delegating (orchestrator, read-only)

- `ensureTokensFresh` production call path: `apps/ptah-electron/src/di/provider-session-composition.ts:287-292`
  (`authLane.ensureTokensFresh`) calls `cliDetection.getAdapter(profile).ensureTokensFresh()` — the
  **CLI lane adapter** (e.g. `CodexAppServerLaneAdapter`, `AntigravityCliAdapter`), never
  `CodexAuthService`/`CodexHomeAuthService`. All other `ensureTokensFresh` hits for Codex are specs.
  Confirms finding 1: the direct OAuth-refresh facade (`codex-home-auth.service.ts:607-800`,
  `codex-auth.service.ts:67-68`) has no production caller. Safe to remove.
- `opencode-cli.adapter.ts:752` pushes `--auto` in `runSdk`; another call site also adds it
  (duplicate push -> CLI rejects with "2 occurrences"). Batch D locates and fixes both pushes.

## Batches (file-disjoint, run in parallel)

See `batches.md`.

## Proposed Removals (draft — batches fill in exact losses, final list goes to the user before push)

- Codex: direct OAuth HTTP refresh and `auth.json` rewrite (no production caller — pure removal,
  not a capability loss).
- Codex: private ChatGPT catalog HTTP fallback when the App Server is unavailable, and any
  private-only catalog metadata fields `model/list` does not carry.
- Codex: raw `auth.json` timestamp/bearer fields that `account/read` does not expose.
- OpenCode Go: automatic quota visibility for CLI-OAuth-only users who do not hold a Go API key
  (the documented route needs a user-supplied key; no documented way to mint one from the OAuth
  session). Lane owner attribution for Go quota needs a stored key binding instead of credential
  sniffing.
- Pi: auth status becomes `unknown` (not `signed-in`/`signed-out`) on Pi versions whose
  `pi auth check` does not support `--provider` or does not exist.

## Status

- Batches dispatched: see `batches.md`. Report after each batch lands and after the combined
  review/verify/push.
