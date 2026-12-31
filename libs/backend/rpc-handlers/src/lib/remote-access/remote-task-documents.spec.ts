import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { remoteTaskFolderDocumentsReadable } from './remote-task-documents';

describe('remoteTaskFolderDocumentsReadable', () => {
  let root: string;
  let outside: string;
  const folder = 'TASK_2026_001';

  beforeEach(async () => {
    root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'remote-task-docs-')),
    );
    outside = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'remote-task-outside-')),
    );
    await fs.mkdir(path.join(root, '.ptah', 'specs', folder), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(root, '.ptah', 'specs', folder, 'task.md'),
      '# Task',
    );
    await fs.writeFile(path.join(outside, 'notes.txt'), 'outside');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });

  it('passes a folder of ordinary documents', async () => {
    expect(await remoteTaskFolderDocumentsReadable(root, folder, [root])).toBe(
      true,
    );
  });

  it('passes a folder that does not exist', async () => {
    expect(
      await remoteTaskFolderDocumentsReadable(root, 'TASK_2026_404', [root]),
    ).toBe(true);
  });

  it.each(['context.md', 'CONTEXT.MD', 'Context.Md'])(
    'judges the document %s whatever the case of its extension',
    async (name) => {
      await fs.symlink(
        path.join(outside, 'notes.txt'),
        path.join(root, '.ptah', 'specs', folder, name),
      );
      expect(
        await remoteTaskFolderDocumentsReadable(root, folder, [root]),
      ).toBe(false);
    },
  );

  it('ignores files that are not Markdown documents', async () => {
    await fs.symlink(
      path.join(outside, 'notes.txt'),
      path.join(root, '.ptah', 'specs', folder, 'notes.txt'),
    );
    expect(await remoteTaskFolderDocumentsReadable(root, folder, [root])).toBe(
      true,
    );
  });
});
