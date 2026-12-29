# Onboarding requirements revision 1

TD refers to [task-description.md](task-description.md) and PI to [parity-inventory.md](parity-inventory.md). R1–R7 are the [Gate 1 rulings](decisions.md).

| # | Decision | Changed location | Reason |
| --- | --- | --- | --- |
| 1 | Applied | TD 4, 9 F1 and Open questions · PI Connect, Codex | R1 preserves Codex sign-in and permits an in-app GitHub challenge. Only the active attempt needs the user code and URL. Tokens stay outside the renderer. |
| 2 | Applied | TD 7 N3 and 9 F1 · PI Connect, installer log | R2 preserves expandable, bounded, filtered catalog output for troubleshooting. Raw gh authentication and repository output stays private. |
| 3 | Applied | TD 4 N2 and acquisition options | R3 requires private HTTPS fetch and push after checkout because clone credentials can be temporary. Git configuration changes need consent. Shared gh discovery keeps PR status, agents and lanes working. |
| 4 | Applied | TD Scope and 2 N3 · PI Connect and former settings step, Claude Accounts | R4 requires new direct entry and return controls. The existing provider entry opens a wizard and can lose disconnected requests. |
| 5 | Applied | TD 4 N3, F1 and Open questions | R5 moves per-OS proof to implementation. gh can fall back during login, so report storage afterwards and offer sign-out on plaintext fallback. |
| 6 | Applied | TD Scope and 8 N2 · PI Missing lane strip | R6 covers both Electron mounts of the shared matrix. Hosts without `cliSetup` keep manual guidance. |
| 7 | Applied | TD 1 F1, 3 N1 and 6 N1 · PI Warning and responsive layout | R7 limits the first view to folder state, three choices and navigation. Only GitHub choices reveal checks. Organization and description stay secondary. |
| 8 | Applied | TD 1 N2 · PI Connect navigation | R7 requires one Skip per step. Continue anyway would duplicate it. |
| 9 | Applied | TD 1 I1 | Unconfirmed choices have no effect. Only a running clone or create warrants a departure prompt. |
| 10 | Applied | TD 2 N1 · PI First boot and timestamp rows | The strict v1 schema accepts new fields inside `ready`. Explicit per-step progress distinguishes resume from legacy landing even with a shared `connectionAt`. |
| 11 | Applied | PI Entry, Settings “Check Claude Code” | The Settings template and handler call the app-state action. The unchanged Connect route preserves this entry. |
| 12 | Applied | TD 6 N2 | An empty repository lacks a first commit. Completion explains the worktree limitation without adding a creation option. |
| 13 | Applied | TD 3 F1 · PI Home and folder context, activation note | Logged failures give setup no activation result for Retry. Destination selection must also avoid activating the parent. |
