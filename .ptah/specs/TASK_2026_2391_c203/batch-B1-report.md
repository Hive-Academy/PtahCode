# Batch B1 report: owner contracts (memory-contracts)

I reviewed and finished the B1 work that the stopped developer subagent left uncommitted. Nothing is committed.

## Files (libs/backend/memory-contracts)

| Path | State | Content |
| --- | --- | --- |
| `src/lib/memory-owner.ts` | CREATE | `MemoryOwnerContext`, `MemoryPartition` (unowned, owned, workspace), `MemoryOwnershipError` with its codes, pure `resolveMemoryPartition`, branded `AdmittedBotAccess` (WeakSet identity, frozen), `createAdmittedBotAccess`, `isAdmittedBotAccess`, `assertAdmitted`, `IBotMemoryAdmission`, `IMemoryOwnerLiveness`, `IBotMemoryAccess` (15 methods, access first), `IBotSessionAssociation`, `BotSessionProvenance`, `CaptureOwnerResolution`, `IMemoryOwnerResolver` |
| `src/lib/memory-owner.spec.ts` | CREATE | Partition table (success and refusal), error class, admitted-access mint and forgery refusal |
| `src/lib/null-implementations.ts` | MODIFY | `NullBotMemoryAccess`: `assertAdmitted` first (`OWNER_CONTEXT_MISSING`), then `MEMORY_UNAVAILABLE` on every method. Promise methods reject. Ordinary null objects are unchanged. |
| `src/lib/null-implementations.spec.ts` | CREATE | Every method refuses, coverage of all port keys, ordinary nulls unchanged |
| `src/lib/tokens.ts` | MODIFY | `MEMORY_OWNER_LIVENESS`, `BOT_SESSION_ASSOCIATION`, `MEMORY_OWNER_RESOLVER`, `BOT_MEMORY_ACCESS`, `BOT_MEMORY_ADMISSION` (Symbol.for) |
| `src/index.ts` | MODIFY | Barrel exports for the items above |
| `src/lib/memory-reader.port.ts` | MODIFY | Doc only: the ordinary path is always the unowned partition |
| `src/lib/memory-usage-recorder.port.ts` | MODIFY | Doc only. The `recordUse(memoryIds)` signature is unchanged. |
| `jest.config.ts`, `tsconfig.spec.json` | CREATE | Out of the write set but needed. The lib had no test setup, so the B1 specs could not run without these files. Modelled on memory-curator. |
| `tsconfig.json` | MODIFY | Out of the write set but needed: adds a reference to `tsconfig.spec.json`, the standard Nx lib layout |

## Review findings and fixes

- The acceptance criteria are met:
  - An empty or missing run root, and an empty or missing workspace W, give `ROOT_RULE_VIOLATION`.
  - A workspace W that differs from the run root is refused.
  - A `null` root or a different root argument is refused.
  - A non-canonical spelling is refused because roots are compared by strict equality.
  - An empty bot id or an unknown scope gives `OWNER_CONTEXT_MISSING`.
  - An undefined context gives `unowned(rootArg)`.
- No stale references remain to `BOT_SESSION_PROVENANCE`, `OWNED_MEMORY_WRITER`, `IBotSessionProvenance` or `IOwnedMemoryWriter` in `libs/` or `apps/` (`.ts` files).
- Fix: `jest.config.ts` had `'^.+\.[tj]s$'`, which fails eslint `no-useless-escape`, and in a JS string the `\.` matches any character. Changed to `'^.+\\.[tj]s$'`, as in the sibling libs.
- Restored: `curator-llm.port.ts`, `embedder-download.port.ts` and `symbol-sink.port.ts` now match HEAD again.
  - Their diffs were pure Prettier reformatting: union types joined onto one line and one signature wrapped. The previous agent ran `prettier --write` over the lib.
  - Lint and typecheck do not need the change: eslint and tsc pass without it.
  - The files are outside the B1 write set.
  - Note: the current Prettier would still reformat these three files at HEAD. That is a pre-existing drift and B1 does not touch it.
- New dependencies: `@ptah-extension/shared` and `@ptah-extension/platform-core`, type-only imports, both tagged `type:util`. `type:core` is allowed to depend on them, and eslint module boundaries pass.
- `vscode-lm-tools/.../memory-namespace.builder.ts:234` (`recordUse`) needs no change because the recorder signature is the same. No vscode-lm-tools file was changed.

## Verification (focused, from the worktree root)

- `npx jest --config libs/backend/memory-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath .../memory-owner.spec.ts .../null-implementations.spec.ts`: 2 suites and 64 tests passed. Run again after the jest.config fix with the same result.
- `npx tsc --noEmit --project libs/backend/memory-contracts/tsconfig.lib.json`: exit 0, no output.
- `npx tsc --noEmit --project libs/backend/memory-contracts/tsconfig.spec.json`: exit 0, no output.
- `npx eslint` on all changed and new `.ts` files, including `jest.config.ts`: exit 0. The first run found the `no-useless-escape` error, which is now fixed.
- `npx prettier --check` on all changed and new B1 files: clean.
- Not run (memory-safe rules): `nx` and `npm run verify`. The coordinator runs them.

## Decisions

- Roots are compared by strict string equality, and canonicalisation is the host's job. This matches the plan's "canonical(...)" wording, because callers pass roots that are already canonical. The choice is reversible.
