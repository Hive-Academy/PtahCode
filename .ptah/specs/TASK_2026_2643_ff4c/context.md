# Context: compact chat layout on small screens

Task: TASK_2026_2643_ff4c. Branch: fix/mobile-chat-layout.

## Problem
At about 390 px the chat view wastes height: a 44 px "Session details" row sits under
the app top bar, the composer has a toolbar that wraps to two rows plus a 44 px status
line under the card.

## Decisions
- "Small screen" is the existing `compact` breakpoint (`LAYOUT_BREAKPOINT_QUERIES.compact`,
  Tailwind variant `compact:`). No new breakpoint and no device names.
- Header: the Session details button floats over the end of the lane tabs row when one pane
  is shown. A split pane keeps the old separate row (pane controls own the corner).
- Composer: toolbar does not wrap on compact; MCP chip and peer-send move into the card top
  strip; the status line, the workspace/branch hints and the auth label hide on compact
  (the top bar subtitle already names workspace and account).
- Desktop and medium layouts unchanged (wide screenshot diff: only the session name differs).

## Visual check
Harness: `apps/ptah-electron-e2e/src/design-preview/mobile-chat-layout.shot.ts`
(opt-in, design-preview config). Output in `.ptah/tmp/mobile-shots` (git-ignored).
Measured at 390 px: header 143 px -> 99 px, composer 227 px -> 177 px, status row 44 px -> 0.

## Audit of other mobile screens (390 px, dark)
Settings, Tasks, Marketplace, Reviews, Thoth, Dashboard. See the PR body for the list.
