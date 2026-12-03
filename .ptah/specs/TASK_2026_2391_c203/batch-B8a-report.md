# Batch B8a report - memory-curator ownership registrar and availability gate

Worktree: `C:/projects/PtahCode/.claude-worktrees/bots-phase-2a` (branch `feat/bots-phase-2a`).

## Files

- CREATED `libs/backend/memory-curator/src/lib/di/register-memory-ownership.ts`
- MODIFIED `libs/backend/memory-curator/src/lib/di/register.ts` (gate first, ownership call, gate completed last)
- MODIFIED `libs/backend/memory-curator/src/lib/di/register.spec.ts` (7 new tests; `buildContainer(prepare?)` hook)
- MODIFIED `libs/backend/memory-curator/src/index.ts` (barrel exports below)

## Exported API (from `@ptah-extension/memory-curator`)

```ts
export function registerMemoryOwnershipServices(container: DependencyContainer): void;
export function isMemoryOwnershipComplete(container: DependencyContainer): boolean; // gate registered (recursive) && registrationComplete === true
export function registerUnavailableMemoryOwnership(container: DependencyContainer): void;
export const UnavailableBotMemoryAdmission: IBotMemoryAdmission;   // admit() throws MEMORY_UNAVAILABLE
export const UnavailableMemoryOwnerResolver: IMemoryOwnerResolver; // resolveForSession() throws MEMORY_UNAVAILABLE
export { MemoryOwnerLiveness, SqliteBotSessionProvenance, MemoryOwnerResolver, BotMemoryAccess,
  BotMemoryAdmission, MemoryBotRetentionParticipant, UnavailableMemoryRetentionParticipant };
export type { MemoryOwnershipGate }; // { registrationComplete: boolean }
```

`NullBotMemoryAccess` already exists in `@ptah-extension/memory-contracts` (frozen object; valid access ->
`MEMORY_UNAVAILABLE`, invalid -> `OWNER_CONTEXT_MISSING`); it is reused, not duplicated or re-exported.

## Token -> implementation map

`registerMemoryOwnershipServices` (all `Lifecycle.Singleton`, `useClass`):

| Token | Class |
| --- | --- |
| `MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS` (`PtahMemoryOwnerLiveness`) | `MemoryOwnerLiveness` (full instance) |
| `MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION` (`PtahBotSessionAssociation`) | `SqliteBotSessionProvenance` |
| `MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION` (`PtahBotMemoryAdmission`) | `BotMemoryAdmission` |
| `MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS` (`PtahBotMemoryAccess`) | `BotMemoryAccess` (writer = singleton `PLATFORM_TOKENS.MEMORY_WRITER` `MemoryWriterAdapter`) |
| `MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER` (`PtahMemoryOwnerResolver`) | `MemoryOwnerResolver` |
| `BOTS_TOKENS.RETENTION_PARTICIPANT` (`PtahBotRetentionParticipant`, multi; `resolveAll`) | `MemoryBotRetentionParticipant` |

`registerMemoryCuratorServices`: first statement `registerInstance(MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE, gate)` with
`gate = { registrationComplete: false }`; `registerMemoryOwnershipServices(container)` after all other bindings;
last statement `gate.registrationComplete = true`.

`registerUnavailableMemoryOwnership` (registered over existing bindings; last registration wins):

| Token | Value |
| --- | --- |
| `BOT_MEMORY_ACCESS` | `useValue: NullBotMemoryAccess` |
| `BOT_MEMORY_ADMISSION` | `useValue: UnavailableBotMemoryAdmission` |
| `MEMORY_OWNER_RESOLVER` | `useValue: UnavailableMemoryOwnerResolver` |
| `BOTS_TOKENS.RETENTION_PARTICIPANT` | `useClass: UnavailableMemoryRetentionParticipant` (Singleton; appended) |

## Decisions

- **Unavailable fallback covers four tokens, not liveness/association.** Options: also override
  `MEMORY_OWNER_LIVENESS` and `BOT_SESSION_ASSOCIATION` with refusing stubs, or leave them. Evidence: the brief lists
  four; a real liveness bound before a failure already refuses via the incomplete gate; `MemoryStore` and
  `ObservationQueueStore` inject liveness/association `isOptional`, so absence already fails closed, and a throwing
  `isLive` stub could change ordinary-path behaviour there. Reversible.
- `UnavailableBotMemoryAdmission`/`UnavailableMemoryOwnerResolver` are frozen objects in
  `register-memory-ownership.ts` (same style as memory-contracts null implementations).
- The gate is completed after the final `logger.info`, so it is literally the last statement.

## For B8b (hosts)

- CLI: after the catch in `register-thoth-libraries.ts`, call `registerUnavailableMemoryOwnership(container)` when
  `!isMemoryOwnershipComplete(container)`; import both from `@ptah-extension/memory-curator`.
- Other specs that call `registerMemoryCuratorServices` (not run here, outside memory-curator):
  `libs/backend/cli-engine/src/lib/thoth/register-thoth-libraries.spec.ts`,
  `apps/ptah-electron/src/integration/wizard-seed.integration.spec.ts`. Owner classes resolve lazily, so they
  need `PERSISTENCE_TOKENS.BOT_REPOSITORY` only when resolved.
- `expected-resolvable.ts`: add the six owner tokens above.

## Verification (worktree root; logs `.ptah/tmp/b8a-*.log`)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/di/register.spec.ts`: 12 passed, 12 total (5 existing + 7 new).
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: exit 0, no output. `tsconfig.spec.json`: exit 0, no output.
- `npx eslint` on the four touched files: exit 0, no findings.

## Deviations

- None from plan section 4, except the four-token fallback decision above.
