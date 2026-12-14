# Logic review — Claude route log (#1731)

**Verdict:** No behavioral defects.

Checked the uncommitted diff against `HEAD` for secret logging, the 1M beta gate, `hasApiCredential`, callers outside the diff, log timing inside `build()`, and the main-agent account note. Nothing in those checks is Blocking, Serious, Moderate, or Minor.

Skills: `.claude/commands/review-logic.md` was the review procedure. `ui-ux-designer` and `angular-frontend-patterns` are installed; this pass is behavioral, so they were not applied. None missing.

## (a) Secret values in the new log

`SdkQueryOptionsBuilder.build` logs one info line at `sdk-query-options-builder.ts:2041-2050`. The object is only what `describeClaudeRoute` returns (`claude-route-summary.ts:21-33`):

- `credential` is `api-key`, `auth-token`, or `none` (`credentialKind`, lines 15-18). The key and token strings are not copied.
- `endpoint` is `first-party` or `third-party`. `ANTHROPIC_BASE_URL` is not copied. The pre-existing third-party skip still logs `{ baseUrl }` at debug (`sdk-query-options-builder.ts:2569-2572`); this change does not promote that line or add the URL to the route line.
- `betas` is the beta id list or `[]`. `settingSources` is only `user` / `project` / `local`.
- A named route contributes `profileId` only. `ClaudeAccountNamedRoute` also carries `runId`, `routeFingerprint`, `canonicalConfigDir`, `authEpoch`, and `routeRevision` (`provider-account-admission.port.ts:40-49`). Those fields are not read. `claude-route-summary.spec.ts:25-36` locks `runId` out of the JSON.

`claudeConfigDir` is the config directory the child already receives (`resolveClaudeConfigDir`). It is part of the requested line, not an API key, auth token, or other `AuthEnv` value.

## (b) Beta gate and `hasApiCredential` versus HEAD

`git show HEAD:libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts` (credential predicate around the old lines 293-296, `buildBetas` around 2537-2559):

- HEAD `hasApiCredential` is `Boolean(ANTHROPIC_API_KEY?.trim() || ANTHROPIC_AUTH_TOKEN?.trim())`. The new function (`sdk-query-options-builder.ts:298-299`) is `credentialKind(authEnv) !== 'none'`, which is true for the same non-blank key or token, including a blank key with a real token. Whitespace-only still counts as absent. `AuthEnv` types both fields as `string | undefined` (`auth-env.types.ts:7-9`), so `trim` cannot newly throw.
- HEAD `buildBetas` returns the 1M beta only when `isFirstPartyAnthropicBaseUrl` is true and `hasApiCredential` is true; otherwise `undefined`. The new method (`sdk-query-options-builder.ts:2562-2587`) uses those same two checks in the same order. `options.betas` is that inner `betas` value (`sdk-query-options-builder.ts:2257`), still `undefined` when the gate skips and still `['context-1m-2025-08-07']` when it sends. Skip lines stay at debug. An empty base URL is still first-party because `isFirstPartyAnthropicBaseUrl` (`auto-compact-control.ts:215-219`) treats a missing URL as first-party, unchanged.

When both credentials are set, the log label is `api-key`. The boolean gate is still true, so the beta decision does not change.

## (c) Callers outside the diff

- `hasApiCredential`: defined and used in `sdk-query-options-builder.ts` (`authEnvProviderId` at line 324, `buildBetas` at line 2576) and `explicitOneShotProviderId` in `sdk-query-runner.service.ts:175`. No other production caller. The boolean is unchanged, so those callers do not change.
- `buildBetas` is private. The only call is the one destructure at `sdk-query-options-builder.ts:2040`.
- `credentialKind` and `describeClaudeRoute` are new. Production use is the builder import (`sdk-query-options-builder.ts:148-152`) plus their own spec. They are not on the agent-sdk helper barrel.

## (d) Log timing inside `build()`

- `claudeConfigDir` is fixed at `sdk-query-options-builder.ts:1566-1568` from the named launch env or `[effectiveAuthEnv, process.env]`. Nothing assigns it again.
- `settingSources` is fixed at lines 1926-1930 (named launch sources, or the same `includesUserSettingSource` split as before). The same array is passed to the skill and CLAUDE.md helpers and then to `options.settingSources` at line 2130. No helper in this change mutates it. The log at line 2046 is after that assignment and before the return.
- `buildBetas` runs once. Its result is both the log input and `options.betas`. There is no second route line on that path.
- `describeClaudeRoute` only reads strings and a profile id. It does not throw for a normal `AuthEnv`, and it does not replace the existing `logger.info` / `logger.debug` calls that already sit on this path. A logger failure would surface the same way those calls already can; this payload adds no new throw.

## (e) Account note

`accountNote` (`main-agent-reassign-popover.component.ts:336-342`) is the complement of the account field: a visible Claude account model, a drafted provider that is not `claudeCliDraft`, and that provider present in the loaded connection list. The template renders it outside `@if (accountField())` (`main-agent-reassign-popover.component.html:208-216`), so the field and the note cannot show together (`claudeCliDraft` is required for the field at lines 330-333 and forbidden for the note).

- Connections not loaded: `connections().data ?? []` makes `some` false, so the note stays hidden. The provider list is built only from that same array (`main-agent-options.ts:73-78`), so there is no selectable row yet either. Waiting avoids labeling the Claude CLI route before its auth mode is known. The component comment at line 335 states that.
- Non-Electron: `accounts` and `ambient` are null when `VSCodeService.isElectron` is false (lines 171-178). `accountModel` is then null (lines 321-328), `visible` is false, and the note does not render.
- Provider-session ids (`antigravity-cli`, `copilot-cli`, `grok-cli`, `kimi-cli`, `opencode-cli`) use auth mode `cli`, so `connectionKind` is `claude-cli`, but `claudeCliDraft` also requires `!isProviderSessionProviderId` (lines 315-318). They do not get the Claude account field. If a Claude account model is visible, the note does show. That matches “not the Claude CLI route.” The Claude CLI id is not in that session-id list, so the real CLI route still shows the field and hides the note.
- Stored named selection with a non-CLI draft: `accountSelectorModel` sets `visible` when the stored selection is not ambient, including signed-out and removed (`account-presentation.ts:266`). `accountModel` does not depend on the draft provider, so the note shows for that draft once the connection row is loaded, and the selector stays hidden. An ambient selection with no signed-in account keeps `visible` false, so the note stays hidden.

## Findings

None.
