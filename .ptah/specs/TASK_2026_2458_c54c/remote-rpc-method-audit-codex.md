# Remote browser RPC audit · feat/remote-access-p1-transport

**544 total methods · 457 currently allowed · 107 additional methods recommended for blocking · 350 retained.** The current gate denies 77 by name and 10 by prefix. A partially filtered method counts as allowed if some requests pass.

The worktree changed during review. The initial gate admitted 512 methods, with 22 named exclusions and the same 10 prefix exclusions. Of 160 recommendations against that snapshot, 53 are now denied. The new gate also denies `harness:repairBlocked` and `agent:e2eSeedPermission`. The main table uses the updated 182-line gate. The appendix preserves findings for the initial snapshot.

**First priorities** are closing the implicit root registration in `workspace:switch`, enforcing the binding approval state machine in `gateway:blockBinding`, and restricting credential and executable configuration writes. Both operations still reach the underlying service despite related operations being host-only.

## Currently allowed methods to block

Both actions mean deny the current RPC now. A scoped variant would require a separate restricted contract, for example a host-admitted root, redacted output, cached data, or an explicit host approval. C1 covers host path authority, C2 execution and executable configuration, C3 secrets and account data, C4 effective full access, and C5 desktop security controls. Handler paths are repository-relative. Secondary references use source basenames. Bare line numbers refer to the cited handler.

This is a static review of registry entries, handler registrations and relevant service paths. Policy recommendations include conditional risks. C2 includes CLI discovery and Git operations that can invoke configured helpers, even when no arbitrary shell string is accepted. C3 includes credential fragments and unfiltered file bodies that can contain secrets. C5 includes persistent identity, consent, software sources and recovery controls. These counts measure exposed methods, not independently demonstrated exploits.

| Method | Criterion | Handler file and line | Evidence | Recommended action |
|---|---|---|---|---|
| `agent:detectClis` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:1299` | Forced adapter refresh probes executable versions (cli-detection.service.ts:300,407, copilot-cli.adapter.ts:57). | Scoped remote variant later |
| `agent:getConfig` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:430` | Cold config read calls detectAll, capable of an executable probe (cli-detection.service.ts:265–277,407). | Scoped remote variant later |
| `agent:listCliModels` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:1326` | listAll calls listModelsForAll (cli-model-list.service.ts:77), including adapter probes. | Scoped remote variant later |
| `agent:setClaudeBuiltin` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:631` | Persists host tool or skill opt-ins, including synced skills (690–732). | Scoped remote variant later |
| `agent:setConfig` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:1053` | Still accepts cursorApiKey and decision model credentials at 943–946,1026,1052–1055 despite the gate’s three forbidden fields. | Scoped remote variant later |
| `auth:clearWorkspaceOverride` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/auth/workspace-scope-methods.ts:88` | Removes workspace authentication overrides, changing effective identity. | Host-only |
| `auth:codexLoginCancel` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts:115` | Cancels the host Codex login operation. | Host-only |
| `auth:deleteStoredKey` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:281` | Clears the direct credential or deletes the selected provider key. | Host-only |
| `auth:getApiKeyStatus` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:414` | Emits configured provider key suffixes at 418 (mask-key-hint.ts:31). | Scoped remote variant later |
| `auth:getAuthStatus` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-methods.ts:89` | Returns apiKeyHint through auth-status-cache.ts:269, auth-status-probes.ts:94 and mask-key-hint.ts:31 (last four characters only). | Scoped remote variant later |
| `auth:saveSettings` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts:90` | Writes authentication routing and secrets via scopeResolver and credential storage at 170–209. | Host-only |
| `auth:setApiKey` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:191` | Sets or deletes a host provider key at 191–196. | Host-only |
| `auth:setDirectAnthropicApiKey` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:88` | Writes the direct Anthropic credential. | Host-only |
| `autocomplete:agents` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.handlers.ts:107` | Supplied root selects agent discovery under .claude/agents (agent-discovery.service.ts:205–245). | Scoped remote variant later |
| `autocomplete:commands` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.handlers.ts:181` | Supplied root selects .claude commands and skills (command-discovery.service.ts:253–296). | Scoped remote variant later |
| `bots:create` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/bots-rpc.handlers.ts:80` | Creates a bot with caller-defined tool requirements and approval mode including auto (rpc-bots.schemas.ts:107–124). | Scoped remote variant later |
| `bots:update` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/bots-rpc.handlers.ts:83` | Updates bot definitions including approval policy (rpc-bots.schemas.ts:111–124). Require a host decision for such fields. | Scoped remote variant later |
| `config:clearScopeOverride` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/config-scope-rpc.handlers.ts:126` | Can clear authMethod, provider ID and provider overrides at 120–143 and reset the SDK. | Scoped remote variant later |
| `config:models-list` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.ts:655` | Provider session catalog invokes fetchModels, including registered dynamic CLI fetchers (provider-rpc.handlers.ts:408–421). | Scoped remote variant later |
| `context:getAllFiles` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/context-rpc.handlers.ts:82` | Caller root selects the index. context.service.ts:532 and workspace-file-index.service.ts:262–287 initialize it without open-folder admission. | Scoped remote variant later |
| `context:getFileSuggestions` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/context-rpc.handlers.ts:125` | Suggestions initialize and query the same caller-selected index (context.service.ts:575–580). | Scoped remote variant later |
| `db:reset` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/persistence-rpc.handlers.ts:420` | The confirmation fallback accepts a fixed literal at 517 without requiring the single-use challenge. Renames the live host database and opens a fresh one at 460–474. | Host-only |
| `file:saveContent` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/file-edit-rpc.handlers.ts:161` | Atomic replacement of editable workspace files after root and conflict checks can change existing scripts or Git configuration. No execution-sensitive file policy at 119–161. | Scoped remote variant later |
| `file:viewContent` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/file-view-rpc.handlers.ts:116` | Normal view admits workspace files including credential files. file-link-root-policy.ts:352–366 lacks the credential test at 401. | Scoped remote variant later |
| `gateway:blockBinding` | C3, C5 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:431` | Caller status at 430 persists through gateway.service.ts:425 and binding.store.ts:193–202 without the approval code check at gateway.service.ts:268–271. Returns pairingCode via 440,579. | Host-only |
| `gateway:getAllowList` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:492` | Returns the configured external identity list. | Scoped remote variant later |
| `gateway:listBindings` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:335` | Returns external chat and allowlist identifiers and names at 571–575. Public mapper at 588 removes only the pairing code. | Scoped remote variant later |
| `gateway:listDiscordGuilds` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:553` | Reveals guild membership of the configured account. | Scoped remote variant later |
| `git:addWorktree` | C1, C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:376` | Passes requested destination through to worktree creation. Absolute locations are accepted (worktree-path.ts:55–59). Checkout can run hooks. | Scoped remote variant later |
| `git:applyHunks` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:845` | Applies patches to index or worktree via Git, including index writes (git-info.service.ts:2356–2429,2559). | Scoped remote variant later |
| `git:checkout` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:1090` | Branch checkout permits post-checkout and filters (git-info.service.ts:3100–3148). | Host-only |
| `git:commit` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:625` | Normal commit runner permits repository commit hooks (git-info.service.ts:1500–1501). | Host-only |
| `git:diffFile` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:745` | Returns diff content for requested files including working-tree bytes (git-info.service.ts:1886,2707). No sensitive-path exclusion. | Scoped remote variant later |
| `git:discard` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:587` | Runs checkout or restore including worktree filters (git-info.service.ts:1303–1305). | Scoped remote variant later |
| `git:fetch` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:934` | Fetch invokes configured transport and credential helpers (git-remote-sync.ts:111). | Host-only |
| `git:generateCommitMessage` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/git-workflow-rpc.handlers.ts:180` | Sends staged patch to the configured model without a secret filter (commit-message-generator.service.ts:105–124,186). | Scoped remote variant later |
| `git:info` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:234` | git-info.service.ts:993 runs status with repository config. A configured filesystem monitor can launch during a read. | Scoped remote variant later |
| `git:operationAbort` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-workflow-rpc.handlers.ts:263` | Runs Git abort, potentially restoring the working tree through configured filters (git-operation-actions.ts:158). | Scoped remote variant later |
| `git:operationContinue` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-workflow-rpc.handlers.ts:295` | Runs commit or continues the operation with Git hooks (git-operation-actions.ts:182). | Host-only |
| `git:prStatus` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-workflow-rpc.handlers.ts:224` | Can launch the desktop gh process (github-pr-status.reader.ts:635–642). | Scoped remote variant later |
| `git:pull` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:914` | Pull uses configured transport and can invoke post-merge even for fast-forward (git-remote-sync.ts:96). | Host-only |
| `git:push` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:894` | Git push uses configured transport and pre-push hook (git-remote-sync.ts:74–84). | Host-only |
| `git:remotes` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:1159` | Returns fetch and push URLs verbatim from remote -v, including any embedded credentials (git-info.service.ts:3603,3635–3637). | Scoped remote variant later |
| `git:removeWorktree` | C1, C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:443` | Dispatches managed Git removal with supplied worktree path and force (git-info.service.ts:1182, agent-worktree-admin.ts:154–159). Linked worktrees can lie outside the open root. | Host-only |
| `git:reviewFile` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:275` | Returns review file data by path and revision without a credential exclusion in the RPC. | Scoped remote variant later |
| `git:showFile` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:696` | Returns HEAD file content by relative path without credential filtering (git-info.service.ts:1615–1626). | Scoped remote variant later |
| `git:stage` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:525` | Git add uses configured clean filters and may run post-index-change (git-info.service.ts:1207). | Scoped remote variant later |
| `git:stashApply` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:953` | Rewrites worktree and index through Git stash apply (git-info.service.ts:3398). | Scoped remote variant later |
| `git:stashDrop` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:967` | Changes stash references via Git through execWrite with GIT_HOOK_TIMEOUT_MS and no hook isolation here (git-info.service.ts:3398–3400). | Scoped remote variant later |
| `git:stashPop` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:960` | Rewrites worktree and index through Git stash pop (git-info.service.ts:3398). | Scoped remote variant later |
| `git:unstage` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:550` | Git reset updates the index and can trigger post-index-change (git-info.service.ts:1237). | Scoped remote variant later |
| `harness:initialize` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:515` | Returns existingPresets at 540 from the unredacted preset loader. | Scoped remote variant later |
| `harness:load-presets` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:804` | Loads persisted preset configurations containing MCP server definitions (harness-config-store.service.ts:180–182,235–242,274). | Scoped remote variant later |
| `harness:start-new-project` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:1125` | Calls a profile-selected executable for toolchain probing (toolchain-probe.ts:47–48,115). | Scoped remote variant later |
| `indexing:acknowledgeDisclosure` | C1, C5 | `libs/backend/rpc-handlers/src/lib/handlers/indexing-rpc.handlers.ts:405` | Records disclosure acceptance for caller-selected fingerprint (indexing-control.service.ts:1359–1360). | Scoped remote variant later |
| `indexing:dismissStale` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/indexing-rpc.handlers.ts:380` | Reads repository metadata at supplied root (indexing-control.service.ts:1352–1353). | Scoped remote variant later |
| `indexing:getStatus` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/indexing-rpc.handlers.ts:145` | Caller root drives fingerprint and HEAD reads (indexing-control.service.ts:357–358). | Scoped remote variant later |
| `indexing:resume` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/indexing-rpc.handlers.ts:307` | Fingerprints caller root and can start a fresh scan (indexing-control.service.ts:1281–1300). | Scoped remote variant later |
| `indexing:setPipelineEnabled` | C1, C5 | `libs/backend/rpc-handlers/src/lib/handlers/indexing-rpc.handlers.ts:350` | Fingerprints supplied root and can start memory collection (indexing-control.service.ts:1332–1345). | Scoped remote variant later |
| `indexing:start` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/indexing-rpc.handlers.ts:234` | Starts pipeline against supplied root, including fingerprint and repository reads (indexing-control.service.ts:557,709–710). | Scoped remote variant later |
| `llm:clearProviderBaseUrl` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:878` | Clears the configured provider destination and restores fallback routing. | Host-only |
| `llm:removeApiKey` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:508` | Deletes legacy and SDK credentials at 508–517. | Host-only |
| `llm:setApiKey` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:432` | Stores a provider secret and can change the active SDK authentication route at 480–487. | Host-only |
| `llm:setDefaultProvider` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:602` | Changes the host default provider for subsequent requests. | Host-only |
| `machines:inventory` | C2 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:423` | Invokes an SSH workspace-list command using the draft security profile (machines-service.ts:1317–1325). | Host-only |
| `machines:retry` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:241` | Reloads the saved machine token and reconnects (machines-service.ts:1806–1817). | Host-only |
| `mcpDirectory:disconnectOAuth` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/mcp-directory-rpc.handlers.ts:888` | Disconnects a desktop OAuth integration. | Host-only |
| `mcpDirectory:listInstalled` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/mcp-directory-rpc.handlers.ts:703` | Returns server configs. Rows without approval retain config and Claude rows carry entry.config (mcp-install.service.ts:745–751,781, mcp-json-format.ts:130–147). | Scoped remote variant later |
| `provider:addAccount` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:267` | Adds a persistent provider profile. | Host-only |
| `provider:addCustomEntry` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:973` | Creates a custom provider and stores its key at 974. | Host-only |
| `provider:cancelAccountSignIn` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:315` | Controls a desktop account sign-in operation. | Host-only |
| `provider:getAccountStatus` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:383` | Returns the same account summary and possibly an in-progress operation. | Scoped remote variant later |
| `provider:getAccountUsage` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:274` | Returns quota owner and owner evidence alongside account usage. | Scoped remote variant later |
| `provider:getPlanLimits` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:318` | Returns full plan snapshot including owners (plan-limits-snapshot.service.ts:205). | Scoped remote variant later |
| `provider:listAccounts` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:360` | Snapshot includes profile IDs, labels and owner data at 714,815–826. | Scoped remote variant later |
| `provider:listModels` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:703` | Live catalog routes call CLI adapters at 344–346,414–421, including ACP session creation (copilot-cli.adapter.ts:103–117). | Scoped remote variant later |
| `provider:removeAccount` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:280` | Removes a stored provider profile. | Host-only |
| `provider:removeCustomEntry` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:1046` | Removes the provider and deletes its stored credential. | Host-only |
| `provider:renameAccount` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:274` | Relabels an existing desktop login identity. | Host-only |
| `provider:revealAccountEmail` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:398` | Returns the signed-in account's unmasked email. | Host-only |
| `provider:setAccountDefault` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:300` | Changes the default credential identity. | Host-only |
| `provider:setAccountSelection` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:287` | Selects the credential identity for a scope. | Host-only |
| `provider:signOutAccount` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:320` | Invokes sign-out for an existing desktop account. | Host-only |
| `provider:updateCustomEntry` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:1001` | Changes provider definition independently of optional key replacement at 1005. | Host-only |
| `ptahCli:delete` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/ptah-cli-rpc.handlers.ts:262` | Deletes a host-managed CLI identity through the registry. | Host-only |
| `review:clearBotToken` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:259` | Deletes the review bot token. | Host-only |
| `review:getBotIdentity` | C3, C5 | `libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:209` | Reads the GitHub login with the stored token and records it in the live publication gate at 223. | Host-only |
| `review:setBotToken` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:251` | Replaces the review bot token. | Host-only |
| `review:setPublicationPause` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:457` | Can remove the pause on external publication. | Host-only |
| `review:updateSettings` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:426` | Can enable live publication under stored credentials and write its gate. | Host-only |
| `session:rewindFiles` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts:2033` | SDK rewrite precedes the check of changed paths at 2044–2077. Throwing afterwards cannot prevent an out-of-root restore. | Scoped remote variant later |
| `skillsSh:getPopular` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/skills-sh-rpc.handlers.ts:795` | Cache miss runs the same CLI from workspace or home. | Scoped remote variant later |
| `skillsSh:search` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/skills-sh-rpc.handlers.ts:275` | Search falls back to a local npx skills process (skills-sh-cli.ts:106). | Scoped remote variant later |
| `skillSynthesis:applyProposal` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts:446` | Applies an enhancement proposal to an installed clone. | Host-only |
| `skillSynthesis:rebaseClone` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts:599` | Replaces clone content from upstream via cloneRebase. | Host-only |
| `skillSynthesis:revertEnhancement` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts:562` | Restores a historical skill or agent file after mutability checks. | Host-only |
| `skillSynthesis:saveCloneBody` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts:722` | Persists a supplied skill or agent body to the host mirror. | Host-only |
| `voice:setApiKey` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/voice-rpc.handlers.ts:788` | Writes or clears the host voice provider key. | Host-only |
| `voice:setConfig` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/voice-rpc.handlers.ts:591` | Sets custom Whisper source and model. Directory mode selects a caller-specified host path (libs/backend/voice-providers/src/lib/local/model-settings.ts:76–78). | Scoped remote variant later |
| `voice:setTtsConfig` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/voice-rpc.handlers.ts:418` | Sets custom Kokoro model directory (libs/backend/voice-providers/src/lib/local/model-settings.ts:97–99). Limit to host-approved models. | Scoped remote variant later |
| `webSearch:deleteApiKey` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/web-search-rpc.handlers.ts:164` | Deletes a provider credential from secretStorage. | Host-only |
| `webSearch:setApiKey` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/web-search-rpc.handlers.ts:132` | Stores a search provider credential through secretStorage. | Host-only |
| `wizard:preview-skills-for-consent` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1445` | Even preview stages a package at 1573 through skills-sh-cli.ts:236,106. | Scoped remote variant later |
| `wizard:recommend-analysis-skills` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1183` | Supplies CLI-capable search during analysis recommendations. | Scoped remote variant later |
| `wizard:recommend-skills` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1360` | Supplies the same CLI-capable search callback to recommendations. | Scoped remote variant later |
| `wizard:search-skills` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1380` | Delegates to the CLI-capable skills search at skills-sh-rpc.handlers.ts:275. | Scoped remote variant later |
| `workspace:switch` | C1, C5 | `libs/backend/rpc-handlers/src/lib/handlers/workspace-rpc.handlers.ts:383` | switchWorkspace creates missing registrations before activation (workspace-context-manager.ts:126–140). | Scoped remote variant later |

## Gate behavior and gaps

- The inventory comes from `libs/shared/src/lib/types/rpc.types.ts:3855–4452` and the handler registrations wired through `apps/ptah-electron/src/di/phase-4-handlers.ts` and shared registration. In `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts:11,145–163`, exact membership precedes the case-sensitive `remoteAccess:` prefix test (constant in `rpc-remote-access.types.ts:4`). Unknown names, including unregistered prefix variants, fail closed. No prefix escape identified.
- Lines 113–120 and 181 admit newly registered methods by default. Use an exhaustive policy keyed by `RpcMethodName` with runtime default denial. Require a handler owner and a remote request/response schema for each allowed operation. Enforce the same source-sensitive checks in shared handlers to cover other entry paths.
- Lines 122–127,164–180 reject own properties `codexAutoApprove`, `mcpExternalCallerAccess` and `browserAllowLocalhost` even when false. Other fields pass, including credential writes. Arrays and null skip that object check. This is a validation gap at the gate, with actual acceptance dependent on the handler. The initial gate only checked `codexAutoApprove` here and the exact `agentOrchestration.codexAutoApprove` key on `settings:set`. The latter RPC is now denied entirely.
- `libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.ts:80–113` checks the frame, correlation ID and gate before forwarding params with client source. A safe request ID for `agent:permissionResponse` does not establish authority. `agent-rpc.handlers.ts:1383–1413` parses the response, logs the source and forwards the decision and optional modified input by ID. Keep legitimate prompt responses. Bind the pending request to its session and authorized audience, consume once, and revalidate any changed input against the actual action approved.
- Fire-and-forget responses follow a separate allowlist outside the counts. `remote-rpc-dispatch.ts:22–47,66–74` validates a parsed prompt ID and forwards the original frame. Dispatch a single canonical parsed payload and apply the same pending-request checks to both transports. No claim here that an unmatched ID succeeds.

## C4 permission transitions

`libs/backend/rpc-handlers/src/lib/remote-access/permission-transition-guard.ts:35–78` serializes changes, checks the remote source and refuses a failed transition computation. In the same directory, `permission-fields.ts:24–33,48–55,61–122,146–165,190–220` covers stored, effective and live autopilot state, resolved lane permissions and Codex sandbox modes including `danger-full-access`. It checks newly introduced `yolo` values. Existing full access is a separate policy decision.

| Writer | Coverage |
|---|---|
| `config:model-set` | Optional autopilot update goes through the transition path at `config-rpc.handlers.ts:314–355`. |
| `config:autopilot-toggle` | Checks the saved and SDK target state at `config-rpc.handlers.ts:409–470`. |
| `settings:set` | `settings-rpc.handlers.ts:245–319` guards `autopilot.enabled`, `autopilot.permissionLevel`, `agentOrchestration.cliLaneDefaults` and `agentOrchestration.codexSandboxMode`. Now host-only, as is import. Broad scoped key matching at `file-settings-keys.ts:567,580` merits regression tests. No confirmed alias bypass. |
| `agent:setConfig` | Guard checks the prepared lane merge at `agent-rpc.handlers.ts:836–881,1074–1079` and `cli-lane-defaults-config.ts:224–229`. Separate C5 credential issue remains. |
| `config:clearScopeOverride` | Scope keys in `config-scope-rpc.handlers.ts:36–56,109–144` and `rpc-auth.types.ts:447` concern authentication and model routing. No direct permission key found. |

No demonstrated direct C4 elevation through those writers. The transition guard does not substitute for consent to install a server, trust a workspace, change a bot approval rule or approve a gateway identity.

## Borderline decisions

- **Workspace and files.** Switching creates an unknown registration before activation. Restrict it to previously admitted canonical roots. Removing a folder does not confer new root authority. Rewind is limited to session checkpoints, but the visible path check happens after mutation. Binary viewing has image checks at `file-view-rpc.handlers.ts:247–293`. Model directory selection is deferred file access, without evidence of arbitrary plaintext disclosure.
- **Terminal and Git.** No standalone terminal, hook editor or workspace-script launcher appears in this registry. `command:execute` is denied. Fixed metadata reads are retained where no extra execution path was identified. `git:stashShow` returns names and status at `git-info.service.ts:3461–3494`. For writes, transports and status, repository configuration matters. The shared runner inherits the environment at `exec-git.ts:840`. Require trusted configuration or approval before invoking helpers. Managed worktree removal is limited to worktrees.
- **Automation.** `cron-job.service.ts:135–142,164–198` reserves the internal handler prefix and checks path syntax and outputs. That does not admit a caller-selected working directory. `ptahCli:create` changes an agent identity and key source. Its request has no command field. Wizard agent files, skill projections and bot auto rules are treated as persistent trust decisions without claiming immediate shell execution. `skillsSh:detectRecommended` matches locally at `skills-sh-rpc.handlers.ts:838–852`.
- **Accounts and sessions.** Presence-only responses such as `auth:getStatus`, `llm:getProviderStatus` and `webSearch:getApiKeyStatus` can stay. Key suffixes, account owners and identity lists need redaction. Chat history and session controls remain available under the stated parity requirement. Machine session and prompt forwarding at `machines-rpc.handlers.ts:274–303` is distinct from pairing and changing host trust.
- **Desktop recovery.** Database reset targets a fixed database. Its static confirmation fallback defeats the challenge requirement, so it is classified under C5 for desktop recovery control.

## Already denied in the updated gate

The original named exclusions remain host-only under `remote-rpc-gate.ts:13–37`. They cover desktop dialogs, exports, imports, editors, sign-in, windows and command dispatch.

`settings:export`, `settings:import`, `quality:export`, `enhancedPrompts:download`, `file:save-dialog`, `workspace:addFolder`, `file:pick`, `file:pick-images`, `artifacts:openLink`, `db:openBindingFolder`, `mcpDirectory:connectOAuth`, `auth:codexLogin`, `agent:openCliSignIn`, `provider:startAccountSignIn`, `editor:openFile`, `editor:openWorkspace`, `editor:openMerge`, `displayWindow:open`, `displayWindow:close`, `gitWindow:open`, `gitWindow:close`, `command:execute`

The prefix exclusion at line 156 covers all of `remoteAccess:getStatus`, `remoteAccess:enable`, `remoteAccess:disable`, `remoteAccess:createPairingCode`, `remoteAccess:cancelPairingCode`, `remoteAccess:resumePairing`, `remoteAccess:signOutAllDevices`, `remoteAccess:setManualOrigin`, `remoteAccess:recheckManualMapping`, `remoteAccess:confirmManualMappingTarget`.

Two further exclusions are prudent. `harness:repairBlocked` forwards selected paths to the repair service (`harness-rpc.handlers.ts:1270–1275`, `harness-health-rpc.service.ts:241`). `agent:e2eSeedPermission` is a test seam with an environment check (`agent-rpc.handlers.ts:1516`). Neither needs remote production access.

### Initial findings now covered by named exclusions

These 53 methods are excluded from the current recommendation count. Preserve the exclusions. Evidence describes the underlying handlers if reached.

| Method | Criterion | Handler file and line | Evidence | Recommended action |
|---|---|---|---|---|
| `agent:installCli` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/cli-setup-rpc.handlers.ts:74` | Dispatches the CLI installer on the desktop (handler line 107, cli-install-runner.ts:201,352). | Host-only |
| `capabilities:setEnabled` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/capability-rpc.handlers.ts:273` | Can explicitly enable MCP, persist capability changes and refresh the gateway. Inventory check at 315 skips unverified inventory. | Scoped remote variant later |
| `cron:create` | C1, C2 | `libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.ts:131` | Creates user-attributed background jobs with caller prompt and cwd. Root syntax checks at cron-job.service.ts:164–179 do not require an open folder. | Host-only |
| `cron:runNow` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.ts:189` | Immediately dispatches stored work by ID, including the internal-handler branch at job-runner.ts:509–518. | Host-only |
| `cron:toggle` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.ts:181` | Can enable an existing background job without confirming its current payload. | Host-only |
| `cron:update` | C1, C2 | `libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.ts:157` | Patches scheduled prompts, roots and outputs (cron-job.service.ts:497–537). job-runner.ts:661–681 executes with that cwd and connectors. | Host-only |
| `diagnostics:go-vet-consent-set` | C2, C5 | `libs/backend/rpc-handlers/src/lib/handlers/diagnostics-consent-rpc.handlers.ts:222` | Grants consent for a host Go binary. Root and token checks at 197–215 bind consent to a binary, not desktop origin. | Host-only |
| `file:exists` | C1 | `libs/backend/rpc-handlers/src/lib/handlers/file-rpc.handlers.ts:86` | Returns exists(params.path) for any nonempty path. | Scoped remote variant later |
| `file:open` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/file-open-rpc.handlers.ts:93` | Launches a desktop editor even though the file target itself is contained. | Host-only |
| `file:read` | C1, C3 | `libs/backend/rpc-handlers/src/lib/handlers/file-rpc.handlers.ts:75` | Returns readFile(params.path) after a truthiness check only. | Scoped remote variant later |
| `gateway:approveBinding` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:350` | Approves an external binding with supplied code, session and workspace. | Host-only |
| `gateway:attachSession` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:377` | Routes a host session to an approved external binding. | Host-only |
| `gateway:registerDiscordCommands` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:544` | Publishes commands via the desktop Discord integration. | Host-only |
| `gateway:setAllowList` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:509` | Replaces allowed external identities with caller-supplied strings. | Host-only |
| `gateway:setDiscordAppId` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:534` | Changes the Discord application identity. | Host-only |
| `gateway:setToken` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:313` | Changes platform credentials including the Slack app token. | Host-only |
| `gateway:start` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts:254` | Starts one or all external messaging adapters. | Host-only |
| `harness:apply` | C2, C5 | `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:698` | Writes agent definitions with tool lists, installs MCP and skills at 728–740. MCP uses agent provenance (harness-mcp-install.service.ts:82), so this is separate from direct stdio auto-approval. | Host-only |
| `harness:create-skill` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:590` | Creates a skill plugin and projects it into the workspace at 601. | Host-only |
| `harness:set-skill-selection` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:1310` | Writes the active harness skill selection through the host selection service. | Host-only |
| `llm:setProviderBaseUrl` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:786` | Changes the endpoint used by a configured provider. URL validation at 773 does not grant desktop consent. | Host-only |
| `machines:add` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:191` | Registers an SSH alias and machine draft. | Host-only |
| `machines:draft.cancel` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:318` | Cancellation can trigger owned tunnel key cleanup (machines-service.ts:1015–1025). | Host-only |
| `machines:draft.create` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:306` | Creates host security setup state for an alias and profile (machines-service.ts:937–951). | Host-only |
| `machines:draft.save` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:329` | Commits machine setup through draftSave. | Host-only |
| `machines:draft.update` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:314` | Changes draft SSH security profile used by operator calls (machines-service.ts:962–972,1317–1325). | Host-only |
| `machines:hostKey.confirm` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:355` | Confirms or replaces the host pin (machines-service.ts:1216–1218). | Host-only |
| `machines:hostKey.observe` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:344` | Starts host trust observation using a target and proposed profile (machines-service.ts:1169–1175). | Host-only |
| `machines:pair` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:196` | Initiates worker pairing from the host with supplied code and options. | Host-only |
| `machines:pairViaSsh` | C2, C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:201` | Initiates the desktop SSH pairing flow. | Host-only |
| `machines:profile.apply` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:449` | Saves a security profile with caller-supplied observation and fingerprint. | Host-only |
| `machines:remove` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:207` | Removes host trust state and can revoke the worker token (machines-service.ts:1706). | Host-only |
| `machines:tunnel.cleanup` | C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:414` | Modifies tunnel key state for the supplied target. | Host-only |
| `machines:tunnel.install` | C2, C5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:369` | Runs the SSH tunnel installation operation. | Host-only |
| `mcpDirectory:install` | C2 | `libs/backend/rpc-handlers/src/lib/handlers/mcp-directory-rpc.handlers.ts:439` | Constructor fixes provenance to user at 223. MCP intent store bypasses pending approval for user installs (mcp-intent-store.ts:821). | Host-only |
| `mcpDirectory:makeGlobal` | C2, C5 | `libs/backend/rpc-handlers/src/lib/handlers/mcp-directory-rpc.handlers.ts:537` | Promotes a workspace server to global scope through mcp-install.service.ts:324–329. | Host-only |
| `mcpDirectory:setStdioApproval` | C2, C5 | `libs/backend/rpc-handlers/src/lib/handlers/mcp-directory-rpc.handlers.ts:605` | Passes the caller's approval decision to the stdio intent store. | Host-only |
| `plugins:add-marketplace` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/plugin-rpc.handlers.ts:673` | Registers a new software source in the host marketplace registry. | Host-only |
| `plugins:install-external` | C2, C5 | `libs/backend/rpc-handlers/src/lib/handlers/plugin-rpc.handlers.ts:756` | Same RPC offers consent at 746 and confirms installation. Can install external MCP at 865. | Host-only |
| `plugins:replace-kept-items` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/plugin-rpc.handlers.ts:1126` | Consumes local-item approval IDs and replacement choices and reconciles at 1142. | Host-only |
| `plugins:resolve-config-home` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/plugin-rpc.handlers.ts:1188` | Adopts folder plugin config and refreshes the user layer at 1198. | Host-only |
| `plugins:save-config` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/plugin-rpc.handlers.ts:522` | Persists enabled plugins and disabled skills and reconciles the harness at 542–551. | Host-only |
| `ptahCli:create` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/ptah-cli-rpc.handlers.ts:171` | Creates a persistent agent with a supplied key or shared-connection credential source. Schema at 165–170 accepts no executable. | Host-only |
| `ptahCli:update` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/ptah-cli-rpc.handlers.ts:231` | Changes enabled state, credential source and API key for a registered agent (213–234). | Host-only |
| `settings:get` | C3 | `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts:212` | Returns unfiltered configuration by key. Electron reads file settings including provider.cursor.apiKey and gateway token ciphertext (electron-workspace-provider.ts:99–100, file-settings-keys.ts:187,273–281). | Scoped remote variant later |
| `settings:set` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts:282` | Generic file-setting writes include mcp.externalCallerAccess, browser.allowLocalhost, gateway allowlists and provider base URLs (file-settings-keys.ts:182–188,208,273–282,575–580). | Scoped remote variant later |
| `skillsSh:install` | C2, C5 | `libs/backend/rpc-handlers/src/lib/handlers/skills-sh-rpc.handlers.ts:452` | Installs a package through sourceRoots and propagates the result. Direct RPC at 375 supplies no wizard verification callback. | Host-only |
| `skillsSh:makeGlobal` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/skills-sh-rpc.handlers.ts:606` | Promotes an installed workspace skill into the global skill library. | Host-only |
| `skillSynthesis:restoreQuarantinedAgent` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts:895` | Restores an agent from workspace quarantine. | Host-only |
| `wizard:install-skills-with-consent` | C2, C5 | `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1718` | Accepts caller approval records for staged script-bearing packages and persists consent at 1730–1755. | Host-only |
| `wizard:retry-item` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/wizard-generation-rpc.handlers.ts:1308` | Re-enters agent generation using saved checkpoint and item selection at 1313–1393. | Host-only |
| `wizard:submit-selection` | C5 | `libs/backend/rpc-handlers/src/lib/handlers/wizard-generation-rpc.handlers.ts:705` | Starts the agent-generation run for selected agents. orchestrator.service.ts:1086 writes rendered agent files. | Host-only |
| `workspace:registerFolder` | C1, C5 | `libs/backend/rpc-handlers/src/lib/handlers/workspace-rpc.handlers.ts:291` | Registers a caller path with createWorkspace and adds it to the trusted folder set at 301. | Scoped remote variant later |

## Retain under existing handler checks and the conditions above

The following 350 entries complete the registry partition. Grouping uses the registration or dispatch file. Retain means no additional blanket exclusion established for C1–C5 in this review. It does not certify downstream code, content supplied by users, or future adapters.

- `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts` — `machines:list`, `machines:sshAliases`, `machines:readiness`, `machines:workspaces`, `machines:sessions`, `machines:session.attach`, `machines:session.detach`, `machines:session.replay`, `machines:session.start`, `machines:session.continue`, `machines:session.stop`, `machines:permission.respond`, `machines:storage.preflight`

- `libs/backend/rpc-handlers/src/lib/handlers/agent-message-rpc.handlers.ts` — `agent:previewMessage`, `agent:sendMessage`, `agent:listMessageReceipts`, `agent:getMessageReceipt`, `agent:getQueuedMessageBody`, `agent:getLaneComposerOptions`, `agent:retryMessage`, `agent:cancelMessage`, `agent:listParentDeliveries`, `agent:retryParentDelivery`, `agent:cancelParentDelivery`

- `libs/backend/rpc-handlers/src/lib/handlers/agent-outcome-rpc.handlers.ts` — `agent:outcomeSignals`

- `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts` — `agent:getClaudeBuiltins`, `agent:permissionResponse`, `agent:pendingPermissions`, `agent:stop`, `agent:resumeCliSession`

- `libs/backend/rpc-handlers/src/lib/handlers/analytics-rpc.handlers.ts` — `analytics:spendSummary`

- `libs/backend/rpc-handlers/src/lib/handlers/artifact-rpc.handlers.ts` — `artifacts:list`

- `libs/backend/rpc-handlers/src/lib/handlers/attention-rpc.handlers.ts` — `attention:getSnapshot`

- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts` — `auth:getHealth`, `auth:testConnection`, `auth:getCodexReadiness`, `auth:getEffectiveRoute`, `auth:checkConnection`, `auth:getScope`, `auth:verifyDraftConnection`, `auth:cancelDraftVerification`, `auth:getStatus`

- `libs/backend/rpc-handlers/src/lib/handlers/boot-rpc.handlers.ts` — `boot:getReadiness`

- `libs/backend/rpc-handlers/src/lib/handlers/bots-rpc.handlers.ts` — `bots:list`, `bots:get`, `bots:set-enabled`, `bots:archive`, `bots:restore`, `bots:delete`, `bots:preview-import`, `bots:upload-avatar`, `bots:get-avatar`

- `libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.handlers.ts` — `agent:getCapabilityMatrix`

- `libs/backend/rpc-handlers/src/lib/handlers/capability-rpc.handlers.ts` — `capabilities:getState`, `capabilities:getEffective`

- `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts` — `chat:start`, `chat:continue`, `chat:carry-over-check`, `chat:carry-over`, `chat:setStreamViewport`, `chat:abort`, `chat:tab-closed`, `chat:queued-list`, `chat:queued-withdraw`, `chat:queued-steer`, `chat:pending-questions`, `chat:running-agents`, `chat:agent-sessions`, `chat:cancel-queued-start`, `chat:resume`, `chat:history-page`, `agent:backgroundList`

- `libs/backend/rpc-handlers/src/lib/handlers/cli-setup-rpc.handlers.ts` — `agent:cancelCliInstall`, `agent:getCliInstallState`

- `libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.ts` — `config:model-switch`, `config:model-get`, `config:autopilot-toggle`, `config:autopilot-get`, `config:effort-get`, `config:effort-set`, `config:pricing-get`, `config:model-set`

- `libs/backend/rpc-handlers/src/lib/handlers/config-scope-rpc.handlers.ts` — `config:getScopes`

- `libs/backend/rpc-handlers/src/lib/handlers/corpus-rpc.handlers.ts` — `corpus:list`, `corpus:get`, `corpus:build`, `corpus:prime`, `corpus:query`, `corpus:reprime`, `corpus:rebuild`, `corpus:delete`, `corpus:suggest`

- `libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.ts` — `cron:list`, `cron:get`, `cron:delete`, `cron:runs`, `cron:nextFire`

- `libs/backend/rpc-handlers/src/lib/handlers/decision-model-catalog-rpc.handlers.ts` — `agent:listDecisionModels`

- `libs/backend/rpc-handlers/src/lib/handlers/diagnostics-consent-rpc.handlers.ts` — `diagnostics:go-vet-consent-get`

- `libs/backend/rpc-handlers/src/lib/handlers/display-window-rpc.handlers.ts` — `displayWindow:status`, `displayWindow:publishState`, `displayWindow:getState`, `displayWindow:action`

- `libs/backend/rpc-handlers/src/lib/handlers/editor-rpc.handlers.ts` — `editor:detectTargets`

- `libs/backend/rpc-handlers/src/lib/handlers/embedder-rpc.handlers.ts` — `embedder:status`, `embedder:retry`

- `libs/backend/rpc-handlers/src/lib/handlers/enhanced-prompts-rpc.handlers.ts` — `enhancedPrompts:getStatus`, `enhancedPrompts:runWizard`, `enhancedPrompts:setEnabled`, `enhancedPrompts:regenerate`, `enhancedPrompts:cancel`, `enhancedPrompts:getRunState`, `enhancedPrompts:getPromptContent`

- `libs/backend/rpc-handlers/src/lib/handlers/file-view-rpc.handlers.ts` — `file:viewBinary`

- `libs/backend/rpc-handlers/src/lib/handlers/gateway-rpc.handlers.ts` — `gateway:status`, `gateway:stop`, `gateway:listMessages`, `gateway:test`, `gateway:getDiscordAppId`, `gateway:detachSession`

- `libs/backend/rpc-handlers/src/lib/handlers/git-change-set-rpc.handlers.ts` — `git:turnChangeSets`

- `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts` — `git:reviewChanges`, `git:worktrees`, `git:branches`, `git:stashList`, `git:stashShow`, `git:tags`, `git:lastCommit`

- `libs/backend/rpc-handlers/src/lib/handlers/git-watch-rpc.handlers.ts` — `git:watchRoots`

- `libs/backend/rpc-handlers/src/lib/handlers/git-window-rpc.handlers.ts` — `gitWindow:status`, `gitWindow:publishScope`, `gitWindow:getScope`, `gitWindow:setMode`

- `libs/backend/rpc-handlers/src/lib/handlers/git-workflow-rpc.handlers.ts` — `git:cancelOperation`, `git:log`

- `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts` — `harness:suggest-config`, `harness:search-skills`, `harness:discover-mcp`, `harness:generate-prompt`, `harness:generate-claude-md`, `harness:save-preset`, `harness:design-agents`, `harness:generate-skills`, `harness:generate-document`, `harness:analyze-intent`, `harness:get-proposal`, `harness:workflow-prompt`, `harness:health`, `harness:reconcile`, `harness:remove`, `harness:get-skill-selection`

- `libs/backend/rpc-handlers/src/lib/handlers/indexing-rpc.handlers.ts` — `indexing:pause`, `indexing:cancel`

- `libs/backend/rpc-handlers/src/lib/handlers/lane-plan-limits-rpc.handlers.ts` — `agent:getLanePlanLimits`

- `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts` — `llm:getProviderStatus`, `llm:getDefaultProvider`, `llm:setDefaultModel`, `llm:validateApiKeyFormat`, `llm:listVsCodeModels`, `llm:listProviderModels`, `llm:getProviderBaseUrl`

- `libs/backend/rpc-handlers/src/lib/handlers/mcp-directory-rpc.handlers.ts` — `mcpDirectory:search`, `mcpDirectory:getDetails`, `mcpDirectory:uninstall`, `mcpDirectory:getPopular`, `mcpDirectory:probeOAuthDiscovery`, `mcpDirectory:oauthStatus`, `mcpDirectory:listOAuthConnected`, `mcpDirectory:getOAuthRedirectUri`

- `libs/backend/rpc-handlers/src/lib/handlers/mem-rpc.handlers.ts` — `mem:searchIndex`, `mem:timeline`, `mem:getObservations`

- `libs/backend/rpc-handlers/src/lib/handlers/memory-rpc.handlers.ts` — `memory:list`, `memory:graph`, `memory:search`, `memory:get`, `memory:pin`, `memory:unpin`, `memory:forget`, `memory:rebuildIndex`, `memory:stats`, `memory:searchSymbols`, `memory:purgeBySubjectPattern`, `memory:purgeJunk`, `memory:diagnostics`, `memory:runNow`, `memory:setTriggers`, `memory:getTriggers`, `memory:listQuarantined`, `memory:restoreQuarantined`

- `libs/backend/rpc-handlers/src/lib/handlers/output-style-rpc.handlers.ts` — `outputStyle:list`, `outputStyle:get`, `outputStyle:activate`, `outputStyle:save`, `outputStyle:delete`, `outputStyle:diagnose`

- `libs/backend/rpc-handlers/src/lib/handlers/peer-session-rpc.handlers.ts` — `peerSession:list`, `peerSession:send`

- `libs/backend/rpc-handlers/src/lib/handlers/persistence-rpc.handlers.ts` — `db:health`, `db:reloadVec`

- `libs/backend/rpc-handlers/src/lib/handlers/plugin-rpc.handlers.ts` — `plugins:list-available`, `plugins:get-config`, `plugins:list-skills`, `plugins:list-marketplaces`, `plugins:remove-marketplace`, `plugins:browse-marketplace`, `plugins:uninstall-external`

- `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts` — `provider:getAmbientClaudeStatus`

- `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts` — `provider:setModelTier`, `provider:getModelTiers`, `provider:clearModelTier`, `provider:listCustomEntries`, `provider:testCustomEntry`, `provider:getBackgroundEligibility`

- `libs/backend/rpc-handlers/src/lib/handlers/ptah-cli-rpc.handlers.ts` — `ptahCli:list`, `ptahCli:testConnection`, `ptahCli:listModels`

- `libs/backend/rpc-handlers/src/lib/handlers/quality-rpc.handlers.ts` — `quality:getAssessment`, `quality:getHistory`

- `libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts` — `review:listRuns`, `review:getRun`, `review:listFindings`, `review:listRepositories`, `review:getSettings`, `review:listLanes`, `review:retryHead`, `review:refresh`, `review:exportRun`, `review:respondToFinding`, `review:rerun`

- `libs/backend/rpc-handlers/src/lib/handlers/routing-evidence-rpc.handlers.ts` — `agent:getRoutingEvidence`

- `libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts` — `session:handoffChain`, `session:handoffStatus`, `session:handoffWorkStatus`

- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts` — `session:setOrganization`, `session:getOrganization`, `session:linkTask`, `session:unlinkTask`, `session:addPrLink`, `session:removePrLink`, `session:listForTasks`

- `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts` — `session:list`, `session:load`, `session:delete`, `session:rename`, `session:validate`, `session:cli-sessions`, `session:cli-output-page`, `session:stats-batch`, `session:forkSession`, `session:status`, `session:handoffCloseResult`, `session:childTabsCloseResult`

- `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts` — `settings:getMotion`, `settings:setMotion`

- `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts` — `setup-status:get-status`, `wizard:deep-analyze`, `wizard:get-resumable-run`, `wizard:analysis-status`, `wizard:get-skill-review`, `wizard:get-setup-model`, `wizard:set-setup-model`, `wizard:generate-skill-draft`, `wizard:get-project-guidance`, `wizard:cancel-skill-install`, `wizard:cancel-analysis`, `wizard:list-analyses`, `wizard:load-analysis`

- `libs/backend/rpc-handlers/src/lib/handlers/skills-sh-rpc.handlers.ts` — `skillsSh:listInstalled`, `skillsSh:uninstall`, `skillsSh:detectRecommended`

- `libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts` — `skillSynthesis:listClones`, `skillSynthesis:getClone`, `skillSynthesis:previewEnhancement`, `skillSynthesis:getHistoryBody`, `skillSynthesis:keepClone`, `skillSynthesis:listQuarantinedAgents`, `skillSynthesis:getAgentModels`, `skillSynthesis:setAgentModel`, `skillSynthesis:invocationStats`, `skillSynthesis:getScorecards`, `skillSynthesis:getScorecardDetail`, `skillSynthesis:listSpecs`, `skillSynthesis:harvestSpecs`, `skillSynthesis:clearStaleSpecs`

- `libs/backend/rpc-handlers/src/lib/handlers/subagent-rpc.handlers.ts` — `chat:subagent-query`, `chat:dismiss-resumable-subagents`, `subagent:send-message`, `subagent:stop`, `subagent:background`, `subagent:history-page`

- `libs/backend/rpc-handlers/src/lib/handlers/surface-rpc.handlers.ts` — `surface:read`, `surface:change`, `surface:select`, `surface:action`, `surface:operation`

- `libs/backend/rpc-handlers/src/lib/handlers/tasks-evidence-rpc.handlers.ts` — `tasks:gitReconcileReport`

- `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.ts` — `tasks:hygienePlan`, `tasks:hygieneApply`, `tasks:hygieneUndo`, `tasks:hygieneDiff`, `tasks:hygieneRestore`

- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` — `tasks:list`, `tasks:get`, `tasks:getDigest`, `tasks:getArtifact`, `tasks:readFolderMarkdown`, `tasks:listFolderEntries`, `tasks:create`, `tasks:sweepFinished`, `tasks:updateStatus`, `tasks:updateMetadata`, `tasks:bulkUpdateStatus`, `tasks:bulkUpdateLabel`, `tasks:generateRegistry`, `tasks:board`, `tasks:reindex`, `tasks:adopt`, `tasks:doctorPlan`, `tasks:getViews`, `tasks:saveViews`, `tasks:rows`, `tasks:prScanStatus`

- `libs/backend/rpc-handlers/src/lib/handlers/update-rpc.handlers.ts` — `update:get-state`, `update:check-now`, `update:mark-downloaded`

- `libs/backend/rpc-handlers/src/lib/handlers/usage-rpc.handlers.ts` — `usage:getDimensionTotals`

- `libs/backend/rpc-handlers/src/lib/handlers/voice-rpc.handlers.ts` — `voice:transcribe`, `voice:getConfig`, `voice:downloadModel`, `voice:getTtsConfig`, `voice:downloadTtsModel`, `voice:synthesize`, `voice:listProviders`, `voice:listVoices`, `voice:getProviderConfig`, `voice:setProviderConfig`, `voice:testConnection`

- `libs/backend/rpc-handlers/src/lib/handlers/web-search-rpc.handlers.ts` — `webSearch:getApiKeyStatus`, `webSearch:test`, `webSearch:getConfig`, `webSearch:setConfig`

- `libs/backend/rpc-handlers/src/lib/handlers/wizard-generation-rpc.handlers.ts` — `wizard:cancel`, `wizard:get-generation-run-state`, `wizard:preview-generation`

- `libs/backend/rpc-handlers/src/lib/handlers/workspace-rpc.handlers.ts` — `workspace:getInfo`, `workspace:removeFolder`, `workspace:listRecent`

- `libs/backend/rpc-handlers/src/lib/install-scope/install-scope-notice-rpc.handlers.ts` — `harness:get-install-migration-notice`, `harness:dismiss-install-migration-notice`
