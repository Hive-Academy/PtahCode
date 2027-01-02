const path = require('path');
const { prepareCache, schedulePrune } = require('./scripts/jest-cache.cjs');
const nxPreset = require('@nx/jest/preset').default;

// Nx adapters can also load presets through Devkit outside a graph build.
const fromDevkit = module.parent?.filename?.includes(
  `${path.sep}@nx${path.sep}devkit${path.sep}`,
);
const cacheDirectory =
  !global.NX_GRAPH_CREATION && !fromDevkit
    ? prepareCache(undefined, { jestRun: true })
    : undefined;
if (cacheDirectory) schedulePrune(path.dirname(cacheDirectory));

module.exports = {
  ...nxPreset,
  ...(cacheDirectory && { cacheDirectory }),
  // Jest defaults maxWorkers to (cores - 1), and Nx gives every project its own
  // jest invocation, so ONE `nx run-many -t test` took 15 workers on a 16-core
  // host and 11 GB of RSS (measured 2026-09-20: 15 `jest-worker/processChild.js`
  // processes at 730-790 MB each). That starves the Electron app the developer
  // is working in, which reads as UI lag rather than as a test run.
  //
  // Local Nx: 1 task, 2 Jest workers, leaving room for Electron. Historical
  // 2026-10-26 rpc-handlers (176 suites): peak process-tree memory was 5.3 GB
  // with 2 workers, 6.2 GB with 3; two runs left 4.6 GB free on a 28 GB host.
  // Lock: 3 heavy slots default/cap; 2 opt-in allowlisted --exec --light slots
  // (light Jest uses --runInBand). Concurrent admissions need 12 GiB free plus
  // startup reserves for young holders and vacant opposite slots; empty locks progress.
  // No default settle; explicit PTAH_VERIFY_SETTLE_SEC applies to heavy only.
  // CI's explicit --maxWorkers overrides this local worker default.
  maxWorkers: 2,
  // `marked` 18 publishes ESM-only ("exports": { ".": "./lib/marked.esm.js" },
  // "type": "module") but still ships a CommonJS UMD build at
  // lib/marked.umd.js. Jest's CJS module loader cannot `require()` the ESM
  // entry point, so any project whose graph reaches `marked` (directly, or
  // transitively through @ptah-extension/tool-output-reducers /
  // @ptah-extension/vscode-lm-tools) fails with "Must use import to load ES
  // Module". Redirecting the bare specifier to the UMD build sidesteps ESM
  // parsing entirely, so no project needs a `marked`-specific
  // transformIgnorePatterns/allowJs workaround. Jest merges a project's own
  // `moduleNameMapper` with the preset's (object union, project entries take
  // precedence on key collisions) rather than replacing it, so this applies
  // even to projects that already declare their own mapper — verified against
  moduleNameMapper: {
    '^marked$': path.resolve(
      __dirname,
      'node_modules/marked/lib/marked.umd.js',
    ),
  },
};
