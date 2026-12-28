import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { taskCarrierError } from './task-carrier';

describe('taskCarrierError', () => {
  let base: string;
  let root: string;
  let a: string;
  let b: string;
  const valid = '---\ntitle: Example\nstatus: backlog\n---\n';

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'task-carrier-'));
    root = join(base, 'workspace');
    a = join(root, 'A');
    b = join(root, 'B');
    await mkdir(b, { recursive: true });
    await writeFile(join(b, 'task.md'), valid);
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('accepts a direct carrier and suggests creation for an absent folder', async () => {
    await expect(taskCarrierError(root, b, 'B')).resolves.toBeUndefined();
    await expect(taskCarrierError(root, a, 'A')).resolves.toContain('ptah_task_create');
  });

  it('suggests creation when the folder exists without task.md', async () => {
    await mkdir(a);
    await expect(taskCarrierError(root, a, 'A')).resolves.toContain('ptah_task_create');
  });

  it('requires repair for a broken folder link', async () => {
    await symlink(join(root, 'missing'), a, 'junction');
    const error = await taskCarrierError(root, a, 'A');
    expect(error).toContain('repair');
    expect(error).not.toContain('ptah_task_create');
  });

  it('rejects a directory alias for a sibling task', async () => {
    await symlink(b, a, 'junction');
    await expect(taskCarrierError(root, a, 'A')).resolves.toContain('repair');
  });

  it('rejects a carrier borrowed from a sibling task', async () => {
    await mkdir(a);
    await symlink('../B/task.md', join(a, 'task.md'), 'file');
    await expect(taskCarrierError(root, a)).resolves.toContain('repair');
  });

  it('rejects a same-name directory outside the workspace', async () => {
    const outside = join(base, 'A');
    await mkdir(outside);
    await writeFile(join(outside, 'task.md'), valid);
    await symlink(outside, a, 'junction');
    await expect(taskCarrierError(root, a, 'A')).resolves.toContain('repair');
  });
});
