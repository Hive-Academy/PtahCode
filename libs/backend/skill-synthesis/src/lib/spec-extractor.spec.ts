import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  detectStatus,
  extractSpec,
  isDocumentReview,
  normalizeExecutor,
  parseReviewVerdict,
  parseVerdict,
  parseBatchVerdicts,
  retiredMark,
  taskVerdict,
  HARVEST_MARKER_FILE,
  type SpecReviewVerdict,
} from './spec-extractor';

const TASKS_MD = `# Development Tasks - TASK_2026_001

## Batch 1: Backend — COMPLETE

**Recommended Executor**: backend-developer
**Execution Mode**: sequential

### Task 1.1: Do the thing — COMPLETE

## Batch 2: Frontend — FAILED

**Recommended Executor**: frontend-developer | fallback

### Task 2.1: Build UI — FAILED
`;

/** Build a valid `task.md` frontmatter carrier for the given status. */
function taskMd(
  id: string,
  status: string,
  extra: readonly string[] = [],
): string {
  return `---
id: ${id}
status: ${status}
type: FEATURE
title: Example task ${id}
${extra.length ? `${extra.join('\n')}\n` : ''}created: 2026-07-14T10:00:00.000Z
updated: 2026-07-14T10:00:00.000Z
---

## Description

Example body for ${id}.
`;
}

describe('spec-extractor pure parsers', () => {
  it.each([
    ['**Verdict:** **FAIL**', 'reject'],
    ['**Verdict:** **PASS**', 'approve'],
    [
      '## Verdict\n\n**CHANGES_REQUIRED — 4/10.** Resolve the uncertain-outcome race...',
      'revise',
    ],
    [
      '## Score and Verdict\n\n8/10 — APPROVED after the fix in finding 1.',
      'approve',
    ],
    ['**Score: 6.5/10 — Verdict: REVISE**', 'revise'],
    ['**FAIL · 6/10**', 'reject'],
    ['**Verdict REVISE**', 'revise'],
    ['VERDICT: APPROVE WITH CHANGES', 'revise'],
    ['| Assessment          | APPROVED   |', 'approve'],
    ['## 6. Verdict\n\n**`APPROVED`** — 0 blocking', 'approve'],
    [
      'CHANGES REQUIRED. Score: 5/10. The repeated 12-second backfill sort...',
      'revise',
    ],
    ['Verdict: ✅ APPROVED', 'approve'],
    ['❌ REJECTED', 'reject'],
    ['Some tests passed.\nfail on origin/main. The M1 path has no test.', null],
    ['{"finalVerdict":"REQUEST CHANGES","runId":"run-1"}', 'revise'],
    ['{broken', null],
  ])('parses %j as %s', (content, expected) => {
    expect(parseVerdict(content)).toBe(expected);
  });

  it('ignores middle verdicts and fenced examples', () => {
    const middle = ['Verdict: REJECTED', ...Array<string>(40).fill('Body')];
    expect(
      parseVerdict([...Array<string>(40).fill('Intro'), ...middle].join('\n')),
    ).toBeNull();
    expect(
      parseVerdict('Verdict: APPROVED\n\n```markdown\nVerdict: REJECTED\n```'),
    ).toBe('approve');
  });

  it('ignores a verdict after a fence marker with an info string inside a fence', () => {
    expect(
      parseVerdict(
        [
          'Verdict: REJECT',
          '```markdown',
          '```text',
          'Verdict: APPROVED',
          '```',
        ].join('\n'),
      ),
    ).toBe('reject');
  });

  it('keeps provenance for an unresolved revision', () => {
    expect(
      parseReviewVerdict(
        'code-logic-review-P1-round2.md',
        '**Verdict REVISE**\nrunId: run-4\nsession_id: session-2\nbatch: 3\ntaskId: TASK_2026_001',
        'digest',
        0,
      ),
    ).toEqual(
      expect.objectContaining({
        verdict: null,
        runId: 'run-4',
        sessionId: 'session-2',
        batch: 3,
        taskId: 'TASK_2026_001',
      }),
    );
  });
  it('accepts only explicit terminal review verdicts', () => {
    expect(
      parseReviewVerdict(
        'judge-round-1.json',
        '{"verdict":"approved","run_id":"r1"}',
        'digest',
        0,
      ),
    ).toEqual(expect.objectContaining({ verdict: 'pass', runId: 'r1' }));
    expect(
      parseReviewVerdict(
        'judge-round-2.json',
        '{"pass":false,"taskId":"TASK_2026_001"}',
        'digest',
        0,
      ),
    ).toEqual(expect.objectContaining({ verdict: 'fail' }));
    expect(
      parseReviewVerdict('judge-round-1.json', '{broken', 'digest', 0),
    ).toBeNull();
    expect(
      parseReviewVerdict(
        'code-style-review.md',
        'Some tests passed.',
        'digest',
        0,
      ),
    ).toBeNull();
  });
  it('parses the repository review verdict formats', () => {
    const samples = [
      [
        'code-logic-review.md',
        '## Verdict\n\n- Recommendation: REVISE (Verdict: REVISE)\n- Confidence: MEDIUM-HIGH',
        null,
      ],
      [
        'code-style-review.md',
        '## Verdict\n\n- Recommendation: APPROVE\n- Confidence: HIGH',
        'pass',
      ],
      [
        'code-style-review.md',
        '## Verdict\n\n- **Recommendation**: NEEDS_REVISION\n- Confidence: HIGH',
        null,
      ],
      ['code-style-review.md', 'Verdict: REJECT', 'fail'],
      ['code-style-review.md', 'Verdict: REJECTED', 'fail'],
      ['code-style-review.md', 'Verdict: NEEDS REVISION', null],
      ['code-style-review.md', 'Verdict: NEEDS-REVISION', null],
      [
        'code-style-review.md',
        'Recommendation: APPROVE with minor changes',
        null,
      ],
      [
        'code-style-review.md',
        'Verdict: APPROVED\nStatus: draft notes',
        'pass',
      ],
      ['code-logic-review.md', '## Verdict\n\nAPPROVED\n', 'pass'],
      ['code-logic-review.md', 'Status: PASS', 'pass'],
      ['code-logic-review.md', '## Status\n\nREJECTED\n', 'fail'],
    ] as const;
    for (const [file, content, verdict] of samples) {
      expect(parseReviewVerdict(file, content, 'digest', 0)?.verdict).toBe(
        verdict,
      );
    }
  });
  it('parses bold verdict forms around the label, the value or both', () => {
    const samples = [
      ['Verdict: **APPROVED**', 'pass'],
      ['**Verdict:** REVISE', null],
      ['**Verdict: REVISE**', null],
      ['Verdict: **NEEDS_REVISION**', null],
      ['- **Verdict**: **PASS**', 'pass'],
      ['**Verdict:**APPROVED', 'pass'],
      ['## Verdict\n\n**REJECTED**\n', 'fail'],
    ] as const;
    for (const [content, verdict] of samples) {
      expect(
        parseReviewVerdict('code-logic-review.md', content, 'digest', 7),
      ).toEqual(expect.objectContaining({ verdict, modifiedAt: 7 }));
    }
    expect(
      parseReviewVerdict(
        'code-logic-review.md',
        '**Verdict:** pending',
        'digest',
        0,
      ),
    ).toBeNull();
  });
  it('classifies planning-document reviews apart from work reviews', () => {
    for (const file of [
      'implementation-plan-review.md',
      'plan-review.md',
      'architecture-review.md',
      'design-spec-review.md',
      'task-description-review.md',
      'implementation-plan-review-r2.md',
      'implementation-plan.addendum-prereqs-review.r1.md',
    ]) {
      expect(isDocumentReview(file)).toBe(true);
    }
    for (const file of [
      'code-logic-review.md',
      'code-logic-review-phase-a.md',
      'visual-review-home.md',
      'test-report.md',
      'judge-round-1.json',
      'code-style-review-planner.md',
      'code-style-review-architecture-compliance.md',
      'code-logic-review-plan-a.md',
    ]) {
      expect(isDocumentReview(file)).toBe(false);
    }
  });
  describe('taskVerdict', () => {
    it.each(['code-rereview.r2.md', 'code-rereview-2.md'])(
      'groups %s with the original review',
      (file) => {
        const original = parseReviewVerdict(
          'code-review.md',
          'Verdict: REJECTED',
          'first',
          2,
        );
        const revised = parseReviewVerdict(
          file,
          'Verdict: APPROVED',
          'second',
          1,
        );
        expect(taskVerdict([original!, revised!])).toBe('succeeded');
      },
    );
    const review = (
      file: string,
      verdict: SpecReviewVerdict['verdict'],
      modifiedAt: number,
    ): SpecReviewVerdict => ({
      file,
      digest: 'd',
      verdict,
      runId: null,
      sessionId: null,
      batch: null,
      taskId: null,
      modifiedAt,
    });
    it.each([
      'review-2.md',
      'review-round-2.md',
      'review-round2.md',
      'review-v2.md',
      'review-delta2.md',
      'review.b2b.md',
      'review.r2.md',
      'review-fixes.md',
      'review-re-review.md',
      'review-rereview.md',
    ])('uses %s as a later round', (file) => {
      expect(
        taskVerdict([review('review.md', 'fail', 99), review(file, 'pass', 1)]),
      ).toBe('succeeded');
    });
    it('uses final reviews over fix rounds and tribunal reviews', () => {
      expect(
        taskVerdict([
          review('judge-round-12.json', 'fail', 99),
          review('review-fixes.md', 'fail', 50),
          review('review-final.md', 'pass', 1),
        ]),
      ).toBe('succeeded');
      expect(
        taskVerdict([
          review('judge-round-1.json', 'fail', 99),
          review('judge-round-2.json', 'pass', 1),
        ]),
      ).toBe('succeeded');
    });
    it('honors a later rejection and preserves the legacy unsuffixed verdict', () => {
      expect(
        taskVerdict([
          review('review.md', 'pass', 99),
          review('review-r2.md', 'fail', 1),
        ]),
      ).toBe('failed');
      expect(taskVerdict([review('test-report.md', 'pass', 0)])).toBe(
        'succeeded',
      );
      expect(taskVerdict([review('test-report.md', null, 0)])).toBeNull();
    });
    it('fails a cancelled task regardless of reviews', () => {
      expect(taskVerdict({ taskStatus: 'cancelled', reviews: [] })).toBe(
        'failed',
      );
      expect(
        taskVerdict({
          taskStatus: 'cancelled',
          reviews: [review('code-logic-review.md', 'pass', 1)],
        }),
      ).toBe('failed');
    });
    it('uses the latest work review of a done task', () => {
      expect(
        taskVerdict({
          taskStatus: 'done',
          reviews: [review('code-logic-review.md', 'pass', 5)],
        }),
      ).toBe('succeeded');
      expect(
        taskVerdict({
          taskStatus: 'done',
          reviews: [review('code-logic-review.md', 'fail', 5)],
        }),
      ).toBe('failed');
      // Later round wins despite an older mtime.
      expect(
        taskVerdict({
          taskStatus: 'done',
          reviews: [
            review('code-logic-review.md', 'fail', 9),
            review('code-logic-review-2.md', 'pass', 1),
          ],
        }),
      ).toBe('succeeded');
      // APPROVED first, a later rejecting test report -> failed.
      expect(
        taskVerdict({
          taskStatus: 'done',
          reviews: [
            review('code-style-review.md', 'pass', 1),
            review('test-report.md', 'fail', 9),
          ],
        }),
      ).toBe('failed');
    });
    it('ignores document reviews and leaves a done task without a work review unreconciled', () => {
      expect(taskVerdict({ taskStatus: 'done', reviews: [] })).toBeNull();
      expect(
        taskVerdict({
          taskStatus: 'done',
          reviews: [review('implementation-plan-review.md', 'pass', 9)],
        }),
      ).toBeNull();
      expect(
        taskVerdict({
          taskStatus: 'done',
          reviews: [
            review('code-logic-review.md', 'fail', 1),
            review('implementation-plan-review.md', 'pass', 9),
          ],
        }),
      ).toBe('failed');
    });
    it('lets a work review with a document word in its suffix decide', () => {
      expect(
        taskVerdict({
          taskStatus: 'done',
          reviews: [
            review('code-style-review-architecture-compliance.md', 'pass', 1),
          ],
        }),
      ).toBe('succeeded');
      expect(
        taskVerdict({
          taskStatus: 'done',
          reviews: [
            review('code-logic-review.md', 'pass', 1),
            review('code-style-review-architecture-compliance.md', 'fail', 9),
          ],
        }),
      ).toBe('failed');
    });
    it('leaves ambiguous ties and unfinished tasks unreconciled', () => {
      expect(
        taskVerdict({
          taskStatus: 'done',
          reviews: [
            review('code-logic-review-2.md', 'pass', 4),
            review('code-logic-review-r2.md', null, 9),
          ],
        }),
      ).toBeNull();
      expect(
        taskVerdict({
          taskStatus: 'done',
          reviews: [
            review('code-logic-review.md', 'pass', 4),
            review('code-style-review.md', 'pass', 4),
          ],
        }),
      ).toBe('succeeded');
      for (const taskStatus of [
        'backlog',
        'in_progress',
        'in_review',
        'blocked',
      ] as const) {
        expect(
          taskVerdict({
            taskStatus,
            reviews: [review('code-logic-review.md', 'pass', 1)],
          }),
        ).toBeNull();
      }
    });
  });
  describe('retiredMark', () => {
    const carrier = (
      overrides: Partial<{
        labels: string[];
        archived: boolean;
        supersededBy: string | null;
      }> = {},
    ) => ({ labels: [], archived: false, ...overrides });

    it('marks a carrier with a non-empty superseded_by relation', () => {
      expect(retiredMark(carrier({ supersededBy: 'TASK_2026_2412' }))).toBe(
        true,
      );
    });

    it('ignores a blank or null superseded_by relation', () => {
      expect(retiredMark(carrier({ supersededBy: '   ' }))).toBe(false);
      expect(retiredMark(carrier({ supersededBy: null }))).toBe(false);
    });

    it('marks a carrier carrying the reserved archived label', () => {
      expect(retiredMark(carrier({ labels: ['archived'] }))).toBe(true);
    });

    it('matches the archived label case- and whitespace-insensitively (labelKey)', () => {
      expect(retiredMark(carrier({ labels: ['  Archived '] }))).toBe(true);
    });

    it('trusts a host-derived archived flag', () => {
      expect(retiredMark(carrier({ archived: true }))).toBe(true);
    });

    it('leaves a carrier without the mark un-retired', () => {
      expect(retiredMark(carrier({ labels: ['frontend', 'retirement'] }))).toBe(
        false,
      );
    });
  });

  describe('normalizeExecutor', () => {
    it('reduces a decorated executor to a single slug', () => {
      expect(normalizeExecutor('**backend-developer**')).toBe(
        'backend-developer',
      );
      expect(normalizeExecutor('[frontend-developer | fallback]')).toBe(
        'frontend-developer',
      );
      expect(normalizeExecutor('senior-tester, fallback')).toBe(
        'senior-tester',
      );
    });
  });

  describe('detectStatus', () => {
    it('classifies word-token statuses only (no emoji)', () => {
      expect(detectStatus('Batch 1: Backend — COMPLETE')).toBe('COMPLETE');
      expect(detectStatus('Batch 2: Frontend — FAILED')).toBe('FAILED');
      expect(detectStatus('Batch 3 — IN PROGRESS')).toBeNull();
      expect(detectStatus('Batch 4 — IMPLEMENTED')).toBeNull();
      expect(detectStatus('Batch 5 — PENDING')).toBeNull();
      expect(detectStatus('done but COMPLETE and FAILED')).toBe('FAILED');
    });
  });

  describe('parseBatchVerdicts', () => {
    it('returns one verdict per batch keyed on executor', () => {
      const verdicts = parseBatchVerdicts(TASKS_MD);
      expect(verdicts).toEqual([
        { slug: 'backend-developer', status: 'COMPLETE' },
        { slug: 'frontend-developer', status: 'FAILED' },
      ]);
    });

    it('skips batches without a resolvable executor', () => {
      const md = `## Batch 1: Orphan — COMPLETE\n\nno executor here\n`;
      expect(parseBatchVerdicts(md)).toEqual([]);
    });
  });
});

describe('extractSpec', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'spec-extract-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function makeSpec(name: string): Promise<string> {
    const specDir = join(dir, name);
    await mkdir(specDir, { recursive: true });
    return specDir;
  }

  it('keeps a final work review when judge rounds fill the artifact cap', async () => {
    const taskId = 'TASK_2026_001';
    const specDir = await makeSpec(taskId);
    await writeFile(join(specDir, 'task.md'), taskMd(taskId, 'done'));
    await writeFile(join(specDir, 'review.md'), 'Verdict: REJECTED');
    await Promise.all(
      Array.from({ length: 64 }, (_, index) =>
        writeFile(
          join(specDir, `judge-round-${index + 1}.json`),
          '{"verdict":"approved"}',
        ),
      ),
    );
    const spec = await extractSpec(specDir);
    expect(spec?.reviews).toHaveLength(64);
    expect(spec?.reviewOutcome).toBe('failed');
  });

  it('marks a spec completed via task.md status: done and parses batches', async () => {
    const specDir = await makeSpec('TASK_2026_001');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_001', 'done'),
      'utf8',
    );
    await writeFile(join(specDir, 'tasks.md'), TASKS_MD, 'utf8');
    await writeFile(
      join(specDir, 'code-logic-review.md'),
      'VERDICT: missing error handling',
      'utf8',
    );

    const spec = await extractSpec(specDir);
    expect(spec).not.toBeNull();
    expect(spec?.taskId).toBe('TASK_2026_001');
    expect(spec?.taskStatus).toBe('done');
    expect(spec?.completed).toBe(true);
    expect(spec?.harvested).toBe(false);
    expect(spec?.batches).toHaveLength(2);
    expect(spec?.reviewFindings).toContain('missing error handling');
  });

  it('treats status: cancelled as completed (harvest-eligible)', async () => {
    const specDir = await makeSpec('TASK_2026_004');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_004', 'cancelled'),
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec?.completed).toBe(true);
    expect(spec?.taskStatus).toBe('cancelled');
    expect(spec && taskVerdict(spec)).toBe('failed');
  });

  it('flags a cancelled carrier carrying the archived label as retired (0e.6)', async () => {
    const specDir = await makeSpec('TASK_2026_005');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_005', 'cancelled', [
        'labels:',
        '  - Archived',
        'superseded_by: TASK_2026_099',
      ]),
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec?.retired).toBe(true);
    expect(spec?.completed).toBe(true);
  });

  it('keeps a cancelled carrier without the mark un-retired (0e.6)', async () => {
    const specDir = await makeSpec('TASK_2026_006');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_006', 'cancelled', ['labels:', '  - maintenance']),
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec?.retired).toBe(false);
  });

  it('flags an archived done carrier with the mark but never treats it as cancelled', async () => {
    const specDir = await makeSpec('TASK_2026_007');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_007', 'done', ['labels:', '  - archived']),
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec?.retired).toBe(true);
    expect(spec?.taskStatus).toBe('done');
  });

  it('treats an in-progress task.md as not completed', async () => {
    const specDir = await makeSpec('TASK_2026_002');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_002', 'in_progress'),
      'utf8',
    );
    await writeFile(
      join(specDir, 'tasks.md'),
      `## Batch 1: Backend — IN PROGRESS\n\n**Recommended Executor**: backend-developer\n`,
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec?.completed).toBe(false);
    expect(spec?.taskStatus).toBe('in_progress');
  });

  it('skips a folder with no task.md carrier', async () => {
    const specDir = await makeSpec('TASK_2026_LEGACY');
    await writeFile(join(specDir, 'tasks.md'), TASKS_MD, 'utf8');
    const spec = await extractSpec(specDir);
    expect(spec).toBeNull();
  });

  it('reads batches.md for the per-batch verdicts', async () => {
    const specDir = await makeSpec('TASK_2026_010');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_010', 'done'),
      'utf8',
    );
    await writeFile(join(specDir, 'batches.md'), TASKS_MD, 'utf8');

    const spec = await extractSpec(specDir);
    expect(spec?.batches).toEqual([
      { slug: 'backend-developer', status: 'COMPLETE' },
      { slug: 'frontend-developer', status: 'FAILED' },
    ]);
  });

  it('falls back to the legacy tasks.md name — permanently', async () => {
    const specDir = await makeSpec('TASK_2026_011');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_011', 'done'),
      'utf8',
    );
    // Only the pre-rename name exists. Task folders are gitignored, so this is
    // the steady state for every folder created before the rename — it must
    // keep working forever, not warn and not degrade.
    await writeFile(join(specDir, 'tasks.md'), TASKS_MD, 'utf8');

    const spec = await extractSpec(specDir);
    expect(spec?.batches).toEqual([
      { slug: 'backend-developer', status: 'COMPLETE' },
      { slug: 'frontend-developer', status: 'FAILED' },
    ]);
  });

  it('prefers batches.md when both names are present', async () => {
    const specDir = await makeSpec('TASK_2026_012');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_012', 'done'),
      'utf8',
    );
    await writeFile(
      join(specDir, 'batches.md'),
      `## Batch 1: Current — COMPLETE\n\n**Recommended Executor**: senior-tester\n`,
      'utf8',
    );
    await writeFile(join(specDir, 'tasks.md'), TASKS_MD, 'utf8');

    const spec = await extractSpec(specDir);
    expect(spec?.batches).toEqual([
      { slug: 'senior-tester', status: 'COMPLETE' },
    ]);
  });

  it('skips a folder whose task.md has unparseable YAML frontmatter', async () => {
    const specDir = await makeSpec('TASK_2026_BADYAML');
    await writeFile(
      join(specDir, 'task.md'),
      `---\nstatus: done\n  title: : : broken\n   - nope\n---\n\nbody\n`,
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec).toBeNull();
  });

  it('skips a folder whose task.md has an invalid status', async () => {
    const specDir = await makeSpec('TASK_2026_005');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_005', 'wip'),
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec).toBeNull();
  });

  it('detects the harvested marker', async () => {
    const specDir = await makeSpec('TASK_2026_003');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_003', 'done'),
      'utf8',
    );
    await writeFile(join(specDir, 'tasks.md'), TASKS_MD, 'utf8');
    await writeFile(
      join(specDir, HARVEST_MARKER_FILE),
      JSON.stringify({
        taskId: 'TASK_2026_003',
        harvestedAt: 1,
        reconciledCount: 2,
      }),
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec?.harvested).toBe(true);
  });

  it('selects the corpus filename families and ignores fix reports', async () => {
    const id = 'TASK_2026_304';
    const specDir = await makeSpec(id);
    await writeFile(join(specDir, 'task.md'), taskMd(id, 'in_review'), 'utf8');
    const selected = [
      'code-logic-rereview-round2.md',
      'code-logic-review-P1-round2.md',
      'code-logic-review.b2b.md',
      'code-logic-re-review.md',
      'review.md',
      'review-2.md',
      'review-round-2.md',
      'batch-2.1-review.md',
      'code-logic-review.b1c-a.md',
      'review-codex.md',
      'review-codex-2.md',
      'review-fixes.md',
      'review-antigravity.md',
    ];
    for (const file of selected)
      await writeFile(join(specDir, file), 'Verdict: APPROVED', 'utf8');
    for (const file of [
      'review-fix-report.md',
      'lane-d-review-fixes-report.md',
      'pr-review-fix-report.md',
    ]) {
      await writeFile(join(specDir, file), 'Verdict: REJECTED', 'utf8');
    }
    await writeFile(
      join(specDir, 'batch1-review.md'),
      'Findings only. Some tests passed.',
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec?.reviews.map(({ file }) => file)).toEqual(selected.sort());
    expect(spec?.reviewsWithoutVerdict).toBe(1);
    expect(spec?.diagnostics).toEqual([]);
    expect(spec?.reviewOutcome).toBe('succeeded');
    expect(spec?.completed).toBe(false);
  });

  it('counts empty, oversized and wrong-task reviews without grading them', async () => {
    const id = 'TASK_2026_305';
    const specDir = await makeSpec(id);
    await writeFile(join(specDir, 'task.md'), taskMd(id, 'done'), 'utf8');
    await writeFile(join(specDir, 'review.md'), '', 'utf8');
    await writeFile(
      join(specDir, 'review-2.md'),
      'a'.repeat(256 * 1024 + 1),
      'utf8',
    );
    await writeFile(
      join(specDir, 'review-3.md'),
      'TaskId: TASK_2026_999\nVerdict: PASS',
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec?.reviewsUnparsed).toBe(3);
    expect(spec?.reviews).toEqual([]);
    expect(spec?.reviewOutcome).toBe('no-verdict');
    expect(spec?.diagnostics).toEqual([
      'review-2.md: oversized',
      'review-3.md: task id mismatch',
      'review.md: empty review',
    ]);
    // Oversized is PERMANENT, so it must never make the scan look incomplete:
    // that would block this task's harvest for good (TASK_2026_2569 A).
    expect(spec?.scanFailed).toBe(false);
  });

  it('keeps the survey review-fixes artifact even when it has no verdict', async () => {
    const id = 'TASK_2026_1165_2766';
    const specDir = await makeSpec(id);
    await writeFile(join(specDir, 'task.md'), taskMd(id, 'done'), 'utf8');
    await writeFile(
      join(specDir, 'review.md'),
      '## Verdict\n\n**Changes needed.**',
      'utf8',
    );
    await writeFile(
      join(specDir, 'review-fixes.md'),
      '# Review fixes\n\n- B1: Exact assertions now include the caller source.',
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec?.reviews).toEqual([
      expect.objectContaining({ file: 'review.md', verdict: null }),
    ]);
    expect(spec?.reviewsWithoutVerdict).toBe(1);
    expect(spec?.reviewOutcome).toBe('revise-unresolved');
    expect(spec?.reviewFindings).toContain('### review-fixes.md');
  });

  it('counts malformed judge JSON and changes the artifact digest after correction', async () => {
    const specDir = await makeSpec('TASK_2026_300');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_300', 'done'),
      'utf8',
    );
    await writeFile(join(specDir, 'judge-round-1.json'), '{broken', 'utf8');
    const before = await extractSpec(specDir);
    expect(before?.reviews).toEqual([]);
    expect(before?.reviewsUnparsed).toBe(1);
    await writeFile(
      join(specDir, 'judge-round-1.json'),
      '{"taskId":"TASK_2026_300","pass":true}',
      'utf8',
    );
    const after = await extractSpec(specDir);
    expect(after?.artifactDigest).not.toBe(before?.artifactDigest);
    expect(after?.reviews).toEqual([
      expect.objectContaining({ verdict: 'pass' }),
    ]);
  });

  it('counts review text without a verdict', async () => {
    const specDir = await makeSpec('TASK_2026_302');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_302', 'done'),
      'utf8',
    );
    await writeFile(
      join(specDir, 'code-logic-review.md'),
      'Sensitive review content without a verdict',
      'utf8',
    );
    const spec = await extractSpec(specDir);
    expect(spec?.reviewsWithoutVerdict).toBe(1);
    expect(spec?.reviews).toEqual([]);
    expect(spec?.diagnostics).toEqual([]);
  });

  it('reads suffixed review files with their mtimes and derives the task verdict', async () => {
    const specDir = await makeSpec('TASK_2026_303');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_303', 'done'),
      'utf8',
    );
    const files: Array<[string, string, number]> = [
      ['code-logic-review-phase-a.md', '**Verdict:** REVISE', 1_000],
      ['visual-review-home.md', 'Verdict: **APPROVED**', 2_000],
      ['test-report-batch-2.md', '**Verdict: PASS**', 3_000],
      ['implementation-plan-review.md', 'Verdict: REJECTED', 9_000],
      ['research-report.md', 'Verdict: REJECTED', 9_500],
    ];
    for (const [file, content, seconds] of files) {
      await writeFile(join(specDir, file), content, 'utf8');
      await utimes(join(specDir, file), seconds, seconds);
    }
    const spec = await extractSpec(specDir);
    expect(
      spec?.reviews.map((review) => [
        review.file,
        review.verdict,
        review.modifiedAt,
      ]),
    ).toEqual([
      ['code-logic-review-phase-a.md', null, 1_000_000],
      ['test-report-batch-2.md', 'pass', 3_000_000],
      ['visual-review-home.md', 'pass', 2_000_000],
      ['implementation-plan-review.md', 'fail', 9_000_000],
    ]);
    expect(spec?.reviewFindings).not.toContain('research-report.md');
    expect(spec?.reviewOutcome).toBe('conflicting-verdicts');
    expect(spec && taskVerdict(spec)).toBeNull();
  });

  it('caps review artifacts with work reviews ahead of document reviews and judge rounds', async () => {
    const id = 'TASK_2026_304';
    const specDir = await makeSpec(id);
    await writeFile(join(specDir, 'task.md'), taskMd(id, 'done'), 'utf8');
    await writeFile(join(specDir, 'code-review.md'), 'Verdict: PASS', 'utf8');
    await writeFile(join(specDir, 'review.md'), 'Verdict: REJECTED', 'utf8');
    await writeFile(
      join(specDir, 'judge-round-1.json'),
      '{"pass":true}',
      'utf8',
    );
    await Promise.all(
      Array.from({ length: 63 }, (_, index) =>
        writeFile(
          join(specDir, `design-review-${index + 1}.md`),
          'Verdict: PASS',
          'utf8',
        ),
      ),
    );

    const spec = await extractSpec(specDir);
    expect(spec?.reviews).toHaveLength(64);
    expect(spec?.reviews.slice(0, 2).map(({ file }) => file)).toEqual([
      'code-review.md',
      'review.md',
    ]);
    expect(spec?.reviewFindings).not.toContain('judge-round-1.json');
    expect(spec?.reviewOutcome).toBe('failed');
    expect(spec?.diagnostics).toContain('review artifact count exceeds limit');
  });

  it('rejects a task folder outside the supplied specs root', async () => {
    const specDir = await makeSpec('TASK_2026_301');
    await writeFile(
      join(specDir, 'task.md'),
      taskMd('TASK_2026_301', 'done'),
      'utf8',
    );
    expect(await extractSpec(specDir, join(dir, 'different-root'))).toBeNull();
  });
});
