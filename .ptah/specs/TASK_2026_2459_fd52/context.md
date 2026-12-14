# Context

## Source
Child session "#1791 visual follow-up", started by parent session
2bfbbb6d-2f49-4d01-86d1-805a09a48dd8. Worktree:
`fix-gemini-codex-api-cards-visual-followup-100ed727b935`,
branch `fix/gemini-codex-api-cards-visual-followup`.

Follow-up to merged PR #1791 (Gemini API and Codex API Settings cards). An Electron
visual review of HEAD b8da95155c scored 6.5/10. Fix all findings, open a PR against
main, take it through CI and review. The parent session merges; this session does not.

## Findings to fix
- S1: Fresh profile with no `~/.codex` must show a neutral first-run state ("No key
  saved" / "Not signed in"), not an error ("Check failed" / "Sign-in required").
  Reproduce first; fix in classification code and UI.
- S2: Overview tab "Used by" section fails in Antigravity (API) and Codex (API)
  drawers. Find whether new connection ids are unsupported by the used-by RPC; fix.
- M3: Cards without a status spine (Antigravity subscription, Codex subscription,
  Copilot, Kimi) are inset ~7px more than spine cards. Align avatar/text x-offsets.
- M4: "Check again" looks disabled in light theme (Codex API drawer). Confirm busy
  state vs. style bug; fix.
- M5: "Cancel" shows beside an empty disabled "Save key" in the Codex API key block.
  Hide Cancel when nothing to cancel.
- m6: Copy mismatch "No key saved" (card) vs. "No key stored" (drawer). Pick one term.
- m7: First Tab stop in the Gemini key block is the `<section>` container, not the
  field. Fix tab order; enlarge "Show API key" hit target if cheap.
- Also check (do not necessarily fix): payer labels in usage views.
- Also report only: Antigravity CLI may read credentials outside HOME, showing real
  quota data in an isolated Electron profile. File a GitHub issue if not already filed.

## Rules (from CLAUDE.md / task rules)
- Electron first.
- Agents never read, print or copy real keys.
- Do not touch the user's running app.
- No force push.
- Commit identity: one-time `-c user.name` / `-c user.email` from
  `git log -1 origin/main`.
- Privacy guard `scripts/check-home-paths.mjs`: no account names in paths.
- Focused verification only (`npm run verify -- --related` / `-t lint,typecheck -p`);
  lanes never run `npm run verify` or `nx`, only `npx jest`/`tsc`/`eslint` directly.
- After the PR opens, run another Electron visual review and fix findings before
  reporting to the parent.

## Gate 0.1 — CLI lanes
No stored lane-execution preference found (`ptah_memory_search` empty). A capable
lane is spawnable: `codex` CLI, confirmed room, 35% of weekly usage. Session rules
say lanes run "yolo". Decision: lanes **enabled**, no-preference default per
orchestration skill. Approval mode for document gates: not applicable (BUGFIX, no
plan/architecture doc phase) — implementation + review only.

## Classification
Type: BUGFIX. Depth: Partial (findings are enumerated and scoped; no unclear
requirements). Flow: implement -> review -> visual-review -> completion (no `plan`
phase for BUGFIX; parity-inventory not applicable, no surface replacement).
