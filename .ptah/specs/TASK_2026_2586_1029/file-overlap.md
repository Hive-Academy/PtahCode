# File overlap of the open PRs and a merge order

Source: `gh api repos/.../pulls/<n>/files` for PRs 1974, 1979, 1980, 1981, 1982 and the PR of branch
`fix/knowledge-boot-guard` (PR 1983), compared on 2026-12-22. All six are mergeable now (`blocked` only by review).
Task folders under `.ptah/specs/` are left out.

| PR   | Branch                                | Files | Areas                                                                                                                     |
| ---- | ------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------- |
| 1974 | `feat/pi-chat-harness`                |   389 | ptah-electron app, packaging (`electron-builder.yml`, `package.json`, `project.json`), agent-sdk, cli-agent-runtime, docs |
| 1979 | `feat/chat-live-voice`                |   149 | agent-sdk, rpc-handlers, chat UI libs, command center                                                                     |
| 1980 | `fix/close-out-curation-error-detail` |    10 | task-end-hook only                                                                                                        |
| 1981 | `fix/agy-lane-transcript`             |    16 | acp-runtime, agent-sdk, cli-agent-runtime, vscode-lm-tools, chat                                                          |
| 1982 | `fix/curator-queue-saturation`        |    16 | memory-curator only                                                                                                       |
| 1983 | `fix/knowledge-boot-guard`            |    19 | electron DI for knowledge, knowledge-ingestion, rpc-handlers, memory-curator-ui                                           |

Files changed by more than one of these PRs (7 files):

| Files                                                                                          | PRs        |
| ---------------------------------------------------------------------------------------------- | ---------- |
| `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts`                   | 1974, 1979 |
| `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.spec.ts` | 1974, 1979 |
| `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts`        | 1974, 1979 |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts`          | 1974, 1981 |
| `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts`          | 1974, 1981 |
| `apps/ptah-electron/src/di/rpc-surface.spec.ts`                                                | 1974, 1983 |
| `apps/ptah-electron/src/rpc-host-profile.ts`                                                   | 1974, 1983 |

1980 and 1982 overlap nothing. 1979 and 1981 do not overlap each other. Every overlap involves 1974.

Migrations: none of the six PRs adds a file under `persistence-sqlite/src/lib/migrations/`. No number collision.
Main ends at 0104; the next free number is 0105. Whoever adds the next migration must rebase on main first.

## Proposed merge order (if 1974 ships in 2.1.5)

1. 1980 and 1982: disjoint, small, any time.
2. 1974: largest, changes packaging and the Electron composition root, so it needs the most CI time and a dry run
   on main afterward. Land it before the PRs that touch the same files, so those smaller PRs resolve the conflicts.
3. 1983, then 1981, then 1979: rebase each on main after 1974. Expected conflicts are only the files above
   (`rpc-surface.spec.ts` and `rpc-host-profile.ts` for 1983, `cli-adapter.utils.ts` and `protocol-dispatcher.ts`
   for 1981, the three adapter and pump specs for 1979). The two specs of 1979 and 1974 both extend the same
   `queuedInputCount` and adapter test blocks, so expect text conflicts, not logic conflicts.
4. The fix for finding d (after 1974) and this PR (workflow and tests) at any point before the last merge.
5. Final main SHA -> update the body of PR 1969 -> checks -> go or no-go.

If 1974 does not ship in 2.1.5, merge 1980, 1982, 1983, 1981 and 1979 in any order (they do not overlap), and
then the finding d fix touches files that 1974 still owns, so keep it for the release after 1974.
