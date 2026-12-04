# Batch B3b part 5: bot memory admission

Worktree: `C:/projects/PtahCode/.claude-worktrees/bots-phase-2a` (branch `feat/bots-phase-2a`).

## Files

- `libs/backend/memory-curator/src/lib/bot-memory-admission.ts` (175 lines, verified, unchanged)
- `libs/backend/memory-curator/src/lib/bot-memory-admission.spec.ts` (327 lines, verified, unchanged)

## Final exported signatures

```ts
export type MemoryAvailabilityGate = Pick<MemoryOwnerLiveness, 'assertAvailable'>;

@injectable()
export class BotMemoryAdmission implements IBotMemoryAdmission {
  constructor(
    @inject(PERSISTENCE_TOKENS.BOT_REPOSITORY) bots: BotLivenessReader,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS) availability: MemoryAvailabilityGate,
    @inject(TOKENS.LOGGER) logger: Logger,
  );
  admit(request: BotMemoryAdmissionRequest): AdmittedBotAccess;
}
```

`admit` runs these checks in order:
1. `assertAvailable()`, which throws `MEMORY_UNAVAILABLE` before any I/O.
2. An empty or blank `botId`, or a non-object request, throws `OWNER_CONTEXT_MISSING`. An empty or blank `runRoot` throws `ROOT_RULE_VIOLATION`.
3. It reads the bot with `findLiveById`:
   - A missing or tombstoned bot throws `OWNER_NOT_LIVE`. An id the repository rejects (`BotRepositoryError('invalid')`) also throws `OWNER_NOT_LIVE`.
   - Any other lookup failure is logged with its `Error` and throws `MEMORY_UNAVAILABLE`.
   - A null definition, or a definition whose id does not match, throws `OWNER_CONTEXT_MISSING`.
4. For a workspace-scope definition, `runRoot` must equal the definition's root. Otherwise it throws `ROOT_RULE_VIOLATION`.
5. `requested` must be an object. `global: true`, an omitted root, a `null` root or a root other than `runRoot` throws `ROOT_RULE_VIOLATION`.
6. It calls `resolveMemoryPartition` with the stored `memoryScope`, then returns `createAdmittedBotAccess`.

## Changes vs the interrupted draft

None. I reviewed both files against plan 1.1, 3.1 (Entry paths, Liveness, section 4 gate) and B3b Accept, and against the contracts in `memory-contracts/src/lib/memory-owner.ts`. Every check passed without edits.

The spec already covers every item in the brief:
- The root-rule probes: omitted root, NULL-only root, `global:true` with and without a root, A with W2 different from the run root, B (workspace W1) at W2, C and D at W2, a non-canonical root, an empty or blank run root and a missing `requested`.
- Admitted partitions for A at W1 and W2, B at W1, and C and D at W1 (`workspace(W1)` with their own principal). It also checks the frozen and branded result and that an archived bot is still admitted.
- Refusals for an empty or blank id, an unknown bot, an invalid id and a definition that cannot be read.
- The second-connection test: `fixture.tombstoneOnSecondConnection(botA, 'keep')` between two admits makes the second admit throw `OWNER_NOT_LIVE`, and bot B is still admitted.
- The availability gate: with `registrationComplete = false` the call throws `MEMORY_UNAVAILABLE` and makes zero `findLiveById` calls. An unexpected lookup failure throws `MEMORY_UNAVAILABLE` and is logged.

The spec follows the memory-curator real-SQLite conventions. It uses `createMemoryOwnershipFixture` (migration 0088, real `MemoryOwnerLiveness`, second connection), and a `SqliteBotRepository` on the fixture connection stores the A, B, C and D definitions.

## Deviations / notes for wiring (B8)

- The availability gate is injected through `MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS`. The constructor parameter has the type `Pick<MemoryOwnerLiveness, 'assertAvailable'>`, but the contract `IMemoryOwnerLiveness` exposes only `isLive`. B8 must bind that token to the `MemoryOwnerLiveness` instance, or to a value that also has `assertAvailable`. A binding that has only `isLive` would fail at runtime on the first `admit`, and no compiler check would catch it. There is no `MemoryOwnerLiveness` registration yet, which plan section 4 leaves to B8. I left this design as it is because the plan does not choose another one and injecting by class is not allowed.
- `BotMemoryAdmission` is not registered at `BOT_MEMORY_ADMISSION` yet, and the barrel does not export it. Both belong to B8 and to whoever owns the barrel.

## Verification (worktree root)

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/bot-memory-admission.spec.ts` | 1 suite passed, 24/24 tests passed |
| `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` | exit 0, 0 errors |
| `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` | exit 2; 3 errors, all in `memory-search.service.spec.ts` (not owned here); 0 in the admission files |
| `npx eslint <both admission files>` | exit 0, no output (0 errors, 0 warnings) |

Logs: `.ptah/tmp/b3b-p5-jest.log`, `.ptah/tmp/b3b-p5-tsc-lib.log`, `.ptah/tmp/b3b-p5-tsc-spec.log`, `.ptah/tmp/b3b-p5-eslint.log`.

## Out-of-scope observations

- `libs/backend/memory-curator/src/lib/memory-search.service.spec.ts` has 3 TypeScript errors under `tsconfig.spec.json`. All are TS2345 at lines 2330-2332: a `MemSearchIndexResponse` is passed where `{ hits: readonly { id: unknown }[] }` is expected. The jest run hides them, but the project `typecheck` target will report them.
- `bot-memory-access.ts` did not exist yet when this check ran.
