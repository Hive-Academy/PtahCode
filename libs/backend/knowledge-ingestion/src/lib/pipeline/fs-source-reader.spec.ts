import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import fsModule from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { KnowledgeSourceRow } from '../store/knowledge.store';
import { FILE_UNSTABLE } from './knowledge-pipeline';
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

    it('reads the new file when a save replaced the name while the file opened', async () => {
      const file = path.join(root, 'doc.md');
      await fs.writeFile(file, '# old');
      const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

      // An editor saves by writing a new file and renaming it over the name,
      // between the open of the old file and the check of the name.
      const original = fsModule.lstat.bind(fsModule);
      let saved = false;
      const spy = jest.spyOn(fsModule, 'lstat').mockImplementation(((
        ...args: Parameters<typeof original>
      ) => {
        if (!saved) {
          saved = true;
          return fs
            .writeFile(file + '.tmp', '# new')
            .then(() => fs.rename(file + '.tmp', file))
            .then(() => original(...args));
        }
        return original(...args);
      }) as typeof fsModule.lstat);
      try {
        expect(Buffer.from((await found.read()) ?? []).toString()).toBe(
          '# new',
        );
      } finally {
        spy.mockRestore();
      }
      expect(reader.report('source-1').skippedSymlinks).toEqual([]);
    });

    it('reports a name that kept changing as unstable, not as gone', async () => {
      const file = path.join(root, 'doc.md');
      await fs.writeFile(file, '# old');
      const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

      // Every check sees another file under the name: a save replaced it each time.
      const original = fsModule.lstat.bind(fsModule);
      const spy = jest.spyOn(fsModule, 'lstat').mockImplementation((async (
        ...args: Parameters<typeof original>
      ) => {
        const stat = await original(...args);
        return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
          ino: (stat as { ino: bigint }).ino + 1n,
        });
      }) as unknown as typeof fsModule.lstat);
      try {
        expect(await found.read()).toBe(FILE_UNSTABLE);
      } finally {
        spy.mockRestore();
      }
      expect(reader.report('source-1').skippedSymlinks).toContain('doc.md');
    });

    (process.platform === 'win32' ? it.skip : it)(
      'does not block on a pipe that replaced the file after the walk',
      async () => {
        const file = path.join(root, 'doc.md');
        await fs.writeFile(file, '# doc');
        const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));
        await fs.unlink(file);
        execFileSync('mkfifo', [file]);

        // The open of a pipe without a writer would wait for ever.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          found.read(),
          new Promise<'blocked'>((resolve) => {
            timer = setTimeout(() => resolve('blocked'), 3000);
          }),
        ]);
        clearTimeout(timer);
        expect(result).toBeNull();
      },
    );

    it('does not read a file through a folder that became a link after the open', async () => {
      await fs.mkdir(path.join(root, 'sub'));
      await fs.writeFile(path.join(root, 'sub', 'doc.md'), '# in source');
      await fs.mkdir(path.join(outside, 'sub'));
      await fs.writeFile(path.join(outside, 'sub', 'doc.md'), '# elsewhere');
      const [found] = await reader.walk(sourceAt(root, 'markdown-folder'));

      // The folder is swapped for a link after the open and the first checks.
      const original = fsModule.lstat.bind(fsModule);
      let swapped = false;
      const spy = jest.spyOn(fsModule, 'lstat').mockImplementation(((
        ...args: Parameters<typeof original>
      ) => {
        const result = original(...args);
        if (swapped) return result;
        swapped = true;
        return result.then(async (stat) => {
          await fs.rename(path.join(root, 'sub'), path.join(root, 'old'));
          await fs.symlink(path.join(outside, 'sub'), path.join(root, 'sub'));
          return stat;
        });
      }) as typeof fsModule.lstat);
      try {
        expect(await found.read()).toBeNull();
      } finally {
        spy.mockRestore();
      }
      expect(reader.report('source-1').skippedSymlinks).toContain('sub/doc.md');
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
