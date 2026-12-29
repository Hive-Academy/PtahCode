import * as probeFs from 'node:fs';
import 'reflect-metadata';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { FILE_VIEW_MAX_BYTES } from '@ptah-extension/shared';

import { FileLinkRootPolicy } from './file-link-root-policy';
import { FileViewRpcHandlers } from './file-view-rpc.handlers';
import { runWithRpcSource } from '../remote-access/rpc-caller-context';
import { REMOTE_FILE_REFUSAL_MESSAGE } from '../remote-access/remote-file-access-policy';

jest.mock('node:fs/promises', () => ({
  ...jest.requireActual('node:fs/promises'),
}));
/** The mocked module object. Spy here: the `import * as fs` wrapper has non-configurable getters. */
const fsModule =
  jest.requireMock<typeof import('node:fs/promises')>('node:fs/promises');

type RpcMethod = (params?: unknown) => Promise<unknown>;

interface FailureResult {
  success: false;
  reason: string;
  error: string;
  absolutePath?: string;
  sizeBytes?: number;
  externalOpenAllowed: boolean;
}

interface SuccessResult {
  success: true;
  absolutePath: string;
  workspaceRoot: string;
  relativePath: string;
  content: string;
  sizeBytes: number;
  encoding: string;
  sha256: string;
  bom: boolean;
}

const sha256Of = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

describe('FileViewRpcHandlers — file:viewContent', () => {
  let base: string;
  let workspace: string;

  const resolveForView = jest.fn();
  const resolveForExternalOpen = jest.fn(async () => ({
    kind: 'rejected' as const,
    reason: 'outside-roots' as const,
  }));
  const warn = jest.fn();

  function build(policy?: FileLinkRootPolicy): RpcMethod {
    const methods = new Map<string, RpcMethod>();
    new FileViewRpcHandlers(
      { warn } as never,
      {
        registerMethod: (name: string, handler: RpcMethod) =>
          methods.set(name, handler),
      } as never,
      policy ?? ({ resolveForView, resolveForExternalOpen } as never),
    ).register();
    const method = methods.get('file:viewContent');
    if (!method) throw new Error('file:viewContent was not registered');
    return method;
  }

  /** A resolved file, as the policy would report it. */
  async function resolvedFile(relative: string, sizeBytes?: number) {
    const lexicalPath = path.join(workspace, relative);
    const stat = await fs.stat(lexicalPath);
    return {
      kind: 'file',
      lexicalPath,
      realPath: lexicalPath,
      root: workspace,
      sizeBytes: sizeBytes ?? stat.size,
    };
  }

  beforeAll(async () => {
    base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'ptah-fileview-')),
    );
    workspace = path.join(base, 'ws');
    await fs.mkdir(path.join(workspace, 'src'), { recursive: true });

    await fs.writeFile(path.join(workspace, 'src', 'a.ts'), 'hello', 'utf8');
    await fs.writeFile(
      path.join(workspace, 'identity.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    await fs.writeFile(
      path.join(workspace, 'bom.txt'),
      Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from('hi', 'utf8'),
      ]),
    );
    await fs.writeFile(
      path.join(workspace, 'utf16le.txt'),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hi', 'utf16le')]),
    );
    await fs.writeFile(
      path.join(workspace, 'binary.bin'),
      Buffer.from([0x41, 0x00, 0x42, 0x43]),
    );
    // 0xC3 with no continuation byte is invalid UTF-8 and carries no NUL, so
    // it reaches the fatal decoder rather than the binary sniff.
    await fs.writeFile(
      path.join(workspace, 'bad-utf8.txt'),
      Buffer.from([0x41, 0xc3, 0x28, 0x42]),
    );
  });

  afterAll(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('rejects replacement task bytes after registration captured the old checkout', async () => {
    const worktree = path.join(base, 'task-worktree');
    const previous = path.join(base, 'previous-task-worktree');
    await fs.mkdir(worktree);
    await fs.writeFile(
      path.join(worktree, 'context.md'),
      'registered document',
    );

    let releaseRegistration!: () => void;
    const registration = new Promise<void>((resolve) => {
      releaseRegistration = resolve;
    });
    let captureRegistration!: () => void;
    const captured = new Promise<void>((resolve) => {
      captureRegistration = resolve;
    });
    const policy = new FileLinkRootPolicy(
      { getWorkspaceFolders: () => [workspace] } as never,
      {} as never,
      {
        verifyTaskRootRegistration: async () => {
          captureRegistration();
          await registration;
          return 'registered';
        },
      } as never,
    );
    const open = jest.spyOn(fsModule, 'open');
    try {
      const result = build(policy)({
        path: path.join(worktree, 'context.md'),
        workspaceRoot: worktree,
        requireRegisteredTaskRoot: true,
      });
      await captured;
      await fs.rename(worktree, previous);
      await fs.mkdir(worktree);
      await fs.writeFile(
        path.join(worktree, 'context.md'),
        'replacement document',
      );
      releaseRegistration();

      await expect(result).resolves.toMatchObject({
        success: false,
        reason: 'root-not-open',
        externalOpenAllowed: false,
      });
      expect(open).not.toHaveBeenCalled();
    } finally {
      releaseRegistration();
      open.mockRestore();
    }
  });

  it('reads a guarded document from a currently registered checkout', async () => {
    const policy = new FileLinkRootPolicy(
      { getWorkspaceFolders: () => [path.join(workspace, 'src')] } as never,
      {} as never,
      { verifyTaskRootRegistration: async () => 'registered' } as never,
    );

    await expect(
      build(policy)({
        path: 'src/a.ts',
        workspaceRoot: workspace,
        requireRegisteredTaskRoot: true,
      }),
    ).resolves.toMatchObject({ success: true, content: 'hello' });
  });

  it('returns decoded content with a POSIX relative path', async () => {
    resolveForView.mockResolvedValue(await resolvedFile('src/a.ts'));
    const result = (await build()({ path: 'src/a.ts' })) as SuccessResult;

    expect(result).toMatchObject({
      success: true,
      content: 'hello',
      encoding: 'utf-8',
      sizeBytes: 5,
      workspaceRoot: workspace,
      relativePath: 'src/a.ts',
      absolutePath: path.join(workspace, 'src', 'a.ts'),
      sha256: sha256Of(Buffer.from('hello', 'utf8')),
      bom: false,
    });
  });

  it.each(['file:viewContent', 'file:viewBinary'])(
    'rejects %s when a checked path becomes an outside symlink before open',
    async (methodName) => {
      const inside = path.join(workspace, 'race-target.txt');
      const outside = path.join(base, 'outside.txt');
      await fs.writeFile(inside, 'inside');
      await fs.writeFile(outside, 'outside');
      const checked = await resolvedFile('race-target.txt');
      resolveForView.mockImplementationOnce(async () => {
        if (process.platform !== 'win32') {
          await fs.rm(inside);
          await fs.symlink(outside, inside, 'file');
        }
        return checked;
      });
      // Windows cannot create file symlinks without privilege; return the same
      // escaped realpath observed by the opened-file verification branch.
      const realRealpath = fsModule.realpath;
      const realpath =
        process.platform === 'win32'
          ? jest
              .spyOn(fsModule, 'realpath')
              .mockImplementation((target, options) =>
                String(target) === inside
                  ? Promise.resolve(outside)
                  : realRealpath(target, options),
              )
          : null;
      const methods = new Map<string, RpcMethod>();
      new FileViewRpcHandlers(
        { warn } as never,
        {
          registerMethod: (name: string, handler: RpcMethod) =>
            methods.set(name, handler),
        } as never,
        { resolveForView, resolveForExternalOpen } as never,
      ).register();
      const method = methods.get(methodName);
      if (!method) throw new Error(`${methodName} was not registered`);
      try {
        expect(await method({ path: 'race-target.txt' })).toMatchObject({
          success: false,
          reason: 'outside-roots',
          externalOpenAllowed: false,
        });
      } finally {
        realpath?.mockRestore();
        await fs.rm(inside, { force: true });
      }
    },
  );

  it.each([
    ['file:viewContent', 'opened inode zero', { ino: 0n }, {}, 'unreadable'],
    ['file:viewContent', 'current inode zero', {}, { ino: 0n }, 'unreadable'],
    [
      'file:viewContent',
      'opened device unavailable',
      { dev: undefined },
      {},
      'unreadable',
    ],
    ['file:viewContent', 'matching identity', {}, {}, 'success'],
    [
      'file:viewContent',
      'different identity',
      {},
      { ino: -1n },
      'outside-roots',
    ],
    [
      'file:viewContent',
      'large inode',
      { ino: 9007199254740993n },
      { ino: 9007199254740993n },
      'success',
    ],
    ['file:viewContent', 'different device', {}, {}, 'outside-roots'],
    ['file:viewBinary', 'opened inode zero', { ino: 0n }, {}, 'unreadable'],
    ['file:viewBinary', 'current inode zero', {}, { ino: 0n }, 'unreadable'],
    [
      'file:viewBinary',
      'current device unavailable',
      {},
      { dev: undefined },
      'unreadable',
    ],
    ['file:viewBinary', 'matching identity', {}, {}, 'success'],
    [
      'file:viewBinary',
      'different identity',
      {},
      { ino: -1n },
      'outside-roots',
    ],
    [
      'file:viewBinary',
      'large inode',
      { ino: 9007199254740993n },
      { ino: 9007199254740993n },
      'success',
    ],
    ['file:viewBinary', 'different device', {}, {}, 'outside-roots'],
  ] as const)(
    'verifies %s with %s',
    async (methodName, _case, openedChanges, currentChanges, expected) => {
      const relative =
        methodName === 'file:viewContent' ? 'src/a.ts' : 'identity.png';
      const target = path.join(workspace, relative);
      resolveForView.mockResolvedValue(await resolvedFile(relative));
      const handle = await fs.open(target, 'r');
      const opened = Object.assign(
        await handle.stat({ bigint: true }),
        openedChanges,
      );
      const current = Object.assign(
        await fs.stat(target, { bigint: true }),
        currentChanges,
      );
      if (expected === 'outside-roots') current.ino = opened.ino + 1n;
      if (_case === 'different device') {
        current.ino = opened.ino;
        current.dev = opened.dev + 1n;
      }
      const openSpy = jest
        .spyOn(fsModule, 'open')
        .mockResolvedValueOnce(handle);
      const statSpy = jest
        .spyOn(fsModule, 'stat')
        .mockResolvedValueOnce(current as never);
      jest.spyOn(handle, 'stat').mockResolvedValueOnce(opened as never);
      const methods = new Map<string, RpcMethod>();
      new FileViewRpcHandlers(
        { warn } as never,
        {
          registerMethod: (name: string, handler: RpcMethod) =>
            methods.set(name, handler),
        } as never,
        { resolveForView, resolveForExternalOpen } as never,
      ).register();
      try {
        const result = await methods.get(methodName)?.({ path: relative });
        if (expected === 'success') {
          expect(result).toMatchObject({ success: true });
        } else {
          expect(result).toMatchObject({
            success: false,
            reason: expected,
            error:
              expected === 'unreadable'
                ? 'That file could not be read.'
                : 'This file is outside the workspaces open in Ptah.',
          });
          expect(JSON.stringify(warn.mock.calls)).not.toContain(target);
        }
      } finally {
        openSpy.mockRestore();
        statSpy.mockRestore();
        await handle.close().catch(() => undefined);
      }
    },
  );

  it('strips a UTF-8 BOM, reports it, and hashes the raw bytes', async () => {
    resolveForView.mockResolvedValue(await resolvedFile('bom.txt'));
    const result = (await build()({ path: 'bom.txt' })) as SuccessResult;
    expect(result.content).toBe('hi');
    expect(result.encoding).toBe('utf-8');
    expect(result.bom).toBe(true);
    // The hash covers the BOM: it is of the bytes on disk, not of `content`.
    const raw = await fs.readFile(path.join(workspace, 'bom.txt'));
    expect(result.sha256).toBe(sha256Of(raw));
    expect(result.sha256).not.toBe(sha256Of(Buffer.from('hi', 'utf8')));
  });

  it('keeps CRLF and a second BOM in content so a save can round-trip them', async () => {
    const raw = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf]),
      Buffer.from('a\r\nb\r\n', 'utf8'),
    ]);
    await fs.writeFile(path.join(workspace, 'double-bom.txt'), raw);
    resolveForView.mockResolvedValue(await resolvedFile('double-bom.txt'));

    const result = (await build()({
      path: 'double-bom.txt',
    })) as SuccessResult;
    expect(result.bom).toBe(true);
    expect(result.content).toBe('﻿a\r\nb\r\n');
    expect(result.sha256).toBe(sha256Of(raw));
  });

  it('reports a UTF-16 BOM as bom: true', async () => {
    resolveForView.mockResolvedValue(await resolvedFile('utf16le.txt'));
    const result = (await build()({ path: 'utf16le.txt' })) as SuccessResult;
    expect(result.bom).toBe(true);
  });

  it('gives a different sha256 once the bytes change', async () => {
    const target = path.join(workspace, 'changing.txt');
    await fs.writeFile(target, 'one', 'utf8');
    resolveForView.mockResolvedValue(await resolvedFile('changing.txt'));
    const before = (await build()({ path: 'changing.txt' })) as SuccessResult;

    await fs.writeFile(target, 'two', 'utf8');
    resolveForView.mockResolvedValue(await resolvedFile('changing.txt'));
    const after = (await build()({ path: 'changing.txt' })) as SuccessResult;

    expect(before.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(after.sha256).not.toBe(before.sha256);
  });

  /**
   * The BOM check must precede the NUL sniff: UTF-16 text is full of NUL
   * bytes, so sniffing first would call every UTF-16 document binary.
   */
  it('decodes UTF-16 LE rather than calling it binary', async () => {
    resolveForView.mockResolvedValue(await resolvedFile('utf16le.txt'));
    const result = (await build()({ path: 'utf16le.txt' })) as SuccessResult;
    expect(result.content).toBe('hi');
    expect(result.encoding).toBe('utf-16le');
  });

  it('refuses a binary file', async () => {
    resolveForView.mockResolvedValue(await resolvedFile('binary.bin'));
    const result = (await build()({ path: 'binary.bin' })) as FailureResult;
    expect(result.reason).toBe('binary');
    expect(result.error).toBe('This file is binary and cannot be previewed.');
  });

  it('refuses non-UTF-8 bytes', async () => {
    resolveForView.mockResolvedValue(await resolvedFile('bad-utf8.txt'));
    const result = (await build()({ path: 'bad-utf8.txt' })) as FailureResult;
    expect(result.reason).toBe('unsupported-encoding');
    expect(result.error).toBe('This file is not valid UTF-8 text.');
  });

  /** The file grew between the policy's `stat` and this handler's `open`. */
  it('refuses a file that grew past the cap after stat', async () => {
    const grown = path.join(workspace, 'grown.txt');
    await fs.writeFile(grown, 'x'.repeat(FILE_VIEW_MAX_BYTES + 10), 'utf8');
    resolveForView.mockResolvedValue({
      kind: 'file',
      lexicalPath: grown,
      realPath: grown,
      root: workspace,
      sizeBytes: 10, // the stale, pre-growth size
    });

    const result = (await build()({ path: 'grown.txt' })) as FailureResult;
    expect(result.reason).toBe('too-large');
    expect(result.error).toBe('This file is too large to preview.');
    await fs.rm(grown, { force: true });
  });

  it.each([
    ['an unknown key', { path: 'a.ts', nope: 1 }],
    ['a missing path', {}],
    ['an empty path', { path: '' }],
    ['an over-long path', { path: 'a'.repeat(4097) }],
    ['a non-string path', { path: 42 }],
    ['a nullish payload', undefined],
  ])('rejects %s at the schema, before any policy call', async (_l, params) => {
    const result = (await build()(params)) as FailureResult;
    expect(result).toMatchObject({
      success: false,
      reason: 'invalid-request',
      error: 'That file request was not valid.',
      externalOpenAllowed: false,
    });
    expect(resolveForView).not.toHaveBeenCalled();
  });

  it.each([
    ['unsupported-path', 'That path form is not supported.'],
    ['no-base-root', 'This link needs an open workspace to resolve against.'],
    ['root-not-open', 'That workspace is not open in Ptah.'],
    ['outside-roots', 'This file is outside the workspaces open in Ptah.'],
    ['not-found', 'That file no longer exists.'],
    ['not-a-file', 'That path is not a file.'],
    ['unreadable', 'That file could not be read.'],
  ])('maps %s to fixed, path-free copy', async (reason, message) => {
    resolveForView.mockResolvedValue({ kind: 'rejected', reason });
    const result = (await build()({ path: 'src/a.ts' })) as FailureResult;

    expect(result.reason).toBe(reason);
    expect(result.error).toBe(message);
    expect(result.error).not.toContain(workspace);
    expect(result.error).not.toContain('src/a.ts');
  });

  it('logs the reason only — never a path and never content', async () => {
    resolveForView.mockResolvedValue({
      kind: 'rejected',
      reason: 'outside-roots',
      lexicalPath: '/somewhere/secret.txt',
    });
    await build()({ path: '/somewhere/secret.txt' });

    expect(warn).toHaveBeenCalledWith('[file:viewContent] rejected', {
      reason: 'outside-roots',
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('secret.txt');
  });

  it('offers external open only when the external policy accepts the path', async () => {
    resolveForView.mockResolvedValue({
      kind: 'rejected',
      reason: 'outside-roots',
      lexicalPath: '/home/me/.claude/notes.md',
    });
    resolveForExternalOpen.mockResolvedValue({
      kind: 'file',
      lexicalPath: '/home/me/.claude/notes.md',
      realPath: '/home/me/.claude/notes.md',
      root: '/home/me',
      sizeBytes: 3,
    } as never);

    const result = (await build()({
      path: '/home/me/.claude/notes.md',
    })) as FailureResult;
    expect(result.externalOpenAllowed).toBe(true);
    expect(result.absolutePath).toBe('/home/me/.claude/notes.md');
  });

  /**
   * A symlink escape is reported WITHOUT a lexical path, so there is nothing
   * to offer and the external policy must not even be consulted.
   */
  it('never offers external open for a refusal carrying no lexical path', async () => {
    resolveForView.mockResolvedValue({
      kind: 'rejected',
      reason: 'outside-roots',
    });
    const result = (await build()({ path: 'escape.ts' })) as FailureResult;

    expect(result.externalOpenAllowed).toBe(false);
    expect(result).not.toHaveProperty('absolutePath');
    expect(resolveForExternalOpen).not.toHaveBeenCalled();
  });

  it('never rejects to the transport when the policy throws', async () => {
    resolveForView.mockRejectedValue(new Error('boom /secret/path'));
    const result = (await build()({ path: 'src/a.ts' })) as FailureResult;

    expect(result).toMatchObject({
      success: false,
      reason: 'unreadable',
      error: 'That file could not be read.',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('/secret/path');
  });

  it('treats a directory as not-a-file', async () => {
    resolveForView.mockResolvedValue({
      kind: 'directory',
      lexicalPath: path.join(workspace, 'src'),
      realPath: path.join(workspace, 'src'),
      root: workspace,
    });
    const result = (await build()({ path: 'src' })) as FailureResult;
    expect(result.reason).toBe('not-a-file');
  });

  it('declares the text method and the binary method', () => {
    expect(FileViewRpcHandlers.METHODS).toEqual([
      'file:viewContent',
      'file:viewBinary',
    ]);
  });
});

function supportsPolicyFileLinks(): boolean {
  const directory = probeFs.mkdtempSync(
    path.join(os.tmpdir(), 'policy-link-probe-'),
  );
  try {
    const target = path.join(directory, 'target.md');
    probeFs.writeFileSync(target, 'example-note');
    probeFs.symlinkSync(target, path.join(directory, 'linked.md'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    probeFs.rmSync(directory, { recursive: true, force: true });
  }
}
const policyLinkTest = supportsPolicyFileLinks() ? it : it.skip;

describe('remote file viewer policy', () => {
  let root: string;
  let policy: FileLinkRootPolicy;
  let methods: Map<string, RpcMethod>;
  const remoteSource = {
    kind: 'remote',
    deviceId: 'device-a',
    clientId: 'client-a',
  } as const;
  const refusal = {
    success: false,
    reason: 'not-available-remotely',
    error: REMOTE_FILE_REFUSAL_MESSAGE,
    externalOpenAllowed: false,
  };
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  beforeEach(async () => {
    root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-policy-')),
    );
    for (const directory of [
      '.git',
      '.ptah/specs/x',
      '.ptah/other',
      '.ptah/analysis',
    ]) {
      await fs.mkdir(path.join(root, directory), { recursive: true });
    }
    for (const name of [
      '.git/config',
      '.ENV',
      '.ptah/other/x.md',
      '.ptah/specs/x/report.md',
    ]) {
      await fs.writeFile(path.join(root, name), 'example-token-value');
    }
    await fs.writeFile(path.join(root, '.ptah/analysis/chart.png'), png);
    await fs.writeFile(path.join(root, '.git/chart.png'), png);
    policy = new FileLinkRootPolicy(
      { getWorkspaceFolders: () => [root] } as never,
      {} as never,
      { verifyTaskRootRegistration: async () => 'registered' } as never,
    );
    methods = new Map();
    new FileViewRpcHandlers(
      { warn: jest.fn() } as never,
      {
        registerMethod: (name: string, method: RpcMethod) =>
          methods.set(name, method),
      } as never,
      policy,
    ).register();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  function call(
    name: string,
    remote: boolean,
    method = 'file:viewContent',
    guarded = false,
  ) {
    const handler = methods.get(method);
    if (!handler) throw new Error('Viewer method is not registered');
    return runWithRpcSource(remote ? remoteSource : { kind: 'desktop' }, () =>
      handler({
        path: name,
        workspaceRoot: root,
        ...(guarded ? { requireRegisteredTaskRoot: true } : {}),
      }),
    );
  }

  it('refuses a derived viewer root linked to a listed directory', async () => {
    const linkedRoot = path.join(root, 'derived');
    await fs.symlink(path.join(root, '.git'), linkedRoot);
    const worktreePolicy = new FileLinkRootPolicy(
      { getWorkspaceFolders: () => [root] } as never,
      { getWorktrees: async () => [{ path: linkedRoot }] } as never,
    );
    const rpcMethods = new Map<string, RpcMethod>();
    new FileViewRpcHandlers(
      { warn: jest.fn() } as never,
      {
        registerMethod: (name: string, method: RpcMethod) =>
          rpcMethods.set(name, method),
      } as never,
      worktreePolicy,
    ).register();
    const invoke = () => {
      const handler = rpcMethods.get('file:viewContent');
      if (!handler) throw new Error('Viewer method is not registered');
      return handler({ path: 'config', workspaceRoot: linkedRoot });
    };
    expect(await runWithRpcSource(remoteSource, invoke)).toMatchObject({
      reason: 'not-available-remotely',
    });
    expect(await runWithRpcSource({ kind: 'desktop' }, invoke)).toMatchObject({
      success: true,
    });
  });
  it('refuses a multiple-link file remotely and preserves desktop content', async () => {
    try {
      await fs.link(
        path.join(root, '.git/config'),
        path.join(root, 'notes.md'),
      );
    } catch (error) {
      if (
        ['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        return;
      throw error;
    }
    expect(await call('notes.md', true)).toMatchObject({
      reason: 'not-available-remotely',
    });
    expect(await call('notes.md', false)).toMatchObject({ success: true });
  });

  it.each(['.git/config', '.ENV', '.ptah/other/x.md'])(
    'refuses %s remotely and preserves desktop content',
    async (name) => {
      expect(await call(name, true)).toEqual(refusal);
      expect(await call(name, false)).toMatchObject({
        success: true,
        content: 'example-token-value',
      });
    },
  );

  it('returns the same path-free refusal for existing and missing listed files', async () => {
    const external = jest.spyOn(policy, 'resolveForExternalOpen');
    expect(await call('.git/config', true)).toEqual(refusal);
    expect(await call('.git/missing', true)).toEqual(refusal);
    expect(external).not.toHaveBeenCalled();
  });

  it('applies the remote check to backslash forms', async () => {
    expect(await call('.git\\config', true)).toEqual(refusal);
    if (process.platform !== 'win32')
      await fs.writeFile(
        path.join(root, '.git\\config'),
        'example-token-value',
      );
    expect(await call('.git\\config', false)).toMatchObject({
      success: true,
      content: 'example-token-value',
    });
  });

  it('checks guarded task roots for both viewers', async () => {
    expect(await call('.git/config', true, 'file:viewContent', true)).toEqual(
      refusal,
    );
    expect(
      await call('.git/config', false, 'file:viewContent', true),
    ).toMatchObject({ success: true });
    expect(await call('.git/chart.png', true, 'file:viewBinary', true)).toEqual(
      refusal,
    );
    expect(
      await call('.git/chart.png', false, 'file:viewBinary', true),
    ).toMatchObject({ success: true });
  });

  it('allows task documents and analysis images', async () => {
    for (const remote of [true, false]) {
      expect(await call('.ptah/specs/x/report.md', remote)).toMatchObject({
        success: true,
      });
      expect(
        await call('.ptah/analysis/chart.png', remote, 'file:viewBinary'),
      ).toMatchObject({ success: true });
    }
    expect(await call('.git/chart.png', true, 'file:viewBinary')).toEqual(
      refusal,
    );
    expect(
      await call('.git/chart.png', false, 'file:viewBinary'),
    ).toMatchObject({ success: true });
  });

  policyLinkTest('checks the real path of a linked file', async () => {
    await fs.symlink(
      path.join(root, '.git/config'),
      path.join(root, 'notes.md'),
      'file',
    );
    expect(await call('notes.md', true)).toEqual(refusal);
    expect(await call('notes.md', false)).toMatchObject({
      success: true,
      content: 'example-token-value',
    });
  });

  policyLinkTest.each([false, true])(
    'checks listed linked targets before size and kind for guarded=%s',
    async (guarded) => {
      const largeTarget = path.join(root, '.git/large.md');
      const handle = await fs.open(largeTarget, 'w');
      try {
        await handle.truncate(FILE_VIEW_MAX_BYTES + 1);
      } finally {
        await handle.close();
      }
      await fs.symlink(largeTarget, path.join(root, 'large.md'), 'file');
      await fs.symlink(
        path.join(root, '.git'),
        path.join(root, 'notes'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      for (const name of ['large.md', 'notes']) {
        expect(await call(name, true, 'file:viewContent', guarded)).toEqual(
          refusal,
        );
      }
      expect(
        await call('large.md', false, 'file:viewContent', guarded),
      ).toMatchObject({
        success: false,
        reason: 'too-large',
        sizeBytes: FILE_VIEW_MAX_BYTES + 1,
      });
      expect(
        await call('notes', false, 'file:viewContent', guarded),
      ).toMatchObject({ success: false, reason: 'not-a-file' });
    },
  );

  policyLinkTest(
    'refuses unresolved links remotely and keeps the desktop missing-file result',
    async () => {
      await fs.symlink(
        path.join(root, 'missing.md'),
        path.join(root, 'notes.md'),
        'file',
      );
      expect(await call('notes.md', true)).toEqual(refusal);
      expect(await call('notes.md', false)).toMatchObject({
        success: false,
        reason: 'not-found',
      });
    },
  );

  policyLinkTest.each(['file:viewContent', 'file:viewBinary'])(
    'checks the opened file after a resolution swap for %s',
    async (method) => {
      const name = method === 'file:viewContent' ? 'notes.md' : 'chart.png';
      const target =
        method === 'file:viewContent' ? '.git/config' : '.git/chart.png';
      await fs.writeFile(
        path.join(root, name),
        method === 'file:viewContent' ? 'example-note' : png,
      );
      const resolve = policy.resolveForView.bind(policy);
      jest
        .spyOn(policy, 'resolveForView')
        .mockImplementationOnce(async (...args) => {
          const result = await resolve(...args);
          await fs.unlink(path.join(root, name));
          await fs.symlink(
            path.join(root, target),
            path.join(root, name),
            'file',
          );
          return result;
        });
      expect(await call(name, true, method)).toEqual(refusal);
      expect(await call(name, false, method)).toMatchObject({ success: true });
    },
  );

  policyLinkTest(
    'refuses multi-segment listed entries across a derived root boundary while keeping ordinary worktrees and registered workspaces readable',
    async () => {
      const base = await fs.realpath(
        await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-derived-root-')),
      );
      try {
        const registered = path.join(base, 'registered');
        const configTarget = path.join(base, 'store', '.config');
        const codexTarget = path.join(base, 'store', '.codex');
        const ordinaryWt = path.join(base, 'ordinary-wt');
        const registeredUnderConfig = path.join(base, '.config', 'my-project');

        await fs.mkdir(registered, { recursive: true });
        await fs.mkdir(path.join(configTarget, 'gh'), { recursive: true });
        await fs.writeFile(
          path.join(configTarget, 'gh', 'hosts.yml'),
          'example-token-value',
        );
        await fs.mkdir(codexTarget, { recursive: true });
        await fs.writeFile(
          path.join(codexTarget, 'auth.json'),
          'example-token-value',
        );
        await fs.mkdir(ordinaryWt, { recursive: true });
        await fs.writeFile(path.join(ordinaryWt, 'notes.md'), 'example-notes');
        await fs.mkdir(registeredUnderConfig, { recursive: true });
        await fs.writeFile(
          path.join(registeredUnderConfig, 'notes.md'),
          'example-notes',
        );

        const wtConfig = path.join(base, 'wt-config');
        const wtCodex = path.join(base, 'wt-codex');
        await fs.symlink(configTarget, wtConfig);
        await fs.symlink(codexTarget, wtCodex);

        const makeViewer = (
          registeredFolders: string[],
          worktrees: string[],
        ) => {
          const viewPolicy = new FileLinkRootPolicy(
            { getWorkspaceFolders: () => registeredFolders } as never,
            {
              getWorktrees: async () => worktrees.map((wt) => ({ path: wt })),
            } as never,
          );
          const rpcMethods = new Map<string, RpcMethod>();
          new FileViewRpcHandlers(
            { warn: jest.fn() } as never,
            {
              registerMethod: (name: string, method: RpcMethod) =>
                rpcMethods.set(name, method),
            } as never,
            viewPolicy,
          ).register();
          return (targetPath: string, wtRoot: string, isRemote: boolean) => {
            const handler = rpcMethods.get('file:viewContent');
            if (!handler) throw new Error('Viewer method is not registered');
            return runWithRpcSource(
              isRemote ? remoteSource : { kind: 'desktop' },
              () => handler({ path: targetPath, workspaceRoot: wtRoot }),
            );
          };
        };

        const callDerived = makeViewer(
          [registered],
          [wtConfig, wtCodex, ordinaryWt],
        );
        expect(await callDerived('gh/hosts.yml', wtConfig, true)).toEqual(
          refusal,
        );
        expect(
          await callDerived('gh/hosts.yml', wtConfig, false),
        ).toMatchObject({
          success: true,
          content: 'example-token-value',
        });

        expect(await callDerived('auth.json', wtCodex, true)).toEqual(refusal);
        expect(await callDerived('auth.json', wtCodex, false)).toMatchObject({
          success: true,
          content: 'example-token-value',
        });

        expect(await callDerived('notes.md', ordinaryWt, true)).toMatchObject({
          success: true,
          content: 'example-notes',
        });

        const callRegistered = makeViewer([registeredUnderConfig], []);
        expect(
          await callRegistered('notes.md', registeredUnderConfig, true),
        ).toMatchObject({
          success: true,
          content: 'example-notes',
        });
      } finally {
        await fs.rm(base, { recursive: true, force: true });
      }
    },
  );

  it('refuses multi-segment listed entries under open folders for guarded task requests while keeping task documents readable and desktop unchanged', async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-guarded-task-')),
    );
    try {
      const openRoot = path.join(base, 'open');
      const codexDir = path.join(openRoot, '.codex');
      const configDir = path.join(openRoot, '.config');
      const siblingTaskRoot = path.join(base, 'sibling-wt');
      await fs.mkdir(codexDir, { recursive: true });
      await fs.writeFile(
        path.join(codexDir, 'auth.json'),
        'example-token-value',
      );
      await fs.mkdir(path.join(configDir, 'gh'), { recursive: true });
      await fs.writeFile(
        path.join(configDir, 'gh', 'hosts.yml'),
        'example-token-value',
      );
      for (const taskRoot of [openRoot, siblingTaskRoot]) {
        await fs.mkdir(path.join(taskRoot, '.ptah', 'specs', 'T'), {
          recursive: true,
        });
        await fs.writeFile(
          path.join(taskRoot, '.ptah', 'specs', 'T', 'context.md'),
          'example-context',
        );
      }

      const viewPolicy = new FileLinkRootPolicy(
        { getWorkspaceFolders: () => [openRoot] } as never,
        { getWorktrees: async () => [] } as never,
        {
          verifyTaskRootRegistration: async (candidate: string) =>
            candidate === siblingTaskRoot ? 'registered' : 'ordinary',
        } as never,
      );
      const rpcMethods = new Map<string, RpcMethod>();
      new FileViewRpcHandlers(
        { warn: jest.fn() } as never,
        {
          registerMethod: (name: string, method: RpcMethod) =>
            rpcMethods.set(name, method),
        } as never,
        viewPolicy,
      ).register();

      const invoke = (
        targetPath: string,
        wsRoot: string,
        isRemote: boolean,
      ) => {
        const handler = rpcMethods.get('file:viewContent');
        if (!handler) throw new Error('Viewer method is not registered');
        return runWithRpcSource(
          isRemote ? remoteSource : { kind: 'desktop' },
          () =>
            handler({
              path: targetPath,
              workspaceRoot: wsRoot,
              requireRegisteredTaskRoot: true,
            }),
        );
      };

      expect(await invoke('auth.json', codexDir, true)).toEqual(refusal);
      expect(await invoke('auth.json', codexDir, false)).toMatchObject({
        success: true,
        content: 'example-token-value',
      });

      expect(await invoke('gh/hosts.yml', configDir, true)).toEqual(refusal);
      expect(await invoke('gh/hosts.yml', configDir, false)).toMatchObject({
        success: true,
        content: 'example-token-value',
      });

      for (const taskRoot of [openRoot, siblingTaskRoot]) {
        expect(
          await invoke('.ptah/specs/T/context.md', taskRoot, true),
        ).toMatchObject({
          success: true,
          content: 'example-context',
        });
      }
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('allows task documents remotely in nested and sibling worktrees while refusing listed entries inside those worktrees', async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-worktree-docs-')),
    );
    try {
      const mainRoot = path.join(base, 'main');
      const nestedWt = path.join(mainRoot, '.claude-worktrees', 'wt');
      const siblingWt = path.join(base, 'sibling-wt');
      for (const wt of [nestedWt, siblingWt]) {
        await fs.mkdir(path.join(wt, '.ptah', 'specs', 'T'), {
          recursive: true,
        });
        await fs.mkdir(path.join(wt, 'pkg', '.ptah', 'specs', 'T'), {
          recursive: true,
        });
        await fs.mkdir(path.join(wt, '.git'), { recursive: true });
        await fs.writeFile(
          path.join(wt, '.ptah', 'specs', 'T', 'context.md'),
          'example-context',
        );
        await fs.writeFile(
          path.join(wt, 'pkg', '.ptah', 'specs', 'T', 'context.md'),
          'example-context',
        );
        await fs.writeFile(path.join(wt, '.env'), 'example-token-value');
        await fs.writeFile(
          path.join(wt, '.git', 'config'),
          'example-token-value',
        );
      }

      const viewPolicy = new FileLinkRootPolicy(
        { getWorkspaceFolders: () => [mainRoot] } as never,
        {
          getWorktrees: async () => [
            { path: mainRoot },
            { path: nestedWt },
            { path: siblingWt },
          ],
        } as never,
        { verifyTaskRootRegistration: async () => 'registered' } as never,
      );
      const rpcMethods = new Map<string, RpcMethod>();
      new FileViewRpcHandlers(
        { warn: jest.fn() } as never,
        {
          registerMethod: (name: string, method: RpcMethod) =>
            rpcMethods.set(name, method),
        } as never,
        viewPolicy,
      ).register();

      const invoke = (
        targetPath: string,
        wtRoot: string,
        isRemote: boolean,
        guarded = false,
      ) => {
        const handler = rpcMethods.get('file:viewContent');
        if (!handler) throw new Error('Viewer method is not registered');
        return runWithRpcSource(
          isRemote ? remoteSource : { kind: 'desktop' },
          () =>
            handler({
              path: targetPath,
              workspaceRoot: wtRoot,
              ...(guarded ? { requireRegisteredTaskRoot: true } : {}),
            }),
        );
      };

      // A link in the main checkout to a document of the nested worktree.
      const document = path.join(nestedWt, '.ptah', 'specs', 'T', 'context.md');
      await fs.symlink(document, path.join(mainRoot, 'alias.md'));
      await fs.symlink(
        path.join(nestedWt, 'pkg', '.ptah', 'specs', 'T', 'context.md'),
        path.join(mainRoot, 'nested-alias.md'),
      );
      await fs.symlink(
        path.join(nestedWt, '.env'),
        path.join(mainRoot, 'other-alias.md'),
      );
      expect(await invoke('alias.md', mainRoot, true)).toMatchObject({
        success: true,
        content: 'example-context',
        workspaceRoot: mainRoot,
        relativePath: 'alias.md',
      });
      for (const denied of ['nested-alias.md', 'other-alias.md'])
        expect(await invoke(denied, mainRoot, true)).toEqual(refusal);

      for (const wt of [nestedWt, siblingWt]) {
        for (const guarded of [false, true]) {
          expect(
            await invoke('.ptah/specs/T/context.md', wt, true, guarded),
          ).toMatchObject({
            success: true,
            content: 'example-context',
          });
          for (const denied of [
            '.env',
            '.git/config',
            'pkg/.ptah/specs/T/context.md',
          ]) {
            expect(await invoke(denied, wt, true, guarded)).toEqual(refusal);
          }
        }
      }
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
