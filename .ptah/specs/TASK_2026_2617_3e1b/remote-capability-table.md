# Remote capability table (what a paired phone can do per page)

Source: `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts` (policies
`shared` and `remote-fallback` work for a remote client; `host-only` and `desktop-admin` are
refused) and `VSCodeService.isRemoteClient` / `isAvailableRemotely(method)`. Checked on
`main` at 5442e3e90e. The counts come from the registry rows, not from the page code. A page
that calls a refused method must hide or disable that control (see the rule in the epic notes).

| Page | A remote client can | A remote client cannot | Batch |
| --- | --- | --- | --- |
| Chat and canvas | `chat:*` (18 shared, 1 redacted), `session:*` (22 shared), `agent:*` send, stop, cancel, retry, permission response (limit: `auto-edit`), peer sessions, git reads for the details panel, upload files and images (`file:pick*` through the browser), open links in a new tab | `session:rewindFiles`, `editor:*` (open file, workspace, merge), `file:read`, `file:open`, `agent:installCli`, `agent:openCliSignIn`, native dialogs, `workspace:registerFolder` and `removeFolder` | B6 |
| Tasks | all of `tasks:*` (27 methods), `session:linkTask`, `session:listForTasks` | nothing in the registry | B7 |
| Reviews | `review:listRuns`, `getRun`, `listFindings`, `listLanes`, `listRepositories`, `respondToFinding`, `rerun`, `refresh`, `retryHead`, `exportRun`, `getSettings` | `review:updateSettings`, `setPublicationPause`, `setBotToken`, `clearBotToken`, `getBotIdentity` | B7 |
| Machines | `machines:list`, `readiness`, `sessions`, `sshAliases`, `workspaces` (view only) | `machines:add`, `pair`, `pairViaSsh`, `remove`, `retry`, `inventory` | B7 (small) |
| Analytics | `analytics:spendSummary`, `usage:getDimensionTotals`, `provider:getPlanLimits`, `getAccountUsage` | nothing in the registry | B8 |
| Voice | `voice:getConfig`, `listVoices`, `listProviders`, `transcribe`, `synthesize`, `testConnection`, model downloads, `setProviderConfig` | `voice:setConfig`, `setTtsConfig`, `setApiKey` | B8 |
| Bots | `bots:list`, `get`, `get-avatar`, `upload-avatar`, `set-enabled`, `archive`, `restore`, `delete`, `preview-import`, plus `gateway:status`, `stop`, `test`, `detachSession`, `listMessages` | `bots:create`, `bots:update`, `gateway:start`, `setToken`, `setAllowList`, `approveBinding`, `blockBinding`, `attachSession`, `listBindings`, `listDiscordGuilds`, Discord command registration | B8 |
| Apps / Spaces | nothing: every `space:*` method is host-only and the route is not shown | all | no work |
| Settings | `settings:get` (with a parameter rule), `getMotion`, `setMotion`, `config:*` (model, effort, autopilot, pricing), `auth:getAuthStatus` and `getApiKeyStatus` (key hints removed), `provider:listAccounts`, `listModels`, `setModelTier`, `outputStyle:*`, `memory:*`, `plugins:list*`, `mcpDirectory:search`, `webSearch:getConfig` and `setConfig` | `settings:set`, `settings:export`, `settings:import`, `auth:setApiKey`, `saveSettings`, `deleteStoredKey`, `provider:addAccount`, `removeAccount`, `signOutAccount`, custom entries, `llm:setApiKey`, `embedder:*`, `indexing:start` and the other indexing writes, `cron:create`, `update`, `toggle`, `runNow`, `mcpDirectory:install`, `plugins:install-external`, `remoteAccess:*` (desktop-admin) | B9 |
| Git dock, tablet drawers | `git:info`, `log`, `branches`, `diffFile`, `showFile`, `stashList`, `tags`, `worktrees`, `reviewChanges`, `prStatus` (reads) | `git:stage`, `unstage`, `discard`, `commit`, `checkout`, `fetch`, `pull`, `push`, stash writes, `addWorktree`, `removeWorktree` | B4 |

## Corrections to the derived order

1. The order holds: chat and canvas (B6), Tasks and Reviews (B7), Analytics, Voice and Bots (B8),
   Settings (B9), then B4.
2. Analytics and Voice are fully usable remotely, except the Voice settings writes. They come
   first inside B8. Bots is "view, enable, archive, delete": create and edit controls must be
   hidden on a remote client.
3. Machines is view only for a remote client. It stays in B7 with a low weight, and its add, pair
   and remove controls must be hidden.
4. Reviews is not view only: findings, re-run and refresh work. Only the settings tab and the
   bot token controls are host-only.
5. Settings (B9) works section by section. Each host-only control needs a clear notice instead of
   a call that fails. Each batch must confirm in the code that the page does not call a
   refused method.
6. B4 stays last. Git writes are refused, so the git dock as a sheet needs read-only content
   for a remote client.
