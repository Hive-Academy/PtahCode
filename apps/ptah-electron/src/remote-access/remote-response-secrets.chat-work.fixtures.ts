import * as handlers from '@ptah-extension/rpc-handlers';
import type { RemoteReachableMethod } from '@ptah-extension/remote-access';
import type {
  DriveFixture,
  LeakFixture,
  SweepHarness,
} from './remote-response-secrets.fixtures';

const root = '/sweep';
const path = 'src/save.ts';
const session = '11111111-2222-4333-8444-555555555555';
const sha = 'a'.repeat(40);
const done = { success: true };
const completed = { status: 'completed', kind: 'merge' };
const workspace = {
  getWorkspaceRoot: () => root,
  getWorkspaceFolders: () => [root],
};
const respond = (value: unknown) => async () => value;

function git(h: SweepHarness) {
  h.register(
    handlers.GitRpcHandlers,
    workspace,
    {
      resolveRepositoryRoot: respond(root),
      stageFiles: respond(done),
      unstageFiles: respond(done),
      discardChanges: respond(done),
      applyHunks: respond({ ...done, snapshotToken: 'snapshot-2' }),
      commit: respond({ ...done, commitHash: sha, subject: 'Save' }),
      checkout: respond({
        success: false,
        dirty: true,
        conflictingPaths: [path],
      }),
      fetch: respond(done),
      pull: respond(done),
      push: respond({
        success: false,
        error:
          'remote: rejected https://user:push-canary-password@example.test/repo.git',
      }),
      stashApply: respond(done),
      stashPop: respond(done),
      stashDrop: respond(done),
      addWorktree: respond({ ...done, worktreePath: root + '/tree' }),
      removeWorktree: respond(done),
    },
    {},
    {},
  );
}

function operation(h: SweepHarness) {
  h.register(
    h.internal.GitWorkflowRpcHandlers,
    workspace,
    {
      abortOperation: respond(completed),
      continueOperation: respond({
        status: 'conflicts-remain',
        kind: 'merge',
        conflictedPaths: [path],
      }),
    },
    {},
    {},
  );
}

function editor(h: SweepHarness) {
  h.register(handlers.FileEditRpcHandlers, {
    resolveForView: respond({
      kind: 'file',
      realPath: root + '/' + path,
      lexicalPath: root + '/' + path,
      root,
      sizeBytes: 6,
    }),
  });
}

function rewind(h: SweepHarness) {
  h.register(
    handlers.SessionRpcHandlers,
    { get: respond({ sessionId: session, workspaceId: root }) },
    {},
    {},
    workspace,
    {},
    {},
    {
      isSessionActive: () => true,
      rewindFiles: respond({
        canRewind: true,
        filesChanged: [root + '/' + path],
      }),
    },
    { gateSessionAccount: respond(undefined) },
    ...Array.from({ length: 15 }, () => null),
    undefined,
    undefined,
    { assertNotBotOwned: respond(undefined) },
  );
}

function indexer(h: SweepHarness) {
  h.register(handlers.IndexingRpcHandlers, {
    getStatus: respond({
      state: 'indexing',
      symbolsEnabled: true,
      memoryEnabled: false,
      lastDismissedStaleSha: sha,
      disclosureAcknowledgedAt: 1,
    }),
    isRunning: () => false,
    start: respond(undefined),
    resume: respond(undefined),
    setPipelineEnabled: respond(undefined),
    dismissStale: respond(undefined),
    acknowledgeDisclosure: respond(undefined),
  }).setRunDeps({} as never);
}

/** Leak fixtures of the Git, editor, rewind and indexing work of a paired device. */
export const chatWorkFixtures = (drive: DriveFixture) => {
  const paths = { paths: [path] };
  const stash = { index: 0 };
  const inRoot = { workspaceRoot: root };
  const started = { accepted: true, state: 'indexing' };
  return {
    'git:stage': drive(git, done, paths),
    'git:unstage': drive(git, done, paths),
    'git:discard': drive(git, done, paths),
    'git:applyHunks': drive(git, done, {
      path,
      comparison: 'worktree',
      operation: 'stage',
      hunkIndices: [0],
      snapshotToken: 'snapshot-1',
    }),
    'git:commit': drive(git, { commitHash: sha }, { message: 'Save' }),
    'git:checkout': drive(
      git,
      { dirty: true, conflictingPaths: [path] },
      { branch: 'main' },
    ),
    'git:fetch': drive(git, done),
    'git:pull': drive(git, done),
    'git:push': drive(git, {
      success: false,
      error: 'remote: rejected https://example.test/repo.git',
    }),
    'git:stashApply': drive(git, done, stash),
    'git:stashPop': drive(git, done, stash),
    'git:stashDrop': drive(git, done, stash),
    'git:addWorktree': drive(
      git,
      { worktreePath: root + '/tree' },
      { branch: 'feat/x', path: root + '/tree' },
    ),
    'git:removeWorktree': drive(git, done, { path: root + '/tree' }),
    'git:operationAbort': drive(operation, completed),
    'git:operationContinue': drive(operation, {
      status: 'conflicts-remain',
      conflictedPaths: [path],
    }),
    'file:saveContent': drive(editor, done, {
      path: root + '/' + path,
      content: 'Review 2',
      expectedSha256: 'b'.repeat(64),
      overwrite: true,
    }),
    'session:rewindFiles': drive(
      rewind,
      { canRewind: true, filesChanged: [root + '/' + path] },
      { sessionId: session, userMessageId: 'message-1', dryRun: true },
    ),
    'indexing:start': drive(indexer, started, {
      ...inRoot,
      pipeline: 'symbols',
    }),
    'indexing:resume': drive(indexer, started, inRoot),
    'indexing:setPipelineEnabled': drive(
      indexer,
      { applied: true, symbolsEnabled: true, memoryEnabled: false },
      { ...inRoot, pipeline: 'memory', enabled: false },
    ),
    'indexing:dismissStale': drive(
      indexer,
      { accepted: true, dismissedSha: sha },
      inRoot,
    ),
    'indexing:acknowledgeDisclosure': drive(
      indexer,
      { accepted: true, acknowledgedAt: 1 },
      inRoot,
    ),
  } satisfies Partial<Record<RemoteReachableMethod, LeakFixture>>;
};
