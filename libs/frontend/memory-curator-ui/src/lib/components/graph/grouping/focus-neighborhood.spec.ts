import {
  buildAdjacency,
  clampFocusSteps,
  neighborhood,
} from './focus-neighborhood';
import { makeEdge } from './grouping.fixtures';

describe('focus neighbourhood', () => {
  // a - b - c - d - e, and f alone with g.
  const edges = [
    makeEdge('a', 'b'),
    makeEdge('b', 'c'),
    makeEdge('c', 'd'),
    makeEdge('d', 'e'),
    makeEdge('f', 'g'),
  ];
  const adjacency = buildAdjacency(edges);

  it('returns distances up to the number of steps', () => {
    expect([...neighborhood(adjacency, 'a', 1)]).toEqual([
      ['a', 0],
      ['b', 1],
    ]);
    expect(Object.fromEntries(neighborhood(adjacency, 'a', 2))).toEqual({
      a: 0,
      b: 1,
      c: 2,
    });
    expect(Object.fromEntries(neighborhood(adjacency, 'c', 2))).toEqual({
      c: 0,
      b: 1,
      d: 1,
      a: 2,
      e: 2,
    });
  });

  it('stops at three steps and clamps the input', () => {
    expect(neighborhood(adjacency, 'a', 9).has('e')).toBe(false);
    expect(neighborhood(adjacency, 'a', 3).get('d')).toBe(3);
    expect(clampFocusSteps(0)).toBe(1);
    expect(clampFocusSteps(2.9)).toBe(2);
    expect(clampFocusSteps(Number.NaN)).toBe(1);
    expect(neighborhood(adjacency, 'a', 0).size).toBe(2);
  });

  it('does not cross to another component and keeps an unknown start', () => {
    expect(neighborhood(adjacency, 'f', 3).has('a')).toBe(false);
    expect([...neighborhood(adjacency, 'zzz', 2)]).toEqual([['zzz', 0]]);
  });

  it('reads an edge in both directions, ignores a self link and counts a pair once', () => {
    const odd = [
      makeEdge('a', 'b'),
      makeEdge('a', 'b', 'subject', 1),
      { source: 'c', target: 'c', kind: 'session' as const, weight: 1 },
    ];
    const built = buildAdjacency(odd);
    expect(built.get('a')).toEqual(['b']);
    expect(built.get('b')).toEqual(['a']);
    expect(built.has('c')).toBe(false);
  });

  it('builds the index once per edge array', () => {
    expect(buildAdjacency(edges)).toBe(adjacency);
    expect(buildAdjacency([...edges])).not.toBe(adjacency);
  });
});
