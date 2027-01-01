# Context: unsent text drafts in the remote browser client

## Design notes

- Scope: only the remote browser client (`VSCodeService.isRemoteClient`). The desktop app writes nothing new.
- Storage: one localStorage entry per chat, key `ptah.remote.drafts.v1.<uuid>.<tabId>`, where `<uuid>` is a UUIDv5 of `[pairingId, token]`, value `{ text, updatedAt }`.
  Tab ids are stored with the tab set, so they are stable over a reload. localStorage is per origin, so drafts are separate per host.
- Text only. Debounced write (300 ms), plus a flush on `visibilitychange` (hidden) and `pagehide`.
  The write reads the draft in memory at write time, so a late timer cannot bring back a sent draft.
- Restore: when a composer shows a tab that has no draft in memory. Never sent automatically.
- Limits: 7 days, 200 000 characters per chat (above: memory only, and the composer says so), 1 000 000 characters for all chats of the pairing and 50 drafts (the oldest go first, also when the browser storage is full; a draft marked "being sent" goes last). Expired and invalid entries are removed when the app starts.
- Pairing id: the pair page stores a random, non-secret id (`ptah.remote.pairingId.v1`, 32 hex characters) for each pairing. A page of an older pairing
  can only write under its own id, which a newer page never reads and removes at its start.
- Legacy pairing: a device that was paired before the id existed has a token only. Its pages derive the prefix from `[null, token]`, so they agree without a write. Only `pair.js` writes an id.
  Drafts typed before that do not exist (the feature is unreleased).
- Pairing: a page reads the device token and the pairing id once at start (the token in memory only, never stored or logged) and uses storage only while the browser still
  holds both. After a new pairing or a sign-out in another tab, that page stores, restores and removes nothing more.
- Removal (in the same call, not at the next render): send (also a send in flight, text and voice), an accepted voice answer, erasing the text, clear or blank text, tab close, the bridge when the device token is removed
  (sign-out, revoked, expired, access turned off from this browser), and the pair page on a new pairing (old drafts out, new id, new token, old drafts out again; if a step fails the device is not paired and no new id or token stays).
  Both remove every key with the prefix; the bridge also removes the pairing id. No other key is touched.
- Two browser tabs on one chat: last write wins. A write or removal touches only its own chat.
- One rule for what is stored: the entry holds the newest unsent text. A page removes only text that it wrote or read itself, and only the text of a send in flight is special: its stored copy is marked "being sent" and stays until the host answers. An accepted send removes it. If the page dies and the host refused the send, a reload brings the text back into the composer (shown, never sent), unless the loaded chat shows it as its last message of the user, sent since it was stored. So a late acknowledgement of a send cannot delete a newer edit of another tab, and text typed during a send is stored.
- A failed or withdrawn voice send for a chat without a composer stores all the submitted words, unless the tab is gone or the user edited the draft since.
- A running page follows its pairing: after a sign-out or a new pairing in another tab, or a reconnect with another token or pairing id, the bridge reloads the page before it re-synchronises.

## Accepted limits

- Removing a workspace folder leaves its drafts until they expire (7 days).
- Turning access off from the desktop keeps the token until the next connect; the drafts go with it. Text of a chat that was not opened since a reload
  is removed without a warning when that chat is closed. Text typed while no chat tab exists is not stored.
- Cross-tab races: the pairing check and the storage call are two steps. An old page that passed the check can still write once under its old id after a new
  pairing; nobody reads that entry, and the next page start removes it. Eviction at 51 entries can drop a chat that another tab updated at the same moment.
- A voice send for a chat without a composer keeps stored text that the spoken words did not build on (the words must start with it and continue at a word boundary); the attachments of that draft go out with the words and leave it. Limits of that case (it needs a second page or composer that changed the text): a refused send followed by the end of voice stores the voice words over that text; a composer that binds during such a send can replace it with the voice draft.
- Restore of a marked copy reads the messages of the tab when the composer is created. Messages that are not loaded yet, or a message that waits in the follow-up queue, are not seen: the text then comes back in the composer (shown, never sent), so the user can send it twice.
- A send whose text has not reached the draft store yet (no save since the last keystroke) has no marked copy: a refused send and a dead page lose that text.
- A message that the chat queues behind a running turn counts as accepted when it is queued. The follow-up queue is in memory only (same on main), so a page that dies before the queue drains loses it; the draft feature does not change that.
- Drafts that another chat loses because a new draft needs their room are removed without a notice in that chat. A blocked storage, or a page whose pairing is gone, stores nothing and shows no notice.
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
