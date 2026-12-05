# Review dispositions (code-logic-review.md)

| Finding | Disposition |
| --- | --- |
| S1 busy state sticks after human interrupt | Fixed. The interrupt-closing result sets `rootSessionState = 'idle'` before waking waiters (`session-query-executor.service.ts`). A queued successor's `running` frame arrives after that result. |
| S1 no deadline on waits | Declined. The rule for this task is that automatic actions wait for turn completion. A deadline with forced retirement would interrupt a running tool, which is the phantom stop this task removes. A hung tool is covered by the existing activity watchdog and the human Stop. |
| S2 shared-auth refresh refuses new shared-auth sessions | Kept. A new session on the old proxy would be cut when the proxy restarts. The refusal names the cause and the retry condition. Workspace profiles and named accounts are unaffected. |
| S3 `staleConfig` one-shot | Fixed. A retirement that does not land clears `staleConfig` so the next config change can mark the record again, and every outcome is logged (`retired`, `not-retired`, `superseded`). The quiet recheck before teardown is synchronous, so a busy root cannot reach the false return. |
| M retirement warn log lacks cause | Fixed. The log carries `errorMessage`. |
| M deferred auth refresh dropped on failure | Kept. The failure is logged at error level, and the next config change retries. |
| M lane runner re-marks busy on late frames | Not changed. A root `assistant` or `stream_event` after a `result` is a new turn. Subagent frames are filtered by `parent_tool_use_id`. |
| Executable without `session_state_changed` frames | Not changed. Busy also covers `turnInFlight` and the guard's native-turn tracking. |
| Slash relaunch refuses while busy | Intended (plan C08). Explicit `/clear` stays immediate. |
