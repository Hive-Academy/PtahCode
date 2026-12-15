# C6a · TASK_2026_2443_4054 · #1732 and #1771 D4

Implemented the renderer changes. The chat spec project still fails type-checking outside the edited files.

## Write set

All source paths are relative to `libs/frontend/chat/src/lib/settings/providers/`.

- Deleted `codex-sign-in-mode.ts` after replacing the last imports.
- `providers-settings.component.ts` uses credentialLabels(id) directly for native names, badges and subtitles. Removed the mode binding and Gemini-only wrapper. The component source shrank. No bundle build was run.
- `main-agent-options.ts` and `provider-consumer-rows.ts` use pickerOption and usedBy from the shared credential labels, with connectionDisplayName for the Claude pair. Kept the optional connections argument for existing callers. No mode lookup.
- `connection-detail-drawer.component.ts` uses the shared name for the title, accessible name and initials. Native subtitle, authentication mode, overview credential and billing use §7 labels. ChatGPT account text is optional. API subtitles use stored, unreadable or absent key state. Generic OAuth copy replaces the old drawer wording. Antigravity now uses the CLI sign-in descriptor.
- `main-agent-options.spec.ts` removes the mode fixture and uses CONNECTION_DISPLAY_NAMES. Sentinel checks remain.

## Coordinator-approved test extension

- `provider-connection-card.state.spec.ts` removed only the retired helper import and describe block. C6b owns the additional state tests.
- `main-agent-section.component.spec.ts` and `provider-consumer-rows.spec.ts` exercise both Codex ids against the same reported OAuth modality.
- `providers-settings.component.spec.ts` checks names, badges and subtitles by id. The first six-suite run passed 330/331. One count test searched visible text for the raw id. Changed that selector to data-connection-id and the rerun passed 331/331.

## Verification

- Final Jest run exited 0. All 3,826 tests in seven suites passed, including consumer eligibility and the drawer.
- Chat library tsc exited 0. Chat spec tsc exited 2 with 395 diagnostics outside the changed files, including TS2352 in resize-handle.component.spec.ts and TS2737 in shared and worker-protocol. Ptah diagnostics independently reported no errors in the nine requested files and 392 sibling errors.
- ESLint exited 0 with zero errors and one max-lines warning in providers-settings.component.ts (1,765 counted lines, limit 700).
- Chat source search found no retired helper or connection mode reads. The unrelated wizard toggle and wizard wording remain untouched. No credentials, storage, dispatch or fallback logic changed.

```bash
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts
```

## Coordinator follow-up

- Run Angular template compilation and Electron visual review, including the CA initials and budget check. The lane did not run build, Nx or verify.
- Kept the literal §7 plan subtitle from core. No plan placeholder or plan detail field exists in that contract. The current view model has no confirmed active-unsaved or inactive Codex state. Later state integration must supply those distinctions without inferring activation from a stored key. Core mode derivation belongs to C6b.
- Used angular-frontend-patterns and ui-ux-designer. The requested angular-developer skill was absent from the workspace skill search.
