# B9c report: Settings controls a remote client cannot use

State: **partial**. Providers (except the CLI matrix), Context Management, Decision matrix page,
Search & Voice and Advanced are done. **The "Agents and lanes" matrix is not done** (see Left).
No rendered screen was checked.

## Inventory

"Phone" is a remote client. Desktop is unchanged in every row.

| Section | Control | Method | Blocked | Before | Now on a phone |
|---|---|---|---|---|---|
| Providers: Connections | Connect provider, Connect Codex, setup wizard | `auth:setApiKey`, `auth:setDirectAnthropicApiKey`, `provider:addCustomEntry`, `llm:setProviderBaseUrl` | yes | wizard opened, save failed | hidden, one notice; deep links land on Connections |
| Providers: card actions | Add, Replace, Save key, Set up, Sign in | same, `auth:codexLogin` | yes | failed on use | hidden; state and details stay |
| Providers: card actions | Retry, Check again, Check connection | `auth:checkConnection` | no | works | unchanged |
| Main agent | model, effort, Save to, Check | `config:model-switch`, `config:effort-set` | no | works | unchanged |
| Main agent | provider, account, "Save provider to", Sign in | `auth:saveSettings`, `provider:setAccountSelection` | yes | failed on Save | selects disabled, links hidden, notice |
| Main agent badges | Clear override, Use global | `config:clearScopeOverride`, `auth:clearWorkspaceOverride` | yes | failed on use | disabled, reason in the popover |
| Drawer: Overview, Models | checks, tiers | `auth:checkConnection`, `provider:setModelTier` | no | works | unchanged |
| Drawer: Credentials | key, sign-in, delete | `auth:setApiKey`, `auth:deleteStoredKey`, `auth:codexLogin` | yes | failed on use | notice; the status is on Overview |
| Drawer: Advanced | endpoint, pricing, delete | `provider:updateCustomEntry`, `provider:removeCustomEntry` | yes | failed on use | notice; values are not shown |
| Drawer: Accounts | Add, Sign in, Sign out, rename, remove, email | `provider:*Account*`, `provider:revealAccountEmail` | yes | failed on use | hidden or disabled, notice; list and Check status stay |
| Drawer footer | Edit in setup | opens the wizard | yes | wizard opened | hidden |
| Background roles | Setup, Memory curator | `wizard:set-setup-model`, `memory:setTriggers` | no | works | unchanged |
| Background roles | enhancement, Intern, Voice refiner | `settings:get` / `set` | yes | load error, Retry | notice in place of the error |
| Background roles | Decision model row | `agent:setConfig` (field rule) | yes | failed on use | row disabled, notice |
| Context: overview band | budget, routing, rotation, limits | `settings:get` | yes | "Unavailable" | "Desktop only", no read |
| Context: prompt cache | lifetime | `agent:setConfig` | no | works | unchanged |
| Context: session budget; upkeep groups | all fields | `settings:get` / `set` | yes | error, Retry | one notice each, no read |
| Canvas group | Max running sessions | `settings:set` | write only | looked editable | value shown, disabled, notice |
| Matrix page: routing controls, benchmark sources | switches, Import, rows | `settings:get` / `set` | yes | error, Retry | one notice per card |
| Web search | set, update, clear key | `webSearch:setApiKey`, `deleteApiKey` | yes | failed on use | hidden, notice |
| Web search | switches, count, Test | `webSearch:setConfig`, `test` | no | works | unchanged |
| Go vet | consent | `diagnostics:go-vet-consent-set` | yes | failed on use | disabled, notice |
| Local voice | source, voice, model | `voice:setConfig`, `voice:setTtsConfig` | yes | failed on use | disabled, notice |
| Local voice; ElevenLabs | download, preview, test, choices | `voice:download*`, `synthesize`, `testConnection`, `setProviderConfig` | no | works | unchanged |
| ElevenLabs | key actions | `voice:setApiKey` | yes | failed on use | hidden, notice |
| Import & export | Export, Import | `settings:export`, `settings:import` | yes | failed on use | replaced by a notice |
| System prompt drawer | Download | `enhancedPrompts:download` | yes | failed on use | hidden, notice |
| MCP & Browser | port, callers, namespaces, localhost | `agent:setConfig` (field rule) | yes | flipped, then reverted | disabled, notice |
| Claude Code tools | switches | `agent:setClaudeBuiltin` | yes | flipped, then reverted | aria-disabled, notice |
| VS Code model | Set as Default | `llm:setDefaultProvider` | yes | failed on use | notice |
| Agent behaviour, Output style, Codex sandbox, Setup | all | shared methods or navigation | no | works | unchanged |
| Remote access, Browser profiles, Embedding | all | `remoteAccess:*`, `browserProfile:*`, `embedder:*` | yes | already hidden | unchanged |

## Files changed

All under `libs/frontend/chat/src/lib/settings/`, with specs beside them.

- New: `shared/desktop-only-notice.component.ts` (exported from `shared/index.ts`),
  `providers/providers-remote-client.spec.ts`, `providers/accounts/account-detail-remote.spec.ts`.
- `providers/`: `providers-settings`, `provider-connection-card`, `main-agent-reassign-popover`
  (`.ts`, `.html`), `main-agent-scope-badges`, `connection-detail-drawer`,
  `provider-consumer-assignments`, `accounts/accounts-tab`, `accounts/account-detail-view`.
- `ptah-ai/`: `benchmark-sources`, `decision-matrix-page` (both also `.html`), `host-routing-setting`,
  `performance-routing-setting`, `lane-rotation-setting`, `session-budget-settings`,
  `context-overview.store`, `web-search-config`, `web-search-provider-rows`,
  `go-vet-consent-config`, `local-stt-panel`, `local-tts-panel`, `elevenlabs-panel`,
  `voice-elevenlabs-summary`.
- `advanced-settings`, `advanced/advanced-settings-group`; `pro-features/`: `claude-builtins-config`,
  `mcp-port-config`, `system-prompt-drawer`, `vscode-lm-config`.
- 28 existing specs, and `settings.component.spec.ts` (a B9a file), got one stub line:
  `isAvailableRemotely`. `settings.component.ts` and `.html` were not touched.

## Checks

| Check | Exit | Result |
|---|---|---|
| jest, Providers and shared (41 suites) | 0 | 4814 of 4814. Ran before the last formatting pass and new specs; the setup wizard suite was not run |
| jest, `providers-settings` and `connection-detail-drawer` after formatting | 1 for the run | both suites passed; the 2 failures were in the two specs fixed below |
| jest, last run (4 suites) | 0 | the two fixed specs, `providers-remote-client`, `advanced-settings` |
| jest, Context, Matrix page, Search & Voice (19 suites) | 0 | 445 of 445 |
| jest, Advanced (11 suites) | 1, then 0 | 278 of 279; the one failure was a spec stub, fixed, and that suite passed 28 of 28 |
| `tsc`, `tsconfig.lib.json` | 0 | clean |
| `ngc --noEmit`, renderer | **1** | one error, **outside this brief**: `libs/frontend/ui/src/lib/native/dropdown/native-dropdown.component.ts:165`, TS2345 (`Event` passed to a `KeyboardEvent` handler). No error in the settings files |
| eslint, changed files | 0 | warnings only; `elevenlabs-panel` is now over 700 lines |
| prettier | n/a | files that were clean at HEAD are clean; many settings files were already unformatted at HEAD and stay so, so `prettier --check` still fails on them |

## Decisions

1. The reason is always visible text in one shared component. It is never only a `title`.
2. `settings:get` is listed as available, but the host refuses all keys except
   `canvas.maxRunningSessions`. `settings:set` availability stands in for it. Those sections send no read.
3. `agent:setConfig` is refused per field, and the snapshot cannot show that. Those controls use
   `isRemoteClient`, with a comment.
4. Credentials and Advanced in the drawer show only a notice. The key status is on Overview, but a
   custom endpoint and its pricing can no longer be read on a phone. The brief asks that values stay
   readable, so this is a deviation. It is reversible.
5. The provider and its account count as one choice: both are off if either method is blocked.

## Left

- **CLI matrix ("Agents and lanes"), not started**: `ptah-ai/cli-orchestration-matrix`, `lanes-*`,
  `cli-lane-default-cell`, `claude-lane-account-cell`, `cursor-credential-popover`,
  `providers/add-cli-instance-modal`, `cli-tier-mapping-modal`, `cli-setup/*`. Blocked there:
  `ptahCli:create|update|delete`, `agent:installCli`, `agent:openCliSignIn`,
  `provider:setAccountSelection`, `cursorApiKey`. Its "CLI models" read uses `settings:get`, so
  `providers/agents-routing-settings.component.ts` still shows a load error with Retry on a phone.
- The hidden enhancement, Intern and CLI model reads are still sent by `ProvidersSettingsStateService` in core
  (outside the write set). They fail, so the drawer's "Used by" can still show a read error.
- No spec covers the remote state of the Main agent popover, the drawer notices, the Accounts list
  or the background roles. Their desktop suites pass.
- Fix the `native-dropdown` error above before the renderer build.

## Visual check list

Remote client at 360 px, both themes, then the desktop for no change:

1. Providers: Connections header without the button, and the notice under it.
2. Main agent popover: notice, disabled selects, Save still visible at 360 x 640.
3. Drawer: Credentials, Advanced and Accounts notices; footer without "Edit in setup".
4. Background roles: notice height against the other cells; the disabled Decision model row.
5. Decision matrix, Context Management and Search & Voice notices; disabled look of the selects.
6. Advanced: Settings backup row, MCP & Browser, Claude Code tools, system prompt drawer.
