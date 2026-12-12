import type { CompactRailState } from '@ptah-extension/chat-ui';
import {
  railGroupFor,
  sameTileOrder,
  sortRailTiles,
} from './canvas-rail-grouping.util';

describe('canvas rail grouping', () => {
  it('maps every rail state to its group', () => {
    expect(railGroupFor('running')).toBe('running');
    expect(railGroupFor('background')).toBe('background');
    expect(railGroupFor('done')).toBe('finished');
    for (const state of ['needs', 'error', 'idle', undefined] as const)
      expect(railGroupFor(state)).toBe('waiting');
  });

  describe('sortRailTiles', () => {
    const stored = [
      { tabId: 'a', order: 0 },
      { tabId: 'b', order: 1 },
      { tabId: 'c', order: 2 },
      { tabId: 'd', order: 3 },
    ];
    const shuffled = [stored[2], stored[0], stored[3], stored[1]];
    const activity = new Map([['a', 10], ['b', 30], ['c', 20], ['d', 30]]);
    const idle = new Map<string, CompactRailState>();

    it('keeps the stored order in manual mode, whatever the activity', () => {
      expect(sortRailTiles(shuffled, 'manual', idle, id => activity.get(id)).map(tile => tile.tabId))
        .toEqual(['a', 'b', 'c', 'd']);
    });

    it('puts the newest activity first in recent mode and breaks ties by stored order', () => {
      expect(sortRailTiles(shuffled, 'recent', idle, id => activity.get(id)).map(tile => tile.tabId))
        .toEqual(['b', 'd', 'c', 'a']);
    });

    it('treats unknown activity as oldest', () => {
      expect(sortRailTiles(shuffled, 'recent', idle, id => (id === 'c' ? 5 : undefined))
        .map(tile => tile.tabId)).toEqual(['c', 'a', 'b', 'd']);
    });

    it('ranks live turns as equally recent so streaming sessions keep their stored order', () => {
      const live = new Map<string, CompactRailState>([['a', 'running'], ['c', 'running']]);
      const ticking = new Map([['a', 10], ['b', 30], ['c', 99], ['d', 20]]);
      expect(sortRailTiles(shuffled, 'recent', live, id => ticking.get(id)).map(tile => tile.tabId))
        .toEqual(['a', 'c', 'b', 'd']);
    });
  });

  it('compares tile orders by identity', () => {
    const [a, b] = [{ tabId: 'a' }, { tabId: 'b' }];
    expect(sameTileOrder([a, b], [a, b])).toBe(true);
    expect(sameTileOrder([a, b], [b, a])).toBe(false);
    expect(sameTileOrder([a], [a, b])).toBe(false);
    expect(sameTileOrder([a], [{ tabId: 'a' }])).toBe(false);
  });
});
