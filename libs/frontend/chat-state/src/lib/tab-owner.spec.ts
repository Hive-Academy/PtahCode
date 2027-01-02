import type { TabState, Target } from '@ptah-extension/chat-types';
import { SessionId, TabId } from '@ptah-extension/shared';
import {
  createTabOwner,
  readTabTarget,
  replaceTabOwner,
  type ResolveOwner,
  type TabOwner,
} from './tab-owner';

const machine = { machineId: 'machine-1', workerId: 'worker-1', label: 'Box' };
const location = {
  ...machine,
  workspaceId: 'workspace-1',
  workspaceLabel: 'Project',
};
const draft: Target = {
  kind: 'remote',
  location,
  binding: { phase: 'draft' },
};
const local: Target = { kind: 'local', workspaceKey: null, sessionId: null };

/** A literal as callers wrote it before `target` existed. */
function oldTab(claudeSessionId: SessionId | null): TabState {
  return {
    id: TabId.create(),
    claudeSessionId,
    name: 'Chat',
    title: 'Chat',
    order: 0,
    status: 'fresh',
    isDirty: false,
    lastActivityAt: 0,
    messages: [],
    streamingState: null,
  };
}

function owner(target: Target): TabOwner {
  const created = createTabOwner('tab-1', 'owner-1', target);
  if (created === null) throw new Error('The fixture target is malformed.');
  return created;
}

describe('readTabTarget', () => {
  it('migrates a record written before targets existed to a local target', () => {
    const sessionId = SessionId.create();

    expect(readTabTarget(oldTab(sessionId), '/workspace')).toEqual({
      kind: 'local',
      workspaceKey: '/workspace',
      sessionId,
    });
    expect(readTabTarget(oldTab(null), null)).toEqual(local);
  });

  it('migrates the same record after a JSON round trip', () => {
    const tab = { ...oldTab(null), target: undefined };

    expect(readTabTarget(JSON.parse(JSON.stringify(tab)), null)).toEqual(local);
    expect(readTabTarget(tab, null)).toEqual(local);
  });

  it.each([undefined, '', '  ', 7, {}])(
    'quarantines an old record with the session identity %p',
    (claudeSessionId) => {
      expect(readTabTarget({ claudeSessionId }, null).kind).toBe('quarantined');
    },
  );

  it.each<[string, Target]>([
    ['local', local],
    ['choosing', { kind: 'choosing', machine }],
    ['remote draft', draft],
    [
      'remote starting',
      {
        kind: 'remote',
        location,
        binding: { phase: 'starting', operationId: 'operation-1' },
      },
    ],
    [
      'remote unbound',
      {
        kind: 'remote',
        location,
        binding: {
          phase: 'unbound',
          work: { workspaceId: 'workspace-1', workId: 'work-1', generation: 0 },
        },
      },
    ],
    [
      'remote bound',
      {
        kind: 'remote',
        location,
        binding: { phase: 'bound', sessionId: 'session-1' },
      },
    ],
    ['quarantined', { kind: 'quarantined', reason: 'Removed' }],
  ])('restores a valid %s target', (_name, target) => {
    const restored = readTabTarget({ target, claudeSessionId: null }, null);

    expect(restored).toEqual(target);
    expect(restored).not.toBe(target);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'local'],
    ['an array', []],
    ['no kind', {}],
    ['an unknown kind', { kind: 'cloud' }],
    ['a missing field', { kind: 'local', workspaceKey: null }],
    ['a blank id', { ...draft, location: { ...location, workerId: ' ' } }],
    ['an unknown key', { ...draft, location: { ...location, region: 'x' } }],
    ['an unknown phase', { ...draft, binding: { phase: 'ready' } }],
    [
      'a negative generation',
      {
        ...draft,
        binding: {
          phase: 'unbound',
          work: {
            workspaceId: 'workspace-1',
            workId: 'work-1',
            generation: -1,
          },
        },
      },
    ],
    [
      'work of another workspace',
      {
        ...draft,
        binding: {
          phase: 'unbound',
          work: { workspaceId: 'workspace-2', workId: 'work-1', generation: 0 },
        },
      },
    ],
  ])('quarantines a stored target with %s', (_name, target) => {
    expect(readTabTarget({ target, claudeSessionId: null }, null).kind).toBe(
      'quarantined',
    );
  });

  it('quarantines a target that contradicts the local session id', () => {
    const claudeSessionId = SessionId.create();

    expect(readTabTarget({ target: draft, claudeSessionId }, null).kind).toBe(
      'quarantined',
    );
    expect(readTabTarget({ target: local, claudeSessionId }, null).kind).toBe(
      'quarantined',
    );
  });
});

describe('createTabOwner', () => {
  it('starts at revision 0 with a detached, deeply frozen target', () => {
    const source = { ...draft, location: { ...location } };
    const created = owner(source);
    source.location.label = 'Renamed';

    expect(created).toEqual({
      tabId: 'tab-1',
      ownerId: 'owner-1',
      revision: 0,
      target: draft,
    });
    expect(Object.isFrozen(created)).toBe(true);
    expect(Object.isFrozen(created.target)).toBe(true);
    if (created.target.kind !== 'remote') throw new Error('Expected remote.');
    expect(Object.isFrozen(created.target.location)).toBe(true);
    expect(Object.isFrozen(created.target.binding)).toBe(true);
  });

  it('refuses a blank identity and a malformed target', () => {
    expect(createTabOwner('', 'owner-1', draft)).toBeNull();
    expect(createTabOwner('tab-1', ' ', draft)).toBeNull();
    expect(
      createTabOwner('tab-1', 'owner-1', null as unknown as Target),
    ).toBeNull();
  });
});

describe('replaceTabOwner', () => {
  it('returns the next revision and leaves the current snapshot unchanged', () => {
    const current = owner(local);
    const next = replaceTabOwner(current, current, draft);

    expect(next).toEqual({ ...current, revision: 1, target: draft });
    expect(Object.isFrozen(next)).toBe(true);
    expect(Object.isFrozen(next?.target)).toBe(true);
    expect(current).toEqual(owner(local));
  });

  it('lets only the first of two writers with the same snapshot win', () => {
    const seen = owner(local);
    const first = replaceTabOwner(seen, seen, draft);

    expect(first?.revision).toBe(1);
    expect(replaceTabOwner(first, seen, local)).toBeNull();
  });

  it('refuses a missing owner and another tab or owner', () => {
    const current = owner(local);

    expect(replaceTabOwner(null, current, draft)).toBeNull();
    expect(
      replaceTabOwner(current, { ...current, tabId: 'tab-2' }, draft),
    ).toBeNull();
    expect(
      replaceTabOwner(current, { ...current, ownerId: 'owner-2' }, draft),
    ).toBeNull();
  });

  it('refuses a malformed target and an exhausted revision', () => {
    const current = owner(local);
    const last = { ...current, revision: Number.MAX_SAFE_INTEGER };

    expect(
      replaceTabOwner(current, current, { kind: 'cloud' } as unknown as Target),
    ).toBeNull();
    expect(replaceTabOwner(last, last, draft)).toBeNull();
  });
});

describe('ResolveOwner', () => {
  it('answers null for an unknown tab', () => {
    const owners = new Map([['tab-1', owner(local)]]);
    const resolve: ResolveOwner = (tabId) => owners.get(tabId) ?? null;

    expect(resolve('tab-1')?.ownerId).toBe('owner-1');
    expect(resolve('tab-2')).toBeNull();
  });
});
