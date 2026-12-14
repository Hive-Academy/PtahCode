# Phase C 390x844 Real-Remote-Client Visual Review — TASK_2026_2466_f5f4

Scope: the orchestrator asked whether Batch 25 (responsive/phone-width fixes) is required
before PR C. This review answers that by pairing a **genuine separate browser** (not
Electron's own window, not a DevTools device-emulation toggle) to the real built app over the
real loopback pairing exchange, at a fixed 390x844 viewport, and inspecting the real remote
chat UI for overflow/clipping.

Worktree: `.claude-worktrees/feat-remote-access-p2-phase-c` (branch
`feat/remote-access-p2-phase-c`). No file under the Batch 17-24 list was edited. No commit was
made. The throwaway spec used to drive this check
(`apps/ptah-electron-e2e/src/visual-parity/phasec-390-throwaway.spec.ts`) was deleted after the
run; `git status --porcelain` for `apps/ptah-electron-e2e/src/visual-parity/` is clean.

**Note for the coordinator (not mine to act on):** while this review was running, this shared
worktree picked up an unstaged change to `libs/backend/remote-access/src/lib/store/remote-upload-store.ts`
(221 insertions / 71 deletions, retention-constant and type changes) and a new untracked file
`.ptah/specs/TASK_2026_2466_f5f4/retention-redesign-addendum.md`. I did not create or edit
either — I never opened that store file for writing, and I did not write that addendum. This
looks like concurrent work from another process in the same worktree during this review. Please
confirm who owns that change before it is swept into the same commit as this review's artifacts.

## Procedure actually followed

1. Fresh build under the verify lock: `node scripts/verify.mjs --exec --task phasec-390-build --
   npx nx run-many -t build-dev copy-renderer-dev -p ptah-electron --parallel=1`. `2 tasks: 2
   succeeded`, 0/2 cache hit (fresh), 6.7s. Log: `.ptah/tmp/visual/build.log`.
2. Launched the real built app through `launchPtah`/`waitForPtahRenderer`
   (`apps/ptah-electron-e2e/src/support/electron-launcher.ts`) against a fresh isolated
   profile/sample-repo/SQLite DB (`prepareDocsProfile()` + `createDocsSampleRepo()` from the
   docs-fixtures harness).
3. In the real Electron window: Settings → `[data-testid="remote-access-switch"]` (enabled) →
   `[data-testid="remote-access-pair-device"]` → read `[data-testid="remote-access-pairing-code"]`.
4. **Finding during this step** (see "Scope-selection note" below): the pairing panel's active
   code defaulted to the **tailnet** scope (`https://<host>.ts.net:<port>`), not loopback, even
   though the task only turns on loopback-reachable remote access. Pairing the loopback-origin
   browser against that code is correctly rejected by the host (`400 Code not accepted`) — this
   is the scope-explicit behavior from `d4e7763cdb`/`b3b35455bd`, not a regression of the
   pairing-rejection bug the task warned about. Clicking `[data-testid="remote-access-pair-scope-loopback"]`
   ("This computer") switches the active code to the loopback URL, and that loopback-scoped
   code paired successfully every time. No STOP/blocker condition was hit once the correct
   scope was selected.
5. Opened a genuine separate `chromium.launch()` context (not `_electron`) with viewport fixed
   to `{ width: 390, height: 844 }` from creation. Navigated to `<loopbackUrl>/pair`, filled
   `#pair-code`, submitted via `#pair-submit`. Confirmed real success: navigation away from
   `/pair` to `/` on the same loopback origin (`window.location.replace('/')` in `pair.js`), then
   walked the app's own real first-run flow in that tab (fresh profile → `ready-continue-anyway`
   → `ready-settings-skip` → `onboarding-back-to-chat` → `canvas-hero-new-session` → overlay
   "Create") to reach a real chat session with `[data-testid="chat-composer"]` visible. This is
   normal first-run behavior (no provider connected, no session yet) for any client, desktop or
   remote, on a throwaway profile — not something specific to the remote path.
6. Captured dark theme (`anubis`) for 3 of the 4 required views at 390x844: chat view with
   composer, attachment tray with one real-uploaded file + one real-uploaded image, and the
   autopilot popover. Each via `document.documentElement.scrollWidth` vs `clientWidth`.
7. Attempted the permission-request-card capture via the documented fallback (real component
   handle: `ng.getComponent(document.querySelector('ptah-chat-view'))` →
   `comp.chatStore.permissionHandler.handlePermissionRequest(...)` +
   `.attachPromptTargets(id, [comp.resolvedTabId()])`, the same public API
   `StreamRouter`/`ChatMessageHandler` use in production) — injection reported `ok: true` with a
   real `tabId`, but see "What I could not verify" below.
8. Attempted the light theme (`anubis-light`) sweep of all 4 views: **blocked** by test-automation
   flakiness, not a product defect — see below.

## Gap-close follow-up (same worktree, same task)

The two gaps above were test-harness limitations, not product defects, and are now closed.
Root cause of both: the autopilot popover's backdrop
(`ptah-native-dropdown`'s `role="presentation" class="fixed inset-0 z-40"` element,
`libs/frontend/ui/src/lib/native/dropdown/native-dropdown.component.ts:80-87`) was never
reliably dismissed by an `Escape` keypress. A leftover backdrop from the autopilot step covers
the *entire* viewport (not just the popover), so the next click — whether it was meant for the
theme-toggle trigger or anything else — lands on the backdrop instead and is silently absorbed
by its own dismiss handler. That is why the permission-card capture still showed the autopilot
popover, and why the whole light-theme sweep never got past "click the theme tile."

Fix applied: close the backdrop by clicking it directly
(`page.locator('[role="presentation"].fixed.inset-0.z-40').click({ position: { x: 5, y: 5 } })`,
which dispatches `handleBackdropClick()` → `closeDropdown()` → `isOpen=false`, tearing the whole
`.ptah-dropdown-layer` — backdrop included — out of the DOM), then asserting the backdrop is
actually gone with `page.waitForSelector(selector, { state: 'detached' })` before doing anything
else. A fallback (re-open via the `composer-approval-chip` trigger, then re-click the backdrop)
covers the case where the first click raced the open animation. This was re-verified with a
fresh separate `chromium.launch()` browser, paired again over the real loopback exchange (a new
pairing code each run; the prior code is single-use), at 390x844, against a freshly rebuilt app
(`node scripts/verify.mjs --exec --task phasec-390-gapclose-build -- npx nx run-many -t
build-dev copy-renderer-dev -p ptah-electron --parallel=1`, 2/2 succeeded, fresh, 44.4s).

9. With the backdrop-detach wait in place: opened the autopilot popover, screenshotted it,
   closed it via the fix above (confirmed detached), then injected the permission request via
   the same real API as before
   (`ng.getComponent(document.querySelector('ptah-chat-view')).chatStore.permissionHandler
   .handlePermissionRequest(...)` + `.attachPromptTargets(id, [tabId])`) and screenshotted the
   result — this time with nothing covering it. Responded Deny (via the card's real Deny button,
   not a store call) so it did not linger into the theme switch.
10. Switched to light theme through the real UI: clicked the theme-toggle trigger
    (`aria-label="Change theme"`, `libs/frontend/chat-ui/src/lib/atoms/theme-toggle.component.ts`),
    clicked the "Light" category tab, clicked the `anubis-light` tile
    (`[data-theme="anubis-light"]`), then pressed `Escape` to close the panel (this one is a
    native HTML `popover="auto"` element with no custom backdrop, so native light-dismiss is
    reliable on its own — confirmed by waiting for the panel to become hidden). Repeated the
    same 4-view capture sequence (chat+composer, attachment tray with a second real file + real
    image, autopilot popover open→closed-via-the-fix, permission card injected fresh) at
    390x844.
11. Every one of the 8 captures (4 views × 2 themes) passed the
    `document.documentElement.scrollWidth === clientWidth` check and was visually inspected —
    see the pass/fail table below.

## Pass/fail table

| View                          | Theme | Screenshot                               | Result |
| ------------------------------ | ----- | ----------------------------------------- | ------ |
| Chat view + composer            | Dark  | `phasec-390-chat-dark.png`                 | PASS — no horizontal overflow (`scrollWidth 390 === clientWidth 390`); visually clean |
| Attachment tray (file + image)  | Dark  | `phasec-390-attachments-dark.png`          | PASS — both chips (`note.txt`, `pixel.png`) render side by side inside the 390px composer, no overflow, no overlap |
| Autopilot popover               | Dark  | `phasec-390-autopilot-dark.png`            | PASS — popover fits inside 390px width, buttons full-width, "Not available from a remote browser" text wraps correctly, Full Auto correctly remote-gated |
| Permission request card         | Dark  | ~~`phasec-390-permission-dark.png`~~ superseded by `phasec-390-gapclose-permission-dark.png` (+ `-crop.png`) | PASS (gap-close re-run) — autopilot popover confirmed closed (backdrop detached) before injection; card renders cleanly: header row (lane/tool/description/expiry badges, `flex-wrap text-[11px]`) wraps to two lines at 390px without clipping — the description truncates with `…` by design (`truncate` + `title` tooltip, not a defect); action row (`Allow`, `Deny`, `Deny with message…`) stays on one row, no wrap, no overflow |
| Chat view + composer            | Light | `phasec-390-gapclose-chat-light.png` | PASS — `anubis-light` applied via the real theme-toggle UI; no horizontal overflow; composer, attachment chips, send button all render correctly on the light palette |
| Attachment tray                 | Light | `phasec-390-gapclose-attachments-light.png` | PASS — a second real file + real image attached on top of the carried-over pair from the dark pass (4 chips total: 2×`note.txt`, 2×`pixel.png`); all four stack/wrap inside the 390px composer with no overflow or overlap — a stronger check than the original single-file+single-image case |
| Autopilot popover                | Light | `phasec-390-gapclose-autopilot-light.png` | PASS — popover fits inside 390px width on the light palette, "Skips all permission prompts — best for trusted tasks." and "Not available from a remote browser" both wrap correctly, `Enable Autopilot` button spans full width, Full Auto still correctly remote-gated |
| Permission request card         | Light | `phasec-390-gapclose-permission-light.png` (+ `-crop.png`) | PASS — same header/action-row layout as dark, correct contrast on the light palette, no clipping or wrap-induced overflow |

Viewports opened: one — 390x844, fixed at context creation, never resized after load (per the
task's instruction). This is the only width audited in this pass; no intermediate/wide
comparison was in scope for this specific question.

## What I could not verify, and why (test-harness limitation, not a product finding) — RESOLVED

*Original finding, kept for the record:* the autopilot popover's backdrop
(`role="presentation" class="fixed inset-0 z-40"`, `ptah-native-dropdown`) was not reliably
closed by an `Escape` keypress under Playwright automation, even with a backdrop-click
fallback. Because that backdrop covers the whole viewport, the leftover element silently
absorbed the next click (whatever it was aimed at), which is why the permission-card capture
still showed the autopilot popover, and why the light-theme sweep never got past clicking the
theme tile.

*Resolution (this follow-up pass):* click the backdrop directly and **wait for it to detach**
(`page.waitForSelector(selector, { state: 'detached' })`) before doing anything else, with a
re-open/re-click fallback for the rare case where the first click races the open animation. This
is a genuine fix, not a workaround that only unblocks the test: it reproduces exactly what a
real phone user does (tap outside the popover) and confirms, rather than assumes, that the tap
actually closed it. With that fix in place:

- The permission-card screenshot now shows the card itself, with the autopilot popover
  confirmed gone (backdrop element count = 0) immediately before the screenshot, in both
  themes.
- All four light-theme (`anubis-light`) captures completed — see the pass/fail table.

Nothing here was a product defect: the backdrop is ordinary overlay-dismiss-on-tap
infrastructure, and a real phone user tapping outside the popover closes it the same way my
fixed script does. No defect was manufactured to fill the original gap; it has instead been
closed with real evidence.

## Findings

**No overflow/clipping defects found** in the three views I could reliably capture and inspect
(chat view, attachment tray with two real chips, autopilot popover), both by the
`scrollWidth`/`clientWidth` document-level check and by direct visual inspection of the
screenshots:

- The top icon bar (logo, remote-access indicator, home, tools, settings, theme toggle, bell)
  is tightly packed at 390px but does not overflow or clip.
- The composer's attachment chips (`note.txt`, `pixel.png`) sit inline without wrapping outside
  the composer's rounded border or being cut off.
- The autopilot popover's text, including the longer "Skips all permission prompts — best for
  trusted tasks." and "Not available from a remote browser" strings, wraps inside the popover
  width rather than being clipped or pushing the popover wider than the viewport.
- `isRemoteClient` correctly disables "Full Auto" for this real remote session and shows the
  remote-only notice, confirmed from the real paired browser, not simulated.

No `file:line` findings are listed under "Visual breaking" or "Serious" because none were
observed in the views actually inspected — not because a defect was assumed absent.

**Gap-close pass — the remaining two views, now actually observed, add no new findings:**

- The permission-request-card
  (`libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts`)
  renders cleanly at 390px in both themes. Its header row (`py-1.5 px-2 flex items-center gap-1.5
  flex-wrap text-[11px]`, lines 65-127) wraps the lane/tool/description/expiry badges onto a
  second line rather than overflowing or clipping — by design, since the row is `flex-wrap`. The
  inline description (`truncate flex-1 ... text-[10px]`, line 112-117) is deliberately truncated
  with an ellipsis and a `title` tooltip holding the full text; that is intended behaviour, not a
  390px defect. The action-button row (`flex flex-wrap gap-1.5`, lines 130-174) stayed on a single
  row for the three-button case (`Allow`, `Deny`, `Deny with message…`) at 390px — it did not need
  its own `flex-wrap` fallback in this configuration.
- The light theme (`anubis-light`,
  `libs/frontend/chat-ui/src/lib/atoms/theme-toggle.component.ts`) shows no contrast or layout
  regression versus dark across all four views: the chat/composer, the attachment tray (now
  stress-tested with 4 chips instead of 2 — two real files and two real images, carried over from
  the dark pass plus a second pair added in light — still wraps inside the composer with no
  overflow), the autopilot popover (text wrapping and full-width button both correct), and the
  permission card (same layout as dark, correct ink on the light palette).

## Scope-selection note (not a visual defect, but worth the coordinator's attention)

The pairing panel defaults to the tailnet-scope code when `bothScopesAvailable()` is true (this
dev machine has Tailscale configured), even though the task's flow never configures or needs
tailnet access. A user following only the task's literal steps (enable the switch, click "Pair
device", read the code, pair) on a machine with Tailscale present would get a code that a
loopback phone browser cannot use, and would see "Code not accepted" with no indication that
scope is the reason. This is a pairing-panel UX question (which scope should be the default when
only loopback has been read from Settings), not a 390px layout defect, so it is out of scope for
Batch 25 but may be worth a follow-up ticket.

## Verdict on Batch 25 (updated after the gap-close follow-up — coverage now 8 of 8)

**Batch 25 is not needed.** Both gaps left open by the first pass were closed in this same
worktree and task, with real evidence, not a spot-check substitute:

- The permission-request-card is now actually observed, clean, at 390x844 in both dark and light
  theme (not inferred from an inconclusive capture).
- The full light-theme (`anubis-light`) sweep of all 4 views is now captured and clean.

All 8 combinations (4 views × dark/light) passed the `document.documentElement.scrollWidth ===
clientWidth` check and were visually inspected: chat view + composer, attachment tray (stress
tested with up to 4 real chips), autopilot popover, and the permission-request card. None showed
horizontal overflow, clipped text, overlapping elements, or controls extending past the 390px
viewport. The only prior residual uncertainty — "was the permission card itself ever actually
seen, and does light theme regress anything" — is resolved: no.

No further manual spot-check is required to close this question. The one caveat carried over
from the first pass, unrelated to 390px layout, is the pairing-panel scope-default UX note
below — tracked separately, not a Batch 25 item.

## Prioritized list, if Batch 25 is kept anyway

Nothing in either pass showed a 390px layout defect to fix. There is no longer an unobserved
view driving this recommendation (the permission card and light theme, previously flagged as
the thinnest-coverage areas, are now both confirmed clean — see "Gap-close pass" under
Findings above). If the coordinator still wants to keep Batch 25 open for a reason unrelated to
this review's scope, there is nothing on this review's evidence to prioritize inside it.

Neither is a confirmed defect from this review; both are simply where coverage is thinnest.
