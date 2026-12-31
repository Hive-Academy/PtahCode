# Context: unsent text drafts in the remote browser client

## Design notes
- Scope: only the remote browser client (`VSCodeService.isRemoteClient`). The desktop app writes nothing new.
- Storage: one localStorage key `ptah.remote.drafts.v1` (per origin, so per paired host). Entries by tab id: `{ text, at }`.
  Tab ids are persisted with the tab set, so they are stable over a reload.
- Text only. Debounced write (300 ms), plus flush on `visibilitychange` (hidden) and `pagehide`.
  The write reads the current value at write time, so a late timer cannot bring back a sent draft.
- Restore: when a composer shows a tab that has no draft in memory. Never sent automatically.
- Removed on send, on clear, on tab close, and by the bridge when the device token is deleted
  (unpair, sign-out, revoked, expired, access turned off).
- Limits: 7 days, 20 000 characters per draft (above: memory only), 50 drafts (oldest out).
- Two browser tabs: last write wins; each write re-reads the stored map, so other drafts are kept.

## Decisions and limits
- Drafts are removed when the device token is removed (bridge) and when a new pairing stores a token (pair page).
- A send in flight (composer and voice send) stops the stored copy until the send ends, so a discarded page cannot bring back sent text.
  If the page dies during a send, text typed meanwhile is lost; this is accepted.
- Writes need the device token in storage, so a late flush after sign-out writes nothing.
- Accepted limits: removing a workspace folder leaves its drafts until they expire (7 days); turning access off from the desktop
  keeps the token until the next connect (the drafts go with it); closing a chat that was not opened since a reload removes its
  draft without a warning; text typed while no chat tab exists is not stored.
- The e2e scenario is `apps/ptah-electron-e2e/src/remote-continuity/drafts.measure.ts` (run with `run-remote-continuity.sh drafts.measure.ts`).
- Accepted (Codex review, final code): (1) with two browser tabs on one origin, a tab that was paired earlier and finishes a send after another
  tab paired again can store its old text under the new pairing (the guard checks that a token exists, not which one);
  (2) the stored map is read and written in two steps, so another tab's write between them can bring back a removed entry of a
  different chat. Both need exact timing across tabs and stay inside one browser of the same user. Follow-up: a non-secret pairing id
  set at pairing and checked on every read and write, and one write per entry.
