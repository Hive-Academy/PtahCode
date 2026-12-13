# B11b · Codex usage attribution

## Changes

- `apps/ptah-electron/src/di/phase-2-libraries.ts:328–347` lists the registry's distinct physical homes. The shared resolver supplies each sessions directory's account reference from its fingerprint and profile ID. A failed lookup logs a warning without home or account details and skips that home for the pass. Existing startup and worker composition already forward these roots.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts:112–125,178–180` carries the root reference onto each replay contribution. Legacy calls default to `ambient`. Only that reference retains the original event key. Named and secondary ambient references prefix the thread and offset.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:191–193,247–257` reads the optional admitted `codexAccount.route.usageRef` for Codex and omits the field when absent or invalid.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.spec.ts:62,70–98` covers legacy callers, two ambient references and a named one at equal thread offsets. A second pass from each cursor emits no events and a full replay reproduces the same keys.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts:250–268` covers named and both ambient forms plus absent, incomplete, empty and oversized references.

## Integration boundaries

B8a still needs to supply the admitted route on lane info. Until then the optional field preserves legacy behavior. CLI root registration belongs to B12. The reader test checks emitted events and cursor replay. It does not start either host or run an end-to-end ledger import.

## Focused checks

Each command used the shared verification lock.

- Runtime Jest passed both suites and all 50 tests.
- Registry and resolver Jest passed both suites and all 36 tests, including physical alias handling, persistent legacy ownership and live/import ordering on one ledger.
- Electron Jest passed all three suites and 21 tests covering composition, startup and worker forwarding. Total across seven suites was 107 passing tests.
- All five TypeScript checks passed with exit 0.
- ESLint passed with zero errors. Two existing warnings remain for file length in `phase-2-libraries.ts` and the non-null assertion in `lane-completion-outcome.spec.ts:50`.

```sh
node scripts/verify.mjs --exec --task b11b-auth -- npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-usage-ref.resolver.spec.ts
node scripts/verify.mjs --exec --task b11b-electron -- npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/usage-reconciliation-composition.spec.ts apps/ptah-electron/src/activation/usage-import-start.spec.ts apps/ptah-electron/src/usage-import/usage-import-worker-composition.spec.ts
node scripts/verify.mjs --exec --task b11b-jest -- npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts
node scripts/verify.mjs --exec --task b11b-lib -- npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
node scripts/verify.mjs --exec --task b11b-spec -- npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
node scripts/verify.mjs --exec --task b11b-app -- npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
node scripts/verify.mjs --exec --task b11b-engine -- npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
node scripts/verify.mjs --exec --task b11b-engine-spec -- npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json
node scripts/verify.mjs --exec --task b11b-lint -- npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts apps/ptah-electron/src/di/phase-2-libraries.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts
```
