# Parity inventory for #1732

[Requirements F1–F9](task-description.md) apply to Electron first.
**Keep** preserves a capability. **Move** transfers it to the named provider or drawer.
Tests below describe future verification against the pre-split source.

## Behavior changes needing a user decision

All four changes are **APPROVED by the user (D-12)**. D-13 covers the standalone lane. D-14 closes U-1.
Existing selections and pins retain their ids. With a saved sibling key, the selected CLI card and drawer point to the API provider (F9.3).

| Existing behavior | Approved result | Decision |
| --- | --- | --- |
| Antigravity chat uses the saved Gemini key by profile | `antigravity-cli` bills CLI sign-in only. Key-paid chat moves to `gemini-api`. | APPROVED (D-12) · [Q1](task-description.md#q1-stored-identity) · [Q2](task-description.md#q2-system-lanes) |
| agy lanes read the saved key on spawn | CLI lanes skip the slot. Only `gemini-api` lanes bill the key. | APPROVED (D-12/D-13) · [Q1](task-description.md#q1-stored-identity) · [Q2](task-description.md#q2-system-lanes) |
| `antigravity-cli` role pins can bill a saved Gemini key | CLI pins use CLI sign-in. Key billing requires a `gemini-api` assignment. | APPROVED (D-12) · [Q1](task-description.md#q1-stored-identity) · [Q2](task-description.md#q2-system-lanes) |
| Legacy `openai-codex` can use an API-active home | Keep the selection blocked until ChatGPT sign-in or explicit reassignment. Key billing belongs to `codex-api`. | APPROVED (D-12) · [Q1](task-description.md#q1-stored-identity) · [Q2](task-description.md#q2-system-lanes) |

## Source key

Shared by both documents. Paths are relative to this worktree.

| Prefix | Directory |
| --- | --- |
| P | `libs/frontend/chat/src/lib/settings/providers` |
| D | `libs/frontend/chat/src/lib/settings/providers/connection-drawer` |
| C | `libs/frontend/core/src/lib/services` |
| U | `libs/frontend/dashboard/src/lib/components` |
| S | `libs/shared/src/lib` |
| A | `libs/backend/auth-providers/src/lib` |
| R | `libs/backend/rpc-handlers/src/lib` |
| H | `libs/backend/rpc-handlers/src/lib/handlers/auth` |
| L | `libs/backend/cli-agent-runtime/src/lib/cli-agents` |
| G | `libs/backend/agent-sdk/src/lib` |
| X | `libs/backend/codex-runtime/src/lib` |
| Y | `libs/backend/acp-runtime/src/lib/profiles` |

## Provider ids

- See [connection identities](task-description.md#connection-identities) for the D-3/D-4 names awaiting parent confirmation and D-5 slots awaiting architecture review.
- D-7 keeps `anthropic` for the Anthropic key and `claude-cli` for CLI login. Never reuse `anthropic-api` or `claude-api`.
- D-8 adds `gemini-api` → Antigravity/Gemini and `codex-api` → Codex to #1758’s catalogue table.
- Check both ids in `isBuiltInProviderId`, `ProviderEnvResolver` and `BackgroundTargetResolver`. Assert collision rejection, empty environments and native dispatch (F1.4).

## Key editors and storage

Run shared cases for each API drawer with different values in the two slots.

| Capability today | Source | RPC or evidence | Decision | Destination | Acceptance test |
| --- | --- | --- | --- | --- | --- |
| Gemini editor under Antigravity | `D/credentials-tab.component.ts:136-150,413-416` | Drawer dispatch by `connection.id` | move | Gemini API → Credentials | Link from the old location. Keep CLI check and exactly one editor. `D/credentials-tab.component.spec.ts:455-467` |
| OpenAI editor below Codex sign-in | `D/credentials-tab.component.ts:174-199,413-415` | Drawer dispatch for `openai-codex` | move | Codex API → Credentials | Link from the old location. Keep ChatGPT sign-in and behavior controls. `D/credentials-tab.component.spec.ts:409-423` |
| Separate secret slots | `D/antigravity-api-key-block.component.ts:8-12`, `D/codex-api-key-block.component.ts:8-9`, `R/handlers/auth-rpc.schema.ts:28-36,81-95` | `getProviderKey`, `setProviderKey`, `deleteProviderKey` | keep | Existing D-5 slots | Restart with both keys. Match hints without secret writes. |
| Initial status by slot | `D/antigravity-api-key-block.component.ts:42-45,126-146`, `D/codex-api-key-block.component.ts:37-40,128-148` | `auth:getApiKeyStatus({})` | move | Both API drawers | Delay, return sibling only, then both. Expect checking, empty, then the right key. `D/antigravity-api-key-block.component.spec.ts:91-105` |
| Isolated reads and masked hints | `H/api-key-methods.ts:365-421` | `auth:getApiKeyStatus`, settled secret reads, `maskKeyHint` | keep | Host and cards | Fail one read, then all. Preserve other rows or show Retry. No sentinel exposure. |
| Status failure alert and Retry | `D/antigravity-api-key-block.component.ts:21-23,46-49,135-146`, `D/codex-api-key-block.component.ts:18-21,41-44,137-148` | `auth:getApiKeyStatus` | move | Both API drawers | Reject and throw separately. Retry restores hint without raw errors. `D/codex-api-key-block.component.spec.ts:126-136` |
| Unreadable key | `D/antigravity-api-key-block.component.ts:50-53,101-105,141-142`, `D/codex-api-key-block.component.ts:45-48,103-107,143-144` | `keyUnreadable` flag takes precedence over presence | move | Card and Credentials | Offer Retry, Replace and Remove. Show no hint, empty or ready claim. `D/antigravity-api-key-block.component.spec.ts:106-114` |
| Empty explanation and entry form | `D/antigravity-api-key-block.component.ts:54-59,127-128`, `D/codex-api-key-block.component.ts:49-54,129-130` | Local status and editing state | move | Both API drawers | Open with no keys or logins. Show forms and links to CLI sign-in. |
| Google billing and saved indicator | `D/antigravity-api-key-block.component.ts:36-41,60-67` | Slot status, `keyHint`, local explanatory copy | move | Gemini API card and drawer | Check pay-as-you-go with and without a hint. Omit Codex warning. `D/antigravity-api-key-block.component.spec.ts:73-105` |
| ChatGPT displacement warning and saved indicator | `D/codex-api-key-block.component.ts:55-72` | Slot status and local warning before submit | move | Codex API card and drawer | Warn before save and replace. Show OpenAI billing and optional hint. Distinguish inactive keys. `D/codex-api-key-block.component.spec.ts:74-92,113-125` |
| Masked input and encryption guidance | `D/antigravity-api-key-block.component.ts:70-76`, `D/codex-api-key-block.component.ts:73-78` | Local draft input | move | Both API drawers | Check label, placeholder, autocomplete and spellcheck off. Never prefill a key. |
| Accessible draft reveal | `D/antigravity-api-key-block.component.ts:77-82,199-202`, `D/codex-api-key-block.component.ts:79-84,202-205` | Local visibility signal | move | Both API drawers | Toggle twice by keyboard. Verify pressed state, changing label and reset on cancel or success. `D/codex-api-key-block.component.spec.ts:149` |
| Enter and button save | `D/antigravity-api-key-block.component.ts:73-75,84-86,163-167`, `D/codex-api-key-block.component.ts:75-77,86-88,165-169` | `SettingsSaveFeedbackService.saveGeneric`, `auth:setApiKey({provider, apiKey})` | move | Both API drawers | Ignore blank input. Double submit while pending writes one trimmed value. |
| Replace stored or unreadable key | `D/antigravity-api-key-block.component.ts:87-89,101-105,153-161,199-202`, `D/codex-api-key-block.component.ts:89-91,103-107,155-163,202-205` | Local state, same save RPC on submission | move | Both API drawers | Clear removal prompt. Cancel restores status and resets draft without a write. |
| Success, refusal and exception feedback | `D/antigravity-api-key-block.component.ts:163-185`, `D/codex-api-key-block.component.ts:165-188` | `auth:setApiKey`, `saveGeneric` | move | Both API drawers | Success clears draft and stale hint. Failure allows retry without login or secret exposure. `D/codex-api-key-block.component.spec.ts:93-112` |
| Secret writes and cache invalidation | `H/api-key-methods.ts:181-223,283-313` | `auth:setApiKey`, `auth:deleteStoredKey`, `connectionChecks.clear`, `providerModels.clearCache` | keep | Host slot and catalogue mapping | Replace or delete. Clear stale checks, model and auth caches. Sanitize errors. `H/api-key-methods.spec.ts:147-224` |
| Gemini removal confirmation | `D/antigravity-api-key-block.component.ts:91-105,169-172,187-197` | `auth:deleteStoredKey({providerId: 'antigravity'})` | move | Gemini API drawer | Cancel retains key. Confirm once blocks API work and leaves CLI sign-in intact. `D/antigravity-api-key-block.component.spec.ts:115-126` |
| Codex removal confirmation | `D/codex-api-key-block.component.ts:93-107,171-174,190-200` | `auth:deleteStoredKey({providerId: 'codex'})` | move | Codex API drawer | Explain active versus dormant effects. Cancel sends nothing. Double confirm sends once. `D/codex-api-key-block.component.spec.ts:137-148` |
| Delete failure | `D/antigravity-api-key-block.component.ts:187-196`, `D/codex-api-key-block.component.ts:190-199`, `H/api-key-methods.ts:297-305,327-338` | `auth:deleteStoredKey`, generic save feedback | move | Both API drawers | Reject and throw. Show safe error, retain or re-read state and skip logout. |

## Native execution and CLI controls

| Capability today | Source | RPC or evidence | Decision | Destination | Acceptance test |
| --- | --- | --- | --- | --- | --- |
| Install, sign-in and Check again | `S/providers/entries/provider-session-provider-entries.ts:14-32`, `D/credentials-tab.component.ts:136-146`, `H/effective-route-method.ts:201-220` | `auth:getAuthStatus.providerSessionStatus`, `auth:getEffectiveRoute`, CLI check | keep | Antigravity card and drawer | Test absent profile, missing agy, deferred auth and both login states. Key presence never verifies CLI. |
| CLI login including advertised `oauth-personal` | `Y/antigravity-acp-profile.ts:320-332` | ACP initialize and authenticate | keep | Explicit `antigravity-cli` sessions | With a key saved, use CLI auth only. Failed CLI login blocks. `Y/antigravity-acp-profile.spec.ts:136-160` |
| Profile injects Gemini key into chat | `apps/ptah-electron/src/di/provider-session-composition.ts:522-531`, `R/chat/provider-session-host/provider-session-open-request.ts:289`, `Y/antigravity-acp-profile.ts:65-67,306-310,320-338`, `A/auth/workspace-provider-profile-resolver.ts:276-286` | Ptah secret store → child `GEMINI_API_KEY` → ACP `gemini-api-key` | move (user-approved behavior change, D-12) | `gemini-api` chat and role dispatch | F3 paired sentinel test. No sentinel in the CLI child. Only the API child gets the key. Missing method, rejection or removal stops API work. |
| Standalone agy lane reads slot on spawn | `L/cli-adapters/antigravity-cli.adapter.ts:68-69,248-254,409-421` | Adapter `runAcp`, `getProviderKey('antigravity')` | move (user-approved behavior change, D-12) | `gemini-api` lane only | F7.2 before and after rotation. CLI spawn never reads the slot. Verify both child environments, methods and billing. `L/cli-adapters/antigravity-cli.adapter.acp.spec.ts:416` |
| Codex discovery, stale login and setup | `P/providers-settings.component.ts:366-378,644-648,1378-1380`, `D/credentials-tab.component.ts:174-193` | `auth:getAuthStatus`, `codexAuthenticated`, `codexTokenStale`, setup wizard | keep | OpenAI Codex drawer and wizard | Reach Connect Codex for missing, expired and API-active accounts. |
| Browser login, progress and device flow | `D/codex-sign-in-block.component.ts:25-36,40-76,93-107,160-164`, `C/codex-sign-in.service.ts:48-69,93-96` | `auth:codexLogin`, `auth:codexLoginCancel`, local copy | keep | OpenAI Codex drawer | Exercise copy command, code and link, retry, cancellation and success. Refresh both cards. `D/credentials-tab.component.spec.ts:409-423,489` |
| Behavior and sandbox controls | `D/credentials-tab.component.ts:194-199`, `D/codex-agent-behavior.component.ts:5-16` | Existing `codex-agents` settings group and sandbox setting | keep | OpenAI Codex drawer | Load when signed out and after key activation. `D/credentials-tab.component.spec.ts:423` |
| Store then log in on resolved home | `H/api-key-methods.ts:205-212,232-245`, `A/providers/codex/codex-login.service.ts:177-187`, `X/codex-account-login-client.ts:64-71` | `auth:setApiKey` → `loginWithApiKey` → `account/login/start` with `type: 'apiKey'` | move | Codex API save and replace | One login on the same home. Invalidate cached auth and recheck. No switch on Settings open. `X/codex-account-login-client.spec.ts:73-95` |
| New host action “activate saved Codex key” | `H/api-key-methods.ts:205-212,232-245` currently activates on save | Host reads Ptah secret → `loginWithApiKey` | new | Codex API drawer | With ChatGPT active, activate a saved sentinel key. Only native login receives it. No secret reaches the renderer, even on failure. |
| Partial success after storage | `H/api-key-methods.ts:205-211,240-245`, `D/codex-api-key-block.component.ts:18-21,176-187` | `auth:setApiKey` returns `success: true` with `error` | move | Codex API activation failure | Simulate missing server, rejection, wrong home and failed replacement. Clear draft and show repair. `D/codex-api-key-block.component.spec.ts:103-112` |
| Local deletion then best-effort logout | `H/api-key-methods.ts:315-326`, `A/providers/codex/codex-login.service.ts:190-198`, `X/codex-account-login-client.ts:74-77` | `auth:deleteStoredKey` → `account/logout` | keep | Active Codex API removal | Logout once for known active key. Preserve ChatGPT. Warn on logout failure without restoring the secret. `H/api-key-methods.spec.ts:279-348`, `X/codex-account-login-client.spec.ts:113-120` |
| Home account kind and availability | `X/codex-account-probe.ts:343-387`, `A/providers/codex/codex-home-auth.service.ts:97-113` | `account/read`, `getBillingMode()`, `getSignInOutcome()` | keep | Both Codex cards | F4 both directions, timeout, signed out and external change. At most one ready. Kind alone cannot match keys. |
| Codex system lane on selected home | `apps/ptah-electron/src/di/codex-lane-composition.ts:158-167,208-216`, `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:176,242` | Fixed `providerId: 'codex'`, resolved home | keep | Native Codex lane | Run on API-active and ChatGPT homes. Verify payer label and spend owner for each. Explicit `openai-codex` on an API home blocks before login or spend. |

## Cards, route selection and Used By

| Capability today | Source | RPC or evidence | Decision | Destination | Acceptance test |
| --- | --- | --- | --- | --- | --- |
| Registry, auth and key rows | `C/providers-settings-state.service.ts:661-736`, `P/provider-connection-options.ts:4-15` | `auth:getApiKeyStatus`, `auth:getAuthStatus`, `provider:listCustomEntries` | keep | Connections grid | With zero, one, both and unreadable keys, show four ids. Match each key once. |
| Count, filter, active sort and setup links | `P/providers-settings.component.ts:276-278,324-333,381-456,482-493,870-884,1135-1167` | Connection state, `refreshConnections`, wizard and `openDrawer` | keep | Grid and drawers | F1 filter each name, retry list failure and open deep links. Keep pairs together and exclude setup from count. |
| Badge, subtitle and accessible status | `C/providers-settings-state.service.ts:724-736`, `P/provider-connection-card.component.ts:297-302,433-435,488-516`, `P/provider-connection-card.state.ts:200-226` | Connection name, `authMode`, key presence and check state | keep | Cards, picker, Used By and drawers | F5.1 test stale and absent billing metadata. Both Codex drawers replace “Provider sign-in”. Apply D-9 if #1764 merged. |
| Check, failure precedence and focus recovery | `P/provider-connection-card.component.ts:229-274`, `P/provider-connection-card.state.ts:56-104`, `P/providers-settings.component.ts:1244-1298`, `H/connection-settings-methods.ts:45-77` | `auth:checkConnection`, `auth:getEffectiveRoute`, `providers[].lastCheck` | keep | Card and Overview | Reject one key. Only its card fails. Guard busy action, retry and restore focus without switching account. |
| Overview, Models & Tiers and defaults | `P/connection-detail-drawer.component.ts:216-259`, `D/connection-kind.ts:9-24,39-51` | Non-secret connection metadata, `provider:getModelTiers` via `C/providers-settings-state.service.ts:507-516` | keep | Each drawer | Only the key drawer shows its hint. Explain unsupported tiers. Exclude Claude defaults. |
| Driver name, modality and installation caveats | `P/main-agent-options.ts:9-14,22-29,64-92`, `P/main-agent-reassign-popover.component.ts:121-125,194-199` | Connection list and effective-route provider statuses | keep | Main-agent picker | List four distinct ids. Show blocked current choice and allow only eligible selections. |
| Scoped selection and route label | `P/main-agent-reassign-popover.component.ts:592-613`, `C/providers-connection-setup.service.ts:592-654`, `C/providers-commit.service.ts:287`, `P/main-agent-section.component.ts:154-165` | `auth:saveSettings`, `auth:getEffectiveRoute`, `driverProviderId` | keep | Picker, summary and overrides | Reload each scope. Verify id, name, model, inheritance on clear and retention on failed save. |
| Model offers and saved session binding | `A/auth/provider-session-execution.ts:30-49,109-145,162-175`, `A/auth/workspace-provider-profile-resolver.ts:361-407`, `R/handlers/provider-rpc.handlers.ts:322-352` | Native seed, cached catalogue, App Server `model/list` | keep | Shared catalogue with separate ids | Test same model on siblings, missing model and unsafe resume after home or credential change. |
| Old selections and session seeds | `C/providers-connection-setup.service.ts:628-654`, `S/types/session-runtime.types.ts:114-119`, `R/chat/codex-host/codex-chat-host-ports.ts:222-258` | Existing scoped settings, Ptah key status, session binding, native account read | keep (D-14) | F9 selection and restore | Keep CLI ids and pins through two restarts. Verify hint on card and drawer with saved key, absent after removal. Apply session aliases only from seed evidence. |
| Counts, names and loading states | `P/providers-settings.component.ts:472-477,535,987-1013`, `P/provider-connection-card.component.ts:186-199`, `D/overview-tab.component.ts:201-236` | `connectionUsage`, `auth:getEffectiveRoute`, `memory:getTriggers`, `settings:get`, `ptahCli:list`, `agent:getConfig` | keep | Card and Overview | Delay and fail sources. Show Retry without false zero. Compare restored names and counts. |
| Main, curator, Enhancement and named agents | `P/connection-usage.ts:89-122`, `D/overview-tab.component.ts:222-236`, `C/providers-settings-state.service.ts:914-944` | Effective driver, role fields and agent provider ids | keep | Used By and role links | Switch main with a follower, pin and explicit agent. Only main and follower move. Follow the role link. `P/connection-usage.spec.ts:18-28` |
| Enabled Codex CLI counted under a fixed id | `P/connection-usage.ts:46-58,123-139`, `P/providers-settings.component.ts:1008-1009` | `agent:getConfig`, detection and disable flags | move | Confirmed home credential’s Used By | Switch twice. Count once, exclude disabled or absent, flag unknown ownership. `P/connection-usage.spec.ts:18-28,60-77` |
| Setup model pair, undo, pins and eligibility | `P/provider-consumer-assignments.component.ts:820-827,1048-1066,1151-1156`, `C/providers-commit.service.ts:217-221,361-362,658`, `S/providers/background-role-matrix.ts:96-201` | `provider:getBackgroundEligibility`, `wizard:set-setup-model`, `memory:setTriggers`, `settings:set` | keep | Background Model Roles | F7 save, inherit, pin and undo. Check runner disclosures. CLI pins never inherit keys. Missing dependencies block. |
| Native exclusions and unavailable edits | `P/add-cli-instance-modal.component.ts:46-53,145-160`, `A/auth/provider-env-resolver.ts:238-249` | Configured connection options and native dispatch guard | keep | Ptah CLI instance picker and host | Reject all four ids on unsupported runners. Explain edits. No Claude environment receives credentials. |

## Billing, usage and limits

| Capability today | Source | RPC or evidence | Decision | Destination | Acceptance test |
| --- | --- | --- | --- | --- | --- |
| Gemini key billing on resume | `S/types/session-runtime.types.ts:105-119`, `A/auth/provider-session-execution.ts:134-145`, `G/provider-session/provider-session-turn-stream.ts:418-432`, `G/provider-session/provider-session-usage-ledger.ts:52-72` | Non-secret `billingBasis` → `providerSessionBillingMode` | move | Gemini API session owner | Restore both with key stored. Only API has key basis. No duplicate totals. |
| Input, output and cache pricing | `G/provider-session/provider-session-usage-ledger.ts:383-405`, `S/utils/pricing.utils.ts:416-443` | `priceTurn`, `calculateExactMessageCost`, `subscriptionUsagePrice` | keep | Per-connection usage | Compare provider cost, model rates and missing prices. Verify source, covered value, spend and unpriced state. |
| Codex API, plan and unknown billing | `R/chat/codex-host/codex-chat-host-ports.ts:222-265,296-303`, `A/quota/provider-owner.resolver.ts:454-476` | Native `readBillingMode` or `getBillingMode`, `ownerForCodexHome` | move (user-approved behavior change, D-12) | Codex API home spend and separate ChatGPT plan | Run API → ChatGPT → API. Verify payer once per turn. Do not split home totals by key. |
| Codex token, cache and checkpoint pricing | `G/codex-app-server/codex-chat-turn-stream.ts:272-295`, `G/codex-app-server/codex-session-usage-owner.ts:170-215,229-235` | Session `billingMode`, `calculateExactMessageCost`, checkpoint pricing | keep | Actual Codex route | Resume complete and partial checkpoints. Preserve coverage, provenance and unknown values. |
| Plan windows and account invalidation | `A/quota/plan-usage.service.ts:257-259`, `A/providers/codex/codex-account-usage.service.ts:606-636`, `A/quota/provider-owner.resolver.ts:525-527` | Existing CLI plan readers, official `account/read` and applicable `account/rateLimits/read` | keep | CLI plan accounts | Test stale and unavailable reads. No API plan windows or ChatGPT quota call on API homes. |
| Spend-only owner discovery | `L/limits/plan-limit-owner-discovery.service.ts:474-501,638-699`, `L/limits/lane-owner.resolver.ts:128-133` | `codexBillingMode`, `apiKeyEntry`, `laneSpend.readSpend` | move | API usage for both families | Compare CLI and API turns. Only API spend enters API rows. Flag unreadable ledgers and label home history. |
| Session matching and selected snapshot | `R/services/plan-limits-snapshot.service.ts:454-467,489-508`, `R/handlers/provider-rpc.handlers.ts:314-317`, `C/plan-limits.store.ts:239-244,297` | `provider:getPlanLimits`, native execution metadata | keep | Plan limits by connection | Request siblings together with one missing owner. Never borrow the sibling’s usage. |
| Grouping, deduplication, Selected and model pool | `S/providers/provider-registry.ts:650-658`, `U/provider-account-card/provider-account-grouping.model.ts:19-64`, `U/plan-limits/plan-limits-panel.component.ts:229-263,302-326` | `planOwnerProviderId`, `groupProviderAccounts`, active provider, `PlanLimitsStore` | keep | Dashboard accounts and Plan limits | Select each id. One selected owner, separate readings, no duplicates. Retry and Settings target the correct id. |
| Today, 7-day and 30-day spend and counts | `U/plan-limits/provider-limit-card.view-model.ts:320-336,370-407,464-472,501-502` | `PlanLimitOwnerSnapshot.apiKeyUsage`, local spend view model | keep | API usage-only cards | Check complete, lower bound, unpriced, empty and unavailable. Label local usage without claiming vendor balance. `U/plan-limits/provider-limit-card.view-model.spec.ts:414-521` |
| Usage-analytics collectors group by family | `libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.ts:169`, `L/cli-adapters/codex/codex-rollout-usage.reader.ts:175` | Transcript and rollout replay | keep | Family analytics | Replay both credential kinds per family. Retain `antigravity` and `codex` family ids without duplicating spend or inferring a connection from family alone. |

## Proposed removals

None. The API providers retain key-backed execution. D-12 approves ending hidden key fallback on CLI routes.
Escalate any proposed capability loss to the parent.
