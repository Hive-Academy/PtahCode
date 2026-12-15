# Issue #1730 · Codex sign-in labels

Implemented all three display changes. All 467 focused tests passed across nine suites. Both library type-checks passed. Spec type-checks failed outside the changed files.

## Decisions and scope

- Read the existing codex row from auth:getApiKeyStatus. A saved key yields API key. A false or missing row yields ChatGPT sign-in, matching the drawer. An unreadable key leaves signInMode absent and preserves OAuth.
- The optional field exists only on the renderer's derived connection metadata. No settings, persisted data, RPC shapes, provider ids, activation, readiness, wizard logic or auth flags changed.
- The shared codexSignInLabels helper owns both labels and documents the #1732 and #1758 transition. The settings template passes its results through the existing card badge and source inputs. This keeps the generic card state functions intact. The picker and inherited consumer summaries use the same helper.
- The CLI modal excludes OpenAI Codex. Connection usage lists consumers without modality. Neither needed changes. Design and e2e fixtures remain unchanged.
- Added a shared connection refresh after key storage or removal because the drawer otherwise updates only its own status. This includes successful storage followed by a failed Codex switch.
- Completed the existing main-agent route test fixture with authMethodIsUnset set to false after type-checking exposed the missing field.
- Applied angular-developer, angular-frontend-patterns and ui-ux-designer. This copy correction uses the existing UI and supplied labels.

## Files changed

- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts`
- `libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- `libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts`
- `libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
- `libs/frontend/core/src/lib/services/providers-settings.types.ts`
- `libs/frontend/chat/src/lib/settings/providers/codex-sign-in-mode.ts`

## Focused checks

Logs are under `.ptah/tmp/` with the names below. Commands ran sequentially.

### core-jest.log

Passed 146/146, one suite.

```sh
npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts
```

### core-lib.log

Passed, zero errors.

```sh
npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
```

### core-spec.log

Failed with 117 diagnostics, including auth-state mocks and the shared BigInt target.

```sh
npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json
```

### chat-jest.log

Passed 321/321, eight suites.

```sh
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-usage.spec.ts
```

### chat-lib.log

Passed, zero errors.

```sh
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
```

### chat-spec.log

Failed with 396 diagnostics including the existing main-agent fixture.

```sh
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
```

### lint.log

Passed with zero errors and three max-lines warnings.

```sh
npx eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.ts libs/frontend/core/src/lib/services/providers-settings.types.ts libs/frontend/chat/src/lib/settings/providers/codex-sign-in-mode.ts
```

### chat-spec-final.log

Failed with 395 diagnostics after fixing the fixture, including resize-handle and provider-consumer-rows.eligibility specs.

```sh
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
```

### picker-final.log

Passed 17/17 on rerun after the fixture fix.

```sh
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts
```

### lint-final.log

Passed with zero errors and three max-lines warnings.

```sh
npx eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.ts libs/frontend/core/src/lib/services/providers-settings.types.ts libs/frontend/chat/src/lib/settings/providers/codex-sign-in-mode.ts
```

The final spec logs contain no diagnostics in changed files. ESLint skipped the module-boundaries rule because there was no cached project graph. The warnings concern file length in the assignments component, settings component and state service.

## Not run

No workspace checks, Nx, verify wrapper, template compiler, build, serve, e2e, live Electron or browser preview, or CI. Rendered card text was checked in Angular component tests. Visual layout remains unverified. No commit or push.
