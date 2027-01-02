# Add the "Run on machine" picker to remote chat

## Goal

Add a "Run on machine" picker to the remote chat flow. This is PR 3 of the remote machines flow.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). The user approved adding the "Run on machine" choice to new chats as early as possible, for the next release (2 Jan 2027). Follows PR #2270 (TASK_2027_028_1095), program TASK_2026_2589_2d61.

## Acceptance

- In Electron, choose a non-default machine, start a remote chat and verify the session starts on that machine.
- The items in the "Not done, on purpose" section of PR #2270 that block PR 3 (batches/C1.md items 7-13) are fixed or unreachable. Check that list again once #2270 merges.
- Visual check in both themes; pull request CI passes.

## Next step

Wait for PR #2270 to merge, then plan the picker on top of it.
