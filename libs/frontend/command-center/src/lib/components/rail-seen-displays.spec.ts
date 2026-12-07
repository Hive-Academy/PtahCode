import { RailSeenDisplays } from './rail-seen-displays';

describe('RailSeenDisplays', () => {
  let seen: RailSeenDisplays;
  const shown = (tabId: string): string[] =>
    [...(seen.shown().get(tabId) ?? [])].sort();
  const unseen = (tabId: string): number => seen.unseen().get(tabId) ?? 0;

  beforeEach(() => {
    seen = new RailSeenDisplays();
  });

  it('seeds a tab on first sighting with every current key and 0 unseen', () => {
    seen.sync('root', ['a', 'b'], false);
    expect(shown('root')).toEqual(['a', 'b']);
    expect(unseen('root')).toBe(0);
  });

  it('counts keys published while the Display tab is not showing the tab', () => {
    seen.sync('root', ['a'], false);
    seen.sync('root', ['a', 'b', 'c'], false);
    expect(unseen('root')).toBe(2);
    expect(shown('root')).toEqual(['a']);
  });

  it('keeps the pre-visit set during a visit and clears the badge at once', () => {
    seen.sync('root', ['a'], false);
    seen.sync('root', ['a', 'b'], false);
    seen.sync('root', ['a', 'b'], true);
    expect(unseen('root')).toBe(0);
    // "b" keeps its "New" chip for the whole visit.
    expect(shown('root')).toEqual(['a']);
    seen.sync('root', ['a', 'b', 'c'], true);
    expect(shown('root')).toEqual(['a']);
    seen.sync('root', ['a', 'b', 'c'], false);
    expect(shown('root')).toEqual(['a', 'b', 'c']);
    expect(unseen('root')).toBe(0);
  });

  it('ends the visit when the Display tab stays open and a worker is selected (RR-01)', () => {
    seen.sync('root', ['a'], false);
    seen.sync('root', ['a', 'b'], true);
    expect(shown('root')).toEqual(['a']);
    // Worker bound: no dock tab, Display tab still active.
    seen.sync(null, [], true);
    expect(shown('root')).toEqual(['a', 'b']);
    // Back to the root, still on Display: nothing is stale.
    seen.sync('root', ['a', 'b'], true);
    expect(shown('root')).toEqual(['a', 'b']);
    expect(unseen('root')).toBe(0);
  });

  it('ends the visit when the Display tab stays open and a child is selected (RR-01)', () => {
    seen.sync('root', ['a'], false);
    seen.sync('root', ['a', 'b'], true);
    seen.sync('child', ['x'], true);
    expect(shown('root')).toEqual(['a', 'b']);
    expect(shown('child')).toEqual(['x']);
    seen.sync('root', ['a', 'b'], true);
    expect(shown('root')).toEqual(['a', 'b']);
    // The child's own visit ended too.
    expect(shown('child')).toEqual(['x']);
  });

  it('marks keys published while away as new on the next visit only', () => {
    seen.sync('root', ['a'], true);
    seen.sync(null, [], true);
    seen.sync('root', ['a', 'b'], true);
    expect(shown('root')).toEqual(['a']);
  });

  it('keeps counts per tab when the bound tab changes', () => {
    seen.sync('root', ['a'], false);
    seen.sync('child', ['x'], false);
    seen.sync('child', ['x', 'y'], false);
    seen.sync('root', ['a', 'b', 'c'], false);
    expect(unseen('child')).toBe(1);
    expect(unseen('root')).toBe(2);
  });

  it('drops the entries of closed tabs and ends a visit on a closed tab', () => {
    seen.sync('root', ['a'], false);
    seen.sync('child', ['x'], true);
    seen.forget(['child']);
    expect(seen.shown().has('child')).toBe(false);
    expect(seen.unseen().has('child')).toBe(false);
    expect(shown('root')).toEqual(['a']);
    // A reopened tab id is a first sighting again.
    seen.sync('child', ['x', 'y'], false);
    expect(shown('child')).toEqual(['x', 'y']);
    expect(unseen('child')).toBe(0);
  });
});
