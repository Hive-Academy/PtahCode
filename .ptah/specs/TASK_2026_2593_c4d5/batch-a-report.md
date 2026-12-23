# Batch A — Jest cache review fixes

The shared Jest preset selects `week-N` beneath the platform cache root or `PTAH_JEST_CACHE_DIR`, where N counts seven-day intervals since the Unix epoch. An unusable location leaves Jest's cache setting unset. A usable, nonempty unmarked override gets a weekly directory for Jest and remains exempt from cleanup.

Verification still schedules a detached, best-effort worker after an uninterrupted outer run releases its lock. Removing an entire generation can take time when it contains many transforms. The worker checks the canonical root and its ownership marker, then recursively removes only real `week-<digits>` directories at least two generations behind the current week. Current, previous and future generations survive. Legacy loose cache files are preserved. Cleanup no longer consults holders, timestamps or a pruning lock.

The shared preset and verifier already call the helper. The implementation change is confined to the helper, its tests, the Jest cache bullet in `CLAUDE.md` and the helper's entry in `namedInputs.jestRuntime` in `nx.json`.

## Verification

Ran from the worktree root on Linux with Node v26.15.0.

```sh
node --test scripts/jest-cache.test.mjs scripts/verify-lock.test.mjs
```

All 25 tests passed with zero skips. Coverage includes platform path selection, fallback, week rollover, marker ownership, generation retention, repeated pruning, a missing root and symlinks at the root, marker, generation and nested-entry levels. macOS and Windows paths were exercised by unit tests on Linux.

```sh
node scripts/verify.mjs --exec --task cachefix -- npx jest --config libs/backend/memory-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-contracts/src/lib/memory-owner.spec.ts
PTAH_JEST_CACHE_DIR=/dev/null/ptah-jest node scripts/verify.mjs --exec --task cachefix -- npx jest --config libs/backend/memory-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-contracts/src/lib/memory-owner.spec.ts
```

Both Jest runs passed all 32 tests and exited 0. Both emitted a Node module-loading warning for the TypeScript Jest config. The default preset selected `~/.cache/ptah-jest/week-2972`. A recursive listing of that directory found `memoryownerspec_127c49de41aa5431266f8b1b8b51cbc2` and its `.map`, both written at 14:29:50 UTC during the default run. With the unusable override, `Object.hasOwn(require('./jest.preset.js'), 'cacheDirectory')` returned `false`.

```sh
npx eslint scripts/jest-cache.cjs scripts/jest-cache.test.mjs nx.json CLAUDE.md .ptah/specs/TASK_2026_2593_c4d5/batch-a-report.md
npx prettier --check scripts/jest-cache.cjs scripts/jest-cache.test.mjs nx.json CLAUDE.md .ptah/specs/TASK_2026_2593_c4d5/batch-a-report.md
```

ESLint exited 0 with no warnings for either script. It reported three files without a matching configuration (the JSON and two Markdown files). Prettier passed on all five files.
