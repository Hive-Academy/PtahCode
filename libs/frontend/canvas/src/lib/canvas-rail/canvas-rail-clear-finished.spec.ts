import type { CompactRailState } from '@ptah-extension/chat-ui';
import type { ChildTabCloseService } from '@ptah-extension/chat-state';
import type { TabState } from '@ptah-extension/chat-types';
import type { ChildTabCloseResult, ChildTabCloseSkipReason } from '@ptah-extension/shared';
import {
  closeFinishedChild,
  isRailFinishedChild,
  railClearCheck,
  railClearFinishedConfirm,
  railClearFinishedMessage,
  railFinishedChildren,
  railSkipReasonText,
  type RailClearResult,
} from './canvas-rail-clear-finished';
import type { RailParentResolution, RailTabFacts } from './canvas-rail-parent-resolver';
import { buildRailTree } from './canvas-rail-tree';

function facts(overrides: Partial<RailTabFacts> = {}): RailTabFacts {
  return {
    sessionId: 'sdk-child', lastActivityAt: undefined, parentTabId: null, parentSessionId: null,
    handoffFrom: [], status: 'loaded', hasQueuedInput: false, hasBackgroundWork: false,
    ...overrides,
  };
}

const noNeeds = () => 0;
const noBlocker = () => null;
const tile = (tabId: string, order = 0) => ({ tabId, order });
const parentIds = { parentTabId: 'x', parentSessionId: null, organizationParentId: null };

describe('isRailFinishedChild', () => {
  it('excludes missing facts', () => expect(isRailFinishedChild('done', null, 0)).toBe(false));

  it.each(['done', 'stopped', 'handed-off'])('accepts a loaded %s child with messages', terminal => {
    const loadedChild = { ...facts(), terminal, messages: [{ role: 'assistant', text: 'Done' }] };
    expect(isRailFinishedChild('done', loadedChild, 0)).toBe(true);
  });

  it.each<CompactRailState | undefined>(['needs', 'error', 'running', 'background', 'idle', undefined])(
    'excludes the %s rail state',
    state => expect(isRailFinishedChild(state, facts(), 0)).toBe(false),
  );

  it.each(['sleeping', 'awaiting-background', 'streaming', 'resuming', 'switching', 'fresh', 'draft'])(
    'excludes %s even with messages, no queue and empty background tasks',
    status => {
      const child = { ...facts({ status }), messages: [{ role: 'assistant', text: 'Message' }], pendingBackgroundTasks: [] };
      expect(isRailFinishedChild('done', child, 0)).toBe(false);
    },
  );

  it('excludes needs-you, queued input and background work independently', () => {
    expect(isRailFinishedChild('done', facts(), 1)).toBe(false);
    expect(isRailFinishedChild('done', facts({ hasQueuedInput: true }), 0)).toBe(false);
    expect(isRailFinishedChild('done', facts({ hasBackgroundWork: true }), 0)).toBe(false);
  });
});

describe('railFinishedChildren', () => {
  it('returns child identities in display order and excludes the root and off-board children', () => {
    const root = { tile: tile('root'), children: [tile('b', 0), tile('running', 1), tile('a', 2)] };
    const states = new Map<string, CompactRailState>([
      ['root', 'done'], ['a', 'done'], ['b', 'done'], ['off-board', 'done'], ['running', 'running'],
    ]);
    const factsFor = jest.fn((tabId: string) => facts({ sessionId: tabId === 'a' ? null : `sdk-${tabId}` }));
    expect(railFinishedChildren(root, states, factsFor, noNeeds, noBlocker)).toEqual([
      { tabId: 'b', sessionId: 'sdk-b' }, { tabId: 'a', sessionId: null },
    ]);
    expect(factsFor.mock.calls).toEqual([['b'], ['running'], ['a']]);
    const blockerOf = jest.fn((id: string) => id === 'b' ? 'unsent-input' as const : null);
    expect(railFinishedChildren(root, states, factsFor, noNeeds, blockerOf)).toEqual([
      { tabId: 'a', sessionId: null },
    ]);
    expect(blockerOf.mock.calls).toEqual([['b'], ['a']]);
  });

  it('includes finished children of orphan roots and yields none for orphan leaves', () => {
    const parents = new Map<string, RailParentResolution>([
      ['x', { kind: 'orphan', ids: { ...parentIds, parentTabId: 'missing' } }],
      ['y', { kind: 'child', rootTabId: 'x', step: 'tab-id', ids: parentIds }],
    ]);
    const states = new Map<string, CompactRailState>([['x', 'done'], ['y', 'done']]);
    const factsFor = () => facts({ sessionId: 'sdk-y' });
    const input = { parents, states, sort: 'manual' as const, activity: () => undefined };
    const [root] = buildRailTree({ ...input, tiles: [tile('x'), tile('y')] }).groups[0].roots;
    expect(root.tile.tabId).toBe('x');
    expect(railFinishedChildren(root, states, factsFor, noNeeds, noBlocker)).toEqual([{ tabId: 'y', sessionId: 'sdk-y' }]);
    const [leaf] = buildRailTree({ ...input, tiles: [tile('x')] }).groups[0].roots;
    expect(railFinishedChildren(leaf, states, factsFor, noNeeds, noBlocker)).toEqual([]);
  });
});

describe('railClearCheck', () => {
  const candidate = { tabId: 'child', sessionId: 'sdk-child' };
  const states = new Map<string, CompactRailState>([['child', 'done']]);
  const tree = {
    rootOf: new Map([['child', 'parent']]),
    isParentRow: (id: string): boolean => id === 'parent',
  };
  const check = (
    tabFacts: RailTabFacts | null, currentTree = tree, needsYouCount = noNeeds,
    blockerOf: (id: string) => ChildTabCloseSkipReason | null = noBlocker,
  ) => railClearCheck('parent', candidate, currentTree, states, () => tabFacts, needsYouCount, blockerOf);

  it('returns eligible for the same finished child', () => expect(check(facts())).toBe('eligible'));
  it('returns gone first when the tab is missing from the board index', () => {
    expect(check(null, { ...tree, rootOf: new Map() })).toBe('gone');
  });
  it('returns moved for a reparented child or when the parent is no longer a parent row', () => {
    expect(check(facts(), { ...tree, rootOf: new Map([['child', 'other']]) })).toBe('moved');
    expect(check(facts(), { ...tree, isParentRow: () => false })).toBe('moved');
  });
  it('returns session changed before testing current finish eligibility', () => {
    const blockerOf = jest.fn(() => 'unsent-input' as const);
    expect(check(facts({ sessionId: 'sdk-new', status: 'sleeping' }), tree, noNeeds, blockerOf)).toBe('session changed');
    expect(blockerOf).not.toHaveBeenCalled();
  });
  it('reports the blocker before no longer finished', () => {
    const blockerOf = jest.fn(() => 'permission-prompt' as const);
    expect(check(facts({ status: 'sleeping' }), tree, noNeeds, blockerOf)).toEqual({ blocked: 'permission-prompt' });
    expect(blockerOf).toHaveBeenCalledWith('child');
  });
  it('returns no longer finished after a status or needs-you change', () => {
    expect(check(facts({ status: 'sleeping' }))).toBe('no longer finished');
    expect(check(facts(), tree, () => 1)).toBe('no longer finished');
  });
});

describe('Clear finished copy', () => {
  const closed = { tabId: 'closed', outcome: 'closed' } as const;
  const gone = { tabId: 'gone', outcome: 'not-open' } as const;
  const skipped = (reason: Parameters<typeof railSkipReasonText>[0]): RailClearResult =>
    ({ tabId: 'skipped', outcome: 'skipped', reason });

  it('uses the empty, singular and all-closed forms', () => {
    expect(railClearFinishedMessage([], 0)).toBe('No finished sessions to close');
    expect(railClearFinishedMessage([closed], 1)).toBe('Closed 1 finished session');
    expect(railClearFinishedMessage([closed, closed], 2)).toBe('Closed 2 finished sessions');
  });
  it('uses the frozen denominator with no suffix for not-open results', () => {
    expect(railClearFinishedMessage([closed, closed, closed, gone, gone], 5)).toBe('Closed 3 of 5 finished sessions');
    expect(railClearFinishedMessage([gone], 1)).toBe('Closed 0 of 1 finished sessions');
  });
  it('lists only skipped reasons in result order with the frozen denominator', () => {
    expect(railClearFinishedMessage([closed, gone, skipped('unsent-input'), skipped('permission-prompt'), skipped('session changed')], 5))
      .toBe('Closed 1 of 5 finished sessions; 3 skipped: draft, permission request, session changed');
  });
  const skipLabels = {
    'live-turn': 'live turn',
    'unsent-input': 'draft',
    'queued-message': 'queued message',
    'background-work': 'background work',
    'permission-prompt': 'permission request',
    'command-center': 'command center',
    'session-mismatch': 'session mismatch',
    'other-status': 'other status',
    'close-rejected': 'close rejected',
    'close-error': 'close error',
    'invalid-request': 'invalid request',
    moved: 'moved',
    'session changed': 'session changed',
    'no longer finished': 'no longer finished',
    'workspace changed': 'workspace changed',
  } satisfies Record<Parameters<typeof railSkipReasonText>[0], string>;
  it.each(Object.keys(skipLabels) as (keyof typeof skipLabels)[])('maps %s to its short reason', code => {
    expect(railSkipReasonText(code)).toBe(skipLabels[code]);
    expect(railClearFinishedMessage([skipped(code)], 1)).toBe(`Closed 0 of 1 finished sessions; 1 skipped: ${skipLabels[code]}`);
  });
  it.each([
    [1, 'session', 'tab'], [3, 'sessions', 'tabs'],
  ])('supplies the confirm copy and destructive button options for %d candidates', (count, session, tab) => {
    expect(railClearFinishedConfirm(count, 'Parent')).toEqual({
      title: `Close ${count} finished ${session}?`,
      message: `Closes the ${tab} of the ${count} finished child ${session} of “Parent” on this board. The parent and its running or waiting children stay open.`,
      cancelLabel: 'Keep Open', confirmLabel: 'Close', confirmStyle: 'error',
    });
  });
});

describe('closeFinishedChild', () => {
  it.each([
    { tabId: 'requested', outcome: 'closed' },
    { tabId: 'requested', outcome: 'not-open' },
    { tabId: 'requested', outcome: 'skipped', reason: 'unsent-input' },
  ] as const)('passes the identity and returns $outcome from the shared closer', async result => {
    const blockerOf = jest.fn(() => 'unsent-input' as const);
    const closeIfSafe = jest.fn<Promise<ChildTabCloseResult>, Parameters<ChildTabCloseService['closeIfSafe']>>()
      .mockResolvedValue(result);
    await expect(closeFinishedChild({ closeIfSafe }, { blockerOf }, 'requested', 'sdk-id')).resolves.toBe(result);
    expect(closeIfSafe).toHaveBeenCalledWith('requested', 'sdk-id', { extraBlocker: expect.any(Function) });
    expect(closeIfSafe.mock.calls[0][2]?.extraBlocker?.({ id: 'matched' } as TabState))
      .toBe('unsent-input');
    expect(blockerOf).toHaveBeenCalledWith('matched');
  });
});
