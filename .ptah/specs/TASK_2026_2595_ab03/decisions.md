# Decisions

| ID | Decision | Evidence |
| --- | --- | --- |
| D1 | Raise the gate deadline with the gather budget. | A saved decision-model timeout of 5 s no longer fits in 8 s - 5 s. |
| D2 | A saved reading answers at once, instead of only after a timeout. | Routes stay fast; `classifyWindow` already treats 15 minutes as fresh. |
| D3 | Only lane routing uses `background`. Limit cards, `ptah_agent_list` and manual refresh keep their rules. | `route-namespace.builder.ts`. |
| D4 | Accepted: after an Antigravity account change that the CLI store does not show, routing can use the older account's reading for up to 15 minutes (60 s before). | Comment on `ANTIGRAVITY_CLI_CACHE_MS`. |
| D5 | A saved reading is not served early after a later read completed without replacing it. | Review finding 1: a sign-out would show confirmed room for up to 15 minutes. |
| D6 | The 15 minutes start at the provider's read time. `background` with `refresh` does not pin the read. | Review findings 2 and 4. |
| D7 | Deferred, exists on `main`: the Kimi usage command can start after disposal while its temporary directory is created. | Review finding 3; `kimi-cli-usage.source.ts`, `fallback-usage.runner.ts`. |
| D8 | D5 and D6 apply to routing inside the 30 s cache time too, and an older read that succeeds late keeps the mark of a newer failure. Other callers keep the 30 s rule. | Re-review findings. |
| D9 | The mark of a newer failure also survives with an empty cache: it is kept on the older read that still runs. | PR review (CodeRabbit, PtahCode): the case I had accepted could report confirmed room after a sign-out. |
| D10 | The CLI host disposes the plan usage service at shutdown, with the 2 s budget of the Electron host. | PR review: routing reads now outlive their caller. |
| D11 | A routing caller that waits for a read gets `stale` when a newer read failed meanwhile. Other callers get the real reading. | `code-logic-review-pr.md`, Major: the mark protected only saved readings. |
| D12 | The CLI host disposes the plan usage service only after its first use. | `code-logic-review-pr.md`, Minor: teardown could create the service only to close it. |
