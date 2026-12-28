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

## Merge order (decision of the orchestrator; release without PR 1974)

PR 1974 stays out of 2.1.5: its Critical security finding is open and it has "do not merge" from the user. So the
overlaps that involve 1974 do not matter for this release. Without 1974, no two of the remaining PRs touch the same file.

1. 1981: already merged into main (`839efab9a8`).
2. 1980, 1982, 1983 and PR 1984 (this work): any order, when each is clean and checked. They touch disjoint files.
3. 1979 last of the group: it is the largest of them (149 files). It touches the chat adapter specs, which PR 1984 does
   not edit (new spec files are used on purpose).
4. 1974 later, after its finding is closed. It will have to take main in: the conflicts are the 7 files above, plus the
   `queuedInputCount` methods that PR 1984 adds to `codex-chat-adapter.ts` and `provider-session-chat-adapter.ts`
   (1974 changes 40 or more places in the first file; the new blocks are small and separate).
5. Final main SHA -> update the body of PR 1969 -> checks -> go or no-go.

PR 1984 now also changes: `codex-chat-peer-queue.ts` (+ spec), `codex-chat-adapter.ts` (one method),
`provider-session-chat-adapter.ts` (one method), `sqlite-connection.service.ts` (+ spec) and `migration-runner.ts`
(error text). None of these files is changed by 1979, 1980, 1981, 1982 or 1983.
