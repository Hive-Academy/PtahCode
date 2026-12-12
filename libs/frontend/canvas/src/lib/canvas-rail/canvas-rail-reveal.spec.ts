import { planRailReveal } from './canvas-rail-reveal';

describe('planRailReveal', () => {
  const tree = {
    rootOf: new Map([['child', 'parent']]),
    groupOf: new Map([['parent', 'running'], ['child', 'running'], ['leaf', 'finished']]),
  };
  const titles: Record<string, string> = { child: 'Tests', parent: 'Release', leaf: 'Notes' };
  const groups: Record<string, string> = { running: 'Running', finished: 'Finished' };
  const labels = {
    title: (id: string) => titles[id] ?? id,
    groupLabel: (key: string) => groups[key] ?? key,
  };
  const open = () => true;
  const folded = () => false;

  it('opens a hidden child’s actual group and parent and names both in one message', () => {
    const isGroupOpen = jest.fn((key: string) => key !== 'running');
    const isParentOpen = jest.fn(folded);
    expect(planRailReveal('child', tree, isGroupOpen, isParentOpen, labels)).toEqual({
      openGroup: 'running', openParent: 'parent', message: 'Tests shown: opened Running and Release',
    });
    expect(isGroupOpen).toHaveBeenCalledWith('running');
    expect(isParentOpen).toHaveBeenCalledWith('parent');
  });

  it('names only the disclosure that opened', () => {
    expect(planRailReveal('child', tree, open, folded, labels)).toEqual({
      openGroup: null, openParent: 'parent', message: 'Tests shown: opened Release',
    });
    expect(planRailReveal('child', tree, folded, open, labels)).toEqual({
      openGroup: 'running', openParent: null, message: 'Tests shown: opened Running',
    });
    expect(planRailReveal('leaf', tree, folded, folded, labels)).toEqual({
      openGroup: 'finished', openParent: null, message: 'Notes shown: opened Finished',
    });
  });

  it('returns a null message when nothing opens and no plan for an off-board tile', () => {
    expect(planRailReveal('child', tree, open, open, labels)).toEqual({ openGroup: null, openParent: null, message: null });
    expect(planRailReveal('elsewhere', tree, folded, folded, labels)).toBeNull();
  });
});
