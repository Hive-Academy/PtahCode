# Decisions

| # | Decision | Evidence | Outcome |
|---|---|---|---|
| 1 | Task type BUGFIX, depth Partial. Requirements are known from P4 decisions #9 and #10. | TASK_2026_2483_2391/decisions.md rows 9-10. | Decided. |
| 2 | User chose to include this fix in tomorrow's release. | User answer, 2026-12-17. | Scope in. |
| 3 | No confirmation grace: an unconfirmed (`confirmedAt: null`) record never blocks a new pairing. | Review finding 1 (Serious): a 5-minute grace still stranded the retry. Codes are single-use and owner-issued. | Fixed in fix round 1. |
| 4 | Legacy records without `confirmedAt` count as confirmed. | Review finding 2: `touch()` is throttled, so lastSeenAt cannot prove non-use. | Fixed in fix round 1. |
| 5 | Docs page updated: a failed token save needs only a new code, not a sign-out. | remote-browser-access.md troubleshooting entry. | Done. |
| 6 | Re-review Minor: `createPairingCode()` checks `hasBlockingDevice()` before the async exposure refresh and not again before issuing the code. A device that confirms in that window gets a code that fails cleanly at redemption (DeviceLimitError, no limit violation). | code-logic-re-review.md, non-blocking note. | Recorded as a follow-up, not fixed. |
