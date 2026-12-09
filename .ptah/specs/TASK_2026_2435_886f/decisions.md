# Decisions — TASK_2026_2435_886f

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D-1 | Close Gate 1.7 by writing codex r2's two Serious items as a binding addendum (design-spec §8.1) instead of a third design round; codex checks them in the code review. | (a) addendum + code-review check; (b) another design revision round | Both items are precise contract rules with exact tests named by the reviewer; all other findings RESOLVED; cost mode (user near weekly limit). | yes |
| D-2 | Coordinator writes the shared type contract before the lanes start, so B1 and B2 run in parallel against identical types. | (a) coordinator writes shared types; (b) B1 first, then B2 | Two small additive type edits; `tsc` on libs/shared passes. | yes |
