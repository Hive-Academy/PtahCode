import 'reflect-metadata';
import { createHash } from 'node:crypto';
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { container } from 'tsyringe';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  FileEditRpcHandlers,
  FileLinkRootPolicy,
  GitRpcHandlers,
  IndexingRpcHandlers,
  REMOTE_FILE_REFUSAL_MESSAGE,
  SessionRpcHandlers,
  runWithRpcSource,
} from '@ptah-extension/rpc-handlers';
import {
  REMOTE_ACCESS_SERVICE,
  dispatchRemoteRpc,
  type RemoteAccessService,
} from '@ptah-extension/remote-access';
import type { SessionRewindResult } from '@ptah-extension/shared';
import { RpcHandler, TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { IpcBridge } from '../ipc/ipc-bridge';
import { ElectronRemoteGateway } from './electron-remote-gateway';
import {
  registerRemoteAccess,
  wireRemoteAccess,
} from './register-remote-access';

jest.mock('electron', () => ({
  app: { getVersion: () => 'test', getPath: () => __dirname },
  ipcMain: {
    on: jest.fn(),
    handle: jest.fn(),
    removeHandler: jest.fn(),
    removeAllListeners: jest.fn(),
  },
}));

const BEFORE = 'before';
const AFTER = 'after';
const CORRELATION_ID = 'abcdefab-1234-4567-8abc-abcdefabcdef';
const SESSION_ID = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
const FOLDER_REFUSAL = {
  success: false,
  error: 'This folder is not available on a remote device.',
};
const FILE_REFUSAL = {
  success: false,
  reason: 'not-available-remotely',
  error: REMOTE_FILE_REFUSAL_MESSAGE,
};
const REWIND_REFUSAL = {
  canRewind: false,
  error: 'This rewind changes a file that is not available on a remote device.',
};
const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');

interface EnvelopeMessage {
  success?: boolean;
  data?: unknown;
  errorCode?: string;
}

async function setup() {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), 'ptah-remote-chat-work-')),
  );
  const root = join(base, 'project');
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(base, '.ssh', 'keys'), { recursive: true });
  await writeFile(join(root, '.env'), BEFORE);
  await writeFile(join(root, 'src', 'notes.ts'), BEFORE);
  await symlink(join('..', '.env'), join(root, 'src', 'linked.ts'));
  await symlink(join(base, '.ssh', 'keys'), join(root, 'linked-folder'));

  const scope = container.createChildContainer();
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const rpc = new RpcHandler(logger as unknown as Logger, undefined, undefined);
  const workspace = {
    getWorkspaceRoot: () => root,
    getWorkspaceFolders: () => [root],
  };
  scope.registerInstance(TOKENS.RPC_HANDLER, rpc);
  scope.registerInstance(TOKENS.LOGGER, logger);
  scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE, {});
  scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, workspace);
  registerRemoteAccess(scope);
  const rendererPath = resolve(__dirname, '../renderer/index.html');
  const sender = {
    id: 1,
    mainFrame: { url: pathToFileURL(rendererPath).href },
    isDestroyed: () => false,
    send: jest.fn(),
  };
  const bridge = new IpcBridge(scope, () => ({ webContents: sender }), [
    rendererPath,
  ]);
  bridge.initialize();
  wireRemoteAccess(scope, bridge);
  const service = scope.resolve<RemoteAccessService>(REMOTE_ACCESS_SERVICE);
  const gateway = new ElectronRemoteGateway(scope, bridge);
  const messages: EnvelopeMessage[] = [];
  const client = service.hub.open({
    readyState: 1,
    bufferedAmount: 0,
    ping: jest.fn(),
    terminate: jest.fn(),
    close: jest.fn(),
    send: jest.fn().mockImplementation((raw: string) => {
      messages.push(JSON.parse(raw) as EnvelopeMessage);
    }),
  });
  service.hub.authenticate(client, {
    deviceId: 'device-a',
    lastSeenAt: Date.now(),
    absoluteExpiresAt: Date.now() + 60_000,
  });

  const gitInfo = {
    getWorktrees: jest.fn(async () => []),
    probeEpoch: () => 0,
    onStatusChanged: jest.fn(() => ({ dispose: jest.fn() })),
    addWorktree: jest.fn(async () => ({ success: true })),
    stageFiles: jest.fn(async () => ({ success: true })),
  };
  new GitRpcHandlers(
    logger as never,
    rpc,
    workspace as never,
    gitInfo as never,
    { broadcastMessage: jest.fn(async () => undefined) } as never,
    { stat: jest.fn(async () => ({ type: 2 })) } as never,
  ).register();
  new FileEditRpcHandlers(
    logger as never,
    rpc,
    new FileLinkRootPolicy(workspace as never, gitInfo as never),
  ).register();

  // The files of the next rewind. Only a real run writes them, as in the SDK.
  let rewound: string[] | undefined = [];
  const rewindFiles = jest.fn(
    async (
      _session: string,
      _message: string,
      dryRun?: boolean,
    ): Promise<SessionRewindResult> => {
      if (dryRun) return { canRewind: true, filesChanged: rewound };
      for (const file of rewound ?? []) await writeFile(file, AFTER);
      return { canRewind: true };
    },
  );
  const none = {} as never;
  new SessionRpcHandlers(
    logger as never,
    rpc,
    {
      get: async () => ({ sessionId: SESSION_ID, workspaceId: root }),
    } as never,
    none,
    { captureException: jest.fn() } as never,
    workspace as never,
    none,
    none,
    { rewindFiles, isSessionActive: () => true } as never,
    { gateSessionAccount: async () => undefined } as never,
    none,
    none,
    none,
    none,
    none,
    none,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    undefined,
    undefined,
    { assertNotBotOwned: async () => undefined } as never,
  ).register();

  const indexing = {
    dismissStale: jest.fn(async () => undefined),
    getStatus: jest.fn(async () => ({ lastDismissedStaleSha: 'abc' })),
  };
  new IndexingRpcHandlers(logger as never, rpc, indexing as never).register();

  const remote = async (method: string, params: unknown) => {
    const start = messages.length;
    await dispatchRemoteRpc(
      {
        type: 'rpc:call',
        payload: { method, params, correlationId: CORRELATION_ID },
      },
      client,
      service.hub,
      gateway,
    );
    return messages[start];
  };
  const desktop = (method: string, params: unknown) =>
    runWithRpcSource({ kind: 'desktop', windowId: 1 }, () =>
      rpc.handleMessage({ method, params, correlationId: CORRELATION_ID }),
    );

  return {
    base,
    root,
    gitInfo,
    indexing,
    rewindFiles,
    callers: { remote, desktop },
    remote,
    desktop,
    setRewound: (files: string[] | undefined) => {
      rewound = files;
    },
    dispose: async () => {
      client.dispose();
      service.closeNow();
      bridge.dispose();
      await rm(base, { recursive: true, force: true });
    },
  };
}

describe('chat work of a paired device', () => {
  let h: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    h = await setup();
  });
  afterEach(() => h.dispose());

  const save = (path: string) => ({
    path,
    workspaceRoot: h.root,
    content: AFTER,
    expectedSha256: sha256(BEFORE),
  });
  const rewind = (dryRun: boolean) => ({
    sessionId: SESSION_ID,
    userMessageId: 'message-1',
    dryRun,
  });
  const text = (...parts: string[]) => readFile(join(h.root, ...parts), 'utf8');

  describe('file:saveContent', () => {
    it.each(['remote', 'desktop'] as const)(
      'saves a normal file for the %s caller',
      async (caller) => {
        const reply = await h.callers[caller](
          'file:saveContent',
          save('src/notes.ts'),
        );
        expect(reply.data).toEqual({ success: true, sha256: sha256(AFTER) });
        expect(await text('src', 'notes.ts')).toBe(AFTER);
      },
    );

    it.each(['.env', 'src/linked.ts'])(
      'refuses %s for a remote caller and saves it for the desktop',
      async (path) => {
        const refused = await h.remote('file:saveContent', save(path));
        expect(refused.data).toEqual(FILE_REFUSAL);
        expect(await text('.env')).toBe(BEFORE);

        const saved = await h.desktop('file:saveContent', save(path));
        expect(saved.data).toMatchObject({ success: true });
        expect(await text('.env')).toBe(AFTER);
      },
    );

    it('refuses a hard link to a restricted file for a remote caller', async () => {
      await link(join(h.root, '.env'), join(h.root, 'src', 'hard.ts'));
      const refused = await h.remote('file:saveContent', save('src/hard.ts'));
      expect(refused.data).toEqual(FILE_REFUSAL);
      expect(await text('src', 'hard.ts')).toBe(BEFORE);
    });

    it('gives a restricted name that does not exist the same refusal', async () => {
      const refused = await h.remote('file:saveContent', save('.env.local'));
      expect(refused.data).toEqual(FILE_REFUSAL);
    });
  });

  describe('git:addWorktree', () => {
    const add = (path: string) => ({
      workspaceRoot: h.root,
      branch: 'feat/x',
      path,
      createBranch: true,
    });

    it.each(['remote', 'desktop'] as const)(
      'creates a normal worktree for the %s caller',
      async (caller) => {
        const path = join(h.base, 'project-x');
        const reply = await h.callers[caller]('git:addWorktree', add(path));
        expect(reply.data).toEqual({ success: true });
        expect(h.gitInfo.addWorktree).toHaveBeenCalledWith(
          h.root,
          expect.objectContaining({ path, branch: 'feat/x' }),
        );
      },
    );

    it.each([
      ['a restricted folder', () => join(h.base, '.ssh')],
      ['a new folder in it', () => join(h.base, '.ssh', 'tree')],
      [
        'a new folder below a link to it',
        () => join(h.root, 'linked-folder', 'x'),
      ],
      ['the folder of a listed entry', () => join(h.base, '.config')],
    ])(
      'refuses %s for a remote caller and allows it for the desktop',
      async (_name, target) => {
        const refused = await h.remote('git:addWorktree', add(target()));
        expect(refused.data).toEqual(FOLDER_REFUSAL);
        const pending = await h.remote('git:addWorktree', {
          ...add(target()),
          operationId: 'op-1',
        });
        expect(pending.data).toEqual(FOLDER_REFUSAL);
        expect(h.gitInfo.addWorktree).not.toHaveBeenCalled();

        const created = await h.desktop('git:addWorktree', add(target()));
        expect(created.data).toEqual({ success: true });
        expect(h.gitInfo.addWorktree).toHaveBeenCalledWith(
          h.root,
          expect.objectContaining({ path: target() }),
        );
      },
    );

    it('gives git the checked spelling of a remote path', async () => {
      await h.remote('git:addWorktree', add(`${h.root}/linked-folder/../tree`));
      expect(h.gitInfo.addWorktree).toHaveBeenCalledWith(
        h.root,
        expect.objectContaining({ path: join(h.root, 'tree') }),
      );
    });
  });

  describe('session:rewindFiles', () => {
    it('gives a remote preview without file changes fixed text without refusing conversation rewind', async () => {
      h.rewindFiles.mockResolvedValue({
        canRewind: false,
        error: '/private/provider-detail',
      });
      const preview = await h.remote('session:rewindFiles', rewind(true));
      expect(preview.data).toEqual({
        canRewind: false,
        error: 'Ptah found no file changes that it can restore.',
      });
      const executed = await h.remote('session:rewindFiles', rewind(false));
      expect(executed.data).toEqual({
        canRewind: false,
        error: 'This rewind is not possible. Check the host for details.',
      });
    });

    it.each(['remote', 'desktop'] as const)(
      'rewinds a normal file for the %s caller',
      async (caller) => {
        h.setRewound([join(h.root, 'src', 'notes.ts')]);
        const preview = await h.callers[caller](
          'session:rewindFiles',
          rewind(true),
        );
        expect(preview.data).toMatchObject({
          canRewind: true,
          filesChanged: [join(h.root, 'src', 'notes.ts')],
        });
        const reply = await h.callers[caller](
          'session:rewindFiles',
          rewind(false),
        );
        expect(reply.data).toMatchObject({ canRewind: true });
        expect(await text('src', 'notes.ts')).toBe(AFTER);
      },
    );

    it.each([
      ['.env', () => join(h.root, '.env')],
      ['a link to .env', () => join(h.root, 'src', 'linked.ts')],
    ])(
      'refuses a rewind of %s for a remote caller and does it for the desktop',
      async (_name, target) => {
        h.setRewound([join(h.root, 'src', 'notes.ts'), target()]);
        for (const dryRun of [true, false]) {
          const refused = await h.remote('session:rewindFiles', rewind(dryRun));
          expect(refused.data).toEqual(REWIND_REFUSAL);
        }
        expect(await text('.env')).toBe(BEFORE);
        expect(await text('src', 'notes.ts')).toBe(BEFORE);

        const reply = await h.desktop('session:rewindFiles', rewind(false));
        expect(reply.data).toMatchObject({ canRewind: true });
        expect(await text('.env')).toBe(AFTER);
        expect(h.rewindFiles).toHaveBeenCalledTimes(3);
      },
    );

    it.each([
      ['a file outside the open folders', () => [join(h.base, 'other.ts')]],
      ['a relative path', () => ['src/notes.ts']],
      ['no file list', () => undefined],
    ])('refuses a remote rewind with %s', async (_name, files) => {
      h.setRewound(files());
      const refused = await h.remote('session:rewindFiles', rewind(false));
      expect(refused.data).toEqual(REWIND_REFUSAL);
      expect(h.rewindFiles).toHaveBeenCalledTimes(1);
    });
  });

  it('runs Git and indexing work in an open folder only', async () => {
    const staged = { workspaceRoot: h.root, paths: ['src/notes.ts'] };
    expect(await h.remote('git:stage', staged)).toMatchObject({
      data: { success: true },
    });
    expect(
      await h.remote('indexing:dismissStale', { workspaceRoot: h.root }),
    ).toMatchObject({ data: { accepted: true, dismissedSha: 'abc' } });

    for (const [method, params] of [
      ['git:stage', { ...staged, workspaceRoot: h.base }],
      ['indexing:dismissStale', { workspaceRoot: h.base }],
    ] as const)
      expect(await h.remote(method, params)).toMatchObject({
        success: false,
        errorCode: 'REMOTE_FORBIDDEN',
      });
    expect(h.gitInfo.stageFiles).toHaveBeenCalledTimes(1);
    expect(h.indexing.dismissStale).toHaveBeenCalledTimes(1);
  });
});
