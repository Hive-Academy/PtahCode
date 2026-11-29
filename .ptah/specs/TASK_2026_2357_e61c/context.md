# Context — TASK_2026_2357_e61c

Worktree: `D:\projects\PtahCode\.claude-worktrees\false-tool-cancellation`, branch `fix/false-tool-cancellation`.
User decision (2026-11-29): repro first, decide the guard later (options: auto-continue + notice, notice only).

## Evidence so far
- First analysis: `D:\projects\PtahCode\.ptah\tmp\phantom-denial-research.md` (codex lane 0241efd0).
- Transcripts in `%USERPROFILE%\.claude\projects\D--projects-PtahCode\*.jsonl` hold 3 `"toolDenialKind":"cancelled"` results:
  | Session | Line | Time (UTC) | Before it |
  |---|---|---|---|
  | 97a16ea8-a895-4d5f-8117-d9e44440c489 | 535 | 2026-11-29 14:02:01 | turn started by native `<task-notification>` (background Bash done) |
  | f8e2df63-cf2a-4555-b90d-3a05dc8c82de | 2918 | 2026-11-29 13:19:47 | turn started by `<task-notification>` |
  | c9bacfe1-f132-40f6-b398-1222a4b56c17 | 505 | 2026-11-28 11:56:39 | metadata (`mode`, `session-owner`, `atis-latch`) — turn start or resume |
- Ptah app log has no permission callback for the cancelled tool IDs; Claude Code 2.1.332 (`sdk-ts` entry) cancelled them natively within ~20 ms of the tool call.
- Hypothesis: the first tool call of a turn the user did not start (task notification / resume) runs with an already-aborted signal.
