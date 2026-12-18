import 'reflect-metadata';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { extractPhases, planHash, resolveSpecFile } from './gate01-plan';

describe('Gate 0.1 plan identity and extraction', () => {
  it('normalizes BOM, line endings and trailing whitespace for deduplication', () => {
    expect(planHash('\uFEFFone\r\ntwo\r\n')).toBe(planHash('one\ntwo'));
  });

  it('uses batch table rows before headings, ignoring fenced rows and duplicate ids', () => {
    const duplicate = jest.fn();
    const text = [
      '~~~markdown', '| Batch | Work |', '| --- | --- |', '| B0 | Research |', '~~~',
      '## Phase 2: design', '| Batch | Work |', '| --- | --- |',
      '| **B5** | review |', '| B5 | implement |', '| B/6 | test |', '| B6 | changes |',
    ].join('\n');
    expect(extractPhases(text, duplicate)).toEqual({
      source: 'plan', form: 'table',
      phases: [{ id: 'B5', kind: 'review' }, { id: 'B6', kind: 'batch' }],
    });
    expect(duplicate).toHaveBeenCalledTimes(1);
  });

  it('extracts headings and top-level list items and returns empty phases on plain prose (PR4 A3)', () => {
    expect(extractPhases('## Phase 2: design\n## B3. verify').phases).toEqual([
      { id: 'phase-2', kind: 'design' }, { id: 'B3', kind: 'tests' },
    ]);
    expect(extractPhases('- **B5**: review\n  - B6: test\n2. Verify changes').phases).toEqual([
      { id: 'B5', kind: 'review' }, { id: 'phase-2', kind: 'tests' },
    ]);
    expect(extractPhases('Plain prose')).toEqual({ phases: [], source: 'fallback', form: null });
  });

  it('matches architecture, design, batch, document-review and visual-review before generic plan/review and preserves review links', () => {
    const plan = [
      '## Phase 1: architect the routing boundary',
      '## Phase 2: design the settings panel',
      '## Phase 3: batch 1 core wiring',
      '## Phase 4: document-review of phase-1',
      '## Phase 5: visual-review of phase-2',
      '## Phase 6: plan rollout notes',
      '## Phase 7: review phase-3',
      '## Phase 8: tests and verification',
    ].join('\n');
    expect(extractPhases(plan)).toEqual({
      source: 'plan',
      form: 'heading',
      phases: [
        { id: 'phase-1', kind: 'architecture' },
        { id: 'phase-2', kind: 'design' },
        { id: 'phase-3', kind: 'batch' },
        { id: 'phase-4', kind: 'document-review', reviews: ['phase-1'] },
        { id: 'phase-5', kind: 'visual-review', reviews: ['phase-2'] },
        { id: 'phase-6', kind: 'plan' },
        { id: 'phase-7', kind: 'review', reviews: ['phase-3'] },
        { id: 'phase-8', kind: 'tests' },
      ],
    });
  });
});

describe('Gate 0.1 plan file containment', () => {
  const taskId = 'TASK_2026_2379_60cb';
  let fixture: string;
  let root: string;
  let specs: string;
  let outside: string;

  beforeEach(async () => {
    fixture = await mkdtemp(path.join(tmpdir(), 'b6-containment-'));
    root = path.join(fixture, 'workspace');
    specs = path.join(root, '.ptah', 'specs');
    outside = path.join(fixture, 'outside');
    await mkdir(path.dirname(specs), { recursive: true });
    await mkdir(path.join(outside, taskId), { recursive: true });
    await writeFile(path.join(outside, taskId, 'batches.md'), '# Batches');
    await writeFile(path.join(outside, taskId, 'implementation-plan.md'), '# Plan');
  });

  afterEach(async () => {
    await rm(fixture, { recursive: true, force: true });
  });

  it.each(['batches.md', 'implementation-plan.md'])(
    'rejects %s when the specs base is linked outside the canonical session root',
    async (name) => {
      await symlink(outside, specs, 'junction');
      await expect(resolveSpecFile(root, path.join(specs, taskId, name))).resolves.toEqual({
        reason: 'path-rejected',
      });
    },
  );

  it.each(['batches.md', 'implementation-plan.md'])(
    'rejects %s when the task directory is linked outside the canonical specs base',
    async (name) => {
      await mkdir(specs);
      await symlink(path.join(outside, taskId), path.join(specs, taskId), 'junction');
      await expect(resolveSpecFile(root, path.join(specs, taskId, name))).resolves.toEqual({
        reason: 'path-rejected',
      });
    },
  );
});
