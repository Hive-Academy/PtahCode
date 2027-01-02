# TASK_2027_078_df44 — Spaces: ui/message and submit-prompt (P6)

Child of the program TASK_2027_047_5fc8 (phase P6). The plan is in
`../TASK_2027_047_5fc8/implementation-plan.md`, section "P6". Later phases P7
(main chat inside Spaces) and P9 (#2016 gaps) build on this contract.

## Purpose

An "ask about this" button inside a Space app fills the Space chat composer.
The app can never send to a model by itself. Nothing is sent until the user
presses Send.

## Contract (small, documented in `apps/ptah-docs/.../spaces/app-authors.md`)

App to Ptah requests (whitelist in `space-bridge.schemas.ts`):

- `ui/message`: MCP Apps params `{ role: 'user', content: TextBlock | ContentBlock[] }`.
  The text blocks are joined with a newline. Other blocks are ignored.
  Normalised to `{ prompt }`.
- `ptah/space/submit-prompt`: `{ prompt, path?, items?: [{ type, id, label }] }`.
- Limits: prompt 1 to 4000 characters (not only spaces), at most 50 items.
  Item `type`, `id`, `label` keep the selection limits.
- Result: `{ delivered: true }`. Error -32002 "Chat unavailable" when the Space
  cannot take a draft (no live instance, page closing, Space not the visible tab).
- Prompt requests share a limit of 1 a second, burst 3 (then -32000 "rate limited").
- The bridge makes no `chat:*` or other RPC call for these requests.

Host signals:

- `hostCapabilities.experimental['ptah.live/space']` is `{ version: 1, prompt: true }`.
- `hostContext.chatOpen: boolean` in `ui/initialize`; `ui/notifications/host-context-changed`
  carries `{ chatOpen }` when it flips.

Host handling (Space page and dock):

- The dock opens if hidden and its composer draft is filled. An existing draft
  is kept: the new text is appended after a blank line. The draft holds at most
  8000 characters; text that does not fit is ignored (a message being sent does
  not count). Requests go through a queue, so none is lost between renders.
- `items` become a pending chip ("N items from the app", with the full list in
  a `<details>`) that the user can remove. They are added to the snapshot selection of the next turn only, then
  cleared. They are cleared on a new launch.
- `path`, when given, is the location the prompt is about. It replaces the
  snapshot path for the next turn only.
- The composer does not take focus. A status line tells the user that the app
  added text.

## Out of scope

- Any change to `space-host.interface.ts` or `rpc-space.types.ts` (P5 and P9 own them).
- Sending the prompt, the main chat view (P7), #2016 gaps (P9).

## Verification

- Schema, bridge, frame host, page and dock specs (focused Jest).
- `tsc` for `shared`, `frontend/spaces`; `typecheck-templates` for the renderer.
- Electron capture of a filled composer, both themes.

## Review log

- Round 1 (two reviews): 4 Major (send in flight, single-slot draft, no cap or
  rate limit, hidden Space) fixed with the queue, the 8000 cap, the prompt bucket
  and the `visible()` guard.
- Round 2 (two re-reviews): separate items and path versions for the send guard,
  prefix strip only after an app append, in-flight text excluded from the cap,
  status text with counts, `<details>` item list, focus to the composer after
  Remove, docs corrections.
- Known and documented: a request whose text is dropped by the cap still opens the
  dock and sets its items and path; the app still gets `delivered: true`.
