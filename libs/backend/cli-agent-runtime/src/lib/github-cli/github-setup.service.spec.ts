import { RepositoryOperationRunner } from './repository-operation-runner';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { SpawnedProcessHandle } from '@ptah-extension/platform-core';
import { GhExecutableResolver, GhUseLock } from './gh-executable-resolver';
import * as pathChecks from './gh-paths';
import { GhProcess } from './gh-process';
import * as catalog from './gh-release-catalog';
import type {
  ExternalPagePort,
  FolderPickerPort,
  GhProcessPort,
  GhRequestPort,
  GhResolution,
  GhResolverPort,
  MainWindowPort,
  OperationRecord,
  OwnedProcess,
  OwnerWindowId,
} from './github-ports';
import {
  GithubSetupService,
  type GithubSetupPush,
  type GithubStartOperationParams,
} from './github-setup.service';
import { SIGN_IN_DEVICE_ADDRESS } from './__fixtures__/gh-sign-in.fixtures';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function asyncBytes(chunks: readonly (string | Buffer)[]) {
  return (async function* () {
    for (const chunk of chunks) {
      yield typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    }
  })();
}

function httpReply(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): string {
  const headerLines = [`HTTP/1.1 ${status} OK`];
  for (const [k, v] of Object.entries(headers)) {
    headerLines.push(`${k}: ${v}`);
  }
  return `${headerLines.join('\r\n')}\r\n\r\n${JSON.stringify(body)}`;
}

const SYNTHETIC_TOKEN = ['tok', 'synth', '9f8e7d6c5b4a'].join('_');
const SYNTHETIC_SIGNED_URL =
  'https://release-assets.githubusercontent.com/dl?X-Amz-Signature=' +
  ['sig', 'synthetic', '001122'].join('_');
const SYNTHETIC_DEVICE_CODE = ['XY12', 'ZW34'].join('-');

const ORIGINAL_RELEASE = catalog.ghRelease('linux', 'x64');
if (!ORIGINAL_RELEASE) throw new Error('Expected linux/x64 release entry');
const ARCHIVE_BYTES = Buffer.from('synthetic-archive');
const GH_BINARY_BYTES = Buffer.from('synthetic-gh-binary');
const TEST_ASSET = {
  ...ORIGINAL_RELEASE,
  bytes: ARCHIVE_BYTES.length,
  sha256: sha256(ARCHIVE_BYTES),
};

type StartInput = Parameters<GhProcessPort['start']>[0];

interface Harness {
  root: string;
  installRoot: string;
  installBin: string;
  installExe: string;
  parentDir: string;
  service: GithubSetupService;
  lock: GhUseLock;
  processes: GhProcessPort & { terminateAll: jest.Mock };
  ghResolver: GhResolverPort & { setManagedBlocked: jest.Mock };
  gitResolver: GhResolverPort;
  mainWindow: MainWindowPort & {
    setMainWindow: (id: OwnerWindowId | null) => void;
    triggerReload: (id: OwnerWindowId) => void;
    triggerDestroyed: (id: OwnerWindowId) => void;
    setQueuedDelivery: (queued: boolean) => void;
    flushQueuedDeliveries: () => void;
  };
  folderPicker: FolderPickerPort;
  externalPage: ExternalPagePort;
  setActiveWorkspacePath: (p: string | null) => void;
  setRequestHandler: (handler: GhRequestPort['request']) => void;
  setProcessHandler: (handler: (input: StartInput) => OwnedProcess) => void;
  pushes: Array<{ ownerWindowId: OwnerWindowId; push: GithubSetupPush }>;
  chosenDirs: Array<string | null>;
  openedPages: Array<{ ownerWindowId: OwnerWindowId; url: string }>;
  shownFolders: Array<{ ownerWindowId: OwnerWindowId; path: string }>;
}

function createHarness(
  options: {
    installSupported?: boolean;
    apiTimeoutMs?: number;
    initialMainWindowId?: OwnerWindowId | null;
  } = {},
): Harness {
  const root = fs.mkdtempSync(join(tmpdir(), 'gh-facade-'));
  const installRoot = join(root, 'tools-gh');
  const installBin = join(installRoot, 'bin');
  fs.mkdirSync(installBin, { mode: 0o700, recursive: true });
  const installExe = join(installBin, 'gh');
  const parentDir = join(root, 'projects');
  fs.mkdirSync(parentDir, { mode: 0o700, recursive: true });

  const lock = new GhUseLock();
  let currentMainWindowId: OwnerWindowId | null =
    options.initialMainWindowId === undefined ? 1 : options.initialMainWindowId;
  let activeWorkspacePath: string | null = null;
  const reloadListeners = new Set<(id: OwnerWindowId) => void>();
  const destroyListeners = new Set<(id: OwnerWindowId) => void>();
  let docGeneration = 0;
  let queuedMode = false;
  let queuedCallbacks: Array<() => void> = [];

  const mainWindow: Harness['mainWindow'] = {
    mainWindowId: () => currentMainWindowId,
    captureDelivery: (ownerWindowId) => {
      const capturedGen = docGeneration;
      return (deliver) => {
        const invoke = () => {
          if (
            currentMainWindowId === ownerWindowId &&
            capturedGen === docGeneration
          ) {
            deliver();
          }
        };
        if (queuedMode) {
          queuedCallbacks.push(invoke);
        } else {
          invoke();
        }
      };
    },
    onReload: (listener) => {
      reloadListeners.add(listener);
      return () => reloadListeners.delete(listener);
    },
    onDestroyed: (listener) => {
      destroyListeners.add(listener);
      return () => destroyListeners.delete(listener);
    },
    setMainWindow: (id) => {
      currentMainWindowId = id;
      docGeneration++;
    },
    triggerReload: (id) => {
      docGeneration++;
      for (const listener of [...reloadListeners]) listener(id);
    },
    triggerDestroyed: (id) => {
      docGeneration++;
      if (currentMainWindowId === id) currentMainWindowId = null;
      for (const listener of [...destroyListeners]) listener(id);
    },
    setQueuedDelivery: (queued) => {
      queuedMode = queued;
    },
    flushQueuedDeliveries: () => {
      const batch = queuedCallbacks;
      queuedCallbacks = [];
      for (const fn of batch) fn();
    },
  };

  const chosenDirs: Array<string | null> = [];
  const shownFolders: Array<{ ownerWindowId: OwnerWindowId; path: string }> =
    [];
  const folderPicker: FolderPickerPort = {
    chooseDirectory: async () =>
      chosenDirs.length > 0 ? (chosenDirs.shift() ?? null) : parentDir,
    showFolder: async (ownerWindowId, path) => {
      shownFolders.push({ ownerWindowId, path });
      return true;
    },
  };

  const openedPages: Array<{ ownerWindowId: OwnerWindowId; url: string }> = [];
  const externalPage: ExternalPagePort = {
    open: async (ownerWindowId, url) => {
      openedPages.push({ ownerWindowId, url });
      return true;
    },
  };

  let requestHandler: GhRequestPort['request'] = async () => ({
    status: 200,
    body: asyncBytes([ARCHIVE_BYTES]),
  });
  const request: GhRequestPort = {
    request: (url, signal) => requestHandler(url, signal),
  };

  let processHandler: (input: StartInput) => OwnedProcess = () => ({
    stdout: asyncBytes(['']),
    stderr: asyncBytes(['']),
    end: Promise.resolve({ kind: 'closed', code: 0 }),
    stop: async () => 'confirmed',
  });
  const terminateAllMock = jest.fn(async () => 'confirmed' as const);
  const processes: Harness['processes'] = {
    start: (input) => processHandler(input),
    terminateAll: terminateAllMock,
    retryFenced: async () => 'confirmed',
  };

  const ghResolver: Harness['ghResolver'] = {
    resolve: jest.fn(async (): Promise<GhResolution> => ({
      kind: 'ready',
      path: '/usr/bin/gh',
      version: catalog.GH_VERSION,
      origin: 'user',
      guard: {},
    })),
    invalidate: jest.fn(),
    setManagedBlocked: jest.fn(),
  };
  const gitResolver: GhResolverPort = {
    resolve: jest.fn(async (): Promise<GhResolution> => ({
      kind: 'ready',
      path: '/usr/bin/git',
      version: '2.45.0',
      origin: 'user',
      guard: {},
    })),
    invalidate: jest.fn(),
  };

  const service = new GithubSetupService({
    processes,
    lock,
    ghResolver,
    gitResolver,
    request,
    mainWindow,
    folderPicker,
    externalPage,
    getActiveWorkspacePath: () => activeWorkspacePath,
    cwd: root,
    installSupported: options.installSupported ?? true,
    platform: 'linux',
    arch: 'x64',
    paths: { root: installRoot, bin: installBin, executable: installExe },
    addPath: jest.fn(() => true),
    apiTimeoutMs: options.apiTimeoutMs ?? 500,
  });

  const pushes: Harness['pushes'] = [];
  service.onChange((ownerWindowId, push) => {
    pushes.push({ ownerWindowId, push });
  });

  return {
    root,
    installRoot,
    installBin,
    installExe,
    parentDir,
    service,
    lock,
    processes,
    ghResolver,
    gitResolver,
    mainWindow,
    folderPicker,
    externalPage,
    setActiveWorkspacePath: (p) => {
      activeWorkspacePath = p;
    },
    setRequestHandler: (handler) => {
      requestHandler = handler;
    },
    setProcessHandler: (handler) => {
      processHandler = handler;
    },
    pushes,
    chosenDirs,
    openedPages,
    shownFolders,
  };
}

function makeFakeRepoHandler(options: {
  login?: string;
  nodeId?: string;
  orgs?: Array<{ login: string; node_id: string }>;
  canPush?: boolean;
  empty?: boolean;
  gitAuthFail?: boolean;
  foreignHelper?: boolean;
  notFoundRepos?: readonly string[];
  onSetupGit?: () => boolean;
  onCreate?: (
    input: StartInput,
  ) => OwnedProcess | { status: number; body: unknown };
}) {
  const login = options.login ?? 'alice';
  const nodeId = options.nodeId ?? 'USR_1';
  const canPush = options.canPush ?? true;
  const notFound = new Set(options.notFoundRepos ?? []);
  let gitSetupDone = false;
  let lastCloneUrl = `https://github.com/${login}/demo.git`;

  return (input: StartInput): OwnedProcess => {
    const { path, args, stdin } = input;
    if (basename(path) === 'gh') {
      if (args[0] === 'auth' && args[1] === 'status') {
        return {
          stdout: asyncBytes(['Logged in to github.com using keyring']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args[0] === 'auth' && args[1] === 'logout') {
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args[0] === 'auth' && args[1] === 'setup-git') {
        const ok = options.onSetupGit ? options.onSetupGit() : true;
        if (ok) gitSetupDone = true;
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: ok ? 0 : 1 }),
          stop: async () => 'confirmed',
        };
      }
      if (args[0] === 'api' && args[1] === 'graphql') {
        const parsed = stdin
          ? (JSON.parse(String(stdin)) as {
              query?: string;
              variables?: Record<string, unknown>;
            })
          : {};
        if (parsed.query?.includes('createRepository')) {
          if (options.onCreate) {
            const custom = options.onCreate(input);
            if ('end' in custom) return custom;
            return {
              stdout: asyncBytes([httpReply(custom.status, custom.body)]),
              stderr: asyncBytes(['']),
              end: Promise.resolve({ kind: 'closed', code: 0 }),
              stop: async () => 'confirmed',
            };
          }
          const vars = (parsed.variables?.['input'] ?? {}) as {
            name?: string;
            visibility?: string;
            ownerId?: string;
            clientMutationId?: string;
          };
          return {
            stdout: asyncBytes([
              httpReply(200, {
                data: {
                  createRepository: {
                    clientMutationId: vars.clientMutationId,
                    repository: {
                      id: 'REPO_CREATED',
                      name: vars.name ?? 'app',
                      nameWithOwner: `${login}/${vars.name ?? 'app'}`,
                      visibility: vars.visibility ?? 'PRIVATE',
                      url: `https://github.com/${login}/${vars.name ?? 'app'}`,
                      owner: {
                        id: vars.ownerId ?? nodeId,
                        login,
                        __typename: 'User',
                        isViewer: true,
                      },
                    },
                  },
                },
              }),
            ]),
            stderr: asyncBytes(['']),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        return {
          stdout: asyncBytes([
            httpReply(200, {
              data: {
                node: {
                  id: 'REPO_1',
                  name: 'demo',
                  nameWithOwner: `${login}/demo`,
                  url: `https://github.com/${login}/demo`,
                  visibility: 'PRIVATE',
                  isEmpty: Boolean(options.empty),
                  pushedAt: '2026-01-01T00:00:00Z',
                  viewerPermission: canPush ? 'ADMIN' : 'READ',
                  owner: { id: nodeId, login },
                },
              },
            }),
          ]),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args[0] === 'api' && args.includes('--include')) {
        const endpoint = args[args.length - 1];
        if (endpoint === 'user') {
          return {
            stdout: asyncBytes([httpReply(200, { login, node_id: nodeId })]),
            stderr: asyncBytes(['']),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        if (endpoint.startsWith('user/repos')) {
          return {
            stdout: asyncBytes([
              httpReply(200, [
                {
                  node_id: 'REPO_1',
                  name: 'demo',
                  owner: { login, node_id: nodeId },
                  html_url: `https://github.com/${login}/demo`,
                  visibility: 'private',
                  private: true,
                  permissions: { push: canPush },
                  pushed_at: '2026-01-01T00:00:00Z',
                  size: 10,
                },
              ]),
            ]),
            stderr: asyncBytes(['']),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        if (endpoint.startsWith('user/memberships/orgs')) {
          const items = (options.orgs ?? []).map((o) => ({
            state: 'active',
            organization: o,
          }));
          return {
            stdout: asyncBytes([httpReply(200, items)]),
            stderr: asyncBytes(['']),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        if (endpoint.startsWith('repos/')) {
          const repoName = endpoint.split('/')[2] ?? 'demo';
          if (notFound.has(repoName)) {
            return {
              stdout: asyncBytes([httpReply(404, { message: 'Not Found' })]),
              stderr: asyncBytes(['']),
              end: Promise.resolve({ kind: 'closed', code: 0 }),
              stop: async () => 'confirmed',
            };
          }
          return {
            stdout: asyncBytes([
              httpReply(200, {
                node_id: 'REPO_1',
                name: repoName,
                owner: { login, node_id: nodeId },
                html_url: `https://github.com/${login}/${repoName}`,
                visibility: 'private',
                private: true,
                permissions: { push: canPush },
                pushed_at: '2026-01-01T00:00:00Z',
                size: 10,
              }),
            ]),
            stderr: asyncBytes(['']),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
      }
    }

    if (basename(path) === 'git') {
      if (args.includes('ls-remote') && args.includes('--get-url')) {
        const target = args[args.length - 1] ?? '';
        const url = target === 'origin' ? lastCloneUrl : target;
        return {
          stdout: asyncBytes([`${url}\n`]),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args.includes('clone')) {
        const urlIdx = args.indexOf('--');
        if (urlIdx >= 0 && args[urlIdx + 1]) {
          lastCloneUrl = args[urlIdx + 1];
        }
        fs.mkdirSync(join(input.cwd, '.git'), { recursive: true });
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args.includes('rev-parse')) {
        return {
          stdout: asyncBytes([`${fs.realpathSync.native(input.cwd)}\n`]),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args.includes('for-each-ref')) {
        return {
          stdout: asyncBytes([options.empty ? '' : 'refs/heads/main\n']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args.includes('config') && args.includes('remote.origin.url')) {
        return {
          stdout: asyncBytes([`${lastCloneUrl}\0`]),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args.includes('status')) {
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args.includes('remote') && args.includes('get-url')) {
        const repoName = args.includes('second') ? 'second' : 'demo';
        return {
          stdout: asyncBytes([`https://github.com/${login}/${repoName}\n`]),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args.includes('ls-remote')) {
        if (options.gitAuthFail && !gitSetupDone) {
          return {
            stdout: asyncBytes(['']),
            stderr: asyncBytes(['fatal: Authentication failed']),
            end: Promise.resolve({ kind: 'closed', code: 128 }),
            stop: async () => 'confirmed',
          };
        }
        return {
          stdout: asyncBytes([
            options.empty ? '' : 'abc123\trefs/heads/main\n',
          ]),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args.includes('push')) {
        if (options.gitAuthFail && !gitSetupDone) {
          return {
            stdout: asyncBytes(['']),
            stderr: asyncBytes(['fatal: Authentication failed']),
            end: Promise.resolve({ kind: 'closed', code: 128 }),
            stop: async () => 'confirmed',
          };
        }
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (args.includes('config')) {
        if (options.foreignHelper) {
          const entry =
            'file:/home/user/.gitconfig\0credential.helper\nmanager\0';
          return {
            stdout: asyncBytes([entry]),
            stderr: asyncBytes(['']),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 1 }),
          stop: async () => 'confirmed',
        };
      }
    }

    return {
      stdout: asyncBytes(['']),
      stderr: asyncBytes(['']),
      end: Promise.resolve({ kind: 'closed', code: 0 }),
      stop: async () => 'confirmed',
    };
  };
}

async function waitForOperationSettlement(
  service: GithubSetupService,
  ownerWindowId: OwnerWindowId,
  operationId: string,
): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const op = service
      .getState(ownerWindowId)
      .operations.find((o) => o.operationId === operationId);
    if (op && op.state !== 'running' && op.state !== 'cancelling') {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for operation settlement');
}

describe('GithubSetupService', () => {
  const roots: string[] = [];
  const createTrackedHarness = (
    options?: Parameters<typeof createHarness>[0],
  ) => {
    const h = createHarness(options);
    roots.push(h.root);
    return h;
  };

  afterEach(() => {
    jest.restoreAllMocks();
    while (roots.length > 0) {
      const dir = roots.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts code-free with no checks on getState, deduplicates readiness, and advances revisions', async () => {
    const h = createTrackedHarness();
    h.setProcessHandler(
      makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' }),
    );

    const initial = h.service.getState(1);
    expect(initial).toEqual({
      busy: false,
      revision: 0,
      readiness: null,
      install: null,
      signIn: null,
      operations: [],
    });
    expect(h.ghResolver.resolve).not.toHaveBeenCalled();

    const [r1, r2] = await Promise.all([
      h.service.getReadiness(1),
      h.service.getReadiness(1),
    ]);
    expect(r1.account).toEqual({
      state: 'signed-in',
      login: 'alice',
      storage: 'system',
    });
    expect(r2).toEqual(r1);
    const resolvesAfterSingleCheck = (h.ghResolver.resolve as jest.Mock).mock
      .calls.length;
    expect(resolvesAfterSingleCheck).toBe(3);

    const cached = await h.service.getReadiness(1);
    expect(cached).toEqual(r1);
    expect(h.ghResolver.resolve).toHaveBeenCalledTimes(
      resolvesAfterSingleCheck,
    );

    const refreshed = await h.service.getReadiness(1, { refresh: true });
    expect(refreshed.account).toMatchObject({ state: 'signed-in' });
    expect(h.ghResolver.invalidate).toHaveBeenCalledTimes(1);
    expect(h.ghResolver.resolve).toHaveBeenCalledTimes(
      resolvesAfterSingleCheck * 2,
    );
    expect(h.service.getState(1).revision).toBeGreaterThan(initial.revision);
  });

  it('retains operation A across B when unsettled/unopened, enforces dismissal rules, and prunes opened settled A', async () => {
    const h = createTrackedHarness();
    h.setProcessHandler(
      makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        gitAuthFail: true,
      }),
    );
    const readiness = await h.service.getReadiness(1);
    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected destination');

    const opARes = await h.service.startOperation(1, {
      requestId: 'req-a',
      expectedLogin: 'alice',
      accountGeneration: readiness.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'demo'),
      kind: 'clone',
      repository: 'alice/demo',
    });
    if (!opARes.ok) throw new Error('Expected op A start');
    const opAId = opARes.value.operationId;

    // Request deduplication returns the same operation even while busy.
    const dupA = await h.service.startOperation(1, {
      requestId: 'req-a',
      expectedLogin: 'alice',
      accountGeneration: readiness.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'demo'),
      kind: 'clone',
      repository: 'alice/demo',
    });
    expect(dupA).toMatchObject({ ok: true, value: { operationId: opAId } });

    // Running operation cannot be dismissed.
    expect(h.service.dismissOperation(1, opAId)).toEqual({ dismissed: false });

    await waitForOperationSettlement(h.service, 1, opAId);
    expect(h.service.getState(1).operations).toHaveLength(1);

    // Open A and trigger needs-setup; open question refuses dismiss.
    const checkoutPath = join(dest.value.parentPath, 'demo');
    h.setActiveWorkspacePath(checkoutPath);
    const accessA = await h.service.checkGitAccess(1, opAId);
    expect(accessA).toMatchObject({
      ok: true,
      value: {
        operationId: opAId,
        opened: true,
        access: 'needs-setup',
        manualGitCommand: expect.stringContaining('auth setup-git'),
      },
    });
    expect(h.service.dismissOperation(1, opAId)).toEqual({ dismissed: false });

    // Start operation B while A is opened with an unsettled question: A stays retained.
    const opBParams: GithubStartOperationParams = {
      requestId: 'req-b',
      expectedLogin: 'alice',
      accountGeneration: readiness.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'second'),
      kind: 'clone',
      repository: 'alice/second',
    };
    // Update git remote handler response for second repo.
    const baseHandler = makeFakeRepoHandler({
      login: 'alice',
      nodeId: 'USR_A',
      gitAuthFail: true,
    });
    h.setProcessHandler((input) => {
      if (basename(input.path) === 'git' && input.args.includes('get-url')) {
        return {
          stdout: asyncBytes(['https://github.com/alice/second.git\n']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      return baseHandler(input);
    });

    const opBRes = await h.service.startOperation(1, opBParams);
    if (!opBRes.ok) throw new Error('Expected op B start');
    await waitForOperationSettlement(h.service, 1, opBRes.value.operationId);

    const opsAfterB = h.service.getState(1).operations;
    expect(opsAfterB.map((o) => o.operationId)).toEqual([
      opAId,
      opBRes.value.operationId,
    ]);

    // Settle A with "Not now" -> dismissed or pruned on next start C.
    h.setActiveWorkspacePath(checkoutPath);
    const declinedA = await h.service.answerGitAccess(1, {
      operationId: opAId,
      answer: 'not-now',
    });
    expect(declinedA).toMatchObject({
      ok: true,
      value: { access: 'declined' },
    });

    const opCRes = await h.service.startOperation(1, {
      requestId: 'req-c',
      expectedLogin: 'alice',
      accountGeneration: readiness.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'third'),
      kind: 'clone',
      repository: 'alice/third',
    });
    if (!opCRes.ok) throw new Error('Expected op C start');
    await waitForOperationSettlement(h.service, 1, opCRes.value.operationId);

    // Opened + settled A was pruned; unopened B stayed retained alongside C.
    const opsAfterC = h.service
      .getState(1)
      .operations.map((o) => o.operationId);
    expect(opsAfterC).not.toContain(opAId);
    expect(opsAfterC).toContain(opBRes.value.operationId);
    expect(opsAfterC).toContain(opCRes.value.operationId);
  });

  it('keeps "Not now" final across Check again and refuses allow after decline; omits manual command for foreign helper', async () => {
    const h = createTrackedHarness();
    let setupGitCalls = 0;
    let offline = false;
    h.setProcessHandler((input) => {
      if (
        offline &&
        basename(input.path) === 'git' &&
        input.args.includes('ls-remote')
      ) {
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['fatal: unable to access']),
          end: Promise.resolve({ kind: 'closed', code: 128 }),
          stop: async () => 'confirmed',
        };
      }
      return makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        gitAuthFail: true,
        onSetupGit: () => {
          setupGitCalls++;
          return true;
        },
      })(input);
    });

    const readiness = await h.service.getReadiness(1);
    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected destination');
    const checkoutPath = join(dest.value.parentPath, 'demo');
    const started = await h.service.startOperation(1, {
      requestId: 'req-decline',
      expectedLogin: 'alice',
      accountGeneration: readiness.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: checkoutPath,
      kind: 'clone',
      repository: 'alice/demo',
    });
    if (!started.ok) throw new Error('Expected start');
    await waitForOperationSettlement(h.service, 1, started.value.operationId);

    h.setActiveWorkspacePath(checkoutPath);
    const check1 = await h.service.checkGitAccess(1, started.value.operationId);
    expect(check1).toMatchObject({
      ok: true,
      value: { access: 'needs-setup' },
    });

    const declined = await h.service.answerGitAccess(1, {
      operationId: started.value.operationId,
      answer: 'not-now',
    });
    expect(declined).toMatchObject({
      ok: true,
      value: {
        access: 'declined',
        manualGitCommand: expect.stringContaining('auth setup-git'),
      },
    });

    // Check again while auth still fails keeps declined.
    const checkAgain = await h.service.checkGitAccess(
      1,
      started.value.operationId,
    );
    expect(checkAgain).toMatchObject({
      ok: true,
      value: { access: 'declined' },
    });

    // An offline check preserves the refusal and its manual command.
    offline = true;
    const offlineCheck = await h.service.checkGitAccess(
      1,
      started.value.operationId,
    );
    expect(offlineCheck).toMatchObject({
      ok: true,
      value: {
        access: 'declined',
        manualGitCommand: expect.stringContaining('auth setup-git'),
      },
    });
    offline = false;
    const afterOfflineCheck = await h.service.checkGitAccess(
      1,
      started.value.operationId,
    );
    expect(afterOfflineCheck).toMatchObject({
      ok: true,
      value: { access: 'declined' },
    });

    // Attempting allow after decline is refused and never runs setup-git.
    const allowAfterDecline = await h.service.answerGitAccess(1, {
      operationId: started.value.operationId,
      answer: 'allow',
    });
    expect(allowAfterDecline).toEqual({
      ok: false,
      failure: {
        code: 'unexpected',
        operationId: started.value.operationId,
      },
    });
    expect(setupGitCalls).toBe(0);

    // Foreign helper omits manualGitCommand.
    h.setProcessHandler(
      makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        gitAuthFail: true,
        foreignHelper: true,
      }),
    );
    const dest2 = await h.service.chooseDestination(1);
    if (!dest2.ok || !dest2.value) throw new Error('Expected dest2');
    const secondCheckout = join(dest2.value.parentPath, 'second');
    const baseForeign = makeFakeRepoHandler({
      login: 'alice',
      nodeId: 'USR_A',
      gitAuthFail: true,
      foreignHelper: true,
    });
    h.setProcessHandler((input) => {
      if (basename(input.path) === 'git' && input.args.includes('get-url')) {
        return {
          stdout: asyncBytes(['https://github.com/alice/second\n']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      return baseForeign(input);
    });
    const op2 = await h.service.startOperation(1, {
      requestId: 'req-foreign',
      expectedLogin: 'alice',
      accountGeneration: dest2.ok ? readiness.accountGeneration : 0,
      destinationId: dest2.value.destinationId,
      expectedChildPath: secondCheckout,
      kind: 'clone',
      repository: 'alice/second',
    });
    if (!op2.ok) throw new Error('Expected op2');
    await waitForOperationSettlement(h.service, 1, op2.value.operationId);
    h.setActiveWorkspacePath(secondCheckout);
    const foreignCheck = await h.service.checkGitAccess(
      1,
      op2.value.operationId,
    );
    expect(foreignCheck).toMatchObject({
      ok: true,
      value: { access: 'foreign-helper' },
    });
    if (foreignCheck.ok) {
      expect(foreignCheck.value.manualGitCommand).toBeUndefined();
    }
  });

  it('invalidates stale generations across A -> B -> A transitions', async () => {
    const h = createTrackedHarness();
    let currentUser = { login: 'alice', nodeId: 'USR_A' };
    h.setProcessHandler((input) =>
      makeFakeRepoHandler({
        login: currentUser.login,
        nodeId: currentUser.nodeId,
      })(input),
    );

    const rA1 = await h.service.getReadiness(1);
    const gen1 = rA1.accountGeneration;
    const owners1 = await h.service.listOwners(1, { accountGeneration: gen1 });
    expect(owners1.ok).toBe(true);
    if (!owners1.ok) throw new Error('Expected owners');
    const ownerChoice1 = owners1.value.owners[0].ownerChoiceId;

    // Sign out -> sign in as bob -> sign out -> sign in as alice again (A -> B -> A).
    await h.service.signOut(1, {
      expectedLogin: 'alice',
      accountGeneration: gen1,
    });
    currentUser = { login: 'bob', nodeId: 'USR_B' };
    const rB = await h.service.getReadiness(1, { refresh: true });
    await h.service.signOut(1, {
      expectedLogin: 'bob',
      accountGeneration: rB.accountGeneration,
    });
    currentUser = { login: 'alice', nodeId: 'USR_A' };
    const rA2 = await h.service.getReadiness(1, { refresh: true });
    expect(rA2.accountGeneration).toBeGreaterThan(gen1);

    expect(
      await h.service.listRepositories(1, { page: 1, accountGeneration: gen1 }),
    ).toEqual({ ok: false, failure: { code: 'identity-changed' } });
    expect(await h.service.listOwners(1, { accountGeneration: gen1 })).toEqual({
      ok: false,
      failure: { code: 'identity-changed' },
    });
    expect(
      await h.service.signOut(1, {
        expectedLogin: 'alice',
        accountGeneration: gen1,
      }),
    ).toEqual({ ok: false, failure: { code: 'identity-changed' } });

    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected dest');
    expect(
      await h.service.startOperation(1, {
        requestId: 'stale-gen',
        expectedLogin: 'alice',
        accountGeneration: gen1,
        destinationId: dest.value.destinationId,
        expectedChildPath: join(dest.value.parentPath, 'new-repo'),
        kind: 'create',
        owner: 'alice',
        ownerChoiceId: ownerChoice1,
        name: 'new-repo',
        visibility: 'private',
      }),
    ).toEqual({ ok: false, failure: { code: 'identity-changed' } });

    // Even with the new generation, the old ownerChoiceId from gen1 is rejected,
    // and refreshing owners evicts it so it becomes owner-denied.
    expect(
      await h.service.startOperation(1, {
        requestId: 'stale-choice',
        expectedLogin: 'alice',
        accountGeneration: rA2.accountGeneration,
        destinationId: dest.value.destinationId,
        expectedChildPath: join(dest.value.parentPath, 'new-repo'),
        kind: 'create',
        owner: 'alice',
        ownerChoiceId: ownerChoice1,
        name: 'new-repo',
        visibility: 'private',
      }),
    ).toEqual({ ok: false, failure: { code: 'identity-changed' } });
    await h.service.listOwners(1, {
      accountGeneration: rA2.accountGeneration,
    });
    expect(
      await h.service.startOperation(1, {
        requestId: 'evicted-choice',
        expectedLogin: 'alice',
        accountGeneration: rA2.accountGeneration,
        destinationId: dest.value.destinationId,
        expectedChildPath: join(dest.value.parentPath, 'new-repo'),
        kind: 'create',
        owner: 'alice',
        ownerChoiceId: ownerChoice1,
        name: 'new-repo',
        visibility: 'private',
      }),
    ).toEqual({ ok: false, failure: { code: 'owner-denied' } });
  });

  it('mutually excludes install, sign-in, sign-out, and repository work with synchronous operationActive()', async () => {
    const h = createTrackedHarness();
    jest.spyOn(catalog, 'ghRelease').mockReturnValue(TEST_ASSET);
    jest.spyOn(pathChecks, 'executableGuard').mockReturnValue({});

    const installGate = deferred<void>();
    h.setRequestHandler(async () => {
      await installGate.promise;
      return { status: 200, body: asyncBytes([ARCHIVE_BYTES]) };
    });
    h.setProcessHandler((input) => {
      const base = basename(input.path);
      if (base === 'tar' && input.args[0] === '-tvf') {
        return {
          stdout: asyncBytes([`-rwx------ owner ${TEST_ASSET.member}`]),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (base === 'tar') {
        return {
          stdout: asyncBytes([GH_BINARY_BYTES]),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      if (input.args[0] === '--version') {
        return {
          stdout: asyncBytes([`gh version ${catalog.GH_VERSION}`]),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });

    // Establish readiness + destination while idle.
    const readiness = await h.service.getReadiness(1);
    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected dest');

    // 1. Install active excludes install, signIn, signOut, startOperation.
    const installRes = await h.service.installCli(1);
    expect(installRes).toMatchObject({
      ok: true,
      value: { state: 'running', stage: 'download' },
    });
    // operationActive() must NOT self-block the active installer.
    expect(h.service.operationActive()).toBe(false);
    expect(await h.service.installCli(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(await h.service.startSignIn(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(
      await h.service.signOut(1, {
        expectedLogin: 'alice',
        accountGeneration: readiness.accountGeneration,
      }),
    ).toEqual({ ok: false, failure: { code: 'busy' } });
    expect(
      await h.service.startOperation(1, {
        requestId: 'busy-install',
        expectedLogin: 'alice',
        accountGeneration: readiness.accountGeneration,
        destinationId: dest.value.destinationId,
        expectedChildPath: join(dest.value.parentPath, 'demo'),
        kind: 'clone',
        repository: 'alice/demo',
      }),
    ).toEqual({ ok: false, failure: { code: 'busy' } });

    installGate.resolve();
    for (let i = 0; i < 40; i++) {
      if (h.service.getState(1).install?.state === 'succeeded') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(h.service.getState(1).install?.state).toBe('succeeded');

    // 2. Sign-in active makes operationActive() true and excludes install, signIn, signOut, operation.
    const signInGate = deferred<void>();
    h.setProcessHandler((input) => {
      if (input.args[0] === 'auth' && input.args[1] === 'login') {
        const stderrStream = new PassThrough();
        stderrStream.write(
          `! First copy your one-time code: ${SYNTHETIC_DEVICE_CODE}\nPress Enter to open ${SIGN_IN_DEVICE_ADDRESS} in your browser...\n`,
        );
        return {
          stdout: asyncBytes(['']),
          stderr: stderrStream,
          end: signInGate.promise.then(() => {
            stderrStream.end();
            return { kind: 'closed' as const, code: 0 };
          }),
          stop: async () => {
            stderrStream.end();
            signInGate.resolve();
            return 'confirmed';
          },
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });

    const signInStart = await h.service.startSignIn(1);
    if (!signInStart.ok) throw new Error('Expected signIn start');
    expect(h.service.operationActive()).toBe(true);
    expect(await h.service.installCli(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(await h.service.startSignIn(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(
      await h.service.signOut(1, {
        expectedLogin: 'alice',
        accountGeneration: readiness.accountGeneration,
      }),
    ).toEqual({ ok: false, failure: { code: 'busy' } });
    expect(
      await h.service.startOperation(1, {
        requestId: 'busy-signin',
        expectedLogin: 'alice',
        accountGeneration: readiness.accountGeneration,
        destinationId: dest.value.destinationId,
        expectedChildPath: join(dest.value.parentPath, 'demo'),
        kind: 'clone',
        repository: 'alice/demo',
      }),
    ).toEqual({ ok: false, failure: { code: 'busy' } });

    await h.service.cancelSignIn(1, signInStart.value.attemptId);
    expect(h.service.operationActive()).toBe(false);

    // 3. Sign-out active makes operationActive() true and excludes install, signIn, op.
    const r2 = await h.service.getReadiness(1, { refresh: true });
    const signOutGate = deferred<void>();
    h.setProcessHandler((input) => {
      if (input.args[0] === 'auth' && input.args[1] === 'logout') {
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: signOutGate.promise.then(() => ({
            kind: 'closed' as const,
            code: 0,
          })),
          stop: async () => {
            signOutGate.resolve();
            return 'confirmed';
          },
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });
    const signOutPromise = h.service.signOut(1, {
      expectedLogin: 'alice',
      accountGeneration: r2.accountGeneration,
    });
    expect(h.service.operationActive()).toBe(true);
    expect(await h.service.installCli(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(await h.service.startSignIn(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    signOutGate.resolve();
    await signOutPromise;
    expect(h.service.operationActive()).toBe(false);
  });

  it('delivers code-free reads and same-revision prompt in both orders, and clears prompts on reload/cancel', async () => {
    // Order 1: queued delivery -> getState(w1) read at waiting revision R BEFORE flush, then flush push with prompt.
    const h = createTrackedHarness();
    const stderr = new PassThrough();
    const loginEnd = deferred<void>();
    h.setProcessHandler((input) => {
      if (input.args[0] === 'auth' && input.args[1] === 'login') {
        return {
          stdout: asyncBytes(['']),
          stderr,
          end: loginEnd.promise.then(() => ({
            kind: 'closed' as const,
            code: 0,
          })),
          stop: async () => {
            stderr.end();
            loginEnd.resolve();
            return 'confirmed';
          },
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });

    h.mainWindow.setQueuedDelivery(true);
    const start = await h.service.startSignIn(1);
    if (!start.ok) throw new Error('Expected signIn start');
    const attemptId = start.value.attemptId;
    h.mainWindow.flushQueuedDeliveries();
    h.pushes.length = 0;

    // Emit device code while delivery is queued.
    stderr.write(
      `! First copy your one-time code: ${SYNTHETIC_DEVICE_CODE}\nPress Enter to open ${SIGN_IN_DEVICE_ADDRESS} in your browser...\n`,
    );
    await new Promise((r) => setTimeout(r, 10));

    // Read BEFORE push flushes: already at waiting revision R, and completely code-free!
    const stateBeforeFlush = h.service.getState(1);
    expect(stateBeforeFlush.signIn).toEqual({ attemptId, state: 'waiting' });
    expect(JSON.stringify(stateBeforeFlush)).not.toContain(
      SYNTHETIC_DEVICE_CODE,
    );

    // Flush queued push: carries the SAME revision R AND the prompt!
    h.mainWindow.flushQueuedDeliveries();
    expect(h.pushes).toHaveLength(1);
    expect(h.pushes[0].push).toEqual({
      state: stateBeforeFlush,
      prompt: {
        attemptId,
        userCode: SYNTHETIC_DEVICE_CODE,
        verificationUrl: SIGN_IN_DEVICE_ADDRESS,
      },
    });
    expect(h.pushes[0].push.state.revision).toBe(stateBeforeFlush.revision);

    // Order 2: synchronous delivery first, then getState read at same revision R stays code-free.
    h.mainWindow.setQueuedDelivery(false);
    await h.service.cancelSignIn(1, attemptId);

    const stderr2 = new PassThrough();
    const loginEnd2 = deferred<void>();
    h.setProcessHandler((input) => {
      if (input.args[0] === 'auth' && input.args[1] === 'login') {
        return {
          stdout: asyncBytes(['']),
          stderr: stderr2,
          end: loginEnd2.promise.then(() => ({
            kind: 'closed' as const,
            code: 0,
          })),
          stop: async () => {
            stderr2.end();
            loginEnd2.resolve();
            return 'confirmed';
          },
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });
    h.pushes.length = 0;
    const start2 = await h.service.startSignIn(1);
    if (!start2.ok) throw new Error('Expected signIn2 start');
    stderr2.write(
      `! First copy your one-time code: ${SYNTHETIC_DEVICE_CODE}\nPress Enter to open ${SIGN_IN_DEVICE_ADDRESS} in your browser...\n`,
    );
    await new Promise((r) => setTimeout(r, 10));
    const promptPush = h.pushes.find((p) => p.push.prompt !== undefined);
    expect(promptPush?.push.prompt?.userCode).toBe(SYNTHETIC_DEVICE_CODE);
    const stateAfterPush = h.service.getState(1);
    expect(stateAfterPush.revision).toBe(promptPush?.push.state.revision);
    expect(JSON.stringify(stateAfterPush)).not.toContain(SYNTHETIC_DEVICE_CODE);

    // Reload revokes prompt delivery for queued/late prompts while keeping signIn attached (code-free) so renderer can cancel.
    h.mainWindow.triggerReload(1);
    expect(h.service.getState(1).signIn).toEqual({
      attemptId: start2.value.attemptId,
      state: 'waiting',
    });
    const cancelled = await h.service.cancelSignIn(1, start2.value.attemptId);
    expect(cancelled).toMatchObject({
      ok: true,
      value: { state: 'cancelled' },
    });
  });

  it('enforces per-owner isolation across reload and destruction, hands the work to the successor main window, and preserves owner/name blocks', async () => {
    const h = createTrackedHarness();
    const createSent = deferred<void>();
    const createGate = deferred<void>();
    h.setProcessHandler((input) =>
      makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        notFoundRepos: ['locked-repo'],
        onCreate: () => {
          createSent.resolve();
          return {
            stdout: asyncBytes(['']),
            stderr: asyncBytes(['']),
            end: createGate.promise.then(() => ({
              kind: 'closed' as const,
              code: 1,
            })),
            stop: async () => {
              createGate.resolve();
              return 'confirmed';
            },
          };
        },
      })(input),
    );

    const r1 = await h.service.getReadiness(1);
    const owners1 = await h.service.listOwners(1, {
      accountGeneration: r1.accountGeneration,
    });
    const dest1 = await h.service.chooseDestination(1);
    if (!owners1.ok || !dest1.ok || !dest1.value) {
      throw new Error('Expected owners and destination');
    }

    // Reload expires destination & ownerChoice grants, while keeping existing operations attached.
    h.mainWindow.triggerReload(1);
    expect(
      await h.service.startOperation(1, {
        requestId: 'after-reload-stale-choice',
        expectedLogin: 'alice',
        accountGeneration: r1.accountGeneration,
        destinationId: dest1.value.destinationId,
        expectedChildPath: join(dest1.value.parentPath, 'locked-repo'),
        kind: 'create',
        owner: 'alice',
        ownerChoiceId: owners1.value.owners[0].ownerChoiceId,
        name: 'locked-repo',
        visibility: 'private',
      }),
    ).toEqual({ ok: false, failure: { code: 'owner-denied' } });

    // Re-fetch grants after reload and start a create that will end unconfirmed.
    const ownersFresh = await h.service.listOwners(1, {
      accountGeneration: r1.accountGeneration,
    });
    const destFresh = await h.service.chooseDestination(1);
    if (!ownersFresh.ok || !destFresh.ok || !destFresh.value) {
      throw new Error('Expected fresh grants');
    }

    const op1 = await h.service.startOperation(1, {
      requestId: 'create-unconfirmed-1',
      expectedLogin: 'alice',
      accountGeneration: r1.accountGeneration,
      destinationId: destFresh.value.destinationId,
      expectedChildPath: join(destFresh.value.parentPath, 'locked-repo'),
      kind: 'create',
      owner: 'alice',
      ownerChoiceId: ownersFresh.value.owners[0].ownerChoiceId,
      name: 'locked-repo',
      visibility: 'private',
    });
    if (!op1.ok) throw new Error('Expected create start');

    // Another window (2) sees busy: true only, no readiness/install/signIn/operations, and cannot act on w1's IDs.
    expect(h.service.getState(2)).toEqual({
      busy: true,
      revision: expect.any(Number),
      readiness: null,
      install: null,
      signIn: null,
      operations: [],
    });
    expect(await h.service.cancelOperation(2, op1.value.operationId)).toEqual({
      ok: false,
      failure: { code: 'unexpected' },
    });
    expect(h.service.dismissOperation(2, op1.value.operationId)).toEqual({
      dismissed: false,
    });
    expect(
      await h.service.openPage(2, {
        target: 'repository',
        operationId: op1.value.operationId,
      }),
    ).toEqual({ opened: false });

    // Destroy window 1 after the create is sent; switch main window to successor window 2.
    await createSent.promise;
    h.pushes.length = 0;
    h.mainWindow.triggerDestroyed(1);
    h.mainWindow.setMainWindow(2);

    // Successor sees w1's op while it finishes, but not w1's readiness.
    expect(h.service.getState(2)).toEqual({
      busy: true,
      revision: expect.any(Number),
      readiness: null,
      install: null,
      signIn: null,
      operations: [
        expect.objectContaining({ operationId: op1.value.operationId }),
      ],
    });

    createGate.resolve();
    await new Promise((r) => setTimeout(r, 30));

    // Successor sees the result of w1's op, and busy: false after settlement.
    expect(h.service.getState(2)).toEqual({
      busy: false,
      revision: expect.any(Number),
      readiness: null,
      install: null,
      signIn: null,
      operations: [
        expect.objectContaining({
          operationId: op1.value.operationId,
          state: 'unconfirmed',
        }),
      ],
    });
    expect(h.service.getState(1).operations).toEqual([]);
    expect(h.pushes.every((p) => p.ownerWindowId !== 1)).toBe(true);

    // Unresolved owner/name block from w1 is preserved in the host against successor w2.
    const r2 = await h.service.getReadiness(2);
    const owners2 = await h.service.listOwners(2, {
      accountGeneration: r2.accountGeneration,
    });
    const dest2 = await h.service.chooseDestination(2);
    if (!owners2.ok || !dest2.ok || !dest2.value) {
      throw new Error('Expected w2 grants');
    }
    const blockedAttempt = await h.service.startOperation(2, {
      requestId: 'w2-blocked',
      expectedLogin: 'alice',
      accountGeneration: r2.accountGeneration,
      destinationId: dest2.value.destinationId,
      expectedChildPath: join(dest2.value.parentPath, 'locked-repo'),
      kind: 'create',
      owner: 'alice',
      ownerChoiceId: owners2.value.owners[0].ownerChoiceId,
      name: 'locked-repo',
      visibility: 'private',
    });
    expect(blockedAttempt).toEqual({
      ok: false,
      failure: {
        code: 'create-unconfirmed',
        repository: { owner: 'alice', name: 'locked-repo' },
        operationId: op1.value.operationId,
      },
    });
  });

  it('treats W6 not-dispatched create cancellation as clean without owner/name block', async () => {
    const h = createTrackedHarness();
    const idGate = deferred<void>();
    h.setProcessHandler((input) => {
      if (basename(input.path) === 'gh' && input.args.includes('user')) {
        return {
          stdout: asyncBytes([
            httpReply(200, { login: 'alice', node_id: 'USR_A' }),
          ]),
          stderr: asyncBytes(['']),
          end: idGate.promise.then(() => ({
            kind: 'closed' as const,
            code: 0,
          })),
          stop: async () => {
            idGate.resolve();
            return 'confirmed';
          },
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });

    // Establish readiness before gating identity.
    idGate.resolve();
    const r1 = await h.service.getReadiness(1);
    const owners = await h.service.listOwners(1, {
      accountGeneration: r1.accountGeneration,
    });
    const dest = await h.service.chooseDestination(1);
    if (!owners.ok || !dest.ok || !dest.value)
      throw new Error('Expected grants');

    // Now gate the identity pre-check inside runCreateFlow so cancel fires before dispatch.
    const preDispatchGate = deferred<void>();
    let cancelled = false;
    h.setProcessHandler((input) => {
      if (basename(input.path) === 'gh' && input.args.includes('user')) {
        return {
          stdout: asyncBytes([
            httpReply(200, { login: 'alice', node_id: 'USR_A' }),
          ]),
          stderr: asyncBytes(['']),
          end: preDispatchGate.promise.then(() => ({
            kind: 'closed' as const,
            code: cancelled ? 1 : 0,
          })),
          stop: async () => {
            cancelled = true;
            preDispatchGate.resolve();
            return 'confirmed';
          },
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });

    const op = await h.service.startOperation(1, {
      requestId: 'w6-cancel',
      expectedLogin: 'alice',
      accountGeneration: r1.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'clean-repo'),
      kind: 'create',
      owner: 'alice',
      ownerChoiceId: owners.value.owners[0].ownerChoiceId,
      name: 'clean-repo',
      visibility: 'private',
    });
    if (!op.ok) throw new Error('Expected start');

    const cancelRes = await h.service.cancelOperation(1, op.value.operationId);
    expect(cancelRes).toMatchObject({
      ok: true,
      value: { state: 'cancelled' },
    });

    // Restore normal handler and verify no owner/name block exists.
    h.setProcessHandler(
      makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        notFoundRepos: ['clean-repo'],
      }),
    );
    const retryOp = await h.service.startOperation(1, {
      requestId: 'w6-retry',
      expectedLogin: 'alice',
      accountGeneration: r1.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'clean-repo'),
      kind: 'create',
      owner: 'alice',
      ownerChoiceId: owners.value.owners[0].ownerChoiceId,
      name: 'clean-repo',
      visibility: 'private',
    });
    expect(retryOp).toMatchObject({
      ok: true,
      value: { kind: 'create' },
    });
    if (retryOp.ok) {
      await waitForOperationSettlement(h.service, 1, retryOp.value.operationId);
    }
  });

  it('starts every stop in the same turn on terminateAll(), refuses new stages, and blocks after late close with surviving writer', async () => {
    const root = fs.mkdtempSync(join(tmpdir(), 'gh-term-'));
    roots.push(root);
    const events = new EventEmitter();
    let spawned!: (pid: number | null) => void;
    const child: SpawnedProcessHandle = Object.assign(events, {
      whenSpawned: new Promise<number | null>((resolve) => {
        spawned = resolve;
      }),
      pid: 4242,
      killed: false,
      exitCode: null,
      kill: () => false,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    spawned(4242);

    const killTree = jest.fn(async () => undefined);
    let groupGone = false;
    const groupAbsent = jest.fn(() => groupGone);
    const lock = new GhUseLock();
    const realProcesses = new GhProcess(
      { spawnProcess: jest.fn(() => child) },
      {
        platform: 'linux',
        lock,
        killTree,
        groupAbsent,
        stopMs: 25,
      },
    );
    jest.spyOn(pathChecks, 'executableGuard').mockReturnValue({});

    const ghResolver: GhResolverPort & { setManagedBlocked: jest.Mock } = {
      resolve: jest.fn(async (): Promise<GhResolution> => ({
        kind: 'ready',
        path: '/usr/bin/gh',
        version: catalog.GH_VERSION,
        origin: 'user',
        guard: {},
      })),
      invalidate: jest.fn(),
      setManagedBlocked: jest.fn(),
    };
    const gitResolver: GhResolverPort = {
      resolve: jest.fn(async (): Promise<GhResolution> => ({
        kind: 'ready',
        path: '/usr/bin/git',
        version: '2.45.0',
        origin: 'user',
        guard: {},
      })),
      invalidate: jest.fn(),
    };
    const service = new GithubSetupService({
      processes: realProcesses,
      lock,
      ghResolver,
      gitResolver,
      request: {
        request: async () => ({ status: 200, body: asyncBytes(['']) }),
      },
      mainWindow: {
        mainWindowId: () => 1,
        captureDelivery: () => (d) => d(),
        onReload: () => () => undefined,
        onDestroyed: () => () => undefined,
      },
      folderPicker: {
        chooseDirectory: async () => root,
        showFolder: async () => true,
      },
      externalPage: { open: async () => true },
      getActiveWorkspacePath: () => null,
      cwd: root,
      installSupported: true,
      platform: 'linux',
    });

    // Start sign-in so realProcesses owns the active child.
    const signInRes = await service.startSignIn(1);
    expect(signInRes).toMatchObject({
      ok: true,
      value: { state: 'starting' },
    });
    await new Promise((r) => setTimeout(r, 10));

    // Call terminateAll() and assert same-turn killTree initiation and new-stage refusal.
    const termPromise = service.terminateAll();
    expect(killTree).toHaveBeenCalledTimes(1);
    expect(await service.installCli(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(await service.startSignIn(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(await service.chooseDestination(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(await service.openPage(1, { target: 'sign-in' })).toEqual({
      opened: false,
    });

    // Simulate a late root close while a writer in the process group still survives (groupGone === false).
    events.emit('close', null);
    expect(await termPromise).toBe('unconfirmed');
    expect(service.getState(1).busy).toBe(true);
    expect(service.operationActive()).toBe(true);

    // Even after group disappears, service remains terminated and refuses new stages.
    groupGone = true;
    expect(await service.startSignIn(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
  });

  it('never leaks synthetic secrets in state, results, pushes, errors, or console logs', async () => {
    const h = createTrackedHarness();
    const consoleSpies = [
      jest.spyOn(console, 'log').mockImplementation(() => undefined),
      jest.spyOn(console, 'warn').mockImplementation(() => undefined),
      jest.spyOn(console, 'error').mockImplementation(() => undefined),
      jest.spyOn(console, 'info').mockImplementation(() => undefined),
    ];
    jest.spyOn(catalog, 'ghRelease').mockReturnValue(TEST_ASSET);
    jest.spyOn(pathChecks, 'executableGuard').mockReturnValue({});

    h.setRequestHandler(async () => {
      throw new Error(
        `Redirect failed for ${SYNTHETIC_SIGNED_URL} token=${SYNTHETIC_TOKEN}`,
      );
    });

    const installStart = await h.service.installCli(1);
    for (let i = 0; i < 30; i++) {
      if (h.service.getState(1).install?.state === 'failed') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    h.setProcessHandler((input) => {
      if (input.args[0] === 'auth' && input.args[1] === 'login') {
        return {
          stdout: asyncBytes([`token=${SYNTHETIC_TOKEN}\n`]),
          stderr: asyncBytes([
            `! First copy your one-time code: ${SYNTHETIC_DEVICE_CODE}\n`,
            `secret=${SYNTHETIC_TOKEN} url=${SYNTHETIC_SIGNED_URL}\n`,
          ]),
          end: Promise.resolve({ kind: 'closed', code: 1 }),
          stop: async () => 'confirmed',
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });
    const signInRes = await h.service.startSignIn(1);
    for (let i = 0; i < 30; i++) {
      if (h.service.getState(1).signIn?.state !== 'starting') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    // Also throw inside an external port with synthetic secret text.
    h.folderPicker.chooseDirectory = async () => {
      throw new Error(`picker crash token=${SYNTHETIC_TOKEN}`);
    };
    const destErr = await h.service.chooseDestination(1);

    const dump = JSON.stringify({
      installStart,
      signInRes,
      destErr,
      state: h.service.getState(1),
      pushes: h.pushes,
      logs: consoleSpies.map((s) => s.mock.calls),
    });
    expect(dump).not.toContain(SYNTHETIC_TOKEN);
    expect(dump).not.toContain(SYNTHETIC_SIGNED_URL);
    expect(dump).not.toContain(SYNTHETIC_DEVICE_CODE);
  });

  it('opens the page of an unproven namesake, but not of an unsafe or unrelated name', async () => {
    const h = createTrackedHarness();
    const view = (createCheck: string, owner: string, name: string) =>
      jest
        .spyOn(RepositoryOperationRunner.prototype, 'getOperation')
        .mockReturnValue({
          record: {
            createCheck,
            failure: {
              code: 'create-unconfirmed',
              repository: { owner, name },
            },
          },
        } as unknown as ReturnType<RepositoryOperationRunner['getOperation']>);
    const open = () =>
      h.service.openPage(1, { target: 'repository', operationId: 'op' });
    try {
      view('namesake', 'alice', 'demo');
      expect(await open()).toEqual({ opened: true });
      expect(h.openedPages).toEqual([
        { ownerWindowId: 1, url: 'https://github.com/alice/demo' },
      ]);
      view('namesake', 'alice/..', 'demo?x=1');
      expect(await open()).toEqual({ opened: false });
      view('not-found', 'alice', 'demo');
      expect(await open()).toEqual({ opened: false });
      expect(h.openedPages).toHaveLength(1);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('exercises remaining facade actions: cancelInstall, listRepositories, openPage, showFolder, checkCreated, allow git access, and dismissOperation', async () => {
    const h = createTrackedHarness();
    jest.spyOn(catalog, 'ghRelease').mockReturnValue(TEST_ASSET);
    jest.spyOn(pathChecks, 'executableGuard').mockReturnValue({});

    // cancelInstall cancels an in-flight install cleanly.
    const dlGate = deferred<void>();
    h.setRequestHandler(async (_url, signal) => {
      signal.addEventListener('abort', () => dlGate.resolve(), { once: true });
      await dlGate.promise;
      throw new Error('aborted');
    });
    const inst = await h.service.installCli(1);
    if (!inst.ok) throw new Error('Expected install start');
    expect(await h.service.cancelInstall(2, inst.value.installId)).toEqual({
      ok: false,
      failure: { code: 'unexpected' },
    });
    expect(
      await h.service.cancelInstall(1, inst.value.installId),
    ).toMatchObject({
      ok: true,
      value: { installId: inst.value.installId, state: 'cancelled' },
    });

    // listRepositories projects summary fields without internal IDs/URLs.
    h.setProcessHandler(
      makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        gitAuthFail: true,
        notFoundRepos: ['brand-new'],
      }),
    );
    const r = await h.service.getReadiness(1);
    const page = await h.service.listRepositories(1, {
      page: 1,
      accountGeneration: r.accountGeneration,
    });
    expect(page).toEqual({
      ok: true,
      value: {
        accountGeneration: r.accountGeneration,
        login: 'alice',
        repositories: [
          {
            owner: 'alice',
            name: 'demo',
            visibility: 'private',
            canPush: true,
            pushedAt: '2026-01-01T00:00:00Z',
          },
        ],
        nextPage: null,
      },
    });

    // openPage opens constant URLs for sign-in and git-downloads.
    expect(await h.service.openPage(1, { target: 'sign-in' })).toEqual({
      opened: true,
    });
    expect(await h.service.openPage(1, { target: 'git-downloads' })).toEqual({
      opened: true,
    });

    // Clone, showFolder, openPage(repository), answerGitAccess('allow'), and dismissOperation.
    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected dest');
    const checkoutPath = join(dest.value.parentPath, 'demo');
    const op = await h.service.startOperation(1, {
      requestId: 'happy-allow',
      expectedLogin: 'alice',
      accountGeneration: r.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: checkoutPath,
      kind: 'clone',
      repository: 'alice/demo',
    });
    if (!op.ok) throw new Error('Expected op');
    await waitForOperationSettlement(h.service, 1, op.value.operationId);

    expect(await h.service.showFolder(2, op.value.operationId)).toEqual({
      shown: false,
    });
    expect(await h.service.showFolder(1, op.value.operationId)).toEqual({
      shown: true,
    });
    expect(
      await h.service.openPage(1, {
        target: 'repository',
        operationId: op.value.operationId,
      }),
    ).toEqual({ opened: true });
    expect(h.openedPages.map((p) => p.url)).toEqual([
      SIGN_IN_DEVICE_ADDRESS,
      'https://git-scm.com/downloads',
      'https://github.com/alice/demo',
    ]);

    h.setActiveWorkspacePath(checkoutPath);
    const needsSetup = await h.service.checkGitAccess(1, op.value.operationId);
    expect(needsSetup).toMatchObject({
      ok: true,
      value: { access: 'needs-setup' },
    });
    const allowed = await h.service.answerGitAccess(1, {
      operationId: op.value.operationId,
      answer: 'allow',
    });
    expect(allowed).toMatchObject({
      ok: true,
      value: { access: 'verified' },
    });
    expect(h.service.dismissOperation(1, op.value.operationId)).toEqual({
      dismissed: true,
    });

    // checkCreated reconciles an unconfirmed create when repo is absent (retry-allowed).
    const owners = await h.service.listOwners(1, {
      accountGeneration: r.accountGeneration,
    });
    if (!owners.ok) throw new Error('Expected owners');
    h.setProcessHandler(
      makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        notFoundRepos: ['brand-new'],
        onCreate: () => ({ status: 500, body: { message: 'boom' } }),
      }),
    );
    const unconfirmed = await h.service.startOperation(1, {
      requestId: 'check-created-1',
      expectedLogin: 'alice',
      accountGeneration: r.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'brand-new'),
      kind: 'create',
      owner: 'alice',
      ownerChoiceId: owners.value.owners[0].ownerChoiceId,
      name: 'brand-new',
      visibility: 'private',
    });
    if (!unconfirmed.ok) throw new Error('Expected create start');
    await waitForOperationSettlement(
      h.service,
      1,
      unconfirmed.value.operationId,
    );
    const checked = await h.service.checkCreated(
      1,
      unconfirmed.value.operationId,
    );
    expect(checked).toMatchObject({
      ok: true,
      value: {
        createCheck: 'retry-allowed',
        retryId: expect.any(String),
      },
    });
  });

  it('reports organizationsFailed from listOwners and frees ownerless stop-failed on window destruction (minor 6, M7)', async () => {
    const h = createTrackedHarness();
    h.setProcessHandler((input) => {
      if (
        basename(input.path) === 'gh' &&
        input.args.some((a) => a.startsWith('user/memberships/orgs'))
      ) {
        return {
          stdout: asyncBytes([httpReply(503, { message: 'unavailable' })]),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed' as const, code: 1 }),
          stop: async () => 'confirmed',
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });
    const r = await h.service.getReadiness(1);
    const owners = await h.service.listOwners(1, {
      accountGeneration: r.accountGeneration,
    });
    expect(owners).toMatchObject({
      ok: true,
      value: {
        organizationsFailed: true,
        owners: [{ login: 'alice', kind: 'user' }],
      },
    });

    // M7 through facade: window 1 enters stop-failed on clone, then window 1 is destroyed -> host retries stop -> window 2 sees busy: false and the cancelled op.
    const cloneStarted = deferred<void>();
    const retryStarted = deferred<void>();
    const stopConfirm = deferred<'confirmed'>();
    let closeChild!: (v: { kind: 'closed'; code: number | null }) => void;
    let stopCalls = 0;
    h.setProcessHandler((input) => {
      if (basename(input.path) === 'git' && input.args.includes('clone')) {
        cloneStarted.resolve();
        return {
          stdout: (async function* () {
            // empty
          })(),
          stderr: (async function* () {
            // empty
          })(),
          end: new Promise((resolve) => {
            closeChild = resolve;
          }),
          stop: () => {
            stopCalls++;
            if (stopCalls === 1) return Promise.resolve('unconfirmed');
            retryStarted.resolve();
            return stopConfirm.promise;
          },
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });
    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected dest');
    const op = await h.service.startOperation(1, {
      requestId: 'facade-m7',
      expectedLogin: 'alice',
      accountGeneration: r.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'demo'),
      kind: 'clone',
      repository: 'alice/demo',
    });
    if (!op.ok) throw new Error('Expected op');
    await cloneStarted.promise;
    const cancel1 = await h.service.cancelOperation(1, op.value.operationId);
    expect(cancel1).toMatchObject({
      ok: true,
      value: { state: 'stop-failed' },
    });
    expect(h.service.getState(1).busy).toBe(true);

    h.mainWindow.triggerDestroyed(1);
    h.mainWindow.setMainWindow(2);
    await retryStarted.promise;
    const idle = deferred<void>();
    const unsubscribe = h.service.onChange((windowId, push) => {
      if (windowId === 2 && 'state' in push && push.state?.busy === false) {
        idle.resolve();
      }
    });
    closeChild({ kind: 'closed', code: null });
    stopConfirm.resolve('confirmed');
    await idle.promise;
    unsubscribe();
    expect(h.service.getState(2)).toMatchObject({
      busy: false,
      operations: [{ operationId: op.value.operationId, state: 'cancelled' }],
    });
  });

  it('recovers fenced reads and resolver probes via retryFenced() with real GhProcess (N1)', async () => {
    const root = fs.mkdtempSync(join(tmpdir(), 'gh-facade-n1-'));
    roots.push(root);
    let groupGone = false;
    let currentEvents = new EventEmitter();
    let failKill = true;
    const spawnedChildren: EventEmitter[] = [];

    const spawnProcess = jest.fn(
      (req: { args: readonly string[]; stdin?: string }) => {
        const events = new EventEmitter();
        currentEvents = events;
        spawnedChildren.push(events);
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const pid = 5000 + spawnedChildren.length;
        const handle: SpawnedProcessHandle = Object.assign(events, {
          whenSpawned: Promise.resolve(pid),
          pid,
          killed: false,
          exitCode: null,
          kill: () => false,
          stdin: new PassThrough(),
          stdout,
          stderr,
        });

        if (
          req.args.includes(
            'user/repos?sort=pushed&per_page=50&page=1&affiliation=owner,collaborator,organization_member',
          )
        ) {
          // Leave this repository read hanging until aborted & closed manually.
          return handle;
        }

        setImmediate(() => {
          if (req.args.includes('--version')) {
            stdout.end(`gh version ${catalog.GH_VERSION}\n`);
          } else if (req.args.includes('user')) {
            stdout.end(httpReply(200, { login: 'alice', node_id: 'USR_A' }));
          } else if (req.args.includes('status')) {
            stdout.end('Logged in to github.com account alice (keyring)\n');
          }
          stderr.end();
          events.emit('close', 0);
        });
        return handle;
      },
    );

    const lock = new GhUseLock();
    const realProcesses = new GhProcess(
      { spawnProcess },
      {
        platform: 'linux',
        lock,
        killTree: jest.fn(async (_pid, _sig, onError) => {
          if (failKill) onError?.(new Error('kill error'));
        }),
        groupAbsent: () => groupGone,
        stopMs: 15,
      },
    );
    jest.spyOn(pathChecks, 'executableGuard').mockReturnValue({});

    const ghResolver: GhResolverPort & { setManagedBlocked: jest.Mock } = {
      resolve: jest.fn(async (): Promise<GhResolution> => ({
        kind: 'ready',
        path: '/usr/bin/gh',
        version: catalog.GH_VERSION,
        origin: 'user',
        guard: {},
      })),
      invalidate: jest.fn(),
      setManagedBlocked: jest.fn(),
    };
    const gitResolver: GhResolverPort = {
      resolve: jest.fn(async (): Promise<GhResolution> => ({
        kind: 'ready',
        path: '/usr/bin/git',
        version: '2.45.0',
        origin: 'user',
        guard: {},
      })),
      invalidate: jest.fn(),
    };

    let reloadListener: ((id: OwnerWindowId) => void) | undefined;
    const service = new GithubSetupService({
      processes: realProcesses,
      lock,
      ghResolver,
      gitResolver,
      request: {
        request: async () => ({ status: 200, body: asyncBytes(['']) }),
      },
      mainWindow: {
        mainWindowId: () => 1,
        captureDelivery: () => (d) => d(),
        onReload: (l) => {
          reloadListener = l;
          return () => undefined;
        },
        onDestroyed: () => () => undefined,
      },
      folderPicker: {
        chooseDirectory: async () => root,
        showFolder: async () => true,
      },
      externalPage: { open: async () => true },
      getActiveWorkspacePath: () => null,
      cwd: root,
      installSupported: true,
      platform: 'linux',
    });

    groupGone = true;
    const r0 = await service.getReadiness(1);
    expect(r0.account).toMatchObject({ state: 'signed-in', login: 'alice' });

    // Start listRepositories, then reload window 1 while kill fails -> unconfirmed stop fence.
    groupGone = false;
    const listPending = service.listRepositories(1, {
      page: 1,
      accountGeneration: r0.accountGeneration,
    });
    await new Promise((r) => setTimeout(r, 15));
    const listEvents = currentEvents;
    reloadListener?.(1);
    const listRes = await listPending;
    expect(listRes).toEqual({ ok: false, failure: { code: 'stop-failed' } });
    expect(service.getState(1).busy).toBe(true);

    // While fence remains unconfirmed, readiness fails check-failed and sign-in returns busy.
    expect(await service.getReadiness(1, { refresh: true })).toMatchObject({
      git: { state: 'check-failed' },
      cli: { state: 'check-failed' },
      account: { state: 'check-failed' },
    });
    expect(await service.startSignIn(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });

    // Once child exits and group is gone, next read/start retries fenced stop and recovers.
    listEvents.emit('close', 0);
    groupGone = true;
    failKill = false;
    const r1 = await service.getReadiness(1, { refresh: true });
    expect(r1.account).toMatchObject({ state: 'signed-in', login: 'alice' });
    expect(service.getState(1).busy).toBe(false);

    // A normal stop after a reload, and an end after a failed stop, both reach the window by push.
    const busyPushes: boolean[] = [];
    const unsubscribe = service.onChange((_id, push) => {
      if ('state' in push && push.state) busyPushes.push(push.state.busy);
    });
    for (const failed of [false, true]) {
      failKill = failed;
      const pending = service.listRepositories(1, {
        page: 1,
        accountGeneration: r1.accountGeneration,
      });
      await new Promise((r) => setTimeout(r, 15));
      const events = currentEvents;
      reloadListener?.(1);
      expect(service.getState(1).busy).toBe(true);
      if (failed) {
        expect(await pending).toEqual({
          ok: false,
          failure: { code: 'stop-failed' },
        });
        expect(busyPushes.at(-1)).toBe(true);
      }
      events.emit('close', 0);
      await pending;
      await new Promise((r) => setTimeout(r, 5));
      expect(busyPushes.at(-1)).toBe(false);
    }
    unsubscribe();
    expect(service.getState(1).busy).toBe(false);

    // Also test a fenced resolver --version probe (only GhProcess knows that child).
    const probeChildEvents = new EventEmitter();
    const probeHandle: SpawnedProcessHandle = Object.assign(probeChildEvents, {
      whenSpawned: Promise.resolve(6001),
      pid: 6001,
      killed: false,
      exitCode: null,
      kill: () => false,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    let probeCall = 0;
    const probeSpawner = {
      spawnProcess: jest.fn((req: { args: readonly string[] }) => {
        if (req.args.includes('--version')) {
          probeCall++;
          if (probeCall === 1) return probeHandle;
          const okEvents = new EventEmitter();
          const okOut = new PassThrough();
          const okErr = new PassThrough();
          setImmediate(() => {
            okOut.end(`gh version ${catalog.GH_VERSION}\n`);
            okErr.end();
            okEvents.emit('close', 0);
          });
          return Object.assign(okEvents, {
            whenSpawned: Promise.resolve(6002),
            pid: 6002,
            killed: false,
            exitCode: null,
            kill: () => false,
            stdin: new PassThrough(),
            stdout: okOut,
            stderr: okErr,
          }) satisfies SpawnedProcessHandle;
        }
        return spawnProcess(req as { args: readonly string[]; stdin?: string });
      }),
    };
    const probeLock = new GhUseLock();
    let probeGroupGone = false;
    const probeProcesses = new GhProcess(probeSpawner, {
      platform: 'linux',
      lock: probeLock,
      killTree: jest.fn(async (_pid, _sig, onError) => {
        onError?.(new Error('kill failed'));
      }),
      groupAbsent: () => probeGroupGone,
      stopMs: 15,
    });
    const realGhDir = join(root, 'bin');
    fs.mkdirSync(realGhDir, { recursive: true });
    const fakeGhBin = join(realGhDir, 'gh');
    fs.writeFileSync(fakeGhBin, 'stub');
    fs.chmodSync(fakeGhBin, 0o755);
    const realGhResolver = Object.assign(
      new GhExecutableResolver(
        {
          processes: probeProcesses,
          lock: probeLock,
          cwd: root,
          env: { PATH: realGhDir },
          platform: 'linux',
          timeoutMs: 15,
        },
        'gh',
      ),
      { setManagedBlocked: jest.fn() },
    );
    const probeService = new GithubSetupService({
      processes: probeProcesses,
      lock: probeLock,
      ghResolver: realGhResolver,
      gitResolver,
      request: {
        request: async () => ({ status: 200, body: asyncBytes(['']) }),
      },
      mainWindow: {
        mainWindowId: () => 1,
        captureDelivery: () => (d) => d(),
        onReload: () => () => undefined,
        onDestroyed: () => () => undefined,
      },
      folderPicker: {
        chooseDirectory: async () => root,
        showFolder: async () => true,
      },
      externalPage: { open: async () => true },
      getActiveWorkspacePath: () => null,
      cwd: root,
      installSupported: true,
      platform: 'linux',
    });

    const probeFail = await probeService.getReadiness(1);
    expect(probeFail.cli.state).toBe('check-failed');
    await new Promise((r) => setTimeout(r, 25));
    expect(probeService.getState(1).busy).toBe(true);

    probeChildEvents.emit('close', 0);
    probeGroupGone = true;
    const probeRecovered = await probeService.getReadiness(1, {
      refresh: true,
    });
    expect(probeRecovered.cli.state).toBe('ready');
    expect(probeService.getState(1).busy).toBe(false);
  });

  it('retries ownerless stop-failed sign-in on destruction and before starts, and prevents concurrent starts from both passing (N3, Y2)', async () => {
    const h = createTrackedHarness();
    let allowSignInStop = false;
    let signInStopCalls = 0;
    const signInEnd = deferred<{ kind: 'closed'; code: number | null }>();
    h.setProcessHandler((input) => {
      if (input.args[0] === 'auth' && input.args[1] === 'login') {
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes([
            `one-time code: ${SYNTHETIC_DEVICE_CODE}\n${SIGN_IN_DEVICE_ADDRESS}\n`,
          ]),
          end: signInEnd.promise,
          stop: async () => {
            signInStopCalls++;
            if (!allowSignInStop) return 'unconfirmed';
            signInEnd.resolve({ kind: 'closed', code: 0 });
            return 'confirmed';
          },
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });

    const signIn = await h.service.startSignIn(1);
    if (!signIn.ok) throw new Error('Expected signIn start');
    await new Promise((r) => setTimeout(r, 15));

    // Window 1 destroyed -> signIn enters stop-failed -> host retries on ownerless entry -> still unconfirmed.
    h.mainWindow.triggerDestroyed(1);
    h.mainWindow.setMainWindow(2);
    await new Promise((r) => setTimeout(r, 25));
    expect(h.service.getState(2)).toMatchObject({
      busy: true,
      signIn: { attemptId: signIn.value.attemptId, state: 'stop-failed' },
    });
    expect(signInStopCalls).toBeGreaterThanOrEqual(2);

    // While unconfirmed, new starts in window 2 return busy.
    expect(await h.service.installCli(2)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(await h.service.startSignIn(2)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });

    // Once stop confirms, concurrent starts share one retry and only one acquires the slot!
    allowSignInStop = true;
    jest.spyOn(catalog, 'ghRelease').mockReturnValue(TEST_ASSET);
    jest.spyOn(pathChecks, 'executableGuard').mockReturnValue({});
    const dlGate = deferred<void>();
    h.setRequestHandler(async (_url, signal) => {
      signal.addEventListener('abort', () => dlGate.resolve(), { once: true });
      await dlGate.promise;
      throw new Error('aborted');
    });

    const [c1, c2] = await Promise.all([
      h.service.installCli(2),
      h.service.startSignIn(2),
    ]);
    const okCount = [c1.ok, c2.ok].filter(Boolean).length;
    expect(okCount).toBe(1);
    if (c1.ok) {
      expect(c2).toEqual({ ok: false, failure: { code: 'busy' } });
      await h.service.cancelInstall(2, c1.value.installId);
    } else if (c2.ok) {
      expect(c1).toEqual({ ok: false, failure: { code: 'busy' } });
      await h.service.cancelSignIn(2, c2.value.attemptId);
    }

    // No retry after shutdown starts.
    const callsAtShutdown = signInStopCalls;
    await h.service.terminateAll();
    expect(await h.service.startSignIn(2)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(signInStopCalls).toBe(callsAtShutdown);
  });

  it('keeps the question open after a failed Allow and accepts a second Allow', async () => {
    const h = createTrackedHarness();
    let setupWorks = false;
    let gitAuthFail = true;
    h.setProcessHandler((input) => {
      if (
        basename(input.path) === 'gh' &&
        input.args[0] === 'auth' &&
        input.args[1] === 'setup-git'
      ) {
        if (setupWorks) gitAuthFail = false;
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes([setupWorks ? '' : 'could not lock config file']),
          end: Promise.resolve({ kind: 'closed', code: setupWorks ? 0 : 1 }),
          stop: async () => 'confirmed',
        };
      }
      return makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        gitAuthFail,
      })(input);
    });
    const ready = await h.service.getReadiness(1);
    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected dest');
    const checkout = join(dest.value.parentPath, 'demo');
    const op = await h.service.startOperation(1, {
      requestId: 'failed-allow',
      expectedLogin: 'alice',
      accountGeneration: ready.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: checkout,
      kind: 'clone',
      repository: 'alice/demo',
    });
    if (!op.ok) throw new Error('Expected op');
    const operationId = op.value.operationId;
    await waitForOperationSettlement(h.service, 1, operationId);
    h.setActiveWorkspacePath(checkout);
    await h.service.checkGitAccess(1, operationId);

    expect(
      await h.service.answerGitAccess(1, { operationId, answer: 'allow' }),
    ).toMatchObject({
      ok: true,
      value: {
        access: 'setup-failed',
        manualGitCommand: expect.stringContaining('auth setup-git'),
      },
    });
    setupWorks = true;
    expect(
      await h.service.answerGitAccess(1, { operationId, answer: 'allow' }),
    ).toMatchObject({ ok: true, value: { access: 'verified' } });
  });

  it('allows or declines Git access after an offline generation bump for the same login (N2)', async () => {
    const h = createTrackedHarness();
    let offline = false;
    let gitAuthFail = true;
    let setupGitCalls = 0;
    let currentUser = { login: 'alice', nodeId: 'USR_A' };

    h.setProcessHandler((input) => {
      if (basename(input.path) === 'gh' && input.args[0] === 'api' && offline) {
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['network error']),
          end: Promise.resolve({ kind: 'closed', code: 1 }),
          stop: async () => 'confirmed',
        };
      }
      if (
        basename(input.path) === 'gh' &&
        input.args[0] === 'auth' &&
        input.args[1] === 'setup-git'
      ) {
        setupGitCalls++;
        gitAuthFail = false;
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      }
      return makeFakeRepoHandler({
        login: currentUser.login,
        nodeId: currentUser.nodeId,
        gitAuthFail,
      })(input);
    });

    const r1 = await h.service.getReadiness(1);
    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected dest');

    const op1 = await h.service.startOperation(1, {
      requestId: 'n2-op1',
      expectedLogin: 'alice',
      accountGeneration: r1.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'demo'),
      kind: 'clone',
      repository: 'alice/demo',
    });
    if (!op1.ok) throw new Error('Expected op1');
    await waitForOperationSettlement(h.service, 1, op1.value.operationId);
    const checkout1 = join(dest.value.parentPath, 'demo');
    h.setActiveWorkspacePath(checkout1);
    expect(
      await h.service.checkGitAccess(1, op1.value.operationId),
    ).toMatchObject({
      ok: true,
      value: { access: 'needs-setup' },
    });

    // Offline listRepositories advances accountGeneration, then online readiness restores alice at higher generation.
    offline = true;
    await h.service.listRepositories(1, {
      page: 1,
      accountGeneration: r1.accountGeneration,
    });
    offline = false;
    const r2 = await h.service.getReadiness(1, { refresh: true });
    expect(r2.accountGeneration).toBeGreaterThan(r1.accountGeneration);

    // Allow succeeds with the same login despite the higher accountGeneration.
    const allowed = await h.service.answerGitAccess(1, {
      operationId: op1.value.operationId,
      answer: 'allow',
    });
    expect(allowed).toMatchObject({
      ok: true,
      value: { access: 'verified' },
    });
    expect(setupGitCalls).toBe(1);

    // Second clone: Not now succeeds even after generation bump and stays declined.
    gitAuthFail = true;
    const dir2 = join(h.root, 'parent2');
    fs.mkdirSync(dir2, { recursive: true });
    h.folderPicker.chooseDirectory = async () => dir2;
    const dest2 = await h.service.chooseDestination(1);
    if (!dest2.ok || !dest2.value) throw new Error('Expected dest2');
    const op2 = await h.service.startOperation(1, {
      requestId: 'n2-op2',
      expectedLogin: 'alice',
      accountGeneration: r2.accountGeneration,
      destinationId: dest2.value.destinationId,
      expectedChildPath: join(dest2.value.parentPath, 'demo'),
      kind: 'clone',
      repository: 'alice/demo',
    });
    if (!op2.ok) throw new Error('Expected op2');
    await waitForOperationSettlement(h.service, 1, op2.value.operationId);
    h.setActiveWorkspacePath(join(dest2.value.parentPath, 'demo'));
    expect(
      await h.service.checkGitAccess(1, op2.value.operationId),
    ).toMatchObject({
      ok: true,
      value: { access: 'needs-setup' },
    });

    // Switch account to bob -> allow is refused (inconclusive).
    currentUser = { login: 'bob', nodeId: 'USR_B' };
    await h.service.getReadiness(1, { refresh: true });
    const allowWrongUser = await h.service.answerGitAccess(1, {
      operationId: op2.value.operationId,
      answer: 'allow',
    });
    expect(allowWrongUser).toMatchObject({
      ok: true,
      value: { access: 'inconclusive' },
    });
    expect(setupGitCalls).toBe(1);

    // Re-check as alice -> needs-setup, then switch to bob and decline -> stores declined.
    currentUser = { login: 'alice', nodeId: 'USR_A' };
    await h.service.getReadiness(1, { refresh: true });
    expect(
      await h.service.checkGitAccess(1, op2.value.operationId),
    ).toMatchObject({
      ok: true,
      value: { access: 'needs-setup' },
    });
    currentUser = { login: 'bob', nodeId: 'USR_B' };
    await h.service.getReadiness(1, { refresh: true });
    const declined = await h.service.answerGitAccess(1, {
      operationId: op2.value.operationId,
      answer: 'not-now',
    });
    expect(declined).toMatchObject({
      ok: true,
      value: { access: 'declined' },
    });
    currentUser = { login: 'alice', nodeId: 'USR_A' };
    expect(
      await h.service.checkGitAccess(1, op2.value.operationId),
    ).toMatchObject({
      ok: true,
      value: { access: 'declined' },
    });
  });

  it('accepts one answer per open question in a turn and serializes concurrent checks (N4, Y3)', async () => {
    const h = createTrackedHarness();
    let gitAuthFail = true;
    let setupGitCalls = 0;
    const setupGate = deferred<void>();

    h.setProcessHandler((input) => {
      if (
        basename(input.path) === 'gh' &&
        input.args[0] === 'auth' &&
        input.args[1] === 'setup-git'
      ) {
        setupGitCalls++;
        gitAuthFail = false;
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: setupGate.promise.then(() => ({
            kind: 'closed' as const,
            code: 0,
          })),
          stop: async () => 'confirmed',
        };
      }
      return makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        gitAuthFail,
      })(input);
    });

    const r = await h.service.getReadiness(1);
    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected dest');
    const op = await h.service.startOperation(1, {
      requestId: 'n4-op',
      expectedLogin: 'alice',
      accountGeneration: r.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'demo'),
      kind: 'clone',
      repository: 'alice/demo',
    });
    if (!op.ok) throw new Error('Expected op');
    await waitForOperationSettlement(h.service, 1, op.value.operationId);
    h.setActiveWorkspacePath(join(dest.value.parentPath, 'demo'));
    expect(
      await h.service.checkGitAccess(1, op.value.operationId),
    ).toMatchObject({
      ok: true,
      value: { access: 'needs-setup' },
    });

    // Two answers in the same turn (allow + allow, plus not-now) + concurrent check:
    const pAllow1 = h.service.answerGitAccess(1, {
      operationId: op.value.operationId,
      answer: 'allow',
    });
    const pAllow2 = h.service.answerGitAccess(1, {
      operationId: op.value.operationId,
      answer: 'allow',
    });
    const pNotNow = h.service.answerGitAccess(1, {
      operationId: op.value.operationId,
      answer: 'not-now',
    });
    const pCheck = h.service.checkGitAccess(1, op.value.operationId);

    expect(await pAllow2).toEqual({
      ok: false,
      failure: { code: 'unexpected', operationId: op.value.operationId },
    });
    expect(await pNotNow).toEqual({
      ok: false,
      failure: { code: 'unexpected', operationId: op.value.operationId },
    });

    setupGate.resolve();
    expect(await pAllow1).toMatchObject({
      ok: true,
      value: { access: 'verified' },
    });
    expect(await pCheck).toMatchObject({
      ok: true,
      value: { access: 'verified' },
    });
    expect(setupGitCalls).toBe(1);
  });

  it('pushes idle after a confirmed retry of an ownerless stop-failed install in a replacement window', async () => {
    const h = createTrackedHarness();
    jest.spyOn(catalog, 'ghRelease').mockReturnValue(TEST_ASSET);
    jest.spyOn(pathChecks, 'executableGuard').mockReturnValue({});
    const extractionStarted = deferred<void>();
    const extractionEnd = deferred<{ kind: 'closed'; code: number | null }>();
    const destroyedRetry = deferred<void>();
    let ownerDestroyed = false;
    let stopResult: 'confirmed' | 'unconfirmed' = 'unconfirmed';
    h.setProcessHandler((input) => {
      if (input.args[0] === '-tvf') {
        extractionStarted.resolve();
        return {
          stdout: asyncBytes(['-rwx------ owner ' + TEST_ASSET.member]),
          stderr: asyncBytes(['']),
          end: extractionEnd.promise,
          stop: async () => {
            if (ownerDestroyed) destroyedRetry.resolve();
            if (stopResult === 'confirmed')
              extractionEnd.resolve({ kind: 'closed', code: null });
            return stopResult;
          },
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });
    const install = await h.service.installCli(1);
    if (!install.ok) throw new Error('Expected install start');
    await extractionStarted.promise;
    expect(
      await h.service.cancelInstall(1, install.value.installId),
    ).toMatchObject({
      ok: true,
      value: { state: 'stop-failed' },
    });
    ownerDestroyed = true;
    h.mainWindow.triggerDestroyed(1);
    h.mainWindow.setMainWindow(2);
    await destroyedRetry.promise;
    expect(h.service.getState(2)).toMatchObject({
      busy: true,
      install: { installId: install.value.installId, state: 'stop-failed' },
    });
    expect(await h.service.installCli(2)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    h.pushes.length = 0;
    stopResult = 'confirmed';
    const readinessStarted = deferred<void>();
    const readinessGate = deferred<void>();
    h.setProcessHandler((input) => {
      const reply = makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(
        input,
      );
      if (input.args[0] === 'auth' && input.args[1] === 'status') {
        readinessStarted.resolve();
        return { ...reply, end: readinessGate.promise.then(() => reply.end) };
      }
      return reply;
    });
    const refresh = h.service.getReadiness(2, { refresh: true });
    await readinessStarted.promise;
    try {
      // The retry must push before a readiness result can emit another snapshot.
      expect(h.pushes).toEqual(
        expect.arrayContaining([
          {
            ownerWindowId: 2,
            push: expect.objectContaining({
              state: expect.objectContaining({
                busy: false,
                install: expect.objectContaining({
                  installId: install.value.installId,
                  state: 'cancelled',
                }),
              }),
            }),
          },
        ]),
      );
      expect(h.service.getState(2)).toMatchObject({
        busy: false,
        install: { installId: install.value.installId, state: 'cancelled' },
      });
      expect(h.pushes.every((entry) => entry.ownerWindowId === 2)).toBe(true);
    } finally {
      readinessGate.resolve();
      await refresh;
    }
  });

  it('reports busy: false after a confirmed Retry stop that follows a failed host retry', async () => {
    const h = createTrackedHarness();
    const cloneStarted = deferred<void>();
    let closeChild!: (v: { kind: 'closed'; code: number | null }) => void;
    let stopResult: 'confirmed' | 'unconfirmed' = 'unconfirmed';
    h.setProcessHandler((input) => {
      if (basename(input.path) === 'git' && input.args.includes('clone')) {
        cloneStarted.resolve();
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: new Promise((resolve) => {
            closeChild = resolve;
          }),
          stop: async () => stopResult,
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });
    const r = await h.service.getReadiness(1);
    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected dest');
    const op = await h.service.startOperation(1, {
      requestId: 'retry-stop-busy',
      expectedLogin: 'alice',
      accountGeneration: r.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'demo'),
      kind: 'clone',
      repository: 'alice/demo',
    });
    if (!op.ok) throw new Error('Expected op');
    await cloneStarted.promise;
    expect(
      await h.service.cancelOperation(1, op.value.operationId),
    ).toMatchObject({ value: { state: 'stop-failed' } });
    // The host retries before this read, and the stop fails again.
    await h.service.getReadiness(1, { refresh: true });
    expect(h.service.getState(1).busy).toBe(true);

    stopResult = 'confirmed';
    closeChild({ kind: 'closed', code: null });
    expect(
      await h.service.cancelOperation(1, op.value.operationId),
    ).toMatchObject({ value: { state: 'cancelled' } });
    expect(h.pushes.at(-1)?.push).toMatchObject({ state: { busy: false } });
    expect(h.service.getState(1).busy).toBe(false);
  });

  it.each(['needs-setup', 'offline-api', 'offline-git', 'verified'] as const)(
    'stores "Not now" during a waiting check that ends with %s',
    async (outcome) => {
      const h = createTrackedHarness();
      let checking = false;
      h.setProcessHandler((input) => {
        if (
          checking &&
          ((outcome === 'offline-api' &&
            basename(input.path) === 'gh' &&
            input.args[0] === 'api') ||
            (outcome === 'offline-git' &&
              basename(input.path) === 'git' &&
              input.args.includes('ls-remote')))
        ) {
          return {
            stdout: asyncBytes(['']),
            stderr: asyncBytes(['network error']),
            end: Promise.resolve({ kind: 'closed', code: 1 }),
            stop: async () => 'confirmed',
          };
        }
        return makeFakeRepoHandler({
          login: 'alice',
          nodeId: 'USR_A',
          gitAuthFail: !checking || outcome !== 'verified',
        })(input);
      });
      const r = await h.service.getReadiness(1);
      const dest = await h.service.chooseDestination(1);
      if (!dest.ok || !dest.value) throw new Error('Expected dest');
      const op = await h.service.startOperation(1, {
        requestId: 'waiting-check',
        expectedLogin: 'alice',
        accountGeneration: r.accountGeneration,
        destinationId: dest.value.destinationId,
        expectedChildPath: join(dest.value.parentPath, 'demo'),
        kind: 'clone',
        repository: 'alice/demo',
      });
      if (!op.ok) throw new Error('Expected op');
      const { operationId } = op.value;
      await waitForOperationSettlement(h.service, 1, operationId);
      h.setActiveWorkspacePath(join(dest.value.parentPath, 'demo'));
      expect(await h.service.checkGitAccess(1, operationId)).toMatchObject({
        value: { access: 'needs-setup' },
      });

      const stopGate = deferred<void>();
      let fenced = true;
      h.processes.hasFenced = () => fenced;
      h.processes.retryFenced = async () => {
        await stopGate.promise;
        fenced = false;
        return 'confirmed';
      };
      checking = true;
      const check = h.service.checkGitAccess(1, operationId);
      expect(
        await h.service.answerGitAccess(1, { operationId, answer: 'not-now' }),
      ).toMatchObject({ ok: true, value: { access: 'declined' } });
      stopGate.resolve();
      expect(await check).toMatchObject({
        ok: true,
        value: { access: outcome === 'verified' ? 'verified' : 'declined' },
      });
      if (outcome !== 'verified') {
        expect(h.service.getState(1).operations).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              operationId,
              access: 'declined',
              manualGitCommand: expect.stringContaining('auth setup-git'),
            }),
          ]),
        );
      }
    },
  );

  it.each(['verified', 'read-only', 'empty'] as const)(
    'ends a refusal when a check proves %s, but not when it proves nothing',
    async (proven) => {
      const h = createTrackedHarness();
      let mode: 'needs-setup' | 'proven' | 'offline' = 'needs-setup';
      h.setProcessHandler((input) => {
        if (
          mode === 'offline' &&
          (input.args[0] === 'api' || input.args.includes('ls-remote'))
        )
          return {
            stdout: asyncBytes(['']),
            stderr: asyncBytes(['network error']),
            end: Promise.resolve({ kind: 'closed', code: 1 }),
            stop: async () => 'confirmed',
          };
        return makeFakeRepoHandler({
          login: 'alice',
          nodeId: 'USR_A',
          gitAuthFail: mode === 'needs-setup',
          canPush: mode !== 'proven' || proven !== 'read-only',
          empty: mode === 'proven' && proven === 'empty',
        })(input);
      });
      const r = await h.service.getReadiness(1);
      const dest = await h.service.chooseDestination(1);
      if (!dest.ok || !dest.value) throw new Error('Expected dest');
      const op = await h.service.startOperation(1, {
        requestId: 'proof-after-refusal',
        expectedLogin: 'alice',
        accountGeneration: r.accountGeneration,
        destinationId: dest.value.destinationId,
        expectedChildPath: join(dest.value.parentPath, 'demo'),
        kind: 'clone',
        repository: 'alice/demo',
      });
      if (!op.ok) throw new Error('Expected op');
      const { operationId } = op.value;
      await waitForOperationSettlement(h.service, 1, operationId);
      h.setActiveWorkspacePath(join(dest.value.parentPath, 'demo'));
      const check = async () => {
        const result = await h.service.checkGitAccess(1, operationId);
        return result.ok ? result.value.access : result.failure.code;
      };
      expect(await check()).toBe('needs-setup');
      expect(
        await h.service.answerGitAccess(1, { operationId, answer: 'not-now' }),
      ).toMatchObject({ ok: true, value: { access: 'declined' } });

      mode = 'offline';
      expect(await check()).toBe('declined');
      mode = 'proven';
      expect(await check()).toBe(proven);
      mode = 'offline';
      expect(await check()).toBe('inconclusive');
    },
  );

  it('never reports network/timeout/http failures as identity-changed, clears readiness and pushes on account loss, and still reports real account changes as identity-changed (N5, M2)', async () => {
    const h = createTrackedHarness();
    let mode: 'ok' | 'network' | 'http-401' | 'http-503' | 'bob' = 'ok';

    h.setProcessHandler((input) => {
      if (basename(input.path) === 'gh' && input.args[0] === 'api') {
        if (mode === 'network') {
          return {
            stdout: asyncBytes(['']),
            stderr: asyncBytes(['connection refused']),
            end: Promise.resolve({ kind: 'closed', code: 1 }),
            stop: async () => 'confirmed',
          };
        }
        if (mode === 'http-401') {
          return {
            stdout: asyncBytes([
              httpReply(401, { message: 'Bad credentials' }),
            ]),
            stderr: asyncBytes(['']),
            end: Promise.resolve({ kind: 'closed', code: 1 }),
            stop: async () => 'confirmed',
          };
        }
        if (mode === 'http-503') {
          return {
            stdout: asyncBytes([httpReply(503, { message: 'Unavailable' })]),
            stderr: asyncBytes(['']),
            end: Promise.resolve({ kind: 'closed', code: 1 }),
            stop: async () => 'confirmed',
          };
        }
        if (mode === 'bob') {
          return makeFakeRepoHandler({ login: 'bob', nodeId: 'USR_B' })(input);
        }
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });

    const r1 = await h.service.getReadiness(1);
    expect(r1.account).toMatchObject({ state: 'signed-in', login: 'alice' });
    const pushesBefore = h.pushes.length;

    // 1. Offline failure on listRepositories returns network (not identity-changed), clears readiness, and pushes.
    mode = 'network';
    const netRes = await h.service.listRepositories(1, {
      page: 1,
      accountGeneration: r1.accountGeneration,
    });
    expect(netRes).toEqual({ ok: false, failure: { code: 'network' } });
    expect(h.service.getState(1).readiness).toBeNull();
    expect(h.pushes.length).toBeGreaterThan(pushesBefore);
    expect(h.pushes[h.pushes.length - 1].push.state.readiness).toBeNull();

    // Subsequent call without re-checking readiness agrees with state (signed-out).
    mode = 'ok';
    expect(
      await h.service.listRepositories(1, {
        page: 1,
        accountGeneration: r1.accountGeneration,
      }),
    ).toEqual({ ok: false, failure: { code: 'signed-out' } });

    // Re-check readiness, then HTTP 503 on listOwners -> unexpected (not identity-changed).
    const r2 = await h.service.getReadiness(1, { refresh: true });
    mode = 'http-503';
    expect(
      await h.service.listOwners(1, {
        accountGeneration: r2.accountGeneration,
      }),
    ).toEqual({ ok: false, failure: { code: 'unexpected' } });
    expect(h.service.getState(1).readiness).toBeNull();

    // Re-check readiness, then HTTP 401 -> signed-out and readiness cleared + pushed.
    const r3 = await h.service.getReadiness(1, { refresh: true });
    const pushesBefore401 = h.pushes.length;
    mode = 'http-401';
    expect(
      await h.service.listRepositories(1, {
        page: 1,
        accountGeneration: r3.accountGeneration,
      }),
    ).toEqual({ ok: false, failure: { code: 'signed-out' } });
    expect(h.service.getState(1).readiness).toBeNull();
    expect(h.pushes.length).toBeGreaterThan(pushesBefore401);
    expect(h.pushes[h.pushes.length - 1].push.state.readiness).toBeNull();

    // Real account switch to bob -> still gives identity-changed.
    mode = 'ok';
    const r4 = await h.service.getReadiness(1, { refresh: true });
    mode = 'bob';
    expect(
      await h.service.listRepositories(1, {
        page: 1,
        accountGeneration: r4.accountGeneration,
      }),
    ).toEqual({ ok: false, failure: { code: 'identity-changed' } });
  });

  it('refuses foreign checkGitAccess in flight (N7), clears inFlightReadiness on reload (N11), retries retained boot recovery (N1), and opens retainedPath with proved identity in showFolder (N10)', async () => {
    const h = createTrackedHarness();
    const checkGate = deferred<void>();
    let holdLsRemote = false;

    h.setProcessHandler((input) => {
      if (
        basename(input.path) === 'git' &&
        input.args.includes('ls-remote') &&
        holdLsRemote
      ) {
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: checkGate.promise.then(() => ({
            kind: 'closed' as const,
            code: 0,
          })),
          stop: async () => {
            checkGate.resolve();
            return 'confirmed';
          },
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });

    const r = await h.service.getReadiness(1);
    const dest = await h.service.chooseDestination(1);
    if (!dest.ok || !dest.value) throw new Error('Expected dest');
    const op = await h.service.startOperation(1, {
      requestId: 'n7-op',
      expectedLogin: 'alice',
      accountGeneration: r.accountGeneration,
      destinationId: dest.value.destinationId,
      expectedChildPath: join(dest.value.parentPath, 'demo'),
      kind: 'clone',
      repository: 'alice/demo',
    });
    if (!op.ok) throw new Error('Expected op');
    await waitForOperationSettlement(h.service, 1, op.value.operationId);

    // N7: while window 1's checkGitAccess is in flight, window 2 receives unexpected refusal, never window 1's data.
    h.setActiveWorkspacePath(join(dest.value.parentPath, 'demo'));
    holdLsRemote = true;
    const p1 = h.service.checkGitAccess(1, op.value.operationId);
    await new Promise((res) => setTimeout(res, 15));
    const p2 = await h.service.checkGitAccess(2, op.value.operationId);
    expect(p2).toEqual({ ok: false, failure: { code: 'unexpected' } });
    checkGate.resolve();
    expect(await p1).toMatchObject({
      ok: true,
      value: { operationId: op.value.operationId },
    });

    // N11: reload aborts readiness check and clears inFlightReadiness so the reloaded page runs a fresh check.
    const slowReadinessGate = deferred<void>();
    let allowFastReadiness = false;
    h.setProcessHandler((input) => {
      if (
        basename(input.path) === 'gh' &&
        input.args.includes('user') &&
        !allowFastReadiness
      ) {
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: slowReadinessGate.promise.then(() => ({
            kind: 'closed' as const,
            code: 1,
          })),
          stop: async () => 'confirmed',
        };
      }
      return makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' })(input);
    });
    const abortedReadiness = h.service.getReadiness(1, { refresh: true });
    await new Promise((res) => setTimeout(res, 10));
    h.mainWindow.triggerReload(1);
    allowFastReadiness = true;
    const freshReadiness = await h.service.getReadiness(1);
    expect(freshReadiness.account).toMatchObject({
      state: 'signed-in',
      login: 'alice',
    });
    slowReadinessGate.resolve();
    expect((await abortedReadiness).account.state).toBe('check-failed');

    // N1 retained boot recovery: recoverAtBoot returns stop-failed -> busy: true -> next start retries installer.retryStop() and frees slot.
    const hBoot = createTrackedHarness();
    hBoot.setProcessHandler(
      makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' }),
    );
    const installer = (
      hBoot.service as unknown as {
        installer: {
          recoverAtBoot: () => Promise<string>;
          retryStop: () => Promise<boolean>;
        };
      }
    ).installer;
    jest.spyOn(installer, 'recoverAtBoot').mockResolvedValueOnce('stop-failed');
    const retrySpy = jest
      .spyOn(installer, 'retryStop')
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    expect(await hBoot.service.recoverAtBoot()).toBe('stop-failed');
    expect(hBoot.service.getState(1).busy).toBe(true);
    expect(await hBoot.service.startSignIn(1)).toEqual({
      ok: false,
      failure: { code: 'busy' },
    });
    expect(retrySpy).toHaveBeenCalledTimes(1);
    expect(await hBoot.service.getReadiness(1)).toMatchObject({
      account: { state: 'signed-in' },
    });
    expect(retrySpy).toHaveBeenCalledTimes(2);
    expect(hBoot.service.getState(1).busy).toBe(false);

    // N10: showFolder opens a retainedPath whose identity was proved (post-rename .git missing), and refuses unproved retainedPath.
    const provedDir = join(h.root, 'retained-proved');
    fs.mkdirSync(provedDir, { recursive: true });
    const provedStat = fs.statSync(provedDir, { bigint: true });
    const runner = (
      h.service as unknown as {
        runner: {
          operations: Map<
            string,
            {
              ownerWindowId: number;
              blockKey?: string;
              record: OperationRecord;
              abortController: AbortController;
              dismissed: boolean;
            }
          >;
        };
      }
    ).runner;
    const opEntry = runner.operations.get(op.value.operationId);
    if (!opEntry) throw new Error('Expected opEntry');
    // Inject a cloned-failure-like retainedPath + proved staging on a dedicated record copy.
    const provedId = 'op-n10-proved';
    const unprovedId = 'op-n10-unproved';
    runner.operations.set(provedId, {
      ...opEntry,
      record: {
        ...opEntry.record,
        operationId: provedId,
        checkout: undefined,
        retainedPath: provedDir,
        staging: {
          realPath: fs.realpathSync.native(provedDir),
          dev: provedStat.dev,
          ino: provedStat.ino,
        },
      },
    });
    runner.operations.set(unprovedId, {
      ...opEntry,
      record: {
        ...opEntry.record,
        operationId: unprovedId,
        checkout: undefined,
        retainedPath: provedDir,
        staging: undefined,
      },
    });
    expect(await h.service.showFolder(1, provedId)).toEqual({ shown: true });
    expect(await h.service.showFolder(1, unprovedId)).toEqual({ shown: false });
  });

  describe('work of a closed window', () => {
    type Handler = (input: StartInput) => OwnedProcess;
    const closeAndReopen = (h: Harness) => {
      h.mainWindow.triggerDestroyed(1);
      h.mainWindow.setMainWindow(2);
    };
    const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));

    async function startClone(h: Harness) {
      const r = await h.service.getReadiness(1);
      const dest = await h.service.chooseDestination(1);
      if (!dest.ok || !dest.value) throw new Error('Expected dest');
      const op = await h.service.startOperation(1, {
        requestId: 'closed-window-clone',
        expectedLogin: 'alice',
        accountGeneration: r.accountGeneration,
        destinationId: dest.value.destinationId,
        expectedChildPath: join(dest.value.parentPath, 'demo'),
        kind: 'clone',
        repository: 'alice/demo',
      });
      if (!op.ok) throw new Error('Expected clone start');
      return op.value.operationId;
    }

    async function startCreate(h: Harness) {
      const r = await h.service.getReadiness(1);
      const owners = await h.service.listOwners(1, {
        accountGeneration: r.accountGeneration,
      });
      const dest = await h.service.chooseDestination(1);
      if (!owners.ok || !dest.ok || !dest.value)
        throw new Error('Expected grants');
      return () =>
        h.service
          .startOperation(1, {
            requestId: 'closed-window-create',
            expectedLogin: 'alice',
            accountGeneration: r.accountGeneration,
            destinationId: dest.value?.destinationId ?? '',
            expectedChildPath: join(dest.value?.parentPath ?? '', 'new-repo'),
            kind: 'create',
            owner: 'alice',
            ownerChoiceId: owners.value.owners[0].ownerChoiceId,
            name: 'new-repo',
            visibility: 'private',
          })
          .then((op) => {
            if (!op.ok) throw new Error('Expected create start');
            return op.value.operationId;
          });
    }

    const isCreate = (input: StartInput) =>
      String(input.stdin ?? '').includes('createRepository');

    /** A clone that runs until it is stopped. */
    function hangingClone(
      base: Handler,
      stopResult: () => 'confirmed' | 'unconfirmed' = () => 'confirmed',
    ) {
      const started = deferred<void>();
      const end = deferred<{ kind: 'closed'; code: number | null }>();
      let stops = 0;
      const handler: Handler = (input) => {
        if (basename(input.path) !== 'git' || !input.args.includes('clone')) {
          return base(input);
        }
        started.resolve();
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes(['']),
          end: end.promise,
          stop: async () => {
            stops++;
            const result = stopResult();
            if (result === 'confirmed')
              end.resolve({ kind: 'closed', code: null });
            return result;
          },
        };
      };
      return { handler, started: started.promise, stops: () => stops };
    }

    /** A sign-in that waits for the user until it is stopped. */
    function hangingSignIn(
      stopResult: () => 'confirmed' | 'unconfirmed' = () => 'confirmed',
    ) {
      const end = deferred<{ kind: 'closed'; code: number | null }>();
      let starts = 0;
      const base = makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' });
      const handler: Handler = (input) => {
        if (input.args[0] !== 'auth' || input.args[1] !== 'login') {
          return base(input);
        }
        starts++;
        return {
          stdout: asyncBytes(['']),
          stderr: asyncBytes([
            `one-time code: ${SYNTHETIC_DEVICE_CODE}\n${SIGN_IN_DEVICE_ADDRESS}\n`,
          ]),
          end: end.promise,
          stop: async () => {
            const result = stopResult();
            if (result === 'confirmed')
              end.resolve({ kind: 'closed', code: null });
            return result;
          },
        };
      };
      return { handler, starts: () => starts };
    }

    it('lets the next main window see and cancel a running clone', async () => {
      const h = createTrackedHarness();
      const clone = hangingClone(
        makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' }),
      );
      h.setProcessHandler(clone.handler);
      const operationId = await startClone(h);
      await clone.started;
      const before = h.service.getState(1).revision;
      closeAndReopen(h);

      const state = h.service.getState(2);
      expect(state).toMatchObject({
        busy: true,
        readiness: null,
        operations: [{ operationId, state: 'running' }],
      });
      expect(state.revision).toBeGreaterThan(before);
      expect(h.service.getState(2).revision).toBe(state.revision);
      expect(clone.stops()).toBe(0);
      expect(h.service.getState(1).operations).toEqual([]);

      expect(await h.service.cancelOperation(2, operationId)).toMatchObject({
        ok: true,
        value: { state: 'cancelled' },
      });
      expect(h.service.getState(2).busy).toBe(false);
    });

    it('shows a clone that finished before the next window opened', async () => {
      const h = createTrackedHarness();
      h.setProcessHandler(
        makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' }),
      );
      const operationId = await startClone(h);
      h.mainWindow.triggerDestroyed(1);
      await settle(60);
      h.mainWindow.setMainWindow(2);
      expect(h.service.getState(2)).toMatchObject({
        busy: false,
        operations: [{ operationId, state: 'succeeded' }],
      });
    });

    it('gives nothing to a window that is not the main window', async () => {
      const h = createTrackedHarness();
      const clone = hangingClone(
        makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' }),
      );
      h.setProcessHandler(clone.handler);
      const operationId = await startClone(h);
      await clone.started;
      h.mainWindow.triggerDestroyed(1);
      expect(h.service.getState(2).operations).toEqual([]);
      h.mainWindow.setMainWindow(2);
      expect(h.service.getState(3)).toMatchObject({
        busy: true,
        operations: [],
      });
      expect(await h.service.cancelOperation(3, operationId)).toEqual({
        ok: false,
        failure: { code: 'unexpected' },
      });
      expect(h.service.getState(2).operations).toHaveLength(1);
      expect(h.service.getState(3).operations).toEqual([]);
      await h.service.cancelOperation(2, operationId);
    });

    it('keeps the work of a live window when another window becomes the main window', async () => {
      const h = createTrackedHarness();
      const clone = hangingClone(
        makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' }),
      );
      h.setProcessHandler(clone.handler);
      const operationId = await startClone(h);
      await clone.started;
      h.mainWindow.setMainWindow(2);
      expect(h.service.getState(2).operations).toEqual([]);
      expect(h.service.getState(1).operations).toHaveLength(1);
      await h.service.cancelOperation(1, operationId);
    });

    it('does not send a create when the window closes before the request starts', async () => {
      const h = createTrackedHarness();
      const base = makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        notFoundRepos: ['new-repo'],
      });
      h.setProcessHandler(base);
      const start = await startCreate(h);
      const reading = deferred<void>();
      const gate = deferred<void>();
      let repositoryReads = 0;
      let creates = 0;
      h.setProcessHandler((input) => {
        if (isCreate(input)) creates++;
        const reply = base(input);
        if (
          input.args[0] === 'api' &&
          input.args.at(-1)?.startsWith('repos/') &&
          ++repositoryReads === 2
        ) {
          // The second read belongs to the create request, after the preflight.
          reading.resolve();
          return {
            ...reply,
            end: gate.promise.then(() => reply.end),
            stop: async () => {
              gate.resolve();
              return 'confirmed';
            },
          };
        }
        return reply;
      });
      const operationId = await start();
      await reading.promise;
      closeAndReopen(h);
      gate.resolve();
      await waitForOperationSettlement(h.service, 2, operationId);
      expect(creates).toBe(0);
      const [operation] = h.service.getState(2).operations;
      expect(operation).toMatchObject({ operationId, state: 'cancelled' });
      expect(operation.remote).toBeUndefined();
      expect(fs.readdirSync(h.parentDir)).toEqual([]);
    });

    it('finishes a create that was sent before the window closed', async () => {
      const h = createTrackedHarness();
      const base = makeFakeRepoHandler({
        login: 'alice',
        nodeId: 'USR_A',
        notFoundRepos: ['new-repo'],
      });
      h.setProcessHandler(base);
      const start = await startCreate(h);
      const sent = deferred<void>();
      const gate = deferred<void>();
      const stop = jest.fn(async () => 'confirmed' as const);
      h.setProcessHandler((input) => {
        const reply = base(input);
        if (!isCreate(input)) return reply;
        sent.resolve();
        return { ...reply, end: gate.promise.then(() => reply.end), stop };
      });
      const operationId = await start();
      await sent.promise;
      closeAndReopen(h);
      await settle(10);
      expect(stop).not.toHaveBeenCalled();
      gate.resolve();
      await waitForOperationSettlement(h.service, 2, operationId);
      expect(h.service.getState(2).operations).toMatchObject([
        { operationId, state: 'succeeded', remote: { createdByPtah: true } },
      ]);
    });

    it('lets the next window check an unconfirmed create and retry it', async () => {
      const h = createTrackedHarness();
      h.setProcessHandler(
        makeFakeRepoHandler({
          login: 'alice',
          nodeId: 'USR_A',
          notFoundRepos: ['new-repo'],
          onCreate: () => ({
            stdout: asyncBytes(['']),
            stderr: asyncBytes(['']),
            end: Promise.resolve({ kind: 'closed', code: 1 }),
            stop: async () => 'confirmed',
          }),
        }),
      );
      const operationId = await (await startCreate(h))();
      await waitForOperationSettlement(h.service, 1, operationId);
      closeAndReopen(h);
      expect(h.service.getState(2).operations).toMatchObject([
        { operationId, state: 'unconfirmed' },
      ]);
      expect(await h.service.checkCreated(2, operationId)).toMatchObject({
        ok: true,
        value: { createCheck: 'retry-allowed', retryId: expect.any(String) },
      });
    });

    it('keeps an install running for the next window, which can cancel it', async () => {
      const h = createTrackedHarness();
      jest.spyOn(catalog, 'ghRelease').mockReturnValue(TEST_ASSET);
      jest.spyOn(pathChecks, 'executableGuard').mockReturnValue({});
      const requested = deferred<AbortSignal>();
      h.setRequestHandler(async (_url, signal) => {
        requested.resolve(signal);
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        throw new Error('aborted');
      });
      const install = await h.service.installCli(1);
      if (!install.ok) throw new Error('Expected install start');
      const { installId } = install.value;
      const signal = await requested.promise;
      closeAndReopen(h);
      expect(h.service.getState(2)).toMatchObject({
        busy: true,
        install: { installId, state: 'running' },
      });
      expect(signal.aborted).toBe(false);
      expect(await h.service.cancelInstall(2, installId)).toMatchObject({
        ok: true,
        value: { installId, state: 'cancelled' },
      });
      expect(h.service.getState(2)).toMatchObject({
        busy: false,
        install: { installId, state: 'cancelled' },
      });
    });

    it('shows the result of an install that ended while no window was open', async () => {
      const h = createTrackedHarness();
      jest.spyOn(catalog, 'ghRelease').mockReturnValue(TEST_ASSET);
      jest.spyOn(pathChecks, 'executableGuard').mockReturnValue({});
      const requested = deferred<void>();
      const gate = deferred<void>();
      h.setRequestHandler(async () => {
        requested.resolve();
        await gate.promise;
        throw new Error('offline');
      });
      const install = await h.service.installCli(1);
      if (!install.ok) throw new Error('Expected install start');
      await requested.promise;
      h.mainWindow.triggerDestroyed(1);
      gate.resolve();
      await settle();
      h.mainWindow.setMainWindow(2);
      const state = h.service.getState(2);
      expect(state.busy).toBe(false);
      expect(state.install?.installId).toBe(install.value.installId);
      expect(['running', 'cancelling', 'cancelled']).not.toContain(
        state.install?.state,
      );
      expect(state.install?.state).toBeDefined();
    });

    it('cancels a waiting sign-in and shows that to the next window without its code', async () => {
      const h = createTrackedHarness();
      const login = hangingSignIn();
      h.setProcessHandler(login.handler);
      h.mainWindow.setQueuedDelivery(true);
      const signIn = await h.service.startSignIn(1);
      if (!signIn.ok) throw new Error('Expected sign-in start');
      const { attemptId } = signIn.value;
      await settle(15);
      expect(h.service.getState(1).signIn?.state).toBe('waiting');
      closeAndReopen(h);
      expect(h.service.getState(2).signIn).toEqual({
        attemptId,
        state: 'cancelling',
      });
      h.mainWindow.setQueuedDelivery(false);
      h.mainWindow.flushQueuedDeliveries();
      await settle();
      expect(h.service.getState(2)).toMatchObject({
        busy: false,
        signIn: { attemptId, state: 'cancelled' },
      });
      expect(h.pushes.some((entry) => entry.push.prompt)).toBe(false);
      expect(JSON.stringify(h.pushes)).not.toContain(SYNTHETIC_DEVICE_CODE);
    });

    it.each(['resolves', 'throws'] as const)(
      'cancels a sign-in whose window closes before gh %s',
      async (end) => {
        const h = createTrackedHarness();
        const login = hangingSignIn();
        h.setProcessHandler(login.handler);
        const resolving = deferred<void>();
        const gate = deferred<void>();
        const ready = await h.ghResolver.resolve({
          signal: new AbortController().signal,
        });
        jest.mocked(h.ghResolver.resolve).mockImplementationOnce(async () => {
          resolving.resolve();
          await gate.promise;
          if (end === 'throws') throw new Error('stopped');
          return ready;
        });
        const pending = h.service.startSignIn(1);
        await resolving.promise;
        const attemptId = h.service.getState(1).signIn?.attemptId;
        closeAndReopen(h);
        expect(h.service.getState(2).signIn?.state).toBe('cancelling');
        gate.resolve();
        expect(await pending).toEqual({
          ok: false,
          failure: { code: 'unexpected' },
        });
        await settle(10);
        expect(login.starts()).toBe(0);
        expect(h.service.getState(2)).toMatchObject({
          busy: false,
          signIn: { attemptId, state: 'cancelled' },
        });
        expect(h.pushes.some((entry) => entry.push.prompt)).toBe(false);
      },
    );

    it('shows a sign-in that did not stop, and its cancel retries the stop', async () => {
      const h = createTrackedHarness();
      let stopResult: 'confirmed' | 'unconfirmed' = 'unconfirmed';
      h.setProcessHandler(hangingSignIn(() => stopResult).handler);
      const signIn = await h.service.startSignIn(1);
      if (!signIn.ok) throw new Error('Expected sign-in start');
      const { attemptId } = signIn.value;
      await settle(15);
      closeAndReopen(h);
      await settle();
      expect(h.service.getState(2)).toMatchObject({
        busy: true,
        signIn: { attemptId, state: 'stop-failed' },
      });
      stopResult = 'confirmed';
      expect(await h.service.cancelSignIn(2, attemptId)).toEqual({
        ok: true,
        value: { attemptId, state: 'cancelled' },
      });
      expect(h.service.getState(2).busy).toBe(false);
    });

    it('shows a clone that did not stop, and its cancel retries the stop', async () => {
      const h = createTrackedHarness();
      let stopResult: 'confirmed' | 'unconfirmed' = 'unconfirmed';
      const clone = hangingClone(
        makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' }),
        () => stopResult,
      );
      h.setProcessHandler(clone.handler);
      const operationId = await startClone(h);
      await clone.started;
      expect(await h.service.cancelOperation(1, operationId)).toMatchObject({
        value: { state: 'stop-failed' },
      });
      closeAndReopen(h);
      await settle();
      expect(h.service.getState(2)).toMatchObject({
        busy: true,
        operations: [{ operationId, state: 'stop-failed' }],
      });
      stopResult = 'confirmed';
      expect(await h.service.cancelOperation(2, operationId)).toMatchObject({
        ok: true,
        value: { state: 'cancelled' },
      });
      expect(h.service.getState(2).busy).toBe(false);
    });

    it('retries the stop itself when the next window adopts the clone in the same turn', async () => {
      const h = createTrackedHarness();
      let stopResult: 'confirmed' | 'unconfirmed' = 'unconfirmed';
      const clone = hangingClone(
        makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' }),
        () => stopResult,
      );
      h.setProcessHandler(clone.handler);
      const operationId = await startClone(h);
      await clone.started;
      await h.service.cancelOperation(1, operationId);
      stopResult = 'confirmed';
      h.mainWindow.setMainWindow(2);
      h.mainWindow.triggerDestroyed(1);
      await settle();
      expect(h.service.getState(2)).toMatchObject({
        busy: false,
        operations: [{ operationId, state: 'cancelled' }],
      });
    });

    it('resets a Git access check that the closed window did not finish', async () => {
      const h = createTrackedHarness();
      const base = makeFakeRepoHandler({ login: 'alice', nodeId: 'USR_A' });
      h.setProcessHandler(base);
      const operationId = await startClone(h);
      await waitForOperationSettlement(h.service, 1, operationId);
      h.setActiveWorkspacePath(join(h.parentDir, 'demo'));
      const reading = deferred<void>();
      const gate = deferred<void>();
      h.setProcessHandler((input) => {
        const reply = base(input);
        if (basename(input.path) !== 'git' || !input.args.includes('ls-remote'))
          return reply;
        reading.resolve();
        return {
          ...reply,
          end: gate.promise.then(() => reply.end),
          stop: async () => {
            gate.resolve();
            return 'confirmed';
          },
        };
      });
      const check = h.service.checkGitAccess(1, operationId);
      await reading.promise;
      expect(h.service.getState(1).operations[0].access).toBe('checking');
      closeAndReopen(h);
      expect(h.service.getState(2).operations[0].access).toBe('not-checked');
      expect(await check).toMatchObject({ ok: false });
      expect(h.service.getState(2).operations[0].access).toBe('not-checked');

      h.setProcessHandler(base);
      expect(await h.service.checkGitAccess(2, operationId)).toMatchObject({
        ok: true,
        value: { access: 'verified' },
      });
    });
  });
});
