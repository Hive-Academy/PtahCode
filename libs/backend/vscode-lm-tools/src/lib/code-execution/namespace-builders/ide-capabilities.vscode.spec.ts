/**
 * The VS Code IDE host checks canonical paths, so these workspace and lane
 * tests use real directories and symlinks.
 */

import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

interface MockUri {
  readonly scheme: string;
  readonly fsPath: string;
  readonly path: string;
}

const mockExecuteCommand = jest.fn(async (..._args: unknown[]) => []);
const mockWorkspace: {
  workspaceFolders: Array<{ uri: MockUri }> | undefined;
} = { workspaceFolders: undefined };

jest.mock('vscode', () => ({
  Uri: {
    file: (fsPath: string) => ({ scheme: 'file', fsPath, path: fsPath }),
    joinPath: (base: MockUri, ...segments: string[]) => {
      const joined = [base.path.replace(/\/$/, ''), ...segments].join('/');
      return { scheme: base.scheme, fsPath: joined, path: joined };
    },
  },
  Position: class {
    constructor(
      readonly line: number,
      readonly character: number,
    ) {}
  },
  commands: {
    executeCommand: (...args: unknown[]) => mockExecuteCommand(...args),
  },
  workspace: mockWorkspace,
}));

import { VscodeIDECapabilities } from './ide-capabilities.vscode';
import { runWithMcpRequestContext } from '../mcp-core/mcp-request-context';

const skipOnWindows = process.platform === 'win32' ? it.skip : it;

function folder(fsPath: string, scheme = 'file'): { uri: MockUri } {
  return { uri: { scheme, fsPath, path: fsPath } };
}

describe('VscodeIDECapabilities file check', () => {
  let base: string;
  let root: string;
  let outside: string;
  const capabilities = new VscodeIDECapabilities();

  /** The file URI handed to the language server, or the refusal. */
  async function definitionTarget(file: string): Promise<string> {
    mockExecuteCommand.mockClear();
    await capabilities.lsp.getDefinition(file, 0, 0);
    const uri = mockExecuteCommand.mock.calls[0]?.[1] as MockUri | undefined;
    return uri?.fsPath ?? '';
  }

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'ptah-vscode-ide-'));
    root = path.join(base, 'ws');
    outside = path.join(base, 'outside');
    await mkdir(path.join(root, 'src'), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(outside, 'notes.ts'), 'export const n = 1;\n');
    mockWorkspace.workspaceFolders = [folder(root)];
    mockExecuteCommand.mockClear();
  });

  afterEach(async () => {
    mockWorkspace.workspaceFolders = undefined;
    await rm(base, { recursive: true, force: true });
  });

  it('hands a relative path inside the folder to the language server', async () => {
    await expect(definitionTarget('src/a.ts')).resolves.toBe(
      path.join(root, 'src', 'a.ts'),
    );
  });

  it('hands an absolute path inside the folder to the language server', async () => {
    const target = path.join(root, 'src', 'a.ts');
    await expect(definitionTarget(target)).resolves.toBe(target);
  });

  it('refuses an absolute path outside every folder', async () => {
    await expect(
      capabilities.lsp.getDefinition(path.join(outside, 'notes.ts'), 0, 0),
    ).rejects.toThrow('resolves outside the workspace');
    expect(mockExecuteCommand).not.toHaveBeenCalled();
  });

  it('refuses a relative path that climbs out with ..', async () => {
    await expect(
      capabilities.lsp.getReferences('../outside/notes.ts', 0, 0),
    ).rejects.toThrow('resolves outside the workspace');
    expect(mockExecuteCommand).not.toHaveBeenCalled();
  });

  skipOnWindows(
    'refuses a path that leads outside through a symlinked directory',
    async () => {
      await symlink(outside, path.join(root, 'linked'), 'dir');
      await expect(
        capabilities.lsp.getHover('linked/notes.ts', 0, 0),
      ).rejects.toThrow('resolves outside the workspace');
      expect(mockExecuteCommand).not.toHaveBeenCalled();
    },
  );

  skipOnWindows(
    'accepts the real path of a file when the folder was opened through a symlink',
    async () => {
      const alias = path.join(base, 'alias');
      await symlink(root, alias, 'dir');
      mockWorkspace.workspaceFolders = [folder(alias)];
      const target = path.join(root, 'src', 'a.ts');
      await expect(definitionTarget(target)).resolves.toBe(target);
    },
  );

  it('accepts a file in a second open folder', async () => {
    mockWorkspace.workspaceFolders = [folder(root), folder(outside)];
    const target = path.join(outside, 'notes.ts');
    await expect(definitionTarget(target)).resolves.toBe(target);
  });

  it('refuses every path when no folder is open', async () => {
    mockWorkspace.workspaceFolders = undefined;
    await expect(
      capabilities.lsp.getDefinition(path.join(root, 'src', 'a.ts'), 0, 0),
    ).rejects.toThrow('No workspace folder open');
    expect(mockExecuteCommand).not.toHaveBeenCalled();
  });

  describe('validated lane root', () => {
    const lane = (workspaceRoot: string) => ({
      validatedSpawnRoot: workspaceRoot,
      callerAgentId: 'lane-1',
      callerBinding: {
        kind: 'agent' as const,
        agentId: 'lane-1',
        workspaceRoot,
        capability: 'read-only' as const,
      },
    });

    it('accepts a file inside the spawn root of the calling lane', async () => {
      const target = path.join(outside, 'notes.ts');
      await expect(
        runWithMcpRequestContext(lane(outside), () => definitionTarget(target)),
      ).resolves.toBe(target);
    });

    it('prefers the lane directory for relative definitions and references', async () => {
      await writeFile(path.join(root, 'notes.ts'), 'export const other = 2;\n');
      const target = path.join(outside, 'notes.ts');
      await runWithMcpRequestContext(lane(outside), async () => {
        expect(await definitionTarget('notes.ts')).toBe(target);
        await capabilities.lsp.getReferences('notes.ts', 0, 0);
      });
      expect(mockExecuteCommand).toHaveBeenLastCalledWith(
        'vscode.executeReferenceProvider',
        expect.objectContaining({ fsPath: target }),
        expect.anything(),
      );
    });

    it('keeps lane-only files outside code actions and edits', async () => {
      const target = path.join(outside, 'notes.ts');
      await runWithMcpRequestContext(lane(outside), async () => {
        await expect(
          capabilities.actions.getAvailable(target, 0),
        ).rejects.toThrow('resolves outside the workspace');
        await expect(
          capabilities.actions.apply(target, 0, 'Fix'),
        ).rejects.toThrow('resolves outside the workspace');
        await expect(
          capabilities.actions.rename(target, 0, 0, 'other'),
        ).rejects.toThrow('resolves outside the workspace');
      });
      expect(mockExecuteCommand).not.toHaveBeenCalled();
    });

    it('accepts an absolute path inside the spawn root with no folder open, and no relative one', async () => {
      mockWorkspace.workspaceFolders = undefined;
      const target = path.join(outside, 'notes.ts');
      await expect(
        runWithMcpRequestContext(lane(outside), () => definitionTarget(target)),
      ).resolves.toBe(target);
      await expect(
        runWithMcpRequestContext(lane(outside), () =>
          capabilities.lsp.getDefinition('notes.ts', 0, 0),
        ),
      ).rejects.toThrow('No workspace folder open');
    });

    it('refuses the same root when only the caller URL declares it', async () => {
      await expect(
        runWithMcpRequestContext({ callerWorkspaceRoot: outside }, () =>
          capabilities.lsp.getDefinition(path.join(outside, 'notes.ts'), 0, 0),
        ),
      ).rejects.toThrow('resolves outside the workspace');
      expect(mockExecuteCommand).not.toHaveBeenCalled();
    });

    it('refuses a file inside the spawn root of another lane', async () => {
      const laneA = path.join(base, 'lane-a');
      await mkdir(laneA);
      await expect(
        runWithMcpRequestContext(lane(laneA), () =>
          capabilities.lsp.getDefinition(path.join(outside, 'notes.ts'), 0, 0),
        ),
      ).rejects.toThrow('resolves outside the workspace');
      expect(mockExecuteCommand).not.toHaveBeenCalled();
    });

    skipOnWindows(
      'refuses a link inside the spawn root that leads outside it',
      async () => {
        const laneDir = path.join(base, 'lane-link');
        await mkdir(laneDir);
        await symlink(outside, path.join(laneDir, 'escape'), 'dir');
        await expect(
          runWithMcpRequestContext(lane(laneDir), () =>
            capabilities.lsp.getDefinition(
              path.join(laneDir, 'escape', 'notes.ts'),
              0,
              0,
            ),
          ),
        ).rejects.toThrow('resolves outside the workspace');
        expect(mockExecuteCommand).not.toHaveBeenCalled();
      },
    );
  });

  describe('workspace recorded for the calling session', () => {
    it('reads definitions and references in the recorded worktree', async () => {
      await writeFile(path.join(root, 'notes.ts'), 'export const other = 2;\n');
      const target = path.join(outside, 'notes.ts');
      await runWithMcpRequestContext(
        { callerSessionId: 'sess-1', callerSessionRoot: outside },
        async () => {
          expect(await definitionTarget(target)).toBe(target);
          // A relative path names the file of the session's own tree.
          expect(await definitionTarget('notes.ts')).toBe(target);
          await capabilities.lsp.getReferences(target, 0, 0);
          expect(mockExecuteCommand).toHaveBeenLastCalledWith(
            'vscode.executeReferenceProvider',
            expect.objectContaining({ fsPath: target }),
            expect.anything(),
          );
          await expect(
            capabilities.actions.rename(target, 0, 0, 'other'),
          ).rejects.toThrow('resolves outside the workspace');
        },
      );
    });

    it.each([
      ['getHover', 'vscode.executeHoverProvider'],
      ['getTypeDefinition', 'vscode.executeTypeDefinitionProvider'],
      ['getSignatureHelp', 'vscode.executeSignatureHelpProvider'],
    ] as const)(
      'reads %s in the recorded worktree',
      async (method, command) => {
        const target = path.join(outside, 'notes.ts');
        mockExecuteCommand.mockResolvedValueOnce(undefined as never);
        await runWithMcpRequestContext(
          { callerSessionId: 'sess-1', callerSessionRoot: outside },
          () => capabilities.lsp[method](target, 0, 0),
        );
        expect(mockExecuteCommand.mock.calls[0]?.slice(0, 2)).toEqual([
          command,
          expect.objectContaining({ fsPath: target }),
        ]);
      },
    );

    it('keeps a relative path in a virtual workspace the session was opened in', async () => {
      mockWorkspace.workspaceFolders = [folder('/virtual/repo', 'vscode-vfs')];
      await runWithMcpRequestContext(
        { callerSessionId: 'sess-1', callerSessionRoot: '/virtual/repo' },
        () => capabilities.lsp.getDefinition('src/a.ts', 0, 0),
      );
      expect(mockExecuteCommand).toHaveBeenCalledWith(
        'vscode.executeDefinitionProvider',
        expect.objectContaining({ scheme: 'vscode-vfs' }),
        expect.anything(),
      );
    });

    skipOnWindows(
      'refuses a link inside the recorded root that leads outside it',
      async () => {
        const recorded = path.join(base, 'recorded');
        await mkdir(recorded);
        await symlink(outside, path.join(recorded, 'escape'), 'dir');
        await expect(
          runWithMcpRequestContext(
            { callerSessionId: 'sess-1', callerSessionRoot: recorded },
            () => capabilities.lsp.getDefinition('escape/notes.ts', 0, 0),
          ),
        ).rejects.toThrow('resolves outside the workspace');
        expect(mockExecuteCommand).not.toHaveBeenCalled();
      },
    );
  });
});
