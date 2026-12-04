# Batch 1 — Managed worktrees

## Changed files and symbols

- `libs/backend/vscode-core/src/index.ts` exports shared worktree functions and types, plus `GitQueueDeadlineError` to distinguish a deadline before Git starts.
- `libs/backend/vscode-core/src/utils/worktree-node-modules.ts` adds dependency inspection, link creation and unlink, and shared managed add/remove routes.
- `libs/backend/vscode-core/src/utils/worktree-mutation.ts` adds the common-directory FIFO lease, persisted pending-checkout identity and read-only checkout completeness probe.
- `libs/backend/vscode-core/src/services/git/agent-worktree-admin.ts` routes `AgentWorktreeAdmin.add` and `remove` through the managed routes.
- `libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.ts` updates `ChildWorktreeProvisioner.create` and `rollback` and adds typed rollback phases and reconciliation details. Attachment remains borrowed.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/git-namespace.builder.ts` delegates add and remove to vscode-core, returning the dependency-link outcome on successful adds and keeping capture and notification after confirmed success.

## Public API

The following exports are available from `@ptah-extension/vscode-core`. `GitWriteRunner` denotes the existing structural signature `(args: string[], cwd: string, options?: ExecGitOptions) => Promise<ExecGitResult>`.

```ts
type WorktreeNodeModulesState =
  | { readonly status: 'linked'; readonly linkPath: string }
  | { readonly status: 'absent'; readonly linkPath: string }
  | { readonly status: 'source-absent'; readonly linkPath: string }
  | { readonly status: 'removed'; readonly linkPath: string };

function withWorktreeMutationLease<T>(
  root: string, operation: (commonDir: string) => Promise<T>,
  run?: GitWriteRunner, signal?: AbortSignal,
): Promise<T>;
function inspectWorktreeNodeModules(root: string, worktreePath: string, run?: GitWriteRunner): Promise<WorktreeNodeModulesState>;
function linkWorktreeNodeModules(root: string, worktreePath: string, run?: GitWriteRunner): Promise<WorktreeNodeModulesState>;
function unlinkWorktreeNodeModules(root: string, worktreePath: string, run?: GitWriteRunner): Promise<WorktreeNodeModulesState>;
function addManagedWorktree(root: string, worktreePath: string, branch: string, createBranch: boolean, run?: GitWriteRunner): Promise<WorktreeNodeModulesState>;
function removeManagedWorktree(root: string, worktreePath: string, force: boolean, run?: GitWriteRunner): Promise<WorktreeNodeModulesState>;
function worktreePathKey(value: string): string;
function readManagedWorktrees(root: string, run: GitWriteRunner): Promise<GitWorktreeInfo[]>;

interface ManagedCheckout {
  readonly root: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseSha: string;
}
function isManagedCheckoutComplete(checkout: ManagedCheckout, run: GitWriteRunner): Promise<boolean>;
function readPendingWorktreeCheckout(commonDir: string, worktreePath: string): Promise<ManagedCheckout | undefined>;
function recordPendingWorktreeCheckout(commonDir: string, checkout: ManagedCheckout, run?: GitWriteRunner): Promise<void>;
function clearPendingWorktreeCheckout(commonDir: string, worktreePath: string): Promise<void>;
```

Batch 5 should hold the lease across the dirty-worktree check, unlink and Git removal when it owns the removal sequence. Use the inspected `linkPath` to exclude only the verified managed leaf. `removeManagedWorktree` acquires its own lease.

The following types and methods are exported from the owned child provisioner module for Batch 2. The package barrel is outside Batch 1 ownership.

```ts
interface ChildWorktree {
  readonly root: string;
  readonly branch: string;
  readonly worktreePath: string;
  readonly baseSha: string;
  readonly owned?: boolean;
}
type ChildWorktreeRefusal = Extract<
  SessionSpawnRefusalCode,
  'invalid-arguments' | 'branch-exists' | 'worktree-failed' | 'worktree-outside-workspace'
>;
interface ChildWorktreeRollbackStep extends SessionChildRollbackStep {
  readonly phase: 'unlock' | 'index-lock' | 'unlink' | 'remove' | 'branch';
  readonly status: 'done' | 'failed' | 'skipped';
  readonly resource: string;
}
type ChildWorktreeCreateResult =
  | { readonly ok: true; readonly worktree: ChildWorktree }
  | {
      readonly ok: false;
      readonly refusal: ChildWorktreeRefusal;
      readonly detail: string;
      readonly rollback?: readonly ChildWorktreeRollbackStep[];
      readonly reconciliationRequired?: {
        readonly branch: string;
        readonly worktreePath: string;
        readonly baseSha: string;
      };
    };
// ChildWorktreeProvisioner methods
attach(root: string, branch: string, worktreePath: string): Promise<ChildWorktreeCreateResult>;
rollback(worktree: ChildWorktree): Promise<readonly ChildWorktreeRollbackStep[]>;
```

Use `phase` and `status` for detailed reporting. The inherited `step` and `ok` fields remain compatible with the current spawner contract. Batch 2 owns propagation alongside the stable child start ID.

## Contract for batch 2: onLeaseAcquired

```ts
create(
  root: string,
  branch: string,
  baseRef?: string,
  signal?: AbortSignal,
  onLeaseAcquired?: () => void,
): Promise<ChildWorktreeCreateResult>;
```

The callback runs once on acquisition, before Git checkout preflight. Cancellation or failure before acquisition leaves it uncalled. Callback exceptions are logged and checkout proceeds.

## Specs

- `worktree-node-modules.spec.ts` and `worktree-mutation.spec.ts` added.
- `child-worktree.provisioner.spec.ts`, `child-worktree.provisioner.integration.spec.ts` and `git-namespace.builder.spec.ts` updated.
- `git-info.service.worktrees.real-git.spec.ts` is an existing verification target.

## Decisions

- An index lock whose writer ownership cannot be determined blocks rollback. Node's portable filesystem and the Git runner expose no reliable owner identity for an existing `index.lock`. Clearing by age or by the provisioner's own process exit can delete another writer's lock. The failed phase reports its path. A stopped owned initializing checkout with no index lock can be unlocked and rolled back.
- Take over tickets whose recorded PID is demonstrably dead. Age is recorded for diagnostics. Taking over a ticket held by a live PID could allow two simultaneous mutations if the older checkout is still active. This preserves serialization and can require manual recovery for a detached or reused live PID.
- The persisted checkout record prevents repeat Git adds and managed removal against an unresolved target. A retry can claim a verified completed checkout. A new add in the same repository is refused while an earlier checkout remains unverified. Incomplete checkouts require operator reconciliation when writer quiescence is unknown.
- Link removal uses nonrecursive primitives and immediate identity checks. The portable Node filesystem API cannot make parent/leaf verification and removal a single atomic operation against uncoordinated external path swaps.

## Verification

PowerShell blocked `npx.ps1`. The commands below use `npx.cmd`. The first core run failed on two missing-leaf assertions and a test type error, which were corrected. The default core config excludes `*.real-git.spec.ts`. The rerun overrides that exclusion so the requested real-Git suite runs. Jest config loading uses `TS_NODE_TRANSPILE_ONLY=true` and `TS_NODE_IGNORE_DIAGNOSTICS=5107` for the installed TypeScript and Node versions.

- **PASS** (final rerun, 3 suites, 20 tests) `npx.cmd jest --config libs/backend/vscode-core/jest.config.ts --runInBand --coverage=false --testPathIgnorePatterns=/node_modules/ --runTestsByPath libs/backend/vscode-core/src/utils/worktree-node-modules.spec.ts libs/backend/vscode-core/src/utils/worktree-mutation.spec.ts libs/backend/vscode-core/src/services/git-info.service.worktrees.real-git.spec.ts`.
- **FAIL** (first run) `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.integration.spec.ts`. A timeout-retry fixture lacked the second branch check response. The integration compiler snapshot also mixed the old and new pending-checkout signatures while the last edits were being applied.
- **PASS** (rerun, 2 suites, 28 tests) `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.integration.spec.ts`.
- **PASS** (1 suite, 29 tests) `npx.cmd jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/git-namespace.builder.spec.ts`.
- Scoped `ptah_get_diagnostics` was unavailable because its TypeScript worker timed out. Native project checks are tracked below.
- **PASS** `npx.cmd tsc --noEmit --project libs/backend/vscode-core/tsconfig.lib.json`.
- **PASS** `npx.cmd tsc --noEmit --project libs/backend/vscode-core/tsconfig.spec.json`.
- **PASS** `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`.
- **PASS** `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json`.
- **BLOCKED** (exit 2) `npx.cmd tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json`. Blocked by batch 4 in-progress `requestId` changes (`task-writer.service.ts:423, 493, 530, 536`).
- **BLOCKED** (exit 2) `npx.cmd tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json`. Same Batch 4 `requestId` diagnostics as the library check.
- **PASS** (exit 0) `npx.cmd eslint libs/backend/vscode-core/src/index.ts libs/backend/vscode-core/src/utils/worktree-node-modules.ts libs/backend/vscode-core/src/utils/worktree-node-modules.spec.ts libs/backend/vscode-core/src/utils/worktree-mutation.ts libs/backend/vscode-core/src/utils/worktree-mutation.spec.ts libs/backend/vscode-core/src/services/git/agent-worktree-admin.ts libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.ts libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.integration.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/git-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/git-namespace.builder.spec.ts`. ESLint skipped `@nx/enforce-module-boundaries` because the project graph cache was absent.

## Verification limits

- The Git fixtures use temporary repositories. Where they create dependency links, both link and target are under the OS temp directory. The real linked rollback and dirty refusal check the primary dependency sentinel.
- The delayed Git outcome is simulated around a real Git fixture. A production-length checkout, transport disconnect, host restart, and an external Git writer owning an index lock were outside these checks.
- The lease tests exercise same-repository FIFO, parallel admission for different repositories, and dead-PID takeover. Separate Electron and CLI host processes were outside these checks.
