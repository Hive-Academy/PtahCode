# Design spec: separate Gemini API and Codex API connection cards (#1732)

Gate 1.7 input. Owner of the F1.2 state-to-field table, the F5.1 label strings and the D-14 hint copy.
Prototype: [prototype/index.html](prototype/index.html) ([README](prototype/README.md)).
Paths use the [source key](parity-inventory.md#source-key) (`P/`, `D/`, `C/`, `U/` ...).

## 1. Design system applied

No new design system. The authority is the Settings rev 2 target (`docs/design-system/settings/README.md`,
`settings-design-spec.md`) and the renderer tokens:

| Source | Used for |
| --- | --- |
| `apps/ptah-extension-webview/tailwind.config.js` daisyUI themes `ptah-glass` (default, `src/index.html:2`) and `ptah-glass-light` | colours `base-100/200/300`, `base-content`, `--bcm`, `primary`, `success`, `warning`, `error`, `info`, `--state-ink-*`, radii |
| `libs/frontend/ui/src/lib/tokens/ptah-tokens.css` | `--ptah-space-*`, `--ptah-gap-*`, `--ptah-text-*`, `--ptah-control-h-*`, `--ptah-card-grid-min-wide: 27rem`, `--ptah-card-grid-gap: 0.75rem` (:547-548) |
| `apps/ptah-extension-webview/src/styles.css:247-252` | `--surface-0..3`, `--surface-border(-strong)` |
| Components (reused, none new in the UI lib) | `ptah-surface-card` (compact, tone, spine), `ptahBadge`, `ptahButton` (primary / ghost / link, `tone="danger"`), `ptahIconButton`, `ptah-field` + `ptahInput`, `ptah-alert`, `ptah-native-tab-group`, native drawer, `ptahCardGrid variant="wide"` |

## 2. Audience and goals

| Audience | Goal | Design answer |
| --- | --- | --- |
| Key owner (pays per token) | Choose the key as payer before a run; see spend | Own card, own badge "API key", billing subtitle, usage-only dashboard card |
| Plan user (Antigravity / ChatGPT) | Never bill a key by accident | CLI cards carry no key editor; a hint (D-14) points to the API card, never switches |
| Codex user with one home | Understand that both Codex cards share one account | Explicit "Activate key" / "Sign in with ChatGPT" with confirmation naming the loser; both cards refresh |
| Role and lane operator | See which roles each payer serves | Used By per id; blocked assignments stay visible with a repair link |

## 3. Current-state evidence

| Fact | Evidence |
| --- | --- |
| Gemini key editor mounted inside the Antigravity drawer | `D/credentials-tab.component.ts:136-150` (`@if (connection().id === 'antigravity-cli') <ptah-antigravity-api-key-block />`) |
| Codex key editor mounted under ChatGPT sign-in | `D/credentials-tab.component.ts:174-199` |
| Drawer view chosen by id `openai-codex` | `D/credentials-tab.component.ts` `view()` (≈ :413-415) |
| Codex drawer says "Provider sign-in" | `P/connection-detail-drawer.component.ts:23,238,249` (`oauth` kind) |
| Claude API row is prepended in front of registry rows | `C/providers-settings-state.service.ts:740-751` |
| Sort moves only the active card; pairs are not kept together | `P/providers-settings.component.ts:870-884` |
| Grid: auto-fill tracks of 27 rem, gap 0.75 rem | `P/providers-settings.component.ts` `ptahCardGrid variant="wide"`; `ptah-tokens.css:547-548` |
| Card states, labels, tones, one inline action | `P/provider-connection-card.state.ts` (`connectionStateLabel`, `connectionCardTone`, `primaryConnectionAction`) |
| Card face: avatar, name, provenance + "Used by N", status, one action, modality badge | `P/provider-connection-card.component.ts:132-300` |
| Key block a11y: `role="status"` loading, `role="alert"` errors, `aria-pressed` reveal, `aria-label` confirm group | `D/codex-api-key-block.component.ts:37-48,74-107` |
| Focus returns to the card trigger after a card check | `P/providers-settings.component.ts:1277-1298` |
| Dashboard already has a key usage-only view model: "API key · pay-as-you-go" | `U/plan-limits/provider-limit-card.view-model.ts:320,370-407,446-447` |
| #1764 helper `codexSignInLabels` not on this base | `git grep codexSignInLabels libs` = 0 hits (D-9 path b applies unless #1764 merges first) |

## 4. Connections grid layout

### 4.1 Order

A new constant `CONNECTION_PAIRS` defines three pairs. API card first is the default order only (matches today's Claude API first); the active card leads its pair (rule 2):

| Pair | Default first (API key) | Default second (sign-in) |
| --- | --- | --- |
| Claude | Claude API `anthropic` | Claude (Subscription) `claude-cli` |
| Gemini | Gemini API `gemini-api` | Antigravity `antigravity-cli` |
| Codex | Codex API `codex-api` | OpenAI Codex `openai-codex` |

Rules (F1.1):

1. Default order: Claude pair, Gemini pair, Codex pair, then the other connections in registry order.
2. Active first: the pair that holds the active connection moves to the top, the active card first and its partner directly after. This holds when the active card is the sign-in card (then the sign-in card leads and the API card follows). Other pairs keep the default order. Grid legend / caption sentence: "Pairs: by default the API card comes first, then its sign-in card. The active card leads its pair, also when it is the sign-in card, and that pair moves to the top."
3. The filter matches name or id per card (`P/providers-settings.component.ts:1082-1089`, unchanged). A filter may show one card of a pair; no ghost partner.
4. Both cards of a pair always render, even with no key, login or runtime. A card that only offers setup (state `not-configured`) is excluded from "N configured" (existing `connections-count`).

### 4.2 Responsive widths (Electron)

| Container width | Columns (27 rem tracks) | Pair placement |
| --- | --- | --- |
| < 27 rem (onboarding 400 px, narrow sidebar) | 1 | Partner directly below |
| 27-54 rem (Electron min window ≈ 784 px with nav) | 1 | Partner directly below |
| 54-81 rem (1168 px window) | 2 | Each pair on one row (default API first; the active card leads its pair) |
| ≥ 81 rem (1920 px) | 3 | Pairs flow 3 per row; order still pairwise |

Card below 26 rem wide (container query, same breakpoint as the existing `row-split` variant): the status, action and badge row moves under the provenance line, left-aligned, and the hint row follows it.

Blocked status (G12, C13, O3, and any blocked partner), at every width: the right-hand cluster keeps only the inline action and the badge. The full status "Main agent · Needs attention · {state label}" gets its own full-width line under the provenance line (grid column 2 to end, `text-xs font-medium text-base-content`, warning icon `text-state-need` 14 px), before the hint row. At 1168 px (two 27 rem tracks) the line never shares the cluster, so it cannot wrap into the credential line. Under 26 rem it follows the moved status row.

At 3 columns a pair can break across rows. Accepted: order and adjacency in reading order are preserved; the grid stays the shared `ptahCardGrid` (no new layout primitive).

## 5. Card anatomy (gemini-api, codex-api)

Reuses `ptah-provider-connection-card` unchanged in structure (≤ 80 px):

| Slot | Gemini API | Codex API | Token / source |
| --- | --- | --- | --- |
| Avatar | "GA" | "CA" | `connectionInitials`, tone `connectionAvatarTone(id)`; 32 px, `rounded`, `text-xs font-bold` |
| Name | Gemini API | Codex API | `text-sm font-semibold text-base-content` |
| Provenance line | `API key ···· 8f21 · pay-as-you-go · Used by 2 · Used for: Main agent, Memory curator` | same pattern | `text-xs text-base-content-muted`; hint from host `keyHint` only |
| Status (right) | dot + label from the state table (§6) | same | dot `h-2 w-2 rounded-full`; text stays `text-base-content` |
| One inline action | per state (§6) | per state (§6) | `ptahButton variant="ghost"`, height `--ptah-control-h-xs` |
| Modality badge | `API key` | `API key` | `ptahBadge appearance="outline"` |
| Tone / spine | per state | per state | `connectionCardTone`, `connectionCardSpine` |
| Hint row (CLI cards only, §8) | — | — | third line, `text-xs`, info icon + link button |

## 6. State-to-field table (F1.2)

Fields: **Status** = card status label (and Overview "Readiness"); **Dot** = dot / card tone; **Credential** = subtitle
start and Overview "Credential"; **Last check** = Overview "Last check"; **Action** = the one inline card action
(the drawer holds all others); **Used By** = count behaviour; **Main** = eligible in the main-agent picker.

### 6.1 Gemini API (`gemini-api`)

| # | State | Evidence | Status | Dot / tone | Credential | Last check | Action | Used By | Main |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| G1 | Not configured (missing) | slot `antigravity` absent | Needs API key | warning / warning, spine | API key · No key saved | — | Add API key | count shown, 0 | no ("Needs an API key") |
| G2 | Key saved, not checked | slot stored, no `lastCheck` | Not checked | muted / neutral | API key ···· 8f21 · pay-as-you-go | Never | Check connection | shown | yes |
| G3 | Checking (verifying) | own check running | Checking… | info pulse / neutral | API key ···· 8f21 · pay-as-you-go | previous value | none | shown | yes |
| G4 | Ready | `auth:checkConnection` ok | Connected | success / neutral | API key ···· 8f21 · pay-as-you-go | `Checked 2 min ago` | none | shown | yes |
| G5 | Ready and selected | ready + effective driver | Active for main agent | success / primary, spine | same | same | none | shown | current |
| G6 | Auth checked on open | agy ACP checks the key at session open | Key checked on open | muted / neutral | same | `Deferred until a session opens` | Check connection | shown | yes, with note "Gemini checks the key when a session opens" |
| G7 | Key rejected | native rejection at check, open or later (F3.3) | Credential rejected | error / error | API key ···· 8f21 · rejected | `Failed 1 min ago: Google rejected the key` | Replace key | shown; rows stay | no ("Key rejected") |
| G8 | Runtime missing | agy not installed | Not installed | muted / neutral | API key ···· 8f21 · pay-as-you-go (key stays editable) | `agy not found` | Check again | shown | no ("Install agy") |
| G9 | ACP method unsupported / timeout | agy lacks `gemini-api-key`, or probe timeout | Check failed | error / error, spine | same | `Failed: agy did not offer API-key sign-in` / `Timed out` | Retry | shown | no |
| G10 | Unreadable key store | `keyUnreadable` (precedes presence) | Could not read the stored key. | warning icon / neutral | API key · Stored key unreadable | unchanged | Retry | shown | no |
| G11 | Key status read failed | `auth:getApiKeyStatus` rejects | Check unavailable | muted / neutral | API key · Status unavailable | unchanged | Retry | Loading/Retry (no false 0) | no |
| G12 | Selected but blocked | driver = `gemini-api`, any of G1, G7-G11 | Main agent · Needs attention · {state label} | warning / warning, spine | per row | per row | the row's action | shown | current, flagged |
| G13 | Disabled (host lacks native support) | host capability off | Not available on this host | muted / neutral | API key · pay-as-you-go | — | none | hidden | no |

### 6.2 Codex API (`codex-api`) — shared home (F4)

Home account kind comes from App Server `account/read` (kind only; it cannot identify a key).

| # | State | Evidence | Status | Dot / tone | Credential | Last check | Action | Used By | Main |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | Not configured | slot `codex` absent, home `chatgpt` (signed-out home: C15) | Needs API key | warning / warning, spine | API key · No key saved | — | Add API key | 0 | no |
| C2 | Key saved, home uses ChatGPT (inactive) | slot stored + home `chatgpt` (F4.1) | Key not active | muted / neutral | API key ···· 3c7a · not active | `Home signed in with ChatGPT` | Activate key | shown; Codex CLI lane counted on OpenAI Codex | no ("Activate the key first") |
| C3 | Activating | `loginWithApiKey` running | Switching home… | info pulse / neutral | API key ···· 3c7a | — | none | unchanged until result | no |
| C4 | Key saved, checking | own check running | Checking… | info pulse / neutral | API key ···· 3c7a · pay-as-you-go | previous | none | shown | yes |
| C5 | Ready | home `apiKey` + Ptah key saved + Ptah activation marker (§9) + check ok | Connected | success / neutral | API key ···· 3c7a · pay-as-you-go | `Checked just now` | none | shown, incl. Codex CLI lane | yes |
| C6 | Ready and selected | C5 or C17 + driver | Active for main agent | success / primary, spine | the underlying row's credential: C5 `API key ···· 3c7a · pay-as-you-go`; a selected C17 keeps `API key · Active in Codex, not saved in Ptah` (no masked hint) | the underlying row's last check | none | shown | current |
| C7 | Activation failed | login error, key stored (partial success) | Activation failed | error / error, spine | API key ···· 3c7a · saved, not active | `Failed: Codex could not switch to this key` | Retry (re-reads the home, then opens Credentials with the confirm for that home: A on `chatgpt`, F on `apiKey`, H on `signedOut`; never A unless the read is `chatgpt`; `unknown` lands on C10 and starts no login. Activation is a login) | shown | no |
| C8 | Key rejected | `account/login/start` or first request rejects (F4.4) | Credential rejected | error / error | API key ···· 3c7a · rejected | `Failed: OpenAI rejected the key` | Replace key | shown | no |
| C9 | Runtime missing | Codex App Server not installed | Not installed | muted / neutral | key status kept | `Codex not found` | Check again | shown | no ("Install Codex") |
| C10 | Home unreadable / timeout (home `unknown`) | `account/read` throws or times out | Check failed | error / error, spine | key status kept (`API key ···· 3c7a · saved` or `API key · No key saved`) | `Could not read the Codex home` | Retry (in place). No Activate key while the home is unknown. Save stores only, no login. Remove uses confirm I | shown, attribution "unknown" | no |
| C11 | Unreadable key store | `keyUnreadable` | Could not read the stored key. | warning icon / neutral | API key · Stored key unreadable | unchanged | Retry | shown | no |
| C12 | API key active, not saved in Ptah | home `apiKey`, slot absent (F4.9) | API key active, not saved in Ptah | warning / warning, spine | API key · Active in Codex, not saved in Ptah | `Home uses an API key` | Save key | shown | no until the user saves + activates a key or confirms "Use the active API account" (drawer) |
| C13 | Selected but blocked | driver = `codex-api` with C1-C3, C7-C12, C15, C16, C18 | Main agent · Needs attention · {state label} | warning / warning, spine | per row | per row | row action | shown | current, flagged |
| C14 | Disabled (host) | capability off | Not available on this host | muted / neutral | — | — | none | hidden | no |
| C15 | Home signed out, no key | `account/read` ok, no account; slot absent | Needs API key | warning / warning, spine | API key · No key saved | `Codex home is signed out` | Add API key (Save opens confirm H) | 0 | no |
| C16 | Home signed out, key saved | `account/read` ok, no account; slot stored | Key not active | muted / neutral | API key ···· 3c7a · not active | `Codex home is signed out` | Activate key (confirm H) | shown | no ("Activate the key first") |
| C17 | Using the active API account | home `apiKey`, slot absent, user confirmed E (non-secret per-home flag; cleared when `account/read` stops reporting `apiKey`, on Save, or on "Stop using the active account") | Using active account | success / neutral | API key · Active in Codex, not saved in Ptah (no masked hint) | `Confirmed just now` | none | shown, incl. Codex CLI lane | yes |
| C18 | Key saved, home on another API account | home `apiKey`, slot stored, no Ptah activation marker (external login) | Key not active | muted / neutral | API key ···· 3c7a · not active | `Home uses another API account` | Activate key (confirm F) | shown | no |

Confirm E never writes the secret slot and never imports the key (F4.9). C17 is not C5: the card and drawer show no masked hint and never the text "API key saved".

### 6.3 Partner rows that change (CLI cards)

| # | Card | State | Status | Action | Hint |
| --- | --- | --- | --- | --- | --- |
| A1 | Antigravity | any state, Gemini key saved, card "selected" (§8.1) | unchanged | unchanged | D-14 hint row |
| O1 | OpenAI Codex | home uses ChatGPT, key saved, card selected | unchanged | unchanged | D-14 hint row |
| O2 | OpenAI Codex | home uses API key (after activation, or external) | Home uses an API key | Sign in with ChatGPT | none (state names Codex API) |
| O3 | OpenAI Codex | O2, O4, O5 or O6 and selected | Main agent · Needs attention · {state} on its own full-width line (§4.2) | Sign in with ChatGPT (O4: Retry; O6: Check again) | none |
| O4 | OpenAI Codex | home `unknown` because `account/read` throws or times out (C10 only) | Check failed · credential `ChatGPT sign-in · Could not read the Codex home` | Retry (in place) | none |
| O6 | OpenAI Codex | Codex App Server not installed (C9) | Not installed (muted dot) · credential `ChatGPT sign-in · Codex not found` | Check again (in place) | none |
| O5 | OpenAI Codex | home `signedOut` (C15, C16; result of confirm C) | Sign-in required (warning dot, spine) · credential `ChatGPT sign-in · signed out` | Sign in with ChatGPT (no confirm: no account is displaced) | none |

Precedence on a card: blocked-main > unreadable key > state row > D-14 hint. A newer failure overrides an older success
until a later success (existing `applyRecordedCheck`). Saving a key never shows "Connected" without a check (F1.2).

## 7. Label strings (F5.1)

Derived from the provider id only (never from billing metadata).

| Surface | `antigravity-cli` | `gemini-api` | `openai-codex` | `codex-api` |
| --- | --- | --- | --- | --- |
| Card name | Antigravity | Gemini API | OpenAI Codex | Codex API |
| Card modality badge | CLI | API key | ChatGPT | API key |
| Card subtitle (no key / sign-in detail) | CLI sign-in · Antigravity CLI | API key · pay-as-you-go | ChatGPT sign-in · plan | API key · pay-as-you-go |
| Main-agent picker option | Antigravity · CLI sign-in | Gemini API · API key | OpenAI Codex · ChatGPT sign-in | Codex API · API key |
| Used By row (role → connection) | Antigravity (CLI sign-in) | Gemini API (API key) | OpenAI Codex (ChatGPT) | Codex API (API key) |
| Route label (main-agent summary, session header) | Antigravity · CLI sign-in | Gemini API · API key | OpenAI Codex · ChatGPT | Codex API · API key |
| Drawer heading | Antigravity | Gemini API | OpenAI Codex | Codex API |
| Drawer subtitle (replaces "Provider sign-in", D-9) | CLI sign-in · Antigravity CLI | API key · Stored locally / No key stored / Stored key unreadable | ChatGPT sign-in · {account} or ChatGPT sign-in | API key · Stored locally / Not active / Active in Codex, not saved in Ptah |
| Overview "Authentication mode" | CLI sign-in | Gemini API key | ChatGPT sign-in | OpenAI API key |
| Overview "Credential" (replaces "Provider sign-in session") | Managed by the Antigravity CLI | per §6 | Signed in with ChatGPT · {account} | per §6 |
| Billing line | Billed to your Antigravity plan | Billing: API key · pay-as-you-go. Google bills this key's usage. | Billed to your ChatGPT plan | Billing: API key · pay-as-you-go. OpenAI bills this key's usage. |
| Dashboard / plan-limit title | Antigravity | Gemini API · API key · pay-as-you-go | OpenAI Codex | Codex API · API key · pay-as-you-go |

## 8. D-14 hint (closes N-1)

### 8.1 Definitions

| Question | Decision |
| --- | --- |
| "Selected" | The CLI id is used in the scope Settings shows: the effective main-agent driver, OR an effective background-role pin (setup, memory curator, enhancement), OR a named agent assignment. Implementation: at least one confirmed Used By entry of that kind (main agent, role pin, named agent). System CLI lanes (the enabled Codex CLI lane) stay in Used By and move with the home (F6.2), but never satisfy this condition on their own. While Used By is loading or failed, no hint. |
| Key condition | Sibling slot status `stored` (`hasKey === true`). |
| Unreadable key | No hint (state unknown; the API card already shows the unreadable row with Retry). |
| Codex blocked vs hint (shared home) | If the home uses an API key, OpenAI Codex shows O2/O3 (blocked state with its own copy) and no hint. The hint shows only when the home is confirmed ChatGPT. Signed-out (O5), unknown (O4) or missing Codex (O6): no hint. |
| Disappears when | key removed, key unreadable, CLI no longer used (switch to the API provider), or home not ChatGPT. |
| Action | "Open Gemini API" / "Open Codex API" opens that drawer on Credentials. No assignment or account change. |

### 8.2 Copy and placement

| Place | Antigravity | OpenAI Codex |
| --- | --- | --- |
| Card hint row (third line, under provenance) | ⓘ A Gemini API key is saved. Antigravity still uses your CLI sign-in. [Open Gemini API] | ⓘ A Codex API key is saved. OpenAI Codex still uses your ChatGPT sign-in. [Open Codex API] |
| Drawer Overview + Credentials, top (`ptah-alert tone="info" compact`) | **Gemini API key saved.** Antigravity uses your CLI sign-in and never bills the key. To bill the key, choose Gemini API for the main agent or a role. [Open Gemini API] | **Codex API key saved.** OpenAI Codex uses your ChatGPT sign-in and never bills the key. To bill the key, choose Codex API and activate the key. [Open Codex API] |
| Old key-editor location, always (F2.1 link) | Gemini API key: moved to the Gemini API connection. [Open Gemini API] | Codex API key: moved to the Codex API connection. [Open Codex API] |

The always-present pointer row is replaced by the alert when the hint condition holds (one message per place).
Hint link: `ptahButton variant="link" size="xs"`; icon `Info` 14 px, colour `text-info` (6.38:1 dark, 4.81:1 light).

## 9. Codex shared-home interaction (one `CODEX_HOME` = one account until #1733)

Home kind (from `account/read`, kind only): `chatgpt`, `apiKey`, `signedOut` (read ok, no account), `unknown` (read throws, times out, or the App Server is missing). Known owner: Ptah writes a non-secret activation marker when its own `account/login/start` with the saved key succeeds, and clears it on logout, ChatGPT sign-in, or any re-read that no longer reports `apiKey`. Home `apiKey` without the marker is an owner Ptah cannot confirm (F4.7). The marker means only "Ptah last completed an API login in this home". `account/read` reports the kind, not the key, so the marker does not prove that the saved key is still the billed account after an external API-to-API swap (another tool logs the home into a different API key); C5 copy therefore says "Connected", never "billed to this key".

Confirm rule: every `account/login/start` with `apiKey` (save, replace, activate, C7 retry) and every ChatGPT sign-in that displaces an API or unknown account opens a confirm that names who pays next. Cancel stores nothing and starts nothing. Which confirm, by home:

| Home | Save / replace | Activate saved key | ChatGPT sign-in (OpenAI Codex) | Remove key |
| --- | --- | --- | --- | --- |
| `chatgpt` | A, or "Save without activating" (store only) | A | no confirm (no API account displaced; existing flow) | D |
| `apiKey` + marker | F | not offered (already active) | B | C (then `account/logout` once) |
| `apiKey`, no marker (C12, C17, C18) | F | F (C18) | B | I (no logout) |
| `signedOut` | H | H | no confirm (nothing displaced) | D (signed-out body) |
| `unknown` | store only, no login, no confirm | not offered | B (unknown body) | I (no logout) |

Confirm A is legal only when the home read is `chatgpt`. C7 Retry re-reads the home first and opens the confirm from the "Activate saved key" column: A (`chatgpt`), F (`apiKey`) or H (`signedOut`). On `unknown` it lands on C10 and starts no login.

| Step | User action | Codex API card | OpenAI Codex card |
| --- | --- | --- | --- |
| 0 | Home ChatGPT, no key | C1 Needs API key | Connected / Active |
| 1 | Save key in Codex API drawer, confirm per home (A, F or H) | C3 → C5 Connected (save = store + activate) | O2 Home uses an API key |
| 1b | Save when another account must be kept: choose "Save without activating" | C2 Key not active | unchanged |
| 2 | Return: OpenAI Codex drawer "Sign in with ChatGPT" on any `apiKey` or `unknown` home, with or without a Ptah key, confirm (§9.1 B), existing browser/device sign-in | C2 Key not active (key retained) or C1 (no key) | Connected |
| 3 | Codex API "Activate key", confirm A (ChatGPT home), H (signed out) or F (C18) | C3 → C5 | O2 |
| 4 | Remove active key, known owner (§9.1 C), `account/logout` once | C15 (home `signedOut`) | O5 Sign-in required, never Connected |
| 5 | Remove inactive key (§9.1 D) | C1, or C15 on a signed-out home | unchanged |
| 5b | Remove with owner unknown (§9.1 I): home `unknown`, or `apiKey` without marker | C10 (no key) or C12 | unchanged; no `account/logout` |
| 5c | C12 → confirm E | C17 Using active account (slot not written) | O2 |
| 5d | C17 → "Stop using the active account" | C12 (no logout) | O2 |
| 6 | External change detected on recheck | C12, C18, C2, C15 or C16 | O2, Connected or O5 |

Opening Settings, checking a card or picking a model never switches the home (F4). Every step re-reads `account/read`
and refreshes both cards, route, Used By, model offers and limits.

### 9.1 Confirmation copy (inline confirm group, `role="group"`, pattern of `D/codex-api-key-block.component.ts:93-107`)

| Id | Title | Body | Confirm | Cancel |
| --- | --- | --- | --- | --- |
| A | Switch this Codex home to the API key? | Codex keeps one account per home. This signs the home out of ChatGPT. OpenAI Codex stops working until you sign in with ChatGPT again, and OpenAI bills every Codex request from Ptah to this key's API account. Affected now: {Used By of OpenAI Codex}. | Activate key (warning) | Cancel |
| B | Switch this Codex home to ChatGPT? (home `unknown`: Sign this Codex home in with ChatGPT?) | Lead by home: `apiKey` + marker: "Codex keeps one account per home. Signing in with ChatGPT signs the home out of the API account of your saved key ···· 3c7a." `apiKey`, no marker: "… signs the home out of an API account that Ptah did not save" (C12, C17) or "did not activate" (C18). `unknown`: "Ptah could not read which account this Codex home uses. Signing in with ChatGPT replaces whatever account it uses now." Then: "From then on your ChatGPT plan pays for Codex." Key line: slot stored: "Your saved Codex API key stays in Ptah, not active; you can activate it again later." No slot: "Ptah has no saved key for that account, so there is no key to keep. To use an API key later, save one in Codex API." (`unknown`: no key line.) Then "Codex API stops working. Affected now: {Used By of Codex API}." | Continue to ChatGPT sign-in | Cancel (starts no sign-in; focus to Sign in with ChatGPT) |
| C | Remove the active Codex API key? | Ptah deletes the key and signs this Codex home out of it. Codex API stops. To use your plan, sign in with ChatGPT on OpenAI Codex. | Remove key (danger) | Cancel |
| D | Remove the saved Codex API key? | The key is not active. Your ChatGPT sign-in stays as it is. (Home `signedOut`: "The key is not active. The Codex home stays signed out.") | Remove key (danger) | Cancel |
| E (C12) | Use the API account already active in Codex? | Codex is signed in with an API key that Ptah did not save. Ptah cannot see which key it is and does not copy or save it. OpenAI bills Codex API runs to that account. | Use active account → C17 (no slot write, no login) | Cancel |
| F (home `apiKey`) | Replace the API account in this Codex home? | Codex keeps one account per home. It is signed in now with {the API account of your saved key ···· 3c7a \| an API account that Ptah did not save. Ptah cannot see which key it is \| an API account that Ptah did not activate. Ptah cannot see which key it is}. This key replaces it, and OpenAI bills every Codex request from Ptah to this key's API account. Affected now: {Used By of Codex API}. | Use this key (warning) | Cancel (nothing stored or started; entry stays in the field) |
| H (home `signedOut`) | Sign this Codex home in with the API key? | The Codex home is signed out. Ptah signs it in with this key, and OpenAI bills every Codex request from Ptah to this key's API account. OpenAI Codex stays signed out until you sign in with ChatGPT. | Activate key (warning) | Cancel |
| I (owner unknown) | Remove the saved Codex API key? | Ptah cannot confirm that this Codex home uses this key. Ptah deletes the key from Ptah only and does not sign the home out. {`unknown`: Check again after removal to see which account the home uses. \| `apiKey`: The home keeps the API account it uses now.} | Remove key (danger) | Cancel |
| G | Remove the Gemini API key? | Gemini API stops working. Antigravity keeps using your CLI sign-in. | Remove key (danger) | Cancel |

Progress and results (`role="status"` / `role="alert"`):

| Event | Copy |
| --- | --- |
| Activating | Switching this Codex home to the API key… |
| Activated (A) | Codex now uses the API key. OpenAI Codex is signed out. |
| Activated (F) | Codex now uses this API key. The previous API account is no longer used. |
| Activated (H) | Codex now uses the API key. OpenAI Codex stays signed out. |
| Removed, known owner (C) | Key removed and this Codex home signed out of it. OpenAI Codex needs a ChatGPT sign-in. |
| Removed (D) | Key removed. Your ChatGPT sign-in is unchanged. / Key removed. The Codex home stays signed out. |
| Confirmed E | Codex API now uses the API account already active in Codex. Ptah did not save a key. |
| Stop using active account | Codex API no longer uses the active API account. Codex was not signed out. |
| Saved on unknown home | Key saved. Ptah could not read the Codex home, so the key is not active. Check again, then activate it. |
| Activation failed, key stored | The key is saved, but Codex could not switch to it. The home still uses {ChatGPT / its previous account}. Retry, replace or remove the key. |
| Logout failed after delete | The key was deleted from Ptah, but Codex may still be signed in with it. Check again. |
| Ownership unknown on delete (I) | Key removed. Ptah could not confirm that Codex uses this key, so Codex was not signed out. |

## 10. Drawers

Tabs (existing `connectionDrawerTabs('api-key')`): **Overview & Used By**, **Credentials**, **Models & Tiers**.
No Accounts, no Advanced. Codex agent behaviour and sandbox controls live only on OpenAI Codex. Codex API shows a
link row "Agent behavior and sandbox: edited on OpenAI Codex. [Open OpenAI Codex]" and mounts no second editor (Q-2).

### 10.1 Credentials tab — key lifecycle (both drawers, moved blocks)

| State | Gemini API | Codex API | a11y |
| --- | --- | --- | --- |
| Loading | Checking for a stored key... | same | `role="status"` |
| Status read failed | Could not read the stored Gemini API key. [Retry] | Could not read the stored Codex API key. [Retry] | `role="alert"` |
| Unreadable | Could not read the stored key. [Retry] [Replace key] [Remove key] | same | `role="alert"` |
| None | No API key saved. Gemini API needs a key to run. + entry form | No API key saved. Codex API needs a key to run. + entry form | — |
| Stored | ● API key saved `···· 8f21` + billing line + [Replace key] [Remove key] | ● API key saved `···· 3c7a` · Active / Not active + billing line + [Activate key] (if not active) [Replace key] [Remove key] | dot `aria-hidden` |
| Editing | field "Gemini API key", hint "Stored encrypted on this device.", placeholder "Paste the API key", reveal toggle, [Save key] [Cancel] | field "OpenAI API key", placeholder "sk-...", warning line by home (ChatGPT: switches off the plan; API: "Saving a key replaces the API account this Codex home uses now. OpenAI bills every request to the new key's API account."; signed out: "Saving a key signs this Codex home in with it. …"; unknown: "Ptah could not read the Codex home, so the key is saved without activating it. Check again, then activate it."), each ending "You confirm before anything changes." except unknown; [Save key] [Save without activating] (ChatGPT home only) [Cancel] | reveal `aria-pressed`, label "Show API key"/"Hide API key"; Enter saves |
| Saving | Save key busy, one write | Save key busy | `aria-busy` |
| Save failed (`auth:setApiKey` refuses or throws) | Could not save the Gemini API key. Nothing was stored. Your entry is still in the field; try again. | Could not save the Codex API key. Nothing was stored and the Codex home was not changed. Your entry is still in the field; try again. | `role="alert"`, focus to the key field; no key material and no store error detail in the text |
| Using active account (C17) | — | ● Codex API uses the API account already active in Codex. "Active in Codex, not saved in Ptah. Ptah has no copy of that key and cannot see which key it is. OpenAI bills Codex API runs to that account." [Save a key in Ptah] [Stop using the active account] (ghost). Never "API key saved", never a masked hint | — |
| Remove confirm | §9.1 G | §9.1 C, D or I (by home, §9) | `role="group"` |

Codex Save opens the confirm of §9 for the home (A, F or H) before anything is stored; on an unknown home it stores only. Secondary ghost button "Save without activating" (store only, C2) exists only on a ChatGPT home, where it does not change who pays (Q-1).
Overview tab: status row (§6), last check, Used By list with role links, billing line, link "Open Antigravity" / "Open OpenAI Codex".
Models & Tiers: shared catalogue note "Same models as Antigravity. Usage and limits are tracked separately." (F5.3).

### 10.2 CLI drawers after the move

| Drawer | Credentials keeps | Credentials adds |
| --- | --- | --- |
| Antigravity | CLI sign-in session block, Check again | pointer row or D-14 alert (§8.2) in place of the key block |
| OpenAI Codex | ChatGPT sign-in block (browser / device flow, cancel), agent behaviour + sandbox (only editor) | pointer row or D-14 alert; home `apiKey`: alert "This Codex home uses an API key. Sign in with ChatGPT to use your plan." + confirm B; `signedOut`: alert "This Codex home is signed out. Sign in with ChatGPT to use your plan.", status "Signed out. Sign-in required.", sign-in without confirm; `unknown`: alert "Ptah could not read which account this Codex home uses. Retry before you sign in.", [Retry] then sign-in with confirm B (unknown body) |

## 11. Dashboard

| Surface | `gemini-api` / `codex-api` | Reuse |
| --- | --- | --- |
| Provider account card | Own card per id (not grouped with the CLI partner); title per §7; chip "Recorded by Ptah"; "Settings" link opens the matching drawer | `provider-account-grouping.model.ts` (`planOwnerProviderId` per id) |
| Plan-limit card | Usage only: `API key · Today $0.42 · 30 days $12.80`; empty: `API key · no spend recorded`; error: `API key · usage unavailable` + Retry; line "No plan limits for API keys. Showing usage only." | `apiKeyUsageOnly` (`provider-limit-card.view-model.ts:370-407`) |
| Codex home history | Footnote "Codex home total, all keys. Not split by key." | F8.3 |
| Selected | "Selected" chip only on the effective owner; partner keeps its reading, marked "Not active" when stale | `plan-limits-panel.component.ts:229-263` |

## 12. Interaction and state map

```
Grid card ─click─> Drawer (Overview)            Card inline action ─> runs in place (check/retry) or opens drawer on Credentials
Gemini API: None ─save─> Saved/Not checked ─check─> Connected | Rejected | Not installed | Check failed
            Stored ─replace─> Editing ─cancel─> Stored (focus: Replace key)   Stored ─remove─> Confirm G ─ok─> None (focus: key field)
Codex API:  None ─save+(A|F|H by home)─> Activating ─> Connected | Activation failed | Rejected      (unknown home: save stores only)
            None ─save without activating (ChatGPT home)─> Not active ─activate+(A|H|F)─> Activating
            Connected ─OpenAI Codex sign in+B─> Not active        C12 ─save key+F─> Activating ─> Connected
            C12 ─confirm E─> C17 Using active account (no slot write) ─stop using─> C12
            Connected (known owner) ─remove+C─> C15 signed out (OpenAI Codex: Sign-in required)
            owner unknown ─remove+I─> C12 or C10 (no logout)
Card Check / Check again / Retry ─> runs in place ─> focus returns to the card trigger (C7 Retry re-reads the home and opens confirm A, F or H for that home; never A unless the read is `chatgpt`)
CLI card + saved sibling key + used ─> hint ─Open─> API drawer (Credentials), no assignment change
```

## 13. Accessibility

| Topic | Rule | Parity source |
| --- | --- | --- |
| Keyboard order (card) | details trigger → inline action → hint link → scope row | `P/provider-connection-card.component.ts:132-300` |
| Keyboard order (Credentials) | status / Retry → field → reveal → Save → Cancel / Save without activating → Replace → Activate → Remove | `D/codex-api-key-block.component.ts:74-107` |
| Names | card `aria-label` "{name}: {status}. {copy} Open connection details."; hint link `aria-label` "Open Gemini API connection" | existing `cardAriaLabel` |
| Live regions | loading `role="status"`; read/save/activation errors `role="alert"` (save failure text in §10.1); switch progress `role="status" aria-live="polite"` | `:37-48` |
| Focus recovery | after Cancel → Replace key; after Remove → key field; after Activate/Sign-in/confirm E result → status line (`tabindex="-1"`); Cancel on a save confirm → key field (entry kept); after save failure → key field; after card check or retry (in place) → card trigger | `providers-settings.component.ts:1277-1298` |
| Colour | dots are `aria-hidden` and always paired with text; warning icon uses `text-state-need` | — |

### 13.1 Contrast (WCAG 2.2 AA: 4.5:1 text, 3:1 UI)

| Pair | ptah-glass | ptah-glass-light |
| --- | --- | --- |
| `base-content` on `base-200` | 14.05 | 14.05 |
| `base-content-muted` on `base-200` / `base-300` | 11.70 / 10.13 | 5.93 / 5.25 |
| `primary-content` on `primary` (Save key) | 9.88 | 6.16 |
| `info` on `base-200` (hint icon/link) | 6.38 | 4.81 |
| `--state-ink-need` on `base-200` (warning icon) | 8.74 | 5.20 |
| `--state-ink-err` on `base-200` | 7.54 | 6.30 |
| `success` dot on `base-200` | 7.95 | 4.49 |
| `warning` dot on `base-200` | 7.72 | **1.83** (existing token; dot is decorative and paired with text; new warning icons use `state-need`) |

Measured with the sRGB relative-luminance formula on the theme literals (`--bcm` converted from OKLCH).

## 14. Parity decisions (moved rows → new place)

| Parity row | New place in this design |
| --- | --- |
| Gemini editor under Antigravity | Gemini API → Credentials (§10.1); pointer row in Antigravity (§8.2) |
| OpenAI editor below Codex sign-in | Codex API → Credentials (§10.1); pointer row in OpenAI Codex |
| Initial status by slot / failure + Retry / unreadable | §10.1 rows Loading, Status read failed, Unreadable; cards G10/G11/C11 |
| Empty explanation and entry form | §10.1 None + Editing |
| Google billing and saved indicator | Gemini billing line (§7), Stored row |
| ChatGPT displacement warning | Confirm A + editing warning (§9.1, §10.1); API-home and signed-out variants F and H |
| Masked input, encryption guidance, reveal, Enter/button save, replace | §10.1 Editing / Saving, same strings |
| Gemini / Codex removal confirmation, delete failure | §9.1 G, C, D; failure keeps state + `role="alert"` |
| Profile key injection, standalone agy lane | `gemini-api` only; shown as payer "Gemini API · API key" (§7) |
| Store then log in; partial success; logout on delete | Codex steps 1, 3, 4 and C7 (§9); logout only for a known owner, confirm I otherwise |
| New "activate saved Codex key" | Activate key + confirm A, F or H (by home, §9) |
| Home account kind | C2, C10, C12, O2 (§6) |
| Badge, subtitle, picker, Used By, route | §7 |
| Count, filter, active sort | §4.1 |
| Dashboard grouping, usage, limits | §11 |
| Behaviour and sandbox controls | Stay on OpenAI Codex (only editor); Codex API shows a link row to it (§10) |

No capability is removed.

## 15. Lane-introduced constraints

- [lane-proposed] Pair order constant (API first by default; the active card leads its pair) and pair-aware active-first sort (§4.1).
- [lane-proposed] Blocked status on its own full-width line under the provenance at every width (§4.2).
- [lane-proposed] Non-secret Codex activation marker and confirm-E flag decide the owner and C17 (§6.2, §9); architecture picks the store.
- [lane-proposed] "Stop using the active account" on C17 (reverses confirm E without logout).
- [lane-proposed] Card below 26 rem: status / action / badge row moves under the provenance line (§4.2).
- [lane-proposed] Codex save activates only after the confirm for the home (A, F, H); "Save without activating" on a ChatGPT home only.
- [project-rule] One inline action per card, status is text not a button (`provider-connection-card.component.ts` doc comment).
- [project-rule] `ptah-field` floating label for key inputs (`docs/design-system/settings/README.md`).

## 16. Open questions

| # | Question | Recommendation |
| --- | --- | --- |
| Q-1 | Settled (review): confirm before any home switch (A, F, H); "Save without activating" stays on a ChatGPT home. | — |
| Q-2 | Settled (review): controls only on OpenAI Codex; Codex API links there (§10, §14). | — |
| Q-3 | Settled (review): accept identical "CA" initials; name and badge disambiguate. | — |
| Q-4 | Settled (review): G6 "checked when a session opens" stays; no pre-open probe, no private endpoint. | — |

## 17. Implementation handoff

| Item | Kind | Inputs / notes |
| --- | --- | --- |
| `ptah-provider-connection-card` | reuse | add input `siblingKeyHint: { label: string; targetId: string } \| null`, output `siblingHintRequested`; inline action ids `activate-key`, `save-key` added to `ConnectionCardAction` |
| `provider-connection-card.state.ts` | extend | states `key-inactive`, `activating`, `activation-failed`, `api-active-unsaved`, `api-active-confirmed` (C17), `home-signed-out` (C15/C16, O5), `home-unknown` (C10, O4), `home-other-account` (C18), `host-unsupported` with labels/copy/tone from §6 |
| `connection-pairs.ts` (new pure file) | create | `CONNECTION_PAIRS`, `orderConnectionsByPair(list, activeId)` (§4.1) |
| `connection-credential-labels.ts` (new pure file) | create | `credentialLabels(providerId)` returning every string of §7; replaces `codexSignInLabels` if #1764 merged (D-9) |
| `AntigravityApiKeyBlockComponent` | move / rename to `GeminiApiKeyBlockComponent` | mounted by `credentials-tab` view `gemini-api`; copy changes per §10.1 |
| `CodexApiKeyBlockComponent` | move + extend | view `codex-api`; inputs `homeAccount: 'chatgpt' \| 'apiKey' \| 'signedOut' \| 'unknown'`, `ptahActivated: boolean`, `activeAccountConfirmed: boolean`, `consumersOfPartner: string[]`, `consumersOfSelf: string[]`; new Activate key, confirms A/C/D/E/F/H/I, Save without activating (ChatGPT home only), Stop using the active account, save-failure alert |
| `SiblingKeyHintComponent` (`ptah-sibling-key-hint`, chat lib) | create | inputs `variant: 'card' \| 'alert' \| 'pointer'`, `providerLabel`, `targetId`; output `openRequested` |
| `connection-detail-drawer` | edit | subtitle / credential label from `credentialLabels` (removes "Provider sign-in" for Codex ids) |
| Main-agent picker, Used By rows, route label | edit | read `credentialLabels(id)` |
| Dashboard account + plan-limit cards | reuse | per-id owners; `apiKeyUsageOnly` view model |

## 18. Revision 2 changes (Gate 1.7 review `design-spec-review.md`, VERDICT: REVISE)

| Finding | Change |
| --- | --- |
| S-1 | New row C17 "Using active account" (§6.2). Confirm E lands on C17, not C5: no slot write, no masked hint, credential stays "Active in Codex, not saved in Ptah", main agent may run, drawer never shows "API key saved" (§10.1). Result copy in §9.1. Prototype `okE` → C17; "Stop using the active account" → C12. |
| S-2 | Confirm rule and per-home table in §9: every `account/login/start` with `apiKey` opens a confirm. New confirm F (home `apiKey`, incl. C12/C17 save and C5 replace) names the current API account and the new payer; Cancel stores and starts nothing. "Save without activating" only on a ChatGPT home. Prototype `act('save')` / `act('activate')` pick A, F or H by home. |
| S-3 | Confirm B opens on every `apiKey` or `unknown` home, with or without a Ptah key. No-key body: "Ptah has no saved key for that account, so there is no key to keep." Cancel starts no sign-in. Prototype `act('signin')`. |
| S-4 | Home kinds `chatgpt`, `apiKey`, `signedOut`, `unknown` (§9). C10 is unreadable/timeout only. New C15/C16 (signed out), O4 (unknown) and O5 "Sign-in required". Remove-active (C) ends on C15 + O5. Unknown home: no Activate, save stores only, removal uses new confirm I (no `account/logout`, existing "Ownership unknown" line). Confirm A only on a `chatgpt` read. Known owner = Ptah activation marker; home `apiKey` without it → C18 and confirm I. Prototype rows carry home + marker; `ocState` covers all four kinds. |
| M-1 | §4.1 header "Default first / Default second", rule 2 states the active card leads its pair even when it is the sign-in card; legend sentence fixed in the prototype and captions. |
| M-2 | §4.2: blocked status always on its own full-width line under the provenance; the right cluster keeps only action and badge. Prototype `.blk` row. |
| M-3 | §8.1: only user selections (main agent, role pin, named agent) satisfy "selected"; the Codex CLI system lane stays in Used By but never triggers the hint. Prototype `selected()` excludes system lanes; toolbar toggles a Setup role pin. |
| M-4 | §10, §10.2, §14, Q-2: behaviour and sandbox controls only on OpenAI Codex; Codex API shows a link row. |
| m-1 | §10.1 "Save failed" row with Gemini and Codex texts, `role="alert"`, focus to the field, no key material or store detail. Prototype toggle "Simulate save failure". |
| m-2 | Prototype card Check / Check again / Retry run in place (Checking… then result) and return focus to the card trigger; C7 Retry opens the confirm for the re-read home (A, F or H; corrected in Revision 3, S-5). §12 states the same. |
| Q-1..Q-4 | Settled as the review states (§16). |

### Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| ChatGPT sign-in on a `signedOut` or `chatgpt` home opens no confirm | confirm always / only when an API or unknown account is displaced | F4.3 asks to explain key displacement; on a signed-out home nothing is displaced and the existing sign-in page names the ChatGPT account | yes |
| Save on an `unknown` home stores only | block save / store only / store + login | F4.5 "preserve key status"; F4.7 forbids acting on an unknown owner; storing does not change who pays | yes |
| Owner known only through a Ptah activation marker | trust `account/read` kind / marker | `account/read` gives kind only (F4 intro, D-11); F4.6 needs a "known active Ptah key" | yes (architecture chooses the store) |

No capability is removed. Contrast: no new colour pair; the new lines use `base-content`, `--state-ink-need` and the measured dot tokens of §13.1.

## 19. Revision 3 changes (Gate 1.7 review `design-spec-review-r2.md`, new findings)

| Finding | Change |
| --- | --- |
| S-5 | C7 Retry re-reads the home and opens A, F or H from that read; never A unless the read is `chatgpt`; `unknown` → C10, no login (§6.2 C7, §9, §12, §18 m-2). Prototype C7 follows the home toggle and sets `data-confirm` from it. README updated; new shot `drawer-codex-api-c7-retry-api-home-light.png` (C7 on an `apiKey` home, confirm F). |
| M-5 | While confirm B is open, the underlying "Sign in with ChatGPT" button is hidden; the confirm's "Continue to ChatGPT sign-in" is the only filled primary button (rule below; prototype `codexSignIn`). Shot `drawer-openai-codex-confirm-b-no-key-dark.png` re-taken. |
| M-6 | New row O6: on C9 (Codex App Server missing) OpenAI Codex says "Not installed" with "Check again". O4 "Could not read the Codex home" is C10 only (§6.3, §8.1 hint row). Prototype `ocState` splits the two. |
| m-3 | C6 credential and last check are the underlying row's; a selected C17 keeps "Active in Codex, not saved in Ptah" (§6.2). §9 states the marker means "Ptah last completed an API login" and does not prove the saved key is still billed after an external API-to-API swap. |
| m-4 | §10.1 Codex Remove confirm = C, D or I; §14 "activate saved Codex key" = Activate key + confirm A, F or H. |

Rule (M-5, applies to every confirm group in a drawer): while a confirm group is open, the control that opened it is hidden, so the panel shows exactly one filled primary (or warning) button, the confirm's own. Cancel restores the control and moves focus to it.
