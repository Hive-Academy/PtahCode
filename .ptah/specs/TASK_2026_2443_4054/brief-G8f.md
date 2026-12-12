# Brief G8f — G-VIEW · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G8f.md`.

## Goal

Settings grid: pairs, visibility bypass, counts, filter, hint wiring; scoped consumer projection for the hint.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-usage.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-usage.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:46-79,180-203`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:144: | F1 grid | `C/providers-settings-state.service.ts:661-736`, `[1758] C/providers-settings-state.service.ts:691-740`, `[1758] P/provider-connection-options.ts:4-15`, `P/providers-settings.component.ts:276-278,324-333,381-456,482-493,870-884,1135-1167`. Bypass the profile-status visibility filter for the pair. Join by `entry.id` for native status, by mapped physical slot for API `hasKey`, hint and unreadable. Emit each descriptor once even absent. `CONNECTION_PAIRS` defaults to `[anthropic, claude-cli]`, `[gemini-api, antigravity-cli]`, then in C-VIEW `[codex-api, openai-codex]`, remaining registry order. `orderConnectionsByPair(list, activeId)` promotes usable active pair and member. Filter per name/id without ghost partners. Exclude setup-only from configured count. | Global active sorting separates partners. Keep loading, list failure/Retry, no matches, legend, wizard, scoped deep links and unrelated providers functional. |
- implementation-plan.md:147: | Labels and layout | Implement `credentialLabels(providerId)` with §7 names, badges, subtitles, picker, Used By, route, drawer heading/subtitle, auth mode, credential, billing and dashboard title plus safe state/account details. Gemini shows GA, API key, API key · pay-as-you-go. Antigravity shows CLI, CLI sign-in · Antigravity CLI. Use `ptahCardGrid` 27rem with 1/2/3 at 54/81rem, action cluster below provenance under 26rem. Blocked “Main agent · Needs attention · {state label}” full width. | Billing-derived labels drift. Status stays text, one inline action. Keep visible names, accessible status and non-color cues at narrow widths. |
- implementation-plan.md:148: | D-14 hint | `P/connection-usage.ts:89-122`, `C/providers-settings-state.service.ts:914-944`, `design-spec.md:184-199,398-405`. A1 requires readable stored sibling plus a confirmed effective driver, effective setup/curator/enhancement pin or named assignment on this CLI in displayed scope. Exclude system-only, loading/error/incomplete, removed/unreadable key and no remaining use. `ptah-sibling-key-hint` takes variant card/alert/pointer, providerLabel, targetId, emits `openRequested`. Add `siblingKeyHint` and `siblingHintRequested` to card. | Existence-only hints mislead. Use exact §8.2 third line and compact info alert in CLI Overview and Credentials. Replace old editor with pointer when no alert. “Open Gemini API” only opens its Credentials. No mutation. |
- implementation-plan.md:150: | Commands and focus | `P/providers-settings.component.ts:1244-1298`, `H/connection-settings-methods.ts:45-77`, `design-spec.md:249,274-289,309-349`. Enter and Save share one trim/nonblank busy guard. Replace starts empty, cancel clears and hides. G removal states Gemini stops and CLI continues. Refresh only affected checks plus dependent views. | Keep failed draft, focus field, show safe alert. Unreadable allows Retry/Replace/Remove. Delete failure retains prior status or reloads. Cancel confirm does nothing. Success clears draft. Announce progress/status, restore check trigger, replacement control or empty field as appropriate. |

## Acceptance criteria

- Parity 93,94: four unique cards incl. zero/one/both/unreadable keys; setup-only excluded from count; filter without ghost partners; deep links kept; grid 27rem, 1/2/3 at 54/81rem. Leave `codexSignInLabels` (C6a).
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.
- Template changes keep visible names, text status and focus behavior per design-spec.md §13; the coordinator runs typecheck-templates and the Electron visual review.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-usage.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-usage.ts libs/frontend/chat/src/lib/settings/providers/connection-usage.spec.ts
```
- Coordinator (from G8a, G-W9): G8a added an opt-in `{ includePairs: true }` third argument to `settingsProviderConnections` (provider-connection-options.ts) and `orderConnectionsByPair(list, activeId)` in connection-pairs.ts. This batch must (1) pass `{ includePairs: true }` in `providers-settings.component.ts` so both cards of a pair always render (design §4.1 rule 4); (2) rewrite the spec case "leaves the Claude card off the page when accounts are unavailable" in `providers-settings.component.spec.ts` to the §4.1 rule; (3) replace the active-only sort with `orderConnectionsByPair(list, this.activeId())`; (4) exclude setup-only cards from the "N configured" count. Read report-G8a.md.
- Coordinator (from G8b, G-W10; D-45): G8b added `resolveGeminiApiCardState` and `siblingKeyHint` (provider-connection-card.state.ts) and `runtimeInstalled` / `nativeUnavailable` on `ProvidersConnection`. Map the connection to the resolver input exactly: `hostSupported = !nativeUnavailable`; `keyStatus` = `unreadable` if `keyUnreadable`, else `saved` if `hasKey`, else `missing`, and `unavailable` when `connections().status === 'error'` (G11, the `gemini-api` card still renders); `runtimeInstalled = runtimeInstalled === true`; `usedByCount = null` until Used By is complete; `protocolUnsupported = check?.reason === 'method-unsupported'` (the coordinator adds this reason, D-45). Read report-G8b.md.
- Coordinator (from G8b): add the effective Setup pin to the `usedBy` list given to `siblingKeyHint` (design §8.1); `connectionUsage()` has no Setup role. On a host without an `antigravity` row both Gemini entries now appear; `{ includePairs: true }` (G8a note) makes them render as a pair.
- Coordinator (D-45a done at G-W10 integration): the host records `reason: 'method-unsupported'` (ACP `protocol-unsupported`) and `'timeout'` (`handshake-timeout`) for `gemini-api`; `resolveGeminiApiCardState` reads `lastCheck.reason === 'method-unsupported'` itself, so callers need not set `protocolUnsupported`. The overview copy map has the new reason.
- Coordinator (from G8d, G-W11): `CredentialsTabComponent` now emits `(openSiblingRequested)` with the literal target provider id (open that connection's Credentials tab) and takes `[showingSiblingHint]` (boolean, default false) to hide its pointer while the drawer shows the §8.2 sibling alert. Bind both where the credentials tab is rendered. G8d did not move the Codex key block; C-VIEW owns that. Read report-G8d.md.
- Coordinator (from G8c, G-W11): bind the new card API in `providers-settings.component.ts`: `[nativeState]="resolveGeminiApiCardState(...)"` for `gemini-api` (D-45 input mapping), `[siblingKeyHint]="siblingKeyHint(...)"` for `antigravity-cli`, `(siblingHintRequested)` opens the drawer of the emitted id on the Credentials tab. Card actions keep the existing outputs (`addKeyRequested`, `replaceKeyRequested`, `checkConnectionRequested`, `checkAgainRequested`, `retryRequested`, `keyRetryRequested`). Read report-G8c.md.
- Coordinator (D-48, G-W11): write set extended with `provider-connection-card.component.ts` + `.spec.ts` (G8c is complete and has no later owner). Finish the G8c open layout items: (a) plan :147 — under a 26rem card width the action cluster moves below the provenance line (container query; keep one inline action, visible names, accessible status text, non-colour cues); (b) design §4.2 — a blocked connection without `nativeState` (the partner card) shows the full-width "Main agent · Needs attention · {state label}" line in place of the old inline badge. Add spec cases for both.
- Coordinator (from G8e, D-51): also bind on `<ptah-connection-detail-drawer>` in `providers-settings.component.ts`: `[siblingKeyHint]` = the same value that the `antigravity-cli` card gets (include the Setup pin); `(openSiblingRequested)="openDrawer($event, 'credentials')"`. Keep focus return to the original opener when the drawer switches connection. For the `gemini-api` card `[nativeState]`, call `resolveGeminiApiCardState(geminiApiCardInput(...))` with `geminiApiCardInput()` from `connection-drawer/connection-kind.ts`, so the card and the drawer Overview agree. Read report-G8e.md.
