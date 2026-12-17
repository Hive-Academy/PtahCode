# Context

## Source

Finding F1 from the credential test report
(`.ptah/specs/TASK_2026_2475_6884/credential-test-report.md`, worktree
`chore-credential-test-main-8cc17e530c38`, read-only reference).

## Problem

A Ptah CLI instance on provider `anthropic-api` showed an empty model popover with
"Couldn't load models from Claude (API): add an API key..." even though the instance's own key
was saved and its connection test passed.

`cli-model-effort-popover.component.ts` renders `<ptah-provider-model-picker [fixedProvider]="cell.providerId">`
for an instance row's model field. `ProviderModelPickerComponent` injects exactly one token,
`PROVIDER_MODELS_LOADER`, and calls `provider:listModels { providerId }` — the provider-wide key
slot, which a Ptah CLI instance never writes. The instance's own key lives in the `ptahCli.<id>`
slot, read by `ptahCli:listModels { id }` through `CliInstanceModelsLoader`
(`libs/frontend/chat/src/lib/settings/providers/cli-instance-models-loader.service.ts`), already
used correctly by `CliTierMappingModalComponent`.

## Decisions

1. **Keep `ProviderModelPickerComponent` as the UI for an instance row's model field** (evidence:
   an existing test, `'uses the searchable picker fixed to the instance provider'`, asserts
   `picker.fixedProvider()` still equals the instance's `providerId` for display — the provider
   badge/name must stay correct, only the model SOURCE needs to change).
2. **Override `PROVIDER_MODELS_LOADER` at the `CliModelEffortPopoverComponent` level**, scoped to
   this popover's own row, using the component self-injection idiom already present in this
   codebase (`chat-transcript.component.ts:245`, `inject(ChatTranscriptComponent).display.hostSources`).
   The alternative — building a bespoke `ProviderModelSearchFieldComponent`-based UI for the
   instance row, as `CliTierMappingModalComponent` does — was rejected: it would duplicate the
   picker's provider badge, retry row, tool-use summary and manual-entry UI for no behavioral gain,
   and the existing test asserting the picker's fixed-provider display would need to be rewritten.
3. **Depth: Minimal** (BUGFIX, root cause and fix location already given by the credential-test
   finding, 1 source file + its spec touched). Flow: implement directly, verify, independent
   code-logic review (cross-family, `codex`), commit, push, PR.
4. **No Electron visual check.** The template/HTML/CSS did not change — only the component's
   decorator `providers:` array and a new module-level loader-adapter function. The changed
   rendered states (error text vs. populated model list) are already exercised at the DOM level
   by the two new jest tests (`[data-testid="provider-model-picker-error"]`, the nested
   `ProviderModelSearchFieldComponent`'s `options()`). CLAUDE.md's mandatory visual check applies
   to template/style/rendering changes; this fix has none.

## Verification run (worktree)

- `npm run verify -- --related -p @ptah-extension/chat`: 1 task succeeded (259 tests, 0 failed;
  then 1 task, 1 succeeded again after the test-strength fix below).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/chat`: 2 tasks succeeded.
- Independent code-logic review: `codex` CLI lane (cross-family; I wrote the fix myself as the
  orchestrating session), agent `79a8aab3-ce84-482d-8d34-b54fde5f8210`. Verdict: "The key-slot
  fix is correct." DI self-injection sound, gating correct (only an instance row's model field
  ever renders `ProviderModelPickerComponent` in this component), type mapping correct, no
  regression for system CLI rows.
  - **Moderate** (`provider-model-picker.component.ts:714-721`, `toolUseSummary`): counts
    `supportsToolUse` over every loaded model without excluding `toolUseUnknown`, so an instance
    catalogue (support always unknown) shows a misleading "N models · 0 support tool use".
    Pre-existing in the shared `libs/frontend/ui` component, not introduced by this fix's logic,
    and not lane-breaking or data-losing — deferred as `TASK_2026_2477_33e5` rather than widening
    this bugfix's diff into a shared component (rule: "Moderate is fixed only if it can break a
    lane config or lose data; otherwise it becomes a named later task").
  - **Minor** (spec, fixed in this round): the first successful-load test used the same id for
    the selected model and the only catalogue entry, so the picker's own "preserve saved id"
    behavior could satisfy the assertion even if the adapter discarded every model. Fixed by
    returning two models with no model pre-selected, asserting both ids flow through.
