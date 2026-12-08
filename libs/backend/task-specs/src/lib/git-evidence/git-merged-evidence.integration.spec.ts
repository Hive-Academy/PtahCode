/**
 * Real-git integration (TASK_2026_2412 0b.7, 0b.8, 0d.2): throwaway repositories
 * under the OS temp dir only.
 */
import 'reflect-metadata';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Logger } from '@ptah-extension/vscode-core';
import { GitMergedEvidenceService } from './git-merged-evidence.service';
import type { GitEvidenceSnapshot } from './git-evidence-classifier';

jest.setTimeout(60_000);

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
      GIT_AUTHOR_DATE: '2026-12-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z',
    },
  });
}

function commit(cwd: string, file: string, message: string): void {
  fs.writeFileSync(path.join(cwd, file), `${message}\n`, { flag: 'a' });
  git(cwd, '-c', 'core.autocrlf=false', 'add', file);
  git(cwd, '-c', 'core.autocrlf=false', 'commit', '-q', '-m', message);
}

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as Logger;

function canonical(snapshot: GitEvidenceSnapshot): unknown {
  return [...snapshot.byTask.entries()].sort(([a], [b]) => a.localeCompare(b));
}

describe('GitMergedEvidenceService (temp git repositories)', () => {
  let tmp: string;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-git-evidence-'));
    const seed = path.join(tmp, 'seed');
    fs.mkdirSync(seed);
    git(seed, 'init', '-q', '-b', 'main');
    commit(seed, 'a.txt', 'feat(x): TASK_2026_0001 first feature');
    commit(seed, 'a.txt', 'docs(task-specs): mark TASK_2026_0002 in review');
    commit(seed, 'b.txt', 'fix(y): follow-up\n\nRefs TASK_2026_0003_9efb');
    commit(seed, 'b.txt', 'feat: TASK_2026_2412_64AC mixed case');
    commit(seed, 'c.txt', 'chore: unrelated work');
    git(tmp, 'clone', '-q', seed, 'clone-a');
    git(tmp, 'clone', '-q', seed, 'clone-b');
  });

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('two clones at the same commit compute the same merged set (0d.2)', async () => {
    const a = await new GitMergedEvidenceService(logger).read(path.join(tmp, 'clone-a'));
    const b = await new GitMergedEvidenceService(logger).read(path.join(tmp, 'clone-b'));
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.snapshot.base).toBe('origin/main');
    expect(a.snapshot.baseSha).toBe(b.snapshot.baseSha);
    expect(canonical(a.snapshot)).toEqual(canonical(b.snapshot));
  });

  it('classifies the fixture history reproducibly (0b.8)', async () => {
    const result = await new GitMergedEvidenceService(logger).read(path.join(tmp, 'clone-a'));
    if (!result.ok) throw new Error(result.error.message);
    const verdicts = Object.fromEntries(
      [...result.snapshot.byTask.entries()].map(([id, e]) => [id, `${e.verdict}/${e.strength}`]),
    );
    expect(verdicts).toEqual({
      TASK_2026_0001: 'merged/strong',
      TASK_2026_0002: 'indeterminate/null',
      TASK_2026_0003_9EFB: 'merged/weak',
      TASK_2026_2412_64AC: 'merged/strong',
    });
    expect(result.snapshot.commitsRead).toBe(4);
  });

  it('leaves git status and the working tree unchanged (0b.7)', async () => {
    const root = path.join(tmp, 'clone-a');
    fs.writeFileSync(path.join(root, 'untracked.txt'), 'x');
    const before = git(root, 'status', '--porcelain=v1', '--untracked-files=all');
    const head = git(root, 'rev-parse', 'HEAD');
    await new GitMergedEvidenceService(logger).read(root);
    expect(git(root, 'status', '--porcelain=v1', '--untracked-files=all')).toBe(before);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('returns NOT_A_REPOSITORY for a plain directory (0b.6)', async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-git-evidence-plain-'));
    try {
      const result = await new GitMergedEvidenceService(logger).read(plain);
      expect(result).toEqual({ ok: false, error: expect.objectContaining({ code: 'NOT_A_REPOSITORY' }) });
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });
});
