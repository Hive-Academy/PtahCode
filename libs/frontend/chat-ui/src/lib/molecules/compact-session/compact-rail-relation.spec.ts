import type { CompactRailBoardSummary, CompactRailRelation } from './compact-lane.types';
import {
  railCompactRelationText,
  railRollupText,
  railTreeItemName,
} from './compact-rail-relation';

const board: CompactRailBoardSummary = {
  boardCount: 4,
  rollup: [
    { state: 'done', count: 1 },
    { state: 'idle', count: 0 },
    { state: 'running', count: 2 },
    { state: 'needs', count: 1 },
  ],
  offBoard: 2,
  hiddenAttention: 1,
};
const root: CompactRailRelation = {
  level: 1,
  total: 6,
  totalRunning: 3,
  board,
  missingParentLabel: null,
  parentTitle: null,
};

describe('rail relation text', () => {
  it('ranks positive board counts and writes the off-board suffix separately', () => {
    expect(railRollupText(board)).toBe('1 need input · 2 running · 1 done · +2 off board');
    expect(railRollupText({
      ...board,
      rollup: [
        { state: 'idle', count: 1 },
        { state: 'background', count: 1 },
        { state: 'error', count: 2 },
      ],
      offBoard: 0,
    })).toBe('2 errors · 1 background · 1 idle');
    expect(railRollupText({
      ...board,
      rollup: [{ state: 'error', count: 1 }],
      offBoard: 0,
    })).toBe('1 error');
  });

  it('uses the highest ranked board state and counts only remaining board children in compact text', () => {
    expect(railCompactRelationText(board)).toBe('4 · ●1 need +3');
    expect(railCompactRelationText({
      ...board,
      boardCount: 2,
      rollup: [{ state: 'background', count: 2 }],
    })).toBe('2 · ●2 bg');
  });
});

describe(railTreeItemName.name, () => {
  const details = {
    title: 'Worker',
    stateLabel: 'Running',
    branch: 'main',
    task: 'TASK_2026_2449',
    asksPermission: true,
  };
  const tail = ', branch main, task TASK_2026_2449, asks permission';
  const parentName = 'Worker, Running, 6 child sessions (3 running), 4 on this board: 1 need input · 2 running · 1 done, 2 not on the board, 1 children need input';

  it.each([
    ['parent', root, parentName],
    ['orphan', { ...root, board: null, total: 0, missingParentLabel: 'Release prep' },
      'Worker, Running, parent: Release prep'],
    ['orphan and parent', { ...root, missingParentLabel: 'Release prep' },
      parentName + ', parent: Release prep'],
    ['in-tree child', { ...root, level: 2, board: null, total: 0, parentTitle: 'Coordinator' },
      'Worker, Running'],
    ['off-board-only parent', { ...root, board: null },
      'Worker, Running, 6 child sessions (3 running)'],
  ] as const)('writes the full §11 name for a %s', (_row, relation, name) => {
    expect(railTreeItemName({ ...details, relation })).toBe(name + tail);
  });

  it('omits absent optional details', () => {
    expect(railTreeItemName({
      ...details,
      relation: { ...root, total: 1, totalRunning: 0, board: null },
      branch: null,
      task: null,
      asksPermission: false,
    })).toBe('Worker, Running, 1 child sessions (0 running)');
  });
});
