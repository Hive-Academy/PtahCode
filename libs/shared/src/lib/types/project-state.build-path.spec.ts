import {
  filterRoadmapByPath,
  isCostlyDecision,
  selectBuildPath,
} from './project-state.build-path';
import type {
  ProjectDecision,
  ProjectRoadmapItem,
} from './project-state.types';

function decision(over: Partial<ProjectDecision> = {}): ProjectDecision {
  return {
    id: 'build-path',
    title: 't',
    explain: 'e',
    expensive: true,
    affects: [],
    options: [
      {
        id: 'supabase',
        label: 'S',
        description: '',
        costNow: '',
        costLater: '',
      },
      { id: 'convex', label: 'C', description: '', costNow: '', costLater: '' },
    ],
    status: 'open',
    source: 'agent',
    kind: 'build-path',
    ...over,
  };
}

function item(
  id: string,
  paths?: ProjectRoadmapItem['paths'],
): ProjectRoadmapItem {
  return {
    id,
    label: id,
    weeks: '1',
    items: [],
    dependsOnDecisions: [],
    dependsOnParts: [],
    ...(paths === undefined ? {} : { paths }),
  };
}

const roadmap = [
  item('all'),
  item('s', ['supabase']),
  item('c', ['convex', 'custom']),
];

describe('selectBuildPath', () => {
  it('returns the answer of the decided build-path decision', () => {
    expect(
      selectBuildPath({
        decisions: [decision({ status: 'decided', answer: 'convex' })],
      }),
    ).toBe('convex');
  });

  it('returns null while the decision is open or deferred', () => {
    expect(selectBuildPath({ decisions: [decision()] })).toBeNull();
    expect(
      selectBuildPath({ decisions: [decision({ status: 'deferred' })] }),
    ).toBeNull();
  });

  it('returns null without a build-path decision, and ignores other decisions', () => {
    expect(selectBuildPath({ decisions: [] })).toBeNull();
    expect(
      selectBuildPath({
        decisions: [
          decision({ kind: undefined, status: 'decided', answer: 'supabase' }),
        ],
      }),
    ).toBeNull();
  });

  it('returns null for an answer that is not a build path', () => {
    expect(
      selectBuildPath({
        decisions: [decision({ status: 'decided', answer: 'mixed' })],
      }),
    ).toBeNull();
  });
});

describe('filterRoadmapByPath', () => {
  it('shows every item while no path is answered', () => {
    expect(filterRoadmapByPath({ decisions: [decision()], roadmap })).toEqual(
      roadmap,
    );
  });

  it('keeps items without paths and items that list the answer', () => {
    const decided = decision({ status: 'decided', answer: 'custom' });
    expect(
      filterRoadmapByPath({ decisions: [decided], roadmap }).map((i) => i.id),
    ).toEqual(['all', 'c']);
    const supabase = decision({ status: 'decided', answer: 'supabase' });
    expect(
      filterRoadmapByPath({ decisions: [supabase], roadmap }).map((i) => i.id),
    ).toEqual(['all', 's']);
  });
});

describe('isCostlyDecision', () => {
  it('is true when expensive or when it turns expensive later', () => {
    expect(isCostlyDecision({ expensive: true })).toBe(true);
    expect(
      isCostlyDecision({ expensive: false, expensiveAfter: 'After launch' }),
    ).toBe(true);
    expect(isCostlyDecision({ expensive: false })).toBe(false);
  });
});
