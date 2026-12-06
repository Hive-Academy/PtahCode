# Implementation notes (K1 kanban column width)

## Files changed
- libs/frontend/tasks-ui/src/lib/components/board/task-column.component.ts: sizing moved to the host (the real flex item of the lanes container) via `hostClass()`. Expanded: `flex h-full min-h-0 min-w-[220px] flex-1 basis-0`. Collapsed rail: `flex-none`. The inner section drops `w-[242px]`, `flex-shrink-0` and `min-[1100px]:w-[220px]`, and uses `min-w-0 flex-1`. The 58px rail section is unchanged.
- libs/frontend/tasks-ui/src/lib/components/board/task-column.component.spec.ts: the fixed-width assertion became host `flex-1`, `basis-0` and `min-w-[220px]`, with no fixed widths on the section. The rail test also asserts host `flex-none`, not `flex-1`.
- task-board.component.ts: not changed. Its lanes container is already `flex items-stretch gap-3 overflow-auto p-4`.

## Choices
- Minimum column width is 220px. There is no max width, so lanes share the full board width. When fewer lanes are expanded they get wider, and the cards fill them.
- Cards: the card's parent is a `flex flex-col` scroll div, so `<article>` stretches to the column width. No change was needed.
- List view and task-card are untouched.

## Verify
- `npm run verify -- --related -p @ptah-extension/tasks-ui`: PASS (exit 0, the test task ran; no FAIL lines).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/tasks-ui`: PASS (exit 0).
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview`: PASS (exit 0).

## Not done
- No visual check in Electron and no screenshot.
