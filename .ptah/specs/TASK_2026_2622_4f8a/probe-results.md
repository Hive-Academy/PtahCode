# Live probes, agy 1.6.4 (coordinator, 2026-12-26)

One run each. Captures: `~/.cache/ptah-research/out/{steer,stop,usage}.ndjson` (contain home paths).

## Steer: second `session/prompt` during an open turn
- agy resolved the FIRST prompt 8 ms after the second was sent: `end_turn`, usage 12,001 total.
- The second prompt continued the same work. The running command survived. Its tool_call_update
  and the merged final reply arrived under the second prompt.
- `turnUsage` restarted for the second prompt (final 25,866). The two usages are separate: ADD them.
- agy sent no `user_message_chunk` for the steer. Ptah must show the user message itself.
- Not two concurrent replies: the first prompt is superseded at once.

## Stop: `session/cancel` with a background command running
- The prompt resolved `cancelled` in 7 ms with usage. The background tool call became `failed`.
- The same process answered the next prompt normally. No output from the cancelled command arrived,
  but the probe ended about 3 s later, before the command's 40 s were over.
- Consequence: no evidence that a process restart after Stop is necessary.

## Slash commands over `session/prompt`
- `/usage`: works. Reply in 0.4 s, text only, `PromptResponse` has NO `usage` field, no model tokens.
- `/nosuchcommand hello`: no hang. The model replies that the command is not recognized (11,838 tokens).
- `/swarm`: not probed (heavy quota use).
