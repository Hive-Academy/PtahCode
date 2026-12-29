# TASK_2026_2526_e366 — Auto-clear terminal child sessions (epic P5)

Epic: TASK_2026_2512_e30c (task carrier hardening), phase P5.

## Goal

Add an opt-in setting (default off) beside `session-child-settings.ts`. After a child session
result is delivered to its parent, the host runs one idempotent check. If the child is finished
and safe to clear, the host calls `clearFinishedAndCloseTabs` for that child only.

## Conditions (all must hold; any failure means: do nothing)

1. Setting `ptah.agentSessions.autoClearFinished` is `true` (default `false`, boolean, validated
   like the other settings: a non-boolean falls back to `false`).
2. The latest turn is successful (verdict success, not failed, blocked, awaiting-permission).
3. `lastCompletion.delivered === true` for that latest turn (delivery confirmed). No
   `heldCompletion`.
4. The child record is terminal (`terminalStatus` set, not live, not retiring, no runtime, not
   a startup row that is not `failed`).
5. No pending work and no pending handoff (no handoff owner/successor in flight; not handed off).
6. Identity recheck right before clearing: parent session id, child session id and turn number
   are the same as at the start of the check.
7. Never clear failed, blocked, awaiting-permission or handed-off sessions.

## Rules

- Only the coordinator commits and pushes. Lanes never run `git commit`, `git push` or PR commands.
- Focused checks only (see CLAUDE.md): `npx jest --config <project>/jest.config.ts --runInBand
  --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`,
  `npx eslint <files>`. No `npm run verify`, no `nx`, no build.
- No UI change. The setting is file-settings only. Document it in
  `apps/ptah-docs/src/content/docs/agents/agent-sessions.md` (settings table).
- Do not touch `.ptah/specs/**` other than this folder.
