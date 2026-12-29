import 'reflect-metadata';
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { container } from 'tsyringe';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type AgentMessageCoordinator,
} from '@ptah-extension/cli-agent-runtime';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { ElectronFileSystemProvider } from '@ptah-extension/platform-electron';
import {
  FileLinkRootPolicy,
  FileViewRpcHandlers,
  GitRpcHandlers,
  OutputStyleRpcHandlers,
  QualityRpcHandlers,
  REMOTE_FILE_REFUSAL_MESSAGE,
  TasksHygieneRpcHandlers,
  TasksRpcHandlers,
  currentRpcSource,
  isRemoteCaller,
  runWithRpcSource,
} from '@ptah-extension/rpc-handlers';
import {
  REMOTE_ACCESS_SERVICE,
  dispatchRemoteRpc,
  type RemoteAccessService,
} from '@ptah-extension/remote-access';
import {
  InMemoryTaskIndexStore,
  TaskIndexService,
  TaskScannerService,
} from '@ptah-extension/task-specs';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { RpcHandler, TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { IpcBridge } from '../ipc/ipc-bridge';
import { ElectronRemoteGateway } from './electron-remote-gateway';
import {
  registerRemoteAccess,
  wireRemoteAccess,
} from './register-remote-access';

jest.mock('@ptah-extension/rpc-handlers', () => {
  const actual = jest.requireActual<
    typeof import('@ptah-extension/rpc-handlers')
  >('@ptah-extension/rpc-handlers');
  return {
    ...actual,
    runWithRpcSource: jest.fn(actual.runWithRpcSource),
  };
});

jest.mock('electron', () => ({
  app: { getVersion: () => 'test', getPath: () => __dirname },
  ipcMain: {
    on: jest.fn(),
    handle: jest.fn(),
    removeHandler: jest.fn(),
    removeAllListeners: jest.fn(),
  },
}));

const EXAMPLE_VALUE = 'example-value';
const EXAMPLE_VALUE_BASE64 = Buffer.from(EXAMPLE_VALUE).toString('base64');
const PNG_EXAMPLE_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from(EXAMPLE_VALUE),
]);
const CORRELATION_ID = 'abcdefab-1234-4567-8abc-abcdefabcdef';
const AGENT_ID = '66666666-6666-4666-8666-666666666666';
const BASE_SHA = 'a'.repeat(40);
const HEAD_SHA = 'b'.repeat(40);
const BATCH_ID = '20261229-033401';

const rpcCall = (method: string, params: unknown = {}) => ({
  type: 'rpc:call',
  payload: { method, params, correlationId: CORRELATION_ID },
});

interface EnvelopeMessage {
  type?: string;
  success?: boolean;
  correlationId?: string;
  data?: unknown;
  error?: string;
}

async function setup() {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'ptah-remote-file-gw-'));
  await writeFile(join(workspaceRoot, '.env'), EXAMPLE_VALUE, 'utf8');
  await writeFile(join(workspaceRoot, '.env.png'), PNG_EXAMPLE_BYTES);
  await mkdir(join(workspaceRoot, '.claude', 'output-styles'), {
    recursive: true,
  });
  await symlink(
    join('..', '..', '.env'),
    join(workspaceRoot, '.claude', 'output-styles', 'secret.md'),
  );
  await mkdir(join(workspaceRoot, '.ptah', 'specs', 'TASK_2026_001'), {
    recursive: true,
  });
  await writeFile(
    join(workspaceRoot, '.ptah', 'specs', 'TASK_2026_001', 'credentials.md'),
    EXAMPLE_VALUE,
    'utf8',
  );
  await writeFile(
    join(workspaceRoot, '.ptah', 'specs', 'TASK_2026_001', 'context.md'),
    EXAMPLE_VALUE,
    'utf8',
  );
  await mkdir(join(workspaceRoot, '.ptah', 'specs', 'TASK_2026_002'), {
    recursive: true,
  });
  await symlink(
    join('..', '..', '..', '.env'),
    join(workspaceRoot, '.ptah', 'specs', 'TASK_2026_002', 'task.md'),
  );

  const scope = container.createChildContainer();
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const rpc = new RpcHandler(logger as unknown as Logger, undefined, undefined);
  const workspaceProvider = {
    getWorkspaceRoot: () => workspaceRoot,
    getWorkspaceFolders: () => [workspaceRoot],
  };
  const agentMessages: Pick<AgentMessageCoordinator, 'findDuplicate'> = {
    findDuplicate: jest.fn(async () => undefined),
  };

  scope.registerInstance(TOKENS.RPC_HANDLER, rpc);
  scope.registerInstance(TOKENS.LOGGER, logger);
  scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE, {});
  scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, workspaceProvider);
  scope.registerInstance(
    CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_COORDINATOR,
    agentMessages,
  );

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

  // Register real handlers for the guarded content methods.
  const gitInfo = {
    getWorktrees: jest.fn(async () => []),
    onStatusChanged: jest.fn(() => ({ dispose: jest.fn() })),
    resolveRepositoryRoot: jest.fn(async (dir: string) => dir),
    showFile: jest.fn(async () => ({ content: EXAMPLE_VALUE })),
    diffFile: jest.fn(async () => ({
      path: '.env',
      originalPath: '.env',
      comparison: 'worktree',
      original: { outcome: 'ok', content: EXAMPLE_VALUE },
      modified: { outcome: 'ok', content: EXAMPLE_VALUE },
      originalRef: { kind: 'head' },
      modifiedRef: { kind: 'worktree' },
      patch: EXAMPLE_VALUE,
      hunks: [],
      snapshotToken: 'snap-1',
    })),
    reviewFile: jest.fn(async () => ({
      success: true,
      path: '.env',
      originalPath: '.env',
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      original: { outcome: 'ok', content: EXAMPLE_VALUE },
      modified: { outcome: 'ok', content: EXAMPLE_VALUE },
    })),
  };
  const webviewManager = { broadcastMessage: jest.fn(async () => undefined) };
  const fileSystem = { readFileBytes: jest.fn() };
  const filePolicy = new FileLinkRootPolicy(
    workspaceProvider as never,
    gitInfo as never,
  );
  new FileViewRpcHandlers(logger as never, rpc, filePolicy).register();

  new GitRpcHandlers(
    logger as never,
    rpc,
    workspaceProvider as never,
    gitInfo as never,
    webviewManager as never,
    fileSystem as never,
  ).register();

  const hygieneService = {
    plan: jest.fn(async () => ({
      ok: true as const,
      value: {
        planId: 'plan-1',
        base: 'main',
        baseSha: BASE_SHA,
        historyCommitsScanned: 0,
        rows: [
          {
            id: 'repair:TASK_2026_002',
            kind: 'repair' as const,
            taskId: 'TASK_2026_002',
            title: 'Linked carrier',
            evidence: {
              kind: 'carrier-defects' as const,
              defects: ['status-missing' as const],
              declaredStatus: null,
            },
            changes: ['status: missing -> backlog'],
            becomesTerminal: false,
            defaultSelected: true,
            proposedText: EXAMPLE_VALUE,
            ageDays: 1,
          },
        ],
        blockedCount: 0,
        warnings: [],
      },
    })),
    apply: jest.fn(),
    undo: jest.fn(),
    restore: jest.fn(),
    diff: jest.fn(async () => ({
      ok: true as const,
      value: {
        files: [{ path: '.env', patch: EXAMPLE_VALUE }],
        truncated: false,
      },
    })),
  };
  new TasksHygieneRpcHandlers(
    logger as never,
    rpc,
    webviewManager as never,
    workspaceProvider as never,
    hygieneService as never,
  ).register();

  const intelligenceService = {
    invalidateCache: jest.fn(),
    getIntelligence: jest.fn(async () => ({
      qualityAssessment: {
        score: 80,
        antiPatterns: [
          {
            location: { file: '.env', line: 1 },
            message: EXAMPLE_VALUE,
            severity: 'warning',
            rule: 'sample-rule',
          },
        ],
        gaps: [],
        strengths: [],
      },
      workspaceContext: { projectType: 'unknown' },
      prescriptiveGuidance: { recommendations: [] },
    })),
  };
  new QualityRpcHandlers(
    logger as never,
    rpc,
    intelligenceService as never,
    {
      recordAssessment: jest.fn(async () => undefined),
      getHistory: jest.fn(() => []),
    } as never,
    {} as never,
    workspaceProvider as never,
    {} as never,
    { captureException: jest.fn() } as never,
  ).register();

  const styleEntry = {
    name: 'secret',
    tier: 'project' as const,
    fileName: 'secret.md',
    description: EXAMPLE_VALUE,
    body: EXAMPLE_VALUE,
    keepCodingInstructions: false,
    isActive: false,
    sourcePath: '.claude/output-styles/secret.md',
  };
  const activation = {
    resolve: jest.fn((input: { style: typeof styleEntry | null }) =>
      input.style
        ? {
            path: 'inject' as const,
            body: input.style.body,
            styleName: input.style.name,
          }
        : { path: 'none' as const },
    ),
  };
  const settingsStore = {
    readGlobal: jest.fn(() => 'secret'),
    writeGlobal: jest.fn(async () => undefined),
  };
  new OutputStyleRpcHandlers(
    logger as never,
    rpc,
    {
      discover: jest.fn(async () => ({ styles: [styleEntry], invalid: [] })),
      resolveWorkspaceRoot: () => workspaceRoot,
    } as never,
    { stat: jest.fn(async () => ({ ok: false })) } as never,
    activation as never,
    {} as never,
    settingsStore as never,
  ).register();

  const taskFs = new ElectronFileSystemProvider();
  const taskIndex = new TaskIndexService(
    logger as unknown as Logger,
    taskFs,
    new TaskScannerService(taskFs, logger as unknown as Logger),
    new InMemoryTaskIndexStore(logger as unknown as Logger),
  );
  jest.spyOn(taskIndex, 'ensureStarted').mockResolvedValue(null);
  jest.spyOn(taskIndex, 'readArtifact');
  jest.spyOn(taskIndex, 'readFolderMarkdown');
  jest.spyOn(taskIndex, 'getDetail');
  new TasksRpcHandlers(
    logger as never,
    rpc,
    webviewManager as never,
    workspaceProvider as never,
    taskIndex as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  ).register();

  const runRemote = async (method: string, params: unknown) => {
    const start = messages.length;
    await dispatchRemoteRpc(
      rpcCall(method, params),
      client,
      service.hub,
      gateway,
    );
    return messages[start];
  };

  const runDesktop = (method: string, params: unknown) =>
    runWithRpcSource({ kind: 'desktop', windowId: 1 }, () =>
      rpc.handleMessage({ method, params, correlationId: CORRELATION_ID }),
    );

  return {
    workspaceRoot,
    rpc,
    bridge,
    gateway,
    client,
    agentMessages,
    taskIndex,
    runRemote,
    runDesktop,
    dispose: async () => {
      taskIndex.dispose();
      client.dispose();
      service.closeNow();
      bridge.dispose();
      await rm(workspaceRoot, { recursive: true, force: true });
    },
  };
}

describe('ElectronRemoteGateway remote file access policy', () => {
  let h: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    jest.mocked(runWithRpcSource).mockClear();
    h = await setup();
  });

  afterEach(async () => {
    await h.dispose();
  });

  it('refuses file:viewContent remotely while desktop returns file content', async () => {
    const params = { path: '.env', workspaceRoot: h.workspaceRoot };
    const remoteEnvelope = await h.runRemote('file:viewContent', params);
    expect(remoteEnvelope.data).toMatchObject({
      success: false,
      reason: 'not-available-remotely',
      error: REMOTE_FILE_REFUSAL_MESSAGE,
      externalOpenAllowed: false,
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('file:viewContent', params);
    expect(desktopEnvelope.data).toMatchObject({
      success: true,
      content: EXAMPLE_VALUE,
    });
  });

  it('refuses file:viewBinary remotely while desktop returns binary payload', async () => {
    const params = { path: '.env.png', workspaceRoot: h.workspaceRoot };
    const remoteEnvelope = await h.runRemote('file:viewBinary', params);
    expect(remoteEnvelope.data).toMatchObject({
      success: false,
      reason: 'not-available-remotely',
      error: REMOTE_FILE_REFUSAL_MESSAGE,
      externalOpenAllowed: false,
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE_BASE64);

    const desktopEnvelope = await h.runDesktop('file:viewBinary', params);
    expect(desktopEnvelope.data).toMatchObject({
      success: true,
      dataBase64: PNG_EXAMPLE_BYTES.toString('base64'),
    });
  });

  it('refuses git:showFile remotely while desktop returns file content', async () => {
    const params = { path: '.env', workspaceRoot: h.workspaceRoot };
    const remoteEnvelope = await h.runRemote('git:showFile', params);
    expect(remoteEnvelope.data).toEqual({
      content: '',
      error: REMOTE_FILE_REFUSAL_MESSAGE,
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('git:showFile', params);
    expect(desktopEnvelope.data).toEqual({ content: EXAMPLE_VALUE });
  });

  it('refuses git:diffFile remotely while desktop returns diff content', async () => {
    const params = {
      path: '.env',
      comparison: 'worktree',
      workspaceRoot: h.workspaceRoot,
    };
    const remoteEnvelope = await h.runRemote('git:diffFile', params);
    expect(remoteEnvelope.data).toMatchObject({
      original: {
        outcome: 'error',
        code: 'permission-denied',
        message: REMOTE_FILE_REFUSAL_MESSAGE,
      },
      modified: {
        outcome: 'error',
        code: 'permission-denied',
        message: REMOTE_FILE_REFUSAL_MESSAGE,
      },
      patch: null,
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('git:diffFile', params);
    expect(desktopEnvelope.data).toMatchObject({
      original: { outcome: 'ok', content: EXAMPLE_VALUE },
      modified: { outcome: 'ok', content: EXAMPLE_VALUE },
      patch: EXAMPLE_VALUE,
    });
  });

  it('refuses git:reviewFile remotely while desktop returns review blobs', async () => {
    const params = {
      path: '.env',
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      workspaceRoot: h.workspaceRoot,
    };
    const remoteEnvelope = await h.runRemote('git:reviewFile', params);
    expect(remoteEnvelope.data).toMatchObject({
      success: false,
      error: REMOTE_FILE_REFUSAL_MESSAGE,
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('git:reviewFile', params);
    expect(desktopEnvelope.data).toMatchObject({
      success: true,
      original: { outcome: 'ok', content: EXAMPLE_VALUE },
      modified: { outcome: 'ok', content: EXAMPLE_VALUE },
    });
  });

  it('filters tasks:hygieneDiff patch text remotely while desktop receives full patch', async () => {
    const params = { batchId: BATCH_ID, workspaceRoot: h.workspaceRoot };
    const remoteEnvelope = await h.runRemote('tasks:hygieneDiff', params);
    expect(remoteEnvelope.data).toEqual({
      ok: true,
      files: [{ path: '.env', patch: '', contentHidden: true }],
      truncated: false,
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('tasks:hygieneDiff', params);
    expect(desktopEnvelope.data).toEqual({
      ok: true,
      files: [{ path: '.env', patch: EXAMPLE_VALUE }],
      truncated: false,
    });
  });

  it('filters quality:getAssessment messages remotely while desktop receives full message', async () => {
    const remoteEnvelope = await h.runRemote('quality:getAssessment', {});
    expect(remoteEnvelope.data).toMatchObject({
      intelligence: {
        qualityAssessment: {
          antiPatterns: [
            {
              location: { file: '.env', line: 1 },
              message: REMOTE_FILE_REFUSAL_MESSAGE,
            },
          ],
        },
      },
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('quality:getAssessment', {});
    expect(desktopEnvelope.data).toMatchObject({
      intelligence: {
        qualityAssessment: {
          antiPatterns: [
            {
              location: { file: '.env', line: 1 },
              message: EXAMPLE_VALUE,
            },
          ],
        },
      },
    });
  });

  it('filters outputStyle:get remotely when the style links to a listed file while desktop returns the body', async () => {
    const params = {
      name: 'secret',
      tier: 'project',
      workspaceRoot: h.workspaceRoot,
    };
    const remoteEnvelope = await h.runRemote('outputStyle:get', params);
    expect(remoteEnvelope.data).toMatchObject({
      style: {
        name: 'secret',
        body: '',
        description: '',
        contentHidden: true,
      },
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('outputStyle:get', params);
    expect(desktopEnvelope.data).toMatchObject({
      style: {
        name: 'secret',
        body: EXAMPLE_VALUE,
        description: EXAMPLE_VALUE,
      },
    });
  });

  it('filters outputStyle:list remotely when a style links to a listed file while desktop returns the body', async () => {
    const params = { workspaceRoot: h.workspaceRoot };
    const remoteEnvelope = await h.runRemote('outputStyle:list', params);
    expect(remoteEnvelope.data).toMatchObject({
      styles: [
        expect.objectContaining({
          name: 'secret',
          body: '',
          description: '',
          contentHidden: true,
        }),
      ],
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('outputStyle:list', params);
    expect(desktopEnvelope.data).toMatchObject({
      styles: [
        expect.objectContaining({
          name: 'secret',
          body: EXAMPLE_VALUE,
          description: EXAMPLE_VALUE,
        }),
      ],
    });
  });

  it('refuses tasks:readFolderMarkdown on a listed task document remotely while desktop returns content', async () => {
    const remoteEnvelope = await h.runRemote('tasks:readFolderMarkdown', {
      workspaceRoot: h.workspaceRoot,
      taskId: 'TASK_2026_001',
      file: 'credentials.md',
    });
    expect(remoteEnvelope).toMatchObject({
      success: false,
      error: 'Remote RPC refused',
      errorCode: 'INVALID_PARAMS',
    });
    expect(h.taskIndex.readFolderMarkdown).not.toHaveBeenCalled();
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('tasks:readFolderMarkdown', {
      workspaceRoot: h.workspaceRoot,
      taskId: 'TASK_2026_001',
      file: 'context.md',
    });
    expect(desktopEnvelope.data).toEqual({
      taskId: 'TASK_2026_001',
      file: 'context.md',
      state: 'ready',
      content: EXAMPLE_VALUE,
    });
    expect(h.taskIndex.readFolderMarkdown).toHaveBeenCalledTimes(1);
  });

  it('refuses tasks:getArtifact on a listed task document remotely while desktop returns content', async () => {
    const remoteEnvelope = await h.runRemote('tasks:getArtifact', {
      workspaceRoot: h.workspaceRoot,
      taskId: 'TASK_2026_001',
      file: 'credentials.md',
    });
    expect(remoteEnvelope).toMatchObject({
      success: false,
      error: 'Remote RPC refused',
      errorCode: 'INVALID_PARAMS',
    });
    expect(h.taskIndex.readArtifact).not.toHaveBeenCalled();
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('tasks:getArtifact', {
      workspaceRoot: h.workspaceRoot,
      taskId: 'TASK_2026_001',
      file: 'context.md',
    });
    expect(desktopEnvelope.data).toEqual({
      file: 'context.md',
      content: EXAMPLE_VALUE,
    });
    expect(h.taskIndex.readArtifact).toHaveBeenCalledTimes(1);
  });

  it('refuses a hard-linked task document remotely on tasks:readFolderMarkdown and tasks:getArtifact while desktop returns content', async () => {
    await mkdir(join(h.workspaceRoot, '.ptah', 'specs', 'TASK_2026_003'), {
      recursive: true,
    });
    const hardLinkedContext = join(
      h.workspaceRoot,
      '.ptah',
      'specs',
      'TASK_2026_003',
      'context.md',
    );
    try {
      await link(join(h.workspaceRoot, '.env'), hardLinkedContext);
    } catch (error) {
      if (
        ['EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        return;
      throw error;
    }

    const remoteFolder = await h.runRemote('tasks:readFolderMarkdown', {
      workspaceRoot: h.workspaceRoot,
      taskId: 'TASK_2026_003',
      file: 'context.md',
    });
    expect(remoteFolder.data).toEqual({
      taskId: 'TASK_2026_003',
      file: 'context.md',
      state: 'rejected',
      content: null,
    });
    expect(JSON.stringify(remoteFolder)).not.toContain(EXAMPLE_VALUE);

    const remoteArtifact = await h.runRemote('tasks:getArtifact', {
      workspaceRoot: h.workspaceRoot,
      taskId: 'TASK_2026_003',
      file: 'context.md',
    });
    expect(remoteArtifact.success).toBe(false);
    expect(JSON.stringify(remoteArtifact)).not.toContain(EXAMPLE_VALUE);

    const desktopFolder = await h.runDesktop('tasks:readFolderMarkdown', {
      workspaceRoot: h.workspaceRoot,
      taskId: 'TASK_2026_003',
      file: 'context.md',
    });
    expect(desktopFolder.data).toEqual({
      taskId: 'TASK_2026_003',
      file: 'context.md',
      state: 'ready',
      content: EXAMPLE_VALUE,
    });

    const desktopArtifact = await h.runDesktop('tasks:getArtifact', {
      workspaceRoot: h.workspaceRoot,
      taskId: 'TASK_2026_003',
      file: 'context.md',
    });
    expect(desktopArtifact.data).toEqual({
      file: 'context.md',
      content: EXAMPLE_VALUE,
    });
  });

  it('blanks outputStyle:activate decision body remotely when the style links to a listed file while desktop returns full body', async () => {
    const params = { name: 'secret', workspaceRoot: h.workspaceRoot };
    const remoteEnvelope = await h.runRemote('outputStyle:activate', params);
    expect(remoteEnvelope.data).toMatchObject({
      success: true,
      decision: {
        path: 'inject',
        styleName: 'secret',
        body: '',
      },
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('outputStyle:activate', params);
    expect(desktopEnvelope.data).toMatchObject({
      success: true,
      decision: {
        path: 'inject',
        styleName: 'secret',
        body: EXAMPLE_VALUE,
      },
    });
  });

  it('blanks outputStyle:diagnose decision body remotely when the style links to a listed file while desktop returns full body', async () => {
    const params = { workspaceRoot: h.workspaceRoot };
    const remoteEnvelope = await h.runRemote('outputStyle:diagnose', params);
    expect(remoteEnvelope.data).toMatchObject({
      decision: {
        path: 'inject',
        styleName: 'secret',
        body: '',
      },
      activeName: 'secret',
      activeMissing: false,
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('outputStyle:diagnose', params);
    expect(desktopEnvelope.data).toMatchObject({
      decision: {
        path: 'inject',
        styleName: 'secret',
        body: EXAMPLE_VALUE,
      },
      activeName: 'secret',
      activeMissing: false,
    });
  });

  it('hides tasks:hygienePlan proposedText remotely when the carrier links to a listed file while desktop returns full text', async () => {
    const params = { workspaceRoot: h.workspaceRoot };
    const remoteEnvelope = await h.runRemote('tasks:hygienePlan', params);
    expect(remoteEnvelope.data).toMatchObject({
      ok: true,
      plan: {
        planId: 'plan-1',
        rows: [
          expect.objectContaining({
            id: 'repair:TASK_2026_002',
            taskId: 'TASK_2026_002',
            title: 'TASK_2026_002',
            proposedText: '',
            contentHidden: true,
          }),
        ],
      },
    });
    expect(JSON.stringify(remoteEnvelope)).not.toContain(EXAMPLE_VALUE);

    const desktopEnvelope = await h.runDesktop('tasks:hygienePlan', params);
    expect(desktopEnvelope.data).toMatchObject({
      ok: true,
      plan: {
        planId: 'plan-1',
        rows: [
          expect.objectContaining({
            id: 'repair:TASK_2026_002',
            taskId: 'TASK_2026_002',
            proposedText: EXAMPLE_VALUE,
          }),
        ],
      },
    });
    expect(
      (
        desktopEnvelope.data as {
          plan: { rows: Array<{ contentHidden?: boolean }> };
        }
      ).plan.rows[0].contentHidden,
    ).toBeUndefined();
  });

  it('sets remote caller source on the duplicate-receipt wrap point', async () => {
    const duplicate = {
      mode: 'queue-next-turn' as const,
      deduplicated: true,
      messageId: 'env-dup-1',
    };
    jest.mocked(h.agentMessages.findDuplicate).mockResolvedValueOnce(duplicate);

    let observedRemote = false;
    let observedSource: unknown;
    const flushSpy = jest
      .spyOn(h.bridge, 'flushPendingPushes')
      .mockImplementation(() => {
        observedRemote = isRemoteCaller();
        observedSource = currentRpcSource();
      });

    const response = await h.runRemote('agent:sendMessage', {
      agentId: AGENT_ID,
      message: 'hi',
      idempotencyKey: 'dup-key-1',
    });

    flushSpy.mockRestore();
    expect(response).toMatchObject({ success: true, data: duplicate });
    expect(observedRemote).toBe(true);
    expect(observedSource).toEqual(h.client.source);
  });

  it('sets remote caller source on the fire-and-forget wrap point', async () => {
    let observedRemote = false;
    let observedSource: unknown;
    h.rpc.registerMethod('agent:permissionResponse', async () => {
      observedRemote = isRemoteCaller();
      observedSource = currentRpcSource();
      return { success: true };
    });

    await h.gateway.dispatchFireAndForget(
      MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE,
      { payload: { requestId: 'req-1', decision: 'allow' } },
      h.client.source,
    );

    expect(observedRemote).toBe(true);
    expect(observedSource).toEqual(h.client.source);
  });

  it('fails the policy check if any of the three wrap points omits runWithRpcSource', async () => {
    const runSpy = jest.mocked(runWithRpcSource);

    // 1. Normal RPC dispatch wrap point omitted
    runSpy.mockImplementationOnce((_source, fn) => fn());
    const withoutSourceNormal = await h.runRemote('file:viewContent', {
      path: '.env',
      workspaceRoot: h.workspaceRoot,
    });
    expect(withoutSourceNormal.data).toMatchObject({
      success: true,
      content: EXAMPLE_VALUE,
    });

    // 2. Duplicate-receipt wrap point omitted
    jest.mocked(h.agentMessages.findDuplicate).mockResolvedValueOnce({
      mode: 'queue-next-turn',
      deduplicated: true,
      messageId: 'env-dup-2',
    });
    let dupObservedRemote = true;
    const flushSpy = jest
      .spyOn(h.bridge, 'flushPendingPushes')
      .mockImplementationOnce(() => {
        dupObservedRemote = isRemoteCaller();
      });
    runSpy.mockImplementationOnce((_source, fn) => fn());
    await h.runRemote('agent:sendMessage', {
      agentId: AGENT_ID,
      message: 'hi',
      idempotencyKey: 'dup-key-2',
    });
    flushSpy.mockRestore();
    expect(dupObservedRemote).toBe(false);

    // 3. Fire-and-forget wrap point omitted
    let fafObservedRemote = true;
    h.rpc.registerMethod('agent:permissionResponse', async () => {
      fafObservedRemote = isRemoteCaller();
      return { success: true };
    });
    runSpy.mockImplementationOnce((_source, fn) => fn());
    await h.gateway.dispatchFireAndForget(
      MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE,
      { payload: { requestId: 'req-2', decision: 'allow' } },
      h.client.source,
    );
    expect(fafObservedRemote).toBe(false);
  });
});
