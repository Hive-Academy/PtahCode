# Brief B1 — shared helpers (libs/shared)

Read first: `lane-rules.md`, then `implementation-plan.md` sections 1, 2, 5, 8, 9.
Report path: `.ptah/specs/TASK_2026_2437_229f/report-B1.md`.

Write set: `libs/shared/**` only.

## Do

1. New file `libs/shared/src/lib/providers/claude-connection-ids.ts` (export from the shared barrel `libs/shared/src/index.ts`, the same way `provider-registry` exports are exported; also check `libs/shared/src/lib/providers/index.ts` if it exists):
   ```ts
   import { ANTHROPIC_DIRECT_PROVIDER_ID } from './provider-registry';
   export const CLAUDE_CLI_PROVIDER_ID = 'claude-cli' as const;
   /** connection id -> catalogue id (tier-settings keys, Claude model rules, quota owner prefix). NOT the live model-list cache key. A table, so a later change adds rows. */
   export const CATALOGUE_PROVIDER_IDS: Readonly<Record<string, string>> = { [CLAUDE_CLI_PROVIDER_ID]: ANTHROPIC_DIRECT_PROVIDER_ID };
   export function toCatalogueProviderId(id: string): string;           // table lookup, else id unchanged
   export function isClaudeConnectionProviderId(id: string): boolean;   // 'anthropic' | 'claude-cli'
   export function claudeConnectionProviderId(authMethod: 'apiKey' | 'claudeCli'): string; // apiKey -> 'anthropic'; claudeCli -> 'claude-cli'
   /** Both ids are direct Claude connection ids, or equal. Symmetric. Use only for stored-vs-active comparison (Claude SDK resume, persisted identity, tab/carry-over). */
   export function sameStoredProvider(stored: string, active: string): boolean;
   /** Returns `active` when sameStoredProvider(stored, active) and they differ, else `stored`. Apply to the PERSISTED side before a strict comparison. */
   export function reconcileStoredProviderId(stored: string, active: string): string;
   ```
   Beware circular imports: `provider-registry.ts` must not import the new file if the new file imports it; if needed define `CLAUDE_CLI_PROVIDER_ID` in `provider-registry.ts` next to `ANTHROPIC_DIRECT_PROVIDER_ID` and re-export from the new file.
2. Fix the doc comment of `ANTHROPIC_DIRECT_PROVIDER_ID` (`provider-registry.ts:293`): "Virtual provider id of the direct Anthropic API with a stored API key. The Claude CLI login is `claude-cli` (CLAUDE_CLI_PROVIDER_ID)."
3. `planOwnerProviderId` (`provider-registry.ts:656`): map `claude-cli` -> `anthropic` (quota owners of Claude accounts carry prefix `anthropic`; the owner prefix is NOT renamed). Keep other behavior. Update `provider-session-registry.spec.ts` expectations accordingly (add `claude-cli` -> `anthropic`).
4. `toBackgroundMatrixProviderId` (`background-role-matrix.ts:212`): reuse `isClaudeConnectionProviderId`; keep accepting the legacy spellings `apiKey` / `claudeCli` on the READ side; it still returns `'claude-cli'` for them (matrix key). Use `CLAUDE_CLI_PROVIDER_ID`.
5. Use `CLAUDE_CLI_PROVIDER_ID` in `claude-cli-provider-entry.ts` id, `ai-provider.types.ts` (union stays literal), `background-admission.ts:219`, `cli-setup-catalog.ts` where it names the provider id. Do NOT change auth-METHOD uses of `'claudeCli'` (`auth-strategy.types.ts`, `rpc-auth.types.ts`). Do NOT change `USAGE_PROVIDER_ALIASES` or `pricingProvider`.
6. Do NOT change `sessionRuntimeIdentityMismatch`'s signature. Add the helpers only; consumers call `reconcileStoredProviderId` on the persisted side.
7. Specs: new `claude-connection-ids.spec.ts` covering every helper (symmetry, unrelated ids unchanged, legacy spellings not treated as connection ids by `isClaudeConnectionProviderId`, `planOwnerProviderId`). Update the existing specs that a change breaks.

## Checks (lane-only)
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath <new spec> libs/shared/src/lib/providers/provider-session-registry.spec.ts libs/shared/src/lib/providers/background-role-matrix.spec.ts libs/shared/src/lib/providers/anthropic-api-lane-entry.spec.ts`
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` and `tsconfig.spec.json`
- `npx eslint <changed files>`
