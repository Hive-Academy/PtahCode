import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { CloneDestinationStore } from './clone-destination';
import type { CloneWorkspaceFsHooks } from './clone-workspace';
import { GhUseLock } from './gh-executable-resolver';
import type {
  GhApiResult,
  GhCreateInput,
  GhCreateOutcome,
  GhProcessPort,
  GhRepository,
  GhResolverPort,
  GithubApiPort,
  OwnerChoiceGrant,
} from './github-ports';
import {
  RepositoryOperationRunner,
  type AccountSession,
} from './repository-operation-runner';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeGitProcesses(options?: {
  hangClone?: boolean;
  unconfirmedFirstStop?: boolean;
  cloneUrl?: string;
}): {
  processes: GhProcessPort;
  resolveStop?: (value: 'confirmed' | 'unconfirmed') => void;
  resolveEnd?: (value: { kind: 'closed'; code: number | null }) => void;
} {
  const state: {
    resolveStop?: (value: 'confirmed' | 'unconfirmed') => void;
    resolveEnd?: (value: { kind: 'closed'; code: number | null }) => void;
  } = {};
  let call = 0;
  let lastUrl = options?.cloneUrl ?? 'https://github.com/octo/my-repo.git';

  const processes: GhProcessPort = {
    start(input) {
      call++;
      const urlArg = input.args.find((a) =>
        a.startsWith('https://github.com/'),
      );
      if (urlArg) lastUrl = urlArg;
      const cloneUrl = lastUrl;
      if (options?.hangClone && input.args.includes('clone')) {
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const endDef = deferred<{ kind: 'closed'; code: number | null }>();
        state.resolveEnd = endDef.resolve;
        let stopAttempt = 0;
        return {
          stdout,
          stderr,
          end: endDef.promise,
          stop: () => {
            stopAttempt++;
            if (options.unconfirmedFirstStop && stopAttempt === 1) {
              return Promise.resolve('unconfirmed');
            }
            const stopDef = deferred<'confirmed' | 'unconfirmed'>();
            state.resolveStop = (val) => {
              if (val === 'confirmed') {
                stdout.end();
                stderr.end();
                endDef.resolve({ kind: 'closed', code: null });
              }
              stopDef.resolve(val);
            };
            return stopDef.promise;
          },
        };
      }

      if (input.args.includes('clone')) {
        mkdirSync(join(input.cwd, '.git'));
        writeFileSync(join(input.cwd, 'README.md'), 'repo\n');
      }
      async function* out() {
        if (input.args.includes('--get-url'))
          yield Buffer.from(cloneUrl + '\n');
        else if (input.args.includes('--show-toplevel')) {
          yield Buffer.from(input.cwd + '\n');
        } else if (input.args.includes('remote.origin.url')) {
          yield Buffer.from(cloneUrl + '\0');
        } else if (input.args.includes('for-each-ref')) {
          yield Buffer.from('refs/heads/main\n');
        }
      }
      async function* empty() {
        // empty
      }
      return {
        stdout: out(),
        stderr: empty(),
        end: Promise.resolve({ kind: 'closed', code: 0 }),
        stop: async () => 'confirmed',
      };
    },
    terminateAll: async () => (call >= 0 ? 'confirmed' : 'confirmed'),
    retryFenced: async () => 'confirmed',
  };
  return Object.assign(state, { processes });
}

/** Waits for a condition. A fixed time alone is too short on a slow CI runner. */
async function until(condition: () => boolean, minimumMs: number) {
  await new Promise((r) => setTimeout(r, minimumMs));
  const limit = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > limit) throw new Error('Condition not reached in time');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const settled = (
  runner: RepositoryOperationRunner,
  operationId: string,
  minimumMs: number,
) =>
  until(() => {
    const state = runner.getOperation(1, operationId)?.record.state;
    return state !== 'running' && state !== 'cancelling';
  }, minimumMs);

describe('RepositoryOperationRunner', () => {
  let root: string;
  let parentDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ptah-runner-'));
    parentDir = join(root, 'parent');
    mkdirSync(parentDir);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function setupRunner(overrides?: {
    api?: Partial<GithubApiPort>;
    processes?: GhProcessPort;
    session?: AccountSession | null;
    retryCommandStop?: () => Promise<boolean>;
    fsHooks?: CloneWorkspaceFsHooks;
  }) {
    let session: AccountSession | null =
      overrides?.session !== undefined
        ? overrides.session
        : { accountGeneration: 1, login: 'octo', actorId: 'U_1' };

    const api: GithubApiPort = {
      identity: jest.fn(async () => ({
        kind: 'ok' as const,
        value: { login: 'octo', nodeId: 'U_1' },
      })),
      repository: jest.fn(async (): Promise<GhApiResult<GhRepository>> => ({
        kind: 'http',
        status: 404,
      })),
      activeMembership: jest.fn(async () => ({
        kind: 'ok' as const,
        value: { active: true, ownerId: 'ORG_1' },
      })),
      createRepository: jest.fn(
        async (input: GhCreateInput): Promise<GhCreateOutcome> => ({
          kind: 'created',
          repository: {
            nodeId: 'R_1',
            ownerId: input.ownerId,
            owner: input.owner,
            name: input.name,
            visibility: input.visibility,
            url: `https://github.com/${input.owner}/${input.name}`,
          },
          verifiedActorId: input.actorId,
        }),
      ),
      ...overrides?.api,
    };

    const destinations = new CloneDestinationStore();
    const lock = new GhUseLock();
    const resolver: GhResolverPort = {
      resolve: async () => ({
        kind: 'ready',
        path: '/usr/bin/tool',
        version: '2.63.0',
        origin: 'user',
        guard: {},
      }),
      invalidate: jest.fn(),
    };

    const git = overrides?.processes ?? makeGitProcesses().processes;
    const runner = new RepositoryOperationRunner({
      api,
      processes: git,
      lock,
      gitResolver: resolver,
      ghResolver: resolver,
      destinations,
      getAccountSession: () => session,
      apiTimeoutMs: 500,
      retryCommandStop: overrides?.retryCommandStop,
      fsHooks: overrides?.fsHooks,
    });

    const pickFor = async (windowId: number) => {
      const res = await destinations.chooseDestination(windowId, {
        chooseDirectory: async () => parentDir,
      });
      if (!res.ok || !res.value) throw new Error('Expected destination');
      return res.value;
    };

    const grantOwner = (
      windowId: number,
      opts?: Partial<OwnerChoiceGrant>,
    ): OwnerChoiceGrant => {
      const grant: OwnerChoiceGrant = {
        ownerWindowId: windowId,
        ownerChoiceId: 'oc-1',
        owner: 'octo',
        ownerKind: 'user',
        ownerId: 'U_1',
        actorId: 'U_1',
        login: 'octo',
        accountGeneration: 1,
        ...opts,
      };
      runner.registerOwnerChoices(windowId, [grant]);
      return grant;
    };

    return {
      runner,
      api,
      destinations,
      pickFor,
      grantOwner,
      setSession: (next: AccountSession | null) => {
        session = next;
      },
    };
  }

  it('passes beforeDispatch to createRepository: not-dispatched cancels cleanly without block, post-launch cancel classifies and suppresses clone', async () => {
    const dispatchEntered = deferred<void>();
    const releaseDispatch = deferred<GhCreateOutcome>();
    let cancelledPre = false;

    const createRepository = jest
      .fn<Promise<GhCreateOutcome>, [GhCreateInput, AbortSignal]>()
      .mockImplementationOnce(async (_input, beforeDispatch) => {
        // Cancel before dispatch is recorded.
        expect(beforeDispatch.aborted).toBe(true);
        cancelledPre = true;
        return { kind: 'not-dispatched', reason: 'cancelled' };
      })
      .mockImplementationOnce(async (_input, beforeDispatch) => {
        expect(beforeDispatch.aborted).toBe(false);
        dispatchEntered.resolve();
        return releaseDispatch.promise;
      });

    const { runner, pickFor, grantOwner } = setupRunner({
      api: { createRepository },
    });
    const dest = await pickFor(1);
    grantOwner(1);

    // 1) Pre-dispatch cancel: repository returns 404 while already aborted before create.
    const preStart = await runner.startOperation(1, {
      requestId: 'req-pre',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest.destinationId,
      expectedChildPath: join(dest.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    expect(preStart.ok).toBe(true);
    if (!preStart.ok) throw new Error('Expected start');
    await runner.cancelOperation(1, preStart.value.operationId);
    const afterPre = runner.getOperation(1, preStart.value.operationId);
    expect(afterPre?.record.state).toBe('cancelled');
    expect(cancelledPre).toBe(false); // Aborted in preflight before createRepository even needed to run.

    // Also test explicit not-dispatched outcome when abort fires right before dispatch.
    let op2Id = '';
    const cancelOp2 = () => {
      void r2.cancelOperation(1, op2Id);
    };
    const {
      runner: r2,
      pickFor: pick2,
      grantOwner: grant2,
    } = setupRunner({
      api: {
        createRepository: jest.fn(
          async (
            _input: GhCreateInput,
            beforeDispatch: AbortSignal,
          ): Promise<GhCreateOutcome> => {
            cancelOp2();
            expect(beforeDispatch.aborted).toBe(true);
            return { kind: 'not-dispatched', reason: 'cancelled' };
          },
        ),
      },
    });
    const dest2 = await pick2(1);
    grant2(1);
    const op2 = await r2.startOperation(1, {
      requestId: 'req-pre-2',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest2.destinationId,
      expectedChildPath: join(dest2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!op2.ok) throw new Error('Expected op2');
    op2Id = op2.value.operationId;
    // Wait for op2 to settle.
    await settled(r2, op2.value.operationId, 20);
    expect(r2.getOperation(1, op2.value.operationId)?.record.state).toBe(
      'cancelled',
    );
    // Key must NOT be blocked after not-dispatched!
    const op2Retry = await r2.startOperation(1, {
      requestId: 'req-pre-3',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest2.destinationId,
      expectedChildPath: join(dest2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    expect(op2Retry.ok).toBe(true);

    // 2) Cancel AFTER launch waits for classification, preserves confirmed remote, suppresses clone.
    const {
      runner: r3,
      pickFor: pick3,
      grantOwner: grant3,
    } = setupRunner({
      api: {
        createRepository: async () => {
          dispatchEntered.resolve();
          return releaseDispatch.promise;
        },
      },
    });
    const dest3 = await pick3(1);
    grant3(1);
    const op3 = await r3.startOperation(1, {
      requestId: 'req-post',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest3.destinationId,
      expectedChildPath: join(dest3.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!op3.ok) throw new Error('Expected op3');
    await dispatchEntered.promise;
    const cancelPromise = r3.cancelOperation(1, op3.value.operationId);
    // Must not resolve until createRepository finishes classification.
    releaseDispatch.resolve({
      kind: 'created',
      repository: {
        nodeId: 'R_99',
        ownerId: 'U_1',
        owner: 'octo',
        name: 'my-repo',
        visibility: 'private',
        url: 'https://github.com/octo/my-repo',
      },
      verifiedActorId: 'U_1',
    });
    const cancelled = await cancelPromise;
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) throw new Error('Expected record');
    expect(cancelled.value.state).toBe('cancelled');
    expect(cancelled.value.remote).toEqual({
      createdByPtah: true,
      repository: {
        nodeId: 'R_99',
        ownerId: 'U_1',
        owner: 'octo',
        name: 'my-repo',
        visibility: 'private',
        url: 'https://github.com/octo/my-repo',
      },
    });
    expect(existsSync(join(dest3.parentPath, 'my-repo'))).toBe(false);
  });

  it('detects identity drift, stale A->B->A generation, and lost org membership before dispatch', async () => {
    // Identity drift after final identity read
    const f1 = setupRunner({
      api: {
        identity: jest.fn(async () => ({
          kind: 'ok' as const,
          value: { login: 'other', nodeId: 'U_2' },
        })),
      },
    });
    const d1 = await f1.pickFor(1);
    f1.grantOwner(1);
    const op1 = await f1.runner.startOperation(1, {
      requestId: 'r-drift',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: d1.destinationId,
      expectedChildPath: join(d1.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!op1.ok) throw new Error('Expected op1');
    await settled(f1.runner, op1.value.operationId, 20);
    expect(
      f1.runner.getOperation(1, op1.value.operationId)?.record.failure?.code,
    ).toBe('identity-changed');
    expect(f1.api.createRepository).not.toHaveBeenCalled();

    // Stale A -> B -> A (generation changed from 1 to 3 even with same login/actorId)
    const f2 = setupRunner();
    const d2 = await f2.pickFor(1);
    f2.grantOwner(1, { accountGeneration: 1 });
    f2.setSession({ accountGeneration: 3, login: 'octo', actorId: 'U_1' });
    const op2 = await f2.runner.startOperation(1, {
      requestId: 'r-aba',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: d2.destinationId,
      expectedChildPath: join(d2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    expect(op2).toEqual({ ok: false, failure: { code: 'identity-changed' } });

    // Lost org membership
    const f3 = setupRunner({
      api: {
        activeMembership: jest.fn(async () => ({
          kind: 'ok' as const,
          value: { active: false, ownerId: 'ORG_1' },
        })),
      },
    });
    const d3 = await f3.pickFor(1);
    f3.grantOwner(1, {
      ownerChoiceId: 'oc-org',
      owner: 'my-org',
      ownerKind: 'organization',
      ownerId: 'ORG_1',
    });
    const op3 = await f3.runner.startOperation(1, {
      requestId: 'r-mem',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: d3.destinationId,
      expectedChildPath: join(d3.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'my-org',
      ownerChoiceId: 'oc-org',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!op3.ok) throw new Error('Expected op3');
    await settled(f3.runner, op3.value.operationId, 20);
    expect(
      f3.runner.getOperation(1, op3.value.operationId)?.record.failure?.code,
    ).toBe('owner-denied');
    expect(f3.api.createRepository).not.toHaveBeenCalled();
  });

  it('blocks same org/name across accounts and windows, re-presents dismissed owner work, and enforces reconciliation outcomes', async () => {
    const createRepository = jest
      .fn<Promise<GhCreateOutcome>, [GhCreateInput, AbortSignal]>()
      .mockResolvedValueOnce({
        kind: 'unconfirmed',
        repositoryId: 'R_10',
        verifiedActorId: 'U_1',
        contradiction: false,
      });

    let repoResult: GhApiResult<GhRepository> = { kind: 'http', status: 404 };
    const { runner, api, pickFor, grantOwner, setSession } = setupRunner({
      api: {
        createRepository,
        repository: jest.fn(async () => repoResult),
      },
    });
    const dest1 = await pickFor(1);
    grantOwner(1, {
      ownerChoiceId: 'oc-org',
      owner: 'SharedOrg',
      ownerKind: 'organization',
      ownerId: 'ORG_1',
    });

    const first = await runner.startOperation(1, {
      requestId: 'req-1',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest1.destinationId,
      expectedChildPath: join(dest1.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'SharedOrg',
      ownerChoiceId: 'oc-org',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!first.ok) throw new Error('Expected start');
    await settled(runner, first.value.operationId, 20);
    expect(runner.getOperation(1, first.value.operationId)?.record.state).toBe(
      'unconfirmed',
    );

    // Other window receives generic refusal without identifiers.
    const dest2 = await pickFor(2);
    grantOwner(2, {
      ownerChoiceId: 'oc-org-2',
      owner: 'SharedOrg',
      ownerKind: 'organization',
      ownerId: 'ORG_1',
    });
    expect(
      await runner.startOperation(2, {
        requestId: 'req-2',
        expectedLogin: 'octo',
        accountGeneration: 1,
        destinationId: dest2.destinationId,
        expectedChildPath: join(dest2.parentPath, 'my-repo'),
        kind: 'create',
        owner: 'SharedOrg',
        ownerChoiceId: 'oc-org-2',
        name: 'my-repo',
        visibility: 'private',
      }),
    ).toEqual({ ok: false, failure: { code: 'create-unconfirmed' } });

    // Second account on window 1 is also blocked.
    setSession({ accountGeneration: 2, login: 'alice', actorId: 'U_2' });
    grantOwner(1, {
      ownerChoiceId: 'oc-alice',
      owner: 'sharedorg',
      ownerKind: 'organization',
      ownerId: 'ORG_1',
      actorId: 'U_2',
      login: 'alice',
      accountGeneration: 2,
    });
    expect(
      await runner.startOperation(1, {
        requestId: 'req-alice',
        expectedLogin: 'alice',
        accountGeneration: 2,
        destinationId: dest1.destinationId,
        expectedChildPath: join(dest1.parentPath, 'my-repo'),
        kind: 'create',
        owner: 'sharedorg',
        ownerChoiceId: 'oc-alice',
        name: 'my-repo',
        visibility: 'private',
      }),
    ).toMatchObject({ ok: false, failure: { code: 'create-unconfirmed' } });

    // Restore original account, dismiss operation, then try creating again -> re-presents dismissed record!
    setSession({ accountGeneration: 1, login: 'octo', actorId: 'U_1' });
    grantOwner(1, {
      ownerChoiceId: 'oc-org',
      owner: 'SharedOrg',
      ownerKind: 'organization',
      ownerId: 'ORG_1',
    });
    expect(runner.dismissOperation(1, first.value.operationId)).toEqual({
      dismissed: true,
    });
    expect(runner.getOperation(1, first.value.operationId)).toBeNull();
    const conflict = await runner.startOperation(1, {
      requestId: 'req-conflict',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest1.destinationId,
      expectedChildPath: join(dest1.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'SharedOrg',
      ownerChoiceId: 'oc-org',
      name: 'my-repo',
      visibility: 'private',
    });
    expect(conflict).toEqual({
      ok: false,
      failure: {
        code: 'create-unconfirmed',
        repository: { owner: 'SharedOrg', name: 'my-repo' },
        operationId: first.value.operationId,
      },
    });
    expect(runner.getOperation(1, first.value.operationId)).not.toBeNull();

    // Check created -> same ID wrong visibility => namesake, block kept, never credited!
    repoResult = {
      kind: 'ok',
      value: {
        nodeId: 'R_10',
        ownerId: 'ORG_1',
        owner: 'SharedOrg',
        name: 'my-repo',
        url: 'https://github.com/SharedOrg/my-repo',
        visibility: 'public',
        canPush: true,
        empty: true,
        pushedAt: null,
      },
    };
    const checkedMismatch = await runner.checkCreated(
      1,
      first.value.operationId,
    );
    expect(checkedMismatch.ok).toBe(true);
    if (!checkedMismatch.ok) throw new Error('Expected check result');
    expect(checkedMismatch.value.createCheck).toBe('namesake');
    expect(checkedMismatch.value.remote).toBeUndefined();

    // Check created -> matching ID and visibility => created, uncertainty released, clone-created works without create dispatch!
    repoResult = {
      kind: 'ok',
      value: {
        ...repoResult.value,
        visibility: 'private',
      },
    };
    const checkedMatch = await runner.checkCreated(1, first.value.operationId);
    expect(checkedMatch.ok).toBe(true);
    if (!checkedMatch.ok) throw new Error('Expected match');
    expect(checkedMatch.value.createCheck).toBe('created');
    expect(checkedMatch.value.remote?.createdByPtah).toBe(true);

    // Clone-created clones without calling createRepository again.
    const destClone = await pickFor(1);
    const cloneOnly = await runner.startOperation(1, {
      requestId: 'req-clone-created',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: destClone.destinationId,
      expectedChildPath: join(destClone.parentPath, 'my-repo'),
      kind: 'clone-created',
      operationId: first.value.operationId,
    });
    expect(cloneOnly.ok).toBe(true);
    if (!cloneOnly.ok) throw new Error('Expected cloneOnly');
    await settled(runner, cloneOnly.value.operationId, 30);
    expect(api.createRepository).toHaveBeenCalledTimes(1);
    expect(
      runner.getOperation(1, cloneOnly.value.operationId)?.record.state,
    ).toBe('succeeded');
  });

  it('handles missing proof, delayed server success after retry-allowed, and one-shot explicit retry losing the name race', async () => {
    // Missing proof: unconfirmed without verifiedActorId, then repo appears => namesake!
    let repoRes: GhApiResult<GhRepository> = { kind: 'http', status: 404 };
    const f1 = setupRunner({
      api: {
        repository: jest.fn(async () => repoRes),
        createRepository: jest.fn(async (): Promise<GhCreateOutcome> => ({
          kind: 'unconfirmed',
          repositoryId: 'R_50',
          contradiction: false,
        })),
      },
    });
    const d1 = await f1.pickFor(1);
    f1.grantOwner(1);
    const op1 = await f1.runner.startOperation(1, {
      requestId: 'req-mp',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: d1.destinationId,
      expectedChildPath: join(d1.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!op1.ok) throw new Error('Expected op1');
    await settled(f1.runner, op1.value.operationId, 20);
    repoRes = {
      kind: 'ok',
      value: {
        nodeId: 'R_50',
        ownerId: 'U_1',
        owner: 'octo',
        name: 'my-repo',
        url: 'https://github.com/octo/my-repo',
        visibility: 'private',
        canPush: true,
        empty: true,
        pushedAt: null,
      },
    };
    const checkedNoProof = await f1.runner.checkCreated(
      1,
      op1.value.operationId,
    );
    expect(checkedNoProof.ok).toBe(true);
    if (!checkedNoProof.ok) throw new Error('Expected check');
    expect(checkedNoProof.value.createCheck).toBe('namesake');
    expect(checkedNoProof.value.remote).toBeUndefined();

    // Delayed server success after retry-allowed + one-shot retry losing name race
    let repoRes2: GhApiResult<GhRepository> = { kind: 'http', status: 404 };
    const create2 = jest
      .fn<Promise<GhCreateOutcome>, [GhCreateInput, AbortSignal]>()
      .mockResolvedValueOnce({
        kind: 'unconfirmed',
        contradiction: false,
      })
      .mockResolvedValueOnce({
        kind: 'refused',
        code: 'name-taken',
      });

    const f2 = setupRunner({
      api: {
        repository: jest.fn(async () => repoRes2),
        createRepository: create2,
      },
    });
    const d2 = await f2.pickFor(1);
    f2.grantOwner(1);
    const first = await f2.runner.startOperation(1, {
      requestId: 'req-r1',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: d2.destinationId,
      expectedChildPath: join(d2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!first.ok) throw new Error('Expected first');
    await settled(f2.runner, first.value.operationId, 20);
    const check404 = await f2.runner.checkCreated(1, first.value.operationId);
    expect(check404.ok).toBe(true);
    const view = f2.runner.getOperation(1, first.value.operationId);
    expect(view?.record.createCheck).toBe('retry-allowed');
    expect(view?.retryId).toBeDefined();
    const retryId = view?.retryId as string;

    // Delayed server success happens before retry preflight => preflight sees repo and refuses with name-taken WITHOUT second createRepository!
    repoRes2 = {
      kind: 'ok',
      value: {
        nodeId: 'R_DELAYED',
        ownerId: 'U_1',
        owner: 'octo',
        name: 'my-repo',
        url: 'https://github.com/octo/my-repo',
        visibility: 'private',
        canPush: true,
        empty: true,
        pushedAt: null,
      },
    };
    const retryDelayed = await f2.runner.startOperation(1, {
      requestId: 'req-r2',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: d2.destinationId,
      expectedChildPath: join(d2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      retryId,
      name: 'my-repo',
      visibility: 'private',
    });
    if (!retryDelayed.ok) throw new Error('Expected retry start');
    await settled(f2.runner, retryDelayed.value.operationId, 20);
    expect(create2).toHaveBeenCalledTimes(1);
    expect(
      f2.runner.getOperation(1, retryDelayed.value.operationId)?.record.failure
        ?.code,
    ).toBe('name-taken');

    // RetryId was one-shot: reusing it is refused.
    expect(
      await f2.runner.startOperation(1, {
        requestId: 'req-r3',
        expectedLogin: 'octo',
        accountGeneration: 1,
        destinationId: d2.destinationId,
        expectedChildPath: join(d2.parentPath, 'my-repo'),
        kind: 'create',
        owner: 'octo',
        ownerChoiceId: 'oc-1',
        retryId,
        name: 'my-repo',
        visibility: 'private',
      }),
    ).toMatchObject({ ok: false, failure: { code: 'create-unconfirmed' } });

    // Now get a fresh retryId when 404, and lose the race on server => name-taken, block stays.
    repoRes2 = { kind: 'http', status: 404 };
    await f2.runner.checkCreated(1, first.value.operationId);
    const retryId2 = f2.runner.getOperation(
      1,
      first.value.operationId,
    )?.retryId;
    expect(retryId2).toBeDefined();
    const raceLoss = await f2.runner.startOperation(1, {
      requestId: 'req-r4',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: d2.destinationId,
      expectedChildPath: join(d2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      retryId: retryId2,
      name: 'my-repo',
      visibility: 'private',
    });
    if (!raceLoss.ok) throw new Error('Expected raceLoss');
    await settled(f2.runner, raceLoss.value.operationId, 20);
    expect(create2).toHaveBeenCalledTimes(2);
    expect(
      f2.runner.getOperation(1, raceLoss.value.operationId)?.record.failure
        ?.code,
    ).toBe('name-taken');
  });

  it('retains running slot and stage on stop-failed until retry confirms, and deletes nothing on terminateAll', async () => {
    const gitState = makeGitProcesses({
      hangClone: true,
      unconfirmedFirstStop: true,
    });
    const { runner, pickFor, grantOwner } = setupRunner({
      processes: gitState.processes,
    });
    const dest = await pickFor(1);
    grantOwner(1);

    const started = await runner.startOperation(1, {
      requestId: 'req-stop',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest.destinationId,
      expectedChildPath: join(dest.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!started.ok) throw new Error('Expected start');
    await until(() => !!gitState.resolveEnd, 30);

    const firstCancel = await runner.cancelOperation(
      1,
      started.value.operationId,
    );
    expect(firstCancel.ok).toBe(true);
    if (!firstCancel.ok) throw new Error('Expected cancel record');
    expect(firstCancel.value.state).toBe('stop-failed');
    expect(firstCancel.value.retainedPath).toBeDefined();
    const stagePath = firstCancel.value.retainedPath as string;
    expect(existsSync(stagePath)).toBe(true);
    expect(runner.isBusy()).toBe(true);

    // Retry cancel confirms and removes incomplete stage.
    const secondCancel = runner.cancelOperation(1, started.value.operationId);
    await new Promise((r) => setTimeout(r, 10));
    gitState.resolveStop?.('confirmed');
    const resolvedCancel = await secondCancel;
    expect(resolvedCancel.ok).toBe(true);
    if (!resolvedCancel.ok) throw new Error('Expected resolved');
    expect(resolvedCancel.value.state).toBe('cancelled');
    expect(runner.isBusy()).toBe(false);
    expect(existsSync(stagePath)).toBe(false);

    // terminateAll deletes nothing!
    const gitHang = makeGitProcesses({ hangClone: true });
    const f2 = setupRunner({ processes: gitHang.processes });
    const dest2 = await f2.pickFor(1);
    f2.grantOwner(1);
    const op2 = await f2.runner.startOperation(1, {
      requestId: 'req-quit',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest2.destinationId,
      expectedChildPath: join(dest2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!op2.ok) throw new Error('Expected op2');
    await until(() => !!gitHang.resolveEnd, 30);

    const termPromise = f2.runner.terminateAll();
    await new Promise((r) => setTimeout(r, 10));
    gitHang.resolveStop?.('confirmed');
    expect(await termPromise).toBe('confirmed');
    const afterTerm = f2.runner.getOperation(1, op2.value.operationId)?.record;
    expect(afterTerm?.state).toBe('cancelled');
    expect(afterTerm?.retainedPath).toBeDefined();
    expect(existsSync(afterTerm?.retainedPath as string)).toBe(true);
  });

  it('handles clone target-changed, cancel in resolve stage, org actor mismatch after create, and window destruction isolation', async () => {
    // Clone target-changed when GitHub canonical casing differs from displayed path
    const fClone = setupRunner({
      api: {
        repository: jest.fn(async (): Promise<GhApiResult<GhRepository>> => ({
          kind: 'ok',
          value: {
            nodeId: 'R_1',
            ownerId: 'U_1',
            owner: 'Octo',
            name: 'My-Repo',
            url: 'https://github.com/Octo/My-Repo',
            visibility: 'private',
            canPush: true,
            empty: false,
            pushedAt: '2026-01-01T00:00:00Z',
          },
        })),
      },
    });
    const dClone = await fClone.pickFor(1);
    const cloneOp = await fClone.runner.startOperation(1, {
      requestId: 'req-clone-tc',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dClone.destinationId,
      expectedChildPath: join(dClone.parentPath, 'my-repo'),
      kind: 'clone',
      repository: 'octo/my-repo',
    });
    if (!cloneOp.ok) throw new Error('Expected cloneOp');
    await settled(fClone.runner, cloneOp.value.operationId, 20);
    expect(
      fClone.runner.getOperation(1, cloneOp.value.operationId)?.record.failure,
    ).toMatchObject({
      code: 'target-changed',
      repository: { owner: 'Octo', name: 'My-Repo' },
      childPath: join(dClone.parentPath, 'My-Repo'),
    });

    // Cancel during resolve stage of clone
    const repoHold = deferred<GhApiResult<GhRepository>>();
    const fCancel = setupRunner({
      api: { repository: jest.fn(() => repoHold.promise) },
    });
    const dCancel = await fCancel.pickFor(1);
    const cOp = await fCancel.runner.startOperation(1, {
      requestId: 'req-clone-cancel',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dCancel.destinationId,
      expectedChildPath: join(dCancel.parentPath, 'my-repo'),
      kind: 'clone',
      repository: 'octo/my-repo',
    });
    if (!cOp.ok) throw new Error('Expected cOp');
    const cPromise = fCancel.runner.cancelOperation(1, cOp.value.operationId);
    repoHold.resolve({ kind: 'cancelled' });
    const cRes = await cPromise;
    expect(cRes.ok).toBe(true);
    if (cRes.ok) expect(cRes.value.state).toBe('cancelled');

    // Organization create where post-create identity check detects actor switch
    const idFn = jest
      .fn<
        Promise<GhApiResult<{ login: string; nodeId: string }>>,
        [AbortSignal]
      >()
      .mockResolvedValueOnce({
        kind: 'ok',
        value: { login: 'octo', nodeId: 'U_1' },
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        value: { login: 'other', nodeId: 'U_OTHER' },
      });
    const fOrg = setupRunner({ api: { identity: idFn } });
    const dOrg = await fOrg.pickFor(1);
    fOrg.grantOwner(1, {
      ownerChoiceId: 'oc-org',
      owner: 'my-org',
      ownerKind: 'organization',
      ownerId: 'ORG_1',
    });
    const orgOp = await fOrg.runner.startOperation(1, {
      requestId: 'req-org-drift',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dOrg.destinationId,
      expectedChildPath: join(dOrg.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'my-org',
      ownerChoiceId: 'oc-org',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!orgOp.ok) throw new Error('Expected orgOp');
    await settled(fOrg.runner, orgOp.value.operationId, 20);
    const orgAfter = fOrg.runner.getOperation(
      1,
      orgOp.value.operationId,
    )?.record;
    expect(orgAfter?.state).toBe('unconfirmed');
    expect(orgAfter?.createCheck).toBe('namesake');
    expect(orgAfter?.remote).toBeUndefined();

    // Window destruction revokes grants and hides old records while keeping block
    fOrg.runner.handleWindowDestroyed(1);
    expect(fOrg.runner.getOperations(1)).toEqual([]);
    expect(fOrg.runner.getOperations(2)).toEqual([]);
    const dWin2 = await fOrg.pickFor(2);
    fOrg.grantOwner(2, {
      ownerChoiceId: 'oc-org-2',
      owner: 'my-org',
      ownerKind: 'organization',
      ownerId: 'ORG_1',
    });
    expect(
      await fOrg.runner.startOperation(2, {
        requestId: 'req-win2-blocked',
        expectedLogin: 'octo',
        accountGeneration: 1,
        destinationId: dWin2.destinationId,
        expectedChildPath: join(dWin2.parentPath, 'my-repo'),
        kind: 'create',
        owner: 'my-org',
        ownerChoiceId: 'oc-org-2',
        name: 'my-repo',
        visibility: 'private',
      }),
    ).toEqual({ ok: false, failure: { code: 'create-unconfirmed' } });
  });

  it('keeps slot and offers Retry stop on unconfirmed gh stop in resolve and create (S1)', async () => {
    // Resolve stage stop-failed keeps slot until retryCommandStop confirms.
    const resolveStop = deferred<GhApiResult<GhRepository>>();
    let retryResult = false;
    const f1 = setupRunner({
      api: { repository: jest.fn(() => resolveStop.promise) },
      retryCommandStop: jest.fn(async () => retryResult),
    });
    const d1 = await f1.pickFor(1);
    const op1 = await f1.runner.startOperation(1, {
      requestId: 'req-s1-resolve',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: d1.destinationId,
      expectedChildPath: join(d1.parentPath, 'my-repo'),
      kind: 'clone',
      repository: 'octo/my-repo',
    });
    if (!op1.ok) throw new Error('Expected op1');
    const cancel1 = f1.runner.cancelOperation(1, op1.value.operationId);
    resolveStop.resolve({ kind: 'stop-failed' });
    const res1 = await cancel1;
    expect(res1).toMatchObject({ ok: true, value: { state: 'stop-failed' } });
    expect(f1.runner.isBusy()).toBe(true);
    expect(
      await f1.runner.startOperation(1, {
        requestId: 'req-s1-busy',
        expectedLogin: 'octo',
        accountGeneration: 1,
        destinationId: d1.destinationId,
        expectedChildPath: join(d1.parentPath, 'other'),
        kind: 'clone',
        repository: 'octo/other',
      }),
    ).toEqual({ ok: false, failure: { code: 'busy' } });

    retryResult = true;
    const retried1 = await f1.runner.cancelOperation(1, op1.value.operationId);
    expect(retried1).toMatchObject({ ok: true, value: { state: 'cancelled' } });
    expect(f1.runner.isBusy()).toBe(false);

    // Create stage unconfirmed with stopFailed: true transitions to unconfirmed (not cancelled) after retry confirms.
    let retryCreate = false;
    const f2 = setupRunner({
      api: {
        createRepository: jest.fn(async () => ({
          kind: 'unconfirmed' as const,
          repositoryId: 'R_STOP',
          contradiction: false,
          stopFailed: true,
        })),
      },
      retryCommandStop: jest.fn(async () => retryCreate),
    });
    const d2 = await f2.pickFor(1);
    f2.grantOwner(1);
    const op2 = await f2.runner.startOperation(1, {
      requestId: 'req-s1-create',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: d2.destinationId,
      expectedChildPath: join(d2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!op2.ok) throw new Error('Expected op2');
    await settled(f2.runner, op2.value.operationId, 20);
    expect(f2.runner.getOperation(1, op2.value.operationId)?.record.state).toBe(
      'stop-failed',
    );
    expect(f2.runner.isBusy()).toBe(true);

    retryCreate = true;
    const retried2 = await f2.runner.cancelOperation(1, op2.value.operationId);
    expect(retried2).toMatchObject({
      ok: true,
      value: {
        state: 'unconfirmed',
        createCheck: 'unknown',
        failure: { code: 'create-unconfirmed' },
      },
    });
    expect(f2.runner.isBusy()).toBe(false);
  });

  it('keeps retainedPath after a retried stop of a post-clone check (S2)', async () => {
    let call = 0;
    const stopGate = deferred<'confirmed' | 'unconfirmed'>();
    const endGate = deferred<{ kind: 'closed'; code: number | null }>();
    const stdoutPipe = new PassThrough();
    const stderrPipe = new PassThrough();
    let stopCount = 0;

    const processes: GhProcessPort = {
      start(input) {
        call++;
        if (call === 1) {
          return {
            stdout: (async function* () {
              yield Buffer.from('https://github.com/octo/my-repo.git\n');
            })(),
            stderr: (async function* () {
              // empty
            })(),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        if (call === 2) {
          mkdirSync(join(input.cwd, '.git'));
          writeFileSync(join(input.cwd, 'README.md'), 'repo\n');
          return {
            stdout: (async function* () {
              // empty
            })(),
            stderr: (async function* () {
              // empty
            })(),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        return {
          stdout: stdoutPipe,
          stderr: stderrPipe,
          end: endGate.promise,
          stop: () => {
            stopCount++;
            if (stopCount === 1) return Promise.resolve('unconfirmed');
            return stopGate.promise;
          },
        };
      },
      terminateAll: async () => 'confirmed',
      retryFenced: async () => 'confirmed',
    };

    const { runner, api, pickFor } = setupRunner({ processes });
    api.repository = jest.fn(async () => ({
      kind: 'ok' as const,
      value: {
        nodeId: 'R_1',
        ownerId: 'U_1',
        owner: 'octo',
        name: 'my-repo',
        url: 'https://github.com/octo/my-repo',
        visibility: 'private' as const,
        canPush: true,
        empty: false,
        pushedAt: null,
      },
    }));
    const dest = await pickFor(1);
    const op = await runner.startOperation(1, {
      requestId: 'req-s2',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest.destinationId,
      expectedChildPath: join(dest.parentPath, 'my-repo'),
      kind: 'clone',
      repository: 'octo/my-repo',
    });
    if (!op.ok) throw new Error('Expected op');
    while (call < 3) await new Promise((r) => setTimeout(r, 5));

    const firstCancel = await runner.cancelOperation(1, op.value.operationId);
    expect(firstCancel).toMatchObject({
      ok: true,
      value: { state: 'stop-failed' },
    });
    const stagePath = firstCancel.ok
      ? firstCancel.value.retainedPath
      : undefined;
    expect(stagePath).toBeDefined();

    const secondCancel = runner.cancelOperation(1, op.value.operationId);
    await new Promise((r) => setTimeout(r, 10));
    stdoutPipe.end();
    stderrPipe.end();
    endGate.resolve({ kind: 'closed', code: null });
    stopGate.resolve('confirmed');
    const finalCancel = await secondCancel;
    expect(finalCancel).toMatchObject({
      ok: true,
      value: { state: 'cancelled', retainedPath: stagePath },
    });
    expect(existsSync(join(stagePath as string, 'README.md'))).toBe(true);
  });

  it('calls processes.terminateAll synchronously on shutdown while create is in flight and keeps create unconfirmed (S3)', async () => {
    const createGate = deferred<GhCreateOutcome>();
    const events: string[] = [];
    const processes: GhProcessPort = {
      start: jest.fn(),
      terminateAll: jest.fn(async () => {
        events.push('processes.terminateAll');
        createGate.resolve({ kind: 'unconfirmed', contradiction: false });
        return 'confirmed' as const;
      }),
      retryFenced: async () => 'confirmed',
    };
    const { runner, pickFor, grantOwner } = setupRunner({
      processes,
      api: {
        createRepository: jest.fn(async () => {
          events.push('createRepository:start');
          const res = await createGate.promise;
          events.push('createRepository:end');
          return res;
        }),
      },
    });
    const dest = await pickFor(1);
    grantOwner(1);
    const op = await runner.startOperation(1, {
      requestId: 'req-s3',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest.destinationId,
      expectedChildPath: join(dest.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!op.ok) throw new Error('Expected op');
    await until(() => events.length > 0, 20);

    const termPromise = runner.terminateAll();
    expect(processes.terminateAll).toHaveBeenCalledTimes(1);
    expect(events[1]).toBe('processes.terminateAll');
    await expect(termPromise).resolves.toBe('confirmed');
    expect(runner.getOperation(1, op.value.operationId)?.record.state).toBe(
      'unconfirmed',
    );
  });

  it('prepares and checks stage before create dispatch, accepts no-chmod volumes, and refuses create when stage fails (S4, X2)', async () => {
    // Unusable stage (chmod fails) stops before createRepository.
    const fFail = setupRunner({
      fsHooks: {
        chmod: async () => {
          throw Object.assign(new Error('perm'), { code: 'EPERM' });
        },
      },
    });
    const dFail = await fFail.pickFor(1);
    fFail.grantOwner(1);
    const opFail = await fFail.runner.startOperation(1, {
      requestId: 'req-s4-fail',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dFail.destinationId,
      expectedChildPath: join(dFail.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!opFail.ok) throw new Error('Expected opFail');
    await settled(fFail.runner, opFail.value.operationId, 30);
    expect(fFail.api.createRepository).not.toHaveBeenCalled();
    expect(
      fFail.runner.getOperation(1, opFail.value.operationId)?.record,
    ).toMatchObject({
      state: 'failed',
      failure: { code: 'destination-not-writable' },
    });

    // Volume ignoring chmod (0777) still creates and clones when owner/identity/parent match.
    const fNoChmod = setupRunner({
      fsHooks: {
        chmod: async () => undefined,
        lstat: async (p, opts) => {
          const st = await lstat(p, opts);
          if (String(p).includes('.ptah-clone-')) {
            return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
              mode: (st.mode & ~BigInt(0o777)) | BigInt(0o777),
            });
          }
          return st;
        },
      },
    });
    const dOk = await fNoChmod.pickFor(1);
    fNoChmod.grantOwner(1);
    const opOk = await fNoChmod.runner.startOperation(1, {
      requestId: 'req-s4-ok',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dOk.destinationId,
      expectedChildPath: join(dOk.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!opOk.ok) throw new Error('Expected opOk');
    await settled(fNoChmod.runner, opOk.value.operationId, 40);
    expect(
      fNoChmod.runner.getOperation(1, opOk.value.operationId)?.record.state,
    ).toBe('succeeded');
    expect(
      lstatSync(join(dOk.parentPath, 'my-repo', 'README.md')),
    ).toBeDefined();
  });

  it('maps api-failed preflight in not-dispatched (M2), aborts start if window destroyed during verifyDestination (M6), retries ownerless stop-failed (M7), and handles minors 1 & 2', async () => {
    // M2: api-failed maps to network instead of gh-missing.
    const fM2 = setupRunner({
      api: {
        createRepository: jest.fn(async () => ({
          kind: 'not-dispatched' as const,
          reason: 'api-failed' as const,
          failure: { kind: 'network' as const },
        })),
      },
    });
    const dM2 = await fM2.pickFor(1);
    fM2.grantOwner(1);
    const opM2 = await fM2.runner.startOperation(1, {
      requestId: 'req-m2',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dM2.destinationId,
      expectedChildPath: join(dM2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!opM2.ok) throw new Error('Expected opM2');
    await settled(fM2.runner, opM2.value.operationId, 30);
    expect(
      fM2.runner.getOperation(1, opM2.value.operationId)?.record,
    ).toMatchObject({
      state: 'failed',
      failure: { code: 'network' },
    });

    // M6: window destroyed while verifyDestination is awaiting prevents start and createRepository.
    const verifyGate = deferred<void>();
    const fM6 = setupRunner();
    const dM6 = await fM6.pickFor(1);
    fM6.grantOwner(1);
    jest
      .spyOn(fM6.destinations, 'verifyDestination')
      .mockImplementation(async () => {
        await verifyGate.promise;
        return {
          ok: true,
          parent: { realPath: parentDir, dev: BigInt(1), ino: BigInt(1) },
          childPath: join(dM6.parentPath, 'my-repo'),
        };
      });
    const pendingM6 = fM6.runner.startOperation(1, {
      requestId: 'req-m6',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dM6.destinationId,
      expectedChildPath: join(dM6.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    fM6.runner.handleWindowDestroyed(1);
    verifyGate.resolve();
    expect(await pendingM6).toEqual({
      ok: false,
      failure: { code: 'unexpected' },
    });
    expect(fM6.api.createRepository).not.toHaveBeenCalled();

    // M7: ownerless stop-failed is retried on window destruction and before a new window start, invisibly.
    const gitM7 = makeGitProcesses({
      hangClone: true,
      unconfirmedFirstStop: true,
    });
    const fM7 = setupRunner({ processes: gitM7.processes });
    const dM7a = await fM7.pickFor(1);
    fM7.grantOwner(1);
    const opM7 = await fM7.runner.startOperation(1, {
      requestId: 'req-m7-1',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dM7a.destinationId,
      expectedChildPath: join(dM7a.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!opM7.ok) throw new Error('Expected opM7');
    await until(() => !!gitM7.resolveEnd, 30);
    await fM7.runner.cancelOperation(1, opM7.value.operationId);
    expect(
      fM7.runner.getOperation(1, opM7.value.operationId)?.record.state,
    ).toBe('stop-failed');
    // Destroy window 1: triggers host retry. Resolve stop to confirmed.
    fM7.runner.handleWindowDestroyed(1);
    await new Promise((r) => setTimeout(r, 10));
    gitM7.resolveStop?.('confirmed');
    await until(() => !fM7.runner.isBusy(), 20);
    expect(fM7.runner.isBusy()).toBe(false);
    expect(fM7.runner.getOperations(2)).toEqual([]);

    const dM7b = await fM7.pickFor(2);
    const opM7b = await fM7.runner.startOperation(2, {
      requestId: 'req-m7-2',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dM7b.destinationId,
      expectedChildPath: join(dM7b.parentPath, 'other-repo'),
      kind: 'clone',
      repository: 'octo/other-repo',
    });
    expect(opM7b.ok).toBe(true);

    // Minor 1: exception after create dispatch records unconfirmed and keeps owner/name block.
    const fMin1 = setupRunner({
      api: {
        createRepository: jest.fn(async () => {
          throw new Error('post-dispatch boom');
        }),
      },
    });
    const dMin1 = await fMin1.pickFor(1);
    fMin1.grantOwner(1);
    const opMin1 = await fMin1.runner.startOperation(1, {
      requestId: 'req-min1',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dMin1.destinationId,
      expectedChildPath: join(dMin1.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!opMin1.ok) throw new Error('Expected opMin1');
    await settled(fMin1.runner, opMin1.value.operationId, 30);
    expect(
      fMin1.runner.getOperation(1, opMin1.value.operationId)?.record,
    ).toMatchObject({
      state: 'unconfirmed',
      createCheck: 'unknown',
      failure: { code: 'create-unconfirmed' },
    });
    expect(fMin1.runner.isBusy()).toBe(false);

    // Minor 2: checkCreated refuses a confirmed succeeded create and preserves remote.
    const fMin2 = setupRunner();
    const dMin2 = await fMin2.pickFor(1);
    fMin2.grantOwner(1);
    const opMin2 = await fMin2.runner.startOperation(1, {
      requestId: 'req-min2',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dMin2.destinationId,
      expectedChildPath: join(dMin2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!opMin2.ok) throw new Error('Expected opMin2');
    await settled(fMin2.runner, opMin2.value.operationId, 40);
    expect(
      fMin2.runner.getOperation(1, opMin2.value.operationId)?.record.state,
    ).toBe('succeeded');
    expect(
      await fMin2.runner.checkCreated(1, opMin2.value.operationId),
    ).toEqual({ ok: false, failure: { code: 'unexpected' } });
    expect(
      fMin2.runner.getOperation(1, opMin2.value.operationId)?.record.remote,
    ).toBeDefined();
  });

  it('refuses a second checkCreated once createCheck is created (minor 2 rest) and does not wait past unconfirmed terminateAll (N9)', async () => {
    // Minor 2 rest: unconfirmed create -> checkCreated sets created -> visibility changes -> second checkCreated is refused and remote stays intact.
    let vis: 'private' | 'public' = 'private';
    const fMin2 = setupRunner({
      api: {
        createRepository: jest.fn(async () => ({
          kind: 'unconfirmed' as const,
          repositoryId: 'R_CREATED',
          verifiedActorId: 'U_1',
          contradiction: false,
        })),
        repository: jest.fn(async (ref) => {
          if ('owner' in ref) {
            return { kind: 'http' as const, status: 404 };
          }
          return {
            kind: 'ok' as const,
            value: {
              nodeId: 'R_CREATED',
              ownerId: 'U_1',
              owner: 'octo',
              name: 'my-repo',
              url: 'https://github.com/octo/my-repo',
              visibility: vis,
              canPush: true,
              empty: true,
              pushedAt: null,
            },
          };
        }),
      },
    });
    const dMin2 = await fMin2.pickFor(1);
    fMin2.grantOwner(1);
    const opMin2 = await fMin2.runner.startOperation(1, {
      requestId: 'req-min2-rest',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dMin2.destinationId,
      expectedChildPath: join(dMin2.parentPath, 'my-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private',
    });
    if (!opMin2.ok) throw new Error('Expected opMin2');
    await settled(fMin2.runner, opMin2.value.operationId, 30);

    const firstCheck = await fMin2.runner.checkCreated(
      1,
      opMin2.value.operationId,
    );
    expect(firstCheck).toMatchObject({
      ok: true,
      value: { state: 'unconfirmed', createCheck: 'created' },
    });

    vis = 'public';
    const secondCheck = await fMin2.runner.checkCreated(
      1,
      opMin2.value.operationId,
    );
    expect(secondCheck).toEqual({
      ok: false,
      failure: { code: 'unexpected' },
    });
    const stored = fMin2.runner.getOperation(
      1,
      opMin2.value.operationId,
    )?.record;
    expect(stored?.createCheck).toBe('created');
    expect(stored?.remote?.repository.nodeId).toBe('R_CREATED');

    // N9: terminateAll stops waiting and keeps record unconfirmed when processes.terminateAll returns unconfirmed.
    const hangingCreate = deferred<GhCreateOutcome>();
    const processStop = deferred<'confirmed' | 'unconfirmed'>();
    const n9Processes: GhProcessPort = {
      start: jest.fn(),
      terminateAll: jest.fn(() => processStop.promise),
      retryFenced: async () => 'confirmed',
    };
    const createN9 = jest.fn(() => hangingCreate.promise);
    const fN9 = setupRunner({
      processes: n9Processes,
      api: {
        createRepository: createN9,
      },
    });
    const dN9 = await fN9.pickFor(1);
    fN9.grantOwner(1);
    const opN9 = await fN9.runner.startOperation(1, {
      requestId: 'req-n9',
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dN9.destinationId,
      expectedChildPath: join(dN9.parentPath, 'n9-repo'),
      kind: 'create',
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'n9-repo',
      visibility: 'private',
    });
    if (!opN9.ok) throw new Error('Expected opN9');
    await until(() => createN9.mock.calls.length > 0, 20);

    const termPromise = fN9.runner.terminateAll();
    processStop.resolve('unconfirmed');
    expect(await termPromise).toBe('unconfirmed');
    expect(
      fN9.runner.getOperation(1, opN9.value.operationId)?.record,
    ).toMatchObject({
      state: 'unconfirmed',
      createCheck: 'unknown',
      failure: { code: 'create-unconfirmed' },
    });
  });

  describe('work of a closed window', () => {
    const createInput = (
      dest: { destinationId: string; parentPath: string },
      requestId: string,
      retryId?: string,
    ) => ({
      requestId,
      expectedLogin: 'octo',
      accountGeneration: 1,
      destinationId: dest.destinationId,
      expectedChildPath: join(dest.parentPath, 'my-repo'),
      kind: 'create' as const,
      owner: 'octo',
      ownerChoiceId: 'oc-1',
      name: 'my-repo',
      visibility: 'private' as const,
      ...(retryId ? { retryId } : {}),
    });

    it('moves only the work of destroyed windows, and only to a window that exists', async () => {
      const f = setupRunner();
      const dest = await f.pickFor(1);
      f.grantOwner(1);
      const op = await f.runner.startOperation(1, createInput(dest, 'req-own'));
      if (!op.ok) throw new Error('Expected start');
      const { operationId } = op.value;
      await settled(f.runner, operationId, 20);

      expect(f.runner.adoptOwnerless(2)).toBe(false);
      expect(f.runner.getOperations(2)).toEqual([]);
      expect(f.runner.getOperations(1)).toHaveLength(1);

      f.runner.handleWindowDestroyed(1);
      f.runner.handleWindowDestroyed(3);
      expect(f.runner.adoptOwnerless(3)).toBe(false);
      expect(f.runner.adoptOwnerless(2)).toBe(true);
      expect(f.runner.adoptOwnerless(2)).toBe(false);
      expect(f.runner.getOperation(2, operationId)?.record).toMatchObject({
        ownerWindowId: 2,
        state: 'succeeded',
      });
      expect(f.runner.getOperation(1, operationId)).toBeNull();
    });

    it('never sends a create when its window closes during the preflight', async () => {
      const identityEntered = deferred<void>();
      const releaseIdentity = deferred<void>();
      const f = setupRunner({
        api: {
          identity: jest.fn(async () => {
            identityEntered.resolve();
            await releaseIdentity.promise;
            return {
              kind: 'ok' as const,
              value: { login: 'octo', nodeId: 'U_1' },
            };
          }),
        },
      });
      const dest = await f.pickFor(1);
      f.grantOwner(1);
      const op = await f.runner.startOperation(1, createInput(dest, 'req-pre'));
      if (!op.ok) throw new Error('Expected start');
      await identityEntered.promise;
      f.runner.handleWindowDestroyed(1);
      expect(f.runner.adoptOwnerless(2)).toBe(true);
      releaseIdentity.resolve();
      await until(() => !f.runner.isBusy(), 10);

      expect(f.api.createRepository).not.toHaveBeenCalled();
      expect(
        f.runner.getOperation(2, op.value.operationId)?.record,
      ).toMatchObject({ state: 'cancelled', createAttempts: [] });
      expect(readdirSync(parentDir)).toEqual([]);
    });

    it('stops a create that is not sent yet when its window closes, and frees the name', async () => {
      const entered = deferred<void>();
      const createRepository = jest
        .fn<Promise<GhCreateOutcome>, [GhCreateInput, AbortSignal]>()
        .mockImplementationOnce(async (_input, beforeDispatch) => {
          entered.resolve();
          await new Promise<void>((resolve) =>
            beforeDispatch.addEventListener('abort', () => resolve(), {
              once: true,
            }),
          );
          return { kind: 'not-dispatched', reason: 'cancelled' };
        })
        .mockResolvedValueOnce({ kind: 'refused', code: 'name-taken' });
      const f = setupRunner({ api: { createRepository } });
      const dest = await f.pickFor(1);
      f.grantOwner(1);
      const op = await f.runner.startOperation(1, createInput(dest, 'req-1'));
      if (!op.ok) throw new Error('Expected start');
      await entered.promise;
      f.runner.handleWindowDestroyed(1);
      f.runner.adoptOwnerless(2);
      await until(() => !f.runner.isBusy(), 10);
      expect(f.runner.getOperation(2, op.value.operationId)?.record.state).toBe(
        'cancelled',
      );
      expect(readdirSync(parentDir)).toEqual([]);

      const dest2 = await f.pickFor(2);
      f.grantOwner(2);
      expect(
        await f.runner.startOperation(2, createInput(dest2, 'req-2')),
      ).toMatchObject({ ok: true });
      await until(() => !f.runner.isBusy(), 10);
    });

    it('finishes the clone of a create that was sent before its window closed', async () => {
      const entered = deferred<void>();
      const release = deferred<void>();
      const f = setupRunner({
        api: {
          createRepository: jest.fn(
            async (input: GhCreateInput): Promise<GhCreateOutcome> => {
              entered.resolve();
              await release.promise;
              return {
                kind: 'created',
                repository: {
                  nodeId: 'R_1',
                  ownerId: input.ownerId,
                  owner: input.owner,
                  name: input.name,
                  visibility: input.visibility,
                  url: `https://github.com/${input.owner}/${input.name}`,
                },
                verifiedActorId: input.actorId,
              };
            },
          ),
        },
      });
      const dest = await f.pickFor(1);
      f.grantOwner(1);
      const op = await f.runner.startOperation(1, createInput(dest, 'req-1'));
      if (!op.ok) throw new Error('Expected start');
      await entered.promise;
      f.runner.handleWindowDestroyed(1);
      f.runner.adoptOwnerless(2);
      release.resolve();
      await until(() => !f.runner.isBusy(), 10);
      expect(
        f.runner.getOperation(2, op.value.operationId)?.record,
      ).toMatchObject({
        state: 'succeeded',
        remote: { createdByPtah: true },
      });
      expect(existsSync(join(parentDir, 'my-repo', 'README.md'))).toBe(true);
    });

    it.each(['before', 'during', 'after'] as const)(
      'gives the retry of an unconfirmed create to the next window when the window closes %s the check',
      async (moment) => {
        const createRepository = jest
          .fn<Promise<GhCreateOutcome>, [GhCreateInput, AbortSignal]>()
          .mockResolvedValue({ kind: 'unconfirmed', contradiction: false });
        const f = setupRunner({ api: { createRepository } });
        const dest = await f.pickFor(1);
        f.grantOwner(1);
        const op = await f.runner.startOperation(1, createInput(dest, 'req-1'));
        if (!op.ok) throw new Error('Expected start');
        const { operationId } = op.value;
        await settled(f.runner, operationId, 20);

        const closeWindow = () => {
          f.runner.handleWindowDestroyed(1);
          expect(f.runner.adoptOwnerless(2)).toBe(true);
        };
        if (moment === 'before') {
          closeWindow();
          expect(await f.runner.checkCreated(1, operationId)).toEqual({
            ok: false,
            failure: { code: 'unexpected' },
          });
          await f.runner.checkCreated(2, operationId);
        } else {
          const check = f.runner.checkCreated(1, operationId);
          if (moment === 'during') {
            closeWindow();
            // Window 2 joins the running check, so no older result can replace a newer one.
            expect(await f.runner.checkCreated(2, operationId)).toBe(
              await check,
            );
          }
          await check;
          if (moment === 'after') closeWindow();
        }
        const view = f.runner.getOperation(2, operationId);
        expect(view?.record.createCheck).toBe('retry-allowed');
        const retryId = view?.retryId;
        if (!retryId) throw new Error('Expected retryId');

        const dest2 = await f.pickFor(2);
        f.grantOwner(2);
        // The block now names the operation, because window 2 can see it.
        expect(
          await f.runner.startOperation(2, createInput(dest2, 'req-2')),
        ).toMatchObject({
          ok: false,
          failure: { code: 'create-unconfirmed', operationId },
        });
        expect(createRepository).toHaveBeenCalledTimes(1);
        expect(
          await f.runner.startOperation(
            2,
            createInput(dest2, 'req-3', retryId),
          ),
        ).toMatchObject({ ok: true });
        await until(() => !f.runner.isBusy(), 10);
        expect(createRepository).toHaveBeenCalledTimes(2);
      },
    );

    it('names the unconfirmed create after a window close cancels its retry', async () => {
      const retryEntered = deferred<void>();
      const createRepository = jest
        .fn<Promise<GhCreateOutcome>, [GhCreateInput, AbortSignal]>()
        .mockResolvedValueOnce({ kind: 'unconfirmed', contradiction: false })
        .mockImplementationOnce(async (_input, beforeDispatch) => {
          retryEntered.resolve();
          await new Promise<void>((resolve) =>
            beforeDispatch.addEventListener('abort', () => resolve(), {
              once: true,
            }),
          );
          return { kind: 'not-dispatched', reason: 'cancelled' };
        });
      const f = setupRunner({ api: { createRepository } });
      const dest = await f.pickFor(1);
      f.grantOwner(1);
      const first = await f.runner.startOperation(
        1,
        createInput(dest, 'req-1'),
      );
      if (!first.ok) throw new Error('Expected start');
      const { operationId } = first.value;
      await settled(f.runner, operationId, 20);
      await f.runner.checkCreated(1, operationId);
      const retryId = f.runner.getOperation(1, operationId)?.retryId;
      if (!retryId) throw new Error('Expected retryId');
      f.grantOwner(1);
      const retry = await f.runner.startOperation(
        1,
        createInput(dest, 'req-2', retryId),
      );
      if (!retry.ok) throw new Error('Expected retry');
      await retryEntered.promise;

      f.runner.handleWindowDestroyed(1);
      f.runner.adoptOwnerless(2);
      await until(() => !f.runner.isBusy(), 10);
      f.runner.dismissOperation(2, operationId);

      const dest2 = await f.pickFor(2);
      f.grantOwner(2);
      expect(
        await f.runner.startOperation(2, createInput(dest2, 'req-3')),
      ).toMatchObject({
        ok: false,
        failure: { code: 'create-unconfirmed', operationId },
      });
      expect(
        f.runner.getOperations(2).map((v) => v.record.operationId),
      ).toContain(operationId);
    });

    it('resets an access check that the closed window started, and keeps a finished one', async () => {
      const f = setupRunner();
      const dest = await f.pickFor(1);
      f.grantOwner(1);
      const op = await f.runner.startOperation(1, createInput(dest, 'req-1'));
      if (!op.ok) throw new Error('Expected start');
      const { operationId } = op.value;
      await settled(f.runner, operationId, 20);
      f.runner.updateAccess(1, operationId, 'checking', false);
      f.runner.handleWindowDestroyed(1);
      f.runner.adoptOwnerless(2);
      expect(f.runner.getOperation(2, operationId)?.record.access).toBe(
        'not-checked',
      );

      f.runner.updateAccess(2, operationId, 'needs-setup', true);
      f.runner.handleWindowDestroyed(2);
      f.runner.adoptOwnerless(3);
      expect(f.runner.getOperation(3, operationId)?.record).toMatchObject({
        access: 'needs-setup',
        questionOpen: false,
      });
    });
  });
});
