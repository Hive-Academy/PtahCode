import 'reflect-metadata';
/**
 * Specs for system namespace builders.
 *
 * Covers buildFilesNamespace, buildHelpMethod, and the HELP_DOCS constant.
 *
 * Files namespace behaviours under test:
 *   - Workspace-relative path resolution via IWorkspaceProvider.getWorkspaceRoot()
 *   - Security: rejects absolute paths and path traversal
 *   - Error propagation when workspace/file is missing
 *   - readJson() handles both plain JSON and JSONC (comments / trailing commas)
 *   - list() validates directory type and maps FileType to 'file' | 'directory'
 *
 * Help method behaviours under test:
 *   - Default topic returns the overview
 *   - Unknown topic returns "not found" with an available-topics list
 *   - Legacy `ai.ide.*` prefix is rewritten to `ide.*`
 */

import * as nodeFs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { FileSystemManager } from '@ptah-extension/vscode-core';
import type {
  IWorkspaceProvider,
  IFileSystemProvider,
  FileStat,
  DirectoryEntry,
} from '@ptah-extension/platform-core';
import { FileType } from '@ptah-extension/platform-core';
import type { McpCallerBinding } from '@ptah-extension/platform-core';
import { SYSTEM_CLI_TYPES } from '@ptah-extension/shared';
import { runWithMcpRequestContext } from '../mcp-core/mcp-request-context';

import {
  buildFilesNamespace,
  buildHelpMethod,
  HELP_DOCS,
  type SystemNamespaceDependencies,
} from './system-namespace.builders';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const WORKSPACE_ROOT = path.resolve('/ws');

function createWorkspaceProviderMock(): jest.Mocked<
  Pick<IWorkspaceProvider, 'getWorkspaceRoot'>
> {
  return { getWorkspaceRoot: jest.fn(() => WORKSPACE_ROOT) };
}

function createEmptyWorkspaceProviderMock(): jest.Mocked<
  Pick<IWorkspaceProvider, 'getWorkspaceRoot'>
> {
  return { getWorkspaceRoot: jest.fn(() => undefined) };
}

function createFsMock(): jest.Mocked<IFileSystemProvider> {
  const mock: jest.Mocked<IFileSystemProvider> = {
    readFile: jest.fn(),
    readFileBytes: jest.fn(),
    writeFile: jest.fn(),
    writeFileBytes: jest.fn(),
    readDirectory: jest.fn(),
    stat: jest.fn(),
    lstat: jest.fn(),
    realpath: jest.fn(),
    readFileBoundedNoFollow: jest.fn(),
    exists: jest.fn(),
    rename: jest.fn(),
    delete: jest.fn(),
    createDirectory: jest.fn(),
    createDirectoryExclusive: jest.fn(),
    writeFileExclusive: jest.fn(),
    copy: jest.fn(),
    findFiles: jest.fn(),
    createFileWatcher: jest.fn(),
  };
  return mock;
}

function createDeps(
  fsProvider: jest.Mocked<IFileSystemProvider>,
  workspaceProvider: jest.Mocked<Pick<IWorkspaceProvider, 'getWorkspaceRoot'>>,
): SystemNamespaceDependencies {
  return {
    // FileSystemManager is accepted but the builder delegates to
    // fileSystemProvider for every operation, so a stub is sufficient.
    fileSystemManager: {} as FileSystemManager,
    workspaceProvider: workspaceProvider as unknown as IWorkspaceProvider,
    fileSystemProvider: fsProvider,
  };
}

// ---------------------------------------------------------------------------
// buildFilesNamespace — shape + path resolution
// ---------------------------------------------------------------------------

describe('buildFilesNamespace — shape & delegation', () => {
  it('exposes read / readJson / list methods', () => {
    const ns = buildFilesNamespace(
      createDeps(createFsMock(), createWorkspaceProviderMock()),
    );
    expect(typeof ns.read).toBe('function');
    expect(typeof ns.readJson).toBe('function');
    expect(typeof ns.list).toBe('function');
  });

  it('read() resolves workspace-relative path and returns file contents', async () => {
    const fs = createFsMock();
    fs.exists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue('hello world');
    const wp = createWorkspaceProviderMock();

    const ns = buildFilesNamespace(createDeps(fs, wp));
    const contents = await ns.read('src/a.ts');

    const expected = path.join(WORKSPACE_ROOT, 'src/a.ts');
    expect(contents).toBe('hello world');
    expect(fs.exists).toHaveBeenCalledWith(expected);
    expect(fs.readFile).toHaveBeenCalledWith(expected);
  });

  it('read() throws "File not found" when the provider reports missing', async () => {
    const fs = createFsMock();
    fs.exists.mockResolvedValue(false);
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    await expect(ns.read('missing.ts')).rejects.toThrow(/File not found/);
    expect(fs.readFile).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// buildFilesNamespace — security validation
// ---------------------------------------------------------------------------

describe('buildFilesNamespace — workspace path security', () => {
  it('rejects absolute paths (drive letter or unix)', async () => {
    const fs = createFsMock();
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    await expect(ns.read('C:/etc/passwd')).rejects.toThrow(
      /Absolute paths are not allowed/,
    );
    await expect(ns.read('/etc/passwd')).rejects.toThrow(
      /Absolute paths are not allowed/,
    );
    expect(fs.exists).not.toHaveBeenCalled();
  });

  it('rejects path traversal with leading ".."', async () => {
    const fs = createFsMock();
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    await expect(ns.read('../secret.env')).rejects.toThrow(
      /Path traversal is not allowed/,
    );
    expect(fs.exists).not.toHaveBeenCalled();
  });

  it('throws when no workspace folder is open', async () => {
    const fs = createFsMock();
    const ns = buildFilesNamespace(
      createDeps(fs, createEmptyWorkspaceProviderMock()),
    );

    await expect(ns.read('src/a.ts')).rejects.toThrow(
      /No workspace folder is open/,
    );
  });

  it('normalises backslashes to forward slashes before resolving', async () => {
    const fs = createFsMock();
    fs.exists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue('contents');
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    await ns.read('src\\nested\\file.ts');

    const expected = path.join(WORKSPACE_ROOT, 'src/nested/file.ts');
    expect(fs.readFile).toHaveBeenCalledWith(expected);
  });

  const onPosix = process.platform === 'win32' ? it.skip : it;

  onPosix(
    'refuses a path that leads outside the root through a symlink',
    async () => {
      const base = nodeFs.realpathSync(
        nodeFs.mkdtempSync(path.join(os.tmpdir(), 'ptah-files-ns-')),
      );
      try {
        const root = path.join(base, 'ws');
        nodeFs.mkdirSync(root);
        nodeFs.mkdirSync(path.join(base, 'outside'));
        nodeFs.writeFileSync(path.join(base, 'outside', 'n.txt'), 'outside');
        nodeFs.writeFileSync(path.join(root, 'in.txt'), 'inside');
        nodeFs.symlinkSync('../outside', path.join(root, 'linked'), 'dir');
        const fs = createFsMock();
        fs.exists.mockResolvedValue(true);
        fs.readFile.mockResolvedValue('contents');
        const ns = buildFilesNamespace(
          createDeps(fs, { getWorkspaceRoot: jest.fn(() => root) }),
        );

        for (const read of [
          () => ns.read('linked/n.txt'),
          () => ns.readJson('linked/n.txt'),
          () => ns.list('linked'),
        ]) {
          await expect(read()).rejects.toThrow(
            'resolves outside the workspace',
          );
        }
        expect(fs.readFile).not.toHaveBeenCalled();
        expect(fs.stat).not.toHaveBeenCalled();

        await expect(ns.read('in.txt')).resolves.toBe('contents');
      } finally {
        nodeFs.rmSync(base, { recursive: true, force: true });
      }
    },
  );
});

// ---------------------------------------------------------------------------
// buildFilesNamespace — linked node_modules of an open folder
// ---------------------------------------------------------------------------

const describeWithSymlinks =
  process.platform === 'win32' ? describe.skip : describe;

describeWithSymlinks('buildFilesNamespace — linked node_modules', () => {
  let base: string;
  let main: string;
  let sessionRoot: string;

  const sessionBinding: McpCallerBinding = {
    kind: 'session',
    sessionId: 'session-1',
    capability: 'privileged',
  };

  /** A files namespace over the real files: open folder `main`. */
  function realFilesNamespace() {
    const fs = createFsMock();
    fs.exists.mockImplementation(async (target: string) =>
      nodeFs.existsSync(target),
    );
    fs.readFile.mockImplementation(async (target: string) =>
      nodeFs.readFileSync(target, 'utf8'),
    );
    fs.stat.mockImplementation(async (target: string) => {
      const stat = nodeFs.statSync(target);
      return {
        type: stat.isDirectory() ? FileType.Directory : FileType.File,
        ctime: 0,
        mtime: 0,
        size: stat.size,
      } as FileStat;
    });
    fs.readDirectory.mockImplementation(async (target: string) =>
      nodeFs.readdirSync(target, { withFileTypes: true }).map(
        (entry) =>
          ({
            name: entry.name,
            type: entry.isDirectory() ? FileType.Directory : FileType.File,
          }) as DirectoryEntry,
      ),
    );
    const workspaceProvider = {
      getWorkspaceRoot: jest.fn(() => sessionRoot),
      getWorkspaceFolders: jest.fn(() => [main]),
    };
    return {
      fs,
      ns: buildFilesNamespace(createDeps(fs, workspaceProvider)),
    };
  }

  function asCaller<T>(
    binding: McpCallerBinding | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    return runWithMcpRequestContext({ callerBinding: binding }, fn);
  }

  beforeEach(() => {
    base = nodeFs.realpathSync(
      nodeFs.mkdtempSync(path.join(os.tmpdir(), 'ptah-files-nm-')),
    );
    main = path.join(base, 'main');
    sessionRoot = path.join(main, '.wt', 'x');
    const pkg = path.join(main, 'node_modules', 'pkg');
    nodeFs.mkdirSync(pkg, { recursive: true });
    nodeFs.writeFileSync(path.join(pkg, 'package.json'), '{ "name": "pkg" }');
    nodeFs.mkdirSync(path.join(main, 'src'));
    nodeFs.writeFileSync(path.join(main, 'src', 'a.txt'), 'source');
    nodeFs.writeFileSync(path.join(main, 'secret.txt'), 'secret');
    const otherPkg = path.join(base, 'other', 'node_modules', 'pkg');
    nodeFs.mkdirSync(otherPkg, { recursive: true });
    nodeFs.writeFileSync(path.join(otherPkg, 'package.json'), '{}');
    nodeFs.mkdirSync(sessionRoot, { recursive: true });
    nodeFs.symlinkSync(
      path.join(main, 'node_modules'),
      path.join(sessionRoot, 'node_modules'),
      'dir',
    );
  });

  afterEach(() => {
    nodeFs.rmSync(base, { recursive: true, force: true });
  });

  it.each<McpCallerBinding['kind']>(['session', 'agent', 'internal-query'])(
    'reads a linked node_modules file inside an open folder for caller kind %s',
    async (kind) => {
      const { ns } = realFilesNamespace();

      await asCaller({ ...sessionBinding, kind }, async () => {
        await expect(ns.read('node_modules/pkg/package.json')).resolves.toBe(
          '{ "name": "pkg" }',
        );
        await expect(
          ns.readJson('node_modules/pkg/package.json'),
        ).resolves.toEqual({ name: 'pkg' });
        await expect(ns.list('node_modules/pkg')).resolves.toEqual([
          { name: 'package.json', type: 'file' },
        ]);
      });
    },
  );

  it('returns the lexical path inside the session root', async () => {
    const { fs, ns } = realFilesNamespace();

    await asCaller(sessionBinding, () =>
      ns.read('node_modules/pkg/package.json'),
    );

    expect(fs.readFile).toHaveBeenCalledWith(
      path.join(sessionRoot, 'node_modules', 'pkg', 'package.json'),
    );
  });

  it('refuses a node_modules link to a folder that is not open', async () => {
    nodeFs.mkdirSync(path.join(sessionRoot, 'sub'));
    nodeFs.symlinkSync(
      path.join(base, 'other', 'node_modules'),
      path.join(sessionRoot, 'sub', 'node_modules'),
      'dir',
    );
    const { fs, ns } = realFilesNamespace();

    await asCaller(sessionBinding, async () => {
      await expect(
        ns.read('sub/node_modules/pkg/package.json'),
      ).rejects.toThrow(
        '"sub/node_modules/pkg/package.json" resolves outside the workspace',
      );
      await expect(ns.list('sub/node_modules/pkg')).rejects.toThrow(
        'resolves outside the workspace',
      );
    });
    expect(fs.readFile).not.toHaveBeenCalled();
    expect(fs.stat).not.toHaveBeenCalled();
  });

  it('refuses a node_modules link to other content of an open folder', async () => {
    nodeFs.mkdirSync(path.join(sessionRoot, 'lib'));
    nodeFs.symlinkSync(
      path.join(main, 'src'),
      path.join(sessionRoot, 'lib', 'node_modules'),
      'dir',
    );
    nodeFs.mkdirSync(path.join(sessionRoot, 'top'));
    nodeFs.symlinkSync(
      main,
      path.join(sessionRoot, 'top', 'node_modules'),
      'dir',
    );
    const { fs, ns } = realFilesNamespace();

    await asCaller(sessionBinding, async () => {
      await expect(ns.read('lib/node_modules/a.txt')).rejects.toThrow(
        'resolves outside the workspace',
      );
      await expect(ns.read('top/node_modules/secret.txt')).rejects.toThrow(
        'resolves outside the workspace',
      );
      await expect(ns.list('top/node_modules')).rejects.toThrow(
        'resolves outside the workspace',
      );
    });
    expect(fs.readFile).not.toHaveBeenCalled();
    expect(fs.stat).not.toHaveBeenCalled();
  });

  it('refuses a link with another name to an open folder node_modules', async () => {
    nodeFs.symlinkSync(
      path.join(main, 'node_modules'),
      path.join(sessionRoot, 'deps'),
      'dir',
    );
    const { fs, ns } = realFilesNamespace();

    await asCaller(sessionBinding, async () => {
      await expect(ns.read('deps/pkg/package.json')).rejects.toThrow(
        'resolves outside the workspace',
      );
      await expect(ns.list('deps/pkg')).rejects.toThrow(
        'resolves outside the workspace',
      );
    });
    expect(fs.readFile).not.toHaveBeenCalled();
  });

  it.each<[string, McpCallerBinding | undefined]>([
    ['a workspace caller', { ...sessionBinding, kind: 'workspace' }],
    ['a home caller', { ...sessionBinding, kind: 'home' }],
    ['a caller without a binding', undefined],
  ])('refuses a linked node_modules read for %s', async (_label, binding) => {
    const { fs, ns } = realFilesNamespace();

    await asCaller(binding, async () => {
      await expect(ns.read('node_modules/pkg/package.json')).rejects.toThrow(
        'resolves outside the workspace',
      );
      await expect(
        ns.readJson('node_modules/pkg/package.json'),
      ).rejects.toThrow('resolves outside the workspace');
      await expect(ns.list('node_modules/pkg')).rejects.toThrow(
        'resolves outside the workspace',
      );
    });
    expect(fs.readFile).not.toHaveBeenCalled();
    expect(fs.stat).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// buildFilesNamespace — readJson()
// ---------------------------------------------------------------------------

describe('buildFilesNamespace — readJson', () => {
  it('parses valid strict JSON via the fast path', async () => {
    const fs = createFsMock();
    fs.exists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue('{"name":"ptah","version":1}');
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    await expect(ns.readJson('package.json')).resolves.toEqual({
      name: 'ptah',
      version: 1,
    });
  });

  it('falls back to comment-stripping for JSONC (line comments + trailing commas)', async () => {
    const fs = createFsMock();
    fs.exists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue(
      '{\n  // a comment\n  "strict": true,\n  "target": "es2022",\n}',
    );
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    await expect(ns.readJson('tsconfig.json')).resolves.toEqual({
      strict: true,
      target: 'es2022',
    });
  });

  it('preserves // sequences inside string literals (e.g. URLs)', async () => {
    const fs = createFsMock();
    fs.exists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue(
      '{\n  // comment\n  "url": "https://example.com/path",\n}',
    );
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    const result = (await ns.readJson('config.jsonc')) as { url: string };
    expect(result.url).toBe('https://example.com/path');
  });

  it('surfaces "File not found" when the JSON file does not exist', async () => {
    const fs = createFsMock();
    fs.exists.mockResolvedValue(false);
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    await expect(ns.readJson('missing.json')).rejects.toThrow(/File not found/);
  });
});

// ---------------------------------------------------------------------------
// buildFilesNamespace — list()
// ---------------------------------------------------------------------------

describe('buildFilesNamespace — list', () => {
  const dirStat: FileStat = {
    type: FileType.Directory,
    ctime: 0,
    mtime: 0,
    size: 0,
  };

  it('returns mapped entries for a valid directory', async () => {
    const fs = createFsMock();
    fs.stat.mockResolvedValue(dirStat);
    const entries: DirectoryEntry[] = [
      { name: 'index.ts', type: FileType.File },
      { name: 'sub', type: FileType.Directory },
    ];
    fs.readDirectory.mockResolvedValue(entries);
    const wp = createWorkspaceProviderMock();

    const ns = buildFilesNamespace(createDeps(fs, wp));
    const listed = await ns.list('src');

    expect(listed).toEqual([
      { name: 'index.ts', type: 'file' },
      { name: 'sub', type: 'directory' },
    ]);
    expect(fs.readDirectory).toHaveBeenCalledWith(
      path.join(WORKSPACE_ROOT, 'src'),
    );
  });

  it('throws "Directory not found" when stat rejects with a missing-path error', async () => {
    const fs = createFsMock();
    fs.stat.mockRejectedValue(new Error('ENOENT'));
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    await expect(ns.list('missing-dir')).rejects.toThrow(/Directory not found/);
    await expect(ns.list('missing-dir')).rejects.not.toThrow(/Not a directory/);
    expect(fs.readDirectory).not.toHaveBeenCalled();
  });

  it('throws "Not a directory" when target exists but is a file', async () => {
    const fs = createFsMock();
    fs.stat.mockResolvedValue({ ...dirStat, type: FileType.File });
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    await expect(ns.list('a-file')).rejects.toThrow(/^Not a directory:/);
    expect(fs.readDirectory).not.toHaveBeenCalled();
  });

  it('throws "Not a directory" when stat rejects with ENOTDIR (intermediate path is a file)', async () => {
    const fs = createFsMock();
    const err: NodeJS.ErrnoException = Object.assign(
      new Error('ENOTDIR: not a directory'),
      { code: 'ENOTDIR' },
    );
    fs.stat.mockRejectedValue(err);
    const ns = buildFilesNamespace(
      createDeps(fs, createWorkspaceProviderMock()),
    );

    await expect(ns.list('a-file/inside')).rejects.toThrow(/^Not a directory:/);
    expect(fs.readDirectory).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// buildHelpMethod / HELP_DOCS
// ---------------------------------------------------------------------------

describe('help of the memory namespace', () => {
  it('says that a purge covers quarantined rows and, in a worktree, the main checkout', () => {
    const text = HELP_DOCS['memory'].replace(/\s+/g, ' ');
    expect(text).toContain('also quarantined ones, which list does not show');
    expect(text).toContain(
      'In a linked git worktree it deletes from two folders: the main checkout',
    );
  });
});

describe('help of the code namespace', () => {
  it('lists code in the overview of both profiles and serves a code topic', async () => {
    for (const profile of ['apps', 'coding'] as const) {
      const help = buildHelpMethod({ getCallerToolProfile: () => profile });
      await expect(help()).resolves.toMatch(/CODE: ptah\.code\.\*/);
      const topic = await help('code');
      expect(topic).toBe(HELP_DOCS['code']);
      for (const method of [
        'searchSymbols(',
        'grep(',
        'readSymbol(',
        'reindex(',
        'ensureIndexFresh(',
      ]) {
        expect(topic).toContain(method);
      }
    }
  });
});

describe('buildHelpMethod', () => {
  it('returns the "overview" doc when called with no topic', async () => {
    const help = buildHelpMethod({ getCallerToolProfile: () => 'apps' });
    const out = await help();
    expect(out).toBe(HELP_DOCS['overview']);
    expect(out).toMatch(/Ptah IDE Access/);
  });

  it('returns the matching doc for a known topic', async () => {
    const help = buildHelpMethod({ getCallerToolProfile: () => 'coding' });

    expect(await help('workspace')).toBe(HELP_DOCS['workspace']);
    expect(await help('ide')).toBe(HELP_DOCS['ide']);
    expect(await help('ide.lsp')).toBe(HELP_DOCS['ide.lsp']);
  });

  it('documents enforced pins and shows a spawn that auto-routes', async () => {
    const help = buildHelpMethod({ getCallerToolProfile: () => 'coding' });
    const doc = await help('agent');
    expect(doc).toContain('pinReason?: string');
    expect(doc).toContain('route?: { routeId: string, phaseId: string }');
    expect(doc).toContain('routingContext?:');
    expect(doc).toContain('Under the default enforce policy');
    expect(doc).toMatch(/taskKind\?: [^,]*'review'/);
    expect(doc).toContain(
      "ptah.agent.spawn({ task: 'Review the release notes for accuracy', taskKind: 'review' })",
    );
  });

  it('never claims the ide namespace is exclusive to VS Code (Batch 27 honesty: 24c review finding 3)', async () => {
    const help = buildHelpMethod({ getCallerToolProfile: () => 'coding' });

    // ptah.ide.lsp has a real Electron fallback (Batch 26a/26b); the parent
    // topic must not tell a desktop agent the whole namespace is unavailable.
    await expect(help('ide')).resolves.not.toMatch(/exclusive to VS Code/i);
    await expect(help('overview')).resolves.not.toMatch(
      /ide\.\*.*VS Code exclusive/i,
    );
  });

  // r1 review R27-05: the previous wording claimed the CLI also gets a
  // name-based/graph-scoped scan fallback. Only the Electron (desktop) host
  // registers IIDECapabilities (apps/ptah-electron/src/di/phase-3-storage.ts);
  // the CLI registers none, so buildIDENamespace(undefined) — see
  // `ide-namespace.builder.ts:212-233` — sends every ptah.ide.lsp call through
  // the graceful `mechanism: 'none'` stub there, same as VS Code editor/actions/
  // testing off-host. The help text must name the CLI's actual behaviour, not
  // a fallback that only Electron has.
  it('names the desktop app (not the CLI) as the LSP fallback host, and the CLI as having no IDE host at all (R27-05)', async () => {
    const help = buildHelpMethod({ getCallerToolProfile: () => 'coding' });
    const ideDoc = await help('ide');

    expect(ideDoc).toMatch(/desktop.*fallback|fallback.*desktop/is);
    expect(ideDoc).toMatch(/CLI registers no IDE host|CLI has no IDE host/i);
    expect(ideDoc).not.toMatch(/CLI.*fall back to name-based/i);
  });

  it('rewrites legacy "ai.ide.*" topics to "ide.*"', async () => {
    const help = buildHelpMethod({ getCallerToolProfile: () => 'coding' });

    await expect(help('ai.ide.editor')).resolves.toBe(HELP_DOCS['ide.editor']);
    await expect(help('ai.ide.lsp')).resolves.toBe(HELP_DOCS['ide.lsp']);
  });

  it('returns a "not found" message listing available topics for unknown input', async () => {
    const help = buildHelpMethod({ getCallerToolProfile: () => 'coding' });

    const out = await help('nonexistent');

    expect(out).toMatch(/^Topic 'nonexistent' not found\./);
    // Available list must exclude the meta "overview" entry
    expect(out).not.toMatch(/\boverview\b/);
    // Sanity: at least one real topic is listed
    expect(out).toMatch(/workspace/);
  });
});

// TASK_2026_559 Batch 24c (26a finding R26A-m1): execute_code help lists the
// LSP report methods, and the ast topic states the parse-status contract its
// parsing operations now return.
describe('HELP_DOCS — Batch 24c', () => {
  it('ide.lsp lists getDefinitionReport and getReferencesReport with the report shape', () => {
    const doc = HELP_DOCS['ide.lsp'];
    expect(doc).toContain('getDefinitionReport(file, line, col)');
    expect(doc).toContain('getReferencesReport(file, line, col)');
    expect(doc).toContain(
      '{ locations, mechanism, language, languageSupported,',
    );
    for (const mechanism of [
      "'provider-defined'",
      "'symbol-index'",
      "'declaration-scan'",
      "'graph-scoped-scan'",
      "'text-scan'",
      "'none'",
    ]) {
      expect(doc).toContain(mechanism);
    }
  });

  it('ast states that parse and the structural queries lead with parse status', () => {
    const doc = HELP_DOCS['ast'];
    expect(doc).toContain(
      'queryFunctions(file) - { ...parse status, file, language, functions }',
    );
    expect(doc).toContain("parseStatus 'ok' | 'recovered' | 'unknown'");
    expect(doc).not.toContain('currently: javascript, typescript');
  });
});

// TASK_2026_712 Batch 34 (D31 drift check): the orchestration and agent help
// derive their CLI lists from the shared `SYSTEM_CLI_TYPES` tuple. It includes
// eight system CLIs followed by the native Claude SDK lane. Configured providers
// use the separate `ptahCliId` route.
describe('HELP_DOCS — system CLI list drift (Batch 34)', () => {
  const SYSTEM_CLIS_BEFORE_CLAUDE = [
    'codex',
    'copilot',
    'cursor',
    'antigravity',
    'opencode',
    'pi',
    'grok',
    'kimi',
  ];

  it('pins the tuple to the eight system CLIs plus claude and codex-api', () => {
    expect([...SYSTEM_CLI_TYPES]).toEqual([
      ...SYSTEM_CLIS_BEFORE_CLAUDE,
      'claude',
      'codex-api',
    ]);
    expect(SYSTEM_CLI_TYPES).not.toContain('ptah-cli');
  });

  it('lists every tuple member in the orchestration help, then ptah-cli separately', () => {
    const doc = HELP_DOCS['orchestration'];
    expect(doc).toContain(
      `CLI agent adapters: ${SYSTEM_CLI_TYPES.join(', ')}, plus ptah-cli for configured providers;`,
    );
  });

  it('types the agent spawn cli from the tuple and keeps ptahCliId as its own field', () => {
    const doc = HELP_DOCS['agent'];
    const cliUnion = SYSTEM_CLI_TYPES.map((cli) => `'${cli}'`).join('|');
    expect(doc).toContain(`cli?: ${cliUnion}, ptahCliId?: string`);
    expect(doc).not.toContain(`${cliUnion}|'ptah-cli'`);
  });

  it('documents the two explicit Antigravity payers', () => {
    expect(HELP_DOCS['agent']).toContain('nativeConnectionId?: string');
    expect(HELP_DOCS['agent']).toContain(
      "nativeConnectionId: cli antigravity only: 'antigravity-cli' (default, Antigravity (subscription), agy CLI sign-in) or 'gemini-api' (Antigravity (API), saved Gemini API key).",
    );
  });

  it('documents the optional account selection and the unchanged modelTier', () => {
    const doc = HELP_DOCS['agent'];
    expect(doc).toContain("modelTier?: 'opus'|'sonnet'|'haiku'");
    expect(doc).toContain(
      "accountSelection?: { kind: 'omitted'|'ambient'|'named', profileId?: string }",
    );
  });
});

// TASK_2026_853 Batch 31: the harness help matches the workspace-scope default
// that Batch 30 gave createSkill and installMcpServer.
describe('HELP_DOCS — harness install scope', () => {
  const doc = HELP_DOCS['harness'];

  it('names workspace as the createSkill default and user as the global choice', () => {
    expect(doc).toContain("scope 'workspace' (default)");
    expect(doc).toContain(
      "scope 'user'                -> ~/.ptah/plugins, installs for every workspace.",
    );
    expect(doc).not.toContain("scope 'user' (default)");
  });

  it('documents the installMcpServer scope parameter and the home-target rule', () => {
    expect(doc).toContain(
      'installMcpServer(serverName, config, serverKey?, targets?, scope?)',
    );
    expect(doc).toContain(
      "scope 'workspace'; scope 'user' installs for every workspace",
    );
    expect(doc).toContain('for codex/copilot/antigravity');
    expect(doc).toContain('The result includes the scope.');
  });
});

describe('profile-aware help', () => {
  const codingHelp = buildHelpMethod({ getCallerToolProfile: () => 'coding' });
  it.each([undefined, 'overview'])(
    'hides Apps lines in coding overview (%s)',
    async (topic) => {
      const overview = await codingHelp(topic);
      expect(overview.split('\n')[0]).toBe('Ptah IDE Access - Namespaces:');
      expect(overview).toContain('TASKS:');
      expect(overview).not.toMatch(
        /DASHBOARD:|SURFACE:|ptah\.(dashboard|surface)|ptah_(dashboard|surface)/,
      );
    },
  );
  it.each(['surface', 'dashboard'])(
    'explains why %s is unavailable',
    async (topic) => {
      expect(await codingHelp(topic)).toBe(
        `ptah.${topic} is available on the Apps page only.`,
      );
    },
  );
  it('omits Apps topics from the unknown-topic list', async () => {
    expect(await codingHelp('unknown')).not.toMatch(/dashboard|surface/);
  });
  it.each(['surface', 'dashboard'])(
    'keeps apps help for %s unchanged',
    async (topic) => {
      const help = buildHelpMethod({ getCallerToolProfile: () => 'apps' });
      expect(await help(topic)).toBe(HELP_DOCS[topic]);
    },
  );
});
