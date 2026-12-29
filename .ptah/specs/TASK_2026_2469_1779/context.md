# Context

## Where the draft comes from

- `ComposerDraftStore` (`libs/frontend/chat/src/lib/services/composer-draft.store.ts`)
  is a root store: one `signal<Map<tabId, ComposerDraft>>`, cleared on `onTabClosed`.
- The only writer is `ChatInputComponent`
  (`libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts`):
  an `effect` calls `saveDraft()` when text, files or images change, and `ngOnDestroy`
  saves once more. Effects run on change detection, so the store lags the textarea by
  up to one frame.
- Several composers can be mounted at once (main chat view plus one per canvas tile,
  each `ChatViewComponent` embeds `ptah-chat-input`). Each composer tracks the tab it
  shows in `draftTabId`.

## Who reads the draft for a close

- `ChildTabCloseBlocker.blockerOf`
  (`libs/frontend/chat/src/lib/services/child-tab-close-blocker.service.ts`) returns
  `unsent-input` when the stored draft has text, files or images. It is the
  `extraBlocker` of `ChildTabCloseService.closeIfSafe` for:
  - `ChildTabsCloseRequestService.closeTabs` (host `session:childTabsClose` request),
  - the canvas rail confirm path (`canvas-rail-clear-finished.ts`:
    `railFinishedChildren`, `railClearCheck`, `closeFinishedChild`).
- `TabManagerService.closeTab` (the manual tab-close confirm) checks `tab.isDirty`,
  not the draft store. `isDirty` is never set to true in production.

## Prior discussion

CodeRabbit asked on PR #1775 to save the draft in `handleInput`. The maintainer
disputed it: the window is under one frame, and a forced `ApplicationRef.tick()` in
the shared blocker can throw NG0101 in a change-detection context. Issue #1779 records
the agreed follow-up: a synchronous flush owned by the composer, called by the blocker.

## Commands for this project

- Focused specs:
  `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
- Scoped gate: `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` and
  `npm run verify -- --related -p @ptah-extension/chat`.

## Original task text

# TASK_2026_2469_1779

- **Title**: Flush the composer draft before the child-tab close check
- **Issue**: GitHub #1779 (follow-up of #1775) - https://github.com/Hive-Academy/PtahCode/issues/1779
- **Project**: `@ptah-extension/chat` (`libs/frontend/chat`)
- **Branch**: `fix/composer-draft-flush`
- **Status**: in_review

## Goal

`ChildTabCloseBlocker.blockerOf(tabId)` reads `ComposerDraftStore`, but the store is
written by an effect in `ChatInputComponent` that runs on change detection. A close
request handled in the same frame as the last keystroke can see no draft and close the
tab, losing the text. The composer must expose a synchronous `flushDraft(tabId)` that
writes its current value to the store without an `ApplicationRef.tick()`, and the
blocker must call it before reading the draft.

## Acceptance (from the issue)

- A spec types text and requests a close in the same frame; the close is skipped with
  the draft reason (`unsent-input`).
- No `ApplicationRef.tick()` in the close path.
