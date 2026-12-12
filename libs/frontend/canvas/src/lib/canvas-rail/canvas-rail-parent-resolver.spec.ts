import {
  resolveRailParents,
  type RailHandoffLink,
  type RailTabFacts,
} from './canvas-rail-parent-resolver';

function facts(overrides: Partial<RailTabFacts> = {}): RailTabFacts {
  return {
    sessionId: null,
    lastActivityAt: undefined,
    parentTabId: null,
    parentSessionId: null,
    handoffFrom: [],
    status: 'loaded',
    hasQueuedInput: false,
    hasBackgroundWork: false,
    ...overrides,
  };
}

function link(tabId: string, aliasId: string | null = null, sessionId: string | null = null): RailHandoffLink {
  return { tabId, aliasId, sessionId };
}

function resolve(
  ids: readonly string[],
  entries: Readonly<Record<string, RailTabFacts | null>>,
  organization: Readonly<Record<string, string>> = {},
  inputIds = ids,
) {
  return resolveRailParents({
    tiles: inputIds.map(tabId => ({ tabId, order: ids.indexOf(tabId) })),
    facts: new Map(Object.entries(entries)),
    organizationParent: sessionId => organization[sessionId] ?? null,
  });
}

function restored(entries: Readonly<Record<string, RailTabFacts>>): Record<string, RailTabFacts> {
  return Object.fromEntries(Object.entries(entries).map(([id, entry]) => [
    id, { ...entry, handoffFrom: entry.handoffFrom.map(item => ({ ...item })) },
  ]));
}

describe('resolveRailParents', () => {
  it('takes the first matching source from tab id through handoff', () => {
    const data = {
      child: facts({ sessionId: 'own', parentTabId: 'direct', parentSessionId: 'third-sdk' }),
      direct: facts(),
      second: facts({ sessionId: 'direct' }),
      third: facts({ sessionId: 'third-sdk' }),
      fourth: facts({ sessionId: 'org-sdk' }),
      successor: facts({ sessionId: 'new', handoffFrom: [link('old', null, 'org-sdk')] }),
    };
    const organization = { own: 'org-sdk' };
    const cases = [
      ['direct', 'tab-id'],
      ['second', 'sdk-via-tab-id'],
      ['third', 'sdk-via-session-id'],
      ['fourth', 'organization'],
      ['successor', 'handoff'],
    ] as const;
    for (let index = 0; index < cases.length; index++) {
      const [rootTabId, step] = cases[index];
      const result = resolve(['child', ...cases.slice(index).map(([id]) => id)], data, organization);
      expect(result.get('child')).toEqual({
        kind: 'child', rootTabId, step,
        ids: { parentTabId: 'direct', parentSessionId: 'third-sdk', organizationParentId: 'org-sdk' },
      });
      expect(result.get(rootTabId)).toEqual({ kind: 'root' });
    }
  });

  it('uses the first duplicate SDK tile in stored order despite input order and activity', () => {
    const data = {
      child: facts({ parentSessionId: 'shared' }),
      early: facts({ sessionId: 'shared', lastActivityAt: 1 }),
      late: facts({ sessionId: 'shared', lastActivityAt: 999 }),
    };
    expect(resolve(['early', 'late', 'child'], data, {}, ['late', 'child', 'early']).get('child'))
      .toMatchObject({ kind: 'child', rootTabId: 'early', step: 'sdk-via-session-id' });
  });

  it('skips a self match and treats null and empty SDK ids as unbound', () => {
    const data = {
      child: facts({ sessionId: 'child', parentTabId: 'child', parentSessionId: 'parent-sdk' }),
      parent: facts({ sessionId: 'parent-sdk' }),
      self: facts({ parentTabId: 'self' }),
      draft: facts({ sessionId: '', parentSessionId: '', parentTabId: '' }),
      unbound: facts(),
    };
    const result = resolve(Object.keys(data), data, { '': 'parent-sdk' });
    expect(result.get('child')).toMatchObject({ kind: 'child', rootTabId: 'parent' });
    expect(result.get('self')).toMatchObject({ kind: 'orphan' });
    expect(result.get('draft')).toEqual({ kind: 'root' });
    expect(result.get('unbound')).toEqual({ kind: 'root' });
  });

  it('uses organization when restore drops the origin, and skips just a missing parent session id', () => {
    const data = {
      dropped: facts({ sessionId: 'dropped-sdk' }),
      partial: facts({ sessionId: 'partial-sdk', parentTabId: 'missing' }),
      parent: facts({ sessionId: 'parent-sdk' }),
      successor: facts({ sessionId: 'new', handoffFrom: [link('old', null, 'retired-sdk')] }),
    };
    const tiles = Object.keys(data);
    expect(resolve(tiles, data).get('dropped')).toEqual({ kind: 'root' });
    const result = resolve(tiles, data, { 'dropped-sdk': 'parent-sdk', 'partial-sdk': 'retired-sdk' });
    expect(result.get('dropped')).toMatchObject({ kind: 'child', step: 'organization', rootTabId: 'parent' });
    expect(result.get('partial')).toMatchObject({ kind: 'child', step: 'handoff', rootTabId: 'successor' });
    expect(resolve(tiles, data, { 'dropped-sdk': 'retired-sdk' }).get('dropped'))
      .toMatchObject({ kind: 'child', step: 'handoff', rootTabId: 'successor' });
  });

  it('flattens descendants to the topmost root while retaining each immediate match source', () => {
    const data = {
      grandchild: facts({ parentSessionId: 'child-sdk' }),
      child: facts({ parentTabId: 'parent', sessionId: 'child-sdk' }),
      parent: facts(),
    };
    const result = resolve(Object.keys(data), data);
    expect(result.get('grandchild')).toMatchObject({
      kind: 'child', rootTabId: 'parent', step: 'sdk-via-session-id', ids: { parentSessionId: 'child-sdk' },
    });
    expect(result.get('child')).toMatchObject({ kind: 'child', rootTabId: 'parent', step: 'tab-id' });
  });

  it.each([2, 3])('removes every edge of a %i-cycle and retains an edge entering it', length => {
    const cycle = ['a', 'b', 'c'].slice(0, length);
    const data = Object.fromEntries(cycle.map((id, i) => [id, facts({ parentTabId: cycle[(i + 1) % length] })]));
    const result = resolve(['outside', ...cycle], { ...data, outside: facts({ parentTabId: 'a' }) });
    for (const id of cycle) expect(result.get(id)).toMatchObject({ kind: 'orphan' });
    expect(result.get('outside')).toMatchObject({ kind: 'child', rootTabId: 'a' });
  });

  it('keeps closed, foreign, untiled and lineage-free parents as orphans until a parent tile appears', () => {
    const data = {
      closed: facts({ parentTabId: 'closed-parent' }),
      foreign: facts({ parentTabId: 'foreign-parent', parentSessionId: 'foreign-sdk' }),
      untiled: facts({ parentTabId: 'untiled-parent' }),
      handedOff: facts({ parentSessionId: 'old-sdk' }),
      'foreign-parent': null,
      'untiled-parent': facts(),
      'foreign-successor': null,
      'unrelated-tab': facts({ sessionId: 'unrelated-sdk' }),
    };
    const tiles = ['closed', 'foreign', 'untiled', 'handedOff', 'foreign-parent', 'foreign-successor', 'unrelated-tab'];
    const result = resolve(tiles, data);
    for (const id of ['closed', 'foreign', 'untiled', 'handedOff']) {
      expect(result.get(id)).toMatchObject({ kind: 'orphan' });
    }
    expect(result.get('foreign')).toEqual({
      kind: 'orphan',
      ids: { parentTabId: 'foreign-parent', parentSessionId: 'foreign-sdk', organizationParentId: null },
    });
    expect(resolve([...tiles, 'untiled-parent'], data).get('untiled'))
      .toMatchObject({ kind: 'child', rootTabId: 'untiled-parent' });
  });

  it('keeps a direct organization parent ahead of its successor until the direct tile closes', () => {
    const data = {
      child: facts({ sessionId: 'child-sdk' }),
      B: facts({ sessionId: 'b-sdk' }),
      C: facts({ sessionId: 'c-sdk', handoffFrom: [link('B', null, 'b-sdk')] }),
    };
    const organization = { 'child-sdk': 'b-sdk' };
    expect(resolve(['child', 'B', 'C'], data, organization).get('child'))
      .toMatchObject({ kind: 'child', rootTabId: 'B', step: 'organization' });
    const result = resolve(['child', 'C'], data, organization);
    expect(result.get('child')).toMatchObject({ kind: 'child', rootTabId: 'C', step: 'handoff' });
    expect(resolve(['child', 'C'], restored(data), organization)).toEqual(result);
  });

  it('follows a confirmed two-hop chain after both predecessors close, including restored facts', () => {
    const data = {
      child: facts({ parentTabId: 'a-alias' }),
      C: facts({ sessionId: 'c-sdk', handoffFrom: [link('B'), link('A', 'a-alias')] }),
      D: facts({ sessionId: 'd-sdk', handoffFrom: [link('A', 'a-alias')] }),
    };
    const result = resolve(['child', 'D', 'C'], data);
    expect(result.get('child')).toMatchObject({ kind: 'child', rootTabId: 'C', step: 'handoff' });
    expect(resolve(['child', 'D', 'C'], restored(data))).toEqual(result);
  });

  it('waits for confirmation and keeps a successful retry after failed-tab reuse and restore', () => {
    const data = {
      child: facts({ parentSessionId: 'old-sdk' }),
      B: facts({ status: 'draft' }),
      retry: facts({ handoffFrom: [link('A', null, 'old-sdk')] }),
    };
    const tiles = ['child', 'B', 'retry'];
    expect(resolve(tiles, data).get('child')).toMatchObject({ kind: 'orphan' });
    const confirmed = { ...data, retry: { ...data.retry, sessionId: 'retry-sdk' } };
    const result = resolve(tiles, confirmed);
    expect(result.get('child')).toMatchObject({ kind: 'child', rootTabId: 'retry', step: 'handoff' });
    const reused = { ...confirmed, B: facts({ sessionId: 'unrelated-sdk' }) };
    expect(resolve(tiles, reused)).toEqual(result);
    expect(resolve(tiles, restored(reused))).toEqual(result);
  });

  it('keeps the second distinct successor when the highest ranked candidate is the child itself', () => {
    const data = {
      child: facts({
        sessionId: 'own',
        parentTabId: 'missing',
        handoffFrom: [link('B', 'missing'), link('A', 'missing', 'missing')],
      }),
      second: facts({ sessionId: 'second-sdk', handoffFrom: [link('X', 'missing')] }),
      third: facts({ sessionId: 'third-sdk', handoffFrom: [link('Y', 'missing')] }),
    };
    expect(resolve(['child', 'second', 'third'], data).get('child'))
      .toMatchObject({ kind: 'child', rootTabId: 'second', step: 'handoff' });
  });

  it('compares equal-hop handoff matches across sources by stored order', () => {
    const data = {
      child: facts({ sessionId: 'own', parentTabId: 'old-tab', parentSessionId: 'old-sdk' }),
      late: facts({ sessionId: 'late-sdk', handoffFrom: [link('old-tab')] }),
      early: facts({ sessionId: 'early-sdk', handoffFrom: [link('old', null, 'old-sdk')] }),
    };
    expect(resolve(['early', 'late', 'child'], data, {}, ['child', 'late', 'early']).get('child'))
      .toMatchObject({ kind: 'child', rootTabId: 'early', step: 'handoff' });
  });

  it.each([
    { name: 'repeated tab', lineage: [link('old'), link('old')] },
    { name: 'cycle back to successor', lineage: [link('old'), link('successor')] },
    { name: 'missing history', lineage: [] },
  ])('rejects ineligible lineage with $name', ({ lineage }) => {
    const data = {
      child: facts({ parentTabId: 'old' }),
      successor: facts({ sessionId: 'new', handoffFrom: lineage }),
    };
    expect(resolve(Object.keys(data), data).get('child')).toMatchObject({ kind: 'orphan' });
  });
});
