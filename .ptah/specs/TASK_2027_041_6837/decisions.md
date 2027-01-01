# Decisions

| ID  | Question                                                     | Choice                         | Evidence                                                                                                     |
| --- | ------------------------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| D1  | Put the limits in the execution profile or beside it?        | Beside it, as an open option   | The profile is hashed; a changed fingerprint refuses each existing thread (`CodexResumeProfileChangedError`) |
| D2  | Which compaction size when the user set none?                | 127,500 tokens, the lane value | It is tested in lanes; the setting help text now names it                                                    |
| D3  | Turn native sub-agents off for all chats?                    | Only for child sessions        | Child sessions started almost all of them; a user may ask for them in a top-level chat                       |
| D4  | Does the Codex executable accept the keys for a chat thread? | Yes                            | Codex 0.180.0 accepted `thread/start` with all keys and refused a wrong type for `agents.enabled`            |

## Reviews of 5c6472de94

- `review-logic.md` (Claude subagent) and `review-lane.md` (Claude lane). Both are
  from the family that wrote the code, so this is weaker evidence: the host
  replaced the requested Codex reviewer, because the user had not named it.
- Fixed in one round: the successor of a child after a chat handoff (S1), the
  wiring tests, the log line, the help text and docs, and tests for the
  codex-api path and for the executable fallback inside an open.
- Accepted, documented in `providers/codex.md`: the Ptah values replace a lower
  value in the user's own Codex `config.toml`.
- D5: `thread/resume` with the keys was also accepted by Codex 0.180.0, with a
  copied thread and no model turn.
- Fixed after the re-review of c9055b4b91: a resume goes by the session id only,
  so a chat in the former tab of a child keeps its sub-agents (N1). The wiring
  guard spec names the wrapper (N2). The docs say when a chat compacts (N3).
- Fixed after the bot reviews of fd7a48b68b: for a new session the kind that the
  start records decides, so a new chat in the former tab of a child keeps its
  sub-agents (PtahCode Review). The help text of both settings says when an open
  Codex chat uses a new value (CodeRabbit).
