# Design specification — Codex (API) runs from its own account home

Task `TASK_2026_2479_bef6` · phase `p2d-design` · author `ui-ux-designer`
Requirement of record: `task-description.md` revision 2 (APPROVED, `task-description-review.md:210-214`).
Binding decisions: `decisions.md` D9, D10, D18, D19, D23.
Prototype: `./prototype/index.html` — one authored surface set cloned into a dark and a light shell. It is
a **static sample sheet, not a clickable flow**: no control acts, there is no theme switch and no state
switch, and it shows a named sample of each surface's states, not every state in this document. Revision 2
of this specification (Gate 1.7 round 1) resolves review findings F1-F9 of `design-spec-review.md`.

Every value in this document traces to one of:

- `libs/frontend/ui/src/lib/tokens/ptah-tokens.css` (all `--ptah-*` tokens),
- `apps/ptah-extension-webview/tailwind.config.js` (themes `ptah-glass` / `ptah-glass-light`, state inks,
  `--bcm`, the `state-*` and `ptah-*` utility mapping),
- `apps/ptah-extension-webview/src/styles.css` (surfaces, per-theme `--bcm`),
- an existing component in `libs/frontend/chat/src/lib/settings/providers/`.

No color, spacing value or radius is invented. Where a class string is given it is copied from the
component named next to it. The prototype's own page scaffold (the strip behind the two theme shells)
uses `base-100` of `ptah-glass`, `#17191d` (`tailwind.config.js:317-358`), so no color on the page comes
from outside the two theme palettes.

---

## 1. Surface inventory

| # | Surface | Where it lives | Status | Criteria |
| --- | --- | --- | --- | --- |
| S1 | **Codex group in Settings** — Codex (API) and Codex (subscription) cards with independent status | `settings/providers/` grid, grouped by `connection-pairs.ts:11-15` (`['codex-api','openai-codex']`) | existing-extended | AC-6.5, AC-3.1, AC-6.9 |
| S2 | **`codex-api` drawer tab bar** — gains an Accounts tab | `connection-kind.ts:49-78`, `connection-detail-drawer.component.ts:241-247` | existing-extended | AC-8.4, AC-8.5, AC-6.11 |
| S3 | **Codex Accounts view** — the Accounts tab with provider input `codex-api`, **read-only, no detail view** | `accounts/accounts-tab.component.ts` | existing-extended | AC-6.6, AC-6.9, AC-8.3, AC-6.12, AC-8.1 |
| S4 | **Default Codex account row** — the ambient home, as a separate Codex row | new `accounts/codex-default-account-row.component.ts` | **new** | AC-8.7, AC-6.6, NFR-2 |
| S5 | **Migration offer** — in the Codex (API) Credentials block | `connection-drawer/codex-api-key-block.component.ts` | existing-extended | AC-7.1, AC-7.5, AC-7.12 row 3, D23 |
| S6 | **Confirmation copy** — every branch keyed on the target home | `codex-connection-confirmation.ts:130-227,266-309` | existing-extended | AC-6.1-6.4, AC-6.7, AC-6.8, AC-6.13 |

Out of this design's scope, stated so the implementer does not drift: the Claude Accounts tab
(AC-6.12, AC-8.6), `accounts/ambient-account-row.component.ts` and `accounts/account-presentation.ts`
(AC-8.7, the diff must not touch them), `accounts/account-detail-view.component.ts` (never bound with
Codex data — see §6.3), and the `gemini-api` drawer (AC-6.11, AC-8.5).

---

## 2. Component map

| Component | Status | What changes |
| --- | --- | --- |
| `accounts-tab.component.ts` | existing-extended | `PROVIDER` constant (`:52`) becomes `provider = input<'claude' \| 'codex-api'>('claude')`. **Every** provider-dependent read is keyed on it: the state/operations/fallbacks selectors (`:296-299`), the two opening reads (`:389-393`), the refresh (`:395-397`), the ambient check handler (`:399-404`), the region/list `aria-label`, the default-row child, and the detail branch (`:117-133`). See §6.3 for the exact rule per line. |
| `ambient-account-row.component.ts` | existing-reused, **unchanged** | Rendered only for `provider() === 'claude'`. Not generalized (D18, AC-8.7). |
| `codex-default-account-row.component.ts` | **new** | S4. Same row grammar, Codex copy, Codex status source. |
| `codex-account-presentation.ts` | **new** | Pure copy + state model for S3/S4 (the Codex equivalent of the Claude strings), so `account-presentation.ts` is not touched. |
| `account-detail-view.component.ts` | existing-reused, **unchanged, never bound for `codex-api`** | The detail branch at `:117-133` is guarded by `provider() === 'claude'`, and nothing in the Codex view ever sets `detailAccount()`. The Codex (API) row has **no `Manage` control** (D-D5, §6.3). Its sign-in, email-reveal, rename and remove operations (`account-detail-view.component.ts:61,92,189-222,237-247,294-320`) therefore have no Codex entry point at all, in code or in markup. |
| `add-account-form.component.ts` | existing-reused, **not rendered** for `codex-api` | Decision D-D1. |
| `account-presentation.ts` | existing-reused, **unchanged** | `accountInitial()`, `orderedAccounts()`, `STATE_LABEL`, `ATTENTION_STATES` are called as pure functions. Calling is not changing (AC-8.7 forbids a diff of the file, not its use). |
| `connection-kind.ts` | existing-extended | A rule keyed on the connection id `codex-api` adds `ACCOUNTS` after `OVERVIEW`. `TABS_BY_KIND['api-key']` stays `[OVERVIEW, CREDENTIALS, MODELS]` (AC-8.4). |
| `connection-detail-drawer.component.ts` | existing-extended | Two edits, no more. (1) The tab source; the `accountsAvailable()` drop at `:244-246` stays as written. (2) The bare `<ptah-accounts-tab />` at `:102-104` gains an explicit provider binding — `<ptah-accounts-tab [provider]="connection().id === 'codex-api' ? 'codex-api' : 'claude'" />`. The literal `'claude'` on every other branch is the same value the input already defaults to, so Claude's rendered output is unchanged (AC-6.12, AC-8.2). |
| `codex-api-key-block.component.ts` | existing-extended | S5 migration callout + the pre-slot warning. The existing status, field and action rows keep their markup. |
| `codex-connection-confirmation.ts` | existing-extended | S6 branch bodies, keyed on the target home. The `Choice` union and the `choose()` guards keep their shape. |

---

## 3. Tokens and Tailwind decisions

No new token. The surfaces reuse the row grammar already shipped in
`ambient-account-row.component.ts:44` and `accounts-tab.component.ts:192`.

| Role | Exact classes / tokens | Source |
| --- | --- | --- |
| Account row container | `flex flex-wrap items-center gap-x-[var(--ptah-gap-heading)] gap-y-[var(--ptah-gap-inline)] rounded-box border border-base-content/15 bg-base-100 px-[var(--ptah-surface-pad)] py-[var(--ptah-gap-heading)] text-base-content` | `ambient-account-row.component.ts:44` |
| Attention spine (needs the user) | `border-l-4 border-l-state-err` | `accounts-tab.component.ts:193-194` |
| Avatar | `flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-base-300 text-xs font-bold` | `ambient-account-row.component.ts:50` |
| Row name | `font-semibold` + `tabindex="-1"` + `outline-none focus:!outline-none focus:!shadow-none` | `ambient-account-row.component.ts:58-59` |
| Status line | `flex min-w-0 items-center gap-[var(--ptah-gap-inline)] text-xs text-base-content-muted` | `ambient-account-row.component.ts:62` |
| Status dot | `inline-block h-2 w-2 shrink-0 rounded-full` + one of `bg-state-done` / `bg-state-need` / `bg-state-idle` / `bg-state-run` / `bg-state-err` | `ambient-account-row.component.ts:71`, `accounts-tab.component.ts:211-215` |
| Busy spinner (replaces the dot) | `inline-block h-3 w-3 shrink-0 loading loading-spinner text-base-content-muted motion-reduce:animate-none` | `ambient-account-row.component.ts:65` |
| Section frame | `<ptah-form-section heading="Accounts" [error]="loadError()">` with the `[aside]` slot for secondary controls | `accounts-tab.component.ts:135-137` |
| Stale badge | `role="status"` + `ptahBadge tone="warn" class="h-auto gap-[var(--ptah-gap-label)]"` with the `TriangleAlert` icon `h-3 w-3` | `accounts-tab.component.ts:151-158` |
| Credentials sub-block | `space-y-[var(--ptah-gap-controls)] rounded border border-base-300 bg-base-200 p-[var(--ptah-card-padding-sm)] text-sm` | `codex-api-key-block.component.ts:25` |
| Confirmation / migration callout | `space-y-[var(--ptah-gap-controls)] rounded border border-warning p-[var(--ptah-card-padding-sm)]`, title `font-semibold` | `codex-api-key-block.component.ts:56-59` |
| Masked key hint | `select-none font-mono`, value `•••• <4 chars>` only | `codex-api-key-block.component.ts:40`, `codex-connection-confirmation.ts:119-123` |
| Primary action | `ptahButton variant="primary"` → `btn btn-primary btn-sm` | `button-host.ts:15,21` |
| Secondary action | `ptahButton variant="ghost"` → `btn btn-ghost btn-sm` | `button-host.ts:18` |
| Destructive action | `ptahButton variant="ghost" tone="danger"` → `btn btn-ghost btn-sm` + `data-tone="danger"` | `codex-api-key-block.component.ts:121` |
| `Open credentials` control (replaces Claude's `Manage` chevron on the Codex side) | `ptahButton variant="ghost"` + `aria-label="Open the Codex (API) credentials"`; the `ChevronRight` icon and the `ptahIconButton` grammar of `accounts-tab.component.ts:245-254` are **not** used for Codex, because no Codex row opens a detail view | `button-host.ts:18`, label grammar from `accounts-tab.component.ts:249` |
| Vertical rhythm | group `var(--ptah-gap-group)` = 1.5rem; inside a group `var(--ptah-gap-heading)` = 0.75rem; label/dot `var(--ptah-gap-label)` = 0.25rem; control row `var(--ptah-gap-controls)` = 0.5rem | `ptah-tokens.css:20-28` |

**Status is not a button** (skill rule): every state in S1, S3 and S4 is a dot + word (+ `title`/`sr-only`
hint). The complete, finite control list of the Codex surfaces is:

| Surface | Controls, and nothing else |
| --- | --- |
| S3 Codex Accounts view | `Check` (read-only re-read of the default Codex home) · `Open credentials` (navigation to the Credentials tab of the same connection) · `Try again` (read-only retry of the list read) |
| S4 default Codex row | `Check` only |
| S5 Credentials block | `Save key` · `Save without activating` · `Activate key` · `Replace key` · `Remove key` · `Use active account` · `Stop using the active account` · `Move key` · `Save and move` · `Check again` / `Retry` · `Not now` · `Cancel` |

S3 and S4 therefore contain **no write control and no account operation at all**. There is no `Manage`,
no sign-in, no sign-out, no rename, no remove and no email reveal on the Codex side (F1, D-D5).

**One primary action per surface**: S3 and S4 have no primary; every control in them is ghost or
secondary, because the view is read-only. S5 has exactly one primary per state (`Move key`,
`Save and move`, `Save key`, `Activate key` or `Retry`); every other control in the block is ghost.

---

## 4. S1 — the Codex group in Settings

The group already exists: `connection-pairs.ts:11-15,88-125` renders `Codex` with the API member first
and the Subscription member second. This design changes only what each card may say.

| Card | State source | Status word | Dot |
| --- | --- | --- | --- |
| Codex (API) | the **API home** snapshot after separation; the ambient snapshot before it | `Ready` / `Key saved · not active` / `Not set up` / `Checking…` / `Status unknown` / `Unavailable` | `bg-state-done` / `bg-state-need` / `bg-state-idle` / `bg-state-run` / `bg-state-idle` / `bg-state-err` |
| Codex (subscription) | the **ambient home** snapshot, always | unchanged from today | unchanged |

Rules:

1. **Independence** (AC-6.5, AC-3.1): the two cards never share a status value and both may read `Ready`
   at the same time. A busy transition on one card never renders the other as busy or stale (AC-3.3).
2. **Unreadable** (AC-6.9, AC-3.7): when the API home cannot be read, the Codex (API) card reads
   `Status unknown` (dot `bg-state-idle`) if the read failed softly, or `Unavailable` (dot `bg-state-err`,
   attention spine) if the host reported the account store missing or failed. The Codex (subscription)
   card keeps its own value. No confirmation opened from the unknown card lists a subscription consumer.
3. **Migration busy** (AC-7.9): the Codex (API) card reads `Working…` with the spinner in place of the dot
   while a migration runs; the Codex (subscription) card stays interactive.
4. **No path, ever** (NFR-2): neither card, tooltip nor error names a directory. The distinguishing words
   are the connection labels — "Codex (API)" and "Codex (subscription)" — and the phrases
   "its own Codex home" and "the shared Codex home".

---

## 5. S2 — the `codex-api` drawer tab bar

Tabs for `codex-api`: `Overview & Used By` · **`Accounts`** · `Credentials` · `Models & Tiers`.

- Accounts sits second, the same position it holds for `claude-cli` (`connection-kind.ts:50`), so the
  learned order does not change for a user who knows the Claude drawer.
- The tab is produced by a rule keyed on the connection **id** `codex-api`, not on the kind
  (`connectionKind` keeps returning `api-key` for every native API id, `:66`) — AC-8.4.
- `gemini-api` and every other `api-key` connection keep `[Overview, Credentials, Models]` — AC-8.5, AC-6.11.
- The existing drop stays: on a host without account support, or for a provider-session connection, the
  Accounts tab is absent, not disabled (`connection-detail-drawer.component.ts:244-246`). For `codex-api`
  on such a host the drawer looks exactly as it does today.

Click path (AC-6.6, "reached from the `codex-api` drawer"): Settings → Providers → Codex group →
**Codex (API)** card → drawer opens on Overview → **Accounts** tab.

---

## 6. S3 — the Codex Accounts view

`<ptah-accounts-tab [provider]="'codex-api'">`, bound at `connection-detail-drawer.component.ts:102-104`.
Layout, spacing and row grammar are the Claude tab's, with Codex copy and Codex state. Region:
`role="region"` with `aria-label="Codex accounts"`; the list `<ul role="list" aria-label="Codex accounts">`.
Claude keeps the literal strings it has today — `"Claude accounts"` on the region (`:112`), on the list
(`:182`) and on the loading list (`:265`) — selected by the same `provider()` expression, so the Claude
accessible names are unchanged (AC-6.12, AC-8.2, AC-8.3).

**The view is read-only.** It reads two things and routes to one place. It performs no write, holds no
confirmation and opens no detail screen (§6.3).

Header: `<ptah-form-section heading="Accounts">`. The `[aside]` slot holds the `Out of date` badge and
`Try again` exactly as today (`accounts-tab.component.ts:150-167`). **No `Add account` button** (D-D1).

Order: the default Codex account row first, then the Codex (API) entry. This mirrors the Claude tab,
where the ambient row is the first `<li>` (`accounts-tab.component.ts:183-189`).

### 6.1 State matrix of the Codex (API) entry

| # | State | Row name | Status word | Dot | Hint (`title` + `sr-only`) | Controls | Criteria |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | **No Codex (API) account yet** | `Codex (API)` | `Not set up yet` | `bg-state-idle` | `Ptah creates this account the first time you activate an API key.` | `Open credentials` | AC-6.6, AC-1.6 |
| B | **Home ready** | `Codex (API)` | `Ready` | `bg-state-done` | `Last checked <age>.` when the host gave a `checkedAt` | `Open credentials` | AC-3.1, AC-6.6 |
| C | **Home signed out** | `Codex (API)` | `Signed out` | `bg-state-need` | `Codex (API) cannot run until a key is active in its own Codex home.` | `Open credentials` | AC-3.6, AC-6.6 |
| D | **Home holds a ChatGPT sign-in made outside Ptah** | `Codex (API)` | `Using a ChatGPT sign-in` | `bg-state-need` | `Someone signed the Codex (API) home in with ChatGPT outside Ptah. Codex (API) needs an API key.` | `Open credentials` | AC-6.8, AC-3.6 |
| E1 | **External API account, consent recorded** | `Codex (API)` | `Using an account Ptah did not save` | `bg-state-done` | `Ptah has no copy of that key and cannot see which key it is.` | `Open credentials` | AC-3.8 |
| E2 | **External API account, consent not recorded** | `Codex (API)` | `Consent required` | `bg-state-need` | `An API account Ptah did not save is active in the Codex (API) home. Codex (API) does not use it until you allow it.` | `Open credentials` | AC-3.8, AC-6.9 |
| E3 | **External use stopped, or the marker was lost** (post-stop) | `Codex (API)` | `Consent required · new runs stopped` | `bg-state-need` | `Codex (API) does not start new runs with this account. Allow it again, or activate a saved key, in the Codex (API) home.` | `Open credentials` | **AC-3.9**, AC-7.10 |
| F | **Status unknown** | `Codex (API)` | `Status unknown` | `bg-state-idle` | `Ptah could not read the Codex (API) home. Check again.` | `Check` | AC-6.9, AC-3.7 |
| G | **Unavailable** | `Codex (API)` | `Unavailable` | `bg-state-err` + attention spine | `Ptah cannot reach the account store on this computer.` | `Try again` | AC-6.9, NFR-6 |
| H | **Working** (migration, activation, sign-out) | `Codex (API)` | `Working…` | spinner replaces the dot | — | controls `aria-disabled`, focusable | AC-7.9, AC-3.3 |
| I | **Key saved, not active** | `Codex (API)` | `Key saved · not active` | `bg-state-need` | `The key is saved in Ptah. Activate it in the Codex (API) home to use it.` | `Open credentials` | AC-7.12 rows 3-4, AC-6.13 |

E1, E2 and E3 are three different sentences, not one sentence with three dots (F6). `Consent required`
and `Using an account Ptah did not save` never describe the same situation, and no state in this table
reports active use while new starts are refused. E3 is the distinct post-withdrawal state AC-3.9 requires:
it is reached from `Stop using the active account` and from a marker loss (a failed or unknown probe, a
key save, an account change), it survives a restart, and it is identical in both causes because the user's
recovery is identical. After separation, every route out of E2 and E3 targets the **Codex (API) home
only** — `Open credentials` opens the Codex (API) Credentials tab, whose `Use active account` and
`Activate key` act on that home. Nothing in this view, in any state and after any restart, offers consent
on the shared Codex home after separation (AC-3.9, D-P11).

A masked key hint is **not** shown in the Accounts list (D-D6). The only place it appears is the existing
Credentials form: `•••• <4 chars>`, `select-none font-mono` (`codex-api-key-block.component.ts:40`,
`codex-connection-confirmation.ts:119-123`). No other key material, and never a path (NFR-2, NFR-1).

`Open credentials` switches the drawer to the Credentials tab of the same connection. It is navigation,
not a write: it changes no state and sends no command. It is the **only** route from the Accounts view
to any write, in every row state, and it carries
`aria-label="Open the Codex (API) credentials"`.

### 6.2 View-level states

| State | Render | Source |
| --- | --- | --- |
| `inert` (host without account support) | the whole region is absent; the drawer shows no Accounts tab | `accounts-tab.component.ts:108`, `connection-detail-drawer.component.ts:244-246` |
| `idle` (no workspace) | one list item reading `Open a workspace` | `accounts-tab.component.ts:267-268` |
| `loading` | one list item with the spinner and `Loading…`, `aria-busy="true"` on the list | `:265-272` |
| `error`, first load | the form section's error alert `Could not load accounts` plus `Try again` | `:135`, `:260-263`, `LOAD_FAILED` at `:69` |
| `stale` with a snapshot | the rows stay, the aside shows the `Out of date` warn badge and `Try again` | `:150-167` |
| `detail` | **Claude only.** For `codex-api` this branch can never render: see §6.3 | `:117-133` |

Empty-state nuance: state A is **not** an empty region. The default Codex account row is always present,
so the list never renders zero items. "No Codex (API) account yet" is a row state, not an empty view —
this keeps the surface honest about what exists (the shared home does exist) and matches AC-6.6's wording
"the view shows that".

### 6.3 Provider scoping — the Codex path can never reach a Claude control (F1, AC-8.1, AC-8.7)

The design's safety claim is structural, not a matter of the host refusing a call. **No Codex row renders
a control that maps to an account operation, and the detail view is never instantiated with Codex data.**
Every provider-dependent member of `accounts-tab.component.ts` is listed here with its rule. The list is
exhaustive for the lines the review named; the architecture phase owns the handler shapes, not the rule.

| Line today | Member | Rule for `provider() === 'codex-api'` |
| --- | --- | --- |
| `:296` | `view = this.accounts.state(PROVIDER)` | `state(provider())` — the list read is per provider |
| `:297` | `ambientView = this.ambient.view` (Claude ambient) | **not read.** The Codex default row reads the Codex home snapshot instead (table below) |
| `:298-299` | `operations(PROVIDER)` / `fallbacks(PROVIDER)` | `operations(provider())` / `fallbacks(provider())`. Both feed the detail view only, so for Codex they are consumed by nothing |
| `:117-133` | the detail branch, `<ptah-account-detail-view>` with `signIn`, `cancelSignIn`, `signOut`, `checkStatus`, `rename`, `remove` | **guarded by `provider() === 'claude'`.** No Codex row has a control that sets `tabView()` to `detail`, so `detailAccount()` is permanently `null` on the Codex path. The component is not in the Codex render tree, and none of its six outputs can fire for Codex |
| `:389-393` (`ngOnInit`) | `accounts.open(PROVIDER)` + `ambient.read(true)` | `accounts.open(provider())`; the second read is `ambient.read(true)` **only** for `'claude'`, and the Codex home read (below) only for `'codex-api'`. Neither host is asked for the other provider's ambient status |
| `:395-397` (`retry`) | `accounts.refresh(PROVIDER)` | `accounts.refresh(provider())` |
| `:399-404` (`checkAmbient`) | `ambient.read(true)` + the Claude announcements | for Codex this handler calls the Codex home read and announces with the Codex copy of `codex-account-presentation.ts`. The Claude announcement strings (`ACCOUNT_COPY`) are untouched |
| `:112`, `:182`, `:265` | region, list and loading-list `aria-label` | `'Codex accounts'`; `'Claude accounts'` for `'claude'`, byte-identical to today |
| `:102-105` (imports) | `AmbientAccountRowComponent`, `AddAccountFormComponent`, `AccountDetailViewComponent` | all three stay imported for Claude; for Codex their `@if` branches are false. `AddAccountFormComponent` is additionally never rendered (D-D1) |

**Account RPC methods the Codex view needs, by action** (AC-8.1 names the final list; this is the design's
floor and ceiling):

| Action in the view | Required method | Note |
| --- | --- | --- |
| First render of the list (`ngOnInit`) | `provider:listAccounts` with `provider: 'codex-api'` | the guard at `provider-account-rpc.handlers.ts:363` must accept `codex-api`; the shape is today's |
| The Codex (API) row's status word | `provider:getAccountStatus` with `provider: 'codex-api'` | guard at `:374` |
| `Try again` after a failed or stale list read | the same two methods again | no separate refresh method |
| `Check` on the default Codex row | **no account RPC.** The Codex home snapshot the Credentials block already reads: `AuthStateService.codexHome` (`auth-state.service.ts:184-185`, consumed at `codex-api-key-block.component.ts:149`), refreshed by the existing auth-status read | this is the named Codex source for the default row's Check |
| anything else | **none** | the view calls no write method and no operation method, so the guards at `:448` and `:478` are never exercised from Codex |

`provider:getAmbientClaudeStatus` is **not** called for Codex and keeps refusing every other provider with
`wrong-provider` (`:418`). `provider:revealAccountEmail` keeps its profile check (`:399-401`) and has no
Codex caller, because there is no Codex detail view to reveal from. Claude-only refusals and reveal checks
are therefore preserved exactly (AC-8.1).

Consequence for AC-8.7: neither `ambient-account-row.component.ts` nor `account-presentation.ts` nor
`account-detail-view.component.ts` needs an edit for this design. They are rendered for Claude as today
and are absent from the Codex render tree.

---

## 7. S4 — the default Codex account row (new component)

`ptah-codex-default-account-row`. A **separate** component (D18, AC-8.7): the Claude ambient row and
`account-presentation.ts` are not touched.

It reuses the Claude ambient row's visual language exactly — container, avatar, name, status line, dot,
spinner, `Check` control, focus behaviour (`ambient-account-row.component.ts:42-156`) — with Codex copy:

| Element | Claude row (unchanged) | Codex row (new) |
| --- | --- | --- |
| Avatar letter | `E` | `C` |
| Name | `Existing Claude login` | `Default Codex account` |
| `aria-labelledby` id | `ambient-account-name` | `codex-default-account-name` |
| `role="group"` label | the name | the name |
| Check `aria-label` | `Check the existing Claude login` | `Check the default Codex account` |
| `data-testid` | `ambient-account-row` | `codex-default-account-row` |

Status words, from the ambient Codex home snapshot (the same word set as `ambientStatusModel`,
`account-presentation.ts:386-416`, re-declared in `codex-account-presentation.ts`):

| Home snapshot | Word | Dot | Hint | Check offered |
| --- | --- | --- | --- | --- |
| checking | `Checking…` | spinner | — | yes, stays focusable |
| not read yet | `Not checked yet` | `bg-state-idle` | — | yes |
| `homeAccount: 'chatgpt'` | `Signed in with ChatGPT` | `bg-state-done` | `Last checked <age>.` | **no** |
| `homeAccount: 'apiKey'` | `Signed in with an API key` | `bg-state-done` | after separation: `Codex (API) starts new runs in its own Codex home.` | no |
| `homeAccount: 'signedOut'` | `Not signed in` | `bg-state-need` | `Codex (subscription) needs a ChatGPT sign-in.` | yes |
| `homeAccount: 'unknown'` | `Status unknown` | `bg-state-idle` | `Ptah could not read the shared Codex home. Check again.` | yes |
| `homeAccount: 'homeMissing'` | `Not set up` | `bg-state-idle` | `Codex has not been used on this computer yet.` | yes |

Rules carried over from the Claude row, because they are what makes the row calm:

- `Check` is offered only while the word is not a settled signed-in word
  (`ambient-account-row.component.ts:122`). The row has no sign-in, rename or remove.
- The hint lives in the word's `title` **and** an `sr-only` sibling; there is no visible helper sentence
  (`:76-79`).
- Focus rule B-2: `Check` stays focusable while the check runs (`[busy]`), and when it disappears because
  the check ended signed in, focus moves to the row name only if `Check` held focus at that moment
  (`:130-150`).
- The name is "Default Codex account". It is never a path and never contains one (NFR-2, NFR-3). The row
  says what the account *is* ("the Codex account Ptah uses unless Codex (API) has its own"), never where
  it lives.
- **The hint is scoped to new starts** (F5). After separation the row says what happens to *new* runs; it
  never says that Codex (API) "does not use this home", because a verified legacy resume is still a
  consumer of the shared home and still runs there (requirements lines 109-113, AC-4.10). The row makes
  no claim about any run that already exists.
- **The hint is scoped to this home.** Every sentence in this table is about the shared Codex home only.
  `Status unknown` here means Ptah could not read **the shared** home; it says nothing about the
  Codex (API) home, whose own unreadable state is S3 state F with its own sentence.

"Used by" chips render only when the host snapshot carries a selection for this provider and scope
(`account-presentation.ts` `usedByChips`). With no selection the chip row is absent; nothing is invented
to fill it (B-1).

---

## 8. S5 — the migration offer and its mandatory warning

Placement: inside the Codex (API) **Credentials** tab, in `codex-api-key-block`, directly under the
status block and above the key field. Not in the Accounts view: the Accounts view stays read-mostly, and
the migration is a credential write.

The **migration offer** appears only in the legacy state (AC-7.1: separation has not happened and the
ambient snapshot reports `ptahActivated` or `activeAccountConfirmed`). It survives a failure and a restart
(AC-7.7). The offer being legacy-only never hides a **recovery** control: §8.3 rows 2-4 describe states
that exist *after* the legacy state has ended, and their controls are shown from the persisted outcome,
not from the offer's own condition (F3).

### 8.0 Which prompt the user sees — the selection contract (F2)

The surface never guesses. Four inputs decide the prompt, in this order, and **nothing is written before
the user approves the prompt they were shown** (AC-6.1).

| Input | Values | Where it comes from |
| --- | --- | --- |
| 1. Host support | supports a separate API home · does not | the host capability the drawer already uses to drop the Accounts tab (`connection-detail-drawer.component.ts:244-246`) |
| 2. Separation state | legacy · separated · neither | the markers in the Terms of `task-description.md`; the shared snapshot's `ptahActivated` / `activeAccountConfirmed` for legacy |
| 3. Action | `save` · `save-only` · `activate` · `delete` · `consent` · `stop` · `login` | the control the user pressed |
| 4. **Target home** | the Codex (API) home · the shared Codex home | FA-2's table (requirements lines 226-232), **not** the drawer that is open |

**The selector reads the snapshot of the target home.** This is the rule the current code cannot express:
`choose()` in `codex-connection-confirmation.ts:38-103` is handed one snapshot and treats it as *the*
home. The design requires the snapshot that belongs to input 4. Three consequences follow, and they are
the fix F2 asks for.

| Case | What the current guard does | What the design requires |
| --- | --- | --- |
| **First activation, no API home yet** | the shared snapshot is `homeMissing` or already `ptahActivated`, so `:76-77` allows only `store-only` and `:72` refuses `activate` outright — first use is unreachable | the target is the API home Ptah is about to provision. Its user-facing state is **signed out**, because provisioning happens before any slot or marker change (FA-1, D-P12) and a freshly provisioned home holds no account. The selector therefore yields **branch H** — *one* confirmation, `Sign the Codex (API) home in with the API key?` — with no replacement language, no ChatGPT sign-out and nothing written until the user confirms (AC-1.6, AC-6.1). Provisioning creating the home never re-raises `confirmation-required` |
| **An existing API home Ptah cannot read** | indistinguishable from the case above | stays distinct: `homeAccount: 'unknown'` keeps today's safe behaviour — `save` becomes storage alone, `activate` is refused, the row reads `Status unknown` with `Check` (S3 state F), and the result says the key was saved without being activated. A home Ptah will create is never shown as unreadable, and an unreadable home is never shown as new (AC-6.9, AC-3.7) |
| **Legacy activation or replacement** | the shared snapshot's `ptahActivated` suppresses `activate` for every target | in the legacy state the action **is** the migration (FA-7). It routes to **M1** when the saved slot supplies the key and the user enters nothing, and to **M2** when the user enters a key — including the replacement of a key that is already saved. The suppression that would otherwise fire is the *incompatible constraint*: a `ptahActivated` flag of the **shared** home must not refuse an activation whose target is the **API** home. `ptahActivated` is read per home |

What stays exactly as it is:

- **Revision revalidation.** The busy / `reason === 'stale'` / safe-integer / non-negative checks at
  `codex-connection-confirmation.ts:50-58` stay, and the confirmed command still carries
  `expectedRevision` (`:33-35`). The revision revalidated is the **target** home's. A revision that moved
  between prompt and approval re-validates, exactly as today; the user sees the refusal, not a write.
- **An unsupported host keeps one home.** With input 1 negative there is no API home, no Accounts tab and
  no migration offer; the target of every action is the shared home and every prompt is today's prompt,
  unchanged. This design adds nothing to that host.
- **The command representation is architecture's.** Whether the target becomes a field of the command,
  a second context or a separate selector is not a design question. The design fixes only *which* prompt
  a given (support, separation, action, target) tuple must produce, and that no prompt may be produced
  from the wrong home's snapshot.

### 8.1 Path 1 — the key Ptah already stores (migration from the saved slot)

Callout, tone `primary` (no slot change, so no loss is possible):

> **Give Codex (API) its own Codex home**
> Codex (API) and Codex (subscription) share one Codex home today, so only one of them can run at a time.
> Ptah can activate your saved key `•••• ab12` in a new Codex home that only Codex (API) uses.
> OpenAI bills Codex (API) requests to this key's API account.
> The shared Codex home is not changed: it stays signed in with this API key, and other tools that use it
> keep billing to that key.
>
> [ **Move key** ] [ Not now ]

- `Move key` is the one primary control. `Not now` is ghost and only collapses the callout for the session.
- The masked hint is shown only when the host already provides it (`slot.keyHint` matching
  `/^•••• [\w-]{4}$/`, `codex-connection-confirmation.ts:119-123`). Otherwise the sentence drops the hint.

### 8.2 Path 2 — migration with new input (two cases, one warning)

The slot changes, so the existing slot rule clears every marker **before** the write
(`codex-home-auth.service.ts:166-167`). Ambient admission can end even if the save then fails
(AC-7.12 rows 2-3, D23). The warning is therefore mandatory and sits in the callout, before the user ever
reaches the confirmation.

New input has **two** causes, with different introductions and the **same** warning (F3). Both are
callouts, tone `warning`, with a `ptahBadge tone="warn"` chip reading `Read this first`, the
`TriangleAlert` icon and the bold lead.

**The warning, identical in both cases and in M2:**

> ⚠ **Read this first.** Before writing the key, Ptah stops using the shared Codex home for Codex (API).
> Even if the save fails, Codex (API) can lose access. Other tools keep using the current API account in
> the shared home.
> If Ptah stops before it changes anything — a refusal, a stale revision, a failed provisioning — nothing
> changes and Codex (API) keeps working as it does now. Ptah always tells you which step failed, whether
> your key is saved, and what to do next.

Note what the warning no longer says: not every failure costs access. A stop *before* the invalidation
preserves it (§8.3 row 1, AC-7.7). The warning states the risk and then states the one case that does not
carry it, because a user who is told "any failure loses access" will not believe the recovery copy either.

**Case 2a — Ptah never stored this key.** Introduction:

> **Give Codex (API) its own Codex home**
> Codex is signed in with an API key that Ptah did not save, so Ptah needs the key again to use it in a
> home of its own. Ptah cannot read the key from Codex and does not copy it.

**Case 2b — the user replaces a key Ptah already stores.** Introduction:

> **Replace your saved key and give Codex (API) its own Codex home**
> Ptah has your key `•••• ab12` saved. Entering a new key replaces the saved one. Ptah can activate the
> new key in a Codex home that only Codex (API) uses.

Case 2b must not repeat case 2a's "Ptah did not save" sentence, which is false here (F3). M2's trailing
`Your previously saved key is replaced.` is a *suffix*, not a correction: the statement before the field
is already true in both cases.

Both cases then show, in this order: the key field
(`ptah-field label="Key" hint="Saved encrypted on this machine."`), then `[ **Save and move** ] [ Cancel ]`.

Accessibility of the warning (measured, see §11): the warn border of the callout is **not** the only
carrier. The warning is a bold lead sentence with a `TriangleAlert` icon (`aria-hidden`) and a `warn`
badge, and it is inside the group the confirm button labels. A user who cannot see the border still reads
the warning.

### 8.3 Recovery states of the offer

Keyed on the AC-7.12 table. Each is a sentence in the status block of the same credentials sub-block. The
**controls** come from the persisted outcome of the last attempt, not from the migration offer's own
legacy-only condition, so they survive a restart (AC-7.7, F3).

| Stop point | Status sentence | Controls shown |
| --- | --- | --- |
| 1. Before any change (refusal, stale revision, provisioning failed) | `Nothing changed. Codex (API) still uses the shared Codex home.` + the failed step | the same migration offer, unchanged. Access was never at risk here |
| 2. Marker storage failed at the invalidation — **first unreadable, then decided by the persisted marker** | **2a. While marker storage is unreadable** (also after a restart): `Ptah could not update its account record, so Codex (API) cannot start new runs in either Codex home. The key you entered was not saved. Try again.` + the failed step. No sentence says that Codex (API) still works or still uses a home: neither home admits new runs while the record is unreadable (fail-closed, requirements AC-7.12 row 2). · **2b. Readable again, marker intact** (the write never applied): `Nothing changed. Codex (API) still uses the shared Codex home. The key you entered was not saved. You can try the move again.` · **2c. Readable again, marker cleared**: no sentence of its own. Ptah reads the key slot and shows **row 3** when a key is still saved, or **row 3b** when no key is saved. If the slot read fails, the status is `Ptah could not read whether a key is saved. Check again.` and no row-3 control is guessed | 2a: the migration offer with key entry, as the retry (`Try again`). 2b: the same migration offer, unchanged (the legacy offer). 2c: the controls of row 3 or row 3b, chosen from the slot read — never by default from the no-key column, because that would hide the retained key's `Activate the saved key`. A failed slot read shows `Check again` only. The same selection runs after a restart |
| 3. Slot write failed after the invalidation — **old key still saved** | `Your key was not replaced. The key Ptah had saved is still saved. Codex (API) no longer uses the shared Codex home, so it is not ready until a key is active in its own home.` | `Activate the saved key` (primary — no re-entry) · `Replace the key` (opens the field again) |
| 3b. Slot write failed after the invalidation — **no key saved** | `Your key was not saved, and Codex (API) cannot start new runs. Enter your key to try again.` + **only while the consent is eligible**: `Or let Codex (API) use the API account that is already active in the shared Codex home. You confirm first. This restores access without activating a key.` The row never says that readiness needs an active key in the Codex (API) home, because the consent option restores access without one | key entry (primary `Save key`) · `Use the account already active in Codex` **only while the eligibility holds**: before separation, no key saved, and an API account active in the shared home that Ptah did not save (D-P11, AC-3.8). Each press raises confirmation E (before separation) at the **current** revision — a fresh, explicit consent. An earlier consent is never reused. After separation the same control is offered for the Codex (API) home only, never for the shared one (AC-3.9) |
| 4. Key saved, activation failed | `Your key is saved. Codex did not switch to it in the Codex (API) home.` + §9.3's occupant rule | `Activate the saved key` (primary, no re-entry) · `Replace the key` · `Remove key` |
| 4b. Key saved, activation unconfirmed | `Your key is saved. Ptah could not confirm which API account the Codex (API) home uses.` | `Check again` (primary) · `Activate the saved key` (no re-entry) · `Remove key` |
| 5. Activation completed | `Codex (API) now runs in its own Codex home.` | none; the callout is gone |

Rows 3 and 3b are the states the D23 warning exists for. Each states the loss plainly, states whether a
key is still saved, and offers the shortest action that ends it. Rows 4 and 4b never ask for the key
again: it is saved, so activation is a retry of one step (AC-7.12 row 4).

Every one of these states is reachable **after a restart**, because each is derived from persisted state —
the slot's status and the API home's markers — and not from a session flag. A restart therefore never
hides a recovery control, and never shows one the state does not justify.

### 8.4 Field guidance — activation versus storage alone (F4, AC-6.4, AC-6.8)

The text above the key field (`codex-api-key-block.component.ts:71-79`) is retained but **re-keyed**: it
describes what the button the user is about to press will do, not what the home currently holds. Today it
claims that *every* request is billed to the key and that saving *switches* the account, even where
`Save without activating` is offered next to it (`:98-101`). Both claims are wrong after separation.

| Button the guidance describes | Sentence |
| --- | --- |
| `Save key` (activates), API home signed out or new | `Saving this key signs the Codex (API) home in with it. OpenAI bills Codex (API) requests to this key's API account. The shared Codex home is unchanged. You confirm before anything changes.` |
| `Save key` (activates), API home holds a **verified** ChatGPT sign-in | `Saving this key signs the Codex (API) home out of ChatGPT and uses the key there instead. OpenAI bills Codex (API) requests to this key's API account. The shared Codex home is unchanged. You confirm before anything changes.` |
| `Save key` (activates), API home holds a **verified** API account | `Saving this key replaces the API account the Codex (API) home uses now. OpenAI bills Codex (API) requests to this key's API account. You confirm before anything changes.` |
| `Save without activating` (storage alone) | `Saving without activating stores the key in Ptah. No Codex home signs in or out, and no account changes anywhere. Codex (API) is not ready until the key is active in its own Codex home — and if Ptah was using an account it had recorded, saving clears that record, so Codex (API) stops being ready at once.` |
| `Save key`, API home unreadable (`unknown`) | `Ptah could not read the Codex (API) home, so the key is saved without being activated. Check again, then activate it.` (today's sentence, home made explicit) |

**The ChatGPT-occupied example, in full** (this is the case the retained text gets wrong). Separation
has happened. The **Codex (API) home** is signed in with ChatGPT — for example, someone signed it in
outside Ptah (S3 state D) — and a read of that home verified it. The user is in the Codex (API)
Credentials tab. Both buttons use the same target, the Codex (API) home that §8.0 selects:
`Save without activating` is offered only when that target holds ChatGPT
(`codex-api-key-block.component.ts:99-102`), and `Save key` raises branch A for the same target and the
same occupant (`codex-connection-confirmation.ts:78-82`).

- Pressing `Save key` raises branch A. Activation **replaces the local ChatGPT sign-in of the Codex (API)
  home**: it signs that home out of ChatGPT and uses the key there instead. The shared Codex home is
  unchanged.
- Pressing `Save without activating` stores the key and reports `storage: 'saved'`, with activation
  **unchanged**. No home signs in or out. The ChatGPT sign-in in the Codex (API) home stays as it is. The
  only observable change is that a recorded-account marker, if one existed, is gone — so the Codex (API)
  card reads `Key saved · not active` immediately (AC-6.13).
- **The case that is not branch A.** When the **shared** Codex home holds ChatGPT and the Codex (API) home
  is new or signed out, the target holds no ChatGPT sign-in. Only `Save key` is offered, and it raises
  branch **H** (§8.0, D-D12). What the shared home holds never selects a branch for the Codex (API) home.
- No result of either button names what the shared Codex home holds (AC-6.1).

No guidance sentence asserts what the **other** home holds (F5). Each sentence is about the home the
button acts on.

---

## 9. S6 — confirmation copy, keyed on the target home

Fixed vocabulary, used identically in every branch so the two homes are never confused:

- **"the Codex (API) home"** — the home only Codex (API) uses. Never "its directory", never a path.
- **"the shared Codex home"** — the ambient home, which Codex (subscription), the `codex` CLI and other
  tools use.
- **"Codex (API)" / "Codex (subscription)"** — the connection labels, from
  `CONNECTION_DISPLAY_NAMES` (`codex-connection-confirmation.ts:9-10`).

The `Affected now:` line keeps its existing form (`affected()`, `:126-128`) and lists **only** the
consumers bound to the target home (AC-6.3). A live verified legacy resume is a consumer of the shared
home: it appears in shared-home confirmations and never in Codex (API) home ones (AC-4.10).

**The filter is by home binding, not by connection label.** The two label groups that reach the
confirmation context today (`apiConsumers` / `subscriptionConsumers`, built at
`codex-api-key-block.component.ts:174-194`) split by *connection*, which is not the same split after
separation: a verified legacy resume is an `codex-api` consumer that is bound to the **shared** home.
Grouping by label alone would therefore put it in the Codex (API) list and omit it from the shared one —
the exact inversion AC-6.3 and AC-4.10 forbid. The design requires each live consumer to be attributed by
the home its stored binding names. The architecture phase chooses how that binding reaches the context;
the design fixes that `Affected now:` must never be derived from the connection label alone.

### 9.1 Branch table

`Target` is the home the action changes, chosen by §8.0. A branch that cannot occur for a target is marked
`n/a`.

**The rule that governs every body (F5): a confirmation states facts about its target home only.** About
the other home it says exactly one thing — that this action does not change it. It never asserts what the
other home holds, what it is signed in with, or that anything there keeps working, because the snapshot
that was read belongs to the target. Where the target's own occupant is not verified, the body uses
uncertainty language ("if ... then") instead of naming an occupant.

| Branch | Action | Target | Title | Body | Confirm | Tone |
| --- | --- | --- | --- | --- | --- | --- |
| **A** | activate / store-and-activate into a home whose **verified** occupant is a ChatGPT sign-in | Codex (API) home | `Use the API key in the Codex (API) home?` | `Codex keeps one account per home. This signs the Codex (API) home out of ChatGPT and uses your API key there instead. The shared Codex home that Codex (subscription) uses is not changed. OpenAI bills Codex (API) requests to this key's API account. Affected now: <api consumers>.` | `Activate key` | warning |
| A | same action, shared home, legacy state | — | n/a — this is the migration (AC-6.7); use M1 or M2 | | | |
| **B** | ChatGPT sign-in, target's occupant **verified** as an API account | shared Codex home | `Switch the shared Codex home to ChatGPT?` | `Codex keeps one account per home. Signing in with ChatGPT signs the shared Codex home out of <account>. From then on your ChatGPT plan pays for Codex (subscription). This does not change the Codex (API) home. Affected now: <shared-home consumers>.` | `Continue to ChatGPT sign-in` | primary |
| B | ChatGPT sign-in, target's occupant **unknown** | shared Codex home | `Sign the shared Codex home in with ChatGPT?` | `Codex keeps one account per home. Ptah could not read what the shared Codex home uses now. If it is signed in, signing in with ChatGPT ends that sign-in. From then on your ChatGPT plan pays for Codex (subscription). This does not change the Codex (API) home. Affected now: <shared-home consumers>.` | `Continue to ChatGPT sign-in` | primary |
| B | ChatGPT sign-in, legacy state | shared Codex home | today's title | today's body, unchanged (`:148-167`) — it is still accurate: before separation Codex (API) does stop | `Continue to ChatGPT sign-in` | primary |
| **C** | remove an active key | Codex (API) home | `Remove the active Codex (API) key?` | `Ptah removes the key and signs the Codex (API) home out of it. Codex (API) stops until you save and activate another key. The shared Codex home and Codex (subscription) are not affected.` | `Remove key` | danger |
| C | remove an active key, legacy state | shared Codex home | today's title | today's body, unchanged (`:168-175`) | `Remove key` | danger |
| **D** | remove an inactive saved key | Codex (API) home | `Remove the saved Codex (API) key?` | home holds ChatGPT: `The key is not active. The ChatGPT sign-in in the Codex (API) home stays as it is. This changes no other Codex home.` · home signed out: `The key is not active. The Codex (API) home stays signed out. This changes no other Codex home.` | `Remove key` | danger |
| D | remove an inactive saved key, **before separation — the legacy state or the neither state** (for example, a saved inactive key with no marker, FA-2) | shared Codex home | today's title | today's body, unchanged (`:176-195`) — before separation there is one home and today's wording is correct | `Remove key` | danger |
| **E** | consent to the API account already active | Codex (API) home (after separation) | `Use the API account already active in the Codex (API) home?` | `The Codex (API) home is signed in with an API key that Ptah did not save. Ptah cannot see which key it is and does not copy or save it. OpenAI bills Codex (API) runs to that account. This changes no other Codex home.` | `Use active account` | primary |
| E | consent, **before separation** | shared Codex home | today's title | today's body, unchanged (`:196-203`), plus `Other tools that use the shared Codex home also use that account.` | `Use active account` | primary |
| **F** | replace the API account in the home | Codex (API) home | `Replace the API account in the Codex (API) home?` | `Codex keeps one account per home. The Codex (API) home is signed in now with <account>. This key replaces it, and OpenAI bills Codex (API) requests to this key's API account. This changes no other Codex home. Affected now: <api consumers>.` | `Use this key` | warning |
| **H** | sign a signed-out home in with the key — **including the first activation into a new API home** (§8.0) | Codex (API) home | `Sign the Codex (API) home in with the API key?` | `The Codex (API) home is signed out. Ptah signs it in with this key, and OpenAI bills Codex (API) requests to this key's API account. No account is replaced and nothing is signed out. This changes no other Codex home. Affected now: <api consumers>.` | `Activate key` | warning |
| **I** | remove a key whose ownership is unconfirmed | Codex (API) home | `Remove the saved Codex (API) key?` | `Ptah cannot confirm that the Codex (API) home uses this key. Ptah removes the key from Ptah only and does not sign the home out.` + known account: `The home keeps the API account it uses now.` · unknown: `Check again after removal to see which account the home uses.` | `Remove key` | danger |
| I | same action, **before separation — the legacy state or the neither state** (for example, a saved key with no marker, FA-2) | shared Codex home | today's title | today's body, unchanged — D and I share one case block (`:176-195`) | `Remove key` | danger |
| **stop** | withdraw consent for the externally signed-in account | the home the consent was recorded on — the Codex (API) home after separation, the shared home before it | **no confirmation** | `stop` carries `confirmation?: never` (`codex-connection-confirmation.ts:31`) and raises no prompt. It is a one-press withdrawal whose consequence is carried entirely by its result sentence (§9.3) and by state E3 (§6.1). The design adds no prompt here | `Stop using the active account` (ghost) | — |
| **M1** | migration from the saved slot | Codex (API) home (new) | `Move your saved key into its own Codex home?` | `Ptah activates your saved key <hint> in a new Codex home that only Codex (API) uses. **OpenAI bills Codex (API) requests to this key's API account.** The shared Codex home is not changed: it stays signed in with this API key, and other tools that use it keep billing to that key. Ptah copies nothing out of the shared home.` | `Move key` | primary |
| **M2** | migration with new input (both cases of §8.2) | Codex (API) home (new) + Ptah's key slot | 2a: `Save this key and move Codex (API) to its own home?` · 2b: `Replace your saved key and move Codex (API) to its own home?` | `Ptah saves the key you entered and activates it in a new Codex home that only Codex (API) uses. **OpenAI bills Codex (API) requests to this key's API account.** ⚠ **Read this first.** Before writing the key, Ptah stops using the shared Codex home for Codex (API). Even if the save fails, Codex (API) can lose access. Other tools keep using the current API account in the shared home. If Ptah stops before it changes anything, nothing changes and Codex (API) keeps working as it does now. Ptah always tells you which step failed, whether your key is saved, and what to do next.` + case 2b: `Your previously saved key is replaced.` | `Save and move` | warning |
| **X** | the separate sign-out of the shared home (AC-7.8) | shared Codex home | `Sign the shared Codex home out of the API key?` | `Ptah signs the shared Codex home out of its API account. Other tools that use this Codex home lose that API sign-in. This does not change the Codex (API) home. Affected now: <shared-home consumers>.` | `Sign out` | danger |

`<account>` is the existing `account()` phrase (`:113-124`): `the API account of your saved key •••• ab12`
/ `an API account that Ptah did not save` / `an API account that Ptah did not activate`. Unchanged.

### 9.2 What each branch must never say (AC-6.1, AC-6.8, AC-6.13)

| Forbidden claim | Branches it must not appear in | Why |
| --- | --- | --- |
| `Codex (subscription) stops working until you sign in with ChatGPT again` | A, F, H, C, D, I when the target is the Codex (API) home | the subscription keeps the shared home (AC-6.1) |
| `This signs the home out of ChatGPT` referring to the shared home | A, F, H targeting the Codex (API) home | the shared home is untouched (AC-6.1) |
| `OpenAI bills every Codex request from Ptah to this key's API account` | A, F, H after separation | only Codex (API) requests are billed there (AC-6.4) |
| `Your saved Codex (API) key stays in Ptah, not active` | B after separation | the key stays active in the Codex (API) home (AC-6.2) |
| `Codex (API) stops` | B after separation | Codex (API) has its own home (AC-6.2) |
| any replacement language | store-only save, D, I | the action leaves the occupant alone (AC-6.8, AC-6.13) |
| any consumer bound to the other **home** | every branch | `Affected now:` lists the consumers of the target home only, each attributed by the home its stored binding names, never by its connection label (§9). A verified legacy resume of Codex (API) is a consumer of the shared home, so it appears in B and X and never in A, F or H (AC-6.3, AC-4.10) |
| any file-system path, in title, body, hint, badge, toast or error | every branch and every state | NFR-2 |
| any statement about what the **other** home is signed in with, or that a sign-in there "keeps working" | every branch (A, H and X said this in revision 1) | the snapshot read belongs to the target home; the other home's occupant is unverified (F5) |
| `Codex (API) ... goes on using your saved key` | B, X | there may be no saved key, and the API home may hold external consent, no key or no admission (F5) |
| a named occupant of a home whose read failed, was never made, or was made only before the attempt | every branch and every result | an occupant is asserted only from a verified read; a result needs a read made after the attempt (F5, F7) |
| `Codex (API) does not use the shared Codex home` without "new runs" | the default-row hint, F's hint, every result | a verified legacy resume still runs there (AC-4.10, requirements lines 109-113) |
| a claim that *any* failure costs access | the D23 warning, M2, §8.3 | a stop before the invalidation preserves it (AC-7.7, F3) |

### 9.3 Result copy (AC-6.13)

Keyed on the result fields, not on the attempt. The existing `codexCommandMessage` shape is kept
(`:266-309`) with the home made explicit.

**Three independent facts, three independent clauses (F7).** A result reports `storage`, `activation` and
`logout` separately, because they fail separately. Every failed result answers three questions in this
order:

1. **Which step failed** — storing the key, signing the home in, or signing it out.
2. **Is a key still saved** — saved (and whether it is the old one or the new one), or not saved.
3. **Does the connection work now** — ready, or not ready and what makes it ready again.

No result asserts what a home is signed in with unless a read made **after the attempt** verified it. A
read made before the attempt proves nothing about the result: a failed login can leave the home in a
state that the earlier read did not see. A failed activation probe verifies nothing, and a newly
provisioned home has no previous occupant to name. Without a verified post-attempt read, a result omits
the occupant, reports the storage outcome and the actual activation outcome, and offers the retry that
fits them.

**Unconfirmed is not failed** (`api-key-methods.ts:415-420`). `activation: 'unconfirmed'` means the
switch may have happened, so its sentences never say that Codex did not switch. `activation: 'failed'`
means it did not happen, so its sentences never say that Ptah could not confirm. The two keep separate
rows and separate primary controls (`Check again` versus `Activate the saved key`).

| Result | Sentence |
| --- | --- |
| `storage: 'saved'`, `activation: 'failed'`, occupant **verified by a read made after the attempt** | `Your key is saved. Codex did not switch to it in the Codex (API) home, which uses <the occupant that the post-attempt read verified>. Activate the saved key again, replace it, or remove it.` — an occupant read before the attempt never fills this slot |
| `storage: 'saved'`, `activation: 'failed'`, **no verified post-attempt read** (new home, a failed or unreadable follow-up probe, or only a pre-attempt read) | `Your key is saved. Codex did not switch to it in the Codex (API) home, so Codex (API) is not ready. Activate the saved key again, replace it, or remove it.` — no occupant is named |
| `storage: 'unchanged'`, `activation: 'failed'` — **activation of an already saved key**, no storage attempt | `Codex did not switch to your saved key in the Codex (API) home. Your saved key is unchanged, and Codex (API) is not ready. Try activating it again.` — it must not say a key "was saved", because nothing was stored |
| `activation: 'unconfirmed'` after a **successful** save | `Your key is saved. Ptah could not confirm which API account the Codex (API) home uses. Check again — you do not need to enter the key again.` |
| `activation: 'unconfirmed'` with `storage: 'unchanged'` — activation of an already saved key, no save | `Ptah could not confirm which API account the Codex (API) home uses. Your saved key is unchanged. Check again — you do not need to enter the key again.` — it never says that a key was saved, and never says that the activation failed |
| **Saved-slot migration, provisioning or activation failed** (AC-7.7) | `Codex (API) still uses the shared Codex home and works as before. Ptah could not <create the new Codex home \| activate your key there>. Your saved key is unchanged. You can try the move again.` — admission survives, so this result says the connection still works, and the migration offer stays |
| store-only save on an unreadable home | `Your key is saved. Ptah could not read the Codex (API) home, so the key is not active. Check again, then activate it.` |
| **store-only save that cleared a marker** under the slot rule | `Your key is saved and not active. Codex (API) is not ready until a key is active in its own Codex home.` — the card and the row show `Key saved · not active` **at once**, even when the home itself is still signed in, because readiness came from the marker, not from the sign-in. No text says the connection stays ready (AC-6.13, AC-7.11) |
| branch A success | `Codex (API) now uses the API key in its own Codex home. No other Codex home changed.` |
| branch F success | `Codex (API) now uses this API key in its own Codex home. The key replaced the API account that this home used before.` — the replacement is scoped to the Codex (API) home. No sentence says the previous account is no longer used: it may still be in use elsewhere |
| branch H success (including the first activation) | `Codex (API) now uses the API key in its own Codex home. No account was replaced.` |
| branch C success | `Key removed, and the Codex (API) home signed out of it. No other Codex home changed.` |
| branch C, `logout: 'signed-out'` but the home read as signed out already | `Key removed. The Codex (API) home was already signed out.` |
| branch C, `logout: 'failed'` | `The key was removed from Ptah, but the Codex (API) home may still be signed in with it. Check again.` |
| branch C, `logout: 'skipped'` | `Key removed. Ptah did not sign the Codex (API) home out, because it could not confirm that the home uses this key.` |
| branch D success (`logout: 'unchanged'`) | `Key removed. The ChatGPT sign-in in the Codex (API) home is unchanged.` / `Key removed. The Codex (API) home stays signed out.` |
| branch I (`logout: 'skipped'`) | `Key removed from Ptah only. Ptah could not confirm that the Codex (API) home uses this key, so it did not sign the home out.` |
| the same three delete branches **before separation** | identical sentences with "the shared Codex home" in place of "the Codex (API) home" — the branch set does not change, only the target (FA-2) |
| branch E success | `Codex (API) now uses the API account already active in its own Codex home. Ptah did not save a key.` |
| branch E success **before separation** | `Codex (API) now uses the API account already active in the shared Codex home. Ptah did not save a key. Other tools that use that home use the same account.` |
| `stop` success, after separation | `Codex (API) no longer starts new runs with that account. Nothing was signed out, and the account is unchanged. Allow it again, or activate a key, in the Codex (API) home.` |
| `stop` success, before separation | `Codex (API) no longer starts new runs with that account in the shared Codex home. Nothing was signed out.` |
| **marker lost without an action** (failed probe, key change, outside sign-in) | `Codex (API) does not start new runs with that account any more. Allow it again, or activate a key, in the Codex (API) home.` — same wording as a withdrawal, because the recovery is the same (AC-3.9, AC-7.10) |
| M1 success | `Codex (API) now runs in its own Codex home. The shared Codex home is unchanged.` |
| M2 success | `Your key is saved, and Codex (API) now runs in its own Codex home.` |
| preflight refusal | `Nothing changed.` plus the refusal reason |

Every sentence in this table that names a home names **one** home. Where a result needs to say that the
other home was untouched it says "No other Codex home changed", which is true without claiming what that
home holds.

---

## 10. Responsive behaviour

The drawer is a side panel in the Electron Settings page; the Accounts tab inherits the form-section grid
(`form-section.component.ts:58-64`): one column below the 640px container query, two columns
(`--ptah-form-section-aside-w` 15rem + fields up to `--ptah-form-section-fields-max-w` 36rem) above it.

| Width | Behaviour |
| --- | --- |
| ≈400px (narrow drawer / narrow window) | Rows wrap: the row container is `flex flex-wrap`, so the action cluster drops under the name/status column (`basis-40` on the text column, `ambient-account-row.component.ts:54`). The status line never truncates — it wraps. The form section is single-column; the `Out of date` badge and `Try again` stack under the heading. |
| Embedded sidebar width (≈520px) | Same single-column form section; the row still fits name + status + one control on one line. |
| ≥640px container width | Two-column form section. Rows keep their single line: avatar, name/status column (`flex-1 basis-40`), action cluster pushed right by `[margin-inline-start:auto]` (`accounts-tab.component.ts:232`). |
| Wide (≥1024px) | No change. The fields column is capped at 36rem, so the rows do not stretch into unreadable lines. |

The migration callout is a block inside the credentials sub-block: its action row is
`flex flex-wrap gap-[var(--ptah-gap-controls)]`, so `Save and move` / `Cancel` wrap rather than overflow
at 400px.

Long account labels: the Codex (API) row name uses `block truncate` with a `title`
(`accounts-tab.component.ts:203-206`); the default Codex row name uses `break-words` and does not
truncate, because its name is fixed and short (`ambient-account-row.component.ts:54`).

---

## 11. Accessibility specification

### 11.1 Roles and names

| Element | Role | Accessible name |
| --- | --- | --- |
| The view | `region` | `Codex accounts` |
| The list | `list` | `Codex accounts` |
| Default Codex row | `group` | `Default Codex account` (via `aria-labelledby="codex-default-account-name"`) |
| Codex (API) row | list item | its visible name; actions name themselves |
| `Check` | button | `Check the default Codex account` |
| `Open credentials` | button | `Open the Codex (API) credentials` — the only control on the Codex (API) row; there is no `Manage` on the Codex side (§6.3) |
| Status word | text | the word, with the hint in `title` **and** an `sr-only` sibling (`ambient-account-row.component.ts:76-79`) |
| Stale badge | `status` | `Out of date` |
| Loading list | `list` with `aria-busy="true"` | `Codex accounts` |
| Migration callout | `group`, `tabindex="-1"` | the callout title (`codex-api-key-block.component.ts:56`) |
| Confirmation prompt | `group`, `tabindex="-1"` | `prompt.title` |
| Result sentence | `status` when `ok`, `alert` when not (`:52`) | — |
| Progress sentence | `status aria-live="polite"` (`:50`) | — |

### 11.2 Focus order and keyboard paths

Accounts view, list: tab bar → aside controls if present (`Out of date` is not focusable; `Try again`
is) → default Codex row `Check` → the Codex (API) row's `Open credentials` → the rest of the drawer.
Within a row, DOM order is name/status (not focusable) then actions, so the reading order and the tab
order match.

- `Open credentials` moves focus to the Credentials tab panel of the same drawer, the same way the drawer
  already moves focus on a tab change. **No Codex control opens a detail view**, so the detail focus
  transfer at `accounts-tab.component.ts:70-71` (`DETAIL_HEADING`) and the `Back` return are Claude-only
  paths and are unchanged.
- Busy controls stay focusable and are only `aria-disabled` + `aria-busy`
  (`button-host.ts:27-28`), so focus is never dropped mid-operation.
- A control that disappears because its state ended (`Check` after a successful check) moves focus to the
  row name only if it held focus at that moment (`ambient-account-row.component.ts:130-150`). Otherwise
  focus is left alone.
- Migration: the callout takes focus when it opens (`tabindex="-1"` on the group). `Save and move` and
  `Cancel` are both reachable; `Escape` inside the prompt cancels it, matching the existing prompt block.
- Every write announces through the page's persistent toast region
  (`SettingsSaveFeedbackService.announce`), not an inline line in the tab
  (`accounts-tab.component.ts:84-92`).
- `motion-reduce:animate-none` on every spinner (`:209`, `:270`); `--ptah-duration-*` collapse to `0.01ms`
  under reduced motion (`ptah-tokens.css:569-578`).

### 11.3 Contrast — measured

Criterion: **WCAG 2.1 AA** — 4.5:1 for body text, 3:1 for large text and for non-text UI boundaries. The
project states no other standard; its own guard specs enforce 4.5:1 on muted text
(`apps/ptah-extension-webview/src/app/base-content-muted.spec.ts`) and on every state ink
(`state-ink-contrast.spec.ts`).

Measured with the WCAG relative-luminance formula on the literal theme values in
`apps/ptah-extension-webview/tailwind.config.js:317-358` (`ptah-glass`, the dark default, `index.html:2`)
and `:361-403` (`ptah-glass-light`). Backgrounds: `base-100` `#17191d` / `#f7f3fd`, `base-200`
`#202329` / `#eee8f8`, `base-300` `#2a2e35` / `#e2daf1`.

| Pair (foreground on background) | ptah-glass | ptah-glass-light | Verdict |
| --- | --- | --- | --- |
| `base-content` on `base-100` (row name, status word) | 15.71 | 15.39 | pass |
| `base-content` on `base-200` (credentials sub-block) | 14.05 | 14.05 | pass |
| `state-ink-done` on `base-100` (`Ready` dot) | 10.61 | 6.63 | pass |
| `state-ink-done` on `base-200` | 9.49 | 6.06 | pass |
| `state-ink-need` on `base-100` (`Signed out`, `Key saved · not active`) | 9.77 | 5.69 | pass |
| `state-ink-need` on `base-200` | 8.74 | 5.20 | pass |
| `state-ink-err` on `base-100` (`Unavailable`, attention spine) | 8.43 | 6.90 | pass |
| `state-ink-err` on `base-300` | 6.53 | 5.58 | pass |
| `state-ink-run` on `base-100` (`Working…`) | 9.19 | 7.23 | pass |
| `state-ink-idle` on `base-100` (`Status unknown`, `Not set up yet`) | 13.07 | 6.09 | pass |
| `state-ink-idle` on `base-300` | 10.13 | 4.93 | pass |
| `primary-content` on `primary` (primary buttons) | 9.88 | 6.16 | pass |
| **`warning` border on `base-200`** (callout edge) | 7.72 | **1.83** | **fails 3:1 in the light theme** |

Muted text (`text-base-content-muted`, `--bcm`) is not measured here by hand: it is generated per theme and
pinned at ≥4.5:1 by `base-content-muted.spec.ts`, which recomputes it from the theme source. Using the
utility — never `text-base-content/NN` — is what keeps it compliant (`no-alpha-base-content.spec.ts`).

**Consequence, binding on the implementation**: the `border-warning` edge of the migration callout and of
every confirmation prompt is decorative in `ptah-glass-light`. It must never be the only indication that a
block is a warning. The rule has **one** definition, and the two tiers below are what every example in
this document follows (F8):

| Tier | Which blocks | Required treatment |
| --- | --- | --- |
| **Loss-bearing warning** — the block says access can be lost | the §8.2 migration callout (both cases) and the **M2** confirmation | all four cues: the `border-warning` edge, a `ptahBadge tone="warn"` chip reading `Read this first`, a `TriangleAlert` icon marked `aria-hidden="true"`, and the bold lead sentence that states the consequence |
| **Consequence warning** — the block says something is replaced or signed out, with no risk of loss | the branch **A**, **F**, **H**, **C**, **D**, **I** and **X** confirmations | the existing prompt grammar: the `border-warning` (or `border-error`) edge, a bold title, and a body sentence that states the consequence in words (`codex-api-key-block.component.ts:56-59`). No badge and no icon |

Both tiers satisfy the same requirement — the meaning survives without the edge — and neither relies on
color alone. The distinction is not decorative: the badge and the icon exist to make the two blocks that
can cost the user access stand out from the seven that cannot. A design that badged all nine would make
none of them stand out.

This is a constraint on the new blocks only. No existing prompt changes, and no shared token changes.

---

## 12. Visual check scope for the later phase

The Electron visual check (AC-6.10, NFR-7, D19 condition 2) belongs to a later phase, not to this one.
This design names its scope:

1. The Codex group, both cards, in the states `Ready`/`Ready`, `Ready`/`Not set up`, and
   `Ready`/`Status unknown`.
2. The `codex-api` drawer tab bar, showing the Accounts tab in position two.
3. The Codex Accounts view, states A, B, C/D, E1/E2/E3, F and G of §6.1, plus `loading` and `stale`.
4. The migration callout, both cases of path 2, including the row-3 and row-3b recovery states.
5. The confirmation prompts for branches A, B, H (first activation), M1, M2 and X.
   **Plus one negative check**: with `codex-api` selected, the Accounts view renders no `Manage` control
   and no detail view, and the Claude drawer still renders both (§6.3, AC-8.1).
6. **The Claude Accounts tab**, before and after, which must look and behave exactly as it does today
   (AC-6.12, AC-8.6, D19 condition 2).
7. The `gemini-api` drawer, before and after, proving it still has three tabs (AC-6.11, AC-8.5).

All of it in both themes (`ptah-glass` and `ptah-glass-light`), with an isolated profile.

---

## 13. Developer handoff — surface to criterion

| Deliverable | Satisfies |
| --- | --- |
| S1 Codex group, independent status, `Status unknown` / `Unavailable` states | AC-6.5, AC-3.1, AC-6.9, AC-3.7, AC-7.9 |
| S2 Accounts tab keyed on the id `codex-api`; kind table untouched | AC-8.4, AC-8.5, AC-6.11 |
| S3 Codex Accounts view, states A-I, no path, masked hint only | AC-6.6, AC-6.9, AC-8.3, NFR-1, NFR-2 |
| **S3 §6.3 provider scoping**: explicit binding at the drawer, every provider-dependent read keyed on `provider()`, the detail branch Claude-guarded, the Codex row free of `Manage`, the finite RPC list by action, the named Codex source for `Check` | **AC-8.1**, AC-8.7, AC-6.12, NFR-8 |
| **S3 state E3** — the distinct post-withdrawal / lost-marker state, with its Credentials route, after a restart, offered for the Codex (API) home only | **AC-3.9**, AC-7.10, D-P11 |
| **No surface for AC-8.2** — and that is the design's statement, not an omission. AC-8.2 is a test obligation on the Claude path. What this design guarantees it can assert: the drawer passes the literal `'claude'`, which is the input's own default, so no Claude render, accessible name, RPC call, parameter shape, refusal code or summary changes; §6.3 lists every line that becomes provider-keyed, which is the complete surface the identity test has to cover from the UI side | **AC-8.2**, AC-8.6, NFR-8 |
| S3 Claude path unchanged (default input, same labels, same rows) | AC-6.12, AC-8.3, AC-8.6, NFR-8 |
| S4 separate Codex default row; `ambient-account-row.component.ts` and `account-presentation.ts` not in the diff | AC-8.7, AC-6.6, NFR-3 |
| S5 migration offer, path 1 and both cases of path 2 | AC-7.1, AC-7.5 |
| S5 pre-slot warning and the row-1 to row-5 recovery states, with controls from persisted state | AC-7.12, AC-7.7, AC-7.9, D23 |
| **S5 §8.4 field guidance**, activation versus storage alone, with the ChatGPT-occupied example | AC-6.4, AC-6.8, AC-6.13, AC-7.11 |
| **S6 §8.0 selection contract**: support, separation, action, target; first activation as a signed-out new API home with one confirmation; the unreadable home kept distinct; legacy routed to M1/M2 | **AC-1.6**, AC-6.1, AC-6.7, AC-6.9, AC-7.5 |
| S6 branch copy keyed on the target home, with the other home described as unchanged only | AC-6.1, AC-6.2, AC-6.4, AC-6.7, AC-6.8 |
| S6 `Affected now:` from the target home only | AC-6.3, AC-4.10 |
| S6 result copy from the result fields | AC-6.13, AC-2.7 |
| S6 separate shared-home sign-out confirmation | AC-7.8 |
| §11.3 contrast table and the warn-border consequence | AC-6.10, NFR-7 |
| §12 visual-check scope, both themes, Claude tab included | AC-6.10, NFR-7, D19 condition 2 |

Constraints the architecture phase inherits:

- The Accounts view needs **exactly two** account RPC methods for `codex-api` and no others:
  `provider:listAccounts` and `provider:getAccountStatus`, both with `provider: 'codex-api'` (§6.3). It
  needs no write method, no operation method, no `addAccount` (D-D1) and no Codex ambient method: the
  default row's `Check` reads `AuthStateService.codexHome`. Every other method — including
  `provider:getAmbientClaudeStatus` and `provider:revealAccountEmail` — keeps today's behaviour and
  today's refusals, because this design gives them no Codex caller (AC-8.1). The architecture phase may
  only *narrow* this list, never widen it, without returning to Gate 1.7.
- Any further item that would change Claude behaviour stops and asks the user first (AC-8.8, D19
  condition 4).
- The independent review lists every changed Claude path (D19 condition 5).

---

## Decisions

| # | Decision | Options considered | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D-D1 | The Codex Accounts view has **no `Add account` control**. | (a) no Add; (b) Add that provisions an empty Codex (API) account. | AC-6.6 gives the design the optional Add action. The Codex account set is fixed: one default plus at most one Codex (API) account, and FA-1 says Ptah creates the API home at the first key activation, while "a store-only save creates nothing". An Add button would create an account the user cannot use and would contradict "at most one Codex (API) account exists" (AC-7.12). | Yes |
| D-D2 | The default Codex account is a **new component** `ptah-codex-default-account-row`, visually identical to the Claude ambient row. | (a) new component; (b) generalize `ambient-account-row`. | `decisions.md` D18 puts (b) out of scope; AC-8.7 forbids a diff of that file. | No (settled by the user) |
| D-D3 | Row name `Default Codex account`, avatar letter `C`. | `Shared Codex account`, `Existing Codex login`, `Default Codex account`. | "Existing Codex login" mirrors Claude but is false when the home is signed out. "Shared" is accurate but leaks the mechanism before the user needs it. "Default" states the role, matches AC-6.6's own words ("the default Codex account"), and needs no path. | Yes |
| D-D4 | The region and list `aria-label` become `Codex accounts` for `codex-api`; Claude keeps `Claude accounts`. | (a) per-provider label; (b) one neutral `Accounts` label for both. | (b) would change the Claude accessible name, which AC-6.12 and AC-8.6 forbid. | No |
| D-D5 | The Codex (API) row offers **no write and no detail view**. Its only control, in every state, is `Open credentials`. | (a) a row `Sign in`/`Activate` primary, as the Claude row has; (b) `Manage` opening the shared `account-detail-view`, with the host filtering its actions; (c) read-only + a route to Credentials. | **Revised in round 1 (review F1).** Revision 1 chose (b). That was unsafe: `account-detail-view.component.ts` offers "Connect this account to Claude" (`:61`), email reveal (`:92`), sign-in controls (`:189-222`), rename (`:237-247`) and removal with Claude-specific consequences (`:294-320`), and the parent wires all six operations directly (`accounts-tab.component.ts:117-132`). A host-side refusal arrives *after* the control has already been rendered and pressed, so it cannot keep a Codex user out of a Claude control — and AC-8.7 forbids editing that file to hide them. (a) is wrong for the same reason as before: a Codex API home is activated from a key, which lives in Credentials and needs a confirmation. (c) removes the entry point instead of guarding it: with no `Manage` and a Claude-guarded detail branch, the Claude controls have no Codex code path at all, and AC-8.1's provider boundary becomes a structural fact rather than a runtime promise. The cost is one extra click to reach a write, on a view that is read-only by design (D-D7). | Yes |
| D-D6 | No masked key hint in the Accounts list; at most one in the detail view. | (a) hint in the row; (b) hint in the detail only; (c) no hint anywhere. | AC-6.6 permits a hint but does not require it. The credentials block already shows it (`codex-api-key-block.component.ts:40`); repeating it in a list of two rows adds noise and one more place to leak from. | Yes |
| D-D7 | The migration offer lives in the **Credentials** tab, not in the Accounts view. | (a) Credentials; (b) Accounts; (c) both. | AC-7.1 says the offer is "in the Codex (API) settings"; the migration is a credential write with a key field and a confirmation, and `codex-api-key-block` already owns that flow and its guards. The Accounts view stays read-mostly, which is what keeps it calm. | Yes |
| D-D8 | The D23 warning appears **twice**: in the migration callout before the key field, and in the M2 confirmation body. | (a) callout only; (b) confirmation only; (c) both. | D23 requires the warning "BEFORE the slot is touched". The confirmation is the last stop before the write, but a user who has already typed a key has committed attention; the callout warns before the field. AC-7.5 separately requires the confirmation text to state the loss. Both are therefore required, and they are not redundant. | No (D23) |
| D-D9 | Vocabulary is fixed to "the Codex (API) home" and "the shared Codex home". | several phrasings. | NFR-2 forbids a path, so the two homes need names a user can tell apart without one. "Shared" is the one true, non-location property of the ambient home, and the task's own Terms call it the shared home. | Yes |
| D-D10 | The warn border is never the only warning cue, in **two tiers**: all four cues for a loss-bearing warning, the existing title-plus-consequence grammar for a consequence warning (§11.3). | (a) border only, as the existing prompt; (b) all four cues on every warning block; (c) two tiers. | Measured: `warning` on `base-200` is 1.83:1 in `ptah-glass-light` (§11.3), below the 3:1 non-text threshold, so (a) fails. Revision 1 wrote (b) as the rule but shipped (c) in its examples (review F8). (c) is the one chosen: both tiers carry the meaning in words, and reserving the badge for the two blocks that can cost access is what makes those two visible among nine warning-toned prompts. | No (accessibility); the tier split is reversible |
| D-D12 | The **first activation** is presented as branch H against a new, signed-out Codex (API) home — one confirmation, no replacement language, nothing written before approval. | (a) reuse the shared home's snapshot (what the current guard forces); (b) a dedicated "create and activate" prompt; (c) branch H on the provisioned-but-signed-out target. | (a) is the F2 defect: it can select branch A and tell the user their ChatGPT session will be replaced, or refuse activation outright (`codex-connection-confirmation.ts:72,76-77`). (b) adds a tenth prompt for a state branch H already describes exactly — a signed-out home being signed in. (c) satisfies AC-1.6 word for word ("the confirmation describes a new, signed-out API home: it states no replacement of an account and no ChatGPT sign-out") and keeps the prompt set at nine. Requirement-derived, so not a new design constraint. | Yes |
| D-D13 | External-account consent has **three** row states: `Using an account Ptah did not save` (consent recorded), `Consent required` (never granted), `Consent required` with the post-stop sentence (withdrawn or marker lost). | (a) one state, dot-differentiated, as revision 1; (b) two states; (c) three states. | (a) reports active use while new starts are refused, and leans on color for the difference (review F6, README's own color-independence claim). AC-3.9 requires a distinct post-withdrawal state that survives a restart. (b) would merge "never granted" with "withdrawn", which need the same control but not the same sentence — the second must say runs stopped. Requirement-derived (AC-3.8, AC-3.9), so not a new design constraint. | Yes |
| D-D11 | `Status unknown` and `Unavailable` are two different states, not one. | (a) one `Unknown` state; (b) two. | AC-6.9 says "unknown **or** unavailable", and AC-3.7 distinguishes a home that cannot be read from a host whose account store is missing or failed (NFR-6, D-P9). The recovery differs: `Check` versus `Try again`. | Yes |

## Design-introduced constraints

Only these are `design-proposed`. Everything else in this document is `user-requested` (the task
requirements and `decisions.md`) or `project-rule` (the token files, the guard specs and the existing
components).

There are **eight**, the same eight listed in `prototype/README.md` under
`## Lane-introduced constraints`. Revision 1 listed six here against eight there (review F9); the count is
reconciled, and nothing was added or dropped.

1. `design-proposed` — no `Add account` control in the Codex Accounts view (D-D1).
2. `design-proposed` — the Codex (API) row carries no write and no detail view; `Open credentials` routes
   to the Credentials tab instead (D-D5, revised in round 1).
3. `design-proposed` — no masked key hint in the Accounts list (D-D6).
4. `design-proposed` — the fixed vocabulary "the Codex (API) home" / "the shared Codex home" (D-D9).
5. `design-proposed` — the row name `Default Codex account` and the avatar letter `C` (D-D3).
6. `design-proposed` — a loss-bearing warning block pairs the warn border with an icon, a `warn` badge and
   a bold lead sentence; a consequence warning keeps the existing title-plus-sentence grammar (D-D10).
   This follows from a measured contrast failure, so it is a design-proposed *implementation* of an
   accessibility rule the project already enforces elsewhere.
7. `design-proposed` — the migration offer lives in the Credentials tab, not in the Accounts view (D-D7).
8. `design-proposed` — `Status unknown` and `Unavailable` are two distinct states with different recovery
   controls (D-D11).

D-D12 (first activation as branch H) and D-D13 (three consent states) are **not** on this list: both are
required by AC-1.6, AC-3.8 and AC-3.9 and are therefore `user-requested`, not design-proposed.

`project-rule` constraints worth restating for the implementer, with their sources:

- Muted text uses `text-base-content-muted`, never `text-base-content/NN`
  (`no-alpha-base-content.spec.ts`).
- Every Settings dropdown uses `ptah-select` and every text field uses `ptah-field`
  (`docs/design-system/settings/README.md`, binding user decisions of 2026-11-17/18). The key field in
  S5 is already a `ptah-field` (`codex-api-key-block.component.ts:82`).
- Settings PRs pass the screenshot gate (`docs/design-system/settings/visual-gate.md`).

## Gate 1.7 round 1 — what changed and where

| Finding | Severity | Resolution | Where |
| --- | --- | --- | --- |
| F1 Accounts path can open Claude controls | Blocking | The Codex (API) row loses `Manage`; the detail branch is Claude-guarded; every provider-dependent read is keyed on `provider()`; the drawer binding is explicit; the RPC list is finite and named by action; the Codex source for `Check` is named. Neither protected Claude presentation file needs an edit | §2, §3, §6, **§6.3**, §11.1-11.2, §12, §13, D-D5 |
| F2 no viable first-activation / migration selection | Blocking | A four-input selection contract; first activation as branch H against a new signed-out API home with one confirmation; the unreadable home kept distinct; legacy routed to M1/M2 including replacement; revision revalidation and the unsupported host preserved; the incompatible `ptahActivated` suppression removed; command representation left to architecture | **§8.0**, §9.1 (H, M1, M2), D-D12 |
| F3 new-input warning misstates recovery | Serious | Two introductions (2a, 2b), one shared warning with the failure-before-change carve-out, recovery keyed on persisted state in all four rows | §8.2, §8.3, §9.1 M2 |
| F4 billing and store-only guidance disagree | Serious | The billing sentence in M1 **and** M2; a field-guidance table separating activation from storage alone; the ChatGPT-occupied example with its unchanged activation result | §8.1, **§8.4**, §9.1 |
| F5 copy assumes facts about the other home | Serious | A target-home-only rule; A limited to a verified ChatGPT occupant; B's unknown-occupant variant; F, X and the default-row hint scoped; shared D/I rows; withdrawal without a prompt; pre-separation B/C/E results; the consumer filter by home binding, not by label | §7, §9 intro, §9.1, §9.2, §9.3 |
| F6 consent and withdrawal share one sentence | Serious | Three states E1/E2/E3 with distinct words and the Credentials route; AC-3.9's post-stop state added; renewed consent after separation offered for the API home only | §6.1, §9.3, D-D13 |
| F7 result copy invents an occupant | Serious | Storage, activation and logout worded independently; step, saved-key and readiness stated; occupants only from verified reads; no-attempt / failed / unconfirmed distinguished; C, I and D branches preserved; the marker-clearing store-only card shown immediately | §9.3, §8.3 |
| F8 two definitions of the warning treatment | Moderate | One rule in two tiers, with every example assigned to a tier | §11.3, D-D10 |
| F9 prototype scope and token provenance | Minor | Honest description of the sample sheet; missing samples added; eight constraints in both documents; the scaffold background taken from `ptah-glass` `base-100` | header, §11.3 note, `## Design-introduced constraints`, `## Prototype`, `prototype/README.md` |

Explicitly **not** changed, because the review accepted them: the dropped `Add account` control (D-D1),
the 1.83:1 light-theme measurement and its text-cue compensation, D23's warning placement and
failed-save consequence, and the stated limits (no Electron render, no screen-reader run).

## Clarifications Needed

None. Every open point raised by the review was settled from the approved requirements, the existing
components or the token sources, and is listed under `## Decisions`. No user-reserved decision arose:
the two Blocking findings were resolved inside the approved scope, and both resolutions reduce what the
implementation may do rather than extend it.

---

## Prototype and the check that was run

`./prototype/index.html` is a self-contained **static sample sheet**, described honestly here because
revision 1 overstated it (review F9):

- It renders **one** authored surface set, cloned by a small script into a dark shell and a light shell,
  side by side. It carries a local copy of the literal token values of `ptah-glass` and `ptah-glass-light`
  because the app's production CSS purges classes the prototype's HTML does not appear in. Its page
  scaffold uses `base-100` of `ptah-glass`, so no color on the page is untraced.
- **There is no theme switch and no state switch**, and **no control acts**. Both themes are on screen at
  once, which is why no switch is needed; every state is a labelled sample, which is why no flow is.
- It shows a **named sample** of each surface's states, listed in `prototype/README.md`, not every state
  of this document. Round 1 added the states the review found missing: the default row's
  `Status unknown`, the three consent states E1/E2/E3, the first-activation confirmation (branch H),
  migration case 2b, branches C, E, F and I, the `stop` result, and the marker-clearing store-only save.
  Round 2 renders that save's changed S1 card (`Codex (API)` · `Key saved · not active`) beside its
  status sentence; the matching Accounts row is the separate sample S3 I. Round 2 also rebuilds the
  field-guidance sample around a verified ChatGPT sign-in in the Codex (API) home, and rewrites the
  copy of recovery row 3b. Recovery row 2 is specified in §8.3 only and is not rendered.
  States still absent are named in the README rather than implied to be present.
- It is not an Electron render and proves nothing about focus transfer, dispatch, RPC behaviour,
  persistence or billing.

The check that was actually run is recorded in `./prototype/README.md`. Read that file for what was
rendered, what was captured and what was not.
