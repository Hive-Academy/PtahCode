# G9b · TASK_2026_2443_4054 · GitHub #1732

Implemented the G9b consumer assignments and native CLI exclusions. No commit or push.

## Files changed

- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts` uses the shared credentialLabels picker text for saved, inherited and workspace assignments. The interim codexSignInLabels call remains for C6a. A failed curator pin cannot appear to use its sibling. Gemini API eligibility and deferred checks identify the key.
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts` labels connected and eligibility-only choices, retains blocked native route identities and keeps the existing admission, recovery and undo paths.
- `libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.ts` excludes all four native ids, including codex-api. Existing unsupported instances remain visible with an explanation. Key entry and submission are blocked for those providers.
- `libs/frontend/core/src/lib/services/providers-commit.service.ts` projects only the provider and model into the Setup RPC and labels its successful receipt by exact provider id.
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts` exercises credential identity, tools-off notices, blocked sibling pins and main switching with connectionUsage and siblingHintConsumers. Only main and Enhancement move. The curator, Setup pin and named agent stay put.
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts` covers native selection, Setup save and undo, blocked pins, Enhancement disclosures, generic CLI exclusions and sentinel absence in rendered messages, console calls and RPC arguments.

## Focused checks

| Command | Final result |
|---|---|
| `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts` | Exit 0, 2 suites, 77 passed |
| `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.spec.ts` | Exit 0, 1 suite, 27 passed |
| `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-commit.service.spec.ts` | Exit 0, 1 suite, 71 passed. Node emitted a module loading warning for the Jest config. |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | Exit 0 |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` | Exit 2, 395 TypeScript errors, matching the supplied baseline count. None in changed files. |
| `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` | Exit 0 |
| `npx eslint libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.ts libs/frontend/core/src/lib/services/providers-commit.service.ts` | Exit 0, 0 errors. One existing max-lines warning in provider-consumer-assignments.component.ts at 702 (1210 lines counted, limit 700). |

## Coordinator follow-up

- Reported the backend curator fallback risk to the parent. The coordinator recorded the sibling guard and tests separately in G4g / D-57. The UI preserves the existing unrelated-provider fallback in accordance with that decision.
- Renderer template verification and Electron visual review remain with the coordinator per the brief. No template files changed. These tests exercise the renderer with mocks and do not verify live credential dispatch.
- All three skills were available. No outstanding G9b contract decision.
