# Context: unsent text drafts in the remote browser client

## Design notes

- Scope: only the remote browser client (`VSCodeService.isRemoteClient`). The desktop app writes nothing new.
- Storage: one localStorage entry per chat, key `ptah.remote.drafts.v1.` plus the tab id, value `{ text, updatedAt }`.
  Tab ids are stored with the tab set, so they are stable over a reload. localStorage is per origin, so drafts are separate per host.
- Text only. Debounced write (300 ms), plus a flush on `visibilitychange` (hidden) and `pagehide`.
  The write reads the draft in memory at write time, so a late timer cannot bring back a sent draft.
- Restore: when a composer shows a tab that has no draft in memory. Never sent automatically.
- Limits: 7 days, 20 000 characters (above: memory only), 50 drafts (oldest out). Expired and invalid entries are removed when the app starts.
- Pairing: a page reads the device token once at start (memory only, never stored or logged) and uses storage only while the browser still
  holds the same token. After a new pairing or a sign-out in another tab, that page stores, restores and removes nothing more.
- Removal: send (also a send in flight, text and voice), clear or blank text, tab close, the bridge when the device token is removed
  (sign-out, revoked, expired, access turned off from this browser), and the pair page on a new pairing: both remove every key with the prefix and no other key.
- Two browser tabs on one chat: last write wins. A write or removal touches only its own chat.

## Accepted limits

- Removing a workspace folder leaves its drafts until they expire (7 days).
- Turning access off from the desktop keeps the token until the next connect; the drafts go with it. Text of a chat that was not opened since a reload
  is removed without a warning when that chat is closed. Text typed while no chat tab exists is not stored.
- Timing windows (reviews by Codex): (a) the token check and the storage call are two steps, so a pairing rotation in another tab exactly between them
  can let an old page touch a new pairing's draft of the same chat; eviction at 51 entries can drop a chat that another tab updated at the same moment;
  (b) with a mounted composer, text that was answered by voice or erased stays on disk until the next render (one frame; a page discard in that frame
  would bring it back); (c) if storage lets the pair page store the new token but makes the removal of the old drafts fail, the new pairing could restore
  the old text of the same chat. Each needs exact timing or a half-broken storage, in one browser of one user. Follow-up: a non-secret pairing generation
  in the keys, and removal of the old drafts before the new token is stored.
- The token is read when the draft store is created, not when the bridge connects.
- If the page dies during a send, text typed meanwhile is lost.

## Check

`apps/ptah-electron-e2e/src/remote-continuity/drafts.measure.ts` (run with `run-remote-continuity.sh drafts.measure.ts`): real paired browser, no model.
