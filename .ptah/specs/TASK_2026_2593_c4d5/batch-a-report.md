# Batch A — Jest cache and verification

## Final changes

- `scripts/jest-cache.cjs`, `scripts/jest-cache.test.mjs` and `jest.preset.js` select the shared cache. An explicit `PTAH_JEST_CACHE_DIR` takes priority and may be relative to the working directory. Defaults use the Linux XDG cache or `~/.cache`, macOS `~/Library/Caches` or Windows local app data, with a `ptah-jest` subdirectory. Missing, throwing or relative homes cannot turn a fallback into a relative path. Defaults inside the checkout are rejected.
- Creation or permission failures, including unusable overrides, leave `cacheDirectory` out of the preset. Jest then chooses its own cache. Cleanup skips missing roots and requires a canonical directory with the ownership marker. Only new or empty directories receive the marker.
- The earlier Batch A change in `scripts/verify.mjs` schedules cleanup after an uninterrupted outer run releases its lock. This round left it unchanged. Cleanup checks for active holders and prunes recognized Jest files unused for three days at most once a day.
- `scripts/verify-lock.mjs` and `scripts/verify-lock.test.mjs` default to two slots and count all live holders, including higher slots used by other checkouts. FIFO order, inherited tokens, stale takeover and wait messages are covered.
- `nx.json` includes `{workspaceRoot}/__mocks__/**/*` in `typecheck-spec` inputs. The existing scripts step in `.github/workflows/ci.yml` runs the cache suite. The timing-based lock suite stays local. Workflow inspection found no dependency on a Jest cache path.
- `CLAUDE.md` documents the cache, lock, pull-request trigger, both Jest config extensions, frontend transpilation and the backend, shared and Electron scope of spec type checking.

## Fix round checks

From the worktree root on Linux with Node 26.15.0, all 28 script tests passed without skips. A separate preset load with a throwing home lookup also passed.

```sh
node --test scripts/jest-cache.test.mjs scripts/verify-lock.test.mjs
env -u XDG_CACHE_HOME node -e "require('node:os').homedir = () => { throw Error('unknown uid') }; require('node:assert/strict').equal(Object.hasOwn(require('./jest.preset.js'), 'cacheDirectory'), false)"
```

All three runs passed 6/6. The normal run waited 28 seconds for another holder to settle and acquired slot 1. The probes printed `~/.cache/ptah-jest` (abbreviated), then `omitted` twice. The worktree root had no `.cache` before or after any run.

```sh
test ! -e .cache
node -p "Object.hasOwn(require('./jest.preset.js'), 'cacheDirectory') ? require('./jest.preset.js').cacheDirectory : 'omitted'"
node scripts/verify.mjs --exec --task fix -- npx jest --config libs/frontend/chat-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-routing/src/lib/workflow-session-claim.service.spec.ts
test ! -e .cache
env -u XDG_CACHE_HOME HOME="" node -p "Object.hasOwn(require('./jest.preset.js'), 'cacheDirectory') ? require('./jest.preset.js').cacheDirectory : 'omitted'"
env -u XDG_CACHE_HOME HOME="" node scripts/verify.mjs --exec --task fix -- npx jest --config libs/frontend/chat-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-routing/src/lib/workflow-session-claim.service.spec.ts
test ! -e .cache
PTAH_JEST_CACHE_DIR=/dev/null/ptah-jest node -p "Object.hasOwn(require('./jest.preset.js'), 'cacheDirectory') ? require('./jest.preset.js').cacheDirectory : 'omitted'"
PTAH_JEST_CACHE_DIR=/dev/null/ptah-jest node scripts/verify.mjs --exec --task fix -- npx jest --config libs/frontend/chat-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-routing/src/lib/workflow-session-claim.service.spec.ts
test ! -e .cache
```

With empty `HOME`, npm created a log and an update-check timestamp under a literal `./~/.npm`. I removed both generated files and the empty directories. For a repeat run, setting `npm_config_cache="$HOME/.npm"` before clearing `HOME` keeps npm logs outside the checkout.

The earlier Batch A normal run found the selected spec transform and source map only in the shared disk cache. The two fallback runs intentionally allow Jest to use its temporary cache.

```sh
npx eslint scripts/jest-cache.cjs scripts/jest-cache.test.mjs jest.preset.js scripts/verify-lock.mjs scripts/verify-lock.test.mjs nx.json .github/workflows/ci.yml CLAUDE.md .ptah/specs/TASK_2026_2593_c4d5/batch-a-report.md
npx prettier --check scripts/jest-cache.cjs scripts/jest-cache.test.mjs jest.preset.js scripts/verify-lock.mjs scripts/verify-lock.test.mjs nx.json .github/workflows/ci.yml CLAUDE.md .ptah/specs/TASK_2026_2593_c4d5/batch-a-report.md
```

ESLint exited 0 with three pre-existing warnings in `scripts/verify-lock.mjs` (unused parameter and two empty functions). Four additional warnings indicate no matching ESLint configuration for JSON, YAML and the two Markdown files. Prettier passed all nine files.

## Limits

- Permission checks reflect conditions at preset load. Disk exhaustion or a later permission change can still interrupt writes.
- Direct Jest processes outside the lock can race cleanup. Retention is age-based and does not impose a byte limit.
- Hosted CI, native macOS and Windows, Nx targets and workspace-wide checks were not run. Platform path selection was unit tested.
