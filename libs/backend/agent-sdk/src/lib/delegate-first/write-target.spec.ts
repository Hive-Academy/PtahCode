import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  countFileLines,
  normalizeGitBashPath,
  resolveWriteTarget,
} from './write-target';

describe('resolveWriteTarget and countFileLines', () => {
  let rootTmp: string;
  let mainRepo: string;
  let linkedWorktree: string;
  let otherRepo: string;
  let plainFolder: string;

  beforeAll(async () => {
    rootTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-write-target-'));
    mainRepo = path.join(rootTmp, 'main-repo');
    linkedWorktree = path.join(rootTmp, 'linked-worktree');
    otherRepo = path.join(rootTmp, 'other-repo');
    plainFolder = path.join(rootTmp, 'plain-folder');

    // Main git repo layout
    const mainGitDir = path.join(mainRepo, '.git');
    const wtMetaDir = path.join(mainGitDir, 'worktrees', 'wt1');
    await fs.mkdir(wtMetaDir, { recursive: true });
    await fs.mkdir(path.join(mainRepo, '.ptah', 'specs', 'TASK_1'), {
      recursive: true,
    });
    await fs.mkdir(path.join(mainRepo, '.ptah', 'tmp'), { recursive: true });
    await fs.mkdir(path.join(mainRepo, 'src'), { recursive: true });

    // Linked worktree layout with .git file + commondir
    await fs.mkdir(path.join(linkedWorktree, '.ptah', 'specs', 'TASK_1'), {
      recursive: true,
    });
    await fs.mkdir(path.join(linkedWorktree, '.ptah', 'tmp'), {
      recursive: true,
    });
    await fs.mkdir(path.join(linkedWorktree, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(linkedWorktree, '.git'),
      `gitdir: ${wtMetaDir}\n`,
      'utf8',
    );
    await fs.writeFile(path.join(wtMetaDir, 'commondir'), '../..\n', 'utf8');

    // Separate repository
    await fs.mkdir(path.join(otherRepo, '.git'), { recursive: true });
    await fs.mkdir(path.join(otherRepo, 'src'), { recursive: true });

    // Plain folder without .git (containing a nested repository `nested-repo`)
    await fs.mkdir(path.join(plainFolder, '.ptah', 'specs', 'T'), {
      recursive: true,
    });
    await fs.mkdir(path.join(plainFolder, '.ptah', 'tmp'), { recursive: true });
    await fs.mkdir(path.join(plainFolder, 'src'), { recursive: true });
    await fs.mkdir(path.join(plainFolder, 'nested-repo', '.git'), {
      recursive: true,
    });
    await fs.mkdir(
      path.join(plainFolder, 'nested-repo', '.ptah', 'specs', 'T'),
      { recursive: true },
    );
  });

  afterAll(async () => {
    await fs.rm(rootTmp, { recursive: true, force: true });
  });

  it('exempts .ptah/specs/**, .ptah/tmp/** and HANDOFF.md, and counts normal repo files', async () => {
    const specsRes = await resolveWriteTarget(
      '.ptah/specs/TASK_1/new-subdir/notes.md',
      mainRepo,
      mainRepo,
    );
    expect(specsRes.exemption).toBe('task-docs');

    const tmpRes = await resolveWriteTarget(
      '.ptah/tmp/nested/output.log',
      mainRepo,
      mainRepo,
    );
    expect(tmpRes.exemption).toBe('scratch');

    const handoffRes = await resolveWriteTarget(
      'docs/HANDOFF.md',
      mainRepo,
      mainRepo,
    );
    expect(handoffRes.exemption).toBe('handoff');

    const normalRes = await resolveWriteTarget(
      'src/new-file.ts',
      mainRepo,
      mainRepo,
    );
    expect(normalRes.exemption).toBeNull();
  });

  it('exempts .ptah/tmp/ and .ptah/specs/ directories themselves and counts repository roots', async () => {
    expect(
      (await resolveWriteTarget('.ptah/tmp/', mainRepo, mainRepo)).exemption,
    ).toBe('scratch');
    expect(
      (await resolveWriteTarget('.ptah/specs/', mainRepo, mainRepo)).exemption,
    ).toBe('task-docs');
    expect(
      (await resolveWriteTarget('.', mainRepo, mainRepo)).exemption,
    ).toBeNull();
    expect(
      (await resolveWriteTarget('.', linkedWorktree, mainRepo)).exemption,
    ).toBeNull();
    expect(
      (await resolveWriteTarget('.', plainFolder, plainFolder)).exemption,
    ).toBeNull();
  });

  it('does not exempt .. traversal or a symlink escaping .ptah/tmp', async () => {
    const traversal = await resolveWriteTarget(
      '.ptah/tmp/../../src/escape.ts',
      mainRepo,
      mainRepo,
    );
    expect(traversal.exemption).toBeNull();

    const realTarget = path.join(mainRepo, 'src', 'real-target.ts');
    await fs.writeFile(realTarget, 'export const a = 1;\n', 'utf8');
    const linkInTmp = path.join(mainRepo, '.ptah', 'tmp', 'escape-link.ts');
    await fs.symlink(realTarget, linkInTmp);

    const symRes = await resolveWriteTarget(
      '.ptah/tmp/escape-link.ts',
      mainRepo,
      mainRepo,
    );
    expect(symRes.exemption).toBeNull();
    expect(symRes.path).toBe(await fs.realpath(realTarget));

    // Dangling symlink inside .ptah/tmp pointing to a new file in src/ must also not be exempt.
    const danglingTarget = path.join(mainRepo, 'src', 'future-file.ts');
    const danglingLink = path.join(
      mainRepo,
      '.ptah',
      'tmp',
      'dangling-link.ts',
    );
    await fs.symlink(danglingTarget, danglingLink);

    const danglingRes = await resolveWriteTarget(
      '.ptah/tmp/dangling-link.ts',
      mainRepo,
      mainRepo,
    );
    expect(danglingRes.exemption).toBeNull();
  });

  it('treats a linked worktree as the same repository and exempts its own .ptah/specs', async () => {
    const wtCode = await resolveWriteTarget(
      path.join(linkedWorktree, 'src', 'feature.ts'),
      mainRepo,
      mainRepo,
    );
    expect(wtCode.exemption).toBeNull();

    const wtSpecs = await resolveWriteTarget(
      path.join(linkedWorktree, '.ptah', 'specs', 'TASK_1', 'plan.md'),
      mainRepo,
      mainRepo,
    );
    expect(wtSpecs.exemption).toBe('task-docs');
  });

  it('exempts another repository and outside paths as outside-repository', async () => {
    const otherRes = await resolveWriteTarget(
      path.join(otherRepo, 'src', 'index.ts'),
      mainRepo,
      mainRepo,
    );
    expect(otherRes.exemption).toBe('outside-repository');

    const outsideRes = await resolveWriteTarget(
      path.join(rootTmp, 'outside.txt'),
      mainRepo,
      mainRepo,
    );
    expect(outsideRes.exemption).toBe('outside-repository');
  });

  it('uses sessionRoot when the folder has no .git, and uses target git root for nested repos', async () => {
    const inside = await resolveWriteTarget(
      'src/app.ts',
      plainFolder,
      plainFolder,
    );
    expect(inside.exemption).toBeNull();

    const specs = await resolveWriteTarget(
      '.ptah/specs/T/doc.md',
      plainFolder,
      plainFolder,
    );
    expect(specs.exemption).toBe('task-docs');

    const nestedSpecs = await resolveWriteTarget(
      'nested-repo/.ptah/specs/T/x.md',
      plainFolder,
      plainFolder,
    );
    expect(nestedSpecs.exemption).toBe('task-docs');

    const nestedSrc = await resolveWriteTarget(
      'nested-repo/src/x.ts',
      plainFolder,
      plainFolder,
    );
    expect(nestedSrc.exemption).toBeNull();

    const outside = await resolveWriteTarget(
      '../outside.ts',
      plainFolder,
      plainFolder,
    );
    expect(outside.exemption).toBe('outside-repository');
  });

  it('marks a file with both conflict markers as conflict, and one marker as non-exempt', async () => {
    const bothFile = path.join(mainRepo, 'src', 'conflict-both.ts');
    await fs.writeFile(
      bothFile,
      'const a = 1;\n<<<<<<< HEAD\nconst b = 2;\n=======\nconst b = 3;\n>>>>>>> feature\n',
      'utf8',
    );
    expect(
      (await resolveWriteTarget(bothFile, mainRepo, mainRepo)).exemption,
    ).toBe('conflict');

    const onlyStartFile = path.join(mainRepo, 'src', 'conflict-start.ts');
    await fs.writeFile(onlyStartFile, '<<<<<<< HEAD\nconst b = 2;\n', 'utf8');
    expect(
      (await resolveWriteTarget(onlyStartFile, mainRepo, mainRepo)).exemption,
    ).toBeNull();

    const onlyEndFile = path.join(mainRepo, 'src', 'conflict-end.ts');
    await fs.writeFile(onlyEndFile, 'const b = 3;\n>>>>>>> feature\n', 'utf8');
    expect(
      (await resolveWriteTarget(onlyEndFile, mainRepo, mainRepo)).exemption,
    ).toBeNull();

    const emptyFile = path.join(mainRepo, 'src', 'empty.ts');
    await fs.writeFile(emptyFile, '', 'utf8');
    expect(
      (await resolveWriteTarget(emptyFile, mainRepo, mainRepo)).exemption,
    ).toBeNull();

    const bigConflictFile = path.join(mainRepo, 'src', 'big-conflict.ts');
    const pad = 'a'.repeat(2 * 1024 * 1024);
    await fs.writeFile(
      bigConflictFile,
      `<<<<<<< ours\n${pad}\n>>>>>>> theirs\n`,
      'utf8',
    );
    expect(
      (await resolveWriteTarget(bigConflictFile, mainRepo, mainRepo)).exemption,
    ).toBeNull();
  });

  it('normalizes Git Bash drive paths only on win32', () => {
    expect(normalizeGitBashPath('/c/repo/libs/a.ts', 'win32')).toBe(
      'c:/repo/libs/a.ts',
    );
    expect(normalizeGitBashPath('/D/work/file.ts', 'win32')).toBe(
      'D:/work/file.ts',
    );
    expect(normalizeGitBashPath('/c', 'win32')).toBe('c:/');
    expect(normalizeGitBashPath('/tmp/file.ts', 'win32')).toBe('/tmp/file.ts');
    expect(
      path.win32.resolve(
        'C:\\repo',
        normalizeGitBashPath('/c/repo/libs/a.ts', 'win32'),
      ),
    ).toBe('c:\\repo\\libs\\a.ts');
    expect(normalizeGitBashPath('/c/repo/libs/a.ts', 'linux')).toBe(
      '/c/repo/libs/a.ts',
    );
  });

  describe('countFileLines', () => {
    it('counts lines accurately and returns null for missing or > 1 MB files', async () => {
      const emptyFile = path.join(rootTmp, 'empty.txt');
      await fs.writeFile(emptyFile, '', 'utf8');
      expect(await countFileLines(emptyFile)).toBe(0);

      const threeLinesTrailing = path.join(rootTmp, 'three-trailing.txt');
      await fs.writeFile(threeLinesTrailing, 'a\nb\nc\n', 'utf8');
      expect(await countFileLines(threeLinesTrailing)).toBe(3);

      const threeLinesNoTrailing = path.join(rootTmp, 'three-no-trailing.txt');
      await fs.writeFile(threeLinesNoTrailing, 'a\nb\nc', 'utf8');
      expect(await countFileLines(threeLinesNoTrailing)).toBe(3);

      const overLimitFile = path.join(rootTmp, 'huge.txt');
      await fs.writeFile(overLimitFile, Buffer.alloc(1024 * 1024 + 1, 65));
      expect(await countFileLines(overLimitFile)).toBeNull();

      expect(
        await countFileLines(path.join(rootTmp, 'does-not-exist.txt')),
      ).toBeNull();
      expect(await countFileLines(rootTmp)).toBeNull();
    });
  });
});
