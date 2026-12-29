# TASK_2026_2488_404a — Context

Status: backlog. Not started. Source: renderer console capture 2026-12-13 14:06 to 2026-12-14 20:16
(`~/projects/-1797279404986.log`, 521 lines).

## Errors and counts

| Count | Message | Likely owner |
|---|---|---|
| 21 + 1 | `[ChangeSetStore] Reconcile read failed. This worktree folder no longer exists on disk.` | renderer ChangeSetStore |
| 16 + 1 | `[SessionGitStatsStore] Git read failed. This worktree folder no longer exists on disk.` | renderer SessionGitStatsStore |
| 17 + 6 | `[GitBranchesService] ... git:branches / git:stashList / git:lastCommit returned error: This worktree is no longer available.` | renderer GitBranchesService |
| 4 | `[MessageSender] Failed to continue chat: This session's folder is not available.` | chat send path |
| 20 + 1 | `UsageVitalsCache: Usage summary RPC failed` (one with `errorCode: "PERSISTENCE_UNAVAILABLE"`) | usage vitals |
| 40 | `[ChatStore] PostCompact advisory fallback applying one targeted reload without boundary metrics` | ChatStore compaction |
| 18 | `[SessionAutoHandoff] automatic hand-off skipped: already claimed` | SessionAutoHandoff |
| 1 each | `[ChatStore] handleSessionStats: no tab bound to sessionId`, `handleCompactionCompleteNotification: no tab bound`, `No tab found for session ID resolution`, `[ChatStore] Chat error`, `[ArtifactStore] invalid artifact publish result` | ChatStore / ArtifactStore |
| 123 | `RendererFrame: long frame` (only 8 > 500 ms; huge values up to 576 s are background throttling of a hidden window) | RendererFrame monitor |

## Goals
1. When a tab's worktree is gone, stop git polling for that tab after the first failure (ChangeSetStore,
   SessionGitStatsStore, GitBranchesService). Show one clear state in the UI; resume if the folder returns.
2. MessageSender: block send with a clear inline state before the RPC when the session folder is missing.
3. UsageVitalsCache: find why the summary RPC fails (likely slow/locked SQLite; see TASK_2026_2487_01f9 W2);
   back off and log once per episode instead of per poll.
4. PostCompact advisory fallback (40x): find why boundary metrics are missing; fix the cause or lower to debug.
5. "no tab bound" / "already claimed" logs: drop to debug when the state is expected.
6. ArtifactStore invalid publish result: find the shape mismatch.
7. RendererFrame monitor: ignore frames while `document.hidden` so throttled frames are not reported.

## Related
- TASK_2026_2487_01f9 (memory, WAL, models program).

## Gate 0.1 (2026-12-16)
Preference: user instruction "rely heavily on our cli lanes" (Claude usage 95%). Mode: enabled. Approval: lane-review.
Lanes: A codex f1232298 (item 1), B antigravity b2260cc5 (items 2-3), C grok f7ed172b (items 4-7). kimi AT LIMIT.
