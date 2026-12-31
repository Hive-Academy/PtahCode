# TASK_2026_2724_d581: finish the remote website (G12) and the display in a paired browser (G16)

Relates to TASK_2026_2647_a572 (design docs: design-continuity, design-pwa, ux-ideas, "Display slice").
Decisions: D13 (reports and text files of the chat workspace only), D31 (local notifications only, no
content), D32 (installed app stores the app shell only), D33 (drafts: other branch), D38 (no browser
claim; a host rule later).

## Gap table (main 0e33df6ffc, from code reading; no real-browser run yet)

| Target | Evidence | Missing | PR |
| G16 chip "Open in display" | remote shows a one-time banner; ChatView has no in-page panel | in-page panel for a remote client | PR1 |
| G16 Markdown link | opens read-only Git panel via file:viewContent; policy applies | D13 narrowing, html/image/pdf viewer | later (security: narrows) |
| G16 HTML report | viewer loads only ptah-artifact://; no HTTP route | one-use ticket route | later (security: new read, needs user OK) |
| G12 hidden tab takeover | a hidden tab's retry connects and stops the live tab (4411) | visibility guard in bridge.js | PR |
| G12 pending questions on reload | only on reconnect | ask at boot | PR |
| G12 app shell worker + manifest | none; page CSP lacks manifest-src | sw.js, manifest, offline page | PR |
| G12 local notifications | none | fixed-text service | PR |
| G12 pill, ladder, not-live, disabled actions | modal at once | all | PR (after #2243) |

## PR plan (smallest useful first)

1. PR1 (G16): the remote page shows the display panel in the page (renderer only, no new access).
2. Hidden-tab guard, pending questions at boot, app-shell worker, local notifications, pill and ladder.
3. Security-gated parts wait for the front desk: artifact ticket route, D13 narrowing, pending
   permissions list.

## Decisions of the front desk (31 Dec)

- Order: G16-PR1, G12-T1, 6a, worker and manifest, notifications, pill and disabled actions, G16-PR2, G16-PR3.
- G16-PR2 (HTML reports): build it as the "Display slice" of TASK_2026_2647_a572 describes, unweakened
  (ticket bound to device, artifact and revision; 256-bit random; 60 s; one GET; device checked again at
  the GET; revoke drops tickets; sandbox without same-origin; no network in the artifact CSP; no-store,
  nosniff, no referrer; ticket path never logged). Needs a Claude security review and a Codex review.
  No other new remote read in that PR.
- G16-PR3 (D13): the chat's workspace is the folder the chat runs in, resolved on the host from the
  session id (worktree folder for a worktree chat). Unknown session or unreadable root: refuse.
  Secret files stay blocked.
- 6b (pending permissions list): not now; follow-up.
- T1 (hidden tab does not reconnect): approved; reconnect at once on becoming visible; own small commit;
  PR text states the trade-off (no notification from a hidden page after a drop).
- Public static files (sw.js, manifest, icons): no names, host versions or chat data.
- Real browser check: display-repro measure only, phone and desktop size, under the verify lock.

## G16-PR2 plan additions (front desk, 31 Dec; no code before the user agrees)

- The ticket URL answers only a request from the app's own iframe: `Sec-Fetch-Dest: iframe` and
  `Sec-Fetch-Site: same-origin`; anything else gets 404. A leaked link opened in its own tab has no parent
  frame-src, so the report could navigate away carrying data.
- A real-browser test shows that a report cannot send data out, including by navigating itself.
- Scope stays HTML reports only; reports of a session that is not live are not in this PR.

## G16-PR1 follow-ups (named in the PR text)

- L4: a column the agent opened disappears on a narrow resize even after the user worked in it.
- L5: a question or permission request can wait unseen under the sheet (own task).
- L7 / m4: the strip pills of the shared display panel are 28 px high on a phone (libs/frontend/chat-ui).
