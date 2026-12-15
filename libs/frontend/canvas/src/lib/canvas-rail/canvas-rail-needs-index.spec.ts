import { buildRailNeedsIndex } from './canvas-rail-needs-index';
import type { RailTabFacts } from './canvas-rail-parent-resolver';

it('indexes exact tabs, SDK fallback, request order and activation ownership in one pass', () => {
  const factsFor = jest.fn((tabId: string): RailTabFacts => ({
    sessionId: tabId === 'other' ? 'other-sdk' : 'shared-sdk',
    lastActivityAt: undefined, parentTabId: null, parentSessionId: null,
    handoffFrom: [], status: 'loaded', hasQueuedInput: false, hasBackgroundWork: false,
  }));
  const fallback = { key: 'fallback', tabId: 'untiled', sessionId: 'shared-sdk', workspacePath: '/board' };
  const exact = { ...fallback, key: 'exact', tabId: 'duplicate' };
  const unbound = { ...fallback, key: 'session-only', tabId: null };
  const result = buildRailNeedsIndex([
    fallback, exact, unbound,
    { ...exact, key: 'foreign', workspacePath: '/elsewhere' },
    { ...unbound, key: 'missing', sessionId: 'not-tiled' },
  ], '/board', ['first', 'duplicate', 'other'], factsFor);
  expect(result.local).toEqual([unbound, exact, fallback]);
  expect([...result.byTile]).toEqual([['first', [unbound, fallback]], ['duplicate', [exact]]]);
  expect([...result.tileOfKey]).toEqual([['session-only', 'first'], ['exact', 'duplicate'], ['fallback', 'first']]);
  expect(factsFor).toHaveBeenCalledTimes(3);
});
