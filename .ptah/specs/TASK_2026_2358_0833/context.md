# Fix five Setup first-run bugs before v2.0.0 release

Parent session: "setup first-run issues" (child of session 1f17c3a0-b365-4b54-a3c1-3a7254222817).
Worktree: `D:\projects\PtahCode\.claude-worktrees\fix-setup-first-run-8caeb254be37`, branch `fix/setup-first-run`.

## Issues
- #1546 Setup blocks analysis on a fresh Claude Code profile ("no model selected for anthropic"); Background models picker for "Active provider" loads OpenRouter instead of the active provider.
- #1547 Setup → New project: Continue returns to overview with no session/roadmap/error.
- #1544 Setup / Analyze disabled when Codex is main connection ("unsupported for Setup").
- #1548 AI team builder: "Continue without skills" does nothing.
- #1549 Setup skill review: AI judge always falls back to registry order.

## Root cause found for #1546 (confirmed by code reading)

`libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts`:
- `resolveUnsetSetup` (~line 197) must turn the saved tier alias (`sonnet`/`opus`/`haiku`/`default`)
  into a **concrete** model id via `providerModels.getModelTiers` / `resolveEffectiveTiers`
  (`ProviderModelsService` in `libs/backend/auth-providers/src/lib/provider-models.service.ts`).
- For direct Anthropic, `catalogueProviderId = ANTHROPIC_DIRECT_PROVIDER_ID` ('anthropic'). But
  `'anthropic'` is a **virtual** id, deliberately NOT in the `ANTHROPIC_PROVIDERS` registry
  (`libs/shared/src/lib/providers/provider-registry.ts:293`). So:
  - `getPtahCliLaneProvider('anthropic')?.defaultTiers` is always `undefined` (no registry entry).
  - There is also no live catalogue for direct Anthropic (`getCachedModelIds('anthropic')` is
    always `null` — direct Claude CLI/API auth has no `/v1/models`-style fetch), so
    `getLiveDerivedTiers('anthropic')` is `{}`.
  - Net effect: `resolveEffectiveTiers` can NEVER produce a concrete id for `'anthropic'`, so
    `concreteModel` stays `undefined` and the resolver always returns `cause: 'model-missing'`.
- Contrast with the **chat** path, `libs/backend/auth-providers/src/lib/auth/model-resolver.ts`
  (`ModelResolver.resolve`, line ~79): for `isDirectAnthropic(env)` it returns the bare tier alias
  (`'sonnet'`) **unresolved** — the underlying Claude Agent SDK/CLI resolves the alias itself. This
  is why chat works with "Sonnet" out of the box but Setup does not: Setup requires a concrete id
  that nothing in Ptah's own code can produce for direct Anthropic.
- `buildSetupProfile` (`workspace-provider-profile-resolver.ts:560`) and `resolveSetSetup`
  (`workspace-llm-resolver.ts:408`) both also reject a bare tier alias via `isConcreteModelId`
  (`workspace-provider-profile-resolver.ts:109`), so even picking "sonnet" explicitly through Setup
  fails the same way ("model-stale"). Only a literal dated id (`claude-sonnet-5-5`) gets through,
  matching the issue's workaround.

### Fix direction (not yet implemented)
Direct Anthropic (`authMethod === 'claudeCli' || 'apiKey'`, or disambiguated
`ANTHROPIC_DIRECT_PROVIDER_ID`) should accept the bare tier alias as a valid Setup model, the same
way chat does, instead of demanding a concrete id nothing can supply:
- `resolveUnsetSetup`: when `catalogueProviderId === ANTHROPIC_DIRECT_PROVIDER_ID` and no concrete
  id resolves, use the tier alias itself (the saved alias, or `'sonnet'` default) as `concreteModel`
  rather than returning `model-missing`.
- `resolveSetSetup` / `buildSetupProfile`: do not reject a bare tier alias via `isConcreteModelId`
  when the target is direct Anthropic — accept `default`/`opus`/`sonnet`/`haiku` there (mirror
  `isDirectAnthropic` branch in `model-resolver.ts`).
- Keep `isConcreteModelId`'s behavior unchanged for every OTHER provider (third-party catalogues
  still need a real id) — only direct Anthropic gets the alias exception.

## Second half of #1546: Background models picker for "Active provider"

`libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts` line
~272: `[inheritedProvider]="row.id === 'setup' ? null : inheritedProvider()"` — the Setup row is
deliberately given `null` instead of the real active-provider identity (added in commit
`ab746c4501`, together with `richSelect=true`). In
`libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts`,
`catalogueId()` (line ~877) treats `inheritedProvider() !== undefined` as "has route context", and
`null !== undefined` is `true`, so it takes the "only use my own provider" branch — but
`displayProviderId()` has no id to fall back to (`fallbackProviderId() || _provider() || null?.id || ''`
is `''`), so `catalogueId()` returns `null` and `loadModels(null)` exits immediately: **no catalogue
is ever fetched for Setup's "Active provider" option.** (Older builds the issue was filed against
may have instead passed through to a stale default — needs reproducing live, but either way the
Setup "Active provider" option is broken today.)

### Fix direction (not yet implemented)
Setup needs its OWN real active-provider identity (whatever `resolveSetup`/`wizard:get-setup-model`
resolves to for the "workspace" source, i.e. the same provider chat's main agent uses when Setup
has no override), not a hardcoded `null`. Likely: compute a `setupInheritedProvider` similar to
`inheritedProvider` but sourced from the Setup RPC's resolved/effective provider
(`setupState()?.kind === 'unset' ? state.effective.provider : ...`), and pass that into
`[inheritedProvider]` for the Setup row instead of `null`. Verify against
`provider-consumer-assignments.component.spec.ts` and `analyze-workspace.page.spec.ts` fixtures.

## #1544 Codex unsupported for Setup

`resolveUnsetSetup`/`resolveSetSetup` return `cause: 'provider-unsupported'` for
`openai-codex`/provider-session ids (`workspace-llm-resolver.ts:216-225`, `:345-353`). The frontend
message (`analyze-workspace.page.ts:149`, `analyze-skills.page.ts:149`, `provider-consumer-rows.ts`)
renders "uses OpenAI Codex, which is unsupported for Setup" with action `'choose-provider'`. Check
whether `'choose-provider'` actually opens a usable picker that lets the user pick a DIFFERENT
supported Setup model (Claude direct / another Anthropic-compatible provider) without leaving them
stuck — issue #1544 wants either real Codex support (out of scope — Setup needs an
Anthropic-Messages-shaped SDK call Codex's native runtime cannot serve) or a working escape hatch.
Confirm the "choose a provider" action actually reaches the Background models → Setup picker (same
component as above) and that picker now works once the picker fix above lands.

## #1547 New project intake silent failure

Likely in `libs/frontend/onboarding/src/lib/launcher/harness-chat-launcher.service.ts` — not
touched by PR #1533 or #1539 per the issue. Two things to fix regardless of root cause:
1. Reproduce why Continue does nothing — check whether it depends on the same Setup/workspace
   model resolution (the intake's "Advanced · provider and model" defaults) failing silently.
2. Regardless of the specific cause, the launcher must surface a visible error when it cannot
   proceed (toast / inline message), never a silent return to the overview with no sessions and no
   explanation.

## #1548 Continue without skills (team builder)

Check against `TeamBuilderRunCoordinator` from PR #1533 (merged). Per the issue, #1533's own live
verification covered only "Install 1 skill and continue", not "Continue without skills" — so this
path may be an untested gap in the same coordinator, not a separate bug. Look at
`team-builder-start.page.ts` and `TeamBuilderRunCoordinator`.

## #1549 Skill-review judge always falls back

Per the issue, likely area `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts`
(`wizard:recommend-analysis-skills`). PR #1533's live verification saw the same "Normal stage:
invalid output" with Haiku and filed it as "Known, not in scope" — so this is a real, confirmed,
pre-existing defect, not flaky. "Decision stage not configured" + "Normal stage invalid output"
suggests the judge's structured-output parsing/validation rejects a real model response. Find the
judge call and its output schema/parser.

## Boundaries (do not touch / ask parent first)
MCP (gateway/marketplace), scheduled jobs/cron, lane runtime failover, provider connection status
(#1543), chat file links (#1524). Do not touch
`.github/workflows/publish-electron.yml`, `apps/ptah-electron/electron-builder.yml`,
`apps/ptah-electron/package.json` version.

**Migrations (rule change from the parent session, overrides the earlier "use 0081+" guidance):**
Before creating any new SQLite migration, STOP and report to the parent session to ask for the
number. Do not pick a number yourself, even 0081+. Several sessions run at the same time, so
numbers can collide. None of the five issues in this task are expected to need a migration — if
one of them seems to, treat that as a sign to pause and ask first, not to add one unprompted.

## Verification (STRICT — see repo CLAUDE.md)
Inner loop only: `npm run verify -- --related -p <projects>` then
`npm run verify -- -t lint,typecheck -p <projects>`. Template changes additionally need
`npm run verify -- -t typecheck-templates -p ptah-extension-webview`. NEVER workspace-wide, build,
serve, e2e. CLI lanes run only `npx jest --runTestsByPath`, `npx tsc --noEmit`, `npx eslint` on
changed files — never `npm run verify` or `nx`. Write output to `.ptah/tmp/*.log` and filter it.

## Git workflow
Only the coordinator (this session) commits, pushes, and manages PRs. Implementation lanes/agents
report changes back; they do not push or open PRs. One PR per issue or grouped by shared files,
each PR body has "Closes #N" for every issue it fixes, plus `## Summary` and `## Test plan` with
real results. Independent review before first push. Do NOT merge — report to parent when CI is
green.
