import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { checkPhysicalWriteTarget } from './limited-child-path-args';

describe('checkPhysicalWriteTarget', () => {
  let base: string;
  let root: string;
  let outsideDir: string;

  beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'write-target-')));
    root = path.join(base, 'worktree');
    outsideDir = path.join(base, 'elsewhere');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(outsideDir);
    fs.writeFileSync(path.join(outsideDir, 'file.txt'), 'x');
    fs.symlinkSync(outsideDir, path.join(root, 'linked-dir'));
    fs.symlinkSync(path.join(outsideDir, 'file.txt'), path.join(root, 'linked-file'));
  });

  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

  it('accepts a new and an existing file inside the root', () => {
    expect(checkPhysicalWriteTarget(root, path.join(root, 'src', 'new.ts'))).toEqual({ inside: true });
    fs.writeFileSync(path.join(root, 'src', 'old.ts'), 'x');
    expect(checkPhysicalWriteTarget(root, path.join(root, 'src', 'old.ts'))).toEqual({ inside: true });
  });

  it('refuses a target below a link that points outside the root', () => {
    expect(checkPhysicalWriteTarget(root, path.join(root, 'linked-dir', 'new.ts')).inside).toBe(false);
  });

  it('refuses a link to a file outside the root', () => {
    expect(checkPhysicalWriteTarget(root, path.join(root, 'linked-file')).inside).toBe(false);
  });

  it('refuses the root itself and a path that leaves the root', () => {
    expect(checkPhysicalWriteTarget(root, root).inside).toBe(false);
    expect(checkPhysicalWriteTarget(root, path.join(root, '..', 'elsewhere', 'file.txt')).inside).toBe(false);
  });

  it('keeps the lexical result for a root that does not exist', () => {
    expect(checkPhysicalWriteTarget('/no/such/root', '/no/such/root/a.ts')).toEqual({ inside: true });
    expect(checkPhysicalWriteTarget('/no/such/root', '/no/other/a.ts').inside).toBe(false);
  });
});
