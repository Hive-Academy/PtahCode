# Design review: remote client continuity and PWA

Independent UX review of the remote browser client design. Sources: the task design files, including the Amendments in `design-continuity.md`. Code checks: `bridge.js`, `overlay.css`, the permission card, the question card, and the compact shell. The mock-up was opened as `file://`. Scenarios d and e were clicked. Contrast was measured from the `anubis` and `anubis-light` tokens.

Parent rules: a blocked action says why and keeps the typed text; a permission answer is never queued; the page stays readable and the draft stays editable in a short break; a short break has no full overlay.

## 1. Escalation ladder

**Finding.** The mock-up ladder fits a phone: pill, then a banner, then the full overlay only at 10 minutes or a terminal state. A2 opens the modal after 30 continuous seconds offline. Today `bridge.js` shows that modal on every drop, sets `inert`, and moves focus. A 30 second modal breaks the parent rule. Phone breaks often last longer than 30 seconds.

Android Chrome freezes a hidden page after 1 minute. The host ping is 30 s with a 10 s pong deadline, so a silent socket dies after about 40 s. After a freeze, show the last screen, a pill, and "Not live", then reconnect. Frozen time must not open the overlay. Keep the 10 minute limit for a page that stays open and cannot reach the host. A banner after 30 seconds is fine if the draft stays visible. Show "Reconnecting" at once.

**Severity.** Major.

**Evidence.** Scenario b: pill "Reconnecting…", no overlay, draft editable. Scenario f step 1: banner, draft editable. Scenario f step 2: overlay at 10 minutes. `design-continuity.md` line 55: modal after 30 s. The same file asks whether 30 s is right. `bridge.js` `OUTAGE_LIMIT_MS` is 10 minutes.

**Fix.** Keep the modal closed until 10 minutes or a terminal state. On resume after freeze, start from the pill and the stale marker. Count overlay time only while the page is visible and still failing.

## 2. Send becomes Queue

**Finding.** Queue is unsafe before the A4b request-id ledger. `ptah.undeliveredPrompts.v1` stores ids only. The host can run the same prompt twice if the socket drops after accept and the client sends again. Idea 4 names A3. The ledger is A4b.

Until A4b, disable Send with "Not connected, trying again" and keep the typed text. Queue can ship with A4b.

The mock-up never queues a permission answer. In scenario b, Allow, Deny, and Stop are disabled, with a reason. After reconnect, the queued prompt became "Sent". The permission card stayed open.

**Severity.** Major.

**Evidence.** The submit handler queues when the link is down and clears the draft. Permission buttons use `aria-disabled` and "You can answer when Ptah is connected again." A4b and security amendment 7 require a real apply status before any automatic retry.

**Fix.** Remove Queue from the A1 and A2 path. Disable Send, show the reason, and keep the draft. Add Queue only with A4b.

## 3. Stale screen marking

**Finding.** "Updated 10 min ago — refreshing" is clear. "Not live" is missing. Scenario b shows only "Reconnecting…". Scenario f shows "Updated 2 min ago · you see the last known state". A2 asks for "Reconnecting · Not live" at once, and "Updating · Not live" on a cached reload.

The marker must stay outside the scroll area on the chat, the session list, the Needs you inbox, and the tablet rail. On the tablet short break, neither the rail nor the main pane showed a marker.

**Severity.** Major.

**Evidence.** `markers()` adds a line only for `stale` or `offline`. Scenario b sets `reconnecting` and leaves `stale` empty. Tablet check: no marker, no "Not live". Pill text was "Reconnecting…".

**Fix.** On every non-live state, say "Not live" and the age of the last update. Repeat that line on the tablet rail.

## 4. "While you were away"

**Finding.** The full sheet cannot be built before A3a and A4a. Reconnect re-pulls `session:list`, pending questions, `session:status`, and `attention:getSnapshot`. It does not re-pull main-chat permission cards. No list RPC exists for those cards.

`attention:getSnapshot` returns current notices only: kind `permission`, `question`, or `lane-permission`, a title, and a time. It has no command, finished run, or error. `session:status` returns the current phase of one bound session. It is not a log of the time away. Failed-turn notices come from live pulses. A missed pulse is gone.

A Needs you list from the snapshot can ship after A2, with Open only. Allow needs the pending-permissions read and the full command. Finished and Errors need a stored before-state or A4a. The mock-up sheet enables Allow at once. Amendment 3 keeps Allow off until the pending list confirms the id.

**Severity.** Major.

**Evidence.** `state-audit.md` gaps 1 and 5. Mock-up `sheet()` renders Allow and Deny. Scenario c showed Needs you, Finished, and Errors.

**Fix.** Delay the full sheet until A3a and A4a. Before that, show the stale marker and a Needs you list that opens the session. Do not put Allow on a title-only row.

## 5. Accessibility and touch

**Finding.** Most mock-up actions are 44 px. Filter chips are 36 px. Queued-message Cancel is 32 px. The compact shell already uses 44 px.

The pill uses `role="status"`. Each frame also has a second live region. A full re-render recreates the pill, so the same state can be spoken again. Announce once per transition. Do not announce the retry countdown. The mock-up updates that number without a new announcement.

Focus stayed put when the away sheet opened. A short break does not move focus. The 10 minute overlay sets `inert`.

Dark `success-content` `#e8e6e1` on `success` `#16a34a` is 2.64:1. The product Allow button uses `btn-success` (`permission-request-card.component.ts` line 590). That fails AA. Light theme success content on success is 6.01:1 and passes. Mock-up Allow uses primary: dark 4.82:1, light 6.81:1. Dark primary on base-300 is 2.97:1, so the mock-up focus ring `#e8e6e1` is the right choice.

States use a word and an icon. Reduced motion turns off the spinner and the sheet animation.

The mock-up disables question choices while offline. A2 keeps local choices editable and blocks only submit.

Remote clients must not show "Always in session". `alwaysAllowAvailable` is false for a remote client. The mock-up shows that button on the chat card and the inbox.

**Severity.** Major for the remote Always button and for targets under 44 px. Minor for the double live region and the disabled question choices.

**Evidence.** Chip height 36. Cancel height 32. Contrast values above. Scenario c left focus on the scenario button. Question radios are `disabled` while offline.

**Fix.** Raise chips and Cancel to 44 px. Use one status announcement per transition. Keep question choices editable. Remove Always in session from the remote mock-up. Change the product Allow colors, or use the primary pair the mock-up already uses.

## 6. Mock-up quality

**Finding.** The mock-up reads as Ptah. Dark uses charcoal, warm text, blue primary, and gold. Light uses cream, teal primary, and pill buttons. The 390 px phone frame and the 820 px tablet frame fit when the page is wide enough.

Scenario d works. The command, Deny, Allow, and the question are on screen. Those targets are 44 px.

Scenario e lists the sessions, but it opens scrolled down. `scrollTop` was 345, and the first permission card sat above the visible area. The render path treats a short previous screen as "at bottom" and jumps the list to the end.

At a 390 px browser width the phone frame shrank to about 85 px, because `width: 100%` sits in a shrink-wrapped figure.

The 10 minute overlay says "Your draft stay on this device."

The local notification shows "Migrate orders table wants to run a command". The security amendment requires "Ptah needs you" or "A run finished", with no session title.

**Severity.** Major for the lock-screen text and the list that hides the first permission. Minor for the 390 px page collapse and the grammar.

**Evidence.** Clicks on d and e. Light Allow is `rgb(68, 235, 211)` with text `rgb(0, 74, 69)`. Phone inner width was 390 on a wide page, and 65 on a 390 px viewport.

**Fix.** Open the session list at the top. Give the phone frame a fixed 390 px content width. Fix the overlay sentence. Use the no-content notification text.

## 7. Ranking

**Finding.** Ideas 1 and 2 belong first: the calm pill and the ladder. Idea 3, disabled actions with a reason, belongs with them. Idea 4, Queue, is ranked too high and must wait for A4b. Idea 5, the away sheet, is ranked too high. Finished and Errors have no source yet. Idea 9, draft survival, should rise. Phones reload often, and gap 3 says the draft is lost on reload. Live cards and quick actions can follow pending-card restore.

Missing: "Not live" on every stale surface; pending permission restore as its own item; no Always in session on the remote client; no content on a lock screen; freeze time must not open the overlay.

**Severity.** Major if Queue or the full away sheet ships in the first continuity set.

**Evidence.** Rank table and Top 5 in `ux-ideas.md`. `design-continuity.md` ships A1 and A2 first and A4b last.

**Fix.** Order: pill and ladder; disabled actions with the draft kept; draft restore; pending cards; Queue with A4b; away sheet with A4a.

## 8. PWA design

**Finding.** The B1 to B5 split is sound. Manifest and icons first. Then a shell worker that never caches chat. Then badge and local alerts. Web Push stays a user decision. Share stays Android only. The update rule is sound: no automatic `skipWaiting()`, a reload prompt, and no old HTML from the cache.

The iOS step is thin. The banner says the Home Screen app needs its own pairing. The steps say "pair this device again if Ptah asks." On iOS the app always needs a new pairing, because Home Screen storage is separate from Safari (`research-pwa.md` §7). The host then shows two devices. Say that before the user adds the icon. Also say that Tailscale must stay on.

**Severity.** Minor for the iOS copy. Major if B3 ships with the session title now shown in the mock-up.

**Evidence.** `design-pwa.md` §1, §2, §4, and the security amendments. Mock-up install banner and local notification.

**Fix.** Write the iOS steps as a required second pairing, and name the two devices. Keep B4 behind the user decision. Use the no-content notification text.

## Major findings

1. A2 must not open the full overlay after 30 seconds. Use the mock-up ladder. A one-minute freeze must not open the overlay.
2. Do not ship Send as Queue before A4b. Disable Send, say "Not connected, trying again", and keep the draft.
3. Show "Not live" and the last-update age on chat, list, inbox, and the tablet rail in every non-live state.
4. Do not ship the full away sheet, or Allow on that sheet, before pending-permission restore and the resume protocol.
5. Remove "Always in session" from the remote mock-up. Raise filter chips and Cancel to 44 px. Replace the dark green Allow pair, which is 2.64:1.
6. Open scenario e on the first Needs you card. Remove session titles from the local notification preview.

## Minor findings

1. Keep one `role="status"` announcement per transition.
2. Keep question choices editable while offline. Disable only Send answer.
3. The mock-up page collapses the phone frame at a 390 px browser width.
4. Overlay copy: "Your draft stays on this device."
5. iOS install copy must say that pairing again is required, and that Safari and the Home Screen app are two devices.
6. Rank draft restore above live cards. Move Queue and the away sheet after their host work.

## Verdict

**PASS WITH CHANGES**

The mock-up direction is usable. A short break keeps the page and the draft, and permission answers stay on the card. Build only after the ladder, disabled Send, "Not live" marker, and away-sheet limits in this review are applied. Change the 30 second modal before A2.
