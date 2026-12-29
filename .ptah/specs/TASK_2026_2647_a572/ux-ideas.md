# UX ideas: remote client continuity

Scope: the remote browser client (phone, tablet or other computer over Tailscale). Inputs:
`context.md`, `.ptah/tmp/TASK_2026_2647_a572/state-audit.md` (local), `research-pwa.md`, `design-continuity.md`, `.ptah/tmp/TASK_2026_2647_a572/design-review.md` (local),
`bridge.js` `STATES`, `overlay.css`, the `anubis` and `anubis-light` themes, and the chat-ui
permission and question cards. Mock-up: `mockup/index.html` (invented data only).

Step A parts (`design-continuity.md`): **A1** probe on wake; **A2** keep the page readable (pill,
ladder, disabled actions); **A3a** pending cards; **A3b** text and reading position (drafts);
**A3c** first viewport; **A4a** ordered pushes (resume); **A4b** safe retries (request-id ledger).
**B** is the PWA.

## Ranked ideas

Order follows the review: pill and ladder, disabled actions with the draft kept, draft restore,
pending cards, then Queue and the away sheet after their host work.

| # | Idea | User value | Effort | Risk | Needs PWA? | Depends on |
|---|---|---|---|---|---|---|
| 1 | Calm connection pill (Live, Reconnecting, Refreshing, Offline) instead of the modal for short breaks | High | S | Low | No | A1, A2 |
| 2 | Ladder: pill for a short break; after 30 s offline an in-page banner with "Try now"; full overlay only for terminal states or after the 10 min outage limit. A one-minute freeze never opens the overlay. | High | S | Low | No | A1, A2 |
| 3 | "Not live" marker with the age ("Updated 2 min ago") on chat, list, inbox and tablet rail in every non-live state | High | S | Low | No | A2 |
| 4 | Disabled actions with a reason. Send is disabled ("Not connected, trying again"); the draft stays. Allow, Deny, Stop and "Send answer" are disabled; question choices stay editable. | High | S-M | Medium. Touches chat-ui files that the mobile session may own. | No | A2 |
| 5 | Draft survives reload and browser reopen (text only, size cap, no image data) | High | S | Low-Medium. Text at rest. | No | A3b |
| 6 | Pending permission and question cards come back after reload and reconnect | High | M | Low. Needs the new `chat:pending-permissions` RPC. | No | A3a |
| 7 | Live session cards: turn phase, running tool, elapsed time, plan step | High | M | Low | No | A3a, A4a |
| 8 | "Needs you" inbox and count badge in the app | Medium-High | S | Low | No | A3a |
| 9 | Quick actions on cards: Allow, Deny, Stop (two taps), Answer. No "Always in session" on a remote client. | High | M | Medium. The full command must be on screen. | No | A3a |
| 10 | Queue while offline ("will send when connected"), sent once | High | M | High before A4b: duplicate sends | No | After A4b (request-id ledger) |
| 11 | "While you were away" sheet: rows link to the card in the chat, no Allow button | High | M | Medium. Finished and Errors have no source yet. | No | After A4a (resume protocol) and A3a (pending-permission restore) |
| 12 | Install hint banner. iOS: pairing again is required; Safari and the Home Screen app count as two devices; Tailscale stays on. | Medium | S | Low | Yes (entry to B) | B |
| 13 | App badge with the "needs you" count | Medium | S | Low | Yes. Installed only. Android Chrome has no `setAppBadge` (dot only). iOS shows it after notification permission. | A3a, B |
| 14 | Local-only notifications, no content: "Ptah needs you", "A run finished" | Medium | M | Low. Works only while the page lives (Android freezes after about 1 min). | Yes on phones (service worker; iOS Home Screen app only) | A4a, B |
| 15 | Web Push for a closed app, content-free | High | L | High. Google, Apple or Mozilla see timing, size and the sender-receiver pair. User decision. | Yes | A4a, B |
| 16 | Actions in a notification (Open only at first) | Medium | L | High. Allow without the command on screen is unsafe. iOS action support unverified. | Yes | 14 or 15 |
| 17 | Deep link to a session | Medium | M | Low-Medium. The route takes a tab ID; the router ignores the URL today. | Capture into the app: Android only | Independent of A |
| 18 | Pull to refresh on the session list, plus a Refresh button | Low-Medium | S | Low | No | A1 |
| 19 | Share a file or text into Ptah | Low-Medium | M | Medium. The worker must not keep the file. | Yes. Android installed PWA only. Not iOS. | B |
| 20 | Haptic tick on Allow, Deny, Send | Low | S | Low | No. `navigator.vibrate` works on Android Chrome only. iOS Safari has none. | None |

## Top 5

**1. Calm pill and ladder (ideas 1 and 2).** Today each drop shows a full modal, sets `inert` and
moves focus. Replace it with a small top-bar pill with a word and an icon shape. After 30 s
offline, add an in-page banner with the attempt count and "Try now". It is not modal. Show the
full overlay only for terminal states (revoked, opened elsewhere) or after the 10 min outage limit.
A phone that froze the page for one minute never sees the overlay. The overlay gets a second
button, "View last known state". The pill announces once per transition, never the countdown.

**2. "Not live" everywhere, actions disabled with a reason (ideas 3 and 4).** In every non-live
state, a thin marker under the top bar says "Not live · Updated 2 min ago" on the chat, the session
list, the inbox and the tablet rail. Send is disabled with "Not connected, trying again. Your draft
stays." Allow, Deny, Stop and "Send answer" are disabled with "You can answer when Ptah is
connected again. The request stays open on the desktop." The user can still pick a question
choice, so the answer is ready on reconnect. The UI never shows a success that did not happen.

**3. Draft restore (idea 5).** Phones reload background tabs often. Today the draft is lost on
reload and on browser reopen (`.ptah/tmp/TASK_2026_2647_a572/state-audit.md` gap 3, local). Save the text per tab with a debounce and a
size cap. Do not save image data. Show "Draft saved on this device" under the composer.

**4. Pending cards come back (idea 6).** A permission request that came while the client was away
is lost today, and a reload drops a shown card (gap 1). Add `chat:pending-permissions`, call it and
`chat:pending-questions` at boot and on reconnect. This is the base for the inbox, the badge and
the away sheet.

**5. Live session cards and the "needs you" inbox (ideas 7 and 8).** Each card shows a state word
with an icon (Running, Needs you, Finished, Stopped with error), the tool, elapsed time and the
plan step. While not live the timer freezes and the card says "Updates paused". The inbox puts
waiting cards low on the screen, in thumb reach. The session list opens at the top, on the first
"Needs you" card.

## Notifications: the privacy choice

Local-only sends nothing to a third party but needs a live page. Web Push works with the app
closed, but FCM, APNs or Mozilla autopush see timing, size and which device talks to which host.
Both use no content: "Ptah needs you", "A run finished". No session title, project or command on a
lock screen. Recommendation: local first; Web Push as a per-device opt-in. User decision.

## Decisions

- Deliverable set: the spawner asked for `ux-ideas.md`, `mockup/index.html` and five screenshots
  in `mockup/shots/`. No `prototype/` folder or README. Reversible: yes.
- Wording: "Allow" and "Deny" as in `permission-request-card.component.ts`. Reversible: yes.
- No "Always in session" on the remote client (`alwaysAllowAvailable` is false there).
- Allow uses primary (`--p` / `--pc`), not `btn-success`. Measured: `#e8e6e1` on `#16a34a` is
  2.64:1 (fails AA). Primary is 4.82:1 dark, 6.81:1 light.
- Dark focus ring uses `#e8e6e1` (as `overlay.css`). `#2563eb` on base-300 is 2.97:1.
- Away sheet: the mock-up labels it "Later". It has no Allow; each row links to its card.
- Gate 1.7: the mock-up shows direction only. It needs the reviewer's or the user's APPROVED
  before UI work starts. Step B waits for the user.

## Contrast (WCAG 2.2 AA: 4.5:1 text, 3:1 non-text)

Measured with the WCAG relative-luminance formula. Dark = `anubis`, light = `anubis-light`
(OKLCH converted to sRGB).

| Pair | Dark | Light |
|---|---|---|
| base-content on base-100 / 200 / 300 | 14.86 / 13.89 / 12.29 | 15.92 / 14.21 / 13.21 |
| muted text (`--bcm`) on base-100 / 200 / 300 | 6.05 / 5.65 / 5.00 | 6.04 / 5.39 / 5.01 |
| state-need (pill, reasons) on base-100 / 200 | 6.61 / 6.18 | 5.83 / 5.21 |
| state-run (question, Refreshing) on base-100 / 200 | 5.04 / 4.71 | 6.07 / 5.42 |
| state-err (Deny) on base-100 / 200 | 4.92 / 4.60 | 6.12 / 5.47 |
| state-done (Finished) on base-100 / 200 | 5.62 / 5.25 | 5.71 / 5.09 |
| primary-content on primary (Allow, Send) | 4.82 | 6.81 |
| count badge text on state-need fill | 6.61 | 5.83 |
| focus ring on base-100 / 200 / 300 | 14.86 / 13.89 / 12.29 | 5.57 / 4.97 / 4.62 |

Avoided as text: dark state-run and state-err on base-300 (4.17, 4.07), light gold (4.11).
