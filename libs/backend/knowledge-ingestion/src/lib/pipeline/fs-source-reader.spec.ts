import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { KnowledgeSourceRow } from '../store/knowledge.store';
import {
  FsKnowledgeSourceReader,
  MAX_SOURCE_FILE_BYTES,
} from './fs-source-reader';

function sourceAt(rootPath: string, kind: string): KnowledgeSourceRow {
  return { id: 'source-1', kind, rootPath } as unknown as KnowledgeSourceRow;
}

describe('FsKnowledgeSourceReader', () => {
  let root: string;
  const reader = new FsKnowledgeSourceReader();

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'knowledge-fs-reader-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('returns the files in a stable sorted order', async () => {
    await fs.mkdir(path.join(root, 'sub'));
    await fs.writeFile(path.join(root, 'b.md'), '# b');
    await fs.writeFile(path.join(root, 'a.md'), '# a');
    await fs.writeFile(path.join(root, 'sub', 'c.md'), '# c');
    await fs.writeFile(path.join(root, 'skip.txt'), 'not a document');

    const files = await reader.walk(sourceAt(root, 'markdown-folder'));

    expect(files.map((file) => file.relativePath)).toEqual([
      'a.md',
      'b.md',
      'sub/c.md',
    ]);
  });

  it('reads the content of a file only when read() is called', async () => {
    const file = path.join(root, 'a.md');
    await fs.writeFile(file, 'first');

    const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));
    // If the walk had already read the file, this change would not show.
    await fs.writeFile(file, 'second');

    expect(Buffer.from((await found.read()) ?? []).toString('utf8')).toBe(
      'second',
    );
  });

  it('holds no file content on the walk result', async () => {
    await fs.writeFile(path.join(root, 'a.md'), '# a');

    const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

    expect(Object.keys(found).sort()).toEqual(['read', 'relativePath']);
  });

  it('reports an oversized file instead of dropping it silently', async () => {
    await fs.writeFile(
      path.join(root, 'big.md'),
      Buffer.alloc(MAX_SOURCE_FILE_BYTES + 1, 0x61),
    );
    await fs.writeFile(path.join(root, 'small.md'), '# small');

    const files = await reader.walk(sourceAt(root, 'markdown-folder'));

    expect(files.map((file) => file.relativePath)).toEqual(['small.md']);
    expect(reader.report('source-1').oversized).toEqual([
      { relativePath: 'big.md', bytes: MAX_SOURCE_FILE_BYTES + 1 },
    ]);
  });

  it('reports a file that grew past the limit after the walk, and does not return it', async () => {
    const file = path.join(root, 'grows.md');
    await fs.writeFile(file, '# small');
    const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

    await fs.writeFile(file, Buffer.alloc(MAX_SOURCE_FILE_BYTES + 10, 0x61));

    expect(await found.read()).toBeNull();
    expect(reader.report('source-1').oversized).toEqual([
      { relativePath: 'grows.md', bytes: MAX_SOURCE_FILE_BYTES + 10 },
    ]);
  });

  it('reads a file that grew but stays within the limit', async () => {
    const file = path.join(root, 'grows.md');
    await fs.writeFile(file, '# small');
    const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

    await fs.writeFile(file, 'x'.repeat(100_000));

    expect(Buffer.from((await found.read()) ?? []).toString('utf8')).toBe(
      'x'.repeat(100_000),
    );
  });

  it('reads a file of exactly the limit', async () => {
    await fs.writeFile(
      path.join(root, 'edge.md'),
      Buffer.alloc(MAX_SOURCE_FILE_BYTES, 0x61),
    );
    const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

    expect((await found.read())?.length).toBe(MAX_SOURCE_FILE_BYTES);
    expect(reader.report('source-1').oversized).toEqual([]);
  });

  it('reads a file that is gone after the walk as null', async () => {
    const file = path.join(root, 'gone.md');
    await fs.writeFile(file, '# gone');
    const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

    await fs.rm(file);

    expect(await found.read()).toBeNull();
  });

  describe('a path that a link replaced after the walk', () => {
    let outside: string;

    beforeEach(async () => {
      outside = await fs.mkdtemp(
        path.join(os.tmpdir(), 'knowledge-fs-outside-'),
      );
      await fs.writeFile(path.join(outside, 'secret.md'), '# not in source');
    });

    afterEach(async () => {
      await fs.rm(outside, { recursive: true, force: true });
    });

    it('does not follow a file that became a link', async () => {
      const file = path.join(root, 'doc.md');
      await fs.writeFile(file, '# doc');
      const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

      await fs.rm(file);
      await fs.symlink(path.join(outside, 'secret.md'), file);

      expect(await found.read()).toBeNull();
      expect(reader.report('source-1').skippedSymlinks).toContain('doc.md');
    });

    it('does not follow a folder that became a link', async () => {
      await fs.mkdir(path.join(root, 'sub'));
      await fs.writeFile(path.join(root, 'sub', 'secret.md'), '# in source');
      const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

      await fs.rm(path.join(root, 'sub'), { recursive: true });
      await fs.symlink(outside, path.join(root, 'sub'));

      expect(await found.read()).toBeNull();
      expect(reader.report('source-1').skippedSymlinks).toContain(
        'sub/secret.md',
      );
    });

    it('does not read from another folder when the source root link moved', async () => {
      const other = await fs.mkdtemp(
        path.join(os.tmpdir(), 'knowledge-fs-other-'),
      );
      try {
        await fs.writeFile(path.join(outside, 'doc.md'), '# release one');
        await fs.writeFile(path.join(other, 'doc.md'), '# release two');
        const link = path.join(root, 'current');
        await fs.symlink(outside, link);
        const [found] = await reader.walk(sourceAt(link, 'markdown-folder'));

        await fs.rm(link);
        await fs.symlink(other, link);

        expect(await found.read()).toBeNull();
        expect(reader.report('source-1').skippedSymlinks).toContain('doc.md');
      } finally {
        await fs.rm(other, { recursive: true, force: true });
      }
    });

    it('reports a file that became a link to nowhere', async () => {
      const file = path.join(root, 'doc.md');
      await fs.writeFile(file, '# doc');
      const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

      await fs.rm(file);
      await fs.symlink(path.join(outside, 'missing.md'), file);

      expect(await found.read()).toBeNull();
      expect(reader.report('source-1').skippedSymlinks).toContain('doc.md');
    });

    it('still reads a file when the source root itself is a link', async () => {
      await fs.writeFile(path.join(outside, 'doc.md'), '# doc');
      const link = path.join(root, 'link-root');
      await fs.symlink(outside, link);
      const [found] = (
        await reader.walk(sourceAt(link, 'markdown-folder'))
      ).filter((file) => file.relativePath === 'doc.md');

      expect(Buffer.from((await found.read()) ?? []).toString()).toBe('# doc');
    });
  });
});
