// Specs that the detector of check-outside-reads.mjs flags, but whose `test`
// cache cannot be stale. Each entry covers only the named paths: a new outside
// path in the same spec still fails the check.
//
// Limit: a path with a computed tail, such as join(ROOT, name), is reported as
// its known part, here '.'. An entry with '.' therefore also hides a new
// computed read below the root in that spec. Review such a change by hand, and
// move a spec that reads arbitrary root files to WHOLE_TREE_SPECS.
export const EXEMPT = {
  'apps/ptah-electron/src/config/better-sqlite3-packaging.spec.ts': {
    paths: ['.'],
    reason: 'reads only node_modules under the root; the lock file is hashed',
  },
  'apps/ptah-electron/src/config/esm-bundle-gate.spec.ts': {
    paths: ['.'],
    reason:
      'reads its own project files and the bundles of its dependsOn builds',
  },
  'apps/ptah-electron/src/services/git-watcher.stress.harness.ts': {
    paths: ['dist/apps/ptah-electron/workspace-watch-host.mjs'],
    reason:
      'output of a dependsOn build, hashed by dependentTasksOutputFiles of test',
  },
  'apps/ptah-electron/src/di/pi/pi-images.spec.ts': {
    paths: ['.'],
    reason: 'the child process imports from node_modules only',
  },
  'apps/ptah-electron/src/di/state-storage-oversized-profile.bundle.spec.ts': {
    paths: ['dist/apps/ptah-electron/state-storage-worker.mjs'],
    reason: 'output of a dependsOn build of the same project',
  },
  'apps/ptah-electron/src/replay/scenario-sanitizer.spec.ts': {
    paths: ['.'],
    reason:
      'the root is a redaction value and the cwd of a script of this project',
  },
  'libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.live.spec.ts':
    {
      paths: ['libs/backend/acp-runtime/src/lib/__fixtures__'],
      reason: 'live probe that only records fixtures there, skipped in CI',
    },
  'libs/backend/cli-agent-runtime/src/lib/github-cli/clone-workspace.spec.ts': {
    paths: ['root-search'],
    reason: 'looks for .git only in temporary repositories',
  },
  'libs/backend/lane-routing/src/lib/phase-definition-file.reader.spec.ts': {
    paths: ['plugins'],
    reason: 'a path of the fake file system',
  },
  'libs/backend/lane-routing/src/lib/route-decide.live.spec.ts': {
    paths: ['.ptah/specs/TASK_2026_2555_3208/live-scores.json'],
    reason: 'live probe, skipped in CI',
  },
  'libs/backend/output-styles/src/lib/claude-settings.writer.parity.spec.ts': {
    paths: ['.'],
    reason: 'the child process imports from node_modules only',
  },
  'libs/backend/platform-electron/src/implementations/electron-state-storage-large-profile.perf.spec.ts':
    {
      paths: ['dist/apps/ptah-electron/state-storage-worker.mjs'],
      reason: 'performance run, skipped in CI',
    },
  'libs/backend/platform-electron/src/workspace-watch/workspace-watch-host.stress.harness.ts':
    {
      paths: ['dist/apps/ptah-electron/workspace-watch-host.mjs'],
      reason:
        'output of a dependsOn build, hashed by dependentTasksOutputFiles of test',
    },
  'libs/backend/remote-machines/src/lib/ssh-security.integration.spec.ts': {
    paths: ['.'],
    reason: 'the files that it copies from the root are declared test inputs',
  },
  'libs/backend/rpc-handlers/src/lib/bots/bot-chat-command.router.spec.ts': {
    paths: ['.'],
    reason:
      'the root is the base of a TypeScript parse of which only the options ' +
      'are used; tsconfig.base.json and the sources that rpc.types.ts imports ' +
      'are hashed by default and ^production',
  },
  'libs/backend/rpc-handlers/src/lib/handlers/plugin-rpc.handlers.session-notice.spec.ts':
    {
      paths: ['.'],
      reason: 'a fake workspace folder; no file is read',
    },
  'libs/backend/vscode-core/src/services/git-info.service.worktrees.real-git.spec.ts':
    {
      paths: ['root-search'],
      reason:
        'temporary repositories; the test-real-git target runs without the cache',
    },
  'libs/backend/vscode-core/src/utils/exec-git.real-git.spec.ts': {
    paths: ['root-search'],
    reason:
      'temporary repositories; the test-real-git target runs without the cache',
  },
  'libs/backend/vscode-core/src/utils/git-host-options.real-git.spec.ts': {
    paths: ['root-search'],
    reason:
      'temporary repositories; the test-real-git target runs without the cache',
  },
  'libs/backend/workspace-intelligence/src/testing/mcp-contract/fixture-workspace.spec.ts':
    {
      paths: ['root-search'],
      reason: 'reads a temporary fixture workspace',
    },
  'libs/frontend/git-ui/src/lib/renderer/pierre-hunk-mapping.real-git.spec.ts':
    {
      paths: ['.'],
      reason: 'the child process imports from node_modules only',
    },
};
