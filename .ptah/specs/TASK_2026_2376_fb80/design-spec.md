# Design spec: Machine security profiles (Step 1)

Task TASK_2026_2376_fb80. Prototype: `prototype/index.html`. Design system applied: the existing Ptah webview system (Tailwind + daisyUI themes `anubis` / `anubis-light`, `libs/frontend/ui` tokens). No new tokens are introduced.

## 1. Audience and goals
Operators who pair a second computer (LAN box, VPS, hardened lab host) with the Electron app over SSH. They need to choose how much to trust a machine once, see the consequences in plain words, and later see and repair the machine's security state without reading logs. Source: task-description.md user stories and AC1-13.

## 2. Current-state evidence
- `libs/frontend/machines-ui/.../add-machine-pane.component.ts`: one form, "Connection settings" (alias with datalist), a "Pairing code" fieldset (8-cell code, `PAIRING_COMMAND` copy block) and a "Pair automatically via SSH" button; failure banner `border-state-err`; "Nothing was stored" line.
- `machine-list.component.ts`: listbox pane (search, loading skeleton, error + retry, empty text, roving tabindex, state ink + glyph).
- `machines-view/machine-overview.component.ts`: overview, connection banners, Retry now, readiness, Remove with confirm, workspaces and sessions entry.
- Tokens: `apps/ptah-extension-webview/tailwind.config.js`, `src/styles.css`, `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`.

## 3. Layout and hierarchy
### 3.1 Add machine (wizard in the existing detail/pane area, max width `max-w-4xl`)
Left column (md and up, `md:w-44`): ordered stepper `<ol>`, steps Machine, Profile, Host key, Tunnel key, Workspaces, Pairing, Summary. Below 768px it wraps into a row above the content. Content column `flex-1 min-w-0`, `gap-4`.

| Step | Content | Primary action | Blocking rule |
| --- | --- | --- | --- |
| 1 Machine | Alias input (datalist of ~/.ssh/config hosts, same validation as today) | Continue | Valid alias |
| 2 Profile | Three radio cards (name + one-line explanation), "This machine will be saved as <label>", settings table (8 rows), Advanced disclosure with a select per setting | Continue | Profile chosen |
| 3 Host key | Scanning state, then observed SHA-256 fingerprint, per profile control | Trusted: "Continue and pin on first connection". Remote: "The fingerprint matches — pin it" (+ "It does not match"). Strict: paste field + "Check fingerprint", Continue enabled only on exact match | Strict mismatch blocks and nothing runs; cancel or refusal leaves key untrusted (AC2) |
| 4 Tunnel key | Explanation, the exact authorized_keys line, "uses your own SSH identity through alias, never stored" (D2), Install / Skip | Install tunnel-only key | Strict: no skip; Continue only after verified (D3). Remote: Skip allowed, results in "Not hardened". Trusted: "Use my normal key" |
| 5 Workspaces | Radios: Selected folders (checkbox list) / All workspaces; access-mode line | Continue | Nothing preselected; All disabled unless effective Workspace access = All (D4) |
| 6 Pairing | Tabs: Pair via SSH / Enter code | Pair via SSH or Pair and connect | Code needs 8 chars; SSH tab disabled with an explanation when only the tunnel key is available (D2) |
| 7 Summary | "<alias> is connected", success alert, effective settings, "Open in Machines" | Open in Machines | |

Cancel (ghost) is on every step; Back (ghost) from step 2.

Advanced overrides (step 2): `<details>`, one labelled `select` per setting, option text marks "(preset)". A weaker option shows an inline warning in `text-state-need` with the preset value and consequence; a "Reset to preset" ghost button appears only when the value differs. A warning alert at the bottom names the settings and the future label "Custom (based on X)" and disappears when the last weaker override is reset (AC1). Stronger-than-preset: tag "Overridden", label unchanged (L3).

Settings table rows and defaults (D1, D9):

| Setting | Trusted LAN | Remote / VPS | Strict |
| --- | --- | --- | --- |
| SSH host key | Show fingerprint, pin on first connect | Confirm fingerprint, then pin | Paste expected, then pin |
| SSH key role | Normal key, tunnel key optional | Tunnel-only offered | Tunnel-only required |
| Workspace access | Selected folders (explicit All allowed) | Selected folders | Selected folders |
| Access mode | Read-write | Read-write | Read-only |
| Permission ceiling | yolo | auto-edit | ask |
| Token lifetime | No expiry (90 days selectable) | 5-min access, 30-day refresh | 5-min access, 7-day refresh |
| Token storage | Keyring preferred, warn on plaintext | Keyring required | Keyring required |
| Audit retention | Off (30 days selectable) | 30 days | 90 days |

Ceiling, lifetime, audit and access mode carry the badge "Saved — enforced in a later update" (D6, L2) in the add flow, the summary and the Machines card.

### 3.2 Machines
Header row (existing): title, Add machine. Existing approvals slot unchanged. Two columns from 768px (`md:grid-cols-[16rem_1fr]`), stacked below.

List row (existing pattern): name; line 2 state glyph + label; line 3 profile label (+ short risk phrases: "host key changed", "not hardened", "keyring unavailable").

Detail, top to bottom:
1. Identity: name, alias, actions Workspaces and sessions (outline), Re-pair (ghost), Remove (ghost, opens alertdialog with Cancel focused).
2. Connection badge + Retry now (ghost xs) when reconnecting; banners as today.
3. Blocking alert when host key changed (alert, with primary "Re-verify host key").
4. **Security card** (`rounded-box border-surface-border bg-base-200`, pad `--ptah-surface-pad`): header "Security" + profile label (or "Custom (based on X)" and the weaker settings listed under the table) + "Migrated as Trusted LAN" tag when applicable. Actions in the header: Change profile (outline xs), Re-verify host key (outline xs, hidden while the blocking alert shows its own), Fix (n) (primary xs) only when something needs remediation. Rows: Host key (badge: Verified / Pending first reconnect / Changed — blocked, with the fingerprint), Tunnel key (Hardened / Not hardened / Normal key), Token storage (OS keyring / Plaintext fallback / Keyring unavailable), Workspace access (+ mode), Permission ceiling, Token lifetime, Audit retention.
5. One inline panel at a time under the card: Change profile, Re-verify host key, or Fix (each focus-moves to its heading and returns focus to its trigger on close).
6. Readiness (existing component, unchanged).

Change profile panel: three radios, a "What this needs" list for the chosen target (host-key re-verification under Strict, tunnel key missing: required blocks use under Strict, offered shows Not hardened otherwise; keyring missing blocks use; weaker target states that saved settings stay), a note that changing workspace selection never widens an existing grant (AC8), Apply profile (disabled while unchanged) and Cancel.

Re-verify panel: pinned and observed fingerprints side by side in mono blocks; Trusted/Remote: "The fingerprint matches — replace pin"; Strict: paste field and check; the old pin stays until replaced (AC3). Fix panel: one card per issue (Install tunnel-only key with progress/failure/success; Make an OS keyring available with Check again).

Migrated machines (D5): `gatsby`/`horus`/`chappie` style rows show "Migrated as Trusted LAN"; host key "Pending first reconnect — pins automatically on the next successful reconnect" with no input, then "Verified" + fingerprint.

## 4. Component and token choices
All values trace to the existing system; no new tokens.

| Use | Token / class | Source |
| --- | --- | --- |
| Page text | `text-base-content`, secondary `text-base-content-muted` | tailwind.config.js colors (`--bcm`) |
| Surfaces | `bg-base-100`, `bg-base-200`, `border-surface-border` (`--surface-border`) | styles.css:168-173 |
| Selected row | `bg-base-300` + `border-primary` | daisyUI theme |
| Status ink | `text-state-done/need/err/run` | tailwind.config.js:33-37 |
| Buttons | `btn btn-sm|xs` + `btn-primary|btn-outline|btn-ghost` with `data-ptah-button` | libs/frontend/ui button/ptah-button.css |
| Badges | `badge badge-outline|badge-ghost badge-sm` with `data-ptah-badge` | ui badge |
| Inputs | `input|select|checkbox|radio` with `data-ptah-control` | ui form-controls |
| Radius | `rounded-box` (0.75rem anubis / 1rem anubis-light) | theme `--rounded-box` |
| Gaps / pad | `gap-4`, `--ptah-surface-pad`, `--ptah-gap-heading` | ptah-tokens.css |
| Focus | `--ptah-focus-ring-width: 2px`, offset 2px | ptah-tokens.css:257-258 |
| Mono (fingerprints, alias) | project mono stack (JetBrains Mono) | styles.css fonts |

Status is a badge (glyph + word), never a button. Primary buttons: one per step; on Machines one per detail section (Re-verify when blocked, Fix when remediating); the existing header Add machine is the page-level primary (existing).

## 5. State map
| Surface | States covered (prototype) |
| --- | --- |
| Alias | empty, invalid (inline error + aria-invalid), valid |
| Profile | none selected (Continue disabled), selected, custom (weaker overrides) |
| Host key | scanning (aria-busy), unreadable (error + Retry), observed Trusted/Remote/Strict, Strict mismatch (blocked, Continue disabled), Strict match, refusal/cancel |
| Tunnel key | offer, running (5-step progress), verified, failed + rolled back, failed + remote cleanup pending (Retry cleanup), skipped (Remote: Not hardened later; Trusted: normal key), Strict required (no skip) |
| Workspaces | nothing chosen, subset with none ticked (warning, disabled), subset, All gated off, All enabled via override |
| Pairing | SSH, code, SSH unavailable (tunnel-only), busy, incomplete code, worker unreachable, keyring unavailable (blocked), plaintext fallback (Trusted: warning + explicit checkbox before pairing) |
| Summary | success, Not hardened warning |
| Machines list | loading, empty, error + retry, populated, no-match (existing) |
| Detail | connected, reconnecting, unreachable, host key pending/verified/changed, tunnel hardened/not hardened/normal, keyring ok/unavailable/plaintext, Custom label |
| Panels | change profile, re-verify (confirm/paste, match/mismatch), fix (idle, running, failed, success, keyring check) |
Disabled: Continue/Apply/Replace pin use `disabled` + `aria-disabled`. Success: alerts with ✓ and text, `role=status`.

## 6. Responsive widths
Wide (>= 1100): stepper left, two-column Machines. Sidebar (~760): same layout, settings grid collapses `sm:grid-cols-[14rem_1fr]` to one column below 640. Narrow (400, verified rendered): stepper wraps above content, Machines stacks, settings rows stack label over value, fingerprints wrap (`word-break: break-all`), action buttons wrap.

## 7. Accessibility criteria and measured contrast
Standard: WCAG 2.2 AA (project states none beyond `base-content-muted.spec.ts` ratios): 4.5:1 text, 3:1 non-text. Measured in the rendered prototype (canvas-resolved computed colours):

| Pair | Dark (anubis) | Light (anubis-light) |
| --- | --- | --- |
| base-content on base-100 / base-200 | 14.86 / 13.89 | 15.92 / 14.21 |
| base-content-muted on base-100 / base-200 | 6.05 / 5.65 | 6.04 / 5.39 |
| state-done on base-100 / base-200 | 5.62 / 5.25 | 5.71 / 5.09 |
| state-need on base-100 / base-200 | 6.61 / 6.18 | 5.83 / 5.21 |
| state-err on base-100 / base-200 | 4.92 / 4.60 | 6.12 / 5.47 |
| state-run on base-100 / base-200 | 5.04 / 4.71 | 6.07 / 5.42 |
| primary button label on primary | 4.82 | 6.81 |
| "Saved — enforced…" badge on base-200 | 5.65 | 5.39 (measured both themes' badge in situ) |
| warning badge text on base-200 (dark) | 6.18 | not measured separately |
| muted text on selected list row (dark) | 5.00 | not measured |
| state-err on selected list row (dark, base-300) | **4.07 (fails)** | not measured |
Finding: the last pair fails AA for 12px text, so L1 applies: list-row labels use `text-base-content`, only the glyph keeps the ink (glyph is non-text, 3:1 required, and the word carries the meaning). Light-theme selected-row pairs and `state-*` on base-300 were not measured; the implementer must re-run before sign-off.

Keyboard and screen readers (implemented in the prototype; DOM-tested for the flow logic, not with a screen reader):
- Stepper is an `<ol>` with `aria-current="step"` and sr-only "(current step)/(completed)". On step change focus moves to the step `h2` (tabindex -1) and a polite live region announces "Step n of 7: name".
- Profile cards and workspace choices are native radios inside `fieldset/legend`; override controls are labelled `select`s; warnings are linked with `aria-describedby`; Strict paste field uses `aria-invalid` + described error; all errors use `role=alert`, statuses `role=status`.
- Install progress is an `<ol>` with sr-only "done/failed/in progress/waiting". Scanning uses `aria-busy`.
- Pairing method is `role=tablist` with ArrowLeft/Right; code cells have "Character n" labels, paste and arrow/backspace navigation (existing behaviour).
- Machine list is a listbox with ArrowUp/Down/Home/End; Remove opens an `alertdialog` with focus on Cancel and returns focus on cancel.
- State is never colour alone: every badge has glyph + text.
- Focus ring: implementation uses `--ptah-focus-ring-*`; the prototype relies on browser/daisyUI defaults plus `:has(input:focus-visible)` outline on radio cards. Focus ring was not captured in a screenshot.
- `prefers-reduced-motion`: spinners and width transition are disabled.

## 8. Copy
Plain words, Sentence case. Key strings (exact in prototype): profile blurbs; "Unknown host key — not trusted yet"; "Fingerprint does not match: the key stays untrusted and no SSH setup command or pairing will run"; "Key install failed: the new authorization was removed …; your existing SSH identity is unchanged"; "Key install failed — remote cleanup pending"; "OS keyring unavailable …"; "No OS keyring: plaintext fallback"; "SSH-assisted pairing is not available"; "Saved — enforced in a later update"; "Not hardened"; "Custom (based on Remote / VPS)". No docs-phase dependency beyond these strings.

## 9. Assets
None. Glyphs are the project's icon components at implementation (prototype uses Unicode stand-ins). No `design-assets-inventory.md` needed.

## 10. Decisions
| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Wizard (7 steps) rather than one long form | one form with sections; wizard | AC2 and AC5 need ordered gating (nothing runs before host-key trust; key before pair) | Yes |
| Machine row state label uses `text-base-content` (L1) | keep ink colour | measured 4.07:1 | Yes |
| Access mode also labelled "enforced later" (L2) | label only three | honesty principle of D6; AC6 says stored for later | Yes |
| Stronger override does not rename profile (L3) | rename any override Custom | AC1 defines Custom only for weaker | Yes |
| Trusted LAN reads the fingerprint before Continue and pins at first successful connection | pin immediately | AC2; D12 carry item (architect confirms fetch mechanism without weakening AC2) | Yes |
| SSH-assisted tab disabled, not hidden, when only the tunnel key is available | hide | D2: explain, fall back to code | Yes |

## 11. Parity decisions (every "keep" row preserved)
| Capability | Where in the design |
| --- | --- |
| Open/cancel Add machine from header and empty state | Machines header and empty-state Add machine; Cancel on every step |
| SSH alias suggestions and typed aliases, validation, duplicate handling | Step 1 (datalist + same validation) |
| Manual instructions, copyable command, expiry text | Step 6, Enter code tab |
| Code cells, paste, keyboard, incomplete-code error | Step 6 (same 8 cells) |
| SSH-assisted pairing, one in-flight | Step 6, Pair via SSH tab (busy disables) |
| Pairing errors and retry, unreachable, "Nothing was stored" | Step 6 alerts; Retry |
| Re-pair a registered row, alias locked | Detail "Re-pair" opens step 6 for that machine with alias fixed (flow unchanged, profile step skipped). Specified only: the prototype's Re-pair button is a static control and does not open the flow |
| List loading/empty/error/search/selection | Machines list (unchanged) |
| Overview, banners, Retry now, readiness | Detail sections 2 and 6 |
| Remove with confirmation and worker self-revocation | Detail Remove (alertdialog) |
| Workspaces and sessions, approvals | Existing entry button and approvals slot; session panes untouched (D7) |
| Plaintext warning helper | Step 6 plaintext confirm; Machines "Plaintext fallback" badge |
| Backend items (registry, SSH commands, transport, reconnect, RPC) | no UI change |
Nothing is removed. No component is banned.

## 12. Open questions
None blocking. Items for Gate 1.7 reviewers: L1-L4 in `prototype/README.md`; confirm L2 (label on access mode) and L3.

## 13. Implementation handoff
- Reuse `ptah-field`, `ptahButton`, `ptahInput`, `ptah-copy-command`, `ptah-machine-status`; new components expected: profile picker, settings table, host-key step, tunnel-key step, workspace step, security card and three panels. Use `data-testid`s present in the prototype as seeds.
- Settings model, strength ordering (preset order in `SETTINGS` in `index.html`) and the weaker-than-preset rule must live in the shared/host validation layer (AC1), not only the UI.
- Template change: run `typecheck-templates` for the webview.
- Gate 1.7 must pass before implementation; renderer visual review in Electron only.

---

## 14. Revision 1 (Gate 1.7 review findings F1–F6)

This section was written by the coordinator from the designer's handoff notes and the rewritten
`prototype/index.html`. Where it conflicts with §3, §5, §10, §11 or §13, this section wins.
Contrast and click-test evidence for this revision: `prototype/revision-1-evidence.md`.

### 14.1 Add machine (supersedes §3.1 where different)

- **Entry and return.** Cancel returns to the prior Machines selection and panel and puts focus on
  "Add machine". The wizard is not reset in place.
- **Alias step.** A suggestion failure shows a note and still accepts a valid typed alias. An existing
  disconnected row is reused through the locked-alias repair flow (no duplicate row). A connected
  duplicate is rejected.
- **Settings editor (step 2, shared with Change profile).** Profile radios, effective-settings preview
  with a saved → draft diff, Advanced selects, weaker-than-preset warning, per-field Reset and Reset all,
  "Custom (based on X)" recomputed from the result, and a "What this needs" gate list.
- **Host key (step 3).** The check snapshot contains the alias, the observed key and the expected text.
  Any edit makes the check stale: Continue is disabled and a stale notice shows; focus stays in the field.
  "Re-read key" clears an earlier confirmation. The candidate key is bound to the final target host; the
  step shows the resolved host and that ProxyJump bastion trust comes from the user's SSH config.
  A changed key blocks credential send and all setup commands.
- **Tunnel key (step 4).** Verification contract of five checks: forward works; shell refused; command
  refused; subsystem refused; remote listener request refused (effective session denial). The
  `authorized_keys` fragment is labelled "illustrative". Install, rollback and removal run with the user's
  alias identity. Strict cannot skip. An override that drops the requirement shows "Changed policy: tunnel
  key is no longer required" in the editor, step 4, the summary and the Machines card. A failed install
  rolls back. If rollback is still pending, the machine is registered as an unpaired row with a persisted
  "cleanup pending" flag; "Finish later in Machines" and Cancel open Machines → Fix. Cleanup retry can
  fail and later succeed.
- **Workspaces (step 5).** Before pairing, Ptah reads the registered workspaces with
  `ptah-worker workspace list --json` over the alias identity. States: loading, ready (stable IDs
  `ws_xxxx` + name), empty, unavailable (manual path / ID entry; "All" not offered), stale (age shown,
  Refresh; at pairing a removed workspace gives "no longer registered"). "All workspaces" is the explicit
  list of every workspace registered at selection time. There is no `--all` flag.
- **Pairing (step 6).** Requested-grant box. Storage preflight runs BEFORE pairing (ok / blocked /
  plaintext acknowledgement); the copy comes from the effective Token storage setting (including
  overrides and a basic-text keyring backend), not from the profile name. SSH path uses the alias identity.
  Manual path shows the exact copyable command, for example
  `ptah-worker pair --workspace ws_7f3a --workspace ws_21bc --ttl 10m`, and the expiry text matches the TTL.
  Per-stage progress. Back, Cancel and the method tabs are disabled while busy; async results are bound to
  the active operation and ignored when stale. After the exchange, the client validates the returned grant
  against the selection BEFORE it stores the credential. A broader or narrower grant (including an
  overbroad operator-created code) shows an error and self-revokes the issued grant. Outcomes: "revoked",
  or "cleanup failed — the grant can stay valid until it expires; revoke it on the machine". Distinct
  errors: SSH host unreachable, worker unreachable after SSH, host key refused (changed), incompatible
  worker, wrong code, stale workspace, storage blocked. A sanitized details line is shown.
- **Summary.** "Open in Machines" selects the newly enrolled row. A Remote / VPS skip shows the row as
  "Not hardened" with Fix.
- **Re-pair (locked alias).** Repair banner with the reason. Steps 1–2 are skipped. Host key (if trust is
  not verified) and Tunnel key (if required and missing) run BEFORE workspaces and pairing. The stepper
  shows the skipped steps.

### 14.2 Machines (supersedes §3.2 where different)

- **Security card with four independent states:** Host trust, Tunnel key, Credential storage,
  Connectivity. Saved Step 2/3 settings are listed below with "Saved — enforced in a later update".
  A separate "Current workspace grant" card shows the existing grant.
- **Host trust states:** initial trust required, migrated auto-pin pending, verified, changed (blocked),
  and unpaired connection.
- **Connected rule.** "Connected" shows only after the requirements are revalidated AND a reconnect
  succeeds. Any blocker (host trust, required tunnel key missing, cleanup pending, required storage
  unavailable or plaintext) shows "Blocked" and never "Connected". Fixing a blocker triggers revalidation
  and a reconnect, which can still end in "Worker unreachable".
- **Change profile** uses the shared settings editor (§14.1). Kept overrides survive a preset change until
  the user resets them. Host validation can reject the settings: the saved settings stay, the error shows at
  the field, Cancel is available. Apply is disabled when nothing changed.
- **Re-verify** chooses paste or confirm from the EFFECTIVE Host key setting, not the profile name.
  Checks become stale on edit.
- **Fix.** Host-key card first; the SSH cards stay disabled while the host key is not verified.
  Cleanup-pending card. Tunnel install with the contract. "Check keyring again" only — there is no token
  transfer operation; a plaintext credential is fixed by Re-pair. Pending cleanup reopens from the row.
- **Remove.** `alertdialog` with focus on Cancel, Escape, and focus containment. The tunnel line is removed
  first with the alias identity. Recovery path "Remove here, leave the line". A remove failure keeps the
  row. The outcome text says when the grant could not be revoked because the worker was offline.
- **Migration.** Alias-only rows (gatsby, horus, chappie) pin the host key automatically on the first
  successful reconnect and establish the missing worker ID before they show "paired" (demo: horus).
- **Unchanged surfaces kept in the prototype:** search with no-match, last seen, narrow "All machines"
  return (below `md` the list and detail alternate), reconnect countdown, version-mismatch banner,
  readiness (Retry checks, Copy report), approvals (actionable Allow/Deny vs Watch only), and the
  Workspaces and sessions panel with Open / Start session and a Continue / Stop / Detach stub (D7).

### 14.3 State map additions (supplements §5)

| Area | States |
| --- | --- |
| Host key check | not checked · checking · match · mismatch (blocked) · stale (edited) · changed (blocked) |
| Tunnel key | not offered · offered · installing (5 checks) · verified · failed → rolled back · rollback pending (cleanup pending) · skipped (Not hardened) |
| Workspace inventory | loading · ready · empty · unavailable · stale |
| Storage preflight | ok · blocked · plaintext acknowledged |
| Pairing | idle · busy (controls disabled) · grant mismatch → revoked · grant mismatch → cleanup failed · error (7 kinds) · success |
| Machine row | Connected · Blocked · Not hardened · Cleanup pending · Worker unreachable · Initial trust required · Auto-pin pending · Unpaired |

### 14.4 Design decisions added (supplements §10)

| Decision | Evidence | Reversible |
| --- | --- | --- |
| Pre-pair workspace discovery over the alias identity | Review F1; decisions D2, D13 | Yes |
| "All" is an explicit list at selection time | CLI has no `--all` (`admin-handlers.ts:114`) | Yes |
| Validate the grant before storing the credential; self-revoke on mismatch | Review F1; inventory row 30 | Yes |
| Four independent machine states; Connected only after revalidation + reconnect | Review F2; D13 | Yes |
| Host-key check invalidates on any edit | Review F3 | Yes |
| Persisted cleanup-pending flag per machine | Review F4 | Yes |
| Storage preflight before pairing; "Check keyring again" instead of a transfer | Review F5; inventory row 33 | Yes |

### 14.5 Row-level Keep crosswalk (supersedes §11)

Row numbers are the line numbers in `parity-inventory.md`. "Mocked" means the prototype demonstrates it.

| Row | Capability | Owner component / boundary | Behavior carried forward | Mocked |
| --- | --- | --- | --- | --- |
| 14 | Open Add machine, cancel and return | `machines-view`, `add-machine-pane` | Header + empty-state entry; Cancel returns to prior selection, focus on Add machine | Yes |
| 15 | Alias suggestions, typed alias, suggestion failure | `add-machine-pane`, RM `ssh-alias.ts` | Suggestions + free typing; failure note | Yes |
| 16 | Register once, reuse disconnected row, reject connected duplicate | `add-machine-pane`, RM `machines-service.ts` | Reuse via locked-alias repair; reject connected | Yes |
| 17 | Manual pairing command, code, expiry | `add-machine-pane` | Exact copyable `pair --workspace … --ttl` command; expiry matches TTL | Yes |
| 18 | Code cells, paste, keyboard, validation | `add-machine-pane` | Labelled cells, whole-code paste keeps focus, incomplete-code error | Yes |
| 19 | SSH-assisted pairing, one in-flight operation | `add-machine-pane`, RM `machines-service.ts` | Alias identity; controls disabled while busy; manual fallback | Yes |
| 20 | Pairing errors, retry, sanitized text | `add-machine-pane`, RM RPC handlers | Seven distinct errors + sanitized details + retry | Yes |
| 21 | Re-pair with locked alias and reason | `machine-overview`, `add-machine-pane` | Repair banner; trust/tunnel prerequisites before pairing | Yes |
| 22 | List loading, empty, error, retry | `machine-list`, `machines-store` | Unchanged | Yes |
| 23 | Search, select, state, last seen | `machine-list` | Unchanged; state now from the four-state model | Yes |
| 24 | Overview identity/status, narrow return | `machines-view`, `machine-overview` | "All machines" return below `md` | Yes |
| 25 | Banners, countdown, version mismatch, Retry now | `machine-overview` | Retry now triggers revalidation + reconnect | Yes |
| 26 | Remove, confirm, cancel focus, recoverable failure | `machine-overview`, `machines-store` | `alertdialog`; tunnel line removal first; failure keeps row; offline revoke outcome | Yes |
| 27 | Readiness, retry, copy, report | `readiness-panel` | Unchanged | Yes (Retry, Copy report) |
| 28 | Workspaces and sessions, open/start, return | `machine-overview`, `remote-session-list` | Unchanged; Continue/Stop/Detach unchanged (D7) | Stub |
| 29 | Approvals: actionable and watch-only | `machine-approvals`, page header | Unchanged | Yes |
| 30 | Code exchange, worker-ID check, credential commit, failure cleanup | RM `machines-service.ts`, `machine-connection.ts` | Plus grant validation before commit and self-revoke on mismatch | Not mocked (backend) |
| 31 | Pair CLI subsets and TTL | RM `ssh-worker-commands.ts`, worker `admin-handlers.ts` | Assisted path now passes repeated `--workspace` and `--ttl` | Command text only |
| 32 | Registry validation, atomic writes | RM `machine-registry.ts` | Plus profile settings, pins reference, cleanup flag; legacy rows migrate | Not mocked (backend) |
| 33 | Token storage + plaintext warning | RM `machine-token-store.ts`, Electron secret storage | Policy enforcement per effective setting; preflight | UI states only |
| 34 | Self-revoke on removal, local deletion, transport disposal | RM `machines-service.ts` | Unchanged; offline outcome text | Outcome text only |
| 35 | Validated SSH commands, batch mode, timeouts, typed errors | RM `ssh-worker-commands.ts` | Plus `workspace list`, pin options, alias identity | Not mocked (backend) |
| 36 | SSH stdio forward to loopback | RM `ssh-stdio-transport.ts` | Plus pin options; tunnel-only identity when installed | Not mocked (backend) |
| 37 | Auth, reconnect, backoff, reattach, worker-ID checks | RM `machine-connection.ts`, Electron boot | Plus revalidation gate before Connected | Reconnect outcome only |
| 38 | Renderer adapters and pushes | UI `machines-api`, `machines-feed`, RPC handlers | New methods added to the same typed contract | Not mocked (boundary) |
| 39 | Host RPC capability and Electron lifecycle | RPC host profile, Electron composition | Unchanged; new methods registered under `remoteMachines` | Not mocked (boundary) |

No row is removed. Remote session surfaces stay outside the redesign (inventory "Remote session surfaces
outside the redesign").

### 14.6 Backend contracts for the architect (supplements §13)

1. The controller SSH helper allow-list gains `workspace list --json`, run over the alias identity, with
   stable workspace IDs.
2. Grant validation before the credential is stored; self-revoke on mismatch; the outcome is reported as
   "revoked" or "cleanup failed".
3. `pair --workspace` repeated plus `--ttl`; no `--all`.
4. Per-controller known_hosts file passed to every Ptah SSH call. Pins are public keys only, never a
   private key or secret. Key replacement keeps the old pin until the new one is verified. Bastion /
   ProxyJump trust stays in the user's SSH config. The pinned host is the final target, and the approved
   candidate is the key used at first use (resolves the D12 first-pin note).
5. Operator identity: `status`, `pair`, `workspace list`, tunnel install, removal and recovery run with the
   user's alias identity, which Ptah never stores. The tunnel-only key is used only for `ssh -W`.
6. Storage preflight before pairing and a truthful cleanup-failure outcome.
7. Tunnel verification contract (five checks), rollback, and a persisted cleanup-pending flag per machine.
8. Host-side validation of profile settings; a rejection keeps the saved settings.
9. Async results are bound to the operation, machine and draft that started them.
10. Legacy migration: alias-only machines auto-pin on the first successful reconnect and establish the
    missing worker ID before they report "paired".

### 14.7 Accessibility results of Revision 1 (supplements §7)

Full contrast table for both themes: `prototype/revision-1-evidence.md` "## Part B".

- Every measured pair passes WCAG AA except the light-theme focus ring
  (`--ptah-focus-ring-color` = `oklch(85% 0.138 181)`): 1.40:1 on `base-100` and 1.25:1 on `base-200`
  (3:1 needed). **Token tuning (part of this task):** set the light-theme value to `oklch(48% 0.11 181)`,
  measured 5.57:1 on `base-100`. The dark ring passes (3.35–3.59:1). This changes a shared theme token,
  so the implementation must check other focus rings in the light theme.
- Focus after a failed tunnel-key install moves to "Retry install" (or "Retry cleanup"). Verified in the
  Add flow; the Machines Fix path is implemented the same way but was not run.
- The live region clears 4 s after each announcement (verified).
- At 400 px, inline code in the Approvals card (for example `npm test`) breaks inside the token. The
  implementation uses `break-words` on the card text and `whitespace-nowrap` on inline code chips.
- Rendered and tested: 27 screenshots (dark and light; 1280, 760 and 400 px) and the click-tests listed in
  `revision-1-evidence.md`. Screen-reader output was not tested.

### 14.8 Gate 1.7 carry-over (user-approved 2026-12-01) — binding for implementation

The user approved the design direction. The prototype is a reference for layout and states only; where
its mock logic differs from the rules below, the rules win. Each rule is an acceptance criterion that the
architecture plan maps to an automated test.

**Spec fact corrections**
- `--ttl` takes integer seconds: the manual command uses `--ttl 600` and the copy says "the code expires
  after 10 minutes". This is the pairing-code window, not the token lifetime.
- Issued tokens have no expiry today (worker.md:49). Never say a grant "expires" after a failed revoke.
- The tunnel verification contract adds a sixth check: forwards to any destination other than
  `127.0.0.1:41873` are refused.

**Carry-over acceptance criteria**
- GA1 Manual and SSH pairing both send `--ttl 600`; every CLI argument is safely quoted; manual values are
  escaped in error output.
- GA2 Without discovery, manual entry requires stable workspace IDs or resolves paths to canonical IDs
  through a trusted path before the exact-set comparison.
- GA3 "Copied" is announced only after the clipboard write resolves; a failure is announced.
- GA4 Explicit "All" is enabled for the Trusted LAN default (AC6). The pairing-time set is revalidated;
  if it changed (including additions) the user must reconfirm.
- GA5 The overbroad operator-code case works through the manual tab and shows the rejected grant and the
  actual cleanup outcome.
- GA6 Connection, readiness and every operator action use the same EFFECTIVE requirements. Remote removal
  is gated by trust; when trust blocks it, local-only recovery is offered.
- GA7 Any change to connection requirements forces revalidation and a reconnect before "Connected" shows,
  including a Trusted LAN auto-pin moved to Remote / VPS (confirmation becomes required, not a warning).
- GA8 Explicit overrides survive preset changes until Reset, even when they equal the new preset value.
- GA9 SSH and storage requirements are labelled as applying to the current connection.
- GA10 Every host-key check is retired on edit or re-read; restoring an old value does not revive it; a
  fresh mismatch is shown distinctly from stale input; Apply stays disabled until a fresh match.
- GA11 A pending migration reconnects automatically (no Retry needed), keeps the existing credential and
  grant, and establishes the worker ID before "Connected".
- GA12 Re-pair cannot continue while cleanup is pending.
- GA13 Re-pair preserves an already verified tunnel key state.
- GA14 A new tunnel-key installation is bound to its verified alias and draft until saved or rolled
  back; Back, Cancel and alias edits after an install trigger rollback or a tracked cleanup.
- GA15 Unresolved cleanup is persisted on every exit path.
- GA16 When self-revoke fails, the UI shows the issued token ID and the exact operator command to revoke
  it (`ptah-worker grants revoke <tokenId>`).
- GA17 Offline removal reports whether revocation was attempted and whether a credential existed.
- GA18 A failure between the code exchange and the credential commit cleans up locally and reports both
  revocation outcomes.
- GA19 The keyring check is single-flight; completion and focus bind to the machine and operation that
  started it.
- GA20 Keep parity: row 18 code normalization and incomplete-code feedback; row 23 one visible option
  stays tabbable when search hides the selection; row 27 per-check copy-fix and the full readiness report.
- Focus ring: apply `oklch(48% 0.11 181)` to the light theme token and verify the ratios on base-100,
  base-200 and base-300 and on every surface that uses the token.
