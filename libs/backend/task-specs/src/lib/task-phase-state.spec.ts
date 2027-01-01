import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTaskPhaseReading, readTaskPhaseState } from './task-phase-state';

jest.mock('node:fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, readFile: jest.fn(actual.readFile) };
});

const TASK_ID = 'TASK_2026_001_abcd';
const HEADER = '| Phase | PR | State | Batches |\n|---|---|---|---|\n';

describe('readTaskPhaseState', () => {
  let root: string;
  let folder: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'task-phase-state-'));
    folder = join(root, '.ptah', 'specs', TASK_ID);
    await mkdir(folder, { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const write = (text: string | Buffer) =>
    writeFile(join(folder, 'context.md'), text);

  it('is none when context.md or the task folder is absent', async () => {
    await expect(readTaskPhaseState(root, TASK_ID)).resolves.toBe('none');
    await expect(readTaskPhaseState(root, 'TASK_2026_002')).resolves.toBe(
      'none',
    );
  });

  it.each([
    ['none', '# Context\n\nNo table.\n'],
    ['closed', `${HEADER}| PR 1 | #1 | merged | 1 |\n`],
    [
      'open',
      `${HEADER}| PR 1 | #1 | merged | 1 |\n| PR 2 | - | planned | 2 |\n`,
    ],
    ['unreadable', `${HEADER}| PR 1 | merged |\n`],
  ])('is %s for the matching text', async (state, text) => {
    await write(text);
    await expect(readTaskPhaseState(root, TASK_ID)).resolves.toBe(state);
  });

  it('reports a phase list with no PR column as unprotected', async () => {
    await expect(readTaskPhaseReading(root, TASK_ID)).resolves.toEqual({
      state: 'none',
      unprotected: false,
    });
    await write(
      '| Phase | Content | State |\n|---|---|---|\n| a | b | open |\n',
    );
    await expect(readTaskPhaseReading(root, TASK_ID)).resolves.toEqual({
      state: 'none',
      unprotected: true,
    });
    await expect(readTaskPhaseReading(root, '..')).resolves.toEqual({
      state: 'unreadable',
      unprotected: false,
    });
  });

  it('is unreadable when context.md is a directory', async () => {
    await mkdir(join(folder, 'context.md'));
    await expect(readTaskPhaseState(root, TASK_ID)).resolves.toBe('unreadable');
  });

  it('is unreadable when context.md is over 1 MiB', async () => {
    await write('a'.repeat(1024 * 1024 + 1));
    await expect(readTaskPhaseState(root, TASK_ID)).resolves.toBe('unreadable');
  });

  it('is unreadable when context.md is not UTF-8 text', async () => {
    await write(Buffer.from([0xff, 0xfe, 0x7c, 0x00]));
    await expect(readTaskPhaseState(root, TASK_ID)).resolves.toBe('unreadable');
  });

  const posixIt = process.platform === 'win32' ? it.skip : it;
  posixIt('is unreadable when context.md is a symlink', async () => {
    await writeFile(join(root, 'elsewhere.md'), 'No table.\n');
    await symlink(join(root, 'elsewhere.md'), join(folder, 'context.md'));
    await expect(readTaskPhaseState(root, TASK_ID)).resolves.toBe('unreadable');
  });

  it.each(['../outside', '..', 'a/b', 'a\\b', ''])(
    'is unreadable for the id %j, which is not one path segment',
    async (id) => {
      await expect(readTaskPhaseState(root, id)).resolves.toBe('unreadable');
    },
  );

  it('is unreadable when the read fails', async () => {
    await write('No table.\n');
    jest
      .mocked(fsPromises.readFile)
      .mockRejectedValueOnce(
        Object.assign(new Error('denied'), { code: 'EACCES' }),
      );
    await expect(readTaskPhaseState(root, TASK_ID)).resolves.toBe('unreadable');
  });
});
