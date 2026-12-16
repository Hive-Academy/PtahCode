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
