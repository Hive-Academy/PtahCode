/**
 * Specs for the workspace check of the VS Code IDE host: an LSP lookup reads
 * only files inside an open workspace folder. Real directories and real
 * symlinks, because the check decides on the canonical form of a path.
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
});
