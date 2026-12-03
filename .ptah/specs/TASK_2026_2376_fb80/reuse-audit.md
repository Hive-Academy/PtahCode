# Reuse audit: Add machine wizard and Machines security (TASK_2026_2376_fb80)

Scope: design-spec §14.1-14.3, §14.8 and `prototype/index.html`, checked against the Electron renderer
libs. All paths are relative to `libs/frontend/` unless stated. Search method: ptah/grep sweeps over
`ui`, `chat`, `setup-wizard`, `marketplace`, `tasks-ui`, `machines-ui`, `chat-ui`. Read-only; no builds.

Skills loaded: angular-frontend-patterns, angular-developer.

## 0. Findings that shape everything else

1. The prototype is hand-rolled HTML (`.stepper .dot`, `.opt:has(input:checked)`, `<dialog-scrim>`, a
   custom `#live` region). Each of those has a closer existing match in the repo (table below). The
   prototype is a layout reference only (§14.8), so these are implementation choices, not design faults.
2. `MachinesStore`, `MachinesApi`, `CopyCommandComponent`, `MachineStatusComponent` and the inline
   `alertdialog` Remove confirm already exist in `machines-ui`. The new work extends them. It must not
   replace them.
3. No shared stepper component and no shared live-region announcer exist in `ui` or `core`. Both are
   genuinely new (section 4).
4. The light focus-ring fix cannot be made by editing `--p` or the daisyUI `anubis-light.primary`
   (`apps/ptah-extension-webview/tailwind.config.js:245`). That would recolor every primary button. The
   fix belongs in `ui/src/lib/tokens/ptah-tokens.css` (section 5).

## 1. Mapping table

Severity column: "none" = reuse fits as is; otherwise the severity if the implementation diverges.

| Design element | Reuse target (file:line) | Gap / adaptation | Severity if diverging |
| --- | --- | --- | --- |
| Wizard shell (page, not drawer) | `machines-ui/.../add-machine-pane/add-machine-pane.component.ts:56-80` (`ptah-add-machine-pane`, `host: block`, `<form>`, `aria-busy`, `(keydown.escape)`), mounted by `machines-view.component.ts:105-120` (`paneMode()` add/repair) | Keep as the single pane host. Split into per-step child components inside `machines-ui`. The current form is `max-w-[640px]`; spec says `max-w-4xl`. Keep the pane's busy/escape/focus-return handling | Serious if a second wizard host is created |
| Step machine and focus-on-step-heading | `chat/.../providers/provider-setup-wizard.component.ts:1531,1599,2059-2075` (`_step` signal, `STEP_ORDER`, `stepIndex` computed, focus effect on `#stepHeading` with `tabindex=-1`); step panels use `ptahMotionStage` + `ptah-motion-panel` (`:422-425`) | Copy the signal pattern and the focus effect. Reuse `MotionStageDirective` (`ui/src/lib/motion/motion-stage.directive.ts`) for step transitions | Moderate |
| Stepper (Step N of M, skipped steps for re-pair) | Closest: `provider-setup-wizard.component.ts:330-376` (heading, "Step N of M", `<details>` "All steps" `<ol>`, `aria-current="step"`, completed steps as links, `sr-only " · Complete"`). Also `setup-wizard/.../agent-next-steps.component.ts` (ordered list) | The prototype `.stepper` (`nav > ol`, md:flex-col, `.dot` numbered circles) has no equivalent. Build one small `ptah-machine-stepper` in `machines-ui` that keeps the same a11y contract (`aria-current="step"`, sr-only status text, completed steps as buttons) and adds a "skipped" state. Reuse state inks (`text-state-done`) and the `ptahBadge`/status glyph shapes for the dot. Do not add it to `ui` until a second wizard needs it | Moderate (new component justified, section 4) |
| Profile radio cards | `provider-setup-wizard.component.ts:470-520` (bordered `label` > `input.radio.radio-sm` + text, `rounded-md border border-base-300 bg-base-100`); `chat-ui/.../setup-plugins/install-scope-field.component.ts:104`; `declarative-dashboard/.../surface-choice-input.component.ts:78` | Use native `input type=radio` with `class="radio radio-sm"` and the same label-card markup. The prototype's `.opt:has(input:checked)` style needs a repo-class equivalent (`border-primary` + selected `bg-base-300`, as §4 of the spec already says). Add a per-radio `ptahBadge` for "Recommended" | Moderate |
| Settings editor: effective preview, diff, Advanced selects, Reset | `ui/src/lib/patterns/setting-row/setting-row.component.ts:14` (`ptah-setting-row`, label + control row), `ui/.../form-section/form-section.component.ts`, `ui/.../disclosure/disclosure.component.ts:20` (Advanced), `ui/.../editable-section/editable-section.component.ts:87` (`dirty`, `saving`, `Save/Cancel`), `ui/.../form-actions/form-actions.component.ts:50` (`dirty`, `dirtyText`, sticky), `ui/.../description-list/description-list.component.ts:82` (preview rows), `ui/.../form-controls/select.directive.ts` + `rich-select` | Use `ptah-disclosure` for Advanced, `ptah-setting-row` + `ptahSelect` per override, `ptah-form-actions` for Apply (disabled when not dirty), `ptah-description-list` for the effective preview. Per-field Reset is a `ptahButton variant=ghost size=xs` inside the row. The saved-to-draft diff and "Custom (based on X)" are domain logic (new pure function in `machines-ui/utils`). Weaker-than-preset warning uses `ptah-alert tone=warning` | Serious if a bespoke grid replaces these |
| "What this needs" gate list | `machines-ui/.../machines-view/machines-intro.component.ts:50` (`ol.list-decimal`, "what Ptah checked"); `ui/.../description-list` | Reuse the intro list style | Minor |
| Host-key fingerprint display (mono, break-all) | `machines-ui/.../copy-command/copy-command.component.ts:36-60` (mono box, `break-all font-mono text-xs`, Copy button with 2 s "Copied", `DestroyRef` cleanup); `ui/.../description-list` `mono` input (`:197`) | Reuse `ptah-copy-command` for the fingerprint display and any command. Add no second copy button | Serious if a new copy widget is added |
| Paste field + Confirm/stale notice | `ui/.../surfaces/field.component.ts` (`ptah-field`) + `ptahInput` (already used in `add-machine-pane.component.ts:44`), `ptah-alert` (`ui/.../foundation/alert.component.ts:13`, `tone`, `live`) | Field-level errors via `ptah-field` error slot, stale/changed via `ptah-alert` (`tone=warning/error`, `live`). Prototype uses hand-written `role=alert/status` spans with glyph prefixes; use `ptah-alert` or `ptahStatus` (`ui/.../badge/status.component.ts`) for glyph plus word | Moderate |
| Tunnel-key install progress with checks (6 checks, Retry install/cleanup) | `machines-ui/.../readiness-panel/readiness-panel.component.ts:85-175` (`ol` of checks, `mark`/ink/status text/detail, `ptah-copy-command` fix, summary `role=status`, `Retry checks`, `loading` skeleton text, `role=alert` error); `setup-wizard/.../generation-errors.component.ts` | Extract the row template from `readiness-panel` into a shared `machines-ui` check-list component (same `row.mark/ink/statusText/detail`) and use it for readiness, tunnel verification and Fix panels. Do not write a second per-check list. Focus-after-failure goes to the Retry button (`viewChild` + effect, as `provider-setup-wizard.component.ts:2059`) | Serious if duplicated |
| Workspace selection list (loading/ready/empty/unavailable/stale) | `ui/.../foundation/state-panel.component.ts:7` (`ptah-state-panel`, `state` input, action button), `ui/.../foundation/skeleton.component.ts`, `ui/.../form-controls/checkbox.directive.ts`, `ui/.../patterns/form-section` (manual entry); existing store slice `machines-store.ts:152` (`_workspaces`) and `MachinesApi.workspaces` | Use `ptah-state-panel` for empty/unavailable/stale, `ptah-skeleton` for loading, native checkboxes (`ptahCheckbox`) in a `role=group`. Reuse the existing `machines:workspaces` result type where it fits | Moderate |
| Pairing tabs | `ui/src/lib/native/tab-group/native-tab-group.component.ts:73` (`ptah-native-tab-group`: tablist/tab/tabpanel ids, arrow-key automatic activation, `aria-label`). Existing use as a pairing toggle: `add-machine-pane` has a `PairVia` signal | Replace the prototype's hand-rolled `role=tab` buttons with `ptah-native-tab-group`. Disabling tabs while busy needs a `disabled` flag on `NativeTab` (check `native-tab-group.component.ts:141` for support; add a small optional field if missing) | Serious (a11y behaviour already implemented once) |
| Pairing code cells | `machines-ui/.../add-machine-pane/add-machine-pane.component.ts` (8-cell code inputs, `ASCII_ALPHANUMERIC`, `PAIRING_CODE_LENGTH`, `normalizePairingCode` from `@ptah-extension/worker-protocol`, `viewChildren` focus) | Keep the existing cells and normaliser. Move into a child component rather than rewrite | Serious if rewritten |
| Copy command (manual path, `--ttl 600`) | `copy-command.component.ts`; `PAIRING_COMMAND` in `machines-ui/utils/machine-copy.ts` | Extend `PAIRING_COMMAND` to a builder with `--workspace` and `--ttl`. §14.8 says `--ttl 600` (the 14.1 prose `10m` is superseded) | Blocking if copy says `10m` |
| Storage preflight callout | `ui/.../foundation/alert.component.ts` (`tone`, `title`, `alertAction`, `live`) | Use `ptah-alert` with `tone` info/warning/error. Plaintext acknowledgement is a `ptahCheckbox` inside it | Moderate |
| Summary step | `provider-setup-wizard.component.ts:1244-1400` (Scope step with saved state and "done" block); `setup-wizard/.../completion/*` | Use `ptah-description-list` for the grant and security summary and `ptahStatus` for the chips. "Open in Machines" reuses `MachinesStore` selection (`machines-view` `onPaired`) | Minor |
| Machines four-state security card | `ui/.../surfaces/surface-card.component.ts` and `surface-section.component.ts`; `ui/.../patterns/description-list`; `machines-ui/.../machines-view/machine-overview.component.ts` (existing header and card layout, `rounded-box border border-surface-border bg-base-200`) | One `ptah-surface-card` per area. Four rows (Host trust, Tunnel key, Credential storage, Connectivity) in `ptah-description-list` with `ptahStatus` chips and a ghost "Fix" button per row. Put in a new `machine-security.component.ts` next to `machine-overview` | Moderate |
| Status chips (Connected / Blocked / Not hardened / Cleanup pending) | `machines-ui/.../machine-status/machine-status.component.ts:7-60` (`MACHINE_STATE_INK`, shape plus text) for the list and header; `ui/.../badge/status.component.ts` (`ptah-status`, `PtahStatusInk` run/idle/need/err/done) and `ptahBadge` (`badge.types.ts:6-12`) for the security rows | Extend `MachineConnectionState`/`MACHINE_STATE_INK` with a derived "blocked" display state (err ink), keep the same glyph pipeline. "Not hardened" and "Cleanup pending" use `ptahBadge tone=warn` (not a new component). Never colour alone | Serious if a second status chip is created |
| Fix panels | `readiness-panel` (check list + `ptah-copy-command` fix), `machines-view.component.ts` `paneMode()` switch (add/repair/readiness/...) | Add `'fix'` and `'change-profile'` cases to the existing `paneMode()` switch instead of a router change. Reuse the check-list component for each Fix card | Moderate |
| Change profile editor | Same settings editor as the wizard step 2 | One shared `machine-settings-editor` component with an `[initial]` input and `(apply)` output (§14.1 already states "shared") | Blocking if two copies exist |
| Remove confirm | `machine-overview.component.ts:158-199` (inline `role=alertdialog`, `aria-labelledby/describedby`, `(keydown.escape)`, `#removeCancel` focus on open, `ptahButton variant=danger`). Same pattern: `tasks-ui/.../task-bulk-bar.component.ts:133-142`, `chat/.../output-style/*` | Keep this inline alertdialog and add the "Remove here, leave the line" recovery action plus the outcome text. `ptah-native-modal` (`ui/.../native/modal`) has no alertdialog role, so use it only if a true modal is wanted | Serious: the prototype's `dialog-scrim` modal diverges from every Remove flow in the repo (section 3) |
| Live-region announcements | Repo practice is per-component `role="status"` (`machines-view.component.ts:196`, `readiness-panel.component.ts:98,124`, `remote-session-view.component.ts:93-94`) and `PtahAlertComponent.live` | No shared announcer exists. Keep one `role=status aria-live=polite` host owned by the wizard pane and one in the security view, cleared after 4 s with a `DestroyRef`-released timer (as `copy-command.component.ts`). Do not build a global service | Minor (new, small) |
| Skeletons / loading | `ui/.../foundation/skeleton.component.ts`, `spinner.component.ts`; `readiness-panel.component.ts:94-106` (spinner plus `role=status`) | Use as is | none |
| Empty states | `ui/.../foundation/state-panel.component.ts`, `machine-list` empty copy | Use as is | none |
| Focus ring | `ui/.../tokens/ptah-tokens.css:257-259` | See section 5 | Blocking if hard-coded |
| Store / RPC | `machines-ui/.../services/machines-store.ts:145-230` (private writable signals, public computed), `machines-api.ts:1-40` (one method per RPC, returns `RpcResult`), `machines-feed.ts` (push) | Add a `MachineSecurityStore` slice or extend `MachinesStore` with signals. Add methods to `MachinesApi` only, no direct `ClaudeRpcService` calls from components. Stale-result guard via an operation id as `provider-setup-wizard.component.ts` does with `probeId` | Serious if components call RPC directly |
| RPC contracts and handlers | `libs/shared/src/lib/types/rpc.types.ts:186,4323` (machines methods merged from `rpc-machines.types.ts`), `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts`, `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts` and `capabilities.ts`, `libs/backend/cli-engine/src/lib/rpc/expected-absent.ts` | Add new `machines:*` methods in `rpc-machines.types.ts` (by domain, not appended to the oversized `rpc.types.ts`), register in `machines-rpc.handlers.ts`, the host profile manifest and `expected-absent.ts` | Blocking if missing from manifest |

## 2. Divergence list

### Blocking
- B1. Two settings editors (wizard step 2 and Change profile). §14.1 requires one shared editor. Fix: one
  `machine-settings-editor` in `machines-ui`, used by both.
- B2. Manual command copy of `--ttl 10m`. §14.8 supersedes §14.1: `--ttl 600` and "the code expires after
  10 minutes". Fix: the builder in `machine-copy.ts`, a unit test on the string.
- B3. The focus-ring token fix applied through the primary colour or per component. Fix: section 5.
- B4. New `machines:*` methods not added to the host-profile manifest and `expected-absent.ts`. Fix: register
  them as for the existing methods (the manifest and the CLI-engine absent list), by domain type file.

### Serious
- S1. Prototype Remove is a modal `dialog-scrim` (`prototype/index.html:807`). Every Remove flow in the repo
  is an inline `role=alertdialog` panel (`machine-overview.component.ts:158`, `task-bulk-bar.component.ts:133`).
  The spec asks for focus containment and Escape, but `aria-modal=true` with a scrim is a new behaviour.
  Fix: keep the inline panel, focus Cancel on open, Escape cancels, and trap Tab inside with
  `ConfigurableFocusTrapFactory` (already used by `ptah-native-modal`, `native-modal.component.ts:171`)
  only if the user wants a true modal. Record the decision.
- S2. Hand-rolled tablist. Use `ptah-native-tab-group` (keyboard model already tested).
- S3. A second check-list. Extract one component from `readiness-panel` (rows, ink, mark, detail, fix).
- S4. New copy widget for fingerprints. Use `ptah-copy-command`.
- S5. Status chips invented per card. One `machine-status` ink map plus `ptahBadge`/`ptah-status`.
- S6. Direct RPC from components. All calls through `MachinesApi`; state in the store.
- S7. Rewriting the 8-cell code input. Move the existing cells to a child component.

### Moderate
- M1. Stepper: prototype numbered dots in a left column on `md`. The only wizard in the repo
  (`provider-setup-wizard`) shows a heading, "Step N of M" and a collapsible "All steps" list in a bordered
  header strip. A 7-step flow needs the persistent list, so the new stepper is justified, but align it:
  `text-xs`, `text-base-content-muted` for upcoming, `text-state-done` for done, `aria-current=step`,
  an sr-only status word per step (not colour alone), and the step heading focus target
  (`tabindex=-1`).
- M2. Radio cards: the repo uses `radio radio-sm` inside `rounded-md border border-base-300 bg-base-100`
  labels (`provider-setup-wizard.component.ts:476`). The prototype uses `rounded-box` plus a 1 px primary
  ring. Align to the repo card (`rounded-md`, `border-base-300`) and mark the selected one with
  `border-primary`.
- M3. Inline error text: the prototype writes `text-state-err` spans with `✕`/`✓` glyphs. Use `ptah-field`
  error output or `ptah-alert` so the glyph, role and spacing come from one place.
- M4. Button hierarchy: the repo's wizard footer is Back (ghost) left, primary Next right, Cancel in the
  header (`provider-setup-wizard.component.ts:1402-1440`). Follow that order. One primary per step is
  already in the spec.
- M5. Container width `max-w-4xl` vs the pane's `max-w-[640px]` (`add-machine-pane.component.ts:78`). Keep
  `max-w-4xl` only for the stepper plus step body. Forms stay in a readable column (640 px).
- M6. Spacing: use `gap-[var(--ptah-gap-field)]`, `gap-[var(--ptah-gap-controls)]` and
  `p-[var(--ptah-surface-pad)]` as sibling components do, not `gap-4`/`p-4` from the prototype.

### Minor
- m1. Copy tone: the repo uses short sentences, no "Ptah will..." marketing. Reuse the `machine-copy.ts`
  constants and `displayText` (`utils/display-text.ts`) for any host-derived text before it is rendered.
- m2. Prototype `<code class="fp">` mono stack: use `font-mono` (project stack), not a hard-coded font list.
- m3. Live region text clears after 4 s: release the timer on destroy.
- m4. `whitespace-nowrap` on inline code chips and `break-words` on card text (§14.7): matches the
  `copy-command` classes (`break-all` for commands, `break-words` for prose).

## 3. Interaction notes checked against sibling pages

- Cancel returns focus to "Add machine": `machines-view` already owns `closePane()`; keep focus restore
  there with a `viewChild` on the header button (`machines-page-header.component.ts`).
- Disabled while busy: `aria-busy` on the form as in `add-machine-pane.component.ts:78`.
- Escape closes the pane (`(keydown.escape)="cancel()"` already present). Do not close while a request is
  busy.
- Stale async result guard: use an operation id like `probeId` in `provider-setup-wizard`.

## 4. Genuinely new components (justified)

| Component | Why no existing equivalent | Search evidence |
| --- | --- | --- |
| `ptah-machine-stepper` (7 steps, skipped state, md:flex-col) | The only stepper is inline in `provider-setup-wizard` (details/ol, no skipped state) and not extractable. | grep `stepper`, `aria-current="step"`, `<ol` over `libs/frontend`: no shared component. Keep it in `machines-ui`. |
| `machine-settings-editor` | Domain: profiles, overrides, diff, "Custom (based on X)". Built from `setting-row`, `disclosure`, `form-actions`, `description-list`. | No existing preset-plus-override editor (autopilot and provider settings are plain rows). |
| `machine-security` card (four states) | Domain-specific; composed from `surface-card`, `description-list`, `ptah-status`. | n/a |
| Check-list (extracted from `readiness-panel`) | Refactor, not new: lift the `ol` of check rows to a component. | `readiness-panel.component.ts:133-175` |
| Host-key step, tunnel step, workspaces step, pairing step, summary | Domain steps, composed from the shared pieces above. | n/a |
| Live-region host (per pane) | No shared announcer exists. | grep `LiveAnnouncer`, `announce`: only per-component usage. A global service is not justified. |
| Pure functions: `effectiveSettings`, `settingsDiff`, `customBasedOn`, `pairingCommand` | Logic belongs in `machines-ui/utils`, with unit tests. | `machine-copy.ts` pattern. |

## 5. Focus-ring token (§14.7)

Current: `ui/src/lib/tokens/ptah-tokens.css:259` sets
`--ptah-focus-ring-color: var(--glass-focus, oklch(var(--p)))`. In `anubis-light` without glass the value
is `--p` = `oklch(85% 0.138 181.071)` (`apps/ptah-extension-webview/tailwind.config.js:245`), which is the
1.40:1 ring. Glass light already sets `--glass-focus` (`apps/ptah-extension-webview/src/styles.css:3530-3535`,
`#6e4a00` on gold), so glass is unaffected.

Recommended edit (the one place): in `ptah-tokens.css`, next to the other light-theme overrides
(`:339-360`), add
`:root[data-theme='anubis-light']:not([data-glass='on']) { --ptah-focus-ring-color: oklch(48% 0.11 181); }`
with a contrast comment in the same style as the meter and chart-ink blocks. Update
`ui/src/lib/tokens/ptah-tokens.spec.ts` (it already lists `focus-ring-color` at `:101`) with a contrast
assertion. Do not change `--p`, `primary`, `primary-focus` or glass values.

Components that consume `--ptah-focus-ring-color` and so change colour in anubis-light (visual check list):
- `ui/.../button/ptah-button.css:371` (all `ptahButton`/`ptahIconButton`)
- `ui/.../form-controls/ptah-form-controls.css:121,128,130,140,142,181` (input, textarea, checkbox, radio, toggle)
- `ui/.../form-controls/ptah-field.css:425-427,475` (`ptah-field`)
- `ui/.../form-controls/rich-select/ptah-select.css:115,129,131,248,318`
- `ui/.../card/ptah-card.css`
- `ui/.../patterns/disclosure/disclosure.component.ts:32`
- `ui/.../patterns/settings-layout/settings-layout.component.ts:81,95`
- `ui/.../patterns/table/table.component.ts:210` and `table-row-actions.component.ts:90`
- `chat/.../settings/ptah-ai/decision-matrix-page.component.css`
- `chat/.../session-inspector/inspector-request-panel.component.ts`, `inspector-task-section.component.ts`

Not affected (hard-coded `oklch(var(--p))` focus outlines, still 1.4:1 in anubis-light, out of this task but
worth a follow-up): `canvas/.../canvas-empty-board.component.css:182`, `canvas-rail-card.component.ts:138`,
`chat-ui/.../compact-rail-card.component.ts:63`, `readiness-ring.component.ts:99`,
`recent-workspace-list.component.ts:125`, `prompt-launchers.component.ts:111`. New machines components must
use the token, not `oklch(var(--p))` and not `--glass-focus` directly (`motion-style-picker` and
`theme-toggle` do the latter).

Risk: the ring is also used as a field border on focus (`ptah-form-controls.css:128,140`); a darker teal
reads as a stronger edge. Run `typecheck` and the `ui` token/form-control specs, then check the Electron
light theme visually on button, input, select and table row.

## 6. Verdict: REVISE

The design is compatible with the repo's tokens, buttons, badges, form controls, alerts, state panels and
`machines-ui` store/API layers, and every element has a mapped target or a justified new component. Revise
before implementation on these points only: (1) one shared settings editor, (2) `--ttl 600` copy,
(3) token fix location, (4) manifest and `expected-absent` registration, (5) inline alertdialog (or an
explicit decision on a modal) for Remove, (6) `ptah-native-tab-group` for pairing tabs, (7) one extracted
check-list, (8) all RPC through `MachinesApi`. With these recorded in the architecture plan, the mapping is
complete and the verdict becomes APPROVED.
