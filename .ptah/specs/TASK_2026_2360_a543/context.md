# TASK_2026_2360_a543 — false "Connected" on a clean profile (issue #1543)

Worktree: `D:\projects\PtahCode\.claude-worktrees\provider-false-connected` (branch `fix/provider-false-connected`, base `b934407ac`).

## Issue summary

On a clean profile (fresh user-data-dir, empty HOME, no Claude or Antigravity credentials; Claude, Codex and Antigravity CLIs installed):
- Onboarding → Providers: Claude and Antigravity cards say "Connected"; Check connection says "Connected & verified".
- Onboarding → Main connection: Antigravity "Ready" / "Yes. Antigravity is signed in."; Claude "Not signed in" (disagrees with the Providers card).

Expected: "Connected" / "signed in" only after a real credential check passes; the same state on every screen.

Reporter's likely causes (not confirmed):
- Claude: the connection check uses CLI availability (binary installed) instead of a sign-in probe (`provider-connection-card.component.ts` ~l.65 shows Connected after a positive probe).
- Antigravity: on Linux, `libs/backend/auth-providers/src/lib/quota/readers/antigravity-sign-in.ts` returns unknown when it finds no keyring / `cli.log`, and the adapter treats unknown as signed in.

## Notes

- The report was built from about `c61b166a5`, before #1538 (P5) merged. #1538 added `authenticationCheckedOnOpen` / `authentication-deferred` for Antigravity. Check what remains on `main`.
- Open PR #1554 (P1 Copilot) changes the same connection-check area (`connection-check.ts`, `provider-session-composition.ts`, `providers-connection-setup.service.ts`). Keep this fix small to limit conflicts.
- Do not touch setup-wizard files without asking the release coordinator session. Do not touch `publish-electron.yml`, `electron-builder.yml` or the `apps/ptah-electron/package.json` version. Ask the coordinator for a number before any new migration.
- Owner usage rule (program decision 4): a pre-session probe must be an official zero-model-turn probe, never a billed prompt.
