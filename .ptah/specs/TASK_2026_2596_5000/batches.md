# Batches · TASK_2026_2596_5000

Source: implementation-plan.md section 11 (write sets, contracts, acceptance). Host checks of one project run one at a time.

| Batch | Wave | Blocker | Executor | State |
| ----- | ---- | ------- | -------- | ----- |
| B1 types and ports | 1 | none | codex | COMPLETE 56dc0f7c2c |
| B6a PR reader option | 1 | none | codex | COMPLETE d0b9c93e15 |
| B6b window identity | 1 | none | codex | COMPLETE a59d0e5c5f |
| B7 install log filter | 1 | none | codex | COMPLETE 642a0165e3 |
| B8a frontend core | 1 | none | codex | COMPLETE |
| B2a process rules, resolvers | 2 | none | codex | COMMITTED (17:28 UTC) |
| B9 guide split, Install action | 2 | none | codex | COMMITTED (17:28 UTC) |
| B12a onboarding base | 2 | none | codex | COMMITTED (17:28 UTC) |
| B2b download, installer | 3 | none | codex | COMMITTED (17:28 UTC) |
| B3 reads, sign-in, Git access | 3 | none | codex | COMMITTED (17:28 UTC) |
| B4 clone, create, runner | 3 | none | antigravity | COMMITTED (17:28 UTC) |
| B10 lanes Install | 3 | none | codex | COMMITTED (17:28 UTC) |
| B13 Connect page | 3 | none | codex | COMMITTED (17:28 UTC) |
| FR1, FR2 renderer review fixes | 4 | none | antigravity, coordinator | COMMITTED (17:28 UTC) |
| B5a facade | 4 | none | antigravity | COMMITTED (17:28 UTC); second host review open |
| HF1 host fixes: installer, log filter | 4 | none | codex | COMMITTED (17:28 UTC); second host review open |
| HF2 host fixes: clone, create, facade | 4 | B5a | antigravity | COMMITTED (17:28 UTC); second host review open |
| HF3a second host fix: installer, log filter | 4 | none | antigravity | DONE, APPROVED; K1, K2, K3, K5 (Minor) go to B5c |
| HF3b second host fix: processes, API, access, runner, facade | 4 | none | antigravity | DONE, APPROVED; K1, K2, K3, K5 (Minor) go to B5c |
| HF4 minor host findings | 6 | none | lane | DONE, APPROVED after HF4-F |
| B8b-1 activation in the layout service | 6 | B6c | lane | DONE, APPROVED after B8b-1F; N1 (Minor) goes to B8b-2 |
| B14a-1 panels: choice, setup, operation, Git access | 6 | none | lane | DONE, APPROVED after B14a-F1; n1 goes to B5c |
| B14a-2 panels: destination, clone, create | 6 | none | lane | DONE, APPROVED after B14a-F2 |
| B5b-1 composition without files of PR 1974 | 5 | none | codex | DONE; D1, D2, B1 corrected; D3 goes to B5c |
| B15-1 CLI tools content and link guard | 6 | none | lane | DONE, APPROVED after B15-1F; AJ1 to AJ3 go to B11 and B16 |
| HF5 address of a namesake (S6 of B14a) | 6 | HF4 | coordinator | DONE, APPROVED |
| B5b-2, B11 | 5 | PR 1974 | - | PENDING |
| B6c host commit for activation | 6 | none (files are free) | antigravity | DONE, APPROVED with B6c-F |
| B6c-F fixes of the B6c review | 6 | B6c | antigravity | DONE, APPROVED; N1, N2 corrected |
| HF4-F fixes of the HF4 review (AI1 to AI5) | 6 | HF4, HF5 | claude | DONE, APPROVED; R1, R2 corrected |
| B15-1F fixes of the B15-1 review (AJ4) | 9 | B15-1 | claude | DONE, APPROVED |
| VF1 fixes of the visual check of Connect and CLI install | 6 | B13, B10 | claude | DONE, APPROVED; item 5 and two Minor points go to B16 |
| B5c, B8b-2, B12b, B14b, B15, B16 | 6-12 | PR 1974 and PR 1985 | - | PENDING |

## Wave 1 acceptance (coordinator)

Related tests for 8 projects: 19 of 20 tasks passed. The one failure was a test that expects the RPC source without the new window ID;
expectation changed, then 7/7. Lint: one inline type import in a spec made 14 errors in vscode-core; fixed, then lint and typecheck pass.
B8a: a failed later read hid Install; now one valid reply proves the capability until the connection changes (test added, 17/17).
