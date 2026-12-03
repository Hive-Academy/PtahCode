# Context — TASK_2026_2375_45be

## Request (user, 2026-12-01)
"If a user has an access token and is working, what prevents him from accepting all runs and
edits?! Let's remove that [the worker refusal of yolo autopilot] and maybe we can see ways we
harden our machine integrations and tokens in a more systematic and refreshable way."

## Background
- Fleet machines gatsby, horus, chappie run `ptah-worker.service` (systemd user unit,
  `/opt/Ptah/resources/bin/ptah-worker serve --port 41873`).
- gatsby and horus have `~/.ptah/settings.json` `autopilot: {enabled: true, permissionLevel: "yolo"}`.
  Their workers start but never listen: `serve.ts` `requireManualApproval()` throws via
  `assertManualApprovalSettings` (worker-runtime `pending-permissions.ts:37-45`).
- The same check also runs before every `session.start` / `session.continue`
  (`serve.ts:349-351`).

## Part A — scope (implement now)
Remove the refusal of a persisted auto-approving autopilot level (`yolo`, `auto-edit`) at worker
start and before each remote turn. Remote turns then follow the worker machine's persisted
autopilot setting, the same as local turns.

## Part B — scope (design only, user review before any implementation)
`hardening-design.md`: systematic, refreshable hardening of worker tokens and machine
integrations (rotation, expiry, scoping, revocation, transport, audit).

## Execution
- Gate 0.1: lanes enabled (no stored preference; codex, antigravity, grok, kimi installed).
  Approval mode: lane-review. Routing reminder: CREATIVE/Full; overridden to FEATURE/Partial
  (code change in 5 files with known requirements) + RESEARCH design doc. See decisions.md.
- Implement lane: antigravity (roster p2). Research lane: antigravity (roster p4).
  Review: codex (roster p3, different family).
