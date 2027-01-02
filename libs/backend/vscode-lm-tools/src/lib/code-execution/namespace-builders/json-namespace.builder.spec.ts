/**
 * Specs for buildJsonNamespace.
 *
 * Covers the end-to-end validate() pipeline plus every exported pure repair
 * helper. Validate() integrates path resolution, IO, repair, parse, optional
 * schema validation and writeback — tests exercise each branch.
 */

import * as nodeFs from 'fs';
import * as os from 'os';
import * as nodePath from 'path';
import type {
  IFileSystemProvider,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  buildJsonNamespace,
  stripMarkdownFences,
  stripJsonComments,
  fixTrailingCommas,
  fixSingleQuotes,
  fixUnquotedKeys,
  balanceBrackets,
  extractJsonBody,
  type JsonNamespaceDependencies,
} from './json-namespace.builder';
import { runWithMcpRequestContext } from '../mcp-core/mcp-request-context';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface FsMock {
  exists: jest.Mock;
  readFile: jest.Mock;
  writeFile: jest.Mock;
}

interface WsMock {
  getWorkspaceRoot: jest.Mock;
}

function makeDeps(): {
  deps: JsonNamespaceDependencies;
  fs: FsMock;
  ws: WsMock;
} {
  const fs: FsMock = {
    exists: jest.fn().mockResolvedValue(true),
    readFile: jest.fn(),
    writeFile: jest.fn().mockResolvedValue(undefined),
  };
  const ws: WsMock = { getWorkspaceRoot: jest.fn().mockReturnValue('D:/ws') };
  const deps: JsonNamespaceDependencies = {
    fileSystemProvider: fs as unknown as IFileSystemProvider,
    workspaceProvider: ws as unknown as IWorkspaceProvider,
  };
  return { deps, fs, ws };
}

// ---------------------------------------------------------------------------
// validate — guard rails
// ---------------------------------------------------------------------------

describe('buildJsonNamespace — validate (guards)', () => {
  it('rejects empty file parameter', async () => {
    const { deps } = makeDeps();
    const r = await buildJsonNamespace(deps).validate({ file: '' });
    expect(r.success).toBe(false);
    expect(r.errors[0]).toMatch(/"file" parameter/);
  });

  it('rejects absolute paths', async () => {
    const { deps } = makeDeps();
    const r = await buildJsonNamespace(deps).validate({
      file: 'D:/outside/file.json',
    });
    expect(r.success).toBe(false);
    expect(r.errors[0]).toMatch(/Absolute paths are not allowed/);
  });

  it('reports File not found when exists() is false', async () => {
    const { deps, fs } = makeDeps();
    fs.exists.mockResolvedValueOnce(false);

    const r = await buildJsonNamespace(deps).validate({ file: 'a.json' });
    expect(r.success).toBe(false);
    expect(r.errors[0]).toMatch(/File not found/);
  });

  it('reports empty file error when content is whitespace', async () => {
    const { deps, fs } = makeDeps();
    fs.readFile.mockResolvedValueOnce('   \n  ');
    const r = await buildJsonNamespace(deps).validate({ file: 'a.json' });
    expect(r.success).toBe(false);
    expect(r.errors[0]).toMatch(/empty or contains only whitespace/);
  });

  it('returns error when workspace root is not resolved', async () => {
    const { deps, ws } = makeDeps();
    ws.getWorkspaceRoot.mockReturnValueOnce(undefined);
    const r = await buildJsonNamespace(deps).validate({ file: 'a.json' });
    expect(r.success).toBe(false);
    expect(r.errors[0]).toMatch(/No workspace folder/);
  });
});

// ---------------------------------------------------------------------------
// validate — successful repair + writeback
// ---------------------------------------------------------------------------

describe('buildJsonNamespace — validate (happy path)', () => {
  it('repairs trailing comma + unquoted key, writes cleaned JSON, lists repairs', async () => {
    const { deps, fs } = makeDeps();
    fs.readFile.mockResolvedValue('{ name: "x", }');

    const r = await buildJsonNamespace(deps).validate({ file: 'a.json' });

    expect(r.success).toBe(true);
    expect(r.fileOverwritten).toBe(true);
    expect(r.repairs.length).toBeGreaterThanOrEqual(2);

    const [, written] = fs.writeFile.mock.calls[0];
    expect(JSON.parse(written)).toEqual({ name: 'x' });
  });

  it('returns errors and does NOT write when JSON.parse still fails after repair', async () => {
    const { deps, fs } = makeDeps();
    fs.readFile.mockResolvedValue('not json at all { ');
    const r = await buildJsonNamespace(deps).validate({ file: 'a.json' });
    expect(r.success).toBe(false);
    expect(r.errors[0]).toMatch(/JSON parse failed/);
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('applies optional schema validation and reports missing required keys', async () => {
    const { deps, fs } = makeDeps();
    fs.readFile.mockResolvedValue('{ "title": "hi" }');

    const r = await buildJsonNamespace(deps).validate({
      file: 'a.json',
      schema: { required: ['name'] },
    });
    expect(r.success).toBe(false);
    expect(r.errors[0]).toMatch(/Missing required key: 'name'/);
    expect(fs.writeFile).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// validate — workspace containment through links
// ---------------------------------------------------------------------------

const describeWithSymlinks =
  process.platform === 'win32' ? describe.skip : describe;

describeWithSymlinks('buildJsonNamespace — validate (linked directory)', () => {
  let base: string;
  let root: string;
  let outside: string;

  /** A provider that reads and writes the real files. */
  function realFileDeps(): { deps: JsonNamespaceDependencies; fs: FsMock } {
    const fs: FsMock = {
      exists: jest.fn(async (target: string) => nodeFs.existsSync(target)),
      readFile: jest.fn(async (target: string) =>
        nodeFs.readFileSync(target, 'utf8'),
      ),
      writeFile: jest.fn(async (target: string, content: string) => {
        nodeFs.writeFileSync(target, content);
      }),
    };
    const deps: JsonNamespaceDependencies = {
      fileSystemProvider: fs as unknown as IFileSystemProvider,
      workspaceProvider: {
        getWorkspaceRoot: () => root,
      } as unknown as IWorkspaceProvider,
    };
    return { deps, fs };
  }

  beforeEach(() => {
    base = nodeFs.realpathSync(
      nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), 'ptah-json-validate-')),
    );
    root = nodePath.join(base, 'ws');
    outside = nodePath.join(base, 'outside');
    nodeFs.mkdirSync(root, { recursive: true });
    nodeFs.mkdirSync(outside, { recursive: true });
    nodeFs.writeFileSync(nodePath.join(outside, 'data.json'), '{ a: 1, }');
    nodeFs.writeFileSync(nodePath.join(root, 'inside.json'), '{ b: 2, }');
    nodeFs.symlinkSync('../outside', nodePath.join(root, 'linked'), 'dir');
  });

  afterEach(() => {
    nodeFs.rmSync(base, { recursive: true, force: true });
  });

  it('refuses a file reached through a link that leads outside the workspace', async () => {
    const { deps, fs } = realFileDeps();

    const r = await buildJsonNamespace(deps).validate({
      file: 'linked/data.json',
    });

    expect(r.success).toBe(false);
    expect(r.fileOverwritten).toBe(false);
    expect(r.errors[0]).toMatch(/resolves outside the workspace/);
    expect(fs.readFile).not.toHaveBeenCalled();
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(
      nodeFs.readFileSync(nodePath.join(outside, 'data.json'), 'utf8'),
    ).toBe('{ a: 1, }');
  });

  it('does not write the repaired file when its path resolves outside the workspace', async () => {
    const { deps, fs } = realFileDeps();
    const swapped = nodePath.join(root, 'swapped');
    nodeFs.mkdirSync(swapped);
    nodeFs.writeFileSync(nodePath.join(swapped, 'data.json'), '{ c: 3, }');
    // The read returns the file's content and leaves `swapped` a link to
    // the outside directory.
    fs.readFile.mockImplementationOnce(async (target: string) => {
      const content = nodeFs.readFileSync(target, 'utf8');
      nodeFs.rmSync(swapped, { recursive: true, force: true });
      nodeFs.symlinkSync('../outside', swapped, 'dir');
      return content;
    });

    const r = await buildJsonNamespace(deps).validate({
      file: 'swapped/data.json',
    });

    expect(r.success).toBe(false);
    expect(r.fileOverwritten).toBe(false);
    expect(r.errors[0]).toMatch(/resolves outside the workspace/);
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(
      nodeFs.readFileSync(nodePath.join(outside, 'data.json'), 'utf8'),
    ).toBe('{ a: 1, }');
  });

  it('repairs and writes a file inside the workspace', async () => {
    const { deps } = realFileDeps();

    const r = await buildJsonNamespace(deps).validate({ file: 'inside.json' });

    expect(r.success).toBe(true);
    expect(r.fileOverwritten).toBe(true);
    expect(
      JSON.parse(
        nodeFs.readFileSync(nodePath.join(root, 'inside.json'), 'utf8'),
      ),
    ).toEqual({ b: 2 });
  });
});

describeWithSymlinks(
  'buildJsonNamespace — validate (linked node_modules)',
  () => {
    let base: string;
    let main: string;
    let sessionRoot: string;
    let manifest: string;

    beforeEach(() => {
      base = nodeFs.realpathSync(
        nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), 'ptah-json-nm-')),
      );
      main = nodePath.join(base, 'main');
      sessionRoot = nodePath.join(main, '.wt', 'x');
      const pkg = nodePath.join(main, 'node_modules', 'pkg');
      nodeFs.mkdirSync(pkg, { recursive: true });
      manifest = nodePath.join(pkg, 'package.json');
      nodeFs.writeFileSync(manifest, "{ name: 'pkg', }");
      nodeFs.mkdirSync(sessionRoot, { recursive: true });
      nodeFs.symlinkSync(
        nodePath.join(main, 'node_modules'),
        nodePath.join(sessionRoot, 'node_modules'),
        'dir',
      );
    });

    afterEach(() => {
      nodeFs.rmSync(base, { recursive: true, force: true });
    });

    it('refuses a file reached through a node_modules link for a session caller', async () => {
      const fs: FsMock = {
        exists: jest.fn(async (target: string) => nodeFs.existsSync(target)),
        readFile: jest.fn(async (target: string) =>
          nodeFs.readFileSync(target, 'utf8'),
        ),
        writeFile: jest.fn(async (target: string, content: string) => {
          nodeFs.writeFileSync(target, content);
        }),
      };
      const deps: JsonNamespaceDependencies = {
        fileSystemProvider: fs as unknown as IFileSystemProvider,
        workspaceProvider: {
          getWorkspaceRoot: () => sessionRoot,
          getWorkspaceFolders: () => [main],
        } as unknown as IWorkspaceProvider,
      };

      const r = await runWithMcpRequestContext(
        {
          callerBinding: {
            kind: 'session',
            sessionId: 'session-1',
            capability: 'privileged',
          },
        },
        () =>
          buildJsonNamespace(deps).validate({
            file: 'node_modules/pkg/package.json',
          }),
      );

      expect(r.success).toBe(false);
      expect(r.fileOverwritten).toBe(false);
      expect(r.errors[0]).toMatch(/resolves outside the workspace/);
      expect(fs.readFile).not.toHaveBeenCalled();
      expect(fs.writeFile).not.toHaveBeenCalled();
      expect(nodeFs.readFileSync(manifest, 'utf8')).toBe("{ name: 'pkg', }");
    });
  },
);

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('stripMarkdownFences', () => {
  it('strips fenced json blocks', () => {
    const out = stripMarkdownFences('```json\n{"a":1}\n```', []);
    expect(out).toBe('{"a":1}');
  });

  it('is a no-op when no fences are present', () => {
    expect(stripMarkdownFences('{"a":1}', [])).toBe('{"a":1}');
  });
});

describe('extractJsonBody', () => {
  it('extracts object body when surrounded by prose', () => {
    const repairs: string[] = [];
    expect(extractJsonBody('pre {"a":1} post', repairs)).toBe('{"a":1}');
    expect(repairs.length).toBeGreaterThan(0);
  });
});

describe('stripJsonComments', () => {
  it('removes // and /* */ comments but leaves strings intact', () => {
    const out = stripJsonComments('{"url":"https://x"} // end', []);
    expect(out).toContain('"url":"https://x"');
    expect(out).not.toContain('// end');
  });
});

describe('fixTrailingCommas', () => {
  it('removes comma before } and ]', () => {
    expect(fixTrailingCommas('{"a":1,}', [])).toBe('{"a":1}');
    expect(fixTrailingCommas('[1,2,]', [])).toBe('[1,2]');
  });
});

describe('fixSingleQuotes', () => {
  it('converts single-quoted values to double-quoted', () => {
    const out = fixSingleQuotes("{'a':'b'}", []);
    expect(out).toBe('{"a":"b"}');
  });
});

describe('fixUnquotedKeys', () => {
  it('quotes bare identifier keys', () => {
    expect(fixUnquotedKeys('{a:1}', [])).toBe('{"a":1}');
  });
});

describe('balanceBrackets', () => {
  it('appends missing closers in reverse order', () => {
    expect(balanceBrackets('{"a":[1,2', [])).toBe('{"a":[1,2]}');
  });

  it('is a no-op when already balanced', () => {
    expect(balanceBrackets('{"a":1}', [])).toBe('{"a":1}');
  });
});
