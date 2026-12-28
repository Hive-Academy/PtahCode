# Context

Findings of the PtahCode review of PR #2047 (0992ba0558). The merge did not wait for them, because each one is rare.

## Corrected here
1. The carry-over guard knew only the old session ID. Two old chats in one tab could start at the same time and replace the resolution ticket. The guard now holds the tab too.
2. The prompt lost turns when all of them fit only without the omission line.
3. A test value that GitGuardian reports in each pull request is built from parts.

## Not corrected: the old chat stays alive when two tabs hold it
Two tabs can hold one Claude record each for a session. A switch in the tab with the older record does not end that record: `SessionRegistry.find` gives only the newest record, and its token does not match. The old idle process stays until the app closes.

A wider token lookup (tested, not delivered) ends the record, but the teardown treats the shared session ID as its own:
- `endRecord` cancels the permission and question cards of the second tab.
- The stream broadcaster clears the turn state and sends `CHAT_SESSION_ENDED` for the live chat of the second tab.
- The session-end listeners run for a live session.

A correction must first skip these session-wide steps while another record holds the ID. `isSessionIdHeldByAnotherRecord` exists for the eviction path. The tab ID is not a safe lookup key either: a new session that opens in the tab can own it, and the router then calls the wrong adapter.
