# Implementation Plan — TASK_2026_2464_8bf0

Phase: `architecture` (planning only, no production code). Lane: claude, route
`2d25c190-970f-4e17-befb-dbc6f29cba00`. Date: 2026-12-13.

This plan turns the approved design (`design-spec.md`, Gate 1.7) and the approved requirements
(`task-description.md`, Gate 1) into units that the `batch` phase can decompose. It does not
reopen either gate. Where the two documents disagree, section 3 names the conflict, shows the
evidence, and states which document this plan follows and why. Precedence: `task-description.md`
wins over this plan, and this plan wins over `design-spec.md`.

**Revision round 1 (Gate 2, 2026-12-13).** This file was revised in place for the eleven Gate 2
findings (`implementation-plan-review.md:15-127`). The per-finding record with the new line
ranges is `implementation-plan-revision-round-1.md`. AD and CS numbering is unchanged.

**Revision round 2 (Gate 2, 2026-12-13).** Revised in place for the four partly open findings
(1, 2, 5, 7) and the five new defects of `implementation-plan-review-round-1.md`. The record with
the new line ranges is `implementation-plan-revision-round-2.md`. AD and CS numbering is unchanged.
**Round 2 restarted (2026-12-14) after PR #1798 merged.** The branch is at `45c09c4a64`, which
contains #1798. Every STATE, CKEY, CONFIRM and spec citation in this file was re-resolved
against that commit. The merge added the `home-missing` Codex state (E-50, N-1), finished the
"No key saved" term in four places (N-2) and made the Codex key block's Cancel conditional (N-3).

---

## 1. Inputs and constraints

### 1.1 What this lane read

| Source | Range |
| --- | --- |
| `context.md` | whole file (180 lines) |
| `decisions.md` | whole file (89 lines at round 0; 158 lines at revision round 1). The file grows by appended rows, so this plan cites each row by its ID and by its line in the round-1 snapshot |
| `design-spec.md` | 61-462, 592-871 |
| `task-description.md` | 17-46 (file aliases), 234-255 (A4), 308-403 (§5, §6), 404-650 (§7 requirements, state matrix M-01..M-13, §8 N-rows), plus grep hits for D-04, K-13, D-03 |
| `parity-inventory.md` | grep rows A-02..A-06, A-16, A-20, A-30, A-33, D-08, D-30, F-01, F-02, F-14, G-19, K-31, K-34, S-19, S-32, the E2E alias, and §7 (T-01..T-25) |
| Source | the files in section 2, by line range |

Not read, as instructed: `prototype/`, `design-revision-round-1.md`, review files,
`before-screenshots.md`, `screens/`. Design §6 (narrow layout) and §7 (contrast) were outside the
read list. Section 2.2 marks the facts that depend on them as assumptions.

Tool note: `ptah_inspect`, `ptah_read_symbol` and `ptah_grep` failed with a host permission
timeout on every call. This lane used the native Read tool and shell `grep` as the fallback.

### 1.2 Approved decisions this plan builds on

| ID | Decision | Source |
| --- | --- | --- |
| Q-04 | Remove the auth-modality badge on the six paired sub-cards only | user, `decisions.md:151` |
| Q-05 | The Codex group header shows the Codex brand art | user, `decisions.md:152` |
| Q-07 | Replace the initials avatar with the brand mark where vendored art exists | user, `decisions.md:154` |
| Q-01 | Ollama and OpenCode keep single cards | evidence, `decisions.md:148` |
| Q-02 | Sakana and Requesty keep a non-brand fallback and go to the missing-logo report | **evidence decision** (ladder step 1), not a user answer, `decisions.md:149` |
| Q-03 | Wording scope: named surfaces, `LABELS`, and the key-state term in the wizard | evidence, `decisions.md:150` |
| Q-06 | Fixed order inside a group: API, then Subscription. The group with the active connection still leads | design row `decisions.md:130` (plan-phase row :153), approved at Gate 1.7; `R-06 AC6` allows it |
| Q-08 | The sibling key hint keeps the full connection names | design row `decisions.md:131` (plan-phase row :155) |
| D-A | The group card is not interactive | design §10 |
| D-B | `role="group"` with `aria-labelledby` | design §10 |
| D-C / L-9 | The group header takes its mark from `anthropic`, `antigravity-cli`, `openai-codex` | design §10 |
| D-D | No indentation for sub-cards | design §10 |
| D-06 | A group filtered to one member keeps its header | `R-06 AC5` |
| D-10 | Accessible names keep the full connection name | `R-16` |
| D-13 | The group header carries no status | design §3.3, `R-17 AC2` |
| L-1..L-13 | Lane-introduced design constraints | design "Lane-introduced constraints". **L-10 is stripped** by the orchestrator ruling (message `aa957298`, 2026-12-13), see §3 "Design corrections" and AD-07 |
| AD-07, AD-08 | Orchestrator rulings: keep the initials fallback for ids without art, and keep the exact-equality rule for the single-card fallback | parent session message `aa957298`; recorded in `decisions.md` by the orchestrator |

### 1.3 Budgets

| Budget | Value | Source | This plan |
| --- | --- | --- | --- |
| `anyComponentStyle` | warning 10 KB, error 20 KB | `apps/ptah-extension-webview/project.json:63-73` (cited by `context.md:146-151`) | New group component: **0 bytes** of `styles`. Card: net change **≤ +0.3 KB** (one new rule, see CS-4) |
| `initial` | warning 2.5 MB, error 4.1 MB | same | No new import reaches the initial bundle (AD-09, section 6.2) |
| `BRAND_MARKS` | must stay out of the eager settings route | `R-24 AC2`, `N-05` | `ptah-provider-mark` imports only `PROVIDER_BRAND_ART` (`provider-mark.component.ts:8-11`) |

### 1.4 Hard constraints (must not break)

The status spine, sign-in gating (G-01..G-20), the drawers (D-01..D-40), the keyboard focus order
(F-01, F-02), `CONNECTION_DISPLAY_NAMES` (`N-03`, `R-05 AC1`), the `data-connection-id` host
attribute, the focus restore selector (`A-30`), and every parity row marked `keep`. The only
approved removals are A-16 (initials where art exists), A-20 (badge on paired sub-cards), and the
Codex art question Q-05. `R-14 AC6` is a hard condition: a paired Subscription sub-card shows its
sign-in method in every state, M-07 included. AD-06 makes this structural.

---

## 2. Codebase evidence

### 2.1 Verified contracts

All paths are from the repository root. `PROV` = `libs/frontend/chat/src/lib/settings/providers`.

| # | Symbol, contract or key | file:line | Verified fact |
| --- | --- | --- | --- |
| E-01 | `CONNECTION_PAIRS` | `PROV/connection-pairs.ts:10-14` | Three tuples, API id first: `[anthropic, claude-cli]`, `[gemini-api, antigravity-cli]`, `[codex-api, openai-codex]` |
| E-02 | `isPairedConnection(id)` | `PROV/connection-pairs.ts:16-18` | True for the six ids |
| E-03 | `orderConnectionsByPair(list, activeId)` | `PROV/connection-pairs.ts:25-46` | Group-level sort puts the active group first (:36-39). The inner sort puts the active member first (:40-45). Only caller: `PROV/providers-settings.component.ts:1086` |
| E-04 | `CATALOGUE_PROVIDER_IDS`, `toCatalogueProviderId` | `libs/shared/src/lib/providers/claude-connection-ids.ts:11-21` | Maps `claude-cli`→`anthropic`, `gemini-api`→`antigravity-cli`, `codex-api`→`openai-codex`. Its doc says the map means "shared model catalogues" (:7-10) |
| E-05 | `CONNECTION_DISPLAY_NAMES`, `connectionDisplayName(id)` | `libs/shared/src/lib/providers/connection-display-names.ts:4-17` | Six values in the form `"{Vendor} ({modality})"`. No change (N-03) |
| E-06 | `ptah-provider-mark` | `libs/frontend/ui/src/lib/native/provider-mark/provider-mark.component.ts:66-120` | Inputs `providerId` (:103), `fallback` (:108, default `Bot`), `size` `'sm' \| 'md'` (:110, default `md`). `md` = 32 px box, 24 px glyph (:86-97). Root span `aria-hidden="true"` (:88). Test ids `provider-mark-box`, `provider-mark-svg` (:89, :95) |
| E-07 | Mark resolution | same file :112-129 | `PROVIDER_BRAND_SLUGS` → `PROVIDER_BRAND_ART`, then `PROVIDER_MARKS`, then the `fallback` glyph. Imports only the `PROVIDER_BRAND_ART` subset (:8-11) |
| E-08 | `PROVIDER_BRAND_SLUGS` | `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.ts:74-105` | `anthropic`→`anthropic` (:75), `claude-cli`→`claude` (:76), `antigravity-cli`→`antigravity-google` (:87), `kimi-cli`→`moonshot` (:97), `openai-codex`→`codex` (:102), `copilot-cli`→`github-copilot` (:104). **No row for `codex-api`, `gemini-api`, `sakana`, `requesty`** |
| E-09 | Eager-safe slug barrel | `libs/frontend/ui/src/lib/native/brand-slugs/index.ts:1-19`; `libs/frontend/ui/src/lib/native/index.ts:45` | Re-exports `PROVIDER_BRAND_SLUGS` with no artwork. Command Center imports it from `@ptah-extension/ui` (`libs/frontend/command-center/src/lib/scene/sprite-cache.ts:2`) |
| E-10 | Exact-table test | `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.spec.ts:405-407`, `:435-436` | `toEqual` on the whole table, and every slug has art. So "id has a slug row" ⇔ "vendored art exists" is a tested invariant |
| E-11 | `ptah-surface-card` | `libs/frontend/ui/src/lib/surfaces/surface-card.component.ts:87` | Selector |
| E-12 | Activator only when interactive | same file :113-123, :193-195 | The `.ptah-card-activator` button (`data-testid="surface-card-activator"`) renders only when `interactive`, `clickable` or `selectable` is true. **D-A confirmed** |
| E-13 | Click delegate is inert when not interactive | same file :226-227 | `onCardClick` returns at once |
| E-14 | Surface card inputs | same file :137 `variant`, :143 `density`, :146 `tone`, :158 `border`, :161 `spine`; inner div attributes :99-110 (`data-testid="surface-card"`, `data-variant`, `data-border`) | Types: `PtahCardVariant` includes `'inset'` (`libs/frontend/ui/src/lib/card/card.types.ts:16`), `PtahCardBorder = 'default' \| 'faint'` (:29), `PtahCardDensity` (:46), `PtahCardTone` includes `'neutral'` (:35-43) |
| E-15 | Inset radius token | `libs/frontend/ui/src/lib/tokens/ptah-tokens.css:423`; `libs/frontend/ui/src/lib/card/ptah-card.css:34` | `--ptah-card-radius-inset: 0.5rem`, used by the inset variant |
| E-16 | Card host and styles | `PROV/provider-connection-card.component.ts:121`, `:122-188` | Host class `block min-w-0 self-start`. Grid `auto minmax(7rem,1fr) minmax(0,auto)` (:126-131). Positive column indexes at :139-149, :157-163. Container query `@container (max-width: 25.999rem)` (:173-187) |
| E-17 | Card face | same file :190-206 | Inner `ptah-surface-card` carries `data-state` (:196) and `data-testid="provider-connection-card"` (:197). Trigger `data-testid="provider-card-details-trigger"` (:205) with class `rounded-xl` (:201) and `aria-label` = `cardAriaLabel()` (:202) |
| E-18 | Avatar | same file :210-215, :545-551 | Span `data-testid="card-avatar"`, initials from `connectionInitials(displayName())` |
| E-19 | Name line | same file :219-224 | `data-testid="provider-name"`, text `displayName()` |
| E-20 | Provenance and "Used by" | same file :227-265 | Subtitle span `card-subtitle` (:235) inside `@if (shownUsedByCount() !== null)` (:240) or in the else branch (:263) |
| E-21 | Modality badge | same file :336-344 | `data-testid="auth-modality"`, text `modalityLabel()` (:539-541) |
| E-22 | Blocked-main line owns the label | same file :270, :347-373 | The cluster status is hidden when `isBlockedMain()` (R-14 AC7 holds today) |
| E-23 | Card inputs | same file :442-506 | Includes `providerId`, `providerName`, `authModality`, `authModalityText`, `sourceLabel`, `nativeState`, `siblingKeyHint`, and the unused `fallbackMark` (:476-477) |
| E-24 | `displayName()` | same file :535-537 | `providerName() \|\| providerId() \|\| 'Provider'`. Feeds the `aria-label` values at :308, :636-640 and :687-752 **for this caller**. Exception: "Check again" (:736) prefers `cliName()` when it is bound. The Providers page does not bind `cliName` (PAGE:536-582), so on this page the name is `${displayName()} CLI` for a non-native card, which contains the full name (R-16 AC2). CS-4 case 2 verifies R-16 AC2 on that action |
| E-25 | `subtitle()` precedence | same file :643-657 | `nativeState.credential` → `sourceLabel` → last connected / last failed → `authModalityLabel(authModality)`. This chain loses the sign-in method when a timestamp exists (K-13) |
| E-26 | Accessible name today | same file :631-641 | Starts with `${displayName()}: ` in every branch. `R-16 AC1` already holds |
| E-27 | `authModalityLabel('cli')` | `PROV/provider-connection-card.state.ts:315-335` (`'CLI subscription'` at :324) | The Claude subscription method source today |
| E-28 | `connectionInitials`, `connectionAvatarTone` | same file :345-359 | Kept for the D-04 fallback |
| E-29 | M-07 source | same file :559 | `statusText: 'Not available on this host'` exists only on native API states (S-32 is an API-only row) |
| E-30 | `credentialLabels(id)` | `libs/frontend/core/src/lib/services/connection-credential-labels.ts:113-124` | Non-null only for `antigravity-cli` (:71-74: badge `CLI`, cardSubtitle `CLI sign-in · Antigravity CLI`), `gemini-api` (:80-83), `openai-codex` (:90-93: badge `ChatGPT`, cardSubtitle `ChatGPT sign-in · plan`), `codex-api` (:100-103). **No entry for `claude-cli` or `anthropic`** |
| E-31 | Page card binding block | `PROV/providers-settings.component.ts:533-584` | One `@for` over `shownConnections()` with `track connection.id` (:534). Host `[attr.data-connection-id]` (:537). `providerName` = `labels?.name ?? connection.name` (:539). `sourceLabel` (:541-544). `authModalityText` (:545-548). About 45 bindings |
| E-32 | Page connection list | same file :1084-1097, :1394-1401 | `connections()` = `orderConnectionsByPair(settingsProviderConnections(...), activeId())`. `shownConnections()` filters by `${entry.name} ${entry.id}` |
| E-33 | Focus restore | same file :1614-1622 | Descendant query from the page root: `ptah-provider-connection-card[data-connection-id="${id}"] [data-testid="provider-card-details-trigger"]`. Works at any nesting depth |
| E-34 | Page imports | same file :191-208 | No `NgTemplateOutlet` today |
| E-35 | Deferred chunks inside the page | same file :234-236 (Main agent section), :719-721 (drawer), :776-778 (wizard) | All three are `@defer` |
| E-36 | The Providers page is itself deferred | `libs/frontend/chat/src/lib/settings/settings.component.html:71-76`; `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.ts:165-166` | Both hosts render `ptah-providers-settings` inside `@defer (on immediate)`. The comment at :71-73 says the Providers page and the agents routing are one chunk "so the eager route stays inside its bundle budget" |
| E-37 | Existing mark users | `PROV/main-agent-section.component.ts:7, :31, :81`; wizard import `PROV/provider-setup-wizard.component.ts:53` (uses at :347, :521); consumer import `PROV/provider-consumer-assignments.component.ts:27` (uses at :223-229); `libs/frontend/chat/src/lib/settings/ptah-ai/lane-row-identity.component.ts` | Import `ProviderMarkComponent` from `@ptah-extension/ui`. These callers pass their own selection or driver ids and are outside the AD-09 guarantee |
| E-38 | Wizard fallback rule | `PROV/provider-setup-wizard.component.ts:304-308` | `markFallbackFor`: `Terminal` for native auth or provider session, `Server` when `isLocal`, else `Bot`. File-local, not exported |
| E-39 | Registry flags | `libs/shared/src/lib/providers/entries/requesty-provider-entry.ts:32-38`; `sakana-provider-entry.ts:47-53` | Both `authType: 'apiKey'`, `isLocal: false`: the auth and local flags agree, so a flag-driven fallback gives both the same glyph. The full flag sets differ on `requiresProxy` (Requesty :37 `false`, Sakana :52 `true`), which no mark fallback reads |
| E-40 | Drawer header avatar | `PROV/connection-detail-drawer.component.ts:23-25`, `:81-82`, `:170`, `:293-295` | Span `data-testid="connection-drawer-avatar"` with initials. Input `connection: ProvidersConnection \| null` |
| E-41 | E2E card helper | `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-drawer.reach.ts:83-85`, `:114` | `card(page, name)` = `provider-connection-card` filtered by `hasText: name`. `openCardDrawer` uses it |
| E-42 | E2E users of full visible names | `.../settings/settings-providers.e2e.spec.ts:45, :47` (through `openCardDrawer`); `.../settings/settings-visual.e2e.spec.ts:58` (entry), `:1205-1209`, `:1238-1242`; `.../onboarding/onboarding-ready-visual.e2e.spec.ts:484-487` | See CS-8 |
| E-43 | Design-preview inventory | `apps/ptah-electron-e2e/src/design-preview/settings-providers-cards.shot.ts:89-90`, `:129-146` (untracked file in this worktree) | Already reads `[data-testid="card-mark"]` (:134). It reads marks only inside each `provider-connection-card` |
| E-44 | Project names | `libs/frontend/chat/project.json`, `libs/frontend/core/project.json`, `libs/frontend/ui/project.json`, `libs/frontend/webview-e2e-harness/project.json`, `apps/ptah-electron-e2e/project.json` | `@ptah-extension/chat`, `@ptah-extension/core`, `@ptah-extension/ui`, `@ptah-extension/webview-e2e-harness`, `ptah-electron-e2e` |
| E-45 | Angular version | `package.json:77` | `@angular/core ~22.2.7`. Signal inputs, `@let`, `@defer` and control flow are available |
| E-46 | Second "known provider" table | `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.spec.ts:365-369` | A provider id counts as known when it has a `PROVIDER_BRAND_SLUGS` row **or** a `PROVIDER_MARKS` row. This is the seam for a later glyph (AD-07) |
| E-47 | Native credential producers (round 2; replaces AS-7; re-resolved at `45c09c4a64`) | `STATE:363-364`, `:584-588`, `:655-664`, `:805`, `:806-816`, `:852-862`, `:898-907`, `:926-937`, `:940-947`, `:949-958` | **Gemini:** `GeminiApiKeyStatus` has four values (:363-364). `geminiStateKind` returns `disabled` for `!hostSupported`, then `key-unreadable`, `check-unavailable` and `needs-key` for the three non-saved values (:585-588). So the default branch of `geminiCredential` (:663-664) runs only with a saved key. **Codex:** the branch `!input.hostSupported` (state `host-unsupported`) passes the literal `'—'` as its credential (:805), and it is the only branch that does; `activating` passes the bare `API key {hint}` for a saved key, else `stored` (:814); the new `home-missing` branch passes `stored` as its credential (:859) and `'—'` as its **last check** (:860), see E-50; a missing key gives `home-signed-out` or `needs-key`, both with `looks['needs-key']` (:940-947); `INACTIVE_KEY` with `… · not active` covers saved `home-signed-out`, `home-other-account` and `key-inactive` (:949-958); `activation-failed` uses the `check-failed` look (:898-907); `api-active-unsaved` spreads `looks['needs-key']` and replaces its `statusText` (:929-934) |
| E-50 | PR #1798 changes this plan depends on (round 2, restarted) | `STATE:743-745`, `:852-862`; `CONFIRM:73-77`; `CKEY:69`, `:103-105`, `:161`, `:166-167`; `button-host.ts:47-60`, `:66-74`; `rpc-auth.types.ts:108`, `:117`; `LABELS:50`; `DRAWER:312`, `:330`; `CREDS:310` | **`home-missing` (N-1):** `isCodexHomeMissing` is true for `homeAccount: 'homeMissing'` or `reason: 'home-missing'` (STATE:743-745; both values exist in the shared type, `rpc-auth.types.ts:108`, `:117`). The branch runs after `not-installed` and before `home-unknown` (STATE:852). No saved key: state `needs-key` with `looks['needs-key']`; saved key: state `not-checked` with `{ ...looks['not-checked'], pickerReason: 'Check connection' }` (:855-858). Credential `stored` (:859), last check `'—'` (:860), `blockedMain` = `isDriver` (:861), and `usedByCount` keeps the input value (`nativeCard(input, …)` at :853, not the `usedByCount: 0` override of :942). `codexConnectionConfirmation` sends `homeMissing` down the store-only save path of `unknown` and returns `null` for activate (CONFIRM:76-77). **Term (N-2):** "No key saved" already replaced "No key stored" at `LABELS:50`, `DRAWER:312`, `DRAWER:330` and `CREDS:310`. **Codex key block (N-3):** Cancel renders only when `canCancel()` = `replacing() \|\| keyDraft().trim() \|\| keyVisible()` (CKEY:103-105, :166-167); `replacing` is `protected` (:161); the retry button binds `[busy]` (CKEY:69). `busy` sets `aria-disabled` and `aria-busy` and blocks the click (`button-host.ts:47-60`, `:66-74`). It does not set the native `disabled` attribute, so the busy retry stays a tab stop |
| E-48 | Effective Overview status (round 2) | `OVERVIEW:49`, `:93-111`, `:295-302`, `:321-332`; `DRAWER:107-111` | The drawer passes the raw `status()` and `lastCheck()` (DRAWER:107-111). The visible line is `nativeLine()?.statusText ?? statusView().label` (:332). `nativeLine` is `null` when `status()` is `check-failed` (:322), but the native credential row reads `nativeState()` (:196-200). A failed or deferred check record replaces the base "Needs API key" (:49) with "Check failed" or "Not verified" (:93-108). `credentialLabel` is `input.required<string>()` (:300) |
| E-49 | Native key-block controls for a missing key (round 2) | `CKEY:71-80`, `:97-98`, `:162-163`; `GKEY:66-82`, `:135` | With no saved key, both blocks open the key field by themselves (`editing`) with the action "Save key". The Codex save warning describes **future** billing ("OpenAI bills every request to the key's API account"). Neither block shows "Add key" |

### 2.2 Assumptions (not verified by this lane)

| # | Assumption | Check that settles it |
| --- | --- | --- |
| AS-1 | The agents routing chunk (lanes table, E-37) loads `ProviderMarkComponent` in the same deferred chunk as the Providers page | Read the CI renderer `build` stats, or `grep` the `agents-routing-settings.component.ts` import chain. It does not change the plan: the Providers page chunk is deferred in both hosts (E-36) |
| AS-2 | A sub-card inside a group at the minimum 27 rem track is narrower than 26 rem, so the existing container query moves its status under the provenance line | Design §6 (not in this lane's read list) and the Electron visual review at 1200, 800 and 560 px |
| AS-3 | The parity §7 spec line numbers (T-01..T-25) are current | The `implement` lane opens each spec before it edits it |
| AS-4 | `libs/frontend/webview-e2e-harness/tsconfig.lib.json` and an `apps/ptah-electron-e2e` tsconfig exist for focused type checks | `ls` the project folders before the check |
| AS-5 | No `DRAWERS` entry from index 4 in `settings-visual.e2e.spec.ts` names a paired connection | Read `DRAWERS` from :50. The shared helper fix in CS-8 covers both loops either way |
| AS-7 | **Resolved in round 2. Now a verified contract (E-47), not an assumption.** Gemini's default credential branch runs only with a saved key (`STATE:363-364`, `:584-588`, `:655-664`). The branch `!input.hostSupported` (`host-unsupported`) passes the literal `'—'` (`STATE:805`), which contract A1 maps to `{ key: 'hidden', hint: null, payer: false }` (M-07). A1 keys this mapping on the producing branch, not on the literal | No check left. CS-7b-STATE pins both facts in STATE.spec (C14 and G1 to G13, §7.5 "A1 test migration") |
| AS-8 | **Tightened in round 2.** The raw status kind alone is not enough (verified, E-48): CS-7a-2 decides from the **effective** status after the overrides. The remaining assumption: on the Overview tab, the status line (`OVERVIEW:332`) is the only element that can state an absent key. The billing line (:220-224), the sibling link and the sibling key hint (`DRAWER:103-106`) do not state it | **Owner: CS-7a-2**, before its edit: read the whole Overview template and the drawer Overview slot. Test both outcomes (contract B2, case "effective status") |

---

## 3. Architecture decisions

### Conflict register

| # | Conflict | Evidence | This plan follows | Why |
| --- | --- | --- | --- | --- |
| C-1 | Fallback for ids without art: initials (requirements) or a lucide glyph (design) | `task-description.md:692` D-04 ("keeps today's initials avatar"; "a generic icon gives no identity"); `R-10 AC1` points to D-04; parity A-16 removal row points to D-04. Design §4.1 and L-10 choose `Bot`/`Server` and cite D-04 for it | **Requirements (D-04). Ruled by the orchestrator** | AD-07, "Design corrections" DC-1 |
| C-2 | Single-card provenance beside a "CLI" badge: keep "CLI sign-in" (requirements) or drop it (design) | `R-14 AC5` ("equals its badge text"); `task-description.md:254` ("A fallback that adds a fact ('CLI sign-in' after the badge 'CLI') stays"). Design §8.1 drops it for GitHub Copilot, Kimi Code, Synthetic Lane | **Requirements (exact equality). Ruled by the orchestrator** | AD-08, "Design corrections" DC-2 |
| C-3 | Order inside a pair: active member first (parity A-05) or fixed API first (Q-06) | Parity A-05 "Sub-card order in a group = today's order in a pair"; `R-06 AC6` allows a fixed order when the design states the reason and the keyboard effect; design §10 does both; Gate 1.7 approved it | **Q-06** | The requirement anticipated this change. No open conflict |
| C-4 | Card style block: design §12.2 says it shrinks; design §3.5 keeps the lead column on single cards | Single cards keep a mark or the initials tile in the same column (§3.5, DC-1), so the column rules stay | Keep the rules, add one rule | Net change ≤ +0.3 KB, not zero (CS-4, DC-3) |
| C-5 | **Not a design conflict (corrected in revision round 1).** Design §12.3 (`design-spec.md:829,834,836`) says only that build steps 1 and 5 are disjoint **from each other**, which is true: step 1 creates only the group component and its spec. The design never says that step 5 is disjoint from steps 2-4 | Step 5 (wording) also edits the card, the state file, the page and the drawer, which steps 2-4 edit. That is a scheduling fact, not a design error | Split the wording work into CS-7a (files no structural unit edits) and CS-7b (one sub-step per shared file pair) | Section 7.3. File independence does not mean that the checks pass independently (section 7.3, "Verification staging") |

### Design corrections

Gate 1.7 closed with `design-spec.md` in the state below. This plan overrides these points on
purpose. Each correction rests on an approved requirement or a user answer, which outranks a
lane-proposed design constraint. The orchestrator ruled on DC-1 and DC-2 (parent message
`aa957298`, 2026-12-13).

| # | Design section | What the design says | Overriding authority | Evidence | Plan |
| --- | --- | --- | --- | --- | --- |
| DC-1 | §4.1 rows "Sakana", "Requesty", "Custom entries"; §8.2; §9 A-16 ("not initials"); L-10 | An id without art shows a lucide glyph: `Bot` for Sakana, `Server` for Requesty, route kind for custom entries | D-04 (`task-description.md:692`); `R-10 AC1`; the user's Q-07 answer bounds the approved removal to "where vendored art exists" (`decisions.md:154`); the Q-02 **evidence decision** (ladder step 1, not a user answer) is to "**keep** the non-brand fallback" (`decisions.md:149`) | Today's non-brand fallback is the initials tile (`context.md:102-105`: `hasSvg: false` on all eight cards). Sakana and Requesty have the same registry flags (E-39), so `Server` for Requesty needs an id branch or a new ui-lib row. The design cited D-04 for the opposite of what D-04 says | AD-07: initials for an id with no `PROVIDER_BRAND_SLUGS` row. Replacing them would be a removal that the user did not approve |
| DC-2 | §8.1 "An identical fallback is suppressed (AC5)" | GitHub Copilot, Kimi Code and Synthetic Lane drop "CLI sign-in" beside a "CLI" badge | `R-14 AC5` ("when that text equals its badge text"); `task-description.md:254` ("A fallback that adds a fact ('CLI sign-in' after the badge 'CLI') stays") | The requirement gives this exact example and keeps the text | AD-08: drop only on exact equality. Dropping "CLI sign-in" would be a second unapproved removal |
| DC-3 | §12.2 "`ProviderConnectionCardComponent`'s own `styles` block *shrinks*" | Removing the avatar column removes the grid rules at `CARD:136-149` | Design §3.5 (single cards keep a lead mark), and DC-1 (single cards without art keep the initials tile) | Single cards still have a lead column, so its rules stay | CS-4 and §6.1: the block grows by one rule, ≤ +0.3 KB. It does not shrink, and the change is not zero |
| DC-4 | **Withdrawn in revision round 1 (Gate 2 rejected it).** §12.3 "Steps 1 and 5 are file-disjoint" | Step 1 and step 5 share no file | — | The claim is true. `design-spec.md:829,834,836` compares step 1 with step 5 only. Round 0 of this plan misread it as a claim about steps 2-4 (`implementation-plan-review.md:87,135`) | **No design correction.** The CS-7a / CS-7b split stays, because steps 2-4 and the wording work really edit the same four file pairs (§7.3). The reason is the shared files, not a design error |

### AD-01 — The vendor group is a presentational, non-interactive component

- **Requirement:** R-01, R-02, R-17 AC2, R-21 AC3, R-22 AC2, N-13.
- **Approach:** A new standalone component `ptah-provider-vendor-group` with two required inputs
  (`vendorLabel`, `markProviderId`) and content projection for the sub-cards. It wraps a
  `ptah-surface-card` with none of `interactive`, `clickable` or `selectable`. It injects nothing,
  owns no state, and has no outputs.
- **Evidence:** E-12, E-13 (no activator, inert click delegate). E-06 (mark is `aria-hidden`).
- **Alternative:** Render the group markup inline in the page template. Rejected: the page
  template is already about 700 lines, and a separate unit gives the group its own spec for the
  "no tab stop" and accessible-name rules.
- **Effect on existing code:** None outside the new file. The page imports it.
- **Failure behavior:** With an empty `vendorLabel` the group has an empty accessible name.
  The page never passes one (AD-10 falls back to a single card instead).

### AD-02 — Grouping is a pure function in `connection-pairs.ts`, applied after the filter

- **Requirement:** R-01, R-04, R-06 AC2-AC5, A-06, A-33, D-06.
- **Approach:** `groupConnectionsByPair(ordered)` turns the ordered, filtered list into grid items:
  one `group` item for each pair with at least one present member, at the position of its first
  member, and one `single` item for every other connection. The page computes
  `connectionGridItems = computed(() => groupConnectionsByPair(this.shownConnections()))`.
- **Evidence:** E-03 (pairs are adjacent after ordering), E-32 (filter runs on the flat list).
- **Alternative:** Group in the state service. Rejected: A-02 keeps the state service untouched.
- **Effect:** The filter rule stays the same (full name and id). A group whose members all fail
  the filter has no item (A-33). A group with one match keeps its header (D-06). An absent
  partner is not invented (A-06).
- **Group mark lookup (Gate 2 AD-09 condition):** `groupConnectionsByPair` resolves each group
  through its original `CONNECTION_PAIRS` tuple (`PAIRS:10-14`) and calls
  `pairMarkProviderId(tuple[0])` with the **API id as the lookup key**, also when the filter hides
  the API member. It never derives the mark from the first visible member id. CS-2 case 5 tests
  a group filtered to its subscription member only.
- **Failure behavior:** If `pairedConnectionLabels(id)` returns `null` for a paired id (only if
  `CONNECTION_DISPLAY_NAMES` loses an entry), that connection renders as a single card with its
  full name. The function never drops a connection. **This fallback is a defect state, not a
  conforming layout:** such a card bypasses the sub-card form and AD-06. All six names parse
  today (E-05). CS-2 case 6 makes table completeness a tested invariant, so the fallback can only
  run after a failing test.

### AD-03 — Fixed API-then-Subscription order inside a group (Q-06)

- **Requirement:** R-06 AC6 as changed by Q-06. F-01 keyboard order.
- **Approach:** In `orderConnectionsByPair`, replace the inner `flatMap(group => group.sort(…))`
  (`connection-pairs.ts:40-45`) with `.flat()`. Keep the group-level comparator (:36-39), so the
  group with the active connection still leads. Member order comes from `CONNECTION_PAIRS`
  (:31), which is API first.
- **Evidence:** E-01, E-03. Design §10 states the keyboard effect.
- **Alternative:** Keep the active-leads comparator (parity A-05 as written). Rejected by Gate 1.7.
- **Effect:** `PAIRS.spec:43` and `:58` assert the active-first order and change to API first.
  `PAIRS.spec:93` tests non-mutation and stays unchanged. `PAGE.spec:2136-2141` (`R-06 AC1`)
  stays unchanged. **`PAGE.spec:2146-2150` changes** to
  `['gemini-api', 'antigravity-cli', 'first']`. The filter case at `PAGE.spec:2153` stays.
- **Failure behavior:** None at run time. The order is deterministic for every active id.
- **Rollback:** Restore the inner comparator. No layout change.

### AD-04 — One card binding block, rendered through `NgTemplateOutlet`

- **Requirement:** R-01 AC3, R-04, A-30, and maintainability of about 45 bindings (E-31).
- **Approach:** Move the existing `<ptah-provider-connection-card …>` block into one
  `<ng-template #connectionCard let-slot>` at the end of the Connections section. Both the group
  branch and the single branch render it with `ngTemplateOutlet`. The context is
  `{ $implicit: CardSlot }` where `CardSlot = { connection: ProvidersConnection; subCardLabel: string | null }`.
  The template's first line is `@let entry = cardSlot(slot);`. `cardSlot` is a typed identity
  method on the page. It gives the template body typed property access.
- **Producer typing (revision round 1).** An unguarded `let-slot` does not tie the two outlet
  context literals to `CardSlot`: the identity accepts any incoming value, so a misspelled field
  in an inline context literal compiles. So neither branch writes a context literal. A typed page
  function `cardSlotContext(connection: ProvidersConnection, subCardLabel: string | null): { $implicit: CardSlot }`
  builds every context. The page calls it inside the `connectionGridItems` computed (CS-5), so
  each view item carries a ready `context` with a stable identity between change-detection runs.
  Both outlets bind `context: member.context` or `context: item.context`.
- **What is and is not static.** The producer is typed by its return type. The body is typed by
  `cardSlot`. The link between the two is **not** statically checked, because the plan adds no
  `ngTemplateContextGuard` directive. CS-5 cases 10 and 11 cover that link at run time: both
  branches render, forward all 12 outputs and restore focus. The coordinator's
  `typecheck-templates` run (§7.6) stays mandatory.
- **Evidence:** E-31, E-34. Re-projection works because the `ng-container` anchor sits inside the
  `ptah-provider-vendor-group` content.
- **Alternative:** Write the card block twice, once in each branch. Rejected: two copies of about
  45 bindings and **12 outputs** (`PAGE:554`, `:571-581`) drift. A missed output on one copy
  breaks a repair action on only paired or only single cards.
- **Effect:** The host element and its attributes are the same element as today (A-30).
- **Failure behavior:** A misspelled field in the producer fails at compile time, because
  `cardSlotContext` has a declared return type. A wrong field read in the body fails at compile
  time because of `cardSlot`.

### AD-05 — The card gets one input that switches it to sub-card form

- **Requirement:** R-03, A-15, A-16, A-20, R-14 AC4, R-16, D-10.
- **Approach:** Add `subCardLabel = input<string | null>(null)` to `ProviderConnectionCardComponent`.
  When it is set: the name line shows it; no lead mark and no initials render; the modality badge
  does not render; the modality fallback leaves `subtitle()`; the surface card takes
  `variant="inset"` and `border="faint"`; the trigger takes the inset radius. `displayName()`
  keeps feeding every `aria-label`, `title`, tooltip and the scope row `fieldName`.
- **Evidence:** E-17..E-26. Design §12.1 names the input `displayLabel` "or equivalent". This plan
  uses `subCardLabel` because the input changes more than the label: it selects the sub-card form.
- **Alternative:** Derive the form from `isPairedConnection(providerId)` inside the card. Rejected:
  the card would change form whether or not the page put it in a group.
- **Effect:** Single cards are unchanged apart from the mark (AD-07) and wording (CS-7).
- **Failure behavior:** If the page omits `subCardLabel` for a paired id, the card renders as a
  full single card with its full name and badge. No fact is lost.

### AD-06 — The sign-in method is its own element on a paired Subscription sub-card (R-14 AC6)

- **Requirement:** R-14 AC6 (hard), M-07, M-12, M-13, K-13, A-17, L-11.
- **Approach:**
  1. Add `PAIRED_SIGN_IN_METHODS` to `provider-connection-card.state.ts`:
     `{ 'claude-cli': 'CLI sign-in', 'antigravity-cli': 'CLI sign-in', 'openai-codex': 'ChatGPT sign-in' }`,
     and `pairedSignInMethod(id): string | null`.
  2. In the card, `signInMethod = computed(() => subCardLabel() === null ? null : pairedSignInMethod(providerId()))`.
  3. **Placement (revised in round 1).** Render the method in a span
     `data-testid="card-sign-in-method"` as the **first inline child of the box that holds the
     provenance in each branch** of the exhaustive `@if (shownUsedByCount() !== null) … @else`
     (`CARD:240-264`): inside `used-by-segment` before the `provenanceSubtitle` outlet (:246), and
     inside one `block min-w-0 truncate` line wrapper in the `@else` branch (:263). The span is
     outside `provenanceSubtitle` and its `@if (subtitle(); as text)` (:231), and outside every
     status or native-state branch. The `@if/@else` pair is exhaustive, so every state renders
     the method exactly once. No status, native state, timestamp or "Used by" condition removes it.
  4. **Separator.** The ` · ` separator after the method renders only when a later segment renders
     in the same box: a `subtitle()` value, or "Used by" in the count branch. It sits in the same
     box as the text that follows it, so wrapping or an absent subtitle cannot strand it outside
     the clamped `used-by-segment` (`CARD:242`, `line-clamp-2`).
  5. In sub-card form, `subtitle()` skips `sourceLabel` when it equals `signInMethod()`, and skips
     the modality fallback. The next source (last connected, last failed) follows the method:
     `{method} · {time or source} · Used by {n}: {names}`.
  6. **Hover title (revised in round 1, Gate 2 finding 4).** Today `triggerTitle` (`CARD:659-669`)
     joins `cardTitle()`, `subtitle()` and the overflow-only "Used for" line. AD-06 takes the
     method out of `subtitle()`, so an untimestamped CLI connection would lose its method on
     hover (parity A-28 keeps provenance on hover). New computed
     `provenanceTitle = [signInMethod(), subtitle()].filter(Boolean).join(' · ')`, or `null` when
     both are empty. `triggerTitle` uses `provenanceTitle()` in place of `subtitle()`. The method
     shows once. The "Used for: …" line stays overflow-only (`usageOverflows()`, :663). In single
     form `signInMethod()` is `null`, so the single-card title is unchanged. Tests: CS-4 case 7.
- **Evidence:** E-25 (today's chain drops the method when a timestamp exists), E-27 and E-30
  (three different sources today), E-29 (no generic M-07 path exists for a subscription today, so
  the rule must not depend on one). Task §4.2 A4 (`task-description.md:245-246`) sets the
  `LABELS` card subtitles of `antigravity-cli` and `openai-codex` to the method alone.
- **Alternative:** Keep the method inside `subtitle()` and change the precedence. Rejected: the
  method then stays one branch of a fallback chain, which is the incidental form Gate 1.7 rejected.
- **Effect:** The table is keyed by id, like `LABELS` and `CONNECTION_PAIRS`. A spec asserts that
  its keys are exactly the subscription members of `CONNECTION_PAIRS`, and that each value equals
  the post-sweep `credentialLabels(id).cardSubtitle` or `authModalityLabel('cli')`, so drift fails a test.
- **Failure behavior:** An unknown subscription id yields `null`, so the line shows the existing
  provenance. The method can be absent only for an id outside the table.

### AD-07 — Mark resolution, and initials for ids without art (conflict C-1)

- **Requirement:** R-08 AC1-AC7, R-10 AC1-AC2, R-11 AC1-AC2, D-03, D-04, Q-07.
- **Approach:**
  1. `pairMarkProviderId(id)` in `connection-pairs.ts` returns the group mark id for any member
     id (`anthropic`, `antigravity-cli`, `openai-codex`), else `null`. It finds the member's
     `CONNECTION_PAIRS` tuple and reads an explicit table keyed by the tuple's **API id**
     (`tuple[0]`), never by a visible member id (AD-02, AD-09).
  2. `connectionMarkProviderId(id, isCustom)` in `provider-connection-card.state.ts` returns
     `null` when `isCustom` is `true`. Otherwise it computes `const markId = pairMarkProviderId(id) ?? id`
     and returns `markId` when **`Object.hasOwn(PROVIDER_BRAND_SLUGS, markId)`**, else `null`.
     No id list exists anywhere in the card or the drawer.
  3. **Why the custom flag (revision round 1).** `Object.hasOwn` detects art by id. It does not
     prove that the connection owns that brand. The slug table holds aliases such as `claude`,
     `codex` and `openai` (`brand-slugs.ts:78,81,101`). A custom id only has to match
     `CUSTOM_PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/` (`libs/shared/src/lib/providers/provider-registry.ts:334`)
     and must not be a built-in id (`isBuiltInProviderId`, :344-348, checked by
     `custom-provider-store.ts:265`). The built-in entry ids in `libs/shared/src/lib/providers/entries/`
     do not include these aliases, so a custom entry named `openai` can exist. The page already
     knows `connection.custom` (`PAGE:547`). The card gets `isCustom = input(false)`, bound to
     `connection.custom === true`. The drawer reads `connection()?.custom === true`. A custom entry
     always shows initials. CS-3 case 3 and CS-4 case 4 test the `openai` collision.
  4. **Inherited-property guard.** Every new record lookup (`pairMarkProviderId`,
     `pairedSignInMethod`, the slug check) uses `Object.hasOwn(table, id) ? table[id] : null`.
     A plain index read of `'constructor'` or `'toString'` returns a function, not `undefined`.
     CS-2 case 3 and CS-3 case 1 test `'constructor'`, `'toString'` and `'__proto__'`.
  5. Group header: `markProviderId` from the group item (always has art).
  6. Single card: `@if (markId(); as id)` renders `ptah-provider-mark` (`data-testid="card-mark"`)
     with `[providerId]="id"`, `@else` today's initials span (`data-testid="card-avatar"`). The
     `as id` alias narrows `string | null` to `string` for the mark input
     (`provider-mark.component.ts:103`). A second call to the nullable signal does not narrow
     under strict templates.
  7. Drawer header: the same rule, the same function and the same `@if (markId(); as id)` form.
     `claude-cli` shows `anthropic`.
- **Evidence:** E-04, E-07, E-08, E-10 (slug row ⇔ art, tested), E-38, E-39.
  D-04 (`task-description.md:692`) chooses initials and rejects the generic icon. Design L-10
  chooses `Bot`/`Server`. E-39 shows that Requesty and Sakana have the same flags, so `Server`
  for Requesty needs an id branch (forbidden by `provider-mark.component.ts:55-56`) or a new
  `PROVIDER_MARKS` row in the ui lib. The Gate 1.7 precedent (`decisions.md:91-94`) is that a
  design that mistranslates an approved requirement moves, and the requirement stays.
- **Alternative 1 (L-10):** Always render `ptah-provider-mark` with a fallback glyph, using the
  existing unused `fallbackMark` input (E-23). **Stripped by the orchestrator ruling** (DC-1): it
  would remove the initials from ids that the Q-07 approval does not cover.
- **Seam for a later task:** `brand-slugs.spec.ts:366-369` already accepts a `PROVIDER_MARKS` row
  as a second way for a provider id to be "known" (`Object.hasOwn(PROVIDER_BRAND_SLUGS, id) || Object.hasOwn(PROVIDER_MARKS, id)`).
  A later task that wants a glyph for Requesty adds a `PROVIDER_MARKS` row, and widens the
  condition in `connectionMarkProviderId` to the same two-table test. That task needs its own
  user approval, because it replaces the initials.
- **Alternative 2:** Use `toCatalogueProviderId` (E-04) as the mark resolver. It returns the same
  six values today. Rejected: it encodes catalogue sharing, not brand identity, so a catalogue
  change would repaint marks.
- **Effect:** `PROVIDER_BRAND_SLUGS` gets no new row (AD-09). The global `claude-cli`→`claude`
  mapping stays for other surfaces (R-08 AC6).
- **Failure behavior:** An id with no slug row shows initials on the card and in the drawer, the
  same in both places (R-11 AC2). No borrowed vendor art (R-10 AC2).

### AD-08 — Single-card provenance drops the modality fallback only on exact equality (conflict C-2)

- **Requirement:** R-14 AC5, task §4.2 A4 last row.
- **Approach (corrected in round 1):** In single form, `subtitle()` skips the **final**
  `authModalityLabel(...)` fallback only when its text is **literally equal** (`===`, no trimming,
  no case folding) to the final displayed badge `modalityLabel()` (`CARD:539-541`). The rule
  applies to the final fallback only: `sourceLabel` and the time sources are distinct facts and
  are never compared with the badge. "API key" beside "API key" and "OAuth" beside "OAuth" drop.
  "CLI sign-in" beside "CLI" stays (`decisions.md:21`, DC-2). Round 0 added trimming and case
  folding. That widened the approved rule and is withdrawn.
- **Values that reach the comparison.** `authModalityLabel` returns the raw modality for an
  unknown value (`STATE:332-333`), and a custom card's badge is `'Custom'` (`PAGE:547`). So a
  custom modality `'custom'` reaches the comparison with the badge `'Custom'`. Under literal
  equality it stays. CS-4 case 5 tests this case and a whitespace variant.
- **Evidence:** `R-14 AC5` and `task-description.md:254` give the "CLI sign-in" example
  explicitly. Design §8.1 contradicts it. This is a **design error** (DC-2), not a lane choice.
  The orchestrator ruled for exact equality.
- **Alternative:** Design §8.1 prefix rule. Rejected: it removes a fact that the requirement
  keeps, which would be an unapproved removal.
- **Effect:** GitHub Copilot, Kimi Code and similar CLI single cards read
  "CLI sign-in · Used by 0" with a "CLI" badge.
- **Failure behavior:** None. A mismatch keeps the text, so no fact is lost.

### AD-09 — No new `PROVIDER_BRAND_SLUGS` rows

- **Requirement:** R-08 AC4, AC6, R-09 AC1, design L-9, blast radius item 1.
- **Approach:** Every mark on this surface resolves through ids that already have rows: the group
  header and both member drawers use `anthropic`, `antigravity-cli` or `openai-codex` (AD-07).
  `codex-api` and `gemini-api` never pass their own id to a mark.
- **Condition (added by Gate 2, `implementation-plan-review.md:137`):** the group item, and either
  member's drawer, resolve through the member's original `CONNECTION_PAIRS` tuple with the **API
  id as the lookup key**, also when the filter hides the API member. They never use the group's
  first visible id. A group filtered to `claude-cli` alone still shows `anthropic`; a group
  filtered to `gemini-api` alone still shows `antigravity-cli` (CS-2 case 5, CS-5 case 7).
- **Scope of the guarantee:** the new paths of this task only (group header, single card,
  drawer header). Existing E-37 users pass their own ids and are outside it.
- **Evidence:** E-08, E-10, `context.md:128-134`.
- **Statement:** **This plan needs no `codex-api` and no `gemini-api` row.** So
  `brand-slugs.spec.ts` does not change, and the seven Command Center "known provider" checks
  (`command-center-projection.source.ts:21`, `command-center-start.component.ts:254`,
  `command-node-detail.component.ts:153`, `command-overlay.component.ts:431`,
  `command-rail-header.component.ts:354`, `command-work-list.component.ts:233`,
  `scene/sprite-cache.ts:62`) need no review in this task.
- **Alternative:** Add the two rows (design O-2). Rejected: it changes Command Center behavior for
  no user-visible gain on this surface.
- **Failure behavior:** Not applicable.

### AD-10 — Header and sub-card labels come from `CONNECTION_DISPLAY_NAMES`

- **Requirement:** R-02 AC1, AC3, R-03 AC1, AC2, R-05 AC1, task §6.1 rules.
- **Approach:** `pairedConnectionLabels(id)` parses `connectionDisplayName(id)`: the vendor is the
  text before ` (`, the modality is the text in the parentheses with a capital first letter.
  "Claude (API)" gives `{ vendor: 'Claude', modality: 'API' }`. "Codex (subscription)" gives
  `{ vendor: 'Codex', modality: 'Subscription' }`.
- **Evidence:** E-05. Task §6.1 states this exact rule.
- **Alternative:** Hard-code "Claude", "Antigravity", "Codex". Rejected: a second source of the
  vendor words that can drift from `CONNECTION_DISPLAY_NAMES`.
- **Failure behavior:** A name without the `"{Vendor} ({modality})"` form returns `null`, and AD-02
  renders that connection as a single card. That card is **non-conforming** (it bypasses the
  sub-card form and AD-06). CS-2 case 6 fails first, so the fallback is a defect guard, not a
  supported layout.

### AD-11 — Group accessible name: `role="group"` and `aria-labelledby` to a unique id

- **Requirement:** R-22 AC2, D-B, F-14.
- **Approach:** The component host carries `role="group"`, `[attr.aria-labelledby]`, and
  `data-testid="provider-vendor-group"`. The header `<p>` carries the id. The id comes from a
  module-level counter (`provider-vendor-group-name-{n}`), so two mounted pages cannot collide.
- **Evidence:** Design §5.3 gives the form `provider-group-{vendor}-name`. The plan keeps the
  mechanism and makes the id unique. The accessible name is the vendor word either way.
- **Alternative:** `aria-label` = `vendorLabel`. Rejected: D-B chose `aria-labelledby`, and the
  visible text then is the single source.
- **Failure behavior:** Tests assert that `aria-labelledby` resolves to the header text, not a fixed id string.

### AD-12 — E2E selectors move from visible text to the trigger's accessible name

- **Requirement:** Blast radius item 2, D-10, R-16 AC1, parity T-19.
- **Approach:** Change the shared helper `card(page, name)` (`settings-drawer.reach.ts:84-85`) to
  find the `provider-connection-card` that **has** a `provider-card-details-trigger` whose
  accessible name starts with `${name}: `. Use the same locator in the three inline sites.
- **Evidence:** E-26 (the prefix exists today), E-41, E-42.
- **Alternative:** Select by `data-connection-id`. Rejected for the shared helper: its callers pass
  display names, including custom entries (`sovereigneg`). Accepted where a test already knows the id.
- **Failure behavior:** The new locator works for paired and single cards alike, so no selector
  depends on whether the card is in a group.

### AD-13 — The sub-card stack is a one-column grid

- **Requirement:** Design §3.2 rhythm, budget §12.2.
- **Approach:** The group body is `grid grid-cols-1 gap-ptah-inline` (header row, then the
  projected sub-cards).
- **Evidence:** E-16: the card host has `self-start`. In a flex column, `align-self: flex-start`
  shrinks the item to its content width. In a grid, `align-self` acts on the block axis only, and
  `grid-cols-1` (`minmax(0, 1fr)`) gives each sub-card the full width with `min-width: 0`.
- **Alternative:** `flex flex-col` plus a host override. Rejected: it needs new CSS.
- **Failure behavior:** Not applicable.

---

## 4. Component specifications

### CS-1 — `ProviderVendorGroupComponent` (CREATE)

- **Path:** `libs/frontend/chat/src/lib/settings/providers/provider-vendor-group.component.ts`
- **Spec path:** `libs/frontend/chat/src/lib/settings/providers/provider-vendor-group.component.spec.ts` (CREATE)
- **Single responsibility:** Draw one vendor group frame: a non-interactive card, a header with
  the vendor mark and the vendor word, and the projected sub-cards.
- **Selector:** `ptah-provider-vendor-group`. Standalone, `ChangeDetectionStrategy.OnPush`.
- **Inputs:** `vendorLabel = input.required<string>()`, `markProviderId = input.required<string>()`.
- **Outputs:** none. **Injection:** none.
- **Host:** `class: 'block min-w-0 self-start'`, `role: 'group'`,
  `'[attr.aria-labelledby]': 'nameId'`, `'data-testid': 'provider-vendor-group'`.
- **Template contract:**
  - `ptah-surface-card` with `variant="card"`, `density="compact"`, `tone="neutral"`,
    `[spine]="false"`. No `interactive`, `clickable`, `selectable`.
  - Body: `div.grid.grid-cols-1.gap-ptah-inline` (AD-13) holding:
    - header `div` `data-testid="provider-vendor-group-header"`, classes
      `flex min-h-[40px] items-center gap-ptah-inline`, with
      `<ptah-provider-mark size="md" [providerId]="markProviderId()" />` and
      `<p [id]="nameId" class="break-words text-sm font-semibold leading-snug text-base-content" data-testid="provider-vendor-group-name">{{ vendorLabel() }}</p>`;
    - `<ng-content />` for the sub-cards.
- **Styles:** none (`styles` absent). 0 bytes against `anyComponentStyle`.
- **Dependencies (outward only):** `SurfaceCardComponent`, `ProviderMarkComponent` from
  `@ptah-extension/ui`. Nothing depends on it except the page.
- **Callers:** `providers-settings.component.ts` (CS-5).
- **Validation and failure:** Required inputs fail at compile time when missing. No run-time branch.
- **Quality constraints:** No `tabindex`, no button, no link, no `(click)` in the header. No
  status, chip or count in the header (D-13, L-4). The header text never contains "(API)" or
  "(subscription)" (the page passes the vendor word only).
- **Verification seam (spec cases):**
  1. The header text equals `vendorLabel`.
  2. The `ptah-provider-mark` instance has `providerId()` equal to `markProviderId` and `size()` `md`.
  3. The host has `role="group"`, and the element named by `aria-labelledby` has the vendor text.
  4. No `[data-testid="surface-card-activator"]`, no `[data-testid="surface-card-spine"]`, and no
     focusable element in the header.
  5. Two projected children render in order inside the group.
  6. Two instances have different `aria-labelledby` ids.

### CS-2 — Pair helpers in `connection-pairs.ts` (MODIFY)

- **Path:** `libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts`
- **Spec path:** `libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts` (MODIFY)
- **Single responsibility:** The pairing rules of the Providers grid: which ids pair, their order,
  their group form and their group mark id.
- **Kept contracts:** `CONNECTION_PAIRS` (unchanged value, parity T-11), `isPairedConnection`
  (unchanged, also used by `provider-connection-options.ts:2,18`).
- **Changed contract:** `orderConnectionsByPair(list, activeId)` — remove the inner sort
  (:40-45). Update its doc comment: "The group with the active connection leads. Inside a group
  the order is API, then Subscription (design Q-06)."
- **New contracts:**
  - `pairMarkProviderId(id: string): string | null` (AD-07). Table keyed by the API id:
    `anthropic`→`anthropic`, `gemini-api`→`antigravity-cli`, `codex-api`→`openai-codex`.
  - `interface PairedConnectionLabels { readonly vendor: string; readonly modality: string }` and
    `pairedConnectionLabels(id: string): PairedConnectionLabels | null` (AD-10). Uses
    `connectionDisplayName` from `@ptah-extension/shared`.
  - `type ConnectionGridItem<T>`:
    `{ kind: 'group'; key: string; vendorLabel: string; markProviderId: string; members: readonly { connection: T; label: string }[] }`
    or `{ kind: 'single'; key: string; connection: T }`. Keys: `group:{apiId}` and `single:{id}`
    (no collision with a custom id).
  - `groupConnectionsByPair<T extends { readonly id: string }>(ordered: readonly T[]): ConnectionGridItem<T>[]` (AD-02).
- **Dependencies:** `@ptah-extension/shared` only (as today). No Angular import.
- **Callers:** the page (CS-5), the card state file (CS-3), the drawer through CS-3.
- **Failure behavior:** AD-02 and AD-10 fallbacks. No exception paths.
- **Verification seam (spec cases):**
  1. `CONNECTION_PAIRS` unchanged (existing :23).
  2. Q-06: with `activeId` = each subscription id, the member order inside its pair is API first,
     and that pair leads. Update the order cases at :43 and :58. The non-mutation case at :93
     stays unchanged (AD-03).
  3. `pairMarkProviderId` for all six ids, `null` for `openrouter`, and `null` for the inherited
     names `'constructor'`, `'toString'` and `'__proto__'` (AD-07 step 4).
  4. `pairedConnectionLabels` for all six ids, and `null` for `z-ai`.
  5. `groupConnectionsByPair`: full six-id list gives three groups in pair order; a list with one
     member of a pair gives a group with one member; a list with no member gives no group; single
     ids keep their input order and position; keys are unique. **A list that holds only
     `claude-cli`, only `antigravity-cli` or only `openai-codex` gives a group whose
     `markProviderId` is `anthropic`, `antigravity-cli` or `openai-codex`** (API-id lookup, AD-09).
  6. **Table completeness invariant (round 1, Gate 2 finding 9).** For every id in
     `CONNECTION_PAIRS.flat()`: `pairedConnectionLabels(id)` is not `null`; `pairMarkProviderId(id)`
     is not `null` and has an own `PROVIDER_BRAND_SLUGS` row. For every subscription member,
     `pairedSignInMethod(id)` is not `null` (the CS-3 half of this invariant is CS-3 case 1).
     A failing case flags a defect. No document describes the AD-02 single-card fallback as a
     conforming paired layout.

### CS-3 — Card state additions in `provider-connection-card.state.ts` (MODIFY)

- **Path:** `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts`
- **Spec path:** `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts` (MODIFY)
- **Single responsibility:** Unchanged: card and drawer state, labels and presentation rules.
- **New contracts:**
  - `PAIRED_SIGN_IN_METHODS: Readonly<Record<string, string>>` and
    `pairedSignInMethod(id: string): string | null` (AD-06).
  - `connectionMarkProviderId(id: string, isCustom: boolean): string | null` (AD-07). Imports
    `pairMarkProviderId` from `./connection-pairs` and `PROVIDER_BRAND_SLUGS` from
    `@ptah-extension/ui` (eager-safe barrel, E-09).
- **Folded wording edit (round 1, verification staging §7.3):** CS-3 changes
  `authModalityLabel('cli')` from "CLI subscription" to "CLI sign-in" (`STATE:324`, row P8),
  because its own case 2 and the CS-4 cases need that string. Every other wording edit in this
  file belongs to CS-7b-STATE.
- **Kept contracts:** `connectionInitials`, `connectionAvatarTone` (D-04 fallback, E-28) and the
  avatar test at `STATE:345-359` (`decisions.md:33-36`).
- **Dependencies:** `./connection-pairs`, `@ptah-extension/ui` (slug table only),
  `@ptah-extension/shared`. No cycle: `connection-pairs.ts` does not import this file.
- **Failure behavior:** Both functions return `null` for unknown ids.
- **Verification seam:**
  1. `PAIRED_SIGN_IN_METHODS` keys equal the second element of each `CONNECTION_PAIRS` tuple, and
     `pairedSignInMethod` returns `null` for `'constructor'`, `'toString'` and `'__proto__'`.
  2. Each value equals `credentialLabels(id)?.cardSubtitle` for `antigravity-cli` and
     `openai-codex`, and `authModalityLabel('cli')` for `claude-cli`. **Staged:** this case needs
     the CS-7a-1 `LABELS:74,93` edits and the folded `STATE:324` edit. CS-3 starts after CS-7a-1
     (§7.3), so the case passes at the end of CS-3.
  3. `connectionMarkProviderId`: `claude-cli`→`anthropic`, `codex-api`→`openai-codex`,
     `gemini-api`→`antigravity-cli`, `kimi-cli`→`kimi-cli`, `sakana`→`null`, `requesty`→`null`,
     `('sovereigneg', true)`→`null`, and the collision case `('openai', true)`→`null` while
     `('openai', false)`→`openai`.

### CS-4 — `ProviderConnectionCardComponent` changes (MODIFY)

- **Path:** `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts`
- **Spec path:** `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts` (MODIFY, parity T-01)
- **Single responsibility:** Unchanged: one connection's face and its drawer trigger. It now has
  two forms, single and sub-card, selected by one input.
- **Kept contracts (must not change):** selector `ptah-provider-connection-card`; host class; every
  existing input and output (E-23); inner `ptah-surface-card` with `data-testid="provider-connection-card"`
  and `data-state`; trigger `data-testid="provider-card-details-trigger"` and its `aria-label`
  built from `displayName()`; `card-subtitle`, `used-by-segment`, `used-by-count`, `used-for`,
  `status-badge`, `status-copy`, `card-key-unreadable`, `card-key-unreadable-retry`,
  `connected-accounts-badge`, `blocked-main-badge`, the action test ids, `card-scope-wrapper`;
  DOM order trigger → action → scope row → hint link → scope row (F-02).
- **New inputs:** `subCardLabel = input<string | null>(null)` (AD-05); `isCustom = input(false)` (AD-07 step 3).
- **New computed:** `isSubCard`, `signInMethod` (AD-06), `provenanceTitle` (AD-06 step 6),
  `markId = computed(() => connectionMarkProviderId(providerId(), isCustom()))`.
- **Template changes:**
  1. `ptah-surface-card`: `[variant]="isSubCard() ? 'inset' : 'card'"`,
     `[border]="isSubCard() ? 'faint' : 'default'"`. Tone and spine bindings unchanged.
  2. Trigger: `rounded-xl` in single form, `rounded-[var(--ptah-card-radius-inset)]` in sub-card
     form (E-15), so the 2 px inset focus ring follows the well corners.
  3. `.connection-face` gets `[attr.data-face]="isSubCard() ? 'sub-card' : null"`.
  4. Lead element, single form only: `@if (markId(); as id)` renders `ptah-provider-mark` with
     `class="connection-lead"`, `data-testid="card-mark"`, `[providerId]="id"`; `@else` the
     existing initials span with `class` adding `connection-lead` and `data-testid="card-avatar"`.
     Sub-card form: no lead element.
  5. Name line `provider-name`: `{{ subCardLabel() ?? displayName() }}`.
  6. Provenance: the `card-sign-in-method` span first in each branch box, then a separator only
     when more text follows in the same box (AD-06 steps 3-4).
  7. Modality badge `auth-modality`: renders only in single form.
- **Logic changes:** `subtitle()` follows AD-06 step 5 in sub-card form and AD-08 in single form.
  `triggerTitle` uses `provenanceTitle()` (AD-06 step 6). The native C2 decision and the generic
  key-place suppression are CS-7 contract A, applied by CS-7b-CARD and CS-7b-PAGE.
- **Style changes (budget):**
  - Rename the lead selector `.connection-face > span` (:143-145) to `.connection-lead`.
  - Replace the positive column indexes with negative grid lines, so the same rules serve two and
    three columns: name `grid-column: -3 / -2`; cluster `-2 / -1`; provenance, blocked and hint
    rows `-3 / -1`; narrow query name and cluster `-3 / -1`. Lead: `grid-column: 1; grid-row: 1 / 3`.
  - Add one rule: `.connection-face[data-face='sub-card'] { grid-template-columns: minmax(7rem, 1fr) minmax(0, auto); }`.
  - The container query stays (A-29).
  - **Net style change (corrects design §12.2, DC-3):** the block does **not** shrink. The lead
    column rules at `CARD:136-149` stay in a changed form, because single cards keep a lead
    element: the mark when the id has art, and the initials tile when it does not (DC-1). The
    lead selector is renamed, the column indexes become negative grid lines (about the same byte
    count), and one rule is added for the sub-card columns. Net: one added rule, ≤ +0.3 KB on a
    block of about 1.6 KB. Not zero.
- **Dependencies:** adds `ProviderMarkComponent` (`@ptah-extension/ui`) to `imports`; uses CS-3.
- **Callers:** the page (CS-5) only (no other `ptah-provider-connection-card` user in `libs/frontend`).
- **Validation and failure:** AD-05 and AD-06 failure behavior.
- **Quality constraints:** Status text stays `text-base-content` (N-08). Text stays ≥ 12 px and
  targets ≥ 32 px (N-07). No new `tabindex`. The blocked-main line stays the single owner of the
  status label (R-14 AC7, E-22).
- **Verification seam (spec cases):**
  1. Sub-card form for each of the six paired ids: `provider-name` is "API" or "Subscription";
     the trigger `aria-label` starts with the full name; no `auth-modality`, no `card-mark`, no
     `card-avatar`; the inner surface card has `data-variant="inset"` and `data-border="faint"`.
  2. R-14 AC6: for `claude-cli`, `antigravity-cli`, `openai-codex` in sub-card form,
     `card-sign-in-method` shows the method with: no timestamp; `lastConnectedText` set;
     `lastFailedText` set; `usedByCount` `null`; blocked main route; `keyUnreadable` true. The
     method appears once in the counted text. In the count branch the span is a descendant of
     `used-by-segment`. With no subtitle and `usedByCount` `null`, no separator text renders.
     **Status and repair routing stay independent (Gate 2 finding 2):** three separate cases.
     (a) `unauthenticated` on a provider-session id (`isProviderSessionProviderId` true): status
     "Sign-in required" (`STATE:126-127`) and action "Check again" (`CARD:675-679`, G-02), whose
     `aria-label` contains the full name (R-16 AC2, E-24). (b) `unauthenticated` on a CLI id that
     is not a provider session: "Sign-in required" and "Sign in". (c) `authentication-deferred`:
     "Sign-in checked on open" (`STATE:140-141`) and "Sign in" (`STATE:273-274`). The existing
     status table (S-10, S-17) wins over the design examples at `design-spec.md:275-280,435`.
  3. API sub-card: no `card-sign-in-method`; the counted text has "API key" at most once (R-14 AC1),
     and the modality word "API" exactly once (R-14 AC2). Subscription sub-card: "Subscription"
     exactly once (R-14 AC2). "Counted text" is the R-14 scope (`task-description.md:536`): the
     sub-card label, the status label, the authored part of the provenance line, the visible
     action text and the badges. The helper excludes dynamic values, the sibling hint sentence
     and accessible names. With a blocked main route, the status label shows once, in the
     blocked-main line only (R-14 AC7, E-22).
  4. Single form: `card-mark` with `providerId()` `kimi-cli` for `kimi-cli`; `card-avatar` with
     initials for `sakana` and for a custom id; `card-avatar` for a custom entry with id `openai`
     (`isCustom` true, AD-07 step 3); `auth-modality` present (R-14 AC4). **Keep the existing
     initials assertions:** migrate the `Z_AI` avatar check at `CARD.spec:216-219` to the Z.AI
     mark (`card-mark`, `providerId()` `z-ai`), and keep an equivalent initials text and
     `text-base-content` class check on a no-art fixture (`sakana` or `sovereigneg`). R-25 AC2.
  5. AD-08: an `api-key` single card with no other source shows no "API key" fallback; a `cli`
     single card shows "CLI sign-in" beside the "CLI" badge; a custom card with modality
     `'custom'` beside the badge `'Custom'` keeps `'custom'`; a fallback that differs from the
     badge only by surrounding whitespace stays (literal equality).
  6. F-02 DOM order unchanged in both forms (existing `CARD.spec:1121-1139`).
  7. **Hover title (AD-06 step 6, Gate 2 finding 4).** For `claude-cli` in sub-card form:
     no time → `triggerTitle` lines `[cardTitle, 'CLI sign-in']`; with `lastConnectedText` →
     `[cardTitle, 'CLI sign-in · Last connected …']`; with a count and no overflow → no "Used for"
     line; with overflow and labels → the last line is `Used for: {names}`. The method shows once
     in every case. A single card's title is unchanged (regression case).
  8. **Synthetic M-07 presentation fixture (Gate 2 finding 4).** S-32 comes only from native API
     states today (E-29). At the presentation boundary, render a subscription sub-card with no
     usage (`usedByCount` `null`), an uncheckable status, and also with timestamps supplied.
     Assert: the method once, no key-state words, no `used-by-count`. No new subscription RPC and
     no production host state are added.

### CS-5 — Page grouping in `providers-settings.component.ts` (MODIFY)

- **Path:** `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- **Spec path:** `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts` (MODIFY, parity T-03)
- **Single responsibility:** Unchanged: the Providers page. New: it renders paired connections in
  vendor groups.
- **Kept contracts:** `data-testid="connections-grid"` with `ptahCardGrid variant="wide"`;
  `connections()`, `shownConnections()`, `configuredCount` (R-07 counts connections); the filter
  rule and the empty-filter line; every card binding and output handler (E-31), except the
  key-place text in `sourceLabel` (`PAGE:543`), which CS-7b-PAGE removes (CS-7 contract A3); the
  focus restore selector (E-33); `keyHintFor`, `openDrawer`, `checkFromCard`.
- **New members:**
  - `connectionGridItems = computed(() => …)`: maps `groupConnectionsByPair(this.shownConnections())`
    to view items. Each member and each single item carries
    `context: cardSlotContext(connection, label)` (AD-04 producer typing).
  - `protected cardSlotContext(connection: ProvidersConnection, subCardLabel: string | null): { $implicit: CardSlot }`.
  - `protected cardSlot(value: CardSlot): CardSlot` (typed identity for the template body, AD-04).
  - `imports` adds `NgTemplateOutlet` (`@angular/common`) and `ProviderVendorGroupComponent`.
- **Template contract:**
  ```
  <div ptahCardGrid variant="wide" data-testid="connections-grid">
    @for (item of connectionGridItems(); track item.key) {
      @if (item.kind === 'group') {
        <ptah-provider-vendor-group [vendorLabel]="item.vendorLabel" [markProviderId]="item.markProviderId">
          @for (member of item.members; track member.connection.id) {
            <ng-container *ngTemplateOutlet="connectionCard; context: member.context" />
          }
        </ptah-provider-vendor-group>
      } @else {
        <ng-container *ngTemplateOutlet="connectionCard; context: item.context" />
      }
    }
  </div>
  <ng-template #connectionCard let-slot>
    @let entry = cardSlot(slot);
    @let labels = credentialLabels(entry.connection.id);
    <ptah-provider-connection-card [attr.data-connection-id]="entry.connection.id" [subCardLabel]="entry.subCardLabel" [isCustom]="entry.connection.custom === true" … every existing binding, `connection` → `entry.connection` … />
  </ng-template>
  ```
- **Dependencies:** CS-1, CS-2, CS-4. The state service is untouched (A-02). No new RPC (N-13).
- **Failure behavior:** Loading shows the existing skeleton and no group chrome (design §5.2):
  `connectionGridItems()` is empty while `connections()` is empty.
- **Quality constraints:** The `@for` keys keep a group's element alive while the filter changes
  its member count (D-06, no layout jump). No `tabindex` anywhere.
- **Verification seam (spec cases):**
  1. R-01 AC1-AC3: six paired ids give three `provider-vendor-group` elements, each with exactly
     its two `data-connection-id` values, and no paired card outside a group.
  2. R-02 AC1, AC3 and R-03: header text and `provider-name` text.
  3. R-04: single ids render outside any group with their full name.
  4. R-06 AC1 (fixture `PAGE.spec:2136-2141` order unchanged), AC2 (filter "subscription": three
     groups, one sub-card each), AC3 (filter "claude": the Claude group with two sub-cards only),
     AC4, AC5.
  5. Q-06: with `claude-cli` active, the Claude group leads and `anthropic` precedes `claude-cli`.
  6. R-07: three configured connections in two groups show "3 configured".
  7. R-08 AC2, AC4, AC5: the Claude header mark has `providerId()` `anthropic` in three cases
     (both members, filter hides `anthropic`, filter hides `claude-cli`); the Antigravity and
     Codex headers show `antigravity-cli` and `openai-codex` when only the API member is visible.
  8. R-21 AC3, AC4 (F-01, new): the ordered list of focusable elements in the Connections section
     across two groups and one single card follows the §6.4 order of **eligible** stops, and no
     group header element is focusable. jsdom has no real Tab, so the test asserts DOM order of
     focusables. **Fixture (corrected in round 1, Gate 2 finding 11).** Design §5.3 lists Codex
     API "Add key" (`design-spec.md:354`) and the sibling hint link (:358). No one fixture holds
     both stops on that pair: "Add key" needs M-03 (no key), and the G-19 hint needs a readable
     saved key. Run 1: a readable-key `codex-api` with a qualifying ChatGPT home and consumer on
     `openai-codex`, so the Codex group shows the hint link stop; "Add key" comes from the
     Antigravity group with `gemini-api` in M-03. Run 2: `codex-api` with no key, which shows
     "Add key", and asserts no hint element and no hint tab stop. Scope-row variations stay at
     card level (CS-4 case 6), because the page does not bind `scope` (A-26). **Cancel (round 2,
     N-3):** neither run expects a Cancel stop. Both runs list the Connections section with the
     drawer closed, and the Codex key block with its conditional Cancel (`CKEY:103-105`) renders
     only in the drawer Credentials tab. If a run opened that drawer, Run 1 would still show no
     Cancel (a saved key, not replacing, so no key field: `CKEY:162-163`), and Run 2 would show
     no Cancel (the field opens by itself with an empty draft and a hidden key: `CKEY:166-167`).
  9. A-30, R-22 AC4: `ptah-provider-connection-card[data-connection-id=…] [data-testid="provider-card-details-trigger"]`
     finds the trigger inside a group, and `checkFromCard` focuses it.
  10. **Outlet branches (AD-04).** A grouped card and a single card each forward every one of the
     12 outputs (`PAGE:554`, `:571-581`) to the page handler; one emission per output per branch.
  11. **Focus through both branches.** After a drawer opened from a grouped card and from a single
     card closes, focus returns to the recorded opener (D-08).
  12. **Custom collision (AD-07 step 3).** A custom connection with id `openai` renders
     `card-avatar`, not `card-mark`.

### CS-6 — Drawer header mark in `connection-detail-drawer.component.ts` (MODIFY)

- **Path:** `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts`
- **Spec path:** `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts` (MODIFY, parity T-04)
- **Single responsibility:** Unchanged. The header lead element now follows AD-07.
- **Change:** At :82, `@if (markId(); as id)` renders
  `<ptah-provider-mark data-testid="connection-drawer-mark" [providerId]="id" />`, `@else` the
  existing initials span (`connection-drawer-avatar`).
  `markId = computed(() => connectionMarkProviderId(connection()?.id ?? '', connection()?.custom === true))`.
  Add `ProviderMarkComponent` to `imports`. Update the comment at :23. The D1 and D2 decisions of
  this file are CS-7 contracts C and B, applied by CS-7b-DRAWER after this unit.
- **Kept contracts:** the drawer title, dialog name and every tab (R-05 AC2, R-19).
- **Bundle:** the drawer is deferred (E-35), so the mark code joins the drawer chunk.
- **Verification seam:** `claude-cli` and `anthropic` drawers show `anthropic`; `codex-api` shows
  `openai-codex`; `gemini-api` shows `antigravity-cli`; `z-ai` shows `z-ai`; `sakana` and a
  custom `openai` entry show the initials span (R-11 AC2, AD-07 step 3). **Test migration
  (corrected in round 1, Gate 2 finding 5):**
  - **Keep the pure initials table at `DRAWER.spec:322-331` unchanged.** Its "CS" row (:325) is an
    input/output case of `connectionInitials` next to the empty and Unicode cases. It is not a
    rendered-avatar assertion, so it does not change.
  - Migrate the rendered `Z_AI` avatar assertions at `DRAWER.spec:225-226` to the Z.AI mark
    (`connection-drawer-mark`, `providerId()` `z-ai`).
  - Add an equivalent rendered initials case on a no-art fixture (`SOVEREIGNEG`,
    `DRAWER.spec:19`): `connection-drawer-avatar` text `SO` and class `text-base-content`.
  - Add the paired drawer cases above as **new** cases. No existing case is removed (R-25 AC2).

### Mark wiring summary (R-08, R-11)

| Surface | Element | `providerId` passed | Unit |
| --- | --- | --- | --- |
| Claude group header | `ptah-provider-mark` | `anthropic` | CS-1, CS-5 |
| Antigravity group header | `ptah-provider-mark` | `antigravity-cli` | CS-1, CS-5 |
| Codex group header | `ptah-provider-mark` | `openai-codex` | CS-1, CS-5 |
| Paired sub-card | none | — | CS-4 |
| Single card with a slug row | `ptah-provider-mark` `card-mark` | own id | CS-4 |
| Single card without a slug row (Sakana, Requesty, custom) | initials `card-avatar` | — | CS-4 |
| Drawer of a paired id | `ptah-provider-mark` `connection-drawer-mark` | group mark id | CS-6 |
| Drawer of a single id | mark or initials, same rule as its card | own id | CS-6 |

### CS-7 — Wording and state-matrix contract (MODIFY, several files)

- **Single responsibility:** Make every in-scope string match `task-description.md` §4.1.1 and the
  §4.2 groups A1-A7, A9, and put each key-state and provenance fact on the surface that the state
  matrix names (`task-description.md:504-520`). Round 0 called this unit a "wording sweep" and
  left the per-state logic to the implementer. Revision round 1 specifies that logic: Rule O,
  contracts A to D and table CS-7-T below. Where a §4.2 row and the matrix disagree, the matrix
  applies (`task-description.md:158`).
- **Source of the exact strings:** the requirement tables. This plan does not restate them.
  Examples verified in source: "Needs API key" (`STATE:125`) → "Needs key"; `KEY_UNREADABLE_TEXT`
  "Could not read the stored key." (`STATE:50`) → "saved"; `authModalityLabel('cli')` "CLI
  subscription" (`STATE:324`) → "CLI sign-in"; "Local endpoint" (`STATE:331`) → "Local server";
  "Add API key" and its `aria-label` (`CARD:706-708`) → "Add key"; "Retry reading the stored key
  for …" (`CARD:308`) → "saved"; "Used by {n} · Used for: {names}" (`CARD:250-259`, `:663-665`) →
  "Used by {n}: {names}"; `LABELS:74` and `LABELS:93` card subtitles → the method alone.
- **Card accessible-name shape:** `cardAriaLabel()` (`CARD:631-641`) moves to the design §5.4
  four-part shape: `{full name}: {status}. {consequence}. [Main agent needs attention.] Open connection details.`
  The prefix `{full name}: ` stays (R-16 AC1).

#### Rule O — intentional omission is not "try the next source"

Two chains treat an empty value as "unknown, try the next source": the card provenance `||`
chain (`CARD:647-656`) and the drawer subtitle (`DRAWER:302-303`, then the kind switch
:304-318). If an edit deletes a native string, the card falls through to `sourceLabel`
(`LABELS:83,103`, "API key · pay-as-you-go") or to the modality. The drawer falls through to
"API key · No key saved" (:312; the term changed in #1798, E-50) or "OAuth" (:314). Either path can bring back a forbidden or
repeated fact.

**Rule O:** the source that owns a slot gives a **final** answer: a string, or `null` for
**intentional omission**. After a final `null` the slot renders no text, and no later source runs.

| Slot | Owning source | Final when |
| --- | --- | --- |
| C2 of a native API card (`gemini-api`, `codex-api`) | `nativeCardProvenance(native)` (contract A2) | `nativeState()` is not `null`. `sourceLabel`, the times and the modality are not read. Today the native string is always truthy, so it always wins (`CARD:648`). Rule O keeps that precedence |
| C2 of every other card | the existing chain `sourceLabel` → last connected → last failed → modality (`CARD:647-656`), with the AD-06 and AD-08 skips | Never omits on its own. Each step is a real source, so "try the next source" is correct here |
| D1 of a native API drawer | `nativeDrawerSubtitle(native, activeTabId())` (contract C1) | `nativeState()` is not `null` (`DRAWER:270-289`). `labels().drawerSubtitle` and the kind switch are not read |
| D1 of `antigravity-cli`, `openai-codex` | `labels().drawerSubtitle` (`LABELS:75,94`) | `labels()` is not `null`. `DRAWER.subtitle()` returns `labels.drawerSubtitle` without the truthiness test at :303, so `null` renders no text and never reaches the kind switch |
| D1 of every other drawer | the kind switch (`DRAWER:304-318`) | Always |
| D2 credential row | contract B | The same ownership as D1 |

The subtitle `<p data-testid="connection-drawer-subtitle">` (`DRAWER:85`) and each Overview
credential row render only when their value is a non-empty string.

#### Contract A — card provenance (C2)

**A1. Native credential facts (CS-7b-STATE).** `NativeCardState.credential: string`
(`STATE:422`) packs several facts into one string, and two surfaces print it: `CARD:648` and
`OVERVIEW:199`. A grep of `.credential` in `PROV` finds no other reader. The matrix needs
different facts on those two surfaces (M-01: hint and payer on the card, masked hint only in
Overview). CS-7b-STATE replaces the field with structured facts:

```ts
type NativeKeyFact = 'saved' | 'none' | 'unreadable' | 'unavailable' | 'external' | 'hidden';
interface NativeCredential {
  readonly key: NativeKeyFact;
  // The masked hint as each producer prints it today: Codex validates it (STATE:751);
  // Gemini passes the host hint unchanged (STATE:371-372, :663, :674). No new validation.
  readonly hint: string | null;
  // true where the card shows the payer: today's string ends in "pay-as-you-go",
  // or the key is external (M-10, M-11 C2).
  readonly payer: boolean;
  // true only where the producer selects the INACTIVE_KEY look (STATE:949-958, M-09).
  readonly inactive: boolean;
}
```

Each producer passes the facts that its string encodes today, from the inputs it already reads.
No new input and no state-service change (A-02). Every row below has `inactive: false` unless it
says otherwise.

| Today's string | Producer | `NativeCredential` |
| --- | --- | --- |
| `API key · No key saved` | `STATE:659`, `:759` (also through `stored` at `:814`, `:835`, `:859`, `:871`, `:883`, `:945`) | `{ key: 'none', hint: null, payer: false }` |
| `API key · Stored key unreadable` | `STATE:660`, `:756`, `:821` | `{ key: 'unreadable', hint: null, payer: false }` |
| `API key · Status unavailable` | `STATE:661`, `:758`, `:828` | `{ key: 'unavailable', hint: null, payer: false }` |
| `API key · pay-as-you-go` (Gemini `disabled`, M-07) | `STATE:662` | `{ key: 'hidden', hint: null, payer: true }` |
| **The `!input.hostSupported` branch (Codex `host-unsupported`, M-07; round 2).** Today it passes `'—'` | **`STATE:805`** | **`{ key: 'hidden', hint: null, payer: false }`**, written **in that branch**. The mapping is keyed on the producing branch, never on the literal `'—'`: the same literal is also a last-check value (`:815`, `:829`, `:860`, `:946`), and no other branch may become `hidden` by passing it |
| `API key {hint} · pay-as-you-go`, `paid` | `STATE:663-664`, `:877` | `{ key: 'saved', hint, payer: true }` |
| `API key {hint} · rejected` | `STATE:664`, `:890` | `{ key: 'saved', hint, payer: false }` |
| `API key {hint} · saved` (`stored` with a saved key) | `STATE:754` (used at `:835`, `:859`, `:871`, `:883`) | `{ key: 'saved', hint, payer: false }` |
| **Bare `API key {hint}` or `API key` (`activating`, saved; round 2)** | **`STATE:806-816`** (`saved ? key : stored` at `:814`). Not saved: the `stored` row that applies | **`{ key: 'saved', hint, payer: false }`** |
| **`stored` in the `home-missing` branch (round 2, N-1)** | **`STATE:852-862`** (credential `stored` at `:859`; the `'—'` at `:860` is the last check, not the credential) | No key: the `none` row. Saved key: the `stored` saved row, `{ key: 'saved', hint, payer: false }`. No new key fact: the branch passes `stored`, and A1 maps `stored` by its key status. Matrix mapping: table CS-7-T, "N-1 mapping" |
| `API key {hint} · saved, not active` (`activation-failed`, `check-failed` look) | `STATE:898-907` | `{ key: 'saved', hint, payer: false }`. `inactive` stays `false`: the look is not `INACTIVE_KEY`, and the status "Activation failed" keeps the failure |
| **`API key {hint} · not active` (`INACTIVE_KEY`; round 2)** | **`STATE:949-958`**: saved `home-signed-out`, `home-other-account`, `key-inactive` | **`{ key: 'saved', hint, payer: false, inactive: true }`** |
| `API key · Active in Codex, not saved in Ptah` (`external`) | `STATE:876` | `{ key: 'external', hint: null, payer: true }` |

Every other `row(…)` call in `resolveCodexApiCardState` passes the facts of the constant it uses
today (`key`, `stored`, `paid` or `external`). The `checking` row keeps the key fact of its
state: it passes the same `credential` constant (`STATE:915-916`), so M-08 follows the underlying
key state.

**Verified (round 2, E-47; was AS-7).** Gemini's default branch (`STATE:663-664`) runs only with
a saved key: the four key states (`STATE:363-364`) and the branch order (`STATE:584-588`) send
`!hostSupported`, `unreadable`, `unavailable` and `missing` to the four earlier branches
(`STATE:659-662`). The Codex `!input.hostSupported` branch (`STATE:805`) is the only producer of
the credential `'—'`, mapped above by branch. The restart brief said that `home-missing` also
produces the credential `'—'`. The merged code shows otherwise: `home-missing` passes `stored`
(`STATE:859`) and puts `'—'` in the last-check argument (`STATE:860`, `nativeCard` parameter
`lastCheck` at `:683`).

**Absence flag (round 2, finding 1).** CS-7b-STATE also exposes whether the chosen look already
states the absent key, so that no consumer infers it from a state name:

- `NativeStateLook` (`STATE:455-464`) gets `readonly statesKeyAbsence?: boolean`. Only
  `NATIVE_STATE_LOOKS['needs-key']` (`STATE:469-476`) sets it to `true`. Its status is "Needs API key", which
  becomes "Needs key" (P11).
- `NativeCardState` (`STATE:414-441`) gets `readonly statusStatesKeyAbsence: boolean`.
  `nativeCard()` (`STATE:678-714`) sets it to `look.statesKeyAbsence === true`. The blocked-main
  prefix keeps the look text (`STATE:689-691`), so the flag holds in that form too.
- The `api-active-unsaved` spread replaces the needs-key `statusText` (`STATE:929-934`), so it sets
  `statesKeyAbsence: false` explicitly. Every other spread starts from a look without the flag
  (`STATE:800`, `:810`, `:834`, `:857`, `:901`, `:921`).
- Result: `true` for Gemini `needs-key` (G1), Codex `needs-key` and missing-key
  `home-signed-out` (`STATE:940-947`, C1 and C15), and the Codex `home-missing` branch without a
  key (`STATE:858`, `looks['needs-key']` unchanged; round 2, N-1). `false` for every other state,
  including a missing key under `not-installed`, `home-unknown`, `check-failed` (storage) and
  `activating`, whose status does not state the absence, and `home-missing` with a saved key
  (`STATE:857`, the `not-checked` look).

**Pinned branches.** STATE.spec pins, next to the missing-key cases G1, C1 and C15: C14
`host-unsupported` → `hidden`, `payer` false; C3 `activating` with a saved key → `saved`, `payer`
false; C2, C16, C18 → `saved`, `inactive` true; C7 → `saved`, `inactive` false; C12 →
`statusStatesKeyAbsence` false; the three `home-missing` fixtures that #1798 added
(`STATE.spec:899`, `:912`, `:927`; round 2, N-1): no key → `none`, `statusStatesKeyAbsence`
true; saved → `saved`, `payer` false, `inactive` false, `statusStatesKeyAbsence` false; and a
new case, C9 with `keyStatus: 'missing'` (`not-installed`) → `none` with
`statusStatesKeyAbsence` false.

**A2. Card presenter.** `nativeCardProvenance(native: NativeCardState): string | null` in STATE:

| `credential.key` | C2 text | Matrix |
| --- | --- | --- |
| `saved`, `payer` true | `Key {hint} · pay-as-you-go`; without a hint `Pay-as-you-go` | M-01, M-08 over M-01 |
| `saved`, `payer` false | `Key {hint}`; without a hint `null` | M-06, M-09 and the other saved states. No "saved", "rejected" or "not active". `inactive` does not change C2: the status "Key not active" states it |
| `none` | `null` (omit) | M-03, M-08 over M-03 |
| `unreadable` | `null` (omit) | M-04 |
| `unavailable` | `Key status unavailable` | M-05 (adds the cause) |
| `hidden` | `Pay-as-you-go` when `payer` (Gemini `disabled`), else `null` (Codex `host-unsupported`, the `!input.hostSupported` branch at `STATE:805`) | M-07: no key-state text. The payer is not a key state, and it shows today (`STATE:662`) |
| `external` | `Pay-as-you-go` | M-10, M-11: the payer only |

No C2 value contains the word "saved" (M-01 C2). `CARD.subtitle()` returns
`nativeCardProvenance(native)` whenever `nativeState()` is not `null` (Rule O).

**A3. Generic key place (CS-7b-PAGE).** `PAGE:541-544` passes `'Key stored locally'` as
`sourceLabel` for a connection with a key. Row A1 (`task-description.md:170`) would change it to
"Key saved on this machine", but M-01 C2 forbids "saved" (`:506`), and the matrix wins (`:158`).
The place is a D1 fact (M-01 D1). So `PAGE:543` passes no key-place text:
`[sourceLabel]="labels?.cardSubtitle ?? null"`. The chain then gives the last-connected or
last-failed time (precedence kept, `CARD:650-654`), then the modality fallback, which AD-08
drops when it equals the badge. The place shows once, in D1 (contract C2). Generic M-06: a
generic card has no key-hint input (E-23), so it shows the generic M-01 provenance and never
"rejected". No data path is added (A-02, N-13).

**A4. Subscription cards.** A paired sub-card shows its method in `card-sign-in-method` (AD-06).
`LABELS:74,93` card subtitles become the method alone (row A4, `task-description.md:245-246`), so
they equal `signInMethod()` and `subtitle()` skips them. A single CLI card follows AD-08.

#### Contract B — Overview credential row (D2)

**B1. Native** (`OVERVIEW:196-200`; the consumer moves in CS-7a-2). Revised in round 2: the
decision reads the **visible** status, not a state name.
`nativeOverviewCredential(native: NativeCardState, nativeLineShown: boolean): string | null` in
STATE. CS-7a-2 passes `nativeLineShown = this.nativeLine() !== null` (`OVERVIEW:322`). The native
status line shows only when the route status is not `check-failed` (E-48). When a failed route or
check displaces it, the visible status is "Check failed" from `statusView()` (`OVERVIEW:330-332`),
which states neither an absent nor an unreadable key.

| `credential.key` | D2 "Credential" row | Matrix |
| --- | --- | --- |
| `saved` (any `inactive`) | The masked hint only; without a hint `null` | M-01, M-06, M-09 |
| `none` | `null` when `nativeLineShown && native.statusStatesKeyAbsence` (the visible status is "Needs key": Gemini `needs-key`, Codex `needs-key` and missing-key `home-signed-out`, `STATE:940-947`, and Codex `home-missing` without a key, `STATE:858`). Otherwise `No key saved`: a status that omits the absence (`not-installed`, `home-unknown`, storage `check-failed`, `activating`), or a displaced native line | M-03 |
| `unreadable` | `null` when `nativeLineShown` (the status states it). **`Saved key unreadable` when the native line is displaced:** the route status "Check failed" stays, and this row is the one visible owner of the cause on Overview. D1 stays `null` on Overview (contract C1), so the cause shows once | M-04 native, R-15 AC4 |
| `unavailable` | `null`: D1 states it on every tab (contract C1), with or without the native line | M-05 |
| `hidden` | `null`, also when displaced: M-07 forbids key-state text | M-07 |
| `external` | `null`, also when displaced: M-10 and M-11 have no D2 fact. The external fact stays in C2 (`Pay-as-you-go`) and in D3 (contract D1 steps 1 and 4). R-15 AC4's per-view rule covers only the unreadable read | M-10, M-11 |

`nativeOverviewCredential` is pure, so STATE.spec pins both `nativeLineShown` values for every
row. CS-7a-2 owns the rendered outcomes in OVERVIEW.spec: Gemini `needs-key` with the line shown
(row absent) and with `status: 'check-failed'` (row "No key saved"); Codex missing-key
`home-signed-out` (row absent, never "No key saved" under "Needs key"); Codex `home-missing`
without a key (row absent, status "Needs key"; N-1); Codex missing key under
`not-installed` (row "No key saved" once); native unreadable with the line shown (row absent) and
displaced (row "Saved key unreadable" once, status "Check failed").

The "Last check" row (`OVERVIEW:201-204`) does not change.

**B2. Generic** (`DRAWER.credentialLabel()` :320-332 and `overviewKeyHint` :334-338 by
CS-7b-DRAWER; template `OVERVIEW:205-215` by CS-7a-1):

| Kind and key state | "Credential storage" row |
| --- | --- |
| api-key or custom, saved, with a hint | The masked hint only. Remove "(stored on this machine)" (`OVERVIEW:211`, row A1 `task-description.md:173`) |
| api-key, saved, no hint | `null`: "Stored on this machine" (`DRAWER:330`) goes (row A1 :171) |
| api-key, no key | "No key saved" only when the **effective** status does not state the absent key; omitted when the effective status is "Needs key" (M-03 D2, row A1 :165). Decided in OVERVIEW by CS-7a-2, see "Generic absence decision" below |
| api-key, unreadable | `null`: D1 states it for a generic connection (M-04 generic) |
| local, saved or no key | "No key needed" (M-02, row A1 :172) |
| local, unreadable | `null`: D1 states it (M-02) |
| claude-cli | "Managed by the {CLI}" (`DRAWER:325`, row A4 :249) |
| `openai-codex` | "Signed in as {account}" when the host reports one (`LABELS:96-97`); else `null`, no method words (M-12 D2) |
| `antigravity-cli` | "Managed by the Antigravity CLI" (`LABELS:77`, unchanged) |
| oauth, other | Unchanged |

**Generic absence decision (round 2, finding 1; replaces the round-1 AS-8 text).** The drawer
passes only the raw `status()` and `lastCheck()` (`DRAWER:107-111`). The raw kind is not enough:
a failed or deferred check record replaces "Needs key" with "Check failed" or "Not verified"
(`OVERVIEW:49`, `:93-108`). So the decision lives in OVERVIEW and reads the effective status:

1. **CS-7a-1 (wave 1)** relaxes `credentialLabel = input.required<string>()` (`OVERVIEW:300`) to
   `input<string | null>(null)`. The generic row text renders only when it is a non-empty string
   (Rule O render rule). Until CS-7b-DRAWER, the drawer still passes a string, so no output changes.
2. **CS-7a-2** adds `keyAbsent = input(false)`: the generic connection has no saved key, and the
   read did not fail. It adds the exported pure function
   `overviewStatusStatesKeyAbsence(status, check) = status === 'needs-key' && !overviewCheckApplies(status, check)`
   (`OVERVIEW:93-96`). This is exactly the case where `overviewCheckedStatus` returns the base
   "Needs key" (`OVERVIEW:106`). The generic row shows "No key saved" when `keyAbsent()` is true and
   that function is false. It shows nothing when both are true.
3. **CS-7b-DRAWER** binds `[keyAbsent]` (true for api-key and custom with no key and no read error)
   and returns `null` from `credentialLabel()` for that case. It never returns the absence text.

CS-7a-2 tests both outcomes in OVERVIEW.spec ("effective status"): `status: 'needs-key'` with no
check (row absent), with a failed check (status "Check failed", row "No key saved") and with an
`authentication-deferred` check (status "Not verified", row "No key saved"). **AS-8** (§2.2) keeps
only the residual assumption that no other Overview element states the absence. Owner: CS-7a-2.

#### Contract C — drawer subtitle (D1), per tab

**C1. Native.** `nativeDrawerSubtitle(native: NativeCardState, tab: ConnectionDrawerTabId): string | null`
in STATE, called by `DRAWER.subtitle()` with `activeTabId()` (`DRAWER:242-243`). For D1 it
replaces the `keyState` mapping at `DRAWER:253-255`. That mapping reduces native data to
stored, unreadable or none, so it cannot express M-05, M-07, M-09, M-10 or M-11.

| `credential.key` and `credential.inactive` | D1 | Matrix |
| --- | --- | --- |
| `saved`, `inactive` false | "Key saved on this machine", every tab. Includes `activating`, `activation-failed` and `home-missing` with a saved key (`STATE:806-816`, `:898-907`, `:852-862`) | M-01, M-06, M-08 |
| `saved`, `inactive` true | `null`. Round 2: the decision reads the fact that the producer carries (`STATE:949-958`), not the state name, so it covers all three `INACTIVE_KEY` variants: saved `home-signed-out`, `home-other-account` and `key-inactive` | M-09: D3 states "Not active" |
| `none` | `null`. Includes the missing-key `home-signed-out` (`STATE:940-947`), which has the same state name as the saved variant but the key fact `none`, and `home-missing` without a key (`STATE:858-859`) | M-03 |
| `unreadable` | `null` on Overview and Credentials; "Saved key unreadable" on every other tab (Models & Tiers). On Overview, contract B1 owns the cause when a failed route or check displaces the native line | M-04 native, R-15 AC4 |
| `unavailable` | "Key status unavailable", every tab. No tab shows a status that names the cause: the Overview status is "Check unavailable" | M-05 |
| `hidden` | `null` | M-07 |
| `external` | `null` | M-10, M-11 |

**C2. Generic** (`DRAWER:304-318`, CS-7b-DRAWER). The same text on every tab:

| Kind and key state | D1 |
| --- | --- |
| api-key, saved | "Key saved on this machine" (rows A1 :168, A7 :279) |
| api-key, unreadable | "Saved key unreadable" (M-04 generic) |
| api-key, no key | `null` (M-03) |
| local, saved / unreadable / no key | "Local server · Optional key saved on this machine" / "Local server · Saved key unreadable" / "Local server" (M-02) |
| claude-cli (default branch, :317) | "{CLI}" from `cliLoginName(current)`, for example "Claude CLI" (row A4 :248, M-12 D1) |
| oauth, custom | Unchanged |

**C3. LABELS-owned (CS-7a-1).** `antigravity-cli`: "Antigravity CLI" (`LABELS:75`, row A4 :245).
`openai-codex`: the account only, and `null` with no account (`LABELS:94`, row A4 :246). Under
Rule O a `null` renders no text, never "OAuth" (`DRAWER:314`).

**C4. "Authentication mode" row (D2).** The method, once on the Overview tab: "CLI sign-in" or
"ChatGPT sign-in" (`DRAWER:31` "CLI subscription" → "CLI sign-in", row A4 :247; `LABELS:76,95`).

#### Contract D — Credentials blocks (D3, CS-7a-1)

**D1. Codex block consent branches** (`CKEY:35-48`). Today the order is: confirmed (:35), saved
(:39), unreadable (:44), else the absent-key sentence (:46-47), which M-10 forbids. The new order
keeps read-error precedence. The outer read-failure branch (`!available()`, :28-32) stays first.

1. `home()?.activeAccountConfirmed` → the M-11 text of row A9-4 (`task-description.md:290`). It
   is the only branch with "{name} uses …" and the OpenAI billing sentence for that account.
2. `slot()?.status === 'saved'` → the masked hint and "Active" or "Not active" (M-01, M-09 D3;
   no "API key saved" words, row A1 :167), and the one Codex billing sentence (row A6 :266).
3. `slot()?.status === 'unreadable'` → the unreadable alert (:45).
4. **New M-10 branch:** `home()?.homeAccount === 'apiKey'` and no saved key → the neutral M-10
   text (`task-description.md:515`). No "{name} uses …" sentence and no billing sentence.
5. Else → "No key saved. {name} needs a key to run." (row A1 :166).

The control branches (`CKEY:55-125`) do not change: the key field with "Save key" and its warning
(:72-80, :97-98), "Use active account" when `canConsent()` (:106-108), and after consent "Save a
key in Ptah" and "Stop using the active account" (:110-112). For a missing key the field opens by
itself (`CKEY:162-163`), so the M-03 drawer control is "Save key". "Add key" is the **card** stop
only (`CARD:706-708`). Table CS-7-T keeps the two apart (round 2).

**Control facts from #1798 (round 2, N-1 and N-3; E-50).** These are kept, not changed by this
task, and every test and focus assertion respects them:

- **Conditional Cancel.** Cancel renders only when `canCancel()` is true: during a replacement,
  or when the draft has text, or when the key is visible (`CKEY:103-105`, `:166-167`). In the
  M-03 form that opens by itself, with an empty draft and a hidden key, the block has **no
  Cancel** element and no Cancel tab stop. Cancel appears after the user types or shows the key.
  "Save key" is natively `disabled` while the draft is empty (`CKEY:97`), so it is not a tab stop
  then. The stops of that form in DOM order: the key field, the visibility toggle (`CKEY:89-93`),
  "Save without activating" only for a ChatGPT home with text (`:99-102`), Cancel only when
  `canCancel()`, and "Use active account" only when `canConsent()` (`:106-108`).
- **Busy retry.** The retry or "Check again" button (`CKEY:68-70`) binds `[busy]`, not
  `[disabled]`. While busy it has `aria-disabled="true"` and `aria-busy="true"`, it ignores
  clicks, and it **stays a tab stop** (`button-host.ts:47-60`, `:66-74`). An assertion checks
  those two attributes, never the `disabled` property. The outer read-failure retry (`CKEY:32`)
  has no `busy` binding and does not change.
- **`homeMissing` home.** `codexConnectionConfirmation` gives `save` the store-only intent with
  no confirmation and gives `activate` and `consent` no choice (`CONFIRM:76-77`, `:94-97`). So
  for `homeMissing` the block shows no "Activate key" and no "Use active account", and "Save key"
  saves without a prompt (`CKEY:267`). The status text follows contract D1: step 5 without a key
  (the home is not `apiKey`), step 2 with a saved key ("Not active", because `ptahActivated` is
  false). **Copy consequence for CS-7a-1:** the warning switch (`CKEY:73-78`) has no
  `homeMissing` case, but the sentence "You confirm before anything changes." (`CKEY:79`) still
  renders for `homeMissing`, although no confirmation follows. CS-7a-1 hides that sentence for
  `homeMissing` exactly as it is hidden for `unknown` (the condition at `:79` gains
  `&& home()?.homeAccount !== 'homeMissing'`). CS-7a-1 adds no new sentence: no requirement row
  gives copy for a missing home.

**D2. Gemini block.** One billing message of one sentence (R-15 AC1; row A6 :270-271). "API key
saved" becomes the masked hint only (row A1 :167).

**D3. Local view** (`CREDS:246-262`). Remove the optional-key sentence at `CREDS:248` (row A1
:176). Retry keeps its warning icon and its accessible name.

**D4. Sign-in blocks.** Headings and state lines per rows A4 :250-251 and A9-3 :289.

#### Table CS-7-T — decision per state and slot

"O" = intentional omission (Rule O). "→ next" = the generic chain continues to its next source.

| # | C2 card | D1 subtitle | D2 credential row | D3 block |
| --- | --- | --- | --- | --- |
| M-01 | Native `Key {hint} · pay-as-you-go`. Generic → next (time, then modality); no key place (A3) | "Key saved on this machine" | Masked hint only | Hint and controls; Codex adds "Active" / "Not active" |
| M-02 | → next (A-17) | Saved / unreadable / none per C2 | "No key needed"; unreadable O | Local view (D3) |
| M-03 | Native O. Generic → next; AD-08 drops the equal modality. **Card stop (not D3):** the action "Add key" (`CARD:706-708`, from `add-key` at `STATE:573`) | O | O when the **visible** status states the absence: native `nativeLineShown && statusStatesKeyAbsence` (contract B1), generic `overviewStatusStatesKeyAbsence` (contract B2). Else "No key saved" | Text: "No key saved." + consequence (contract D1 step 5; Gemini `GKEY:50`). **Native drawer control:** the key field, opened by itself, with "Save key" (`CKEY:97-98`, `:162-163`; `GKEY:81-82`, `:135`; E-49), plus the Codex save warning and "Use active account" when `canConsent()` (contract D1). The drawer shows no "Add key". With an empty draft and a hidden key the Codex block has no Cancel (`CKEY:103-105`, E-50). Generic drawer: the existing Credentials control, wording per CS-7a-1 |
| M-04 | Native O. Generic → next, no key text | Native: O on Overview and Credentials, "Saved key unreadable" elsewhere. Generic: "Saved key unreadable" on every tab | O while the native line shows. Native with a displaced line (route status `check-failed`, `OVERVIEW:322`): "Saved key unreadable", the one owner on Overview (contract B1) | Native: the block's own read. Generic: no restated text; controls stay |
| M-05 | "Key status unavailable" | "Key status unavailable", every tab | O | The block's own read result (rule 5) |
| M-06 | Native `Key {hint}`. Generic → next | "Key saved on this machine" | Masked hint only | As M-01 |
| M-07 | Native: Gemini `Pay-as-you-go`, else O. Subscription: method span (AD-06). "Used by" hidden | O | O | The block's unavailable read (`CKEY:30-32`) |
| M-08 | As the underlying key state | As the underlying key state | As the underlying key state | As the key state |
| M-09 | `Key {hint}` | O for all three `INACTIVE_KEY` variants (`inactive` true, contract C1) | Masked hint only | Hint and "Not active" |
| M-10 | `Pay-as-you-go` | O | O | Neutral M-10 text (D1 step 4) |
| M-11 | `Pay-as-you-go` | O | O | A9-4 text (D1 step 1) |
| M-12 | Method span (AD-06); `subtitle()` without the method | "{CLI}", the account, or O | "Managed by the {CLI}", "Signed in as {account}", or O. The Authentication mode row holds the method | Sign-in block heading or state line |
| M-13 | Method span | As M-12 | As M-12 | Codex signed out: A9-3 |

**N-1 mapping: the Codex `home-missing` state (round 2, restarted; E-50).** PR #1798 added a
fourteenth Codex state after the matrix was written. It is a neutral first run, not an error
(`STATE:838-851`). It gets **no new M row**. Both branches map onto existing rows:

| `home-missing` branch | Producer output | M row | C2 | D1 | D2 | D3 |
| --- | --- | --- | --- | --- | --- | --- |
| No saved key | state `needs-key`, `looks['needs-key']`, credential `none`, `statusStatesKeyAbsence` true (`STATE:855`, `:858-859`) | **M-03**: the same state, look and credential as the ordinary missing-key branch (`STATE:940-947`) | O | O | O while the native line shows ("Needs key"); "No key saved" when a failed route or check displaces it (contract B1) | Contract D1 step 5 ("No key saved." + consequence), the key field with "Save key", no Cancel until text or a visible key, no "Use active account" (E-50) |
| Saved key | state `not-checked`, `{ ...looks['not-checked'], pickerReason: 'Check connection' }`, credential `{ key: 'saved', hint, payer: false }` (`STATE:855-857`, `:859`) | **M-01**: the status "Not checked" states no key fact (`task-description.md:506` lists "not checked" in M-01) | `Key {hint}`, without "pay-as-you-go" | "Key saved on this machine" | Masked hint only | Contract D1 step 2: masked hint and "Not active"; no "Activate key" (E-50) |

The C2 of the saved branch differs from the M-01 example "Key {hint} · pay-as-you-go". This is
deliberate and follows contract A1: each producer passes only the facts that its string encodes
today, and `stored` has no payer (`STATE:754`). No Codex home exists, so no account bills the key
yet. The other `stored` producers with a saved key (`not-installed`, `home-unknown`, storage
`check-failed`) already map the same way. Both branches keep the real "Used by" count (`STATE:853`);
the card shows it as in M-01 and M-03. `blockedMain` follows `isDriver` (`STATE:861`), so the
blocked-main prefix can apply to both branches.

- **Split for decomposition.** Each sub-step is bound to its own file pair. Order: §7.3.
  - **CS-7a-1 (first wave; files no structural unit edits):** LABELS; OVERVIEW wording only
    (P11 at :48, :107; A1 at :75, :84-85, :211) and the generic template rows of contract B2,
    **not** the native credential row; **`credentialLabel` made nullable (`OVERVIEW:300`) with the
    non-empty render rule (contract B2 step 1)**; CREDS; GKEY; CKEY (contract D1, wording and
    the `homeMissing` condition at `CKEY:79`, E-50); SCOPE; WIZARD (key-state term only, Q-03);
    HINT; CONFIRM; ADV; **ADVH**. Each with its spec. **Out of scope since #1798 (N-2):** the
    "No key stored" → "No key saved" edits at `LABELS:50` (`API_KEY_SUBTITLES.none`) and
    `CREDS:310` (`credentials-key-mask`) are already in `main`, with their specs
    (`CREDS.spec:141`, `:202`). CS-7a-1 does not apply them again. The same term at `DRAWER:312`
    and `:330` is also done; CS-7b-DRAWER still applies contracts C2 and B2 there (`null` for an
    absent key), which is a structural change, not a term edit.
  - **CS-7a-2 (stage T, after CS-7b-STATE; parallel with CS-7b-CARD):** the native credential row
    consumer at `OVERVIEW:196-200` (contract B1, with `nativeLineShown`); the generic absence
    decision (contract B2 steps 2 and 3: `keyAbsent`, `overviewStatusStatesKeyAbsence`); the
    OVERVIEW.spec cases of B1 and B2, and the in-place migration of `OVERVIEW.spec:735` to the
    literal `•••• 8f21` (B1 `saved`, line shown). Checking owner of AS-8.
  - **CS-7b-STATE (stage T opener; after CS-3, and after CS-4, CS-5 and CS-6 have finished their
    checks):** the STATE wording, `NativeCredential`, `statesKeyAbsence` and
    `statusStatesKeyAbsence`, `nativeCardProvenance`, `nativeOverviewCredential`,
    `nativeDrawerSubtitle`; STATE.spec (T-02) under the "A1 test migration" contract (§7.5),
    including the three `home-missing` fixtures that #1798 added (`STATE.spec:899`, `:912`, `:927`).
  - **CS-7b-CARD (stage T, after CS-4 and CS-7b-STATE; parallel with CS-7a-2):** Rule O at
    `CARD:648`; "Used by {n}: {names}" (:250-259, :663-665); "Add key" (:706-708); the retry name
    (:308); `cardAriaLabel`; CARD.spec (T-01, T-25), including the in-place migration of
    `CARD.spec:1006` to the literal A2 text of that fixture.
  - **CS-7b-DRAWER (after the stage T gate, CS-6 and CS-7a-2):** Rule O in `subtitle()`; contracts
    C1, C2, C4 and B2 step 3 (`[keyAbsent]`, nullable `credentialLabel()`); DRAWER.spec (T-04,
    T-25). **Owner of the T-04 migration** (§7.5 "A1 test migration"): `DRAWER.spec:148`, `:102`,
    `:298-299`.
  - **CS-7b-PAGE (runs last; after CS-5, CS-7b-CARD, CS-7b-DRAWER and CS-7a-2):** contract A3 at
    `PAGE:543`; `PAGE:1556` (re-resolved, #1798 added four lines) "CLI subscription" → "CLI sign-in"; PAGE.spec (`PAGE.spec:593`, see
    CS-8 T-21 note; `PAGE.spec:640` and `:2008`, §7.5 "A1 test migration").
- **Required copy changes (round 1, Gate 2 finding 3). All are mandatory. Owner: CS-7a-1.**

  | File | Lines | Change |
  | --- | --- | --- |
  | ADVH | :61-62, :203, :234-235 (`task-description.md:193-195`) | "stored key" → "saved key". "Delete connection" (:200) and "Delete {name} for good?" (:234) keep "Delete": the object is the connection (P4, `task-description.md:140`) |
  | ADV | :60, :62 (`task-description.md:187,189`) | "stored" → "saved" |
  | CKEY | :79 (round 2, N-1; E-50) | Hide "You confirm before anything changes." for `homeAccount: 'homeMissing'`, as for `'unknown'`. No new sentence. Spec: a `homeMissing` home without a key shows no "You confirm" sentence, "Save key" saves with no prompt, and no "Activate key" or "Use active account" renders |
  | CONFIRM | :171, :190, :283 (P4; re-resolved, #1798 added three lines at :73-75) | "delete", "deletes", "deleted" with a key as the object → "remove", "removes", "removed". Keep the different Codex-home effects and the RPC identifiers (R-13 AC3) |
  | HINT | :30 (row A5, `task-description.md:260`) | `key: 'Codex API key'` → `'OpenAI API key'` (P10). Design example `design-spec.md:317-319` ("A Codex (API) key") puts a connection name in place of the key name; P10 wins |
  | HINT | the sentence `A {{ text.key }} is saved.` (template, about :92) | "A OpenAI API key" has the wrong article. Put the article in the copy record (for example `keyPhrase: 'An OpenAI API key'` and `'A Gemini API key'`) |
  | HINT | :106-110 | The link keeps the full connection name (Q-08). The hint sentence keeps its method words, "still uses your ChatGPT sign-in" (:31, K-31). The R-14 counts exclude the hint (`task-description.md:536`), so the independent C2 method (AD-06) also stays |

  **Not in this table (N-2):** the term "No key saved" at `LABELS:50`, `DRAWER:312`, `DRAWER:330`
  and `CREDS:310`. PR #1798 already made it, so the two terms no longer disagree in `main`.

  T-09 (`codex-connection-confirmation.spec.ts`) and T-10 (`sibling-key-hint.component.spec.ts`)
  are **mandatory** impact checks: update affected assertions in place. Q-03 still limits the
  wizard to the key-state term.
- **Kept contracts:** code identifiers, test ids and RPC names do not change (R-13 AC3).
  `CONNECTION_DISPLAY_NAMES` does not change. The sibling hint keeps full names (Q-08).
- **Failure behavior:** Rule 6 of the matrix holds: no unreadable or unavailable path shows
  "No key saved", "Needs key" or "Add key" (contract A2 `unreadable`/`unavailable`, B1, C1).
- **Verification seam:** parity T-01..T-10, T-14, T-16, T-24 spec updates, each keeping an
  equivalent assertion (R-25 AC2), plus the T-25 negative assertions. **T-21 belongs to CS-8
  only.** The per-state cases are in §7.5, "Test ownership". The 27 test sites that depend on
  the old `credential` string (20 STATE.spec lines, 4 DRAWER.spec lines in 3 sites, and 4 further
  rendered-text sites) follow the explicit contracts T-02 (CS-7b-STATE), T-04 (CS-7b-DRAWER) and
  the per-spec owners in §7.5, "A1 test migration" (round 2, restarted). Minimum contract cases:
  STATE.spec maps every row of the A1 table and asserts that no `nativeCardProvenance` value
  matches `/\bsaved\b/i`; CARD.spec asserts that a native M-03 card shows no `card-subtitle` and
  no "Pay-as-you-go" (no fall-through to `LABELS:83`), and that a generic M-01 card with a key and
  no time shows no key-place text; DRAWER.spec asserts that a native M-03 drawer and an
  `openai-codex` drawer without an account show an empty subtitle (not "API key · No key saved",
  the kind-switch text at `DRAWER:312` since #1798, and not "OAuth").
  **Round 2 cases (findings 1 and 2):**
  - STATE.spec (CS-7b-STATE): the pinned A1 branches next to G1, C1 and C15 (contract A1); both
    `nativeLineShown` values of `nativeOverviewCredential` for every key fact; `nativeDrawerSubtitle`
    returns `null` for C2, C16 and C18 (all three `INACTIVE_KEY` variants) and "Key saved on this
    machine" for C3 and C7; C15 (missing-key `home-signed-out`) gives `none`, D1 `null`, D2 `null`
    with the line shown, C2 `null`, and C16 (saved `home-signed-out`) gives `Key •••• demo`, D1
    `null`, D2 `•••• demo`. N-1: the `home-missing` fixtures without a key (`STATE.spec:899`,
    `:912`) give `none`, `statusStatesKeyAbsence` true, C2 `null`, D1 `null`, D2 `null` with the
    line shown and `No key saved` when displaced; the saved fixture (`STATE.spec:927`) gives
    `Key •••• demo` (no payer), D1 "Key saved on this machine", D2 `•••• demo`.
  - OVERVIEW.spec (CS-7a-2): the B1 rendered outcomes and the B2 "effective status" outcomes,
    listed under contracts B1 and B2. Each asserts the absence or unreadable text **once** across
    the status line and the Credential row, and never "No key saved" under "Needs key".
  - DRAWER.spec (CS-7b-DRAWER): the subtitle is empty for the three `INACTIVE_KEY` variants on
    every tab, and is "Key saved on this machine" for the `activation-failed` drawer.

### CS-8 — E2E selector migration (MODIFY)

| File | Line | Today | Change |
| --- | --- | --- | --- |
| `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-drawer.reach.ts` | :84-85 | `card()` filters by `hasText: name` | Filter by `has:` a `provider-card-details-trigger` whose accessible name matches `^{escaped name}: ` (AD-12). `openCardDrawer` at :114 then works for paired cards |
| `.../settings/settings-providers.e2e.spec.ts` | :45, :47 | `'Claude (subscription)'`, `'Codex (subscription)'` through `openCardDrawer` | No edit after the helper change. The drawer title check `toContainText(card)` stays valid (full name in the title, R-05 AC2) |
| `.../settings/settings-visual.e2e.spec.ts` | :1205-1209 (uses entry :58 `'Claude (subscription)'`), :1238-1242 | inline `hasText: entry.card` | Use the shared `card()` helper |
| `.../onboarding/onboarding-ready-visual.e2e.spec.ts` | :484-487 | inline `hasText: 'Claude (subscription)'` | Use the accessible-name locator, or `ptah-provider-connection-card[data-connection-id="claude-cli"]` |
| `.../settings/settings-reachability.table.ts` | :1602-1607 | `connection-credential-storage` contains "(stored on this machine)" | **T-21, owner CS-8 only (round 1).** Not a wording-only edit: row A1 removes the parenthetical at `OVERVIEW:211` (`task-description.md:173`). Keep the masked hint assertion (:1602-1604). Replace :1605-1607 with: `connection-drawer-subtitle` (`DRAWER:85`) has the text "Key saved on this machine", and `connection-credential-storage` does not contain "on this machine" (no repeated place). The two unit assertions that pin the same row change the same way: `PAGE.spec:593` (owner CS-7b-PAGE) and `OVERVIEW.spec:523` (owner CS-7a-1) expect `•••• 8f21`. A wording-only edit would either fail or reward the duplicate place |
| `apps/ptah-electron-e2e/src/design-preview/settings-providers-cards.shot.ts` | :129-146 | reads marks inside each card | Also record, for each `provider-vendor-group`, the group name and whether its `provider-mark-svg` holds an svg. Sub-cards report `hasSvg: false` by design |

No change needed (verified): `apps/ptah-electron-e2e/src/docs-screenshots/workspace-settings.shot.ts:49`
(`hasText: 'Custom'` matches the custom single card, which keeps its badge);
`docs-screenshots/providers.shot.ts:8-10`, `docs-videos/providers.flow.ts:13-15`,
`docs-videos/_harness/video-fixtures.ts:83` (`.first()` still finds a `provider-connection-card`;
the captured content changes); `settings-reachability.table.ts:1683` (the test id still exists).

Visual baselines (parity T-20: `settings-visual.e2e.spec.ts:58, :218`,
`onboarding-ready-visual.e2e.spec.ts:484-486`) need new images. That needs an authorized e2e run,
which belongs to the `visual-review` phase or CI, not to an implementation lane.

---

## 5. Integration architecture

### 5.1 Data flow

```
ProvidersSettingsStateService (CORE, untouched, A-02)
  connections() ──► settingsProviderConnections(…, { includePairs: true })   PAGE:1087-1094
                ──► orderConnectionsByPair(list, activeId())                 CS-2 (Q-06)
  = connections()                                                            PAGE:1084
  ──► filter by `${name} ${id}`  = shownConnections()                        PAGE:1394-1401
  ──► groupConnectionsByPair()   = connectionGridItems()                     CS-2, CS-5
  ──► @for item
        group  ──► ptah-provider-vendor-group (vendorLabel, markProviderId)  CS-1
                     └─ projected: connectionCard template (subCardLabel)    CS-4
        single ──► connectionCard template (subCardLabel = null)             CS-4
  card (detailsRequested) ──► openDrawer(id) ──► ptah-connection-detail-drawer (mark via CS-3)  CS-6
```

### 5.2 State lifetime and ownership

- No new state. Every new value is a `computed` of signals the page already reads.
- `ProviderVendorGroupComponent` is stateless. It lives as long as its `@for` key
  (`group:{apiId}`) is present.
- The card's new values (`isSubCard`, `signInMethod`, `markId`) are pure functions of its inputs.
- The state service, its RPC calls and its caches do not change (A-02, N-13, R-20 AC2).

### 5.3 Trust boundaries

- The group and the new card values handle display strings and provider ids only. No key, token,
  hint or account value passes through a new path. `NativeCredential` (CS-7 contract A1) holds
  the same masked hint that today's `credential` string holds (Codex validates it at
  `STATE:751`; Gemini passes the host's masked hint, `STATE:371-372`, `:674`), and it reaches the
  same two surfaces (`CARD:648`, `OVERVIEW:199`).
- Marks are TypeScript path data drawn by attribute bindings (`provider-mark.component.ts:50-53`).
  No markup is parsed. No `.svg` file is added (R-09 AC2). No new art (R-09 AC1).
- Test fixtures use synthetic values only (R-20 AC3). No lane reads a real key or token file (R-26 AC2).

### 5.4 Rollback

- One revert of the task commits restores the flat list.
- Partial reversals: Q-06 (restore the inner comparator, CS-2, and revert `PAIRS.spec:43,58` and
  `PAGE.spec:2146-2150`). L-1 sub-card well: the `variant` and `border` bindings **and** the
  inset trigger radius (CS-4 template change 2), plus the CS-4 case 1 assertions on
  `data-variant`, `data-border` and the radius class. AD-12: the shared helper **and** the three
  inline call sites (CS-8), plus a re-check of the visible-label contract, because the old
  `hasText` locator needs the full name in the visible card text, which sub-cards no longer show.
  The L-10 glyph fallback is not a reversal path in this task: the orchestrator stripped it (DC-1).

### 5.5 Second host: the onboarding "ready" step

- **Caller:** `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.ts:14-18` imports
  `ProvidersSettingsComponent` from `@ptah-extension/chat/settings-embed`
  (`libs/frontend/chat/src/settings-embed.ts:16`), and renders `<ptah-providers-settings [requestedDrawer]="drawerRequest()" />`
  inside `@defer (on immediate)` at :165-166. The Settings shell is the other host
  (`settings.component.html:71-76`).
- **Effect of the grouping:** The grouping is inside `ProvidersSettingsComponent`, with no input
  or flag. So the onboarding step shows the same three vendor groups, the same sub-cards and the
  same marks as Settings. This plan adds no host-specific branch.
- **No onboarding source change:** `settings-embed.ts` keeps its exports.
  `ProviderVendorGroupComponent` is a private import of the page (CS-5), so the embed contract
  does not change. The onboarding page passes only `requestedDrawer`, which CS-5 does not touch.
- **Width:** The step is about 400 px wide (N-06, `ready-settings-step.page.ts:166`). The group
  adds 12 px of padding on each side, so each sub-card is about 376 px wide. That is under the card's
  26 rem container query, so the sub-cards use the existing narrow layout: status, action and
  badge move under the provenance line (A-29). The removed lead column gives back 40 px (design §3.4).
- **Acceptance:** `R-23 AC3` needs an Electron screenshot of this step that shows a group header
  and two sub-cards with no horizontal scroll and no cut label. That is a `visual-review` run record.
- **Tests:** `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.spec.ts` is in
  parity T-23 ("check each one"). **Owner: CS-5 (round 1).** CS-5 creates the grouping that could
  break it. Edit it only if it asserts the flat card structure.
  `onboarding-ready-visual.e2e.spec.ts:484-487` is already in CS-8.
- **Assumption AS-6:** The onboarding project name is `@ptah-extension/onboarding`, and the spec
  above makes no assertion on the flat structure. Check: read `libs/frontend/onboarding/project.json`
  and `grep` the spec for `provider-connection-card` and `connections-grid`.

### 5.6 Observability

- New test ids: `provider-vendor-group`, `provider-vendor-group-header`, `provider-vendor-group-name`,
  `card-mark`, `card-sign-in-method`, `connection-drawer-mark`. Existing ids keep their elements.
- `data-face="sub-card"` on the face and `data-variant` / `data-border` on the surface card show
  the form in the DOM.
- The design-preview inventory (CS-8) writes `cards-inventory-after.json` for an exact before and
  after comparison with `cards-inventory-before.json`.

---

## 6. Architecture-level quality requirements

### 6.1 Style budget

- `ProviderVendorGroupComponent`: no `styles`. Utilities only.
- `ProviderConnectionCardComponent`: one added rule, renamed and re-indexed rules. Net ≤ +0.3 KB on
  a block of about 1.6 KB. Far under the 10 KB warning. This corrects design §12.2, which says
  the block shrinks: the lead column stays for single cards, with the mark or the initials tile
  (DC-1, DC-3). The net change is small and positive, not zero.
- Net new component style for the whole task: about +0.3 KB, all in the card. The group adds 0 bytes.
- No new token, no new color, no new card recipe (design §4).
- The CI renderer `build` job is the measurement (`R-24 AC1`). No local build.

### 6.2 Bundle rule

- `R-24 AC2`: no file in the eager settings route imports `BRAND_MARKS`. The new imports are
  `ProviderMarkComponent` (imports only `PROVIDER_BRAND_ART`, E-07) and `PROVIDER_BRAND_SLUGS`
  through the eager-safe barrel (E-09).
- The Providers page renders inside `@defer` in both hosts (E-36), so the card, the group and the
  drawer additions land in deferred chunks, not in the `initial` bundle.
- `R-24 AC3` (initial bundle size before and after, same CI configuration) cannot be produced in
  this phase. The `completion` phase reads the renderer `build` job log of the pull-request CI run
  and of the latest `main` run, and records both values. The expected result is no change.

### 6.3 Accessibility floors

- Text ≥ 12 px, targets ≥ 32 px, focus outline 2 px (N-07). The sub-card trigger keeps the 2 px
  inset ring, now with the inset radius.
- Color only on the dot, mark, spine and badges (N-08). Group header text is `text-base-content`.
- Marks are `aria-hidden` (R-22 AC3). The group has the vendor word as its accessible name
  (R-22 AC2). Each trigger `aria-label` starts with the full name (R-16 AC1). Inline action names
  keep the full name (R-16 AC2).
- Visible label "API" is part of the trigger's accessible name "Claude (API): …". That keeps
  WCAG 2.5.3 (Label in Name) for the trigger. The sibling hint keeps full visible names (Q-08).

### 6.4 Keyboard contract

- No new tab stop. No `tabindex`. No focus trap. DOM order is the keyboard order.
- Connections section order (F-01): catalog hint button, filter input, Connect provider, Connect
  Codex (when shown), Retry providers (when shown), Clear filter (when shown), then for each grid
  item: a group adds its API sub-card stops, then its Subscription sub-card stops; a single card
  adds its own stops. This is the order of **eligible** stops. A stop exists only when its state
  allows it: "Add key" needs M-03, and the sibling hint link needs a readable saved key (G-19).
  So one fixture cannot hold both on the Codex pair (CS-5 case 8 uses two runs).
- Stops inside one sub-card or single card (F-02): trigger, inline action, scope row (no hint),
  hint link, scope row (with hint). The scope row is not bound today (A-26).
- Drawer focus return stays on the recorded opener (D-08, R-19 AC4). Nesting does not change
  `document.activeElement` capture or the restore query (E-33).
- **Codex key block in the drawer (round 2, N-3; E-50).** This task adds no stop there, but two
  #1798 facts bind every focus or disabled-state assertion on it. (1) Cancel is a stop only when
  `canCancel()` is true (`CKEY:103-105`, `:166-167`): it is absent in the M-03 form that opens by
  itself until the user types or shows the key. A focus-order list for that form has no Cancel
  entry. (2) The retry or "Check again" button (`CKEY:68-70`) stays a stop while busy. A test
  asserts `aria-disabled="true"` and `aria-busy="true"` on it, never `disabled`. Contract D,
  "Control facts from #1798", lists the stops of the M-03 form in DOM order. CS-5 case 8 is not
  affected: it lists the Connections section only.

---

## 7. Handoff for decomposition

### 7.1 Required skills

- `angular-developer` (loaded by this lane), `tailwind-css-patterns` for the utility classes.
- Lane policy also names `ui-ux-designer` and `angular-frontend-patterns` for UI work.
  `ui-ux-designer` is available. **`angular-frontend-patterns` is not in this session's skill
  list** (reported as missing).
- Agent fit: `frontend-developer` for CS-1..CS-7, `senior-tester` for the new tests,
  `visual-reviewer` for Electron captures.

### 7.2 Complexity

Medium-high. 8 units (CS-7 in six bound sub-steps), 2 new files, 5 core source files, 11 wording
files, about 20 spec or e2e files. The risk sits in CS-4 (two forms in one component, AD-06) and
in the CS-7 state-matrix contracts (Rule O, contracts A to D).

### 7.3 Dependency order (a graph, not batches)

```
IP-1 merge of origin/main (#1798) ── DONE: the branch is at 45c09c4a64, which contains #1798
Wave 1 (file-disjoint): CS-1 group · CS-2 pairs · CS-7a-1 wording · CS-8 e2e (owns T-21)
CS-2 + CS-7a-1 ──► CS-3 state (+ folded STATE:324) ──► CS-4 card ──┐
                                               └──► CS-6 drawer   │ CS-4 ∥ CS-6
CS-1 + CS-2 + CS-4 ─────────────────────────────────► CS-5 page   │ CS-5 ∥ CS-6
── Stage T: the NativeCredential type change and both production readers (round 2) ──
CS-3 + CS-4 + CS-5 + CS-6 (checks finished) ──► CS-7b-STATE ──┬──► CS-7b-CARD (reader CARD:648)
                                                              └──► CS-7a-2 (reader OVERVIEW:199)
                                                    CS-7b-CARD ∥ CS-7a-2
CS-7b-STATE + CS-7b-CARD + CS-7a-2 ──► stage T gate (joint check, see below)
── After stage T ──
stage T gate + CS-6 + CS-7a-2 ──► CS-7b-DRAWER (owns the T-04 migration)
CS-5 + CS-7b-CARD + CS-7b-DRAWER + CS-7a-2 ──► CS-7b-PAGE (runs last)
last writer of each shared spec ──► tests phase (§7.5)
```

**File safety.** Wave 1 is file-disjoint **only because CS-8 alone owns T-21** and the harness
files (§7.4). After CS-2, CS-3 owns STATE and its spec. CS-4 and CS-6 then write disjoint
card and drawer pairs and can overlap. CS-5 follows CS-1, CS-2 and CS-4 and can overlap CS-6.
Each CS-7b sub-step serializes on its own file pair after that pair's structural owner. No
other lane edits the same spec at the same time. **One writer per spec at a time:** DRAWER.spec
is written by CS-6, then CS-7b-DRAWER, then the tests phase; CS-7b-STATE never edits it.

**Stage T (round 2, finding 7).** CS-7b-STATE replaces `credential: string` (`STATE:422`), which
breaks both production readers (`CARD:648`, `OVERVIEW:199`) and two test files (`STATE.spec`, 20
lines since #1798; `DRAWER.spec:148`) until they migrate. The six further rendered-text sites
(§7.5) fail when their producer's text changes. So the type change and both readers form one
verification stage:

1. CS-7b-STATE starts only after CS-4, CS-5 and CS-6 have finished their checks. No structural
   lane then runs a card, page or drawer check against the new type.
2. The CS-7b-STATE lane checks only what compiles without the readers:
   `--runTestsByPath` STATE.spec and `npx eslint` on its two files. It does **not** run the chat
   `tsc` projects: `CARD:648` and `OVERVIEW:199` do not match the new type until CS-7b-CARD and
   CS-7a-2 finish.
3. CS-7b-CARD and CS-7a-2 then edit the two readers in parallel (disjoint file pairs). Each lane
   runs only its own spec and `eslint`.
4. **Stage T gate** (the coordinator, or the last of the three lanes): STATE.spec, CARD.spec and
   OVERVIEW.spec together, plus `npx tsc --noEmit` for `libs/frontend/chat/tsconfig.lib.json` and
   `tsconfig.spec.json`. All must pass before CS-7b-DRAWER starts.
5. **Deferred checks (known red window).** From CS-7b-STATE until their owners finish, nobody runs
   DRAWER.spec (fails at `:148`, `:102`, `:298-299`) or PAGE.spec (fails at `:640`, `:2008`).
   DRAWER.spec runs after CS-7b-DRAWER, jointly with OVERVIEW.spec. PAGE.spec runs after
   CS-7b-PAGE. The coordinator's inner loop on `@ptah-extension/chat` waits for CS-7b-PAGE.

**Why the wording is split (corrected in round 1).** Design §12.3 says only that steps 1 and 5
are disjoint from each other, which is true (`design-spec.md:829,834,836`; DC-4 withdrawn). The
split exists because the wording work and steps 2-4 edit the same four file pairs.

**Verification staging (round 1, Gate 2 finding 7).** File independence does not mean that
the checks pass independently. Where a check needs a string from another unit, either the
wording edit is folded into the structural owner, or the check runs after its producer:

| Check | Needs | Resolution |
| --- | --- | --- |
| CS-3 case 2 (equality with `LABELS:74,93` and `authModalityLabel('cli')`) | CS-7a-1 LABELS, `STATE:324` | `STATE:324` folded into CS-3. CS-3 starts after CS-7a-1 |
| CS-4 CLI-text and de-duplication cases (2, 3, 5, 7) | "CLI sign-in" from `STATE:324` and LABELS | CS-4 starts after CS-3, which is after CS-7a-1 |
| CS-4 cases that need final C1/C3 strings ("Needs key", "Add key") | CS-7b-STATE, CS-7b-CARD | Those assertions belong to CS-7b-CARD, not CS-4 |
| OVERVIEW native credential row | CS-7b-STATE presenters | CS-7a-2 after CS-7b-STATE, checked at the stage T gate |
| CARD.spec native C2 cases (`CARD.spec:1006`), STATE.spec (T-02) | the new type and the `CARD:648` reader | Stage T gate, after CS-7b-STATE, CS-7b-CARD and CS-7a-2 (round 2) |
| DRAWER.spec (T-04 at `:148`, `:102`, `:298-299`; C1, C2, B2) | stage T, CS-7a-2 consumer, CS-7b-DRAWER | CS-7b-DRAWER after the stage T gate; DRAWER.spec and OVERVIEW.spec run jointly after it (round 2) |
| PAGE integration cases (drawer text inside the page, `PAGE.spec:593`, `:640`, `:2008`) | CS-7b-CARD, CS-7b-DRAWER, CS-7a-1, CS-7a-2 | CS-7b-PAGE runs last of the CS-7b steps. **Round 2:** CS-7b-CARD is now a listed predecessor |
| T-21 (`settings-reachability.table.ts`) | CS-7a-1 (`OVERVIEW:211`), CS-7b-DRAWER (D1 text) | CS-8 edits the file in wave 1. Lanes do not run e2e; the check runs in `visual-review` or CI after all producers |

**Integration point IP-1 (#1798). Done (round 2, restarted).** PR #1798 edits the same cards,
key blocks and copy (`context.md:37-39`; for example `task-description.md:164-165`). It merged
into `main`, and the task branch fast-forwarded from `bd923c4171` to `45c09c4a64`. No lane had
started, so no lane edit raced the merge. Every citation in this plan is against `45c09c4a64`.
If `main` moves again before dispatch, the coordinator merges `origin/main` only between waves,
when no lane is active, and re-checks the STATE, CKEY and CONFIRM ranges of contracts A to D.

### 7.4 File ownership

| File | Units |
| --- | --- |
| `PROV/provider-vendor-group.component.ts` (+ spec) | CS-1 |
| `PROV/connection-pairs.ts` (+ spec) | CS-2 |
| `PROV/provider-connection-card.state.ts` (+ spec) | CS-3, then CS-7b-STATE (owns the type change and the T-02 migration of all 20 lines, plus the two `home-missing` fixtures that inherit `add`; round 2) |
| `PROV/provider-connection-card.component.ts` (+ spec) | CS-4, then CS-7b-CARD |
| `PROV/providers-settings.component.ts` (+ spec) | CS-5, then CS-7b-PAGE |
| `PROV/connection-detail-drawer.component.ts` (+ spec) | CS-6, then CS-7b-DRAWER. CS-7b-DRAWER owns the T-04 migration (`DRAWER.spec:148`, `:102`, `:298-299`); CS-7b-STATE never edits this spec (round 2) |
| `PROV/connection-drawer/overview-tab.component.ts` (+ spec) | CS-7a-1 (wording, nullable `credentialLabel`), then CS-7a-2 (B1 consumer, B2 absence decision, `OVERVIEW.spec:735`) |
| LABELS, CREDS, GKEY, CKEY, SCOPE, WIZARD, HINT, CONFIRM, ADV, **ADVH** (`connection-drawer/advanced-tab.component.html`) (+ specs) | CS-7a-1 |
| `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.spec.ts` (check, edit only if needed) | CS-5 |
| e2e harness files including `settings-reachability.table.ts` (**T-21**), design-preview shot | **CS-8 only** |
| New test cases in the shared specs (§7.5 "Test ownership") | `tests` phase, after the last writer of each spec |

### 7.5 Complete file list

**Create**

- `libs/frontend/chat/src/lib/settings/providers/provider-vendor-group.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-vendor-group.component.spec.ts`

**Modify — source**

- `libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts`
- `libs/frontend/core/src/lib/services/connection-credential-labels.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/setting-scope-row.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts` (key-state term only)
- **Mandatory (round 1; no longer conditional):** `libs/frontend/chat/src/lib/settings/providers/sibling-key-hint.component.ts`,
  `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts`,
  `libs/frontend/chat/src/lib/settings/providers/connection-drawer/advanced-tab.component.ts`,
  `libs/frontend/chat/src/lib/settings/providers/connection-drawer/advanced-tab.component.html` (ADVH)

**Modify — tests**

- `libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts` (T-11, Q-06)
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts` (T-02)
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts` (T-01, T-25)
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts` (T-03, F-01 new)
- `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts` (T-04, T-25)
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts` (T-05, D-30 new)
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts` (T-06, T-25)
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.spec.ts` (T-07, T-25)
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts` (T-08, T-25, R-15 AC5)
- `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts`,
  `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.stored-key.spec.ts` (T-14)
- `libs/frontend/chat/src/lib/settings/providers/setting-scope-row.component.spec.ts` (T-24)
- `libs/frontend/core/src/lib/services/connection-credential-labels.spec.ts` (T-16)
- Mandatory impact check, update in place: `codex-connection-confirmation.spec.ts` (T-09),
  `sibling-key-hint.component.spec.ts` (T-10); `connection-drawer/advanced-tab.component.spec.ts`
  where it asserts a changed string
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-drawer.reach.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-visual.e2e.spec.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/onboarding/onboarding-ready-visual.e2e.spec.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-reachability.table.ts` (T-21)
- `apps/ptah-electron-e2e/src/design-preview/settings-providers-cards.shot.ts`
- Check, then edit only if it asserts the flat card structure:
  `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.spec.ts` (T-23, section 5.5)

**No change (stated)**

- `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.ts` and
  `libs/frontend/chat/src/settings-embed.ts` (the embed contract stays, section 5.5)

- `libs/shared/src/lib/providers/connection-display-names.ts` (N-03)
- `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.ts` and `brand-slugs.spec.ts` (AD-09)
- `provider-brand-art.vendored.ts`, `brand-marks.vendored.ts`, `scripts/brand-icons.manifest.json` (R-09 AC1)
- The seven Command Center files (AD-09)
- `libs/frontend/core/src/lib/services/providers-settings-state.service.ts` (A-02)

**A1 test migration (round 2, finding 5; restarted against `45c09c4a64`).** A `grep` of `PROV`
finds the readers of `NativeCardState.credential`: production `CARD:648` and `OVERVIEW:199`, and
tests `STATE.spec` (20 literal lines since #1798) and `DRAWER.spec:148`. Six further rendered-text
assertions depend on today's string. **No assertion disappears:** every fixture stays, and each
string expectation is replaced in place. **One writer per spec.**

| Spec | Sites (re-resolved at `45c09c4a64`) | Count | Migration owner | Contract |
| --- | --- | --- | --- | --- |
| STATE.spec | `:340`, `:365`, `:434`, `:502`, `:515`, `:528`, `:703`, `:719`, `:730`, `:762`, `:778`, `:802`, `:816`, `:832`, `:847`, `:862`, `:941`, `:970`, `:982`, `:995` | 20 | CS-7b-STATE | T-02 |
| STATE.spec, inherited | `:899`, `:912` (`home-missing` fixtures that spread `add`, `:712-724`; no literal of their own) | (2 fixtures) | CS-7b-STATE | T-02, through `:719` |
| DRAWER.spec | `:148` (`.credential` reader); `:102`; `:298-299` | 3 sites, 4 lines | CS-7b-DRAWER | T-04 |
| OVERVIEW.spec | `:735` | 1 | CS-7a-2 | "Other rendered assertions" below |
| CARD.spec | `:1006` | 1 | CS-7b-CARD | same |
| PAGE.spec | `:640`, `:2008` | 2 | CS-7b-PAGE | same |
| **Total** | | **27 sites** + 2 inherited fixtures | | |

The restart brief counted 26 sites (19 + 1 + 6). The merge added one literal STATE.spec line
(`:941`, `home-missing` with a saved key), so the count is 27. The three STATE.spec lines after the
inserted fixtures moved by +52 (old `:918`, `:930`, `:943` → `:970`, `:982`, `:995`).

*Contract T-02. Owner: CS-7b-STATE (it owns the type change).* Retain all 20 literal fixtures and
the two inherited `home-missing` fixtures. Replace each `credential` string in place with the
expected `NativeCredential`. Add
`statusStatesKeyAbsence` to the `row()` default (`STATE.spec:333-349`, `false`) and to the `ready`
fixture (`STATE.spec:696-711`, `false`). In the same test body, pin `nativeCardProvenance` (C2),
`nativeOverviewCredential(state, true)` and `(state, false)` (D2, line shown and displaced), and
`nativeDrawerSubtitle` (D1) on the Overview and the Models & Tiers tabs. The blocked-main loop
(`STATE.spec:948-960`) spreads `...expected`, so it pins the same facts in the `isDriver` form.
It also runs the three `home-missing` fixtures, whose `blockedMain` follows `isDriver`
(`STATE:861`).
`HINT` is the Gemini fixture hint; Codex uses `•••• demo` (`STATE.spec:684`). "Key saved" below
means "Key saved on this machine".

| Line | Fixture (and the fixtures that inherit it) | `credential` → | `statusStatesKeyAbsence` | C2 | D2 shown / displaced | D1 (Overview) | Distinction kept in its own field or block |
| --- | --- | --- | --- | --- | --- | --- | --- |
| :340 | Gemini `row()` default: G2, G3, G4, G5, G6, G8, G9 (three rows) | `{ key: 'saved', hint: HINT, payer: true, inactive: false }` | `false` | `Key ${HINT} · pay-as-you-go` | `HINT` / `HINT` | Key saved | — |
| :365 | G1 `needs-key` | `{ key: 'none', hint: null, payer: false, inactive: false }` | **`true`** | `null` | `null` / `No key saved` | `null` | Status "Needs key", action "Add key" |
| :434 | G7 `credential-rejected` | `{ key: 'saved', hint: HINT, payer: false, inactive: false }` | `false` | `Key ${HINT}` | `HINT` / `HINT` | Key saved | Rejection: status "Credential rejected", action "Replace key", last check "Failed 1 min ago: Google rejected the key" (`:431-436`) |
| :502 | G10 `key-unreadable` | `{ key: 'unreadable', hint: null, payer: false, inactive: false }` | `false` | `null` | `null` / `Saved key unreadable` | `null`; Models & Tiers "Saved key unreadable" | Status `KEY_UNREADABLE_TEXT`, warning icon |
| :515 | G11 `check-unavailable` | `{ key: 'unavailable', hint: null, payer: false, inactive: false }` | `false` | `Key status unavailable` | `null` / `null` | Key status unavailable | Status "Check unavailable", `usedBy` loading |
| :528 | G13 `disabled` | `{ key: 'hidden', hint: null, payer: true, inactive: false }` | `false` | `Pay-as-you-go` | `null` / `null` | `null` | Status "Not available on this host", `usedBy` hidden |
| :703 | Codex `ready`: `checking`, `active`, C4, C5, C6 saved | `{ key: 'saved', hint: '•••• demo', payer: true, inactive: false }` | `false` | `Key •••• demo · pay-as-you-go` | `•••• demo` / `•••• demo` | Key saved | — |
| :719 | Codex `add`: C1, C15, and the S1 `home-missing` no-key fixtures `:899`, `:912` (`:941` spreads `add` but overrides `credential`) | `{ key: 'none', hint: null, payer: false, inactive: false }` | **`true`** | `null` | `null` / `No key saved` | `null` | C15: state `home-signed-out`, last check "Codex home is signed out" (`:870-875`) |
| :730 | Codex `inactive`: C2, C16, C18 | `{ key: 'saved', hint: '•••• demo', payer: false, inactive: true }` | `false` | `Key •••• demo` | `•••• demo` / `•••• demo` | **`null`** (all three) | Inactivity: status "Key not active", action "Activate key"; C16 and C18 last checks (`:883`, `:892`) |
| :762 | C3 `activating` | `{ key: 'saved', hint: '•••• demo', payer: false, inactive: false }` | `false` | `Key •••• demo` | `•••• demo` / `•••• demo` | Key saved | Status "Switching home…" |
| :778 | C7 `activation-failed` | `{ key: 'saved', hint: '•••• demo', payer: false, inactive: false }` | `false` | `Key •••• demo` | `•••• demo` / `•••• demo` | Key saved | Failure: status "Activation failed", last check "Failed: Codex could not switch to this key" |
| :802 | C8 `credential-rejected` | `{ key: 'saved', hint: '•••• demo', payer: false, inactive: false }` | `false` | `Key •••• demo` | `•••• demo` / `•••• demo` | Key saved | Rejection: status "Credential rejected", action "Replace key", last check "Failed: OpenAI rejected the key" |
| :816 | C9 `not-installed`, saved | `{ key: 'saved', hint: '•••• demo', payer: false, inactive: false }` | `false` | `Key •••• demo` | `•••• demo` / `•••• demo` | Key saved | Status "Not installed", last check "Codex not found" |
| :832 | C10 `home-unknown`, saved | `{ key: 'saved', hint: '•••• demo', payer: false, inactive: false }` | `false` | `Key •••• demo` | `•••• demo` / `•••• demo` | Key saved | Status "Check failed", last check "Could not read the Codex home" |
| :847 | C11 `key-unreadable` | `{ key: 'unreadable', hint: null, payer: false, inactive: false }` | `false` | `null` | `null` / `Saved key unreadable` | `null`; Models & Tiers "Saved key unreadable" | Status `KEY_UNREADABLE_TEXT`, warning icon |
| :862 | C12 `api-active-unsaved` | `{ key: 'external', hint: null, payer: true, inactive: false }` | **`false`** (explicit, contract A1) | `Pay-as-you-go` | `null` / `null` | `null` | External account: status "API key active, not saved in Ptah", action "Save key", last check "Home uses an API key" |
| :899 (inherits `:719`) | S1 `home-missing`, no key, `homeAccount: 'homeMissing'` | `{ key: 'none', hint: null, payer: false, inactive: false }` (from `add`) | **`true`** (from `add`) | `null` | `null` / `No key saved` | `null` | Real "Used by": `usedBy` count 2 (`:907`), not the `add` count 0 |
| :912 (inherits `:719`) | S1 `home-missing` through `reason: 'home-missing'`, no key, `usedByCount: null` | same as `:899` | **`true`** | `null` | `null` / `No key saved` | `null` | The branch runs ahead of `home-unknown`; `usedBy` loading (`:922`) |
| :941 | S1 `home-missing`, saved (`:927`) | `{ key: 'saved', hint: '•••• demo', payer: false, inactive: false }` | `false` | `Key •••• demo` | `•••• demo` / `•••• demo` | Key saved | Status "Not checked", action "Check connection", `usedBy` count 2 (`:936-944`); never "Needs key" next to a saved key |
| :970 | C6 external | `{ key: 'external', hint: null, payer: true, inactive: false }` | `false` | `Pay-as-you-go` | `null` / `null` | `null` | External account: last check "Confirmed just now"; D3 A9-4 (contract D1 step 1) |
| :982 | C14 `host-unsupported` (the `!input.hostSupported` branch) | `{ key: 'hidden', hint: null, payer: false, inactive: false }` | `false` | `null` | `null` / `null` | `null` | Status "Not available on this host", `usedBy` hidden |
| :995 | C17 `api-active-confirmed` | `{ key: 'external', hint: null, payer: true, inactive: false }` | `false` | `Pay-as-you-go` | `null` / `null` | `null` | External account: status "Using active account", last check "Confirmed just now" |

CS-7b-STATE also adds one **new** case (not a migration): C9 with `keyStatus: 'missing'` gives
`none`, `statusStatesKeyAbsence` `false`, and D2 `No key saved` with the line shown.

*Contract T-04. Owner: CS-7b-DRAWER, a different owner (it is the drawer spec writer after
CS-6).* At `DRAWER.spec:148`, a comparison of DOM text with the new object cannot pass. The
handoff is serialized: CS-7b-STATE changes the type and does not edit DRAWER.spec; CS-7a-2 makes
the Overview render the B1 text; then CS-7b-DRAWER migrates. **Joint completion check:**
DRAWER.spec and OVERVIEW.spec run together after CS-7b-DRAWER (§7.3, stage T step 5).

| Line | Fixture | Today | Migrated assertion (literal, not derived from `native`) |
| --- | --- | --- | --- |
| `DRAWER.spec:148` | `gemini-api`, saved, hint `sentinel-hint`, rejected check; the native line shows (`:147`) | `toBe(native.credential)` | `connection-credential` text is `sentinel-hint` (B1 `saved`; Gemini passes its hint unchanged, contract A1). Add: `connection-drawer-subtitle` is "Key saved on this machine" (C1) |
| `DRAWER.spec:102` | `codex-api`, saved, hint `SENTINEL`, "Connected" | `'API key · pay-as-you-go'` | `SENTINEL` fails the Codex hint check (`STATE:751`), so B1 gives `null`: assert that `connection-credential` is absent |
| `DRAWER.spec:298` | generic api-key, unreadable | subtitle `'API key · Stored key unreadable'` | Subtitle "Saved key unreadable" (C2 generic, M-04) |
| `DRAWER.spec:299` | same | `connection-credential-storage` "Could not read the stored key." | B2 generic unreadable gives `null`: the row is absent. Keep the case's never-list at `DRAWER.spec:303` unchanged (it already holds both "No key stored" and "No key saved"), and assert the unreadable text once on Overview |

*Other rendered assertions of the same string (not `.credential` readers), each migrated in place
by the writer of its spec:* `OVERVIEW.spec:735` → `•••• 8f21` (CS-7a-2); `CARD.spec:1006` →
`Key ···· 8f21 · pay-as-you-go`, with the same hint characters as today (CS-7b-CARD);
`PAGE.spec:640` codex-api row → no `card-subtitle` (C2 `none`), and the other two rows follow
LABELS row A4 and AD-06 (CS-7b-PAGE); `PAGE.spec:2008` → contains `Pay-as-you-go` and not
`API key ·` (CS-7b-PAGE).

**Test ownership (rewritten in round 1, Gate 2 finding 6).** The `tests` phase (agent
`senior-tester`) owns every row below. It starts on a spec only after the **last** writer of that
spec in §7.4 has finished, so no new case races a structural or wording edit. Rows cite the
parity inventory rows that the review names (`implementation-plan-review.md:73-81`); the tester
reads each cited `parity-inventory.md` row before writing the case.

| Required coverage | Spec(s) | Concrete cases |
| --- | --- | --- |
| S-35, S-46-49, F-15 | PAGE.spec | Activation-failed routing; scope change and timeout; all three "Check again" paths; the Save, Add and Replace destinations; focus early returns versus scheduled focus |
| G-08, G-18-20 | PAGE.spec, GKEY.spec, CKEY.spec | Wizard connected ids (the explicit R-18 AC1 exception); native block controls and their negatives; the full Codex home guard: missing, installed, busy, account and consumer type, including an **absent home** and a **system-only consumer** (`decisions.md:101-104`); unknown-account retry. Antigravity stays independent of the Codex home |
| D-08, D-17, D-30, D-33, D-35-37 | PAGE.spec, DRAWER.spec, OVERVIEW.spec, block specs | Keep the three neighboring opener assertions and the Overview order. Add "Used by" states and links, both native focus sequences, retry routing, and the stale drawer session and write guards. R-19 AC5: the three focus-return cases next to each other, with a focus assertion right after the drawer closes and before the card reopens (`decisions.md:108-110`) |
| K-07, K-11, K-35-37 | CREDS.spec, GKEY.spec, CKEY.spec | Validation identity, form clearing and preservation, combined guards, focus and announcements |
| F-01, T-25, R-25 AC3 | PAGE.spec, CARD.spec, DRAWER.spec | Keep the full two-groups-plus-single order and the unreadable negatives. Add one case table that covers: the eligible single ids (mark or initials); both drawers of every pair (AD-09 mark); the initials fallback on card **and** drawer; and M-01 to M-13 by applicable card, drawer tab and consent state (table CS-7-T). Assert R-14 AC1 **and** AC2 (modality word once) on the counted text (CS-4 case 3) |
| R-15 AC4 | DRAWER.spec | M-04 native: Overview, Credentials, Models & Tiers for `gemini-api` and `codex-api`, each view stating the unreadable read once. **Round 2, added to the same three-tab assertion:** M-04 native with the route status `check-failed` (native line displaced, `OVERVIEW:322`): on Overview the status "Check failed" stays and the Credential row "Saved key unreadable" is the one statement of the cause (D1 empty); Credentials and Models & Tiers do not change. M-05: "Key status unavailable" on every tab and no D2 repeat. M-02: a local server with a saved optional key states it once (D1) on every tab |
| R-15 AC5 | **CKEY.spec** (block only) and **DRAWER.spec** (combined; round 2) | **CKEY.spec, block alone** (its fixture mounts only the block, `CKEY.spec:68-89`, providers at `:72-82`): before consent (M-10: home `apiKey`, no saved key, `activeAccountConfirmed` false): neutral text, "Save key" field path, "Use active account" when `canConsent()`, and no Cancel until the draft has text (`CKEY:103-105`); no "No key saved" (no false absence). A read error still wins over the M-10 branch. After consent (M-11): A9-4 text, "Save a key in Ptah", "Stop using the active account". **Billing negative, scoped:** before consent, the status block `codex-api-key-status` (`CKEY:34-54`) contains no current-account claim: no "{name} uses …", no "OpenAI bills {name} runs to that account" and no `codex-api-key-billing`. The save warning `codex-api-key-warning` (`CKEY:71-80`) describes future billing, stays, and is outside the negative: assert that it is present for home `apiKey` (`CKEY:75`). **DRAWER.spec, combined D1 + D3:** the codex-api drawer on the Credentials tab with the real `CodexApiKeyBlockComponent` rendered (the block's providers as in `CKEY.spec:72-82`): for M-10, M-11, M-01, M-09 (all three `INACTIVE_KEY` variants), M-03 and both `home-missing` branches (N-1), assert every visible D1 + D3 pair: D1 empty for M-03, M-09, M-10, M-11 and `home-missing` without a key; "Key saved on this machine" for M-01 and `home-missing` with a saved key (D3 "Not active", no "Activate key"); no fact stated in both D1 and D3; and for M-03 the block shows the key field with "Save key", no "Add key" (E-49; "Add key" is the card stop only) and no Cancel while the draft is empty and the key is hidden (`CKEY:103-105`, `:166-167`); after the test types a key, Cancel renders. **Billing negative in this combined case:** the same scope as in CKEY.spec, the status block only, current-account claims only |
| R-15 AC1 | GKEY.spec | Exactly one billing sentence, "Pay-as-you-go: Google bills this key's usage to its API account.", in each block state |

Regression runs and invariants, even when the spec does not change: T-13 and T-15 full-name
runs (R-05 AC3); keep T-12; keep the T-17 and T-18 invariants. **T-23 owner: the `tests` phase**
inspects **all** T-23 callers listed at `parity-inventory.md:386`, not only the onboarding spec
(which CS-5 checks first, §5.5).

### 7.6 Checks per project

CLI lanes run focused checks only. They never run `npm run verify`, `nx`, or a build, serve, dev,
e2e or package target.

| Project | Lane check |
| --- | --- |
| `@ptah-extension/chat` | `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath <changed specs>`; `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`; `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json`; `npx eslint <changed files>` |
| `@ptah-extension/core` | `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/connection-credential-labels.spec.ts`; `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json`; `npx eslint <changed files>` |
| `@ptah-extension/webview-e2e-harness` | `npx eslint <changed files>`; `npx tsc --noEmit --project <harness tsconfig>` (AS-4). No e2e run |
| `ptah-electron-e2e` | `npx eslint apps/ptah-electron-e2e/src/design-preview/settings-providers-cards.shot.ts` |
| `@ptah-extension/ui` | No change, no check |
| onboarding (AS-6) | Only if its spec changes: `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.spec.ts` |

Coordinator only, after the lanes finish: `npm run verify -- --related -p @ptah-extension/chat,@ptah-extension/core`,
then `npm run verify -- -t lint,typecheck -p @ptah-extension/chat,@ptah-extension/core,@ptah-extension/webview-e2e-harness`,
then `npm run verify -- -t typecheck-templates -p ptah-extension-webview` (template change), and
`node scripts/check-home-paths.mjs` on the committed text (R-26 AC1). Pull-request CI is the full
gate (`R-24 AC1`, `R-25 AC4`).

### 7.7 Items this phase could not close

| Item | Owner |
| --- | --- |
| C-1 and C-2 | Closed: orchestrator ruling `aa957298` keeps the initials fallback and exact equality (DC-1, DC-2) |
| R-24 AC3 bundle size record | `completion` phase, from CI logs |
| AS-2 narrow layout inside a group at the minimum track | `visual-review` phase |
| AS-7 | **Closed in round 2:** verified contract E-47 and contract A1 |
| AS-8 (residual: no other Overview element states an absent key; contract B2) | CS-7a-2, before its edit, with both "effective status" outcomes tested |
| N-1 `home-missing` state (#1798) | **Closed in round 2:** mapped onto M-03 and M-01 (table CS-7-T, "N-1 mapping"); A1, B1, C1 and T-02 rows added; CS-7a-1 owns the `CKEY:79` condition |
| N-2 term already in `main` (#1798) | **Closed in round 2:** removed from CS-7a-1; parity rows K-02, T-04, T-06 and T-25 corrected |
| N-3 conditional Cancel and busy retry (#1798) | **Closed in round 2:** §6.4, contract D "Control facts from #1798", CS-5 case 8 and R-15 AC5 |
| R-23 AC3 onboarding "ready" step at about 400 px (section 5.5) | `visual-review` phase |
| Visual baselines (T-20) | `visual-review` phase or CI, authorized e2e run |
| Missing-logo report: Sakana, Requesty (initials fallback under AD-07), Gemini and Kimi product marks | `completion` phase (R-10 AC3) |
