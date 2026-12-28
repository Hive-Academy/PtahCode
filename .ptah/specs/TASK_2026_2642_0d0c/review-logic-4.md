# CHANGES REQUIRED

| Issue | Status | Evidence |
|---|---|---|
| N1 | Not fixed | bot-rollover.ts:796–810,958–983 retains failed retirement but drops tracking before durable release. |
| N2 | Fixed | bot-rollover.ts:747–760 requires terminal acknowledgement or successful retirement even when the adapter timer resolves the summary. |
| N3 | Fixed | bot-rollover.ts:111–143,314–338 races both lookups against Stop. bot-conversation.store.ts:353–365,405–420 preserves tracking through idle Stop. |
| N4 | Fixed | chat-session.service.ts:2643–2650,2689–2695 marks summary-only resumes and rebuilds before ordinary sends. |

## N1 · Major · A failed release strands the owner token

After late settlement, bot-rollover.ts:958 deletes cleanup before release. If the SQLite write fails once (sqlite-bot-run-repository.ts:436–450), bot-rollover.ts:901–919 swallows the error. The immediate path also finishes unconditionally at lines 793–810. Subsequent Stop skips coordinator recovery (bot-conversation.service.ts:289–301), and reconciliation skips the live owner (bot-reconcile.ts:87–100). Rollover stays blocked even after storage recovers.

Keep a terminally acknowledged cleanup record until release commits or a reread confirms the token changed. Retry release on Stop without repeating retirement. Resume or cancel queued work only after release succeeds.
