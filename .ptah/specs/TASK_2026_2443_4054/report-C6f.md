# C6f · TASK_2026_2443_4054 · GitHub #1732

## Delivered

- The enabled, installed Codex system lane follows the confirmed account kind once, including a known API account that needs repair. Literal consumers stay assigned. Missing, busy, stale, unknown and signed-out evidence leaves attribution incomplete. The drawer offers Retry after incomplete reads settle.
- Both card and drawer use the sibling hint selection rules. The system lane alone cannot trigger O1. The hint opens Credentials without changing the assignment. Activate and C7 Retry refresh the home before opening Credentials. Save opens Credentials without importing a key or granting E. C10 refreshes without login. Confirmation and dispatch remain in C6d.
- The page reads C6d’s AuthStateService.codexCommandOutcome for C7. The resolver matches the revision. A later successful outcome replaces failure evidence. No confirmedAt is supplied because the host does not persist the E consent time. The fallback is “Confirmed”.
- The settings setup service discards the check reply. For codex-api only, the card and drawer use the typed auth:checkConnection RPC directly and retain its reply revision. Persisted lastCheck, stale responses and missing proof cannot establish C5. Home reconciliation refreshes settings, including route, models, roles and plan limits. Tests cover sentinel suppression in rendered text and console errors and warnings.
- The dashboard uses the D-69 shared name with the §7 billing suffix, “Codex (API) · API key · pay-as-you-go”. It retains “Codex home total, all keys. Not split by key.” Selection tests exercise real grouping with duplicate and same-home records in both directions.
- The coordinator added the ChatGPT sign-in block and spec in message 0f95d6e1-1b0c-4429-93a4-6dab6e33c0ba. Confirmation B now uses the same home-based attribution. No edits to C6d’s files.

## Files

- `libs/frontend/chat/src/lib/settings/providers/connection-usage.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-usage.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
- `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
- `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts`

## Focused verification

| Check | Final result |
| --- | --- |
| Chat Jest | Exit 0, 3 suites, 167/167 passed |
| Dashboard Jest | Exit 0, 1 suite, 38/38 passed |
| Chat and dashboard library TypeScript | Both exit 0 |
| Chat spec TypeScript | Exit 2, 395 errors in 76 other files, including resize-handle.component.spec.ts TS2352 and pairing-code.ts TS2737 |
| Dashboard spec TypeScript | Exit 2, 12 errors in 5 other files. skill-selection-card TS2322, usage-dashboard TS2531, thoth-status TS2739, shared capability-id-codec and attention-identity TS2737 |
| ESLint | Exit 0, zero errors, one max-lines warning in providers-settings.component.ts at 721 (1832 lines, limit 700) |
| Ptah diagnostics | No errors in requested files. Sibling errors reported. Final spec compiler outputs also contained zero errors in the eight files. |

```bash
npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts
npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.spec.json
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-usage.spec.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/settings/providers/connection-usage.ts libs/frontend/chat/src/lib/settings/providers/connection-usage.spec.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts
```

## Coordinator follow-up

- Template type checking, Electron visual review and D-59 build budget remain coordinator checks. No browser session was active. Angular TestBed covered the rendered card actions, drawer and sign-in prompt. No build or server was started.
- Both spec projects still fail outside this write set. The scope excludes those repairs.
- All three skills were available in .claude/skills (angular-developer, angular-frontend-patterns, ui-ux-designer). No commit, push, Nx or verify wrapper.

