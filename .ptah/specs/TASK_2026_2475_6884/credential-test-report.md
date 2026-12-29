# Credential test report — Ptah Dev Electron instance

Task: TASK_2026_2475_6884
Branch: `chore/credential-test-main`
Build commit: `d30a72f1f7` (identical to `origin/main` at task start)
Status: in progress. The dev instance runs. Steps 1, 2, 3, 4, 7 and 8 are complete for the
connections that hold a credential. Steps 5 and 6 and three credentials wait for the user.

Summary: no credential leaked into any log or settings file (0 matches in three scans), every
credential survived a restart, and both tested connections answered a turn. Two serious defects
(F1, F7), one moderate visual defect (F8), one minor test-surface gap (F2), and three decisions
returned to the user.

## 1. Setup result

| Item | Result |
| --- | --- |
| Build under the verify lock | Pass. `nx build-dev ptah-electron`, `copy-wasm`, `copy-renderer-dev`. Exit code 0 after 109 s. |
| Dev profile | Pass. App name `Ptah Dev`, user data `~/.config/Ptah Dev`, settings `~/.ptah-dev`. |
| Isolation from the user's running app | Pass. Separate user-data directory, so a separate Electron single-instance lock and a separate `secrets.json`. |
| Port isolation | Pass. The MCP server bound `51821` because the production app holds the default `51820`. The dev instance took neither 47811 nor 47812. |
| Renderer | Pass. The renderer loaded from the worktree build (`dist/apps/ptah-electron/renderer/index.html`), theme `ptah-glass`, color scheme dark. |
| Control surface | The app runs with `--remote-debugging-port=47831`. A read-only probe reads narrow selectors and captures screenshots. |

### Deviations from the literal setup instruction

1. The build ran under the verify lock. The app launch runs outside the lock. A dev app that
   lives for hours would hold a lock slot for the whole test and block other sessions. A slot
   older than 120 minutes is taken over automatically, which would make the lock state wrong.
2. The `rebuild-native` step of the `serve` chain was skipped. It writes into the `node_modules`
   tree that the worktree shares with the primary checkout, where the user's production app
   runs. The app booted correctly without it. Run it only if a native-module error appears.

## 2. Baseline before credential entry

The dev settings directory is seeded from the production settings, so some connections already
report a state. This is the state before the user entered anything in this session.

| Vendor group | Connection | Baseline status | Sign-in method |
| --- | --- | --- | --- |
| Claude | API | Connected | — |
| Claude | Subscription | Active for main agent (1 connected) | CLI sign-in |
| Antigravity | API | Needs key | — |
| Antigravity | Subscription | Not checked | CLI sign-in |
| Codex | API | Needs key | — |
| Codex | Subscription | Connected | ChatGPT sign-in |
| GitHub Copilot | CLI | Not installed | CLI sign-in |
| Kimi Code | CLI | Connected | CLI sign-in |

Evidence: `.ptah/tmp/credential-test/02-providers-card-dark-baseline.png` (not committed).

## 3. Step 1 result — grouped vendor card and display name (resolved: pass)

The open question of the first report round is settled by evidence. The literal display names
exist and are used everywhere a single connection is named:

| Surface | Text observed |
| --- | --- |
| Main-agent provider list | `Claude (API)`, `Codex (subscription)`, `Codex (API)`, `Claude (subscription)`, `Antigravity (subscription)`, `Antigravity (API)`, `Kimi Code · CLI login` |
| Connection detail drawer title | `Codex (API)` |
| Main-agent card | `Claude (subscription)` with the badge `Operational` |
| Plan-limit card | `Claude (subscription)` |
| Error text of a provider | `Antigravity (API) requires a saved API key.` |

Only the Providers **grid** splits the name: the group header carries the vendor name and the
brand mark, and the card inside carries the modality. That is the grouped design, and it does
not lose information. Step 1 passes.

## 3b. Step 1 detail — grouped vendor card structure

The Providers grid groups the connections by vendor. Each group header holds the vendor name and
a visible brand mark (`provider-mark-box` with a `ptah-mark-svg` child). Inside the group, each
connection card shows the modality only: `API` or `Subscription`.

The grid therefore reads `Claude` + `Subscription`, not the literal string
`Claude (subscription)`. The literal display names stay in the connection drawer, the chat
labels and the error messages (for example `Antigravity (API) requires a saved API key.`).
This looks like the intended grouped design, not a defect. It is recorded as an open question
for the user, because the test plan asked for the literal display name on the card.

## 4. Method of the log scan (step 8)

`.ptah/tmp/credential-test/scan.sh` counts matches of strict key shapes and prints file names
and counts only. It never prints a matched string. The loose patterns of the test plan produce
false positives (`sk-` matches `task-`, `risk-`, `disk-`), so each pattern requires a
credential-length body:

- `\bsk-ant-[A-Za-z0-9_-]{20,}`
- `\bsk-(proj-)?[A-Za-z0-9_-]{20,}`
- `\bAIza[A-Za-z0-9_-]{30,}`
- `Bearer [A-Za-z0-9._~+/-]{20,}`
- `refresh_token"?[: =]+"?[A-Za-z0-9._~+/-]{10,}`

Scanned: `~/.config/Ptah Dev/logs`, `~/.ptah-dev`, `~/.config/Ptah Dev/secrets.json`, and the
captured stdout of the dev app.

Baseline result: 0 strict matches in every target
(`.ptah/tmp/credential-test/scan-baseline.txt`).

## 5. Results table

Legend: P = pass, F = fail, B = blocked (the step cannot run without a user action or a risk the
user must accept), NT = not tested, NA = not applicable.

| Connection | 1 card | 2 connected | 3 turn | 4 usage | 5 removal | 6 re-entry | 7 restart | 8 log scan |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude CLI login (subscription) | P | P | P | P | NA | NA | P | P |
| Anthropic key (Claude API) | P | P | NT | NT | B | NT | P | P |
| Named Claude account | NT | NT | NT | NT | NT | NT | NT | P |
| ChatGPT sign-in (Codex subscription) | P | P | P | P | NA | NA | P | P |
| OpenAI key (Codex API) | P | B | NT | NT | B | NT | P | P |
| Second Codex account | NT | NT | NT | NT | NT | NT | NT | P |
| Gemini key (Antigravity API) | P | P | NT | NT | B | NT | P | P |
| agy sign-in (Antigravity subscription) | P | NT | NT | NT | NA | NT | NT | P |

### Evidence per cell

**Step 1 — card, display name, brand mark: pass for every visible connection.** Each vendor group
header holds the vendor name and a visible `ptah-mark-svg` brand mark. The literal display names
appear in the main-agent list, the drawer title and the plan-limit cards (section 3).

**Step 2 — connection reports connected.**

- Claude (subscription): `Active for main agent`, 1 connected, used by 3 consumers; the main-agent
  card reports `Operational`.
- Claude (API): `Connected`.
- Codex (subscription): `Connected`, ChatGPT sign-in; the main-agent card reports `Operational`
  after the switch.
- Antigravity (API): `Key checked on open`, masked hint, `pay-as-you-go`. The live model list
  returned 20 models (`provider:listModels {"providerId":"gemini-api"}` →
  `{"count":20,"source":"live"}`), which proves the key reaches the provider.
- Codex (API): **blocked at `Key not active`.** Activation was deliberately not performed. The
  confirmation shows that it signs the shared Codex home out of ChatGPT (F3). This needs the
  user's decision.
- Antigravity (subscription) and the named Claude account: not entered in this session.

**Step 3 — one short turn returns a reply.**

- Claude (subscription): prompt "Reply with the single word: ready" → reply `ready`. Model
  `claude-fable-5-2`, 2 input and 4 output tokens, 1028 ms, turn cost 0.48544 USD.
- Codex (subscription): same prompt → reply `ready`. Model `gpt-6.1-sol`, 3759 input and 5 output
  tokens, 2435 ms, turn cost 0.008605 USD.
- The API connections were not exercised with a turn: Claude (API) and Antigravity (API) need a
  main-agent switch or a Ptah CLI lane, and the Claude lane is blocked by F1.

**Step 4 — plan-limit and usage cards show real values: pass.** The plan-limit card follows the
active provider.

- Claude (subscription): `68% used · Weekly`, `32% left`, `Resets in 4d 11h, Sat 04:59`,
  `~32 pts ahead of pace`, source `Official`, `Updated just now`.
- Codex (subscription): `70% used · Weekly`, `30% left`, `Resets in 4d 14h, Sat 07:30`,
  `~36 pts ahead of pace`, source `Official`, `Updated just now`.
- Grok: `No usage recorded`, `Usage only`, "Grok does not report plan limits." Correct and
  explained.
- Ollama Cloud: `No windows reported`, `Missing API key`. Correct and explained.
- Session stats after the turns: `Tokens 30.3k`, `Cost $0.49` for the Claude session.
- API key usage card: one row, `Codex (API)`, `No spend recorded yet`. No API-key turn ran, so
  the empty value is consistent (F4).

**Step 5 — removal: blocked, waiting for the user's decision.** It is `NA` for every CLI and
subscription connection, because those tokens live in the shared `~/.claude`, `~/.codex` and
`~/.gemini` homes that the user's production app and real command-line tools use. For the three
API connections the step is ready to run, but each removal costs the user a new paste of the key,
so it waits for approval.

**Step 6 — re-entry:** a user step; it follows step 5.

**Step 7 — restart persistence: pass.** The dev app was stopped and started again with a
different workspace. Every credential survived: Claude (API) `Connected`, Claude (subscription)
`Active for main agent`, Codex (subscription) `Connected`, Kimi `Connected`, and both saved API
keys kept their masked hints (Antigravity and Codex). The two API cards report `Not checked`
instead of a live state only because the connection check runs when the card is opened.

**Step 8 — log scan: pass, 0 matches.** Three scans (baseline, after key entry, after the turns)
each returned 0 strict matches in `~/.config/Ptah Dev/logs`, `~/.ptah-dev`, `secrets.json` and the
captured application output. Files: `scan-baseline.txt`, `scan-after-key-entry.txt`,
`scan-final.txt`. The application logs the presence of a key as a boolean
(`{"providerId":"codex","hasValue":true}`) and never the value.

## 6. Findings

### F1 — The model picker of a Ptah CLI instance asks the wrong key slot (Serious)

**Symptom.** The user added a Ptah CLI instance `Claude-API-Code` on provider `anthropic-api`.
The "Model for Claude-API-Code" popover shows an empty model list and the message
`Couldn't load models from Claude (API): add an API key for Claude (API) in Settings.`
The user had already saved a Claude (API) key, and the connection test succeeds.

**Evidence.**

1. The popover triggers the provider-wide RPC, not the instance RPC. Dev log:
   - `RPC: provider:listModels called: {"providerId":"anthropic-api"}`
   - `[AuthSecretsService.getProviderKey] Retrieved status: {"providerId":"anthropic-api","hasValue":false}`
   - `[ProviderModelsService] Live model list failed: {"providerId":"anthropic-api","failureReason":"no-key"}`
   - `RPC: provider:listModels completed: {"providerId":"anthropic-api","count":0,"totalCount":0,"source":"unavailable","failureReason":"no-key"}` (2 of 2 calls)
2. The provider-wide slot `anthropic`, which the Claude (API) connection uses
   (`ANTHROPIC_DIRECT_PROVIDER_ID`), was **never read** in the whole session: 0 lookups of
   `{"providerId":"anthropic", ...}`.
3. `anthropic-api` is deliberately a different identity from both Claude connections:
   `libs/shared/src/lib/providers/anthropic-api-lane-entry.spec.ts:36-49` asserts
   `getAnthropicProvider('anthropic-api')` is undefined, and
   `libs/shared/src/lib/providers/claude-connection-ids.spec.ts:65-70` asserts
   `isClaudeConnectionProviderId('anthropic-api')` is false.
4. The correct path exists and is documented. `CliInstanceModelsLoader`
   (`libs/frontend/chat/src/lib/settings/providers/cli-instance-models-loader.service.ts:5-9`)
   states: "The host resolves the instance's own key (`ptahCli.<id>` or the shared credential);
   `provider:listModels` reads only the provider-wide key slot, which an instance never writes,
   so it fails with 'no key' for an instance."
   `CliTierMappingModalComponent` uses that loader. The popover does not.
5. The failing call site: `cli-model-effort-popover.component.ts:264-272` renders
   `<ptah-provider-model-picker [fixedProvider]="cell.providerId">`, which drives the
   provider-wide list for an instance row.
6. Control case in the same session: `provider:listModels {"providerId":"gemini-api"}` returned
   `{"count":20,"totalCount":20,"source":"live"}` three times. The Antigravity key lands in the
   slot that its lane id resolves to, so the same code path succeeds there. The failure is
   specific to the Claude direct-API lane identity.

7. The user created the instance **without** a key on the add form, so that it uses the saved
   Claude (API) key. That configuration is supported by design, and the host handles it:
   `libs/backend/rpc-handlers/src/lib/handlers/ptah-cli-rpc.handlers.spec.ts:675-696`
   ("reads the host API key for a shared-connection Claude API lane") shows that an agent with
   `providerId: 'anthropic-api'` and `credentialSource: 'shared-connection'` makes
   `ptahCli:listModels` call `getCredential('apiKey')` and then
   `fetchModels('anthropic-api', 'host-key', false)`. The instance path would therefore have
   listed the models with the key the user already saved. The popover never reaches that path.

**Effect on the user.** The model list of the instance stays empty, and the message sends the
user to a Settings action that cannot fix it. The user can still work around it with
"Not listed? Enter a model ID".

**Proposed fix (not applied; this task changes no product code).** Use the instance path for an
instance row: call `ptahCli:listModels { id }` through `CliInstanceModelsLoader`, as
`CliTierMappingModalComponent` does. If the provider-wide picker must stay, the failure text
needs to name the instance key, not the Claude (API) connection.

**Screenshot:** supplied by the user in the chat, plus the log lines above.

### F2 — The "Activate key" button inside the connection drawer has no test id (Minor)

The Codex (API) drawer renders three controls: `codex-api-key-replace`, an unnamed
`Activate key` button, and `codex-api-key-delete`. Only the middle one has no `data-testid`.
The id `btn-activate-key` belongs to the card in the grid behind the drawer, so a selector that
targets `btn-activate-key` while the drawer is open resolves to the covered card button.

This is a test-surface gap, not a user-visible defect: a human clicks the visible drawer button
without trouble. It makes automated coverage of the activation path harder, and it already
cost one wrong click in this session. Suggested id: `codex-api-key-activate`, to match its two
siblings.

Evidence: `codex-api-key-block` contains the text `Replace key Activate key Remove key`; a hit
test at the center of `btn-activate-key` (722, 533) returns the drawer backdrop, while the
drawer panel spans x 853 to 1365.

### F3 — Not a defect: Codex keeps one account per home (answers the two-account expectation)

The user expected a Codex subscription and a Codex API key to coexist without conflict. The
activation confirmation states the product rule:

> Switch this Codex home to the API key? Codex keeps one account per home. This signs the home
> out of ChatGPT. Codex (subscription) stops working until you sign in with ChatGPT again, and
> OpenAI bills every Codex request from Ptah to this key's API account. Affected now: Codex CLI.

The activation was **cancelled**, not confirmed. Reason: the Codex home is `~/.codex`, which the
user's production app and the real Codex command-line tool share, so the sign-out would reach far
outside the dev profile. This is a user-reserved decision.

The supported way to hold two Codex accounts is a second Codex **home**, not a second credential
in one home. The backend keeps a registry of named and ambient homes, each bound to one account
(`libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts:21-39`). The
"second Codex account" row of the test plan therefore means a second named Codex home.

### F5 — A dev build cannot chat with the Ptah repository open (setup limit, not a product defect)

The first test turn was refused before it reached any provider:

> `[RPC] chat:start - refused: resolved workspace path is unsafe — ancestor of app installation
> directory (/home/<user>/projects/PtahCode contains
> /home/<user>/projects/PtahCode/.claude-worktrees/<worktree>/dist/apps/ptah-electron)`

`isUnsafeWorkspacePath` (`libs/backend/platform-core/src/utils/workspace-path-guards.ts:25-48`)
refuses a session whose workspace contains the app installation directory. In a dev build the
installation directory is `dist/apps/ptah-electron` inside the repository, so the repository
itself can never be the workspace of a session. A packaged app installs outside the repository
(`/opt/Ptah`), so the user's production app is not affected.

The guard works as designed and the message names the cause. Consequence for this test: every
turn runs in a scratch workspace (`/tmp/ptah-cred-test-ws`) instead of the repository.

### F6 — Positive: refusal messages name the cause and the action

Three refusals in this session were clear and actionable, which is what step 5 asks of the
product:

1. Workspace guard: "Cannot start a session in this folder: ancestor of app installation
   directory ...".
2. Provider mismatch on resume: "Cannot resume this session: its provider (claude-cli) differs
   from the workspace's active provider (openai-codex). Restore the session's provider in
   Settings and retry."
3. Codex activation guard: the confirmation names every consequence before the change (see F3).

The only refusal text that misleads is the one in F1, because the action it names cannot help.

### F7 — A provider mismatch is reported as an authentication failure (Serious)

**Symptom.** After the main agent changed to Codex (subscription), a message in the old Claude
session raised the banner `Authentication required for Claude (subscription)` with an
`Open Settings` button. The body text is the provider-mismatch message. Nothing is wrong with the
Claude authentication: the same credential answered a turn minutes before.

**Root cause.** The backend throws an **`AuthRequiredError`** for a condition that is not an
authentication failure:

- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts:964-975`
  (`rejectStoredProviderMismatch`) throws `AuthRequiredError` with
  `recoveryHint: 'Select <providerId> for this workspace in Settings and retry.'`
- The renderer keys only on the code: `MessageSenderService.handleAuthRequired`
  (`libs/frontend/chat/src/lib/services/message-sender.service.ts:301-325`) raises the auth banner
  for any `errorCode === 'AUTH_REQUIRED'`.
- The banner hard-codes the wording:
  `libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.ts:44`
  (`aria-label="Authentication required"`) and `:53`
  (`Authentication required @if (connectionName(); as name) { for {{ name }} }`).

So the banner cannot express a non-authentication reason, and the title names the session's
provider, while the condition belongs to the workspace's active provider.

**Second defect in the same message.** The text shows raw provider ids, `(claude-cli)` and
`(openai-codex)`, in a product that otherwise shows `Claude (subscription)` and
`Codex (subscription)` through `connectionDisplayName()`. The `recoveryHint` repeats the raw id.

**Proposed fix.** Give the mismatch its own error code (for example `PROVIDER_MISMATCH`) and its
own banner wording, such as "This session runs on Claude (subscription); this workspace now uses
Codex (subscription)", with the action "Restore the session's provider" or "Start a new session".
Map both ids through `connectionDisplayName()` before they reach the text.

**User impact.** The message sends the user to re-authenticate a credential that is valid. It
hides the real cause, which is a one-click configuration choice.

### F8 — Plan-limit cards in the inspector rail: unequal heights and dead space (Moderate)

**Symptom.** In the chat inspector the three plan-limit cards (Codex, Grok, Ollama Cloud) have
different heights. The sparse cards carry a visible empty band and a footer divider with almost
nothing in it. The dense card repeats the same fact several times.

**Root cause.** The card is designed for the Analytics **grid**, not for a vertical rail:

- `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts:70-112` sets fixed zone
  heights with this comment: "Fixed zone heights keep sibling cards of one Analytics grid row on
  the same baseline down to their first bar (§5.3)". The card itself stretches with
  `class="plan-limit-card flex h-full min-w-0 flex-col"` (`:129`).
- In the inspector the cards are stacked one under another
  (`provider-lane-limit-tile.component.ts:26`, `density="dense"`), so `h-full` has no row to fill
  and nothing equalizes the heights. What remains is the padding: the dense header and footer
  still reserve `1.25rem` each, and the footer still draws its top border and its
  `padding-top` even when it holds a single information icon.
- A provider with no data (Ollama Cloud, "No windows reported") therefore renders a full frame,
  an empty body zone and a near-empty footer.

**Text density.** The Codex card states the same number three times: the headline
`70% used · Weekly`, the meter row `Weekly … 70% … 4d`, and the detail sentence
`Weekly: 70% used, 30% left. Resets in 4d 14h …`, plus the chips `Official` and
`Updated just now`.

**Proposed fix (needs a design decision).**

1. Give the rail its own empty state: for a provider with no window, render one line
   ("Grok does not report plan limits.") with no body zone and no footer divider.
2. Drop the fixed zone min-heights when the card is not inside a grid row, or make the rail a
   grid with equal rows if a shared baseline is wanted there as well.
3. Remove one of the three repetitions of the percentage in the dense form.

This is a visual defect, not a functional one. It changes no behavior, so it is reported and not
fixed in this task.

### F4 — Observation: the API key usage card lists only Codex (to confirm)

The `API key usage` card reads: "No plan limits for API keys. Showing usage only. Recorded by
Ptah. USD, from model rates per million tokens when each turn completed." It lists one row,
`Codex (API)`, with "No spend recorded yet. Codex home total, all keys. Not split by key."

Claude (API) is `Connected` and Antigravity (API) has a checked key, but neither appears as a
row. No API turn has run in this profile yet, so the absence can be correct by design (a row
may appear only after the first recorded spend). This needs one API turn to decide. It is
recorded as an observation, not a defect.

## 7. Decisions the user still owns

1. **Activate the Codex (API) key?** It signs the shared Codex home out of ChatGPT, and
   Codex (subscription) stops working until a new ChatGPT sign-in. Not performed (F3).
2. **Run the removal round (step 5) on the three API connections?** Each removal costs a new
   paste of that key. Recommendation: run it on Antigravity (API) only, because its key is
   already proven live, and keep the other two.
3. **Enter the missing credentials:** the `agy` sign-in, the named Claude account, and a second
   Codex home for the second Codex account.

## 8. Test environment changes made during the test

These changes stay in the dev profile only. None of them touches the user's production app.

| Change | Scope | Reason | Restore |
| --- | --- | --- | --- |
| Dev app restarted with workspace `/tmp/ptah-cred-test-ws` | Dev profile | The workspace guard refuses the repository (F5) | Open another folder in the dev app |
| Main agent set to Codex (subscription) | `/tmp/ptah-cred-test-ws` only ("Workspace override") | To run the step 3 turn on Codex | Nothing to restore; the scratch workspace holds the override |
| Theme switched to light and back to `Ptah Glass` | Dev profile | Screenshots of both themes | Already restored |
| Two chat turns sent | Dev profile | Step 3 | Cost: 0.49 USD (Claude plan) and 0.0086 USD (Codex plan) |

The Codex activation was opened and **cancelled**. No credential was removed, replaced or
deleted at any point.

## 9. Screenshots (not committed, `.ptah/tmp/credential-test/`)

| File | Content |
| --- | --- |
| `02-providers-card-dark-baseline.png` | Providers grid, dark, before entry |
| `03-providers-dark.png` | Providers grid, dark, after entry and restart |
| `04-providers-light.png` | Providers grid, light |
| `05-api-usage-light.png` | API key usage card, light |
| `06-plan-limits-light.png`, `08-plan-limits-dark.png` | Plan limits, both themes |
| `07-session-stats-light.png`, `09-session-stats-dark.png` | Session stats, both themes |
| `10-main-agent-state.png` | Main agent reassign popover |
| `11-plan-limits-codex-dark.png` | Codex plan limit after the Codex turn |
