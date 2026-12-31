import { folderName, groupNodesByField, monthKey } from './group-by-field';
import { MAX_GROUPS } from './group.types';
import { makeNode, reversed } from './grouping.fixtures';

describe('groupNodesByField', () => {
  it('groups by subject without regard to case, names a missing subject and breaks a tie by label', () => {
    const result = groupNodesByField(
      [
        makeNode('a', { subject: 'Billing' }),
        makeNode('b', { subject: 'billing' }),
        makeNode('c', { subject: '  ' }),
        makeNode('d', { subject: null }),
      ],
      'subject',
    );
    expect(result.groups.map((g) => [g.label, g.count])).toEqual([
      ['Billing', 2],
      ['No subject', 2],
    ]);
    expect(result.byNode.get('b')).toBe(result.byNode.get('a'));
  });

  it('groups by kind and by session with a short session name', () => {
    const kinds = groupNodesByField(
      [
        makeNode('a', { kind: 'fact' }),
        makeNode('b', { kind: 'preference' }),
        makeNode('c', { kind: 'fact' }),
      ],
      'kind',
    );
    expect(kinds.groups.map((g) => [g.label, g.count])).toEqual([
      ['fact', 2],
      ['preference', 1],
    ]);
    const sessions = groupNodesByField(
      [
        makeNode('a', { sessionId: '1234567890abcdef' }),
        makeNode('b', { sessionId: null }),
      ],
      'session',
    );
    expect(sessions.groups.map((g) => g.label).sort()).toEqual([
      'No session',
      'Session 12345678',
    ]);
  });

  it('buckets time by UTC month, not by the time zone of the machine', () => {
    expect(monthKey(Date.UTC(2026, 0, 31, 23, 59))).toBe('2026-01');
    expect(monthKey(Date.UTC(2026, 1, 1, 0, 0))).toBe('2026-02');
    expect(monthKey(Number.NaN)).toBeNull();
    const result = groupNodesByField(
      [
        makeNode('a', { createdAt: Date.UTC(2026, 0, 31, 23, 59) }),
        makeNode('b', { createdAt: Date.UTC(2026, 1, 1) }),
      ],
      'time',
    );
    expect(result.groups.map((g) => g.label).sort()).toEqual([
      '2026-01',
      '2026-02',
    ]);
  });

  it('names a workspace by its folder for POSIX and Windows paths', () => {
    expect(folderName('/work/project-a/')).toBe('project-a');
    expect(folderName('C:\\work\\project-b')).toBe('project-b');
    const result = groupNodesByField(
      [
        makeNode('a', { workspaceRoot: '/work/project-a' }),
        makeNode('b', { workspaceRoot: null }),
      ],
      'workspace',
    );
    expect(result.groups.map((g) => g.label).sort()).toEqual([
      'No workspace',
      'project-a',
    ]);
  });

  it('keeps the largest groups and merges the rest into one Other group', () => {
    const nodes = Array.from({ length: 12 }, (_, i) =>
      makeNode(`n${String(i).padStart(2, '0')}`, { subject: `s${i}` }),
    );
    // Subject 0 gets two more members so that it is clearly the largest.
    nodes.push(
      makeNode('x1', { subject: 's0' }),
      makeNode('x2', { subject: 's0' }),
    );
    const result = groupNodesByField(nodes, 'subject');
    expect(result.groups).toHaveLength(MAX_GROUPS);
    expect(result.groups[0].label).toBe('s0');
    const other = result.groups[result.groups.length - 1];
    expect(other.other).toBe(true);
    expect(other.id).toBe('other');
    expect(other.count).toBe(14 - 3 - (MAX_GROUPS - 2));
    expect(result.byNode.size).toBe(14);
    expect(result.loaded).toBe(14);
  });

  it('gives the same groups for any input order', () => {
    const nodes = Array.from({ length: 20 }, (_, i) =>
      makeNode(`n${String(i).padStart(2, '0')}`, { subject: `s${i % 11}` }),
    );
    const a = groupNodesByField(nodes, 'subject');
    const b = groupNodesByField(reversed(nodes), 'subject');
    expect(b.groups).toEqual(a.groups);
    expect([...b.byNode]).toEqual([...a.byNode]);
  });

  it('returns no groups for no nodes', () => {
    const result = groupNodesByField([], 'kind');
    expect(result.groups).toEqual([]);
    expect(result.loaded).toBe(0);
  });
});
