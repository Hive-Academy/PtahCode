# Decisions — TASK_2026_2435_886f

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D-1 | Close Gate 1.7 by writing codex r2's two Serious items as a binding addendum (design-spec §8.1) instead of a third design round; codex checks them in the code review. | (a) addendum + code-review check; (b) another design revision round | Both items are precise contract rules with exact tests named by the reviewer; all other findings RESOLVED; cost mode (user near weekly limit). | yes |
| D-2 | Coordinator writes the shared type contract before the lanes start, so B1 and B2 run in parallel against identical types. | (a) coordinator writes shared types; (b) B1 first, then B2 | Two small additive type edits; `tsc` on libs/shared passes. | yes |
| D-3 | Defer code review r2 finding 4 (same-tab A→B→A bounce) instead of adding a revision counter to `chat-state` TabManagerService. | (1) expand write set into chat-state; (2) consume an optional hook only; (3) defer | Moderate severity, no lane-config or data-loss risk (lean rule 4); chat-state is a widely shared state lib; per-read context checks already cover tab switches. | yes |
