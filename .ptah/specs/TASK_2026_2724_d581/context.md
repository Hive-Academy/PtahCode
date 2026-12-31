# TASK_2026_2724_d581: open the display panel in the page on a paired browser

Scope of this task: ONE pull request, G16-PR1. A paired remote browser has no detached Display window, so
"Open in display", a display chip or a report card showed a one-time banner and opened nothing. The panel
now opens in the page: a covering sheet with Close and "Keep current view" on a phone layout, a side column
on a wide layout. Only a user action opens the covering sheet; an agent display never covers the chat.
HTML reports show a calm note until a later PR gives them an isolated, access-checked path.

Relates to TASK_2026_2647_a572 (design documents: continuity, PWA, UX ideas, "Display slice").
The rest of the work (G12 hidden-tab guard, pending questions at boot, app-shell worker and manifest, local
notifications, pill and ladder, G16-PR2 report ticket, G16-PR3 workspace narrowing, and all follow-ups) moved
to a program task, created by the session that continues it. It is not tracked here.

## Decisions that shaped this PR

- No new RPC, route, file read or artifact read: a remote caller does and reads nothing more than before.
- Desktop Electron and VS Code do not change.
- The pill height in the shared display panel (libs/frontend/chat-ui) is not changed here.

## Checks and reviews

Related jest, lint, typecheck, template typecheck and preflight pass; real-browser measure at 390 and 360 px
in both themes (display-repro measure). Three independent Claude reviews, no Codex review.
