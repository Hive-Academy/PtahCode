# Decisions

| ID | Decision | Evidence |
| --- | --- | --- |
| D1 | Raise the gate deadline with the gather budget. | A saved decision-model timeout of 5 s no longer fits in 8 s - 5 s. |
| D2 | A saved reading answers at once, instead of only after a timeout. | Routes stay fast; `classifyWindow` already treats 15 minutes as fresh. |
| D3 | Only lane routing uses `background`. Limit cards, `ptah_agent_list` and manual refresh keep their rules. | `route-namespace.builder.ts`. |
| D4 | Accepted: after an Antigravity account change that the CLI store does not show, routing can use the older account's reading for up to 15 minutes (60 s before). | Comment on `ANTIGRAVITY_CLI_CACHE_MS`. |
