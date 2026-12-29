# Design Specification — Remote Sessions in Normal Chat (`TASK_2026_2589_2d61`)

**Status:** Round 1 revision complete — single-data-model interactive prototype verified via Playwright (`prototype/check.cjs`)  
**Target host:** Electron desktop app (`apps/ptah-electron`, renderer `apps/ptah-extension-webview`)  
**Scope:** Stage 1 (binding requirements `1.1`–`12.14` and "Limits that stay fixed" in `task-description.md`; `decisions.md` rows 10–21; `parity-inventory.md`)  
**Deliverables:**
- Specification: `.ptah/specs/TASK_2026_2589_2d61/design-spec.md`
- Round 1 fix record: `.ptah/specs/TASK_2026_2589_2d61/design-fix-round-1.md`
- Interactive prototype: `.ptah/specs/TASK_2026_2589_2d61/prototype/index.html`
- Automated Playwright check: `.ptah/specs/TASK_2026_2589_2d61/prototype/check.cjs`
- Prototype documentation: `.ptah/specs/TASK_2026_2589_2d61/prototype/README.md`
- Rendered screenshots: `.ptah/specs/TASK_2026_2589_2d61/prototype/screenshots/`

---

## 1. Audience and Goals

### Target Users
1. **Electron desktop user (`local-pc`)** running Claude sessions locally and on paired Linux workers (`remote-pc` with multiple workspaces `~/repos/2hwa` and `~/repos/ptah-api`, plus `2hwa` with `~/repos/2hwa-ops`). Wants remote chats to look, start, stream, approve, ask questions, and change Autopilot Mode identically to local chats without learning a second interface.
2. **Mixed-version user (`2.1.4` ↔ updated)** upgrading desktop and worker hosts in either order. Existing pairings continue working without extra commands; `2.1.4` workers show clear update instructions and keep read + current-turn Stop in chat tabs.
3. **Remote machine operator / keyboard user (`remote-pc`)** whose saved local autopilot level and live keyboard sessions must never be overwritten or interrupted by remote chats.

### Design Principle (User Intent)
> "Act as our app acts, no change." (`decisions.md` rows 11–14)

The user approved the prototype's visual design, layout, and placement. Remote chats reuse the existing Electron shell, left session rail, chat transcript, composer card, Autopilot Mode popover, Question and Permission cards, Notification Center, Previous sessions modal, confirmation dialogs, Settings layout, and Machines management view. Only the minimum remote elements are added:
1. **"Run on" target & workspace picker** in the new-chat composer top strip (hidden when zero machines are registered).
2. **Non-color machine AND workspace markers** in rail tabs, pane headers, composer top strip, assistant author labels (`Claude on <machine>`), Previous sessions rows, Notification Center cards, and Close/Quit/Remove dialogs.
3. **Inline connection, replay, watch-only, version, and capacity state banners**.
4. **Close-tab, Quit-app, and Remove-machine lifecycle dialogs** plus settings under **Settings → Advanced → Sessions & Machines** and authoritative per-machine **Turns at once** on the Machines tab.

### Resolved Design Decisions (Formerly Open Questions)
1. **Settings placement:** New controls live in a **Sessions & Machines** section inside **Settings → Advanced** (tab order matches `settings.component.html`: `Providers`, `Context Management`, `Advanced`, `Search & Voice`). **Turns at once** is edited in one authoritative place — on the machine's overview card in the **Machines** tab — and both Settings and the Machine Full banner link directly to it.
2. **"Run on" placement:** Remains in the **composer top strip** before the first message (explicitly exposed when no local folder is open, wraps cleanly at narrow widths, and omitted completely when zero machines are registered).
3. **Background sessions:** The left rail shows **open tabs only**. Closed background sessions live in **Previous sessions** and the **Notification Center**, surfaced via a derived count badge on the rail's `Previous sessions` footer button (with an accessible compact equivalent when collapsed).
4. **2.1.4 worker update copy:** Exact text driven by the machine's name and detected version from the data model (no unverified CLI commands or invented minimum release numbers):
   > `Update Ptah on <machine>. Found 2.1.4. Install the updated Ptah package on <machine> and restart its worker. This tab will check again when it reconnects.`

---

## 2. Current-State Evidence

Inspected live components and token sources in this worktree:

| Surface | Existing Source File(s) | Current Behaviour / Extension Needed |
| --- | --- | --- |
| Electron shell & navbar | `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts` | Renders navbar tabs (`Chat`, `Voice`, `Tasks`, `Reviews`, `Apps`, `Bots`, `Machines`, `Analytics`), Settings, Theme toggle, and `ptah-notification-center`. Keeps `Chat` tab visible without a local folder when paired machines exist (R1.8). Removes approval count badge from `Machines` tab after old screens are retired (R10.1, Parity #3). |
| Welcome (no local folder) | `libs/frontend/chat/src/lib/components/templates/electron-welcome.component.ts` | Adds direct entry into Chat when paired machines are connected (R1.8). |
| Orchestra Canvas rail & tabs | `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.ts`, `canvas-rail-board.component.ts`, `canvas-rail-card.component.ts`, `canvas-focus-area.component.ts` | Left rail (`352px`–`384px`, auto-collapses to `56px` at narrow container width). Header shows `running / max`, `Recent`/`Manual` sort, `Dense` toggle, collapse toggle, and status jump chips (`Needs input`, `Running`, `Idle`). Footer holds `New session` and `Previous sessions` (with derived background/waiting badge). Remote cards show machine + workspace pills; compact cards remain focusable buttons with full accessible labels. |
| Chat view & transcript | `libs/frontend/chat/src/lib/components/templates/chat-view.component.html`, `chat-transcript.component.html` | Places **Question cards first, then Permission cards** above the composer (`chat-view.component.html:244–276`). Adds `Claude on <machine>` author line, sanitized literal HTML/bidi display, non-opening links (`Links from <machine> cannot be opened`), and non-opening remote file paths. |
| Chat composer & pickers | `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts`, `model-selector.component.ts`, `effort-selector.component.ts`, `composer-controls/composer-effort-picker.component.ts` | Top strip holds `"Run on"` + `"Workspace"` before first message (fixed machine + workspace afterwards). Model & Effort read worker's catalog (`Default`, `Low`, `Medium`, `High`, `X-High`, `Max` filtered per model); never substitute local lists or write local defaults. Enter sends; Shift+Enter inserts newline. |
| Autopilot Mode popover | `libs/frontend/chat-ui/src/lib/molecules/chat-input/autopilot-popover.component.ts`, `libs/shared/src/lib/types/model-autopilot.types.ts`, `libs/frontend/core/src/lib/services/autopilot-state.service.ts` | Preserves **Autopilot Mode** title, `Manual` / `Auto-edit` / `Plan Mode` / `Full Auto (YOLO)` chip names, option order (`Full Auto`, `Auto-edit`, `Plan Mode`) with inline warnings before `Enable Autopilot`, and active `Current mode` + `Disable Autopilot`. Adds shared-default disclosure, live pending/refused/unconfirmed (`Last confirmed: ...`) states, separate `Claude in Plan Mode` badge, and `2.1.4` read-only copy. |
| Permission & Question cards | `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts`, `deny-message-popover.component.ts`, `question-card.component.ts` | Keeps exact button order (`Allow`, eligible `Always in session`, `Deny`, `Deny...` disabling sibling buttons while open, empty reason -> `"User denied without explanation"`), multi-step unselected questions (`Prev` / `Next` / `Submit` + `Other`), full copyable arguments, machine + workspace pills, `"No timeout"` when untimed, `"Waiting for <machine> to confirm"` at `0s`, and worker-record outcomes. |
| Previous sessions modal | `libs/frontend/chat/src/lib/components/organisms/previous-sessions/previous-sessions-modal.component.html`, `session-list-row.component.ts` | Shows local and remote sessions (including closed background sessions and pre-ID starts) with machine + workspace pills, state (`Running`, `Waiting for you`, `Background`, `Watch only`, `Unknown`), per-machine load error + Retry, `Open`, `Stop` (where eligible), and disabled remote `Rename`. |
| Notification center | `libs/frontend/notification-center/src/lib/notification-center.component.ts`, `components/attention-permission-actions.component.ts` | Retains `Notifications`, `Needs you` (badge capped visually at `9+`), `Recent notices`, Mute, and `Clear all notices`. Names machine + workspace on every row, keeps eligible inline `Allow`/`Deny`/`Open`, and opens the exact session and request. |
| Confirmation dialogs | `libs/frontend/chat/src/lib/components/molecules/confirmation-dialog.component.ts` | Native/inert modal with Cancel focused first, Tab/Shift+Tab focus trap, Escape = Cancel (discarding checkbox edits and returning focus to trigger). Supports 3-action Close tab, Quit app (grouped by machine with workspace per session), Remove machine, and dirty-draft protection. |
| Settings | `libs/frontend/chat/src/lib/settings/settings.component.html`, `advanced-settings.component.ts` | Tab order: `Providers`, `Context Management`, `Advanced`, `Search & Voice`. Adds `Sessions & Machines` section inside `Advanced`. |
| Machines tab | `libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.ts`, `machine-overview.component.ts`, `machine-security.component.ts`, `utils/machine-copy.ts`, `utils/machine-banners.ts`, `utils/remote-session-copy.ts` | Post-removal management UI with search, Add/Pair, Re-pair, Readiness check, Change profile, authoritative `Turns at once` (`1–1024`), `"Not a limit. Each chat chooses its own mode."` ceiling text, `New chat on this machine` primary CTA, and Remove-machine modal with active-grant `buildRevokeCommand` guidance persisted after removal. |

---

## 3. Layout, Information Hierarchy & Multi-Workspace Identity

### 3.1 Multi-Workspace Machine Representation
A single remote machine (such as `remote-pc`) commonly runs concurrent sessions across multiple workspaces (demonstrated with `~/repos/2hwa` and `~/repos/ptah-api` running simultaneously). To prevent cross-project confusion:
- Every **rail tab**, **chat pane header**, **composer fixed top strip**, **inline Question/Permission card**, **Previous sessions row**, **Notification Center card**, and **Close/Quit/Remove dialog row** displays both the **machine name** (with server icon) and the **workspace path/label** (with folder icon).
- Sessions are addressed strictly by composite identity `(machineId, sessionId || workId)` so identical titles or identical session IDs across `This PC` and `remote-pc` never collide (R2.8).

### 3.2 Unified State Model & Derived Counts
Every surface reads from one authoritative store (`machines`, `sessions`, `requests`, `tabs`, `settings`, `recentNotices`):
- **Rail header (`N / 8 running`)** and **Rail `Running (N)` chip** compute from the identical predicate over open tabs (`isSessionRunning(session)`).
- **Rail `Needs input (N)` chip** counts open tabs with `>= 1` waiting request.
- **Rail footer `Previous sessions` badge** derives strictly from closed background sessions (`isBackground && isSessionRunning`) and their waiting request count.
- **Notification Center bell badge** derives from all waiting requests across hidden tabs, open tabs, and background sessions (capped visually at `9+`).
- **Quit app dialog** and **Remove machine dialog** derive strictly from `getOwnedRunningWork()` — running/waiting/background work sent from this PC's chat tabs on protocol-2 updated machines only (excluding watch-only, other clients, and `2.1.4` machines).

---

## 4. Component and Token Choices

### 4.1 Existing Components Extended
Every added element maps directly to an existing component path listed in §2 above; no parallel design system or standalone remote chat shell is introduced.

### 4.2 Authoritative Design Tokens & Deliberate Prototype Additions
Source tokens match `apps/ptah-extension-webview/tailwind.config.js` (`anubis` lines 171–228, `anubis-light` lines 240–313) and `.ptah/specs/TASK_2026_UX_REVIEWS_MACHINES/prototype/tokens.css` verbatim, including exact `oklch` values for `--base-content-muted` (`oklch(66.509856% 0.007403 31.090978)` dark; `oklch(48.955188% 0.044796 348.478612)` light), light `--primary-content` (`oklch(36% 0.078 188.216)`), light `--secondary` (`oklch(58% 0.132 75)`), and light `--state-ink-idle` (`#6b6570`).

Deliberate accessibility additions in the prototype (kept separate from the source tokens):
- `--control-border`: `#6f6f7a` (dark, >= `3.3:1` against `#18181e`/`#1a1a20`) and `#76707a` (light, >= `4.0:1` against `#eeece8`/`#f2f0ec`), satisfying WCAG 2.1 non-text UI boundary contrast `>= 3:1` on selects, inputs, and outline buttons (verified automatically in `prototype/check.cjs`).
- `--btn-info-bg` / `--btn-success-bg` / `--btn-danger-bg` and `--ink-*`: text-safe fills and foregrounds achieving `>= 4.5:1` WCAG AA contrast in both dark and light themes.

---

## 5. Requirement Traceability Matrix (`1.1`–`12.14` & Fixed Limits)

| Req | Requirement Summary | Prototype Dataset / Surface | Component Extended / Notes |
| --- | --- | --- | --- |
| **1.1** | New chat shows "Run on" with This PC + each registered machine (one row per machine) | Dataset 1 (`default`), Composer top strip | `chat-input.component.ts` |
| **1.2** | New chat always opens with "This PC" selected | Dataset 1 initial state + `New session` button | `chat-input.component.ts` (asserted in `check.cjs` Path 1) |
| **1.3** | Offline, reconnecting, unpaired, or 2.1.4 machines named & unusable for start | Datasets 2, 3, 6 | `chat-input.component.ts` |
| **1.4** | Connected machine lists only granted workspaces; empty grant blocks Send | Datasets 1, 6 | `chat-input.component.ts` |
| **1.5** | First message starts on selected machine & workspace; same tab promoted | Dataset 1 (`check.cjs` Path 2) | `message-sender.service.ts` + `tab-manager.service.ts` |
| **1.6** | Definite refusal keeps new chat, draft, selections & machine-named reason | Dataset 6 (`new-chat-edge`) | `chat-input.component.ts` |
| **1.7** | Existing session's machine & workspace fixed and visible | All active session tabs (header + composer top strip) | `canvas-focus-area.component.ts`, `chat-input.component.ts` |
| **1.8** | Start/open remote chat with no local folder open | Dataset 5 (`new-chat-no-folder`, Welcome → Chat) | `electron-shell.component.ts`, `electron-welcome.component.ts` |
| **1.9** | Zero extra step when no machines registered | Dataset 4 (`new-chat-no-machines`) | `chat-input.component.ts` (top strip omitted) |
| **1.10** | Switching "Run on" keeps draft & mode; clears workspace/model/effort | Dataset 1 interactive switch | `chat-input.component.ts` |
| **1.11** | Local attachments / `@` files / hidden context block remote Send; removing keeps draft intact | Dataset 2 (`new-chat-offline-214`) | `chat-input.component.ts` |
| **2.1** | Streaming text, thinking, tools, subagents; assistant names machine (`Claude on <machine>`) | Dataset 1 (`tab-dar-2hwa`, `tab-dar-api`) | `chat-transcript.component.html` |
| **2.2** | Non-color machine (and workspace) label everywhere tabs appear | Rail cards (expanded & collapsed) + Pane header | `compact-rail-card.component.ts`, `canvas-rail-card.component.ts` |
| **2.3** | Idle remote tab continues session on worker (Enter & click) | Dataset 1 (after Allow finishes turn) & Dataset 12 | `chat-input.component.ts` |
| **2.4** | Running turn disables Send with linked reason; draft stays editable | Dataset 1 (`tab-dar-2hwa`, `tab-dar-api`) | `chat-input.component.ts` |
| **2.5** | Stop waits for confirmation; failed stop shows error + Retry / Keep running | Dataset 1 (`Stop`) & Close/Stop failure path | `chat-view.component.html` |
| **2.6** | Close tab & Quit follow Requirement 12 | Dataset 1 (`check.cjs` Paths 4 & 5) | `confirmation-dialog.component.ts` |
| **2.7** | Opening an already-open remote session focuses its existing tab | Dataset 1 (`Previous sessions` → `Open`) | `tab-manager.service.ts` |
| **2.8** | Composite `(machineId, sessionId)` isolation | Dataset 1 (`local::sess-shared-01` & `remote-pc::sess-shared-01`) + No UI runtime tests | `chat-state`, `machines-store.ts` |
| **2.9** | Restart restores remote tab to its machine, never local | Dataset 9 (`connection-recovery`, cached `2hwa`) + No UI restore test | `session-loader.service.ts` |
| **2.10** | Full worker banner, limit, draft kept, Stop/answers work, authoritative `Turns at once` (`1–1024`) | Dataset 9 (`remote-pc` 4/4 incl. 1 external) + Machines tab + Settings link | `machine-overview.component.ts`, `advanced-settings.component.ts` |
| **2.11** | Worker usage shown or `"Usage: not available"` | Dataset 1 (`tab-dar-api` vs `tab-2hwa-ops`) | `canvas-focus-area.component.ts` |
| **2.12** | Inert HTML, stripped bidi chars, non-opening links showing target | Dataset 12 (`unavailable-controls`) | `remote-markdown.ts`, `display-text.ts` |
| **3.1** | Same Autopilot Mode options, order (`Full Auto`, `Auto-edit`, `Plan Mode`), warnings & `Enable`/`Disable` | Dataset 1 & Dataset 8 (`mode-states`) | `autopilot-popover.component.ts` |
| **3.2** | New remote chat starts in this PC's effective default (saved Full Auto with autopilot off -> `Manual`) | Dataset 1 & Dataset 8 | `autopilot-state.service.ts` |
| **3.3** | Live mode applies on worker; PC default updates only after confirmation; shared-default disclosure; separate PC-save failure | Dataset 1 (`check.cjs` Path 6) & Dataset 8 | `autopilot-popover.component.ts` |
| **3.4–3.5** | Outgoing mode & worker enforcement | No UI (protocol & worker runtime) | Worker protocol / engine |
| **3.6** | Refused mode keeps draft & reports reason | Dataset 1 & Dataset 8 (`Sim refused`) | `autopilot-popover.component.ts` |
| **3.7** | Pending/refused/unconfirmed labels prior mode `Last confirmed`; unconfirmed blocks Send | Dataset 1 (`check.cjs` Path 6) & Dataset 8 | `autopilot-popover.component.ts`, `chat-input.component.ts` |
| **3.8** | Confirmed mode governs subsequent tools; waiting cards stay | Dataset 1 & Dataset 8 + No UI worker serialization | Worker runtime |
| **3.9** | Existing session displays live worker mode or PC default | Dataset 1 (`tab-dar-2hwa` Manual, `tab-dar-api` Auto-edit) | `autopilot-state.service.ts` |
| **3.10** | External mode change & Claude's own Plan Mode shown separately without saving PC default | Dataset 8 (`Claude in Plan Mode` badge) | `autopilot-popover.component.ts` |
| **3.11** | Local keyboard at worker keeps own settings | No UI (worker isolation) | Worker runtime |
| **3.12** | Machines tab ceiling text: `"Not a limit. Each chat chooses its own mode."` | Dataset 1 & Dataset 13 (Machines tab) | `machine-security.component.ts` |
| **3.13** | Transitional Machines screens state `"Uses the mode saved on <machine>"` | Dataset 11 (`version-transitional`) | Transitional `machines-ui` until R10.1 removal |
| **4.1** | Unsupported controls hidden or disabled with linked `"Not available for sessions on <machine> yet"` | Dataset 12 (`unavailable-controls`) | `chat-input.component.ts`, `chat-transcript.component.html`, `session-list-row.component.ts` |
| **4.2, 4.4** | Zero local calls on remote tab; future controls default-unavailable | Dataset 12 (visible parity: paste image refusal, voice, copy) + No UI isolation test guard | Frontend test suite |
| **4.3** | Leading `/` sent unchanged as plain text | Dataset 12 (`Will send as plain text` hint + literal send) | `chat-input.component.ts` |
| **5.1** | Permission card: machine + workspace, tool, full copyable args, `Allow`, eligible `Always in session`, `Deny`, `Deny...` | Dataset 1 & Dataset 7 (`perms-questions`) | `permission-request-card.component.ts`, `deny-message-popover.component.ts` |
| **5.2** | Unlimited wait (`No timeout`) for updated chat permissions; countdown only when worker reports deadline; `"Waiting for <machine> to confirm"` at `0s` | Dataset 7 (`Bash` untimed vs `CronCreate` 59m 30s + `Sim 0s`) | `permission-request-card.component.ts` |
| **5.3** | Attention signal for hidden tabs & background sessions naming machine, workspace & count; opens exact request | Dataset 1 (`check.cjs` Path 3) | `notification-center.component.ts`, `attention-permission-actions.component.ts` |
| **5.4** | Multi-step Question card (starts unselected, radio/checkbox/Other, `Prev`/`Next`/`Submit`) | Dataset 1 (`req-dar-bg-q1`) & Dataset 7 | `question-card.component.ts` |
| **5.5** | Unified question time limit (5m default, 10m, 15m, No time limit) + pending confirmation state | Dataset 13 (`Settings → Advanced → Sessions & Machines`) | `advanced-settings.component.ts` |
| **5.6** | Worker-record outcome shown once; Stop cancels only waiting cards; engine expiry picks first option | Datasets 1, 7 (`Sim 0s` → `Simulate worker expiry record`) | `permission-request-card.component.ts`, `question-card.component.ts` |
| **5.7** | Reconnecting/reopening preserves waiting card or settled outcome | Dataset 1 (`check.cjs` Path 4 Keep → Reopen) | `machines-store.ts` |
| **5.8–5.9** | Offline/not-permitted/already-answered/unknown refusal states; answers never queued offline | Dataset 2, Dataset 7 | `permission-request-card.component.ts` |
| **5.10** | `Always in session` scoped to one session; settles eligible sibling requests; excludes `CronCreate` & `ExitPlanMode` | Dataset 7 (`perms-questions`) | `permission-request-card.component.ts` |
| **5.11** | Approvals & questions full automated test matrix | No UI (backend/integration tests) | Test suite |
| **5.12** | Finite approval deadline for scheduled jobs & gateway MCP (`59 min 30 s` default/max, 30m, 15m, 5m; no Off + explanation) | Dataset 13 (`Settings → Advanced → Sessions & Machines`) & Dataset 7 (`CronCreate`) | `advanced-settings.component.ts`, `permission-request-card.component.ts` |
| **6.1–6.5** | Unified Previous sessions list with machine+workspace, per-machine error+Retry, offline `Unknown`, full transcript, unsupported Codex read-only | Datasets 1, 9, 10 | `previous-sessions-modal.component.html` |
| **7.1–7.5** | Watch-only snapshot/holder, not-responding `locks release` command, `DRIVER_LOCK_UNAVAILABLE` without holder, Refresh transition, unified ordered Send predicate | Dataset 10 (`watch-only`) + unified `getSendReadiness()` | `chat-view.component.html`, `remote-session-copy.ts` |
| **8.1–8.8** | Offline/reconnecting with next attempt, accurate replay summary decoupled from Send, re-pair vs changed worker identity, removed machine, pre-ID pending start findable in list | Dataset 9 (`connection-recovery`) & Dataset 1 (`check.cjs` Path 7 removal) | `reconnect-banner.component.ts`, `machine-banners.ts` |
| **9.1–9.8** | Mixed versions: `2.1.4` worker read+Stop with exact decided copy & in-place reconnect upgrade; `2.1.4` app turn on updated worker with 60s permission & read-only 5m question | Dataset 3 (`new-chat-214`) & Dataset 11 (`version-transitional`) + No UI wire/docs | `chat-view.component.html`, `machine-banners.ts` |
| **10.1–10.4** | Post-removal Machines management + `New chat on this machine` CTA; transitional pre-removal mode until validation runs pass | Dataset 1 (`check.cjs` Path 7) & Dataset 11 | `machines-view.component.ts`, `machine-overview.component.ts` |
| **11.1–11.8** | Worker-owned model & model-dependent effort catalogs (loading/empty/error+Retry, no-effort model, confirmed model/effort display) | Datasets 1, 6 | `model-selector.component.ts`, `effort-selector.component.ts` |
| **12.1–12.14** | Independent Close & Quit preferences (`Ask every time` default), work-generation-bound Stop, background list + bell, dirty-draft protection, offline safe close, Remove machine with `buildRevokeCommand` active-grant persistence | Dataset 1 (`check.cjs` Paths 4, 5, 7) & Dataset 13 | `confirmation-dialog.component.ts`, `machine-overview.component.ts`, `advanced-settings.component.ts` |
| **Fixed limits** | 100 pre-ID requests, 64 conn / 64 in-flight pressure vs capacity, 200,000-char client refusal, 59m 30s hook ceiling (no Off), 10m CLI / 60s unroutable, 2.1.4 60s/5m | Client 200k refusal in `getSendReadiness()`, 59m 30s ceiling in Settings, pressure states in data model, `2.1.4` turn in Dataset 11 | Kept out of editable Settings except the two adjustable waits & per-machine turns |

---

## 6. Responsive Widths & Accessibility Criteria

- **Widths verified (`prototype/check.cjs`):** `1440×900`, `1024×800`, and `720×800` in both `anubis` (dark) and `anubis-light` (light) with zero horizontal overflow.
- **Narrow rail (`<= 720px`):** Rail collapses to `56px` with real focusable compact tab buttons carrying full accessible names (`title`, `machine`, `workspace`, `state`), an expand toggle, and an inline `Close tab` button in the pane header.
- **Navbar at `720px`:** Secondary tab text labels hide cleanly while every tab button retains its explicit `aria-label` (zero unlabeled buttons across all 6 configurations).
- **Keyboard & Focus:**
  - `Enter` sends in composer; `Shift+Enter` inserts newline.
  - Opening **Autopilot Mode** moves focus inside `#ptah-mode-popover`; `Escape` closes it and returns focus to `#mode-chip-btn`.
  - Opening **Notifications** moves focus to `#ptah-notification-center-heading`; `Escape` closes it and returns focus to `#notif-bell-btn`.
  - Opening any modal sets `inert` on `#app-shell`, traps `Tab` / `Shift+Tab` dynamically, focuses `Cancel` first in destructive dialogs, and restores focus to the trigger on `Escape` or `Cancel`.
  - Persistent `aria-live="polite"` and `aria-live="assertive"` regions announce state transitions.
  - `prefers-reduced-motion: reduce` flattens all transitions.

---

## 7. Implementation Handoff & Validation Order

1. Keep the existing Machines tab session UI working alongside the new remote chat tabs until validation runs **A1 → B, C, E, D** pass against real `local-pc` ↔ `remote-pc` and every row marked `move` in `parity-inventory.md` has a passing test at its new location (`task-description.md` § Validation).
2. Remove the old Machines session screens (`ptah-remote-session-list`, `ptah-remote-session-view`, `ptah-machine-approvals`, navbar approval badge) as the final step of Stage 1, then run **A2** against a `2.1.4` worker and repeat a short **B** pass on the final UI.
3. No open design questions remain — all four earlier open questions have been decided and applied.

---

## 8. Normative Behavior Contracts & Handoff Additions (Round 2)

This section adds binding implementation contracts for every finding in `design-rereview-1.md` and every row of its Handoff Corrections table. Earlier sections above remain intact.

### 8.1 Pre-ID Starts, Ended Starts & Result Unknown (`R8.3`, `R8.7`, `R8.8`, `S5`)

| State | Trigger | Exact Visible Text | Enabled / Disabled | Failure & Recovery Behavior |
| --- | --- | --- | --- | --- |
| **Starting (connected, no session ID yet)** | User sends first message to a connected protocol-2 worker; worker accepts start with durable `(machineId, workId)` before `sessionId` exists. | Pane banner: `"Starting on <machine>"` / `"Waiting for session ID from <machine>. You can still answer requests or stop this start."` List state: `"Starting"`. | **Enabled:** `Stop`, answering any waiting pre-ID permission/question card (with `Always in session` hidden because `sessionId` is null). **Disabled:** `Send` (`"Starting on <machine> — waiting for session ID."`), `Start again` (never shown while live start is waiting). | Tab keeps durable `(machineId, workId)` across disconnects and app restarts so the start remains findable in Previous sessions and Notification Center. Only a matched worker `sessionId` success promotes this exact tab to a continuable session. |
| **Ended / Stopped / Failed start without session ID** | User stops a pre-ID start, or worker fails/ends the start before a `sessionId` is assigned. | Pane banner: `"Start ended before a session ID was assigned on <machine>."` Status line: `"This start ended before a session ID was assigned. Start a new chat instead."` | **Enabled:** `"Start a new chat"` action, reading loaded messages, copying draft. **Disabled:** `Send` / continuation (permanently unavailable on this ended pre-ID record), all previously waiting cards (marked `"Cancelled when turn stopped."`). | Releases the worker's turn slot **once**, cancels every waiting card, rejects late answers, clears `isBackground`, and **never** accepts a continuation or fabricates a session. |
| **Pre-ID request overflow (> 100 requests)** | More than 100 waiting requests arrive for a single start before its `sessionId` is known (fixed limit, `task-description.md:460`). | Pane alert banner: `"Too many waiting requests before session start on <machine>"` / `"More than 100 requests waited before <machine> assigned a session ID. Further requests are denied at once."` | Existing reachable cards remain answerable; `Stop` remains enabled. | Worker denies requests above 100 immediately; tab surfaces the denial notice explicitly. |
| **Send / Start result unknown (`R8.3`)** | Connection drops or RPC times out after submitting a start or continue, with no confirmed reply. | Pane banner: **`"Result unknown. Your draft is saved."`** For a **continue**: `"Checking <machine> for whether your last message was received once reconnected."` For a **start**: `"Ptah did not receive confirmation from <machine>. Open <machine>'s session list to check if it started."` Warning beside retry: **`"Start again may create a second session."`** | **Enabled:** Editing draft, `"Open <machine> session list"`, explicit `"Start again"` (only after confirmation/warning for unknown start). **Disabled:** Automatic retry (forbidden). | Never guesses or matches by title; never retries automatically. For a continue, reconciles against `(machineId, sessionId)` on reconnect. For a start, reconciles via durable `(machineId, workId)` under `R8.8` when available. |
| **Offline restart cache & verified reconnect (`R8.4`–`R8.6`)** | App restarts while machine is offline, or machine re-pairs vs a different worker answers. | Offline cached tab: `"Last known state (saved up to <time>). The session keeps running on <machine>."` Empty cache: **`"No saved transcript available"`**. Re-pair needed: `"Pairing expired — re-pair this machine."` Identity changed: `"A different worker answers on this alias — re-pair this machine."` | Read, edit draft, copy draft, `Retry` / `Re-pair`. | Verifies original worker identity before reattaching open tabs; rejects replacement worker without attaching; retains title and draft in all cases. |

### 8.2 Target Selection & Exact Workspace Grant Matching (`R1.1`–`R1.11`, `B1`)

| State | Trigger | Exact Visible Text | Enabled / Disabled | Failure & Recovery Behavior |
| --- | --- | --- | --- | --- |
| **Generic new chat / Welcome → Open Chat** | User clicks `New session`, opens app, or clicks `"Open Chat"` on the Welcome screen (even when no local folder is open). | `Run on` selects **`This PC (local-pc)`**. When no local folder is open: `"Open a local folder to run on This PC."` | `Run on` enabled; `Send` disabled until a local folder is opened or the user explicitly chooses a connected protocol-2 machine. | **Never** auto-selects a remote machine on generic open. Only an explicit action on a named machine (e.g., Machines → `"New chat on this machine"`) may preselect that machine. |
| **Workspace selection & grant validation** | User picks a connected machine, or a machine's workspace grant updates while a new chat is open. | Empty grant: `"No registered workspaces on <machine>."` Stale/revoked selection: `"Selected workspace is no longer in <machine>'s grant. Choose a current workspace."` | `Send` enabled **only** when `workspaceId` exactly matches a workspace currently in the machine's grant. | **Never** substitutes `workspaces[0]` at send time. Target switch preserves draft & mode, clears workspace/model/effort, ignores delayed replies from earlier targets, and re-evaluates readiness. |
| **Definite start refusal (`R1.6`)** | Worker definitely refuses a start request on the user's draft. | Inline error banner: `"Could not start session"` / `"<machine> refused to start the session: <reason>. Your draft and selections are kept."` | Tab remains a new chat; `Run on`, `Workspace`, `Model`, `Effort`, `Mode`, and `Send` remain editable/retryable. | Never falls back to `This PC`; retains typed draft, target, workspace, model, effort, and mode. |

### 8.3 Generation-Bound Stop, Close, Quit & Removal (`R12.1`–`R12.14`, `B3`, `S8`)

| State | Trigger | Exact Visible Text | Enabled / Disabled | Failure & Recovery Behavior |
| --- | --- | --- | --- | --- |
| **Work-generation-bound Stop (`R12.5`)** | User triggers Stop from a tab, Close dialog, Quit dialog, Previous sessions row, or Remove machine dialog on an updated worker. | Stop confirmation toast: `"Turn stopped on <machine> (<workspace>)."`; already ended: `"That turn on <machine> had already ended."`; superseded: `"Original work already ended; a newer turn on <machine> was not stopped."`; refused/failed: `"Could not stop turn on <machine>. The session may still run."` | On failed stop: tab stays open with `"Try again"` and `"Keep it running"`. | Action snapshots `(machineId, workId, workGen)` when presented and reuses that exact snapshot on Retry (including associated background work). Awaits worker acknowledgment before closing or removing; never stops a successor turn. `2.1.4` workers preserve current-turn Stop semantics. |
| **Close & Quit saved preferences (`R12.2`, `R12.3`, `R12.8`, `R12.9`)** | User closes a running remote tab or quits Ptah with `Ask every time`, `Stop`, or `Keep` saved independently. | Offline / catching-up / unknown-start Close: `"Leave '<title>' running?"` / `"Work may continue on <machine>. Closing will not queue a stop."` Quit partial result labels: `"Stopped"`, `"Already ended"`, `"Refused — may still run"`, `"Offline — may still run"`, `"Stop failed — may still run"`. | Zero owned remote work + local draft on Quit: shows local dirty-draft dialog (`"Quit Ptah with unsent drafts?"` — `Cancel` / `Discard drafts & quit`), never `"0 sessions ... across 0 machines"` or remote `"Stop them"`. Remembered `Stop them` with clean tabs executes immediately without re-asking when all owned work is reachable, and opens partial-result dialog (`Stay open`, `Try again`, `Quit anyway`) if any session fails or is offline/catching up/unknown. | Never queues a Stop for offline/catching-up/unknown work even under remembered `Stop`. Cancelling discards any toggled `Remember my choice` checkbox and restores exact prior view and focus. Resolves all remote quit outcomes before shutting down local Electron sessions. |
| **Background sessions & restart discovery (`R12.6`, `R12.7`, `R12.10`, `B2`)** | User keeps a running session in the background, or restarts Ptah. | Rail footer: `"<N> bg · <M> waiting"` (or `"<N> background"`). List badge `"Background"` appears **only** while background work is still outstanding (`isBackground && isSessionRunning`). | `Open` and eligible `Stop` in Previous sessions; waiting cards in Notification Center. | Stopping or completing a background session clears `isBackground` immediately (idle sessions never display `"Background"`) and posts a completion or failure entry to Notification Center `Recent notices`. On app restart, background sessions and waiting requests are rediscovered from each connected worker's session list (`R12.10`), not only local cache. |
| **Machine removal & operator recovery (`R12.12`, `R12.13`, `S8`)** | User removes a paired machine (connected or offline). | Exact **12.13 contract:** **`"Revocation ends token access immediately. Neither removal nor revocation settles admitted work or requests. Report remaining work to the operator, who can list and end even orphaned and pre-ID work to free its slot."`** Revoke command via `buildRevokeCommand(tokenId)`: `/opt/Ptah/resources/bin/ptah-worker grants revoke '<tokenId>'`. | Connected with owned work: `Cancel`, `Leave running & remove`, `Stop work & remove` (snapshotting work generations). Offline: `Cancel`, `Remove on this PC only`. | Removed machines are filtered out of `Run on`, Machines list, and Settings immediately; already-open tabs remain readable with `"This machine was removed from this app"`, `Copy draft`, and `Close tab`. If `Stop work & remove` fails to stop a session, removal aborts and reports the failure rather than silently removing. Unconfirmed, skipped, or offline revocations never claim confirmed revocation and retain the persistent active-grant + `Retry tunnel cleanup` banner even after the last machine is removed. Existing Add/Pair, Recovery, Readiness, and Change Profile flows stay intact (`parity-inventory.md:93–104`). |

### 8.4 Autopilot Mode Live States & Exceptions (`R3.1`–`R3.13`, `S1`)

| State | Trigger | Exact Visible Text | Enabled / Disabled | Failure & Recovery Behavior |
| --- | --- | --- | --- | --- |
| **Non-live / new / resumed-idle tab** | User enables or disables Autopilot Mode when no live worker query exists. | Popover disclosure: `"Also sets the default for new chats on this PC (including local chats)."` | Saves PC default immediately and sends chosen mode on next start/resume. | Effective default with saved Full Auto + autopilot off starts as `Manual` (`R3.2`). |
| **Live remote session — Pending (`R3.7`)** | User clicks `Enable Autopilot` or `Disable Autopilot` on a live idle or busy remote session. | Chip: `"Changing… (Last confirmed: <mode>)"`. Popover shows both **`Requested: <target>`** and **`Last confirmed: <prior>`**. | `Send` disabled while `pending`; waiting permission/question cards stay open. | Ignores stale/out-of-order replies; PC default stays unchanged until worker confirms. |
| **Live remote session — Confirmed / PC-save failure (`R3.3`)** | Worker confirms requested mode; controller writes PC default. | On success: chip updates to confirmed mode; PC default saved. On local save failure: remote mode shows confirmed, with separate warning `"Remote mode is confirmed, but saving this PC's default failed."` (never announces `"Updated default"`). | `Send` re-evaluates normally; subsequent tools use confirmed mode. | Worker's saved local autopilot level is never modified (`R3.3`, `R3.11`). |
| **Live remote session — Refused / Unconfirmed (`R3.6`, `R3.7`)** | Worker refuses mode or reply is lost. | Chip: `"Last confirmed: <prior>"`. Refused: `"<machine> refused the mode change. Last confirmed mode remains <prior>. This PC's default was not changed."` Unconfirmed: `"No reply from <machine>. Last confirmed mode: <prior>. Sending waits until confirmed. This PC's default was not changed."` | Refused: `Send` remains gated by the rest of §7.5; draft preserved. Unconfirmed: `Send` blocked until reconciled. | PC default is never changed; start/continue refusal returns draft intact before running any tool (`R3.6`). External client mode changes and `Claude in Plan Mode` display separately without writing PC default (`R3.10`). |

### 8.5 Shared Approval/Question Eligibility, Deadlines & §7.5 Readiness (`R4.2`, `R5.1`–`R5.12`, `R6.1`–`R7.5`, `S2`–`S4`)

- **Shared card & bell eligibility (`S3`):** Inline cards and Notification Center share one predicate: answers are enabled only when `status === 'waiting' && !readOnlyReason && connected && protocolVersion === 2 && lockFree && !(deadlineSec !== null && remainingSec <= 0)`. At `0s`, both card and bell disable `Allow`/`Deny`/`Submit` and display **`"Waiting for <machine> to confirm"`**. Never infer an outcome at `0s`; render the outcome once from the worker's record (`allowed`, `always_allowed`, `denied`, `answered`, `expired` with first option of each question, `cancelled`, `already answered`, `late`, `not permitted` outside grant, or `unknown` on lost reply).
- **Per-worker question wait reconciliation (`R5.5`, `S3`):** Question wait changes apply to the next question of a running turn once confirmed by that worker; pending status is tracked per worker and reconciled on reconnect without modifying any already-waiting question's deadline.
- **Earliest deadline rule (`R5.2`, `R5.12`, `S3`):** Ordinary attended chat permissions on updated apps have no deadline (`"No timeout"`). Scheduled-job mutations and gateway-routed MCP calls use the user's finite setting (`59 min 30 s` default/max, `30m`, `15m`, `5m`, no `Off`). CLI-agent requests cap at `10m`, unroutable requests and `2.1.4`-app turns cap at `60s`. When multiple deadlines apply, the earliest deadline is enforced and displayed.
- **Strict §7.5 Send readiness order (`S4`):** Mouse Send, `Enter`, and Retry evaluate one ordered predicate: (1) machine connected & protocol 2 negotiated, (2) replay/catch-up finished (decoupled from banner dismissal), (3) lock checked & free (unchecked lock disables send/answers with `DRIVER_LOCK_UNAVAILABLE` and names no holder), (4) supported provider (rechecked after lock release), (5) no turn, waiting card, or sleeping background work active, (6) mode confirmed, (7) model & effort valid in worker catalog, (8) draft non-empty, `<= 200,000` chars, and free of local-only payload conflict, (9) worker not shutting down, under 64-connection/64-in-flight pressure, or at capacity. The **first** failing reason always takes precedence over any slash-command plain-text hint. Lock rechecks run on Refresh, window focus, list reload, and lost send race (`SESSION_DRIVEN_ELSEWHERE` keeps draft and switches to watch-only); `TURN_IN_FLIGHT` restores the draft without auto-retry.
- **Full §4.2 control table & §4.4 guard (by reference):** Implementation must enforce every row of `task-description.md:193–216` (Model, Effort, Mode/Plan Mode, `@` files, Slash commands, Attach/paste/drop including remote file-drop refusal `"Not available for sessions on <machine> yet"` while keeping plain-text paste, Queue/steer, Branch/rewind, Rename/pin/delete/tags/task links, File links, Changes/git/branch/worktree, MCP status/connect, Subagent stop/message/background, Handoff/messaging/provider switch, Close tab, Open/restore, Background status check, Older messages on scroll/paging, Artifacts, Subagent expand, and local-only Voice/copy/theme/layout). Automated isolation tests must fail on any local RPC from mouse, shortcut, menu, drag-and-drop, paste, timers, restore, paging, or expansion, and fail for any newly added unclassified control (`R4.4`).
- **Session list & transcript states (`parity-inventory.md:22–55, 76–87`):** Local sessions load independently of slow/failed machines; per-machine list errors show `Try again`. Empty/error transcript states distinguish `"No messages yet"`, `"No saved transcript available"`, `"Could not open session"`, and `"History unavailable"`. Transcript supports expandable worker-supplied agent output and failed tool rows; reconnect handles `"Fetching missing events"` gap fetch, accurate inclusive replay ranges, and fresh log epoch resets.

### 8.6 Mixed Versions, Protocol `9.3`, Models/Capacity & Accessibility (`R9.1`–`R11.8`, `S6`, `S7`, `S9`, `S10`, `M1`, `M2`)

- **Version negotiation & `9.3` protocol test (`S6`):** Until capabilities are negotiated on a connection, Send/Start show **`"Checking <machine>"`**. On a confirmed `2.1.4` worker, chat tabs show the exact decided update copy, allow live read and current-turn `Stop` (both in the tab and on the Previous sessions row), and disable start/continue/answers/mode/model/effort; in-place upgrade on reconnect refreshes capabilities and live worker mode without copying this PC's default into the live session and without clearing independent watch-only or `2.1.4`-client restrictions. Pre-removal Machines screens display `"Uses the mode saved on <machine>"`, route waiting questions from updated-app Machines turns to an answerable Chat tab even when no tab is open, and let either view close independently (`R10.4`). **`R9.3` is a protocol/runtime test (not a UI screen):** verify legacy-safe contiguous sequence projection for `2.1.4` clients, `Always in session` projected as `allowed`, fresh transcript baseline on invalid cursor, zero unsupported calls, and unchanged pairings across either update order (`R9.1`, `R9.6`, `R9.8`). Live `local-pc` ↔ `remote-pc` validation runs follow the sequencing in §7 (deferred per `decisions.md` row 25 until implementation).
- **Models, efforts & shared capacity (`R11.1`–`R11.8`, `S7`):** Worker catalogs handle loading, empty, error+Retry, and stale/removed model blocking. Models without effort support (e.g., Haiku) show `"No effort levels"` and omit confirmed effort completely; start, continue, and resume update confirmed model & effort per turn without modifying either computer's saved defaults, and rejections preserve the draft. `Turns at once` validates strict whole integers (`/^\d+$/`, `1..1024`, no `parseInt` truncation), displays pending/refused/effective states, counts all clients without exposing sessions outside this pairing's grant, persists across worker restarts, and never stops active turns when lowered. Separate banners distinguish `machine full`, `64-connection / 64-in-flight pressure`, and `worker shutting down`.
- **Responsive rail, focus & contrast (`S9`, `S10`, `M1`, `M2`):** Rail auto-collapses below the narrow container threshold (`< 720px` in real `canvas-rail-board.component.ts:84`; `<= 720px` preview default in prototype) while honoring manual Expand (`aria-expanded="true"`) and exposing a header `Close tab` action for both session and new-chat tabs when collapsed. Modal and popover focus return uses stable selectors or surviving neighbors after DOM re-render (never detached node references), and every disabled control links via `aria-describedby` to a visible reason. Contrast audits cover measured default, hover, and focus states converted to sRGB in both `anubis` and `anubis-light` (`>= 4.5:1` text, `>= 3.0:1` UI boundaries).
- **Fixed limits & non-UI security obligations (`task-description.md:447–465`):** Retain all six fixed limits (100 pre-ID requests, 64 connections / 64 in-flight requests, 200,000-char prompt cap, non-disableable 59m 30s hook deadline, 10m CLI / 60s unroutable engine deadlines, 2.1.4 60s/5m deadlines), resource-grant authorization checks, zero pairing tokens in renderer, unchanged local chat behavior, VS Code/TUI/CLI compilation, and the worker guide's Full Auto risk disclosure.
