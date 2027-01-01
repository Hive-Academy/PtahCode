# Context: unsent text drafts in the remote browser client

## Design notes

- Scope: only the remote browser client (`VSCodeService.isRemoteClient`). The desktop app writes nothing new.
- Each chat has one localStorage entry keyed by `ptah.remote.drafts.v1.<uuid>.<tabId>`, where `<uuid>` is a UUIDv5 of `[pairingId, token]`. The value holds `text` and `updatedAt`, with an optional `sending: true` marker.
  Tab ids are stored with the tab set, so they are stable over a reload. localStorage is per origin, so drafts are separate per host.
- Text only. Debounced write (300 ms), plus a flush on `visibilitychange` (hidden) and `pagehide`.
  The write reads the draft in memory at write time, so a late timer cannot bring back a sent draft.
- Restore: when a composer shows a tab that has no draft in memory. Never sent automatically.
- Limits: 7 days, 200 000 characters per chat (above: memory only, and the composer says so), 1 000 000 characters for all chats of the pairing and 50 drafts. A new text that does not fit, also when the browser storage is full, is kept in memory only and its composer says so; drafts of other chats are never removed to make room. Expired and invalid entries are removed when the app starts.
- Pairing id: the pair page stores a random, non-secret id (`ptah.remote.pairingId.v1`, 32 hex characters) for each pairing. A page of an older pairing
  can only write under its own id, which a newer page never reads and removes at its start.
- Legacy pairing: a device that was paired before the id existed has a token only. Its pages derive the prefix from `[null, token]`, so they agree without a write. Only `pair.js` writes an id.
  Drafts typed before that do not exist (the feature is unreleased).
- Pairing: a page reads the device token and the pairing id once at start (the token in memory only, never stored or logged) and uses storage only while the browser still
  holds both. After a new pairing or a sign-out in another tab, that page stores, restores and removes nothing more.
- An accepted text or voice send, an accepted voice answer, or clearing the text to blank removes the matching draft immediately. Closing the chat discards its entry regardless of which page wrote it.
- The bridge clears all draft keys and the pairing id when it removes the device token (sign-out, revoked, expired, access turned off from this browser). On a new pairing, the pair page clears all draft keys before and after saving the new id and token. If a step fails the device remains unpaired and no new id or token stays.
- For two browser tabs on one chat, the last edit written wins. Changing only the send marker, saving the same text again or removing a draft requires the stored text to match what that page last read or wrote. This protects a different draft saved by the other tab.
- Starting a send marks the outgoing draft and keeps it in storage while the host decides. If the marked write fails, the previous copy stays, and the composer warns unless that copy is the same text. A rewrite of the same text during the send keeps the time of the mark. Edits made during a send are saved as usual. When the send ends, any remaining draft is saved immediately.
- After a reload, the composer restores a marked draft without sending it unless any loaded user message matches its trimmed text, has a timestamp at or after `updatedAt` and is not a bubble that the host never accepted (`PromptDeliveryStore`). A send that the host took just before the page died, without its answer, can therefore come back as a draft. This comparison uses the host and browser clocks. A slow host clock can bring back accepted text, and a fast one can make an earlier identical message look like acceptance.
- A failed or withdrawn voice send for a chat without a composer stores all the submitted words, unless the tab is gone or the user edited the draft since.
- On every successful authentication, including startup, the bridge reloads before starting or updating the renderer if the stored token differs from the socket's token. A running page also reloads on a token change in another tab or a reconnect with a different token or pairing id.

## Accepted limits

- Removing a workspace folder leaves its drafts until they expire (7 days).
- Turning access off from the desktop keeps the token until the next connect; the drafts go with it. Text of a chat that was not opened since a reload
  is removed without a warning when the user closes that chat; the automatic close of finished child chats skips it as unsent input. Text typed while no chat tab exists is not stored.
- Cross-tab races: the pairing check and the storage call are two steps. An old page that passed the check can still write once under its old id after a new
  pairing; nobody reads that entry, and the next page start removes it. Two pages that write at the same moment can pass the limits by one draft each.
- A voice send for a chat without a composer keeps stored text that the spoken words did not build on (the words must start with it and continue at a word boundary); the attachments of that draft go out with the words and leave it. Limits of that case (it needs a second page or composer that changed the text): a refused send followed by the end of voice stores the voice words over that text; a composer that binds during such a send can replace it with the voice draft.
- Restore of a marked copy reads the messages of the tab when the composer is created. Messages that are not loaded yet, or a message that waits in the follow-up queue, are not seen: the text then comes back in the composer (shown, never sent), so the user can send it twice.
- A send of an edit that has not reached the draft store yet (no save since the last keystroke) stores no marked copy of that edit when the store holds other text for the chat: after a refused send and a dead page, the older text comes back. With no text in the store, starting the send stores a marked copy.
- A message that the chat queues behind a running turn counts as accepted when it is queued. The follow-up queue is in memory only (same on main), so a page that dies before the queue drains loses it; the draft feature does not change that.
- Abandoned drafts hold their place until they expire, are cleared or their chat is closed; at the limits a new draft warns instead of displacing one. If browser storage is blocked or the pairing changes or ends, the composer keeps unsent edits in memory and warns that they will be lost on reload.
- A text that goes out and is too long or does not fit keeps the older copy of that chat until the send ends (a refused send then brings back the older text, not the longest one).
- Every write reads the other drafts of the pairing to keep the budget (up to 1 000 000 characters); it is a few milliseconds and happens at most every 300 ms.
- The token and the pairing id are read when the draft store is created, not when the bridge connects.
- Newer text kept by a voice send, then shown by a composer that returns while voice stays on, is replaced by the empty voice draft (same on main; see follow-ups).

## Check

`apps/ptah-electron-e2e/src/remote-continuity/drafts.measure.ts` (run with `run-remote-continuity.sh drafts.measure.ts`): real paired browser, no model.

## Follow-ups (same loss on main and on the mic-modes branch, so not part of this PR)

Found by running one probe spec on main (fbe0204e61), the mic-modes head (b68715dc91) and this branch. Each case asserts the wanted result, so a loss fails the test.

- Two composers on one chat (main view and a canvas tile): the second saves "Newer", then the sender's attachment list changes just before its send is accepted. The sender saves its old text over "Newer". Test idea: after acceptance, "Newer" is in the store and in the other composer after a remount.
- Same setup, but "Newer" is saved just before the sender starts its send. After the send the sender's emptied fields clear the store. Test idea: "Newer" stays after acceptance.
- Voice send for a chat with no composer: a newer text is kept, then a composer returns while voice stays on. The empty voice draft replaces the text. Test idea: the returning composer shows "Newer" and the store keeps it.
- Voice Cancel keeps part of the dictated words: until the next render the in-memory store holds the cancelled words (same on main). On disk they are removed at once (`replaceText`).

Fixed here because main did not have them (the branch caused them): a send settles by the sender's own last save, so a second composer's newer text stays; Cancel removes the stored cancelled words at once.
- Undo after a Cancel that kept no typed text: fixed here; the restored words are saved at once (spec: hide right after Undo).
