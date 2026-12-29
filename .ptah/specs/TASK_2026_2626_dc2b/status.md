# Status: provider switch (TASK_2026_2626_dc2b)

Worktree `.claude-worktrees/provider-switch-context`, branch `feat/provider-switch-context`, base `origin/main` e4ca3afa7b.

## Done
- Host and renderer implementation, two rounds of independent logic review for each, and the fixes.
- Related tests, lint, typecheck (lib and spec) and the template check pass.
- Electron visual check of five banner states, both themes, two widths: `provider-switch-banner.shot.ts` with `design-preview.config.ts`.

## Remaining
1. CI and the pull request review.
2. A test with several tabs and real accounts.

## Known limits
- A turn or message that starts in the old chat while the new chat starts ends with the old session. A Claude to Claude-SDK switch logs no warning for it.
- A late notice of a closing Codex session can still reach the tab.
- If the end of the old session fails after a switch, its stream stays detached. Another tab that shows the old chat can then get no output.
- The late end of an older turn can refuse one switch as busy. The next click works.
- The redaction works with known patterns. `chat-carry-over-redaction.ts` lists its limits.

## With the Antigravity PR #2049
- Several tabs can show one session. `isBusy` finds the old session by its ID only, so a turn from any tab refuses the switch.
- `release` ends it only while its live record names the switched tab. A prompt from another tab moves the record to that tab. Another tab that only shows the chat resumes it with its next message.
- The carry-over abort in the renderer sends no `tabId` and no `stillDisplayed`, and must still end its session.

## Not tested
A real chat of each provider, a finished quota, a signed-out account, Windows.
