# Status: provider switch (TASK_2026_2626_dc2b)

Worktree `.claude-worktrees/provider-switch-context`, branch `feat/provider-switch-context`, base `origin/main` e4ca3afa7b.

## Done
- Host and renderer implementation, two rounds of independent logic review for each, and the fixes.
- Related tests, lint, typecheck (lib and spec) and the template check pass.
- Electron visual check of five banner states, both themes, two widths: `provider-switch-banner.shot.ts` with `design-preview.config.ts`.

## Remaining
1. CI and the pull request review.
2. The two sections below.

## Known limits
- A turn or message that starts in the old chat while the new chat starts ends with the old session. A Claude to Claude-SDK switch logs no warning for it.
- A late notice of a closing Codex session can still reach the tab.
- The redaction works with known patterns. `chat-carry-over-redaction.ts` lists its limits.

## After the Antigravity PR (TASK_2026_2622_4f8a) is in `main`
- That PR lets several tabs show one provider session. `ChatCarryOverOldSession.release` must then end the old session only when no other open tab shows it. The peer PR has a host check for this (`hasOtherBoundTab`; the final name comes from the peer). A busy session is already kept.
- `findLiveChatSessions` reports one tab for each session (the current stream tab), not every bound tab. `isBusy` and `release` match on that tab today. Change both: find the session by its ID only, then decide with the tab bindings. Without this, `isBusy` can miss a running turn when another tab is the stream tab.
- That PR adds optional `tabId` and `stillDisplayed` to `ChatAbortParams`. The carry-over abort (`provider-carry-over.service.ts`) sends neither on purpose and must still end its session.
- Both branches add one export line to `agent-sdk/src/index.ts`. Keep both.

## Not tested
A real chat of each provider, a finished quota, a signed-out account, Windows.
