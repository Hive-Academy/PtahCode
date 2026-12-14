# Parity Inventory — TASK_2026_2464_8bf0

Source: the code on branch `feat/providers-grouped-vendor-cards` at `3cf880c186` (same as `origin/main`).
The inventory comes from the old code only. No design input was used.

Columns: `Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it`

`Decision` values: `keep` (same place, same behavior), `move` (same behavior, new place), `remove-proposed` (see `## Proposed Removals`).

Revision round 1 added rows S-46 to S-49, G-20, D-36 to D-40, K-35 to K-37, T-24 and T-25. It extended and corrected other rows. `plan-revision-round-1.md` lists each change. "new test needed" means that this phase did not find an existing assertion; the test phase adds one.

## File aliases

| Alias | Path |
| --- | --- |
| PAGE | `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts` |
| CARD | `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts` |
| STATE | `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts` |
| PAIRS | `libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts` |
| OPTIONS | `libs/frontend/chat/src/lib/settings/providers/provider-connection-options.ts` |
| HINT | `libs/frontend/chat/src/lib/settings/providers/sibling-key-hint.component.ts` |
| DRAWER | `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts` |
| KIND | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts` |
| OVERVIEW | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts` |
| CREDS | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts` |
| GKEY | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.ts` |
| CKEY | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts` |
| CONFIRM | `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts` |
| LABELS | `libs/frontend/core/src/lib/services/connection-credential-labels.ts` |
| CORE | `libs/frontend/core/src/lib/services/providers-settings-state.service.ts` |
| NAMES | `libs/shared/src/lib/providers/connection-display-names.ts` |
| REG | `libs/shared/src/lib/providers/provider-registry.ts` |
| NDRAWER | `libs/frontend/ui/src/lib/native/drawer/native-drawer.component.ts` |
| NTABS | `libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.ts` |
| ADV | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/advanced-tab.component.ts` |
| ADVH | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/advanced-tab.component.html` |
| ACCT | `libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.ts` |
| MODELS | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.ts` |
| SCOPE | `libs/frontend/chat/src/lib/settings/providers/setting-scope-row.component.ts` |
| E2E | `libs/frontend/webview-e2e-harness/src/lib/scenarios` |

`X.spec` is the spec file next to `X` (for example `CARD.spec` = `provider-connection-card.component.spec.ts`).
"Sub-card" is one connection inside a vendor group card. "Single card" is a card of a vendor with one connection.

## 1. Provider cards in the list

### 1.1 Which cards, in which order, under which section

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| A-01 | One section holds all cards: heading "Connections", then one grid (`ptahCardGrid variant="wide"`, `data-testid="connections-grid"`) | PAGE:337-353, PAGE:533-584 | none (derived in the renderer) | keep | Same section and grid. The grid holds vendor group cards and single cards | PAGE.spec:1438, PAGE.spec:1528-1530 |
| A-02 | List source: `anthropic` first, then one connection for each registry entry (built-in order, then custom entries) | CORE:709-843 (`anthropic` at CORE:828-839); registry order REG:216-264 | `auth:getApiKeyStatus`, `auth:getAuthStatus`, `llm:getProviderBaseUrl` (CORE:715-731); custom entries read (PAGE:1139 comment names `provider:listCustomEntries`) | keep | Unchanged (state service is out of scope) | `providers-settings-state.service.spec.ts` (file exists; lines not read in this phase) |
| A-03 | A provider-session entry (`copilot-cli`, `kimi-cli`) is offered only when the host reports its profile. The Gemini pair is always offered | CORE:736-743 | `auth:getAuthStatus` (`providerSessionStatus`) | keep | Unchanged | PAGE.spec:1306-1317 |
| A-04 | Which entries get a card: configured, or a member of a pair, or the selected driver, or `copilot-cli`, or the Claude CLI on Electron | PAGE:1084-1097; OPTIONS:8-28 | none | keep | Same rule. A pair member always shows inside its group card | PAIRS.spec:116-131; PAGE.spec:2320; PAGE.spec:3349; PAGE.spec:3358 |
| A-05 | Order: the three pairs first (`anthropic`+`claude-cli`, `gemini-api`+`antigravity-cli`, `codex-api`+`openai-codex`), API first in each pair, then all other entries in input order. The group with the active connection leads. The active connection leads in its group | PAIRS:10-14; PAIRS:25-46; PAGE:1086-1096 | none | move | Group order = today's pair order. Sub-card order in a group = today's order in a pair | PAIRS.spec:23-84; PAGE.spec:2136-2150 |
| A-06 | An absent partner is not invented | PAIRS:23; PAIRS:31 | none | keep | A group with one visible connection shows one sub-card | PAIRS.spec:84; PAGE.spec:2153 |
| A-07 | Card for `anthropic`, name "Claude (API)", component `ptah-provider-connection-card` | PAGE:536-582; name NAMES:6 through CORE:830 | as A-02 | move | Claude group card, sub-card "API" | PAGE.spec:2136-2141 |
| A-08 | Card for `claude-cli`, name "Claude (subscription)", same component. Carries the "N connected" badge on Electron | PAGE:536-582; PAGE:568-570; PAGE:887-893; CARD:331-335; name NAMES:5 | `ProviderAccountsStateService.open('claude')`, `ClaudeAmbientStatusService.read(false)` (PAGE:1533-1534) | move | Claude group card, sub-card "Subscription". The badge stays on this sub-card | PAGE.spec:3234-3296; CARD.spec:844-886 |
| A-09 | Card for `gemini-api`, name "Antigravity (API)", same component with `nativeState` | PAGE:549-552; PAGE:1286; PAGE:1289-1306; STATE:668-676 | `auth:getAuthStatus` (`nativeApiKeyStatus`, CORE:755-757), `auth:getApiKeyStatus` | move | Antigravity group card, sub-card "API" | PAGE.spec:2165; PAGE.spec:2178; STATE.spec:350-539 |
| A-10 | Card for `antigravity-cli`, name "Antigravity (subscription)", same component, can show the sibling key hint | PAGE:553-554; PAGE:1316-1333 | `auth:getAuthStatus` (`providerSessionStatus`, CORE:746-748) | move | Antigravity group card, sub-card "Subscription" | PAGE.spec:2204; PAGE.spec:2275 |
| A-11 | Card for `codex-api`, name "Codex (API)", same component with `nativeState` | PAGE:549-552; PAGE:1287; PAGE:1307-1312; STATE:740-926 | `auth:getAuthStatus` (`codexHome`, CORE:721-722); `auth:checkConnection` (PAGE:1638) | move | Codex group card, sub-card "API" | STATE.spec:692-864; CARD.spec:895-969 |
| A-12 | Card for `openai-codex`, name "Codex (subscription)", same component, can show the sibling key hint | PAGE:536-582; CORE:777-778 | as A-11 | move | Codex group card, sub-card "Subscription" | PAGE.spec:654-696 |
| A-13 | Single cards, in registry order: `openrouter`, `z-ai`, `ollama`, `ollama-cloud`, `lm-studio`, `sakana`, `requesty`, `opencode-zen`, `opencode-go`, `copilot-cli`, `kimi-cli`, then each custom entry. Same component | REG:216-264; CORE:723; CORE:744-827; PAGE:536-582 | as A-02 | keep | Single card, same position rule (after the groups) | PAGE.spec:549; PAGE.spec:1306-1317 |
| A-14 | The same page renders inside the onboarding "ready" step | `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.ts:166`; PAGE:530-532 (400 px note) | none | keep | Unchanged consumer | `ready-settings-step.page.spec.ts`; `E2E/onboarding/onboarding-ready-visual.e2e.spec.ts:484-486` |

### 1.2 Parts of one card face

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| A-15 | Name line: `credentialLabels(id)?.name ?? connection.name` | PAGE:539; CARD:219-224; CARD:535-537 | none | move | Paired ids: vendor word in the group header, short label on the sub-card. Single cards keep the name line | CARD.spec:209-224; CARD.spec:268 |
| A-16 | Avatar: two initials from the name, tone from the id (`aria-hidden`) | CARD:210-215; CARD:545-551; STATE:345-359; CARD:476-477 (input `fallbackMark` is not used) | none | remove-proposed | Brand mark where vendored art exists (group header and single card). See `## Proposed Removals` | CARD.spec:216-217; STATE.spec:212-235 |
| A-17 | Provenance line: native credential, else `sourceLabel`, else last connected or failed time, else the modality label | CARD:644-657; PAGE:541-544 | none | keep | Sub-card and single card (wording per Audit A) | CARD.spec:229-258 |
| A-18 | "Used by N" and "Used for: names"; hidden while the count is unknown | CARD:240-261; CARD:576-580; PAGE:561-566; PAGE:1209-1245 | route, memory, enhancement, CLI agents and orchestration reads (PAGE:1209-1232) | keep | Sub-card and single card | CARD.spec:281-298; CARD.spec:329; CARD.spec:482 |
| A-19 | Full usage text in the hover title only when the text overflows | CARD:413-435; CARD:659-669 | none | keep | Sub-card and single card | CARD.spec:368-420 |
| A-20 | Auth-modality badge: "API key", "CLI", "OAuth", "Local", "Custom", "ChatGPT" | CARD:336-344; CARD:539-541; STATE:292-312; PAGE:545-548; LABELS:73; LABELS:82; LABELS:92; LABELS:102 | none | remove-proposed | Paired ids: the sub-card label carries the modality (see `## Proposed Removals`). Single cards keep the badge | CARD.spec:224-263; STATE.spec:196-210; PAGE.spec:640-650 |
| A-21 | "N connected" accounts badge (Claude CLI only) | CARD:331-335; CARD:497 | as A-08 | keep | Claude "Subscription" sub-card | CARD.spec:844-886 |
| A-22 | Status dot or warning icon, then the status label | CARD:270-299 | see section 2 | keep | Sub-card and single card | CARD.spec:281; CARD.spec:627 |
| A-23 | One inline repair action for each state | CARD:300-327; CARD:671-754 | see section 3 | keep | Sub-card and single card | CARD.spec:495-600 |
| A-24 | Blocked main route: own full-width line "Main agent · Needs attention · …" | CARD:347-373; CARD:594-599 | route read | keep | Sub-card and single card | CARD.spec:668-727; CARD.spec:1029 |
| A-25 | Sibling key hint as a third line on a CLI card | CARD:375-389; HINT:82-112; STATE:954-968; PAGE:1316-1333 | none | keep | "Subscription" sub-card of Antigravity and Codex | CARD.spec:1082-1119; PAGE.spec:2204; HINT.spec:28-53 |
| A-26 | Scope row (D16). The card has the inputs. The row renders only when `scope` is bound (`hasScope`, CARD:538). The page does not bind `scope`, so the row does not show on the Providers page today. Its credential line text is asserted by row T-24 | CARD:328-330; CARD:392-406; CARD:538; PAGE:536-582 (no `[scope]`); SCOPE:266-269 | none | keep | Card inputs unchanged | CARD.spec:744-775; `setting-scope-row.component.spec.ts:288` |
| A-27 | The whole card is a button that opens the drawer on Overview | CARD:199-206; PAGE:572; PAGE:1688-1699 | `state.refreshConnectionSetup` (PAGE:1698) | keep | Each sub-card and each single card | CARD.spec:98-133 |
| A-28 | Tooltip: state copy, provenance, and full usage when it overflows | CARD:195; CARD:203; CARD:581-586; CARD:659-669 | none | keep | Sub-card and single card | CARD.spec:149-183 |
| A-29 | Narrow layout: below 26 rem the status cluster moves under the provenance line | CARD:173-187 | none | keep | Sub-card and single card (the design phase sets the sub-card width) | CARD.spec:730 |
| A-30 | Two elements carry the selectors. The `ptah-provider-connection-card` host carries `data-connection-id` (PAGE:537). The inner `ptah-surface-card` carries `data-state` and `data-testid="provider-connection-card"` (CARD:196-197). Focus restore combines the host attribute with the trigger test id (PAGE:1614-1622) | PAGE:537; PAGE:1614-1622; CARD:196-197; CARD:205 | none | keep | Same elements on each sub-card and each single card. No attribute moves to a different element | PAGE.spec:559; PAGE.spec:1933-1938 |

### 1.3 Page chrome around the cards

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| A-31 | "N configured" badge counts connections that are configured or have an unreadable key | PAGE:354-357; PAGE:1099-1104 | none | keep | Unchanged. It counts connections, not group cards | PAGE.spec:1459; PAGE.spec:2118-2143 |
| A-32 | "N available in catalog" popover with the list of providers that have no card | PAGE:358-398; PAGE:1133-1163 | none | keep | Unchanged | PAGE.spec:1459; PAGE.spec:1528 |
| A-33 | Filter by connection name or id; empty-result line with "Clear filter" | PAGE:402-415; PAGE:511-529; PAGE:1393-1401 | none | keep | Unchanged match rule (full name and id). A group shows only its sub-cards that match | PAGE.spec:1488; PAGE.spec:2153-2162 |
| A-34 | "Connect provider" opens the setup wizard | PAGE:416-435; PAGE:1796-1807 | wizard reads | keep | Unchanged | PAGE.spec:1459; PAGE.spec:2328 |
| A-35 | Loading skeleton, empty panel and read-error alert with "Retry providers" | PAGE:459-510 | `state.refreshConnections` (PAGE:1909-1914) | keep | Unchanged | PAGE.spec (read-error cases; lines not collected) |
| A-36 | Copilot migration notice when the driver is the retired `github-copilot` | PAGE:438-442 | route read | keep | Unchanged | PAGE.spec:1306 |
| A-37 | "Connect Codex" button for a Codex deep link without a Codex connection | PAGE:443-458; PAGE:1756-1759 | none | keep | Unchanged | PAGE.spec:3107 |
| A-38 | "API key usage" section: one row for each API-key account, full connection names | PAGE:588-703; PAGE:126-181 | `state.planAccounts`, `state.refresh` | keep | Unchanged (stand-alone surface, full names) | PAGE.spec:1682-1875 |
| A-39 | External sign-in lines under the page content | PAGE:705-715 | `state.externalAuth` | keep | Unchanged | PAGE.spec:1320 |

## 2. Status spine

### 2.1 Where the status is computed

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| S-01 | Card status input for each connection: own check running → `checking`; active → `active`; route not ready → `checking` or `check-unavailable`; else the route's provider status, else `not-checked` | PAGE:1566-1585 | `auth:getEffectiveRoute` (PAGE:1654 comment) | keep | Unchanged, bound on each sub-card | PAGE.spec:2585-2700 |
| S-02 | Probe evidence, uncheckable and blocked flags | PAGE:1666-1687 | same | keep | Unchanged | CARD.spec:627-648 |
| S-03 | Resolved state from status and evidence | STATE:56-79 | none | keep | Unchanged | STATE.spec:25-52 |
| S-04 | A recorded failed check wins over Active, Connected, Not checked and Check unavailable | STATE:82-112; PAGE:1655-1664 | `route.providers[].lastCheck` | keep | Unchanged | STATE.spec:237-294; PAGE.spec:2585 |
| S-05 | Tone and spine go to `ptah-surface-card` (`[tone]`, `[spine]`) | CARD:190-198; CARD:608-617 | none | keep | On each sub-card and single card. The group card adds no status value of its own | CARD.spec:650; CARD.spec:668 |
| S-06 | Color is on the dot, avatar, spine and badges only. Status text stays `text-base-content` | CARD:96-97; CARD:272; STATE:219-220 | none | keep | Unchanged | CARD.spec:424 |

### 2.2 Generic states (every connection without `nativeState`)

Label: STATE:115-145. Copy: STATE:148-179. Tone: STATE:185-202. Spine: STATE:205-216. Dot: STATE:222-238. Action: STATE:259-289.

| ID | Capability (state: label, tone, spine, dot, action) | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| S-07 | `active`: "Active for main agent", primary, spine on, `bg-success`, no action | STATE:120-121; STATE:191-192; STATE:211; STATE:224-226; STATE:267-270 | route read | keep | Sub-card and single card | CARD.spec:650 |
| S-08 | `connected`: "Connected", neutral, spine off, `bg-success`, no action | STATE:122-123; STATE:224-226; STATE:267-270 | route read | keep | Same | CARD.spec:589; CARD.spec:627 |
| S-09 | `needs-key`: "Needs API key", warning, spine on, `bg-warning`, action Add API key | STATE:124-125; STATE:193-195; STATE:212; STATE:227-229; STATE:271-272 | route read | keep | Same (label text per Audit A) | STATE.spec:54-152 (row at :81); CARD.spec:502 |
| S-10 | `unauthenticated`: "Credential rejected" for a key connection, else "Sign-in required"; error; spine off; `bg-error`; action Replace key or Sign in | STATE:126-127; STATE:196-198; STATE:230-232; STATE:275-276; CARD:601-606 | route read | keep | Same | CARD.spec:509; CARD.spec:495-570 |
| S-11 | `unreachable`: "Unreachable", warning, spine on, `bg-warning`, action Retry | STATE:128-129; STATE:193-195; STATE:213; STATE:277-278 | route read | keep | Same | CARD.spec:151-152 |
| S-12 | `not-installed`: "Not installed", neutral, spine off, muted dot, action Check again | STATE:130-131; STATE:279-280 | route read | keep | Same | CARD.spec:495-570 |
| S-13 | `not-configured`: "Not configured", neutral, spine off, muted dot, action Set up | STATE:132-133; STATE:281-282 | route read | keep | Same | CARD.spec:495-570 |
| S-14 | `checking`: "Checking…", neutral, spine off, `bg-info animate-pulse`, no action | STATE:134-135; STATE:233-234; STATE:267-270 | check in progress | keep | Same | CARD.spec:580 |
| S-15 | `not-checked`: "Not checked", neutral, spine off, muted dot, action Check connection (none when the host cannot check) | STATE:136-137; STATE:283-284; CARD:589-591 | route read | keep | Same | CARD.spec:589 |
| S-16 | `check-unavailable`: "Check unavailable", neutral, spine off, muted dot, action Retry | STATE:138-139; STATE:285-287 | route read | keep | Same | PAGE.spec:549; PAGE.spec:2687 |
| S-17 | `authentication-deferred`: "Sign-in checked on open", neutral, spine off, muted dot, action Sign in | STATE:140-141; STATE:109-110; STATE:273-274 | recorded check | keep | Same | STATE.spec:54-152; STATE.spec:237-294 |
| S-18 | `check-failed`: "Check failed", error, spine on, `bg-error`, action Retry | STATE:142-143; STATE:196-198; STATE:214; STATE:285-287 | recorded check | keep | Same | PAGE.spec:2585 |
| S-19 | Blocked main route (any state but `active` on the selected route): tone warning, spine on, own line "Main agent · Needs attention ·" plus the label | STATE:189; STATE:210; CARD:347-373; CARD:594-599 | route read (`driverProviderId`, `ready`) | keep | Same | CARD.spec:668-700 |
| S-20 | Unreadable stored key: text "Could not read the stored key.", warning icon in place of the dot, action Retry (re-read). Never "no key" wording | STATE:50; CARD:289-314; CARD:566-572 | `state.refreshConnections` (PAGE:571) | keep | Same (text per Audit A) | CARD.spec:777-843; PAGE.spec:602 |

### 2.3 Native states (`gemini-api` and `codex-api`)

Look table: STATE:466-566. Gemini state choice: STATE:584-607. Codex state choice: STATE:740-926. Shared builder: STATE:678-714.

| ID | Capability (state: status text, tone, spine, dot, action) | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| S-21 | `needs-key`: "Needs API key", warning, spine on, `bg-warning`, Add API key | STATE:469-476; STATE:588 | key status reads | keep | "API" sub-card (text per Audit A) | STATE.spec:361-365; STATE.spec:539 |
| S-22 | `not-checked`: "Not checked", neutral, muted dot, Check connection | STATE:477-484; STATE:595 | recorded check | keep | "API" sub-card | STATE.spec:296-598 (rows G1-G13) |
| S-23 | `checking`: "Checking…", neutral, `bg-info animate-pulse`, no action | STATE:485-492; STATE:589 | check in progress | keep | "API" sub-card | STATE.spec:296-598 |
| S-24 | `connected`: "Connected", neutral, `bg-success`, no action | STATE:493-500; STATE:596-597 | recorded check | keep | "API" sub-card | STATE.spec:296-598 |
| S-25 | `active`: "Active for main agent", primary, spine on, `bg-success` | STATE:501-508; STATE:596-597 | recorded check and driver | keep | "API" sub-card | STATE.spec:296-598 |
| S-26 | `authentication-deferred`: "Key checked on open", neutral, muted dot, Check connection | STATE:509-517; STATE:599-600 | recorded check | keep | "API" sub-card | STATE.spec:296-598 |
| S-27 | `credential-rejected`: "Credential rejected", error, spine off, `bg-error`, Replace key | STATE:518-525; STATE:591 | recorded check | keep | "API" sub-card | STATE.spec:436 |
| S-28 | `not-installed`: "Not installed", neutral, muted dot, Check again. Check again re-reads by connection (see S-47) | STATE:526-533; STATE:592-593; STATE:823-829; PAGE:580 | runtime status | keep | "API" sub-card | STATE.spec:296-598 |
| S-29 | `check-failed`: "Check failed", error, spine on, `bg-error`, Retry | STATE:534-541; STATE:594; STATE:846-852 | recorded check | keep | "API" sub-card | STATE.spec:296-598 |
| S-30 | `key-unreadable`: "Could not read the stored key.", neutral, warning icon (no dot), Retry | STATE:542-549; STATE:586; STATE:809-815 | key status read | keep | "API" sub-card | STATE.spec:502; CARD.spec:1048 |
| S-31 | `check-unavailable`: "Check unavailable", neutral, muted dot, Retry | STATE:550-557; STATE:587; STATE:816-822 | key status read failed | keep | "API" sub-card | STATE.spec:515 |
| S-32 | `disabled` (Gemini) and `host-unsupported` (Codex): "Not available on this host", neutral, muted dot, no action, "Used by" hidden | STATE:558-565; STATE:585; STATE:797; STATE:699-701 | `nativeUnavailable` (CORE:766) | keep | "API" sub-card | STATE.spec:296-598 (Gemini); STATE.spec:654-947 (Codex) |
| S-33 | Codex `key-inactive`, `home-other-account`, `home-signed-out` with a saved key: "Key not active", neutral, muted dot, Activate key | STATE:730-737; STATE:916-925 | `codexHome` | keep | Codex "API" sub-card | STATE.spec:732 |
| S-34 | Codex `activating`: "Switching home…", neutral, pulse dot, no action | STATE:798-808 | `codexHome.busy` | keep | Codex "API" sub-card | STATE.spec:654-947 |
| S-35 | Codex `activation-failed`: "Activation failed", error, spine on, Retry. The card Retry goes through `checkFromCard` to `checkProvider`, which opens the Codex key on Credentials for this state (`openCodexKey`), not a provider check | STATE:860-874; PAGE:579; PAGE:1629 | command result | keep | Codex "API" sub-card | STATE.spec:654-947; routing: new test needed |
| S-36 | Codex `api-active-unsaved`: "API key active, not saved in Ptah", warning, spine on, Save key. Save key opens the drawer on Credentials directly (see S-48) | STATE:893-904; PAGE:577 | `codexHome` | keep | Codex "API" sub-card | STATE.spec:864 |
| S-37 | Codex `api-active-confirmed`: "Using active account", connected look | STATE:781-795; STATE:884 | `codexHome.activeAccountConfirmed` | keep | Codex "API" sub-card | STATE.spec:654-947 |
| S-38 | Codex `home-unknown`: "Check failed" look, last check "Could not read the Codex home" | STATE:830-838 | `codexHome` | keep | Codex "API" sub-card | STATE.spec:654-947 |
| S-39 | Codex signed-out home without a saved key: `home-signed-out` with the "Needs API key" look | STATE:905-915 | `codexHome` | keep | Codex "API" sub-card | STATE.spec:715 |
| S-40 | Native blocked main: text "Main agent · Needs attention · {status}", tone warning, dot `bg-warning`, spine on | STATE:443-451; STATE:673; STATE:689-695; STATE:779 | driver | keep | "API" sub-card | CARD.spec:1036 |
| S-41 | Native credential line (provenance) and last-check text | STATE:655-665; STATE:628-653; STATE:743-765 | key hint, recorded check | keep | "API" sub-card and drawer Overview (wording per Audit A) | STATE.spec:365; STATE.spec:502-528; STATE.spec:692-693 |
| S-42 | One resolved object feeds the card and the drawer Overview, so the two cannot differ | PAGE:1289-1313; DRAWER:270-289; KIND:101-120 | none | keep | Unchanged | DRAWER.spec:95; DRAWER.spec:134 |

### 2.4 Status line in the drawer

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| S-43 | Drawer status labels: "Active for main agent", "Not checked", "Connected & verified", "Connected", "Not verified", "Needs API key", "Unreachable", "Credential rejected", "Sign-in required", "Not installed", "Not configured", "Checking…", "Check failed", "Check unavailable" | OVERVIEW:32-63 | route read | keep | Drawer Overview (unchanged) | OVERVIEW.spec:230 (table) |
| S-44 | The recorded check changes the drawer label and adds latency: "Connected & verified (92ms)", "Check failed", "Not verified" | OVERVIEW:93-112 | `route.providers[].lastCheck` | keep | Drawer Overview | OVERVIEW.spec |
| S-45 | The drawer shows "Check failed" for a failed route read or a failed check request, and "Checking…" for its own check | PAGE:1590-1597 | `state.connectionCheck` | keep | Unchanged | PAGE.spec:477-548 |

### 2.5 Repair routing of the card actions

Each card action has its own destination. A redesign must keep each path separate. These rows are new in revision round 1.

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| S-46 | The Codex API check runs its own `auth:checkConnection` call with a 35 s timeout. It keeps the result only when the reply carries `codexHome` and the review scope did not change during the call. It never shows host error text. It then re-reads the state. Before the call, it does nothing while a Codex check runs or the home is busy, opens the key for `activation-failed`, and only re-reads for an unreadable key, a home that is not an API-key home, a home with a read reason, or a key that is not activated or confirmed | PAGE:1624-1647 (scope guard PAGE:1633-1646) | `auth:checkConnection`; `state.refresh` | keep | Unchanged. Card and drawer both reach it | new test needed (scope change during the call drops the result) |
| S-47 | "Check again" has three destinations: `codex-api` re-reads the full state, `gemini-api` re-reads the connections, every other connection runs the external `cli-check` | PAGE:580; PAGE:1721-1725 | `state.refresh`; `state.refreshConnections`; `performExternalAuth(id, 'cli-check')` | keep | Each sub-card and single card | PAGE.spec:1320-1346 (`cli-check`); native paths: new test needed |
| S-48 | "Save key" on the card opens the drawer of that connection directly on Credentials. It does not open the wizard | PAGE:577 | none | keep | Codex "API" sub-card | new test needed |
| S-49 | "Add key" and "Replace key" on the card open the drawer on Credentials for `codex-api`, and the setup wizard for every other connection | PAGE:574-575; PAGE:1706-1709 | wizard reads | keep | Each sub-card and single card | new test needed (both branches) |

## 3. Sign-in gating

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| G-01 | A sign-in connection that is not authenticated shows the action "Sign in". No other inline action shows | STATE:275-276; CARD:718-724; PAGE:578 | `state.performExternalAuth(id, 'sign-in')` (PAGE:1894-1903; CORE:851-862) | keep | Sub-card and single card | CARD.spec:495-570 |
| G-02 | A provider-session connection that is not authenticated shows "Check again", not "Sign in" | CARD:675-679; PAGE:580; PAGE:1721-1725 | `performExternalAuth(id, 'cli-check')` | keep | Sub-card and single card | CARD.spec:495-570; PAGE.spec:1320-1346 |
| G-03 | A key connection with a rejected credential shows "Replace key", not "Sign in" | CARD:601-606; STATE:276; PAGE:575; PAGE:1706-1709 | opens the wizard, or the drawer for `codex-api` | keep | Sub-card and single card | CARD.spec:509 |
| G-04 | `authentication-deferred` shows "Sign in" and the copy "Run {CLI} in a terminal and enter /login to sign in." | STATE:273-274; STATE:174-175 | none | keep | Same | STATE.spec:54-152; STATE.spec:172-194 |
| G-05 | Active, Checking and Connected cards have no inline action. The Main Agent popover changes the main agent | STATE:252-270; CARD:92-93 | none | keep | Same | CARD.spec:580-600; PAGE.spec:1128 |
| G-06 | Pickers list only usable connections: configured, token not stale, key readable, and a key present for an API-key connection | OPTIONS:21-26 | none | keep | Unchanged | PAGE.spec:2320; PAIRS.spec:131 |
| G-07 | A native API connection states if the main-agent picker can use it, with a fixed reason ("Needs an API key", "Key rejected", "Install agy", "Activate the key first", …) | STATE:431-435; STATE:705-709; STATE:475; STATE:524; STATE:532; STATE:736 | none | keep | Unchanged | STATE.spec:296-598; STATE.spec:654-947 |
| G-08 | The set of connected provider ids that the wizard receives | PAGE:1105-1125 | none | keep | Unchanged | PAGE.spec (wizard inputs) |
| G-09 | Codex API "Activate key" opens the drawer only when the Codex home is installed, not busy, known and free of a read reason | PAGE:576; PAGE:1711-1718 | `state.refreshConnections` | keep | Codex "API" sub-card | CARD.spec:951-969 |
| G-10 | Codex key actions exist only when the host state permits them (`available`, `canActivate`, `canConsent`, `editing`) | CKEY:160-161; CKEY:189-191; CKEY:28-33 | `auth.refreshAuthStatus()` (CKEY:215) | keep | Drawer Credentials | CKEY.spec:129-205 |
| G-11 | Codex subscription Credentials: text by home account (API key home, signed out, unknown, signed in, expired). "Sign in with ChatGPT" hides while a sign-in runs ("Cancel sign-in" shows) or while the sign-in block has a selection | CREDS:197-227; CREDS:445-448 | `externalActionRequested` → `performExternalAuth` | keep | Drawer Credentials | CREDS.spec:412-455 |
| G-12 | The Accounts tab exists only on Electron and only for the Claude CLI connection | PAGE:865; DRAWER:234-240; KIND:50 | account reads | keep | Drawer | DRAWER.spec:432-453; PAGE.spec:3328 |
| G-13 | The main popover "Sign in" closes the popover and opens the Claude drawer on Accounts; focus returns to the Reassign button. This overrides the captured opener of D-08, because the popover "Sign in" leaves the DOM (PAGE:1735; PAGE:1738-1741) | PAGE:242; PAGE:1731-1742 | none | keep | Unchanged. Named exception in R-19 AC4 | PAGE.spec:3196 |
| G-14 | Drawer deep link (`requestedDrawer`): Claude on Accounts or Codex on Credentials, once the list is ready, Electron only | PAGE:1466-1490; PAGE:852-853 | none | keep | Unchanged. The link must find the sub-card's connection | PAGE.spec:3082-3196 |
| G-15 | Setup can start only when connections and scopes are ready and no save runs. "Connect provider" gets `aria-disabled` and a reason; drawer "Edit in setup" is disabled | PAGE:1048-1067; PAGE:421-422; PAGE:491-495; PAGE:744; DRAWER:159 | none | keep | Unchanged | DRAWER.spec:392; PAGE.spec:1459 |
| G-16 | No check starts while a save or another check runs | PAGE:1606-1613; OVERVIEW:183 | `auth:checkConnection` | keep | Unchanged | PAGE.spec:2585-2700 |
| G-17 | "Delete key" is disabled for `anthropic` while it is the main-agent route, with a reason line | CREDS:320-324; CREDS:582-587 | none | keep | Drawer Credentials | CREDS.spec:595 |
| G-18 | An unreadable key never offers "Add key" and never states that no key exists. The controls differ by surface. The card shows only Retry, which re-reads the connections (CARD:300-315; PAGE:571). The generic Credentials block shows Retry, then "Replace" only when `canReplace` is true (a custom entry needs a saved base URL), then "Delete key" (CREDS:295-321; CREDS:480-481). The Gemini block shows Retry, "Replace key" and "Remove key" (GKEY:43-45; GKEY:98-103). The Codex block shows Retry for an unreadable slot (CKEY:44-45; CKEY:68-69) | CARD:300-315; PAGE:571; CREDS:295-321; CREDS:480-481; GKEY:43-45; GKEY:98-103; CKEY:44-45; CKEY:68-69 | `state.refreshConnections`; block status reads | keep | Same controls on each surface | CARD.spec:778-816; CREDS.spec:148-171; DRAWER.spec:295-303; Gemini and Codex unreadable controls: new test needed |
| G-19 | The sibling key hint shows only when all of these hold: the API sibling has a saved key that is readable; a consumer that is not a system CLI lane uses the CLI connection; and, for `openai-codex` only, the sibling's Codex home uses the `chatgpt` account, is installed and is not busy. `antigravity-cli` has no home precondition | STATE:954-968 (Codex home precondition STATE:957-963); PAGE:1316-1333 | none | keep | "Subscription" sub-card and drawer | STATE.spec:600-637; PAGE.spec:2204-2275; Codex home precondition: new test needed |
| G-20 | Codex subscription Credentials: when the home account is `unknown`, or no account is known while the connection is not configured and its token is not stale, the tab says to retry before sign-in and shows Retry. Retry re-reads the connections. The sign-in button stays below (CREDS:219-226) | CREDS:205-207; PAGE:766 | `state.refreshConnections` | keep | Drawer Credentials | new test needed |

## 4. Connection detail drawer

### 4.1 Frame and tabs

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| D-01 | The drawer opens for the clicked connection. It mounts only while open, in a deferred chunk | PAGE:718-772; PAGE:1165-1176 | `state.refreshConnectionSetup` | keep | Unchanged. Each sub-card opens the drawer of its own connection | PAGE.spec:382-476 |
| D-02 | Dialog name: "{full name} connection details" | DRAWER:77-78; DRAWER:244-247 | none | keep | Unchanged (full name from `CONNECTION_DISPLAY_NAMES`) | DRAWER.spec:222 |
| D-03 | Header: initials avatar, title (full name), subtitle (credential summary) | DRAWER:81-87; DRAWER:293-295; DRAWER:300-319; LABELS:48-58 | none | keep | Title keeps the full name. Avatar: see A-16. Subtitle wording per Audit A | DRAWER.spec:220-226; DRAWER.spec:310 |
| D-04 | Header close button "Close panel"; Esc and backdrop close | NDRAWER:50-59; NDRAWER:116; NDRAWER:157-165 | none | keep | Unchanged | DRAWER.spec:404 |
| D-05 | Tabs by connection kind. `claude-cli`: Overview & Used By, Accounts, Credentials, Models & Tiers. `api-key`, `oauth`, `local`: Overview & Used By, Credentials, Models & Tiers. `custom`: those three plus Advanced | KIND:41-55; KIND:63-83; DRAWER:92-93; DRAWER:229-243 | none | keep | Unchanged | `connection-kind.spec.ts:31-95`; DRAWER.spec:146; DRAWER.spec:438-448 |
| D-06 | The drawer opens on the requested tab, else Overview. A new connection resets the tab | DRAWER:199; DRAWER:242-243; DRAWER:366-373; PAGE:1169 | none | keep | Unchanged | DRAWER.spec:424; DRAWER.spec:465-498 |
| D-07 | Footer: "Esc to close", "Close", and "Edit in setup" on tabs that still need the wizard | DRAWER:153-164; DRAWER:339-351; DRAWER:52-59 | none | keep | Unchanged | DRAWER.spec:333-362; DRAWER.spec:392 |
| D-08 | Focus returns to the recorded opener. As a rule, that is the element that had focus when the drawer opened (`activeElement` at PAGE:1692-1693): the card trigger, or a nested control such as an inline action ("Save key", "Activate key") or the hint link. A sibling switch inside the drawer keeps the first opener (PAGE:1700-1705). Named exception (G-13): the main popover "Sign in" closes the popover (PAGE:1735), then replaces the recorded opener with the Main Agent Reassign action when it exists (PAGE:1738-1741). Focus goes to Reassign, not to the dismissed "Sign in" | PAGE:1688-1705; PAGE:1731-1742; PAGE:1166-1167; DRAWER:66-67 | none | keep | Unchanged. The opener stays the recorded opener, not always the sub-card trigger. The G-13 override stays (R-19 AC4) | PAGE.spec:403; PAGE.spec:2291; PAGE.spec:3196 (G-13 return to Reassign); return after an inline-action opener: new test needed |
| D-09 | A connection that leaves the loaded list closes the drawer. A refresh keeps it open | PAGE:1426-1440 | none | keep | Unchanged | PAGE.spec:403; PAGE.spec:425 |
| D-10 | The drawer stacks above page content (`z-[60]`) | PAGE:722-725 | none | keep | Unchanged | PAGE.spec:937 |
| D-11 | "Edit in setup" closes the drawer, returns focus to the card, then opens the wizard | PAGE:1791-1795 | none | keep | Unchanged | PAGE.spec (setup from drawer) |
| D-36 | The drawer check button has two routes. For a native connection in `key-unreadable` or `check-unavailable`, it emits a key retry, which re-reads the connections. For every other state it emits a check request, which runs `checkProvider` (Codex path S-46, other connections `state.checkProviderConnection`) | DRAWER:355-360; PAGE:758; PAGE:766; PAGE:1624-1647 | `state.refreshConnections`; `auth:checkConnection` | keep | Unchanged | DRAWER.spec:161; key-retry branch: new test needed |
| D-37 | A drawer write result that lands after the drawer closed or reopened is dropped (session check). The card "Activate key" path opens the Codex key only when the drawer session did not change during its re-read | PAGE:1778-1786; PAGE:1711-1718 | `runDrawerWrite`; `state.refreshConnections` | keep | Unchanged | `drawer-write.spec.ts:23-40`; session guard: new test needed |

### 4.2 Overview & Used By tab

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| D-12 | Sibling key hint as an info alert with "Open {API connection}" | DRAWER:103-106; HINT:50-79 | none | keep | Unchanged | DRAWER.spec:174-192 |
| D-13 | Status block: label, last-check detail, live region | OVERVIEW:160-181; OVERVIEW:330-352 | see S-43 | keep | Unchanged | OVERVIEW.spec:230 |
| D-14 | Check button labels: "Check connection", "Check again", "Retry check", "Checking…"; disabled for a host that has no support. The button does not always call the provider check RPC: its routes are in row D-36 (key retry, Codex path, provider check) | OVERVIEW:182-187; OVERVIEW:334-339; DRAWER:355-360; PAGE:758; PAGE:766 | Route by state (D-36): `state.refreshConnections`, the Codex path (S-46), or `state.checkProviderConnection` (PAGE:1624-1625; CORE:847-849) | keep | Unchanged (label wording per Audit A) | DRAWER.spec:161; PAGE.spec:477-548 |
| D-15 | Rows: "Authentication mode"; then "Credential" and "Last check" for a native connection, else "Credential storage" with the masked hint | OVERVIEW:191-218; DRAWER:258; DRAWER:291-292; DRAWER:320-338 | none | keep | Unchanged (values per Audit A) | OVERVIEW.spec:274-298; OVERVIEW.spec:523-532; PAGE.spec:578-599 |
| D-16 | Billing line and "Open {CLI sibling}" link for a native API connection | OVERVIEW:220-233; DRAWER:259-267; LABELS:88; LABELS:108 | none | keep | Unchanged (billing wording per Audit A) | DRAWER.spec:153; OVERVIEW.spec:763-765 |
| D-17 | "Used by" list: count, loading, error with Retry, empty state, rows with badge or "Follows main agent →" link | OVERVIEW:235-279; OVERVIEW:355-379 | usage reads; `state.refresh` (PAGE:759); `appState.requestSettingsTab` (OVERVIEW:374-377) | keep | Unchanged. A role link ("Follows main agent →") also closes the drawer (`roleLinkOpened` → `closed`, DRAWER:113) | OVERVIEW.spec:563-664; DRAWER.spec:415; DRAWER.spec:514; drawer close on a role link: new test needed |

### 4.3 Credentials tab (views other than the key blocks)

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| D-18 | View choice by connection id and kind | CREDS:456-467 | none | keep | Unchanged | CREDS.spec:489-519 |
| D-19 | Claude CLI view: detected state, sign-in and install commands with Copy, "Check again" | CREDS:175-196; CREDS:429-433; CREDS:590-597 | `externalActionRequested('cli-check')`; clipboard | keep | Unchanged | CREDS.spec:470-479 |
| D-20 | Provider-session view (Antigravity, Copilot, Kimi): state line, "Check again", pointer to the API connection for Antigravity | CREDS:153-174 | `cli-check` | keep | Unchanged | CREDS.spec:508-519 |
| D-21 | Codex subscription view: state text, sign-in block, "Sign in with ChatGPT" or "Cancel sign-in", pointer to Codex (API), agent behavior block | CREDS:197-238 | `sign-in`, `sign-in-cancel`; `CodexSignInService` | keep | Unchanged | CREDS.spec:412-455; CREDS.spec:536 |
| D-22 | OAuth view: "Open login" | CREDS:239-245 | `sign-in` | keep | Unchanged (wording per Audit A) | CREDS.spec (oauth case) |
| D-23 | Local view: "No key needed" line; unreadable optional key with Retry | CREDS:246-262 | `state.refreshConnections` | keep | Unchanged | CREDS.spec (local case) |
| D-24 | Sign-in progress lines under the view (waiting, error, host message) | CREDS:268-282; PAGE:1185-1198 | `state.externalAuth` | keep | Unchanged | PAGE.spec:946 |
| D-25 | Links between siblings: "Open Codex (subscription)", "Open Antigravity (subscription)", "Get a Gemini API key" | CREDS:136-151 | none | keep | Unchanged | CREDS.spec:489-494 |

### 4.4 Other tabs

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| D-26 | Accounts tab (named Claude accounts). Its actions are in row D-38 | DRAWER:96-100; ACCT:117-188 | account RPCs (not read in this phase) | keep | Unchanged, out of scope | `accounts/*.spec.ts`; DRAWER.spec:453 |
| D-27 | Models & Tiers tab, with the note "Same models as {sibling}. Usage and limits are tracked separately." Its actions are in row D-39 | DRAWER:134-141; MODELS:137-143 | tier reads and writes | keep | Unchanged, out of scope | `models-tiers-tab.component.spec.ts:136-150` |
| D-28 | Advanced tab (custom entries only). Its actions are in row D-40 | DRAWER:142-148; ADV:103-110 | custom entry writes | keep | Unchanged, out of scope | `advanced-tab.component.spec.ts`; DRAWER.spec:385 |
| D-38 | Accounts actions. Account detail: back, sign in, cancel sign-in, sign out, check status, rename, remove. List: "Add account" (`aria-disabled` and a host title when not available), the "Out of date" status with "Try again", and the ambient account check | ACCT:117-133; ACCT:136-169; ACCT:182-188 | account RPCs | keep | Unchanged, out of scope | `accounts/*.spec.ts` (lines not collected in this phase) |
| D-39 | Models actions: Retry after a load error; a model selection saves at once; "Default" resets a mapped tier (`aria-label` "Reset {tier} to the provider default"); each save offers Undo, which writes the previous value | MODELS:79-84; MODELS:104-112; MODELS:162-178 | `state.setMainAgentTier` | keep | Unchanged, out of scope | `models-tiers-tab.component.spec.ts` (lines not collected in this phase) |
| D-40 | Advanced actions: a changed base URL needs a typed check key ("API key for the check"); that key is used for the check only, is never saved, and is cleared on a saved endpoint, another connection and destroy. The help URL and pricing save directly. "Delete connection" has an inline confirm and is refused while the entry is the main agent's driver | ADV:103-110; ADV:145-146; ADVH:46-63; ADVH:205; ADVH:218; ADVH:241 | custom entry writes | keep | Unchanged, out of scope (wording per Audit A) | `advanced-tab.component.spec.ts` (lines not collected in this phase) |

### 4.5 Keyboard focus order in the drawer (DOM order)

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| D-29 | Frame order: header close button, tab strip (one tab stop), tab panel (`tabindex="0"`), tab content, footer "Close", footer "Edit in setup". In the strip, the arrow keys move and activate with wrap at both ends, Home activates the first enabled tab and End the last; no key acts while the group is busy. The tablist has the name "Connection details sections", and the strip wraps to a second line in a narrow drawer | NDRAWER:47-70; NTABS:80-126; NTABS:234-265; DRAWER:90-93; DRAWER:92-164 | none | keep | Unchanged | DRAWER.spec:212; DRAWER.spec:404; `native-tab-group.component.spec.ts` (Home/End and wrap lines not collected in this phase) |
| D-30 | Overview order: hint link "Open …", check button, "Open {sibling}" link, Used by Retry or "Follows main agent" links | DRAWER:103-113; OVERVIEW:182-270 | none | keep | Unchanged | none today for the full order — new test needed |
| D-31 | Generic key view order: Retry (unreadable only), Replace or Add key (only when `canReplace`), Delete key (only with a key or an unreadable key), "Get a key" link, then the open form (input, show/hide, Check key, Save key, Cancel) and the delete confirm (Delete key, Cancel). The form and the confirm have independent conditions; see row K-35 | CREDS:286-388; CREDS:313-321; CREDS:338; CREDS:372 | none | keep | Unchanged | CREDS.spec:141-232 (parts) |
| D-32 | Gemini key block order: Retry; or input, show/hide, Save key, Cancel; or Remove key, Cancel; or Replace key, Remove key. Then "Get a Gemini API key", "Open Antigravity (subscription)" | GKEY:35-104; CREDS:142-151 | none | keep | Unchanged | GKEY.spec:171-248 (parts) |
| D-33 | Gemini key block moves focus after each step: Replace → input; Cancel → Replace; Remove → confirm button; cancel confirm → Remove; successful save → Replace; successful removal → input; failed save → input (the typed key stays); failed removal → confirm button. No focus move after the component is destroyed | GKEY:163-227 (failure paths GKEY:200-203; GKEY:218-221) | none | keep | Unchanged | GKEY.spec (focus cases); failure focus: new test needed |
| D-34 | Codex key block order: Retry or Check again; confirm group (confirm, cancel); or input, show/hide, Save key, Save without activating, Cancel, Use active account; or Save a key in Ptah, Stop using the active account; or Replace key, Activate key, Remove key. Then "Open Codex (subscription)" | CKEY:28-123; CREDS:134-141 | none | keep | Unchanged | CKEY.spec:176-317 (parts) |
| D-35 | Codex key block focus targets differ by step. "Replace key" or "Save a key in Ptah" → input. Cancel of the form → input while the form stays, else the Replace button. A selection with a prompt → the confirm group. Cancel of a prompt → "Remove key" for a delete, "Activate key" for an activation, "Use active account" for consent, and the input for a save. After a command → the input when a typed key remains after a save or after a successful delete, else the status line. Each target falls back to the status line when it is absent | CKEY:218-228; CKEY:236-246; CKEY:254-267; CKEY:306 | none | keep | Unchanged | CKEY.spec:182; CKEY.spec:205; per-action cancel targets: new test needed |

## 5. Key blocks

### 5.1 Generic key block (API-key, custom and fallback-key connections)

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| K-01 | Heading "Stored API key", or "Optional API key" for a fallback key, with its note | CREDS:287-293; CREDS:473-475 | none | keep | Drawer Credentials (wording per Audit A) | CREDS.spec:619 |
| K-02 | "Stored" indication: the host's masked hint, else a fixed mask, else "No key saved" (PR #1798 changed it from "No key stored" at CREDS:310; plan round 2, N-2). Not selectable, never copied | CREDS:305-311 | `keyHint` from `auth:getApiKeyStatus` / `auth:getAuthStatus` (CORE:788; CORE:838) | keep | Same (the absent-key term is already final in `main`) | CREDS.spec:141; CREDS.spec:197-202 |
| K-03 | Unreadable key: fixed text with Retry | CREDS:295-304 | `state.refreshConnections` | keep | Same | CREDS.spec:148-171 |
| K-04 | "Replace" (or "Add key" when no key) opens the form. A custom entry needs a saved endpoint | CREDS:313-317; CREDS:480-481; CREDS:535-538 | none | keep | Same | CREDS.spec:141-232 |
| K-05 | Reveal: show or hide the typed key (`aria-pressed`, label "Show API key" / "Hide API key") | CREDS:340-350 | none | keep | Same | CREDS.spec:209 |
| K-06 | Validate: "Check key" runs a draft check. A change to the key needs a new check. Result text is fixed for each reason | CREDS:357-364; CREDS:92-115; CREDS:544-573; CREDS:498-507 | `verifyDraftConnection` → `state.verifyDraft` (PAGE:1808-1816); cancel → `state.cancelVerification` (PAGE:1817-1819) | keep | Same | CREDS.spec:232 |
| K-07 | Save: "Save key" is enabled only when all of these hold: the check state is `verified`; the typed key is not blank; no write runs; the check result belongs to the current check (`probeId`); and the stored tiers are loaded. `anthropic` skips the tier condition. Without the tiers, the form shows a loading line or, after a read failure, the guidance to close and reopen the panel | CREDS:365-366; CREDS:354-356; CREDS:489-496; CREDS:575-580; CREDS:77-90 | `state.connectProvider` (PAGE:1773-1777) | keep | Same | CREDS.spec:232-325; Anthropic exception and setup-failure line: new test needed |
| K-08 | Clear: "Delete key" with an inline confirm and an active-driver warning | CREDS:318-325; CREDS:372-387; CREDS:582-587 | `state.deleteStoredKey` (PAGE:1767-1771) | keep | Same (wording per Audit A) | CREDS.spec:366-378; `E2E/settings/settings-providers.e2e.spec.ts:96` |
| K-09 | Outcome toasts: "Key replaced.", "Stored key deleted."; a failed write never says saved | CREDS:521-531; CREDS:607-613; PAGE:1779-1786 | `runDrawerWrite` | keep | Same (wording per Audit A) | CREDS.spec:302; CREDS.spec:378; `drawer-write.spec.ts:23-40` |
| K-10 | Notes: Claude API save effect, optional Ollama key, "Get a key →" link, "Storage: Encrypted on this machine" | CREDS:327-335; CREDS:351-353; CREDS:389-392 | none | keep | Same | CREDS.spec:325; CREDS.spec:595 |
| K-11 | The typed key is cleared on save, cancel, connection change and destroy. A refreshed connection object with the same id keeps the open form. A change of connection id also resets a pending delete confirm and a pending write | CREDS:509-533 (id key CREDS:510-516); CREDS:615-621 | none | keep | Same | CREDS.spec (reset cases); same-id refresh: new test needed |
| K-35 | Generic block conditions and their combined order. "Replace"/"Add key" shows only when `canReplace` (a custom entry needs a saved base URL). "Delete key" shows with a key or an unreadable key, and is disabled for `anthropic` while it is the main-agent route, with a reason line. The form shows while `replacing`; the delete confirm shows while `confirming` is `delete`; opening the form closes the confirm. The active-driver warning shows inside the confirm | CREDS:313-325; CREDS:338; CREDS:372-380; CREDS:480-481; CREDS:535-538 | none | keep | Same | CREDS.spec:141-232 (parts); CREDS.spec:595; `canReplace` false: new test needed |

### 5.2 Gemini API key block (`gemini-api`)

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| K-12 | Status read: loading, error with Retry, unreadable with Retry, none, stored with masked hint | GKEY:35-61; GKEY:142-156 | `auth:getApiKeyStatus` (slot `antigravity`) | keep | Drawer Credentials | GKEY.spec:81; GKEY.spec:191-206 |
| K-13 | "Stored" indication: "API key saved" plus masked hint; "No API key saved. … needs a key to run." | GKEY:47-58 | same | keep | Same (wording per Audit A) | GKEY.spec:81-90; GKEY.spec:194; GKEY.spec:223 |
| K-14 | Save: "Save key" (Enter also saves); no validation step before the write | GKEY:66-86; GKEY:187-204; GKEY:229-237 | `auth:setApiKey` `{ provider: 'antigravity' }` | keep | Same | GKEY.spec:89; GKEY.spec:113-145 |
| K-15 | Reveal: show or hide the typed key | GKEY:73-78 | none | keep | Same | GKEY.spec:171-175 |
| K-16 | Replace: "Replace key" opens the form with Cancel | GKEY:98-104; GKEY:163-174 | none | keep | Same | GKEY.spec (replace case) |
| K-17 | Clear: "Remove key" with a confirm group that states the effect on both connections | GKEY:87-97; GKEY:206-222; GKEY:239-247 | `auth:deleteStoredKey` `{ providerId: 'antigravity' }` | keep | Same | GKEY.spec:214-235 |
| K-18 | Fixed failure texts; the typed key stays in the field after a failed save | GKEY:19-21; GKEY:63-65; GKEY:200-203 | none | keep | Same | GKEY.spec (failure cases) |
| K-19 | After a save or a removal the connection list is read again | GKEY:199; GKEY:217 | `state.refreshConnections` | keep | Same | GKEY.spec:145 |
| K-36 | Gemini unreadable and edit guards. An unreadable key keeps Retry next to "Replace key" and "Remove key". Retry (after a read error or an unreadable read) is disabled while a save runs, the form is open or the delete confirm is open. "Replace key" clears the draft before it opens the form. The draft is cleared on destroy. Save does nothing when the form is closed, the key is blank or a save runs. Enter in the field prevents the default and runs the same guarded save | GKEY:41; GKEY:43-45; GKEY:66-71; GKEY:98-103; GKEY:137-139; GKEY:163-166; GKEY:187-189 | `auth:getApiKeyStatus` | keep | Same | GKEY.spec:191-206 (parts); disabled Retry and destroy clear: new test needed |

### 5.3 Codex API key block (`codex-api`)

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| K-20 | Status read and Retry / Check again | CKEY:28-33; CKEY:203-216 | `auth.refreshAuthStatus()` | keep | Drawer Credentials | CKEY.spec:129-138 |
| K-21 | "Stored" indication: "API key saved" with masked hint and "Active" or "Not active"; "No API key saved. … needs a key to run."; active account that Ptah did not save | CKEY:34-48; CKEY:162-165 | `auth.codexKey`, `auth.codexHome` | keep | Same (wording per Audit A) | CKEY.spec:110; CKEY.spec:129; CKEY.spec:176; CKEY.spec:295 |
| K-22 | Warning before a save, by home account | CKEY:71-80 | none | keep | Same | CKEY.spec (warning cases) |
| K-23 | Save: "Save key", "Save without activating" (ChatGPT home), each through a confirm prompt when the home changes | CKEY:96-103; CKEY:254-267; CKEY:314-320; CONFIRM | `auth:setApiKey` `{ provider: 'codex', expectedRevision, intent }` | keep | Same | CKEY.spec:114; CKEY.spec:217-240 |
| K-24 | Reveal: show or hide the typed key | CKEY:88-94 | none | keep | Same | CKEY.spec:151 |
| K-25 | Activate: "Activate key" (or "Retry" after a failed activation) | CKEY:114-118; CKEY:248-252; CKEY:321-325 | `auth:activateSavedCodexKey` | keep | Same | CKEY.spec:231-281 |
| K-26 | Replace: "Replace key"; "Save a key in Ptah" for a confirmed external account | CKEY:108-113; CKEY:218-222 | none | keep | Same | CKEY.spec:178-206 |
| K-27 | Clear: "Remove key" through a confirm prompt | CKEY:119-120; CKEY:326-330 | `auth:deleteStoredKey` `{ providerId: 'codex', expectedRevision, confirmation }` | keep | Same | CKEY.spec:314-319 |
| K-28 | Consent: "Use active account" and "Stop using the active account" | CKEY:104-110; CKEY:331-336 | `auth:setCodexActiveAccountConsent` | keep | Same | CKEY.spec:295-301 |
| K-29 | Confirm prompt group (title, body, confirm, cancel) with focus moved to it | CKEY:55-66; CKEY:269-272; CONFIRM | none | keep | Same | `codex-connection-confirmation.spec.ts`; CKEY.spec:182 |
| K-30 | Progress and outcome notice lines; list read again at the end | CKEY:49-53; CKEY:284-307 | `settings.refreshConnections` | keep | Same | CKEY.spec:229-267 |
| K-37 | Codex block guards and announcements. Enter in the field selects Save. A selection does nothing while busy or while a prompt is pending, and a save does nothing with a blank key. The key visibility resets when the draft clears and before each confirmation. A command that is stale, or a prompt whose body changed, causes a re-check and a new selection instead of a write. A reply that reports the key as saved or deleted clears the draft even when the activation then fails. Progress is a polite `role="status"`; the outcome notice is `role="status"` on success and `role="alert"` on failure. Both reveal buttons (Gemini and Codex) keep `aria-pressed` | CKEY:49-52; CKEY:86; CKEY:89-91; CKEY:230-234; CKEY:254-260; CKEY:277-281; CKEY:291-293; GKEY:74-75 | `auth:setApiKey`; `auth:deleteStoredKey` | keep | Same | CKEY.spec:151; CKEY.spec:217-240 (parts); stale-command re-check and partial storage success: new test needed |

### 5.4 Sibling key hint

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| K-31 | Card variant: "A {key name} is saved. {CLI connection} still uses your … sign-in." plus "Open {API connection}" | HINT:22-35; HINT:82-112 | none | keep | "Subscription" sub-card | HINT.spec:28-33; CARD.spec:1101-1119 |
| K-32 | Alert variant in the drawer (Overview and Credentials) | HINT:50-79; DRAWER:103-106; DRAWER:118-121 | none | keep | Drawer | HINT.spec:38-43; DRAWER.spec:174-192 |
| K-33 | Pointer variant on the CLI connection's Credentials tab when no alert shows | HINT:93-98; CREDS:169-173; CREDS:228-232 | none | keep | Drawer | HINT.spec:48-53; CREDS.spec:519; DRAWER.spec:197 |
| K-34 | The link opens the API connection on Credentials and makes no write | PAGE:554; PAGE:768; PAGE:1701-1705 | none | keep | Unchanged | PAGE.spec:2275; PAGE.spec:2291 |

## 6. Keyboard focus order and ARIA on the card list

| ID | Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| F-01 | Page tab order in the Connections section: catalog hint button, filter input, "Connect provider", "Connect Codex" (when shown), "Retry providers" (when shown), "Clear filter" (when shown), then the cards in list order | PAGE:344-529; PAGE:533-584 | none | keep | Unchanged. A group header adds no tab stop | none today for the full order — new test needed |
| F-02 | Tab order in one card: card trigger, inline action (or Retry for an unreadable key), scope row when no hint shows, hint link, scope row when a hint shows | CARD:199-206; CARD:300-330; CARD:374-389 | none | keep | Same order in each sub-card and single card | CARD.spec:1121-1139 |
| F-03 | The card trigger is a native `button` that covers the card. Inline controls are its siblings, above it (`z-20`) | CARD:199-206; CARD:439-440; CARD:88-89 | none | keep | Same in each sub-card | CARD.spec:99-148 |
| F-04 | Trigger `aria-label`: "{name}: {status}. {copy} Open connection details." with "main agent needs attention" when blocked | CARD:202; CARD:631-641 | none | keep | Each sub-card trigger keeps the full connection name | CARD.spec:151-152; CARD.spec:945-946; CARD.spec:1011-1012; CARD.spec:1060-1061 |
| F-05 | Inline action `aria-label` names the connection ("Add API key for {name}", "Sign in to {name}", "Retry connection to {name}", …) | CARD:687-754; CARD:307-309 | none | keep | Same, with the full connection name | CARD.spec:502-509; CARD.spec:570; CARD.spec:796; CARD.spec:964 |
| F-06 | Decorative parts are `aria-hidden`: avatar, dot, warning icon, separators | CARD:212; CARD:248; CARD:254; CARD:281; CARD:286; CARD:355 | none | keep | Same. A brand mark is `aria-hidden` too (`provider-mark.component.ts:75`) | CARD.spec:216-217 |
| F-07 | Hint link `aria-label`: "Open {API connection} connection" | HINT:73; HINT:106; HINT:130-132 | none | keep | Same | HINT.spec:66-67; CARD.spec:1111 |
| F-08 | Section: `aria-labelledby="providers-connections-heading"` and `aria-busy` while the list loads | PAGE:337-342 | none | keep | Unchanged | PAGE.spec:1586; PAGE.spec:1635 |
| F-09 | Heading is a focus target for deep links (`data-focus="connections"`, `tabindex="-1"`) | PAGE:346-353; PAGE:1521-1527 | none | keep | Unchanged | PAGE.spec:1616 |
| F-10 | Catalog hint button: `aria-haspopup="dialog"`, `aria-controls`, `aria-expanded`; the popover is `role="dialog"` with `aria-label` | PAGE:365-386 | none | keep | Unchanged | PAGE.spec:1528 |
| F-11 | Filter input: `aria-label="Filter connections"` and a field label | PAGE:402-414 | none | keep | Unchanged | PAGE.spec:1500 |
| F-12 | "Connect provider": `aria-disabled` and `aria-describedby` while setup cannot start; deep-link focus target `data-focus="more-providers"` | PAGE:416-425; PAGE:1904-1908 | none | keep | Unchanged | PAGE.spec:1664 |
| F-13 | Live regions: error alert (`live="assertive"`), filter-empty `role="status"`, loading `aria-label="Loading connections"` | PAGE:469-475; PAGE:506-518 | none | keep | Unchanged | PAGE.spec:1488 |
| F-14 | The grid has no list role. The test id `data-testid="provider-connection-card"` is on the inner `ptah-surface-card` (CARD:197), not on the component host. The host carries `data-connection-id` (PAGE:537) | PAGE:533; PAGE:537; CARD:190-198 | none | keep | The same two elements keep the same attributes in each sub-card and single card. The group needs an accessible name (new) | PAGE.spec:1530; `E2E/settings/settings-drawer.reach.ts:85` |
| F-15 | "Check connection" and "Retry" on a card call `checkFromCard`. Two outer guards return before any focus is scheduled: the route is not ready (full re-read, `state.checkConnection`, PAGE:1607-1610), or a save, a Codex check or another check runs (PAGE:1611-1612). After those guards, `checkFromCard` dispatches `checkProvider` and always schedules focus on that card's trigger with `afterNextRender`, whatever the inner result (PAGE:1613-1622). For `codex-api`, `checkProvider` can start no check: it returns while the home is busy or a Codex check runs (PAGE:1627), opens Credentials through `openCodexKey` for `activation-failed` (PAGE:1629), or re-reads with `state.refresh` for `key-unreadable`, a home account that is not `apiKey`, a home read reason, or a key that is neither activated nor confirmed (PAGE:1630-1631). Focus is still scheduled in those cases. Scheduled focus is not the final focused element: the query finds no trigger when the card is not in the DOM (optional chaining, PAGE:1620), and a drawer that `openCodexKey` opens later records its own opener. The unreadable-key Retry (`keyRetryRequested` → `state.refreshConnections`, PAGE:571) and "Check again" (`checkAgain`, PAGE:580; S-47) bypass `checkFromCard` and schedule no focus | PAGE:1606-1631; PAGE:571; PAGE:580; PAGE:1711-1718 | `auth:checkConnection`; `state.checkConnection`; `state.refreshConnections` | keep | Same, with the sub-card selector | PAGE.spec:2585-2700; early-return paths: new test needed |
| F-16 | Focus returns to the opener when the drawer or the wizard closes | PAGE:1688-1699; PAGE:1873-1893 | none | keep | Unchanged | PAGE.spec:403; PAGE.spec:2328 |
| F-17 | Visible 2 px focus outline on the card trigger; controls at the 32 px target floor | CARD:201; PAGE:118-119 | none | keep | Same on each sub-card | PAGE.spec:2702 |

## 7. Spec files that assert a label string

Each file below asserts user-visible text, an order, or a selector that this task can change. "Break cause" names the expected reason.

| ID | Capability (what the file asserts) | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it (break cause) |
| --- | --- | --- | --- | --- | --- | --- |
| T-01 | Card face: initials "ZA", badge "API key" / "CLI", `aria-label` sentences, "Add API key for Z.AI", "Used by N", "CLI subscription · Used by 0", "Needs API key", keyboard order | CARD.spec:151-152; :205; :216-225; :250; :298; :502-509; :803-804; :930; :945-946; :1011-1012; :1036; :1121-1139 | none | keep | Same file, updated | Avatar → mark; wording; sub-card label |
| T-02 | State tables: labels, action labels, credential lines "API key · No key saved", "API key · Stored key unreadable", "API key · pay-as-you-go", initials | STATE.spec:81; :198-199; :220; :350-365; :436; :502-539; :642; :692-693; :715-732; :804; :847; :864 | none | keep | Same file, updated | Wording |
| T-03 | Page: card id order, badge and subtitle for each id, filter by full name, "Used by N", drawer storage text, usage row titles | PAGE.spec:593-599; :640-650; :677; :949; :1335; :1345-1346; :1759; :2008; :2136-2162; :2171 | none | keep | Same file, updated | Grouping; wording |
| T-04 | Drawer: dialog name, subtitle "API key · Stored locally", avatar "ZA", initials table, tab labels, sibling sentences, never-list "No key stored" and "No key saved" (DRAWER.spec:303; the drawer itself prints "No key saved" at DRAWER:312 and DRAWER:330 since PR #1798, plan round 2, N-2), and the CLI texts "CLI subscription", "Claude CLI login session", "CLI subscription · Claude CLI login", "Kimi Code CLI login session" | DRAWER.spec:102; :146; :153; :183-192; :222-226; :277-282; :285; :298-303; :325-330; :346; :438-448 | none | keep | Same file, updated | Avatar → mark; wording (T9, T10) |
| T-05 | Overview: "Needs API key", "API key", "Stored on this machine", "(stored on this machine)", "Open Antigravity (subscription)" | OVERVIEW.spec:230; :274-298; :523-532; :700; :765 | none | keep | Same file, updated | Wording |
| T-06 | Credentials: "No key saved" (CREDS.spec:141, :202; changed from "No key stored" by PR #1798, plan round 2, N-2), never-list with both terms (:163), "Show API key", "Key verified (92ms). Save it to replace the stored key.", "Stored key deleted.", "Stored API key", full names, copy `aria-label`s | CREDS.spec:141; :161; :200; :209; :232; :378; :475-476; :494; :513-519; :619 | none | keep | Same file, updated | Wording |
| T-07 | Gemini key block: "No API key saved", "API key saved", "API key · pay-as-you-go", "Stored encrypted on this device.", show/hide labels, confirm sentence | GKEY.spec:81-91; :110; :156; :171-175; :194; :223; :232; :248 | none | keep | Same file, updated | Wording |
| T-08 | Codex key block: "No API key saved. Codex (API) needs a key to run.", button names, "Hide API key" | CKEY.spec:110; :114; :129; :151; :176-206; :217-317 | none | keep | Same file, updated | Wording |
| T-09 | Codex confirm prompts: titles, bodies, confirm labels | `codex-connection-confirmation.spec.ts` (lines not collected); source CONFIRM:139-217; CONFIRM:260-294 | none | keep | Same file | Only if the key-name term changes |
| T-10 | Sibling hint sentences for the three variants and the link `aria-label` | HINT.spec:12; :28-53; :66-67 | none | keep | Same file, updated | Key-name term |
| T-11 | Pair table and order | PAIRS.spec:23-131 | none | keep | Same file | Only if the pair table moves |
| T-12 | Drawer tab ids and labels | `connection-drawer/connection-kind.spec.ts:31-95` | none | keep | Same file | No change expected |
| T-13 | Models note and toast with full names | `connection-drawer/models-tiers-tab.component.spec.ts:136-164` | none | keep | Same file | No change expected (full names stay) |
| T-14 | Wizard: "Show API key", "Enter an API key to continue.", "Key stored", "Stored key (unchanged)" | `provider-setup-wizard.component.spec.ts:573-597`; `:906`; `provider-setup-wizard.stored-key.spec.ts:149`; `:160` | none | keep | Same files | Only if the wizard copy is in scope (see Decision D-07 in `task-description.md`) |
| T-15 | Pickers and consumer rows use full names "Antigravity (API)", "Claude (subscription)" | `main-agent-reassign-popover.component.spec.ts:642-650`; `:1742`; `provider-consumer-rows.spec.ts:104-114`; `:204`; `:223` | none | keep | Same files | No change expected (full names stay) |
| T-16 | Label table for the four native connections (exact objects) and the drawer subtitles | `libs/frontend/core/src/lib/services/connection-credential-labels.spec.ts:12-77`; `:93-100` | none | keep | Same file, updated | Wording of `badge`, `cardSubtitle`, `drawerSubtitle`, `billing` |
| T-17 | Exact `PROVIDER_BRAND_SLUGS` table and art present for each slug | `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.spec.ts:405-437` | none | keep | Same file | A new table row breaks the exact match |
| T-18 | Each slug id has no hand-authored mark too | `libs/frontend/ui/src/lib/native/provider-mark/provider-marks.data.spec.ts:54` | none | keep | Same file | Only if a new slug row collides |
| T-19 | E2E: card found by `hasText` with the full name ("Claude (subscription)", "Codex (subscription)"); "Delete key" | `E2E/settings/settings-providers.e2e.spec.ts:45-47`; `:68`; `:96`; `E2E/settings/settings-drawer.reach.ts:85`; `:114` | none | keep | Same files, updated | The full name leaves the visible sub-card text |
| T-20 | E2E visual baselines of the Providers list and onboarding step | `E2E/settings/settings-visual.e2e.spec.ts:58`; `:218`; `E2E/onboarding/onboarding-ready-visual.e2e.spec.ts:484-486` | none | keep | Same files, new baselines | Layout change |
| T-21 | E2E reachability table: "(stored on this machine)" | `E2E/settings/settings-reachability.table.ts:1607` | none | keep | Same file, updated | Wording |
| T-22 | Electron documentation shots and flows use `connections-grid` and the first `provider-connection-card` | `apps/ptah-electron-e2e/src/docs-screenshots/providers.shot.ts:8-10`; `docs-screenshots/workspace-settings.shot.ts:43-49`; `docs-videos/providers.flow.ts:13-15` | none | keep | Same files | The first card becomes a sub-card or a group |
| T-24 | Scope row credential line: the exact text "Credential: stored on this machine" for `machine-secret-store` | `setting-scope-row.component.spec.ts:288`; source SCOPE:266-269 | none | keep | Same file, updated | Wording (A1 row of `setting-scope-row.component.ts:268`): expected new text "Credential: saved on this machine" |
| T-25 | New negative assertions: no unreadable path shows the absent-key term ("No key saved") or "Add key". Paths: card (CARD:300-315), generic Credentials block (CREDS:295-311), Gemini block (GKEY:43-45), Codex block (CKEY:44-45), drawer subtitle and Overview credential row (DRAWER:311-312; DRAWER:329-330). Since PR #1798 the absent-key branches at DRAWER:312, DRAWER:330 and CREDS:310 already print "No key saved"; the negative applies to the unreadable branch beside each (plan round 2, N-2) | the specs of rows T-01, T-04, T-06, T-07, T-08 | none | keep | Same files, new cases | new test needed (the term must not reach the unreadable paths) |
| T-23 | Other files that name the page, grid or card (not read line by line in this phase) | `apps/ptah-electron-e2e/src/design-preview/settings-providers-gate.shot.ts`; `apps/ptah-electron-e2e/src/specs/settings/settings.spec.ts`; `apps/ptah-electron-e2e/src/docs-videos/_harness/video-fixtures.ts`; `apps/ptah-electron-e2e/src/docs-videos/cli-agent-orchestration.flow.ts`; `E2E/settings/settings.fixtures.ts`; `E2E/settings/settings-reachability.e2e.spec.ts`; `libs/frontend/chat/src/lib/settings/settings.component.spec.ts`; `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.spec.ts` | none | keep | Same files | Selector or layout change; check each one |

## Proposed Removals

Two items. Neither removes a function. Each one replaces a visual element that repeats information.

| ID | Item | Where today | Reason | What replaces it | Who decides |
| --- | --- | --- | --- | --- | --- |
| A-16 | Initials avatar on the card and in the drawer header, for each connection that has vendored brand art | CARD:210-215; DRAWER:82; STATE:345-359 | User outcome 2 asks for the brand logo. The initials are also not unique: "Claude (API)" and "Codex (API)" both give "CA"; "Claude (subscription)" and "Codex (subscription)" both give "CS" (rule at STATE:345-352; DRAWER.spec:325 asserts "CS") | The brand mark from `ptah-provider-mark`. A connection without vendored art keeps a non-brand fallback (Decision D-04 in `task-description.md`) | **Approved by the user** (Q-07 in `decisions.md`) |
| A-20 | Auth-modality badge on the six paired connections only | CARD:336-344; LABELS:73; :82; :92; :102 | User outcome 1 (say each thing once): the sub-card label "API" or "Subscription" already states the modality | The sub-card label states the modality. "Subscription" alone does not tell CLI sign-in from ChatGPT sign-in, so the sign-in method must stay identifiable on each paired "Subscription" sub-card in every state (R-14 AC6 in `task-description.md`). The provenance line falls back to the modality label only when nothing more specific is known (CARD:644-656), so the method needs its own place on the sub-card face. Single cards keep the badge | **Approved by the user** (Q-04 in `decisions.md`). Removal of a unique payer or sign-in fact is not approved; it would be a new removal |
