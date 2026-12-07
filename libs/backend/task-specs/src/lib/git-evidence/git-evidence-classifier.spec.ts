import {
  classifyEvidence,
  evidenceForTask,
  isStatusSyncSubject,
  parseEvidenceLog,
  strongEvidence,
  taskTokens,
  type RawEvidenceCommit,
} from './git-evidence-classifier';

function commit(partial: Partial<RawEvidenceCommit> & { subject: string }): RawEvidenceCommit {
  return { shortSha: 'abc1234', date: '2026-12-01', parents: ['p1'], body: '', ...partial };
}

function record(sha: string, date: string, parents: string, subject: string, body: string): string {
  return `\x1e${sha}\x1f${date}\x1f${parents}\x1f${subject}\x1f${body}\n`;
}

describe('parseEvidenceLog', () => {
  it('splits records and fields, keeping a multi-line body', () => {
    const out = record('aaa1111', '2026-12-02', 'p1 p2', 'Merge pull request #12 from x/y', 'feat: TASK_2026_1\n\nmore')
      + record('bbb2222', '2026-12-01', 'p0', 'fix(core): TASK_2026_2 thing', '');
    const parsed = parseEvidenceLog(out);
    expect(parsed).toEqual([
      { shortSha: 'aaa1111', date: '2026-12-02', parents: ['p1', 'p2'], subject: 'Merge pull request #12 from x/y', body: 'feat: TASK_2026_1\n\nmore' },
      { shortSha: 'bbb2222', date: '2026-12-01', parents: ['p0'], subject: 'fix(core): TASK_2026_2 thing', body: '' },
    ]);
  });

  it('returns nothing for empty output', () => {
    expect(parseEvidenceLog('')).toEqual([]);
  });
});

describe('taskTokens (0b.2 right boundary)', () => {
  it('takes whole tokens only, upper-cased', () => {
    const tokens = taskTokens('fix: TASK_2026_1161_9efb and task_2026_7');
    expect([...tokens.keys()]).toEqual(['TASK_2026_1161_9EFB', 'TASK_2026_7']);
    expect(tokens.has('TASK_2026_1161')).toBe(false);
  });

  it('rejects a prefix of a longer word token and keeps ids before punctuation', () => {
    expect([...taskTokens('feat: TASK_2026_2412__draft and TASK_2026_9x').keys()]).toEqual([
      'TASK_2026_9X',
    ]);
    expect([...taskTokens('(TASK_2026_1), TASK_2026_2. TASK_2026_3-wip TASK_2026_4\n').keys()]).toEqual([
      'TASK_2026_1', 'TASK_2026_2', 'TASK_2026_3', 'TASK_2026_4',
    ]);
  });
});

describe('isStatusSyncSubject (research-stale-audit §2.1)', () => {
  it.each([
    ['docs(task-specs): close TASK_1', true],
    ['chore(task-specs): mark five tasks done', true],
    ['DOCS(Task-Specs): x', true],
    ['docs: add TASK_1 notes', true],
    ['docs: record decision', true],
    ['docs: set TASK_1 status', true],
    ['chore: mark TASK_1 in review', true],
    ['docs(x): sets TASK_1 in_review', true],
    ['fix: marked TASK_1 in-review', true],
    ['feat(chat): TASK_1 new thing', false],
    ['docs: explain TASK_1', false],
    ['fix(review): TASK_1 review fixes', false],
  ])('%s → %s', (subject, expected) => {
    expect(isStatusSyncSubject(subject)).toBe(expected);
  });
});

describe('classifyEvidence', () => {
  it('a subject citation by an implementation commit is strong merged', () => {
    const byTask = classifyEvidence([commit({ subject: 'feat(x): TASK_2026_1 build' })]);
    expect(evidenceForTask(byTask, 'TASK_2026_1')).toMatchObject({
      verdict: 'merged', strength: 'strong', mergedBy: { shortSha: 'abc1234', kind: 'implementation' },
    });
  });

  it('body-only implementation citation is weak merged', () => {
    const byTask = classifyEvidence([commit({ subject: 'feat(x): build', body: 'Refs TASK_2026_1' })]);
    expect(evidenceForTask(byTask, 'TASK_2026_1')).toMatchObject({ verdict: 'merged', strength: 'weak' });
    expect(strongEvidence(byTask).size).toBe(0);
  });

  it('status-sync-only citations are indeterminate with no strength', () => {
    const byTask = classifyEvidence([
      commit({ subject: 'docs(task-specs): mark TASK_2026_1 done' }),
      commit({ subject: 'chore: set TASK_2026_1 in review', shortSha: 'def5678' }),
    ]);
    expect(evidenceForTask(byTask, 'TASK_2026_1')).toMatchObject({
      verdict: 'indeterminate', strength: null, mergedBy: null,
    });
    expect(evidenceForTask(byTask, 'TASK_2026_1')?.commits).toHaveLength(2);
  });

  it('a merge-PR title citing the id is strong and records the PR number', () => {
    const byTask = classifyEvidence([commit({
      subject: 'Merge pull request #1694 from org/feat/x',
      parents: ['a', 'b'],
      body: 'feat(x): ship TASK_2026_9\n\ndetails',
    })]);
    expect(evidenceForTask(byTask, 'TASK_2026_9')).toMatchObject({
      verdict: 'merged', strength: 'strong',
      mergedBy: { prNumber: 1694, subject: 'feat(x): ship TASK_2026_9' },
    });
  });

  it('a merged status-sync PR stays status-sync (classified by its title)', () => {
    const byTask = classifyEvidence([commit({
      subject: 'Merge pull request #5 from org/chore/x',
      parents: ['a', 'b'],
      body: 'chore(task-specs): mark TASK_2026_9 done',
    })]);
    expect(evidenceForTask(byTask, 'TASK_2026_9')?.verdict).toBe('indeterminate');
  });

  it('a single-parent "Merge pull request" subject is not a merge commit', () => {
    const byTask = classifyEvidence([commit({ subject: 'Merge pull request #5 from x', body: 'TASK_2026_9' })]);
    expect(evidenceForTask(byTask, 'TASK_2026_9')).toMatchObject({ strength: 'weak', mergedBy: { prNumber: null } });
  });

  it('does not match a shorter id against a longer token (0b.2)', () => {
    const byTask = classifyEvidence([commit({ subject: 'feat: TASK_2026_1161_9efb' })]);
    expect(evidenceForTask(byTask, 'TASK_2026_1161')).toBeUndefined();
    expect(evidenceForTask(byTask, 'TASK_2026_1161_9efb')?.verdict).toBe('merged');
  });

  it('F7: mixed-case token matches the lower-case folder id only exactly', () => {
    const byTask = classifyEvidence([commit({ subject: 'feat: TASK_2026_2412_64AC done right' })]);
    expect(evidenceForTask(byTask, 'TASK_2026_2412_64ac')?.taskId).toBe('TASK_2026_2412_64AC');
    expect(evidenceForTask(byTask, 'TASK_2026_2412_64ab')).toBeUndefined();
  });

  it('keeps the newest strong commit as mergedBy even past the commit cap', () => {
    const commits = [
      ...Array.from({ length: 6 }, (_, i) => commit({ shortSha: `w${i}`, subject: 'fix: x', body: 'TASK_2026_3' })),
      commit({ shortSha: 'strong1', subject: 'feat: TASK_2026_3' }),
    ];
    const evidence = evidenceForTask(classifyEvidence(commits), 'TASK_2026_3');
    expect(evidence?.commits).toHaveLength(5);
    expect(evidence).toMatchObject({ strength: 'strong', mergedBy: { shortSha: 'strong1' } });
  });
});
