# C3a · TASK_2026_2443_4054 · GitHub #1732

Implemented the shared contract, RPC exposure, baseline and command schemas. The coordinator confirmed the brief has no appended overrides, approved the baseline additions per plan row 213 and assigned runtime registration to C3c. No CLI skill required. No commits or pushes.

## Changed files

- `libs/shared/src/lib/types/rpc/rpc-auth.types.ts`
- `libs/shared/src/lib/types/rpc.types.ts`
- `libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.schema.ts`

The baseline was updated by hand in sorted order to preserve the existing file format. Its diff stat shows two additions only. The host-source contract suite passed.

## Wire contract and handoff

- Both status and connection check responses can carry `codexHome`, structurally matching C2a CodexHomeSnapshot. Pass its numeric revision as expectedRevision. A caller cannot supply a home path, ownership, or consumers to a Codex command.
- Shared save and delete parameters keep optional consent fields. Only physical codex dispatches to strict variants. Antigravity and OpenRouter retain the original parsed shape even with malformed extra consent. Codex save takes a trimmed nonblank key, expectedRevision and either store-only without confirmation or store-and-activate with A/F/H. Blank-as-delete is refused. Codex delete requires expectedRevision and C/D/I, with no save intent.
- auth:activateSavedCodexKey uses AuthActivateSavedCodexKeySchema with expectedRevision and A/F/H. auth:setCodexActiveAccountConsent uses AuthSetCodexActiveAccountConsentSchema with expectedRevision, use true and E, or use false without confirmation. Neither takes a credential. CodexLoginParamsSchema requires expectedRevision and accepts optional B, mode and restart.
- CodexCommandResult carries success, codexHome, storage, activation, logout and optional fixed reason. Shared key results expose these additional fields optionally. Keep success true for committed storage even on activation/logout failure. Login responses can include reason and codexHome.
- C3c must register both methods, publish fresh safe facts and map absent or wrong consent and stale revisions to confirmation-required with no mutation, including schema failures on the Codex branch. Existing invalid-params handling alone does not do this. Enforce the home-specific variant inside the serialized host flow, fence with duringCodexTransition and use C3b loginWithApiKey only with the host-read saved slot. C2a invalidates ownership on delete, so coordinate the owned logout sequencing before relying on a later logout transition.
- Existing frontend codex-sign-in.service.ts sends mode and restart only. Update it and legacy login and key handler fixtures in their owning batches. The new strict schemas reject old revisionless Codex commands. No out-of-scope registration, handler, frontend or fixture edits. No live login or storage operations. Tests use sentinels and check sanitized validation errors. Host logs, telemetry and actual mutation counts need handler coverage.

## Focused checks

All commands below exited 0, run sequentially.

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts` — 1 suite, 57/57 tests, 0 snapshots.
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/host-source-registry.contract.spec.ts` — 1 suite, 5/5 tests, 0 snapshots.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — no diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — no diagnostics.
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — no diagnostics.
- `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` — no diagnostics.
- `npx eslint libs/shared/src/lib/types/rpc/rpc-auth.types.ts libs/shared/src/lib/types/rpc.types.ts libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.schema.ts` — 0 errors, 3 warnings in rpc.types.ts. Two unused SkillSynthesisEnhanceNow imports at lines 747–748 and max-lines at line 774 (3878 counted lines, limit 700).

Both Jest runs emitted Node's ES module warning for jest.config.ts. Supplemental ptah_get_diagnostics exceeded 1024 MB for all six files together. Retrying by project returned zero errors and warnings for shared and the same memory limit for rpc-handlers. Both direct rpc-handlers TypeScript checks completed successfully.
