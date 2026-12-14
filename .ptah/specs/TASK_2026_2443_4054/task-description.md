# Separate Gemini API and Codex API connections

[Issue #1732](https://github.com/Hive-Academy/PtahCode/issues/1732) lets users choose who pays before a run.
Both key editors currently sit inside CLI drawers (`D/credentials-tab.component.ts:136-150,174-199`).
Settings matches keys by provider id, so the separate secret slots can leave a key user seeing OAuth (#1730, `C/providers-settings-state.service.ts:667-736`).

**FEATURE, Full depth** (D-1). Estimate **L**, to be replaced by the batch plan.
High priority recommended because a wrong label can hide a payer change.
Target Electron first (`apps/ptah-electron`, renderer `apps/ptah-extension-webview`).

Use the [shared source key](parity-inventory.md#source-key) for paths in both documents.

## Connection identities

**Each provider has exactly one credential kind. No fallback between providers.** This applies to chat, roles, agents and system lanes (#1758, D-12/D-13).
D-3/D-4 names await parent confirmation. Architecture must confirm reuse of the existing Ptah secret slots (D-5).

| Connection | Provider id | Only runtime and credential | Catalogue | Key slot |
| --- | --- | --- | --- | --- |
| Antigravity | `antigravity-cli` | agy ACP with CLI sign-in | Antigravity/Gemini | — |
| Gemini API | `gemini-api` | agy ACP with Gemini API key | Antigravity/Gemini | `antigravity` |
| OpenAI Codex | `openai-codex` | Codex App Server with ChatGPT sign-in | Codex | — |
| Codex API | `codex-api` | Codex App Server with OpenAI API key | Codex | `codex` |

- D-7 keeps `anthropic` for the Anthropic API key and `claude-cli` for Claude CLI login.
- Never reuse `anthropic-api` (Ptah CLI lane) or `claude-api`.
- D-8 requires both new ids in the #1758 catalogue table (F5.3), `isBuiltInProviderId`, `ProviderEnvResolver` and `BackgroundTargetResolver` (F1.4).
- Keep connection identity independent of billing metadata and catalogue identity. Do not add a mode under a CLI id.

## Scope and constraints

- Deliver Gemini first, then Codex. Preserve [existing capabilities](parity-inventory.md) across Settings, native execution, dashboard and session restore.
- Reuse #1583 native authentication and #1716/#1717 billing evidence.
- #1732 says “Do not add them as Anthropic-registry providers”. The intent is zero Claude SDK or translation proxy traffic.
- Architecture may use a registry entry only as a native-route descriptor like `antigravity-cli`, or use a separate native list.
- Exclude direct HTTP clients, new auth protocols, custom endpoints, new models, catalogue forks and unrelated settings changes.
- Both Codex providers share one account per resolved `CODEX_HOME` until #1733. Home creation, copying, isolation and concurrent accounts are out of scope.
- Preserve existing host, gateway and Ptah CLI instance restrictions.
- Escalate any proposed capability loss or store change to the parent. D-14 leaves stored selections intact.

## Functional requirements

### F1. Connections and health

- **1.1** Show each card once next to its partner, even with no key, login or runtime.
- Keep each pair together when sorting the active connection first.
- Filter by displayed name and exclude setup-only cards from the configured count.
- Preserve loading, read error, Retry, no-match and setup paths.
- **1.2** Show credential label, last check, readiness, repair action and Used By count on each card and Overview.
- At Gate 1.7, `design-spec.md` must map missing, saved unchecked, unreadable, checking, rejected, dependency unavailable, connected and selected but blocked to those fields.
- Include the inactive, failed activation and external account cases from F4 in that state-to-field table.
- Verify both views against every row. Only a usable selected driver appears active.
- A newer failure overrides a prior success until recovery. Saving alone never verifies a key.
- **1.3** Add, replace, details, retry and settings links must open the matching connection.
- Check only the requested id using native evidence, without writing credentials, switching accounts or running a generic probe.
- Identify checks deferred until session open. A failed read offers retry and leaves unaffected connections usable.
- **1.4** Accept both ids in settings validation, effective routes and the `BackgroundTargetResolver` known-provider list.
- Reserve both in `isBuiltInProviderId` and reject custom collisions.
- For each id, assert `ProviderEnvResolver` returns `{}` and neither SDK nor proxy environment builder runs.
- Block activation on hosts lacking native support.

### F2. Credentials and key lifecycle

- **2.1** Move each key editor to its API drawer’s Credentials tab and link there from the old location.
- Retain CLI sign-in, status, checks, Codex agent behavior and sandbox controls.
- Preserve Overview, Used By and applicable model settings.
- **2.2** On open or Retry, match only the drawer’s slot in `auth:getApiKeyStatus`.
- Distinguish pending, failed read, unreadable, absent and saved with optional masked hint.
- Allow retry, replacement or confirmed removal for unreadable keys.
- **2.3** Preserve masked entry, accessible draft reveal, encrypted-storage guidance and cancel.
- Enter or Save sends one trimmed, nonblank `auth:setApiKey` write to that slot even on repeated submission.
- Cancel clears and hides the draft without writing.
- A failed write retains the form for retry, shows a safe error and makes no login attempt.
- Successful storage clears the draft, invalidates stale checks and refreshes cards, route, pickers and usage.
- Report any subsequent activation failure separately, including on replacement.
- **2.4** Explain provider-specific consequences before removal. Cancel changes nothing.
- On `auth:deleteStoredKey` failure, retain or re-read prior state without logout.
- On success, empty the editor, clear stale readiness and block new work with the deleted key.
- Keep affected assignments visible for repair. Never switch payers automatically.

### F3. Gemini native execution

- **3.1** With both configured, run concurrent sessions on the same model and repeat after key replacement.
- Only `gemini-api` passes the Ptah key in the agy child’s `GEMINI_API_KEY`, uses advertised ACP `gemini-api-key` and seeds `billingBasis: 'api-key'`.
- `antigravity-cli` uses only CLI sign-in, including `oauth-personal` when advertised, even with a saved Gemini key.
- **3.2** If agy is missing, name it and offer install guidance and Retry while keeping the key editable.
- Report an unsupported method with recovery and a timeout as unavailable. Neither permits fallback.
- **3.3** Disclose deferred authentication before an explicit open attempt.
- Native key rejection at open or later stops the attempt and marks only Gemini API rejected.
- Offer replace, remove and recheck. Removing the key leaves CLI sign-in unchanged.

### F4. Codex shared home

Use App Server `account/read` to confirm account kind. It cannot identify a particular key (`A/providers/codex/codex-home-auth.service.ts:97-107`).
Opening Settings, checking a card or choosing a model must never switch the home.

| Case | Expected result |
| --- | --- |
| **4.1** ChatGPT confirmed with saved key | Only `openai-codex` can run. Show the key as saved and inactive with an explicit activation action. |
| **4.2** Save, replace or activate key | Warn first that all consumers of this home lose ChatGPT plan access. After `account/login/start` with `{ type: 'apiKey', apiKey }` succeeds and the home confirms API billing, only `codex-api` can run. |
| **4.3** Return to ChatGPT | Explain key displacement before sign-in. On confirmation retain the inactive key and offer reactivation. |
| **4.4** Login or replacement fails, or first request rejects the key | Re-read the home, distinguish storage from activation and show rejection only on evidence. Block use of an older key as a substitute. Offer retry, replace and remove. |
| **4.5** Missing server, timeout, unreadable account or signed out | Preserve key status. Show the dependency, unknown state or sign-in requirement with install, repair, Retry or login as applicable. |
| **4.6** Delete a known active Ptah key | After local deletion attempt `account/logout` once. On failure warn that the home may remain signed in and offer recheck. ChatGPT requires explicit sign-in. |
| **4.7** Delete an inactive key or ownership unknown | Keep ChatGPT signed in. If ownership is uncertain, report it and skip logout. |

- New host action **activate saved Codex key** (4.1, 4.3). The host reads the saved Ptah secret and calls `loginWithApiKey` on the resolved home without resaving.
- Test with a sentinel key and a throwing store. Only native login receives the saved value. It never reaches the renderer, logs or errors.
- **4.8** Recheck the home on Settings open, card check, restart and before dispatch.
- Reconcile after switch success, cancellation, failure or a detected external change. Ignore stale probe completions.
- Refresh both cards, route, background eligibility, model offers, Used By and limits.
- Keep a displaced selection blocked until repair or reassignment. Preserve previous turns.
- An `openai-codex` run must never log in with a key, dispatch against an API account or incur API spend.
- **4.9** With API billing active and no Ptah key, show “API key active, not saved in Ptah” on Codex API.
- Block `codex-api` until the user saves and activates a Ptah key or explicitly confirms use of the active API account. Never import it.

### F5. Main agent, labels and models

- **5.1** Derive all four credential labels from provider id, including when billing metadata is missing or stale.
- Check the card badge and subtitle, main-agent picker, Used By, route and session against exact strings in `design-spec.md` at Gate 1.7.
- Replace “Provider sign-in” in both Codex drawers with the appropriate ChatGPT or API-key label.
- If #1730 PR #1764 merged first, delete `codexSignInLabels` in `codex-sign-in-mode.ts` and replace its calls on the card, picker and Used By with provider-id reads (D-9).
- Otherwise use ids directly and tell the #1730 owner to avoid reintroducing the helper.
- **5.2** Offer eligible ids as distinct choices. Keep broken current choices visible with a reason and repair path.
- Block known failures and inactive Codex credentials. Saving a key alone never changes the assignment.
- Save and reload each supported global, app and workspace choice. Clearing an override restores the inherited id.
- Failed writes retain the previous assignment.
- **5.3** Add the two API rows from the identity table to #1758’s catalogue helper.
- Share discovery, defaults and applicable tiers within each pair. Preserve model, effort and missing-model feedback.
- Use App Server `model/list` for Codex and refresh offers after account changes.
- Keep sessions, credentials, checks, usage and quota owners distinct even for identical models.

### F6. Used By

- **6.1** Count consumers by effective id. Pin Memory curator to Gemini API and let Enhancement follow main.
- Switch main to Antigravity. Only main and the follower move.
- Match names and counts across card and drawer, preserving role links, agent names and visible blocked assignments.
- **6.2** Count the enabled, installed Codex system CLI once under the confirmed home credential and move it once per switch.
- Exclude missing or disabled CLIs. Show incomplete attribution for unknown ownership.
- Distinguish loading, error with Retry and confirmed zero.

### F7. Background roles and agents

- **7.1** Validate each supported setup, curator and enhancement route through selection, scoped pins, inheritance, readiness and native dispatch.
- Verify the chosen model and credential for each admitted API role, including tool restrictions and disclosures.
- Unsupported runners explain the restriction and block submission. Missing credentials or a displaced home block the assignment with recovery.
- Preserve setup save and undo, unavailable agent edits and native exclusions in the Ptah CLI instance picker.
- **7.2** CLI-bound agy work means `antigravity-cli`, including the standalone system lane (D-13).
- With a sentinel Gemini key saved, assert zero key-slot reads on `antigravity-cli` spawn and no sentinel or `GEMINI_API_KEY` in that child’s environment.
- Run a key-backed lane only under `gemini-api`. Assert the sentinel in `GEMINI_API_KEY` and ACP method `gemini-api-key`.
- Show the payer at lane selection and run, and record the matching `billingBasis`.
- **7.3** Exercise the Codex system lane on API-active and ChatGPT homes. Its payer label and spend owner must match the selected home’s account.
- A family id of `codex` cannot override F4.8 or bypass F4.9 for an explicit provider run.

### F8. Usage, pricing and limits

- **8.1** Run and reopen one priced turn per id. Count each once using Gemini `billingBasis` or Codex `billingMode`.
- Attribute API spend to API runs and covered value to plan runs. Leave insufficient evidence unknown.
- Preserve family attribution in transcript analytics without counting replay as a second charge.
- **8.2** Show each connection’s usage, billing basis, applicable pricing and limits in Settings, dashboard provider accounts and Plan limits.
- Alternate credentials. Highlight one selected owner, retain the other reading and flag stale or inactive data.
- Settings links return to the matching id.
- **8.3** Label local Ptah usage with cost source, applicable rates and units.
- Preserve period totals, partial-price lower bounds, unpriced usage, empty periods and unavailable ledgers.
- Label historical Codex home totals at home scope across key replacements. Never divide them by key or reassign old spend.
- **8.4** Show only applicable official limits. When API windows are unavailable, say so and show usage alone.
- Never borrow CLI windows for API accounts. Skip ChatGPT quota requests on API-active homes.
- Failed reads retain attribution and offer Retry. Preserve CLI plan refresh, resets and exhaustion indicators.

### F9. Saved credentials, selections and restored sessions

- **9.1** Seed both old slots. Opening Settings shows the right masked hints on the API cards without a secret write.
- **9.2** Keep existing and new selections and role pins unchanged across two restarts with both credentials present (D-14).
- Check global, app and workspace precedence, overrides, follow-main, provider id and model.
- A saved Gemini key leaves `antigravity-cli` on CLI sign-in. A dormant Codex key leaves `openai-codex` on ChatGPT.
- On an API-active home, `openai-codex` stays selected but blocked until ChatGPT sign-in or explicit reassignment.
- **9.3** When a CLI provider is selected and its sibling key is saved, show a short hint on the CLI card and in its drawer.
- Point Antigravity users to Gemini API (`gemini-api`) and OpenAI Codex users to Codex API (`codex-api`).
- Use the copy in `design-spec.md`. Verify each hint disappears after key removal or switching to the API provider.
- Following either hint opens the matching API drawer without changing the assignment or account.
- **9.4** On restore, apply a one-way read alias to legacy session seeds only (#1758 D-10).
- Resolve legacy Antigravity with `billingBasis: 'api-key'` to `gemini-api` and legacy Codex with API `billingMode` to `codex-api`.
- Restore confirmed CLI or ChatGPT seeds under their CLI ids. Keep explicit new ids intact.
- Repeat with contrary workspace settings and changed slot contents. The seed determines the id and remains unchanged on disk.
- Preserve workspace, home, runtime and credential kind. If identity is uncertain or credentials cannot serve the session, block resume and offer repair or a new session.

## Decision record

### Q1. Stored identity

- **Q1(a) settled**. Session seeds carry billing evidence (`S/types/session-runtime.types.ts:114-119`, `R/chat/codex-host/codex-chat-host-ports.ts:222-258`). Apply F9.4.
- **Q1(b) settled, U-1 closed by D-14**. Settings store id and scope (`C/providers-connection-setup.service.ts:628-654`). Old and deliberate CLI selections can be identical. Both follow F9.2–9.3.

### Q2. System lanes

D-12/D-13 supersede D-11 for agy. The standalone CLI lane uses CLI sign-in only. F7.2 preserves key-backed lanes under Gemini API.

### Q3. External Codex accounts

D-11 settles external activation and historical totals. Apply F4.9 and F8.3 because `account/read` gives account kind only.

## Non-functional requirements

- Use official App Server JSON-RPC, advertised ACP methods and documented CLI flags and environment only.
- Never use private endpoints or read or copy another tool’s token files or keyring.
- Keep stored secrets inside Ptah’s protected store and required native handoff. Return only status and masked hints.
- With sentinel values and throwing stores, verify no raw key in settings, seeds, labels, logs, telemetry or errors.
- In Electron verify keyboard access, labeled controls, announced loading and errors, busy guards, confirmation, cancellation and focus recovery.
- Keep shared-host capability checks, provider CLI lanes and benchmark consumers working (`CLAUDE.md:70-79`).

## Stakeholders and risks

- Key owners and workspace maintainers need the selected payer to survive restart. Check both ids per family with the same model and both credentials present.
- Role and lane operators risk billing the wrong account after a switch. Test late probe results, failed replacement and logout before the next dispatch.
- Dashboard users risk duplicate charges when owners share a home. Compare recorded turns with session and account totals.

## Handoff dependencies

- Design and review the paired cards, hints, repair paths, both switch directions, failed replacement and usage-only views in Electron through Gate 1.7.
- Architecture must confirm or correct `requiresProxy: true` in `S/providers/entries/codex-provider-entry.ts:42-49` and the `openai-codex` proxy comment in `R/handlers/auth-rpc.schema.ts:28-34`.
- Trace each id from validation to native dispatch and spend ownership in `implementation-plan.md`. Reconcile D-5 and D-8 against #1758.
- Complete architecture review and **stop at Gate 2**.
- Await parent confirmation of #1758 first, then rebase on `origin/main` and account for #1764 if merged (F5.1).
- Implement and verify Gemini before Codex only after the parent releases production work.

## Revision 2 changes

- S-1 separates session aliases from unchanged settings and pins with CLI hints (D-14).
- S-2 records user approval of payer changes and explicit routes (D-12/D-13).
- M-1 quotes #1732, tests empty environments and flags conflicting proxy metadata.
- M-2 handles both #1764 merge orders and all D-9 label sites.
- M-3 keeps estimate L pending the batch plan.
- M-4 covers the Codex system lane and family analytics collectors.
- M-5 specifies observation points, home totals and design-owned field and label checks.
- m-1 marks D-3/D-4 names pending parent confirmation.
- m-2 names and tests host-only saved-key activation.
- m-3 shares one [source alias table](parity-inventory.md#source-key).
