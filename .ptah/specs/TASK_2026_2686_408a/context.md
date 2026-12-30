# Context: follow-ups for the Visual reports switch

Follow-up of `../TASK_2026_2652_d304/` (phase 2 PR 1 of the visual agent reports program). These
points came from the independent review of that pull request. Each is outside its scope or needs
its own decision.

## 1. Gate on the applied style (larger)

The gate (`visual-reports-gate.ts`) drops the switch text when the selected style NAME is
"Visual Reports", even when that style is not applied to the session. Then the session has
neither the style nor the switch text. Cases:

- the selected style file was deleted, renamed or shadowed (the selection stays, the activation
  returns no style);
- slash relaunch (`chat-slash-command-router.service.ts`): the style is resolved only with enhanced
  prompts, but `selectedStyleName` is always passed;
- a user style with the same name but other content.
  Also `visualReportsBlocked` in the store ignores `activeMissing()`.
  Direction: gate on "the applied style is the Visual Reports one" (pass the name only when a style
  field was produced), at the start, resume and slash call sites, plus the store.

## 2. Small points

- A failed write result reads `enabled` through `readVisualReportsEnabled`, which returns `false`
  when the read fails. A stored `true` then shows as off and the re-read is skipped.
- `setVisualReports` clears the shared `saving` flag in `finally`, so an overlapping style write
  loses its busy state early. Hard to reach through the UI.
- Every `refresh()` clears `visualReportsReady`, so the switch is disabled for a moment after a
  style save or delete. This is by design: a stale blocked or unblocked state must take no write
  while the list reloads (store spec "a later load is not ready until it resolves"). Keeping the
  switch enabled needs another guard for that case.
- The lane options spec asserts only that text the lane builder never imports is absent. Replace
  it with a check that fails when a lane builder is wired to the text.
- Slash router: `mainChat` has no `botId` term. A bot is blocked upstream by `botOwnershipGuard`
  (optional there). Add the term for symmetry with the resume path.

## Decisions already taken

- The new hint sentence stays in the shared ptah-ui hint (plan decision D3).
- `outputStyle:setVisualReports` stays `SHARED` in the remote capability registry, like
  `activate`, `save` and `delete`.
