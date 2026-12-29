# Context: Fix the provider drawer layout and the Codex credential state (TASK_2026_2668_88d9)

GitHub issue: #1745. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

See the text description in the issue comments: the Codex credentials tab shows the CLI sign-in and an API key both as active without saying which one runs use; with a provider drawer open, its tab row is clipped, the Connections grid is cut off and card status text is truncated.

## Where in the code

- `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/`
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts`

## Acceptance

1. The Codex credentials tab says which credential Codex runs use.
2. With a drawer open, all drawer tabs are readable and the page behind it does not show clipped controls.
3. Connection card status text is readable at common window widths.
4. Visual check in Electron, both themes.

## Priority

P3, medium value.
