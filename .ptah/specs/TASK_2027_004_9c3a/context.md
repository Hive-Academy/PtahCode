# TASK_2027_004_9c3a: finish the remote website (program)

Program task for goals G12 (the remote site stays usable) and G16 (display in a paired browser).
Design documents: TASK_2026_2647_a572 (continuity, PWA, UX ideas, "Display slice").
Decisions: D13 (reports and text files of the chat workspace only), D31 (local notifications only, no
content), D32 (installed app stores the app shell only), D33 (drafts: other branch), D38 (no stored tab
claim in the browser; the page may defer a retry while hidden).

Security gates: G16-PR2 (report bytes in the browser) needs the user's yes first. 6b (list of pending
permissions) is a new remote read, blocked until the owner of the agent-sdk admission work merges.

## Phase table

| Phase | PR | State | Batches |
| --- | --- | --- | --- |
| G16-PR1 display panel in the page on a paired browser (task TASK_2026_2724_d581) | #2248 | merged | sheet, dock `userOpened`, no banner, specs, real-browser measure |
| G12-T1 hidden tab does not take over the live tab | #2278 | in review | visibility guard in bridge.js, specs, own small commit |
| L5 a question or permission request waits unseen under the sheet | - | planned | "needs you" line in the sheet header, specs |
| G12-6a pending questions at boot and reload | - | planned | chat-lifecycle boot, share the reconnect code, specs |
| G12 app-shell worker and manifest (D32) | - | planned | sw.js, manifest, offline page, icons, manifest-src, pwa.js, specs |
| G12 local notifications (D31) | - | planned | fixed-text service, settings switch, notificationclick in sw.js |
| G12 status pill, ladder, not-live marker, disabled actions | - | planned | after #2243; composer part last |
| G16-PR2 reports in the paired browser (one-use ticket) | - | blocked on user decision | route, ticket store, headers, Sec-Fetch rule, real-browser exfiltration test |
| G16-PR3 workspace of the chat only (D13) | - | planned | host resolves the session id; refuse unknown |
| Follow-up: strip pills 28 px on a phone | - | planned | libs/frontend/chat-ui coarse-pointer rule |
| Follow-up L4: an agent-opened column hides on a narrow resize after the user worked in it | - | planned | `select` sets `userOpened` for user picks only |
| Follow-up m1/m2: focus lost when an agent display replaces focused content | - | planned | sheet effect reads selection; wide column keeps focus |
| Follow-up m3: measure step records role on the wrong element and hides a failed tap | - | planned | display-repro.measure.ts |
| Follow-up 6b: list of pending permissions | - | blocked | new remote read, security review, after agent-sdk owner merges |
| Follow-up: purge chat text kept in localStorage on revoke or new pairing | - | planned | bridge.js deleteToken |
| Follow-up T2: host-side rule for two tabs (optional) | - | planned | only if notifications from a hidden page are wanted |
