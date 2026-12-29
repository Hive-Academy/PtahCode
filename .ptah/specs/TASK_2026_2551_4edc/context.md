# TASK_2026_2551_4edc: attach to the user's open, signed-in Chrome

Third browser mode, next to the sandbox and the persistent profile
(TASK_2026_2543_3096, Track A). Start after Track A merges.

## Use case (user, 2026-12-19)
An agent works in the Chrome that is already open and signed in, for 30 minutes
and one site (Google Takeout). The sandbox window was useless, because the user
had to sign in again.

## First step
Test Chrome's consent path (`chrome://inspect/#remote-debugging`) on the Chrome
of the user (159.0.8154.112 on 2026-12-19). Nobody has proved it yet. Find out how
a client finds the endpoint, when Chrome asks, how long the consent lasts and what
Chrome shows. Read the findings of the branch `research/notebooklm-takeout`
(`.ptah/tmp` of its worktree). On 2026-12-19 at 22:43 it had only scripts for a
fixed port 9222 and no results.

## Requirements
- Use Chrome's own consent. Never start the everyday profile with a debugging flag.
- Work only in a tab that Ptah opens. Never close, pause, read or drive other tabs.
- Detach cleanly. Never close the browser and never kill its process, also after a
  crash, a timeout or the kill switch.
- One site, or a short exact list, for each grant.
- A mandatory time limit for each grant. Ptah detaches when it ends.
- A live indicator in Ptah while it is attached, with a stop control.
- Reuse the Track A policy, approval, credential field refusal and audit log. Only
  the user starts a grant, in the desktop app, never an agent.
- `accounts.google.com` and the other sign-in sites stay blocked for agents. The user
  does each password check.
- Downloads stay off unless the grant allows them. Takeout needs them.

## Known limits and traps
- The debugging connection reaches the whole browser. The site limit binds only the
  Ptah browser tools. An agent with shell access can use the same connection and
  reach every tab and account. Say this to the user before each grant.
- The Track A guard attaches to every new page at browser level and pauses it before
  it loads (`browser-request-guard.ts`). In the user's own Chrome this would touch
  his tabs. Attach mode needs a different way to limit popups.
- The Track A driver closes Chrome when the connection is lost. Attach mode must not.
