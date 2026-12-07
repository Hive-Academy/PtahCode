import type { TaskStatus } from '@ptah-extension/shared';
import type { GitTaskEvidence } from './git-evidence/git-evidence-classifier';
import {
  effectiveTaskStatus,
  mergeKnowledgeOf,
  mergedEvidenceField,
  type MergeKnowledge,
} from './task-status-overlay';

const STATUSES: readonly TaskStatus[] = ['backlog', 'blocked', 'in_progress', 'in_review', 'done', 'cancelled'];

const EXPECTED: Record<MergeKnowledge, Record<TaskStatus, TaskStatus>> = {
  none: { backlog: 'backlog', blocked: 'blocked', in_progress: 'in_progress', in_review: 'in_review', done: 'done', cancelled: 'cancelled' },
  'close-out': { backlog: 'backlog', blocked: 'blocked', in_progress: 'done', in_review: 'done', done: 'done', cancelled: 'cancelled' },
  git: { backlog: 'done', blocked: 'done', in_progress: 'done', in_review: 'done', done: 'done', cancelled: 'cancelled' },
};

describe('effectiveTaskStatus (every status x 3 sources)', () => {
  const table = (['none', 'close-out', 'git'] as const).flatMap((merge) =>
    STATUSES.map((status) => [status, merge, EXPECTED[merge][status]] as const));
  it.each(table)('%s with %s yields %s', (carrier, merge, expected) => {
    expect(effectiveTaskStatus(carrier, merge)).toBe(expected);
  });
});

function evidence(partial: Partial<GitTaskEvidence>): GitTaskEvidence {
  const commit = { shortSha: 'abc1234', date: '2026-12-01', subject: 'feat: TASK_2026_1', prNumber: 7, kind: 'implementation' as const };
  return { taskId: 'TASK_2026_1', verdict: 'merged', strength: 'strong', commits: [commit], mergedBy: commit, ...partial };
}

describe('mergeKnowledgeOf', () => {
  it('prefers the close-out store over git evidence', () => {
    const git = new Map([['TASK_2026_1', evidence({})]]);
    expect(mergeKnowledgeOf(new Set(['TASK_2026_1']), git, 'TASK_2026_1')).toBe('close-out');
  });

  it('uses strong git evidence, case-insensitively', () => {
    const git = new Map([['TASK_2026_1_AB', evidence({})]]);
    expect(mergeKnowledgeOf(new Set(), git, 'TASK_2026_1_ab')).toBe('git');
  });

  it.each([
    ['weak', evidence({ strength: 'weak' })],
    ['indeterminate', evidence({ verdict: 'indeterminate', strength: null })],
  ])('never treats %s evidence as merged (0d.4)', (_label, entry) => {
    expect(mergeKnowledgeOf(new Set(), new Map([['TASK_2026_1', entry]]), 'TASK_2026_1')).toBe('none');
  });

  it('degrades to the store set when no git evidence is available (0d.8)', () => {
    expect(mergeKnowledgeOf(new Set(), undefined, 'TASK_2026_1')).toBe('none');
  });
});

describe('mergedEvidenceField', () => {
  const git = new Map([['TASK_2026_1', evidence({})]]);

  it('is set only when git evidence changed the status', () => {
    expect(mergedEvidenceField('in_review', 'git', git, 'TASK_2026_1')).toEqual({
      sha: 'abc1234', date: '2026-12-01', subject: 'feat: TASK_2026_1', prNumber: 7,
    });
    expect(mergedEvidenceField('done', 'git', git, 'TASK_2026_1')).toBeUndefined();
    expect(mergedEvidenceField('in_review', 'close-out', git, 'TASK_2026_1')).toBeUndefined();
  });
});
