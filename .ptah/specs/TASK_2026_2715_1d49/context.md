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
- Removal (in the same call, not at the next render): send (also a send in flight, text and voice), an accepted voice answer, erasing the text, clear or blank text, tab close, the bridge when the device token is removed
  (sign-out, revoked, expired, access turned off from this browser), and the pair page on a new pairing (it removes the old drafts before it stores the new token; if that fails the device is not paired): both remove every key with the prefix and no other key.
- Two browser tabs on one chat: last write wins. A write or removal touches only its own chat.

## Accepted limits

- Removing a workspace folder leaves its drafts until they expire (7 days).
- Turning access off from the desktop keeps the token until the next connect; the drafts go with it. Text of a chat that was not opened since a reload
  is removed without a warning when that chat is closed. Text typed while no chat tab exists is not stored.
- Cross-tab races (Codex review; follow-up: a non-secret pairing generation in the keys): the token check and the storage call are two steps, so a
  pairing rotation in another tab exactly between them can let an old page touch a new pairing's draft of the same chat; eviction at 51 entries can
  drop a chat that another tab updated at the same moment. Each needs exact timing across two tabs of one user in one browser.
- Rotation of the pairing between the old drafts' removal and the new token on the pair page: another tab bound to the old pairing can write once in that
  window (same class as the token check race above).
- After a voice answer or send, a newer edit that is only the beginning of the sent words (for example "us" while "use" went out) loses its stored copy;
  the text stays in the composer. This fails safe: sent text never stays on disk.
- The token is read when the draft store is created, not when the bridge connects.
- If the page dies during a send, text typed meanwhile is lost.

## Check

`apps/ptah-electron-e2e/src/remote-continuity/drafts.measure.ts` (run with `run-remote-continuity.sh drafts.measure.ts`): real paired browser, no model.
