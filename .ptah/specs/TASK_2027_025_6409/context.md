# Keep a pinned display in the page after a resize

A narrow (covering) view shows a display only after the user asked for it
(`DisplayDockState` `userOpened`). "Keep current view" (`setPinned`) did not set
that flag, so a pinned, agent-opened display left the page on a rotation to
portrait.

Fix: `setPinned(tab, true)` on an open dock sets `userOpened`; unpin keeps it;
`close` clears it. Spec: `display-dock.state.spec.ts`, "counts a pin on an
agent-opened display as asked for by the user".

One-PR task. Related: TASK_2026_2724_d581 (the remote display panel in the page).
