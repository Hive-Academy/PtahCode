import type { SpaceNavigatePush } from '@ptah-extension/shared';
import {
  SPACE_NAVIGATE_TIMEOUT_MS,
  SpaceStateService,
} from './space-state.service';

describe('SpaceStateService', () => {
  let service: SpaceStateService;
  let push: jest.Mock<Promise<boolean>, [SpaceNavigatePush]>;

  beforeEach(() => {
    jest.useFakeTimers();
    push = jest.fn<Promise<boolean>, [SpaceNavigatePush]>(async () => true);
    service = new SpaceStateService(push);
  });

  afterEach(() => jest.useRealTimers());

  it('isolates routing identities and freezes a copy of each admitted snapshot', () => {
    const snapshot = {
      space: { title: 'Desk', origin: 'https://app.example' },
      path: '/records',
      title: 'Records',
      selection: [{ type: 'record', id: '1', label: 'First' }],
    };
    service.bindSession('one', 'desk', snapshot);
    service.bindSession('two', 'desk');
    expect(service.shareSnapshot('one', 'another-space', snapshot)).toBe(false);
    const shared = service.snapshotFor('one');
    snapshot.space.title = 'Changed space';
    snapshot.selection[0].label = 'Changed record';
    snapshot.selection.push({ type: 'record', id: '2', label: 'Second' });
    expect(shared?.space.title).toBe('Desk');
    expect(shared?.selection).toEqual([
      { type: 'record', id: '1', label: 'First' },
    ]);
    expect(Object.isFrozen(shared)).toBe(true);
    expect(Object.isFrozen(shared?.space)).toBe(true);
    expect(Object.isFrozen(shared?.selection)).toBe(true);
    expect(Object.isFrozen(shared?.selection[0])).toBe(true);
    expect(service.snapshotFor('two')).toBeUndefined();
    service.bindSession('one', 'desk');
    expect(service.snapshotFor('one')).toBe(shared);
    expect(
      service.shareSnapshot('one', 'desk', { ...snapshot, selection: [] }),
    ).toBe(true);
    expect(service.snapshotFor('one')?.selection).toEqual([]);
  });

  it.each(['session', 'instance'] as const)(
    'shares canonical aliases and removes all of them on %s unbind',
    async (kind) => {
      const snapshot = {
        space: { title: 'Desk', origin: 'https://app.example' },
        path: '/records',
        title: 'Records',
        selection: [],
      };
      service.bindSession('tab', 'desk', snapshot);
      expect(service.bindAlias('canonical', 'tab')).toBe(true);
      expect(service.bindAlias('another-alias', 'canonical')).toBe(true);
      expect(service.instanceFor('canonical')).toBe('desk');
      expect(service.snapshotFor('canonical')).toBe(service.snapshotFor('tab'));
      service.shareSnapshot('canonical', 'desk', {
        ...snapshot,
        title: 'Updated',
      });
      expect(service.snapshotFor('tab')?.title).toBe('Updated');
      const navigation = expect(
        service.navigate('canonical', { path: '/next' }),
      ).rejects.toThrow('closed or unbound');
      if (kind === 'session') service.unbindSession('another-alias');
      else service.unbindInstance('desk');
      await navigation;
      for (const id of ['tab', 'canonical', 'another-alias']) {
        expect(service.instanceFor(id)).toBeUndefined();
        expect(service.snapshotFor(id)).toBeUndefined();
      }
      expect(service.bindAlias('late', 'tab')).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('pairs concurrent requests by request id and drops late or duplicate replies', async () => {
    service.bindSession('one', 'desk');
    const first = service.navigate('one', { path: '/one' });
    const second = service.navigate('one', { path: '/two' });
    const [[one], [two]] = push.mock.calls;
    expect(one).toMatchObject({ path: '/one', spaceInstanceId: 'desk' });
    expect(two.requestId).not.toBe(one.requestId);
    expect(
      service.resolveNavigateResult(two.requestId, {
        result: { path: '/two' },
      }),
    ).toBe(true);
    await expect(second).resolves.toEqual({ path: '/two' });
    expect(
      service.resolveNavigateResult(one.requestId, {
        error: { code: -32603, message: 'app data' },
      }),
    ).toBe(true);
    await expect(first).rejects.toThrow('The Space could not open that page.');
    expect(
      service.resolveNavigateResult(two.requestId, {
        result: { path: '/two' },
      }),
    ).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('times out at 15 seconds and clears requests when delivery fails', async () => {
    service.bindSession('one', 'desk');
    const failed = expect(
      service.navigate('one', { path: '/slow' }),
    ).rejects.toThrow('timed out');
    jest.advanceTimersByTime(SPACE_NAVIGATE_TIMEOUT_MS - 1);
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(1);
    await failed;
    push.mockResolvedValueOnce(false);
    await expect(service.navigate('one', { path: '/next' })).rejects.toThrow(
      'could not receive',
    );
    push.mockRejectedValueOnce(new Error('transport'));
    await expect(service.navigate('one', { path: '/next' })).rejects.toThrow(
      'could not receive',
    );
    expect(jest.getTimerCount()).toBe(0);
  });

  it('drops the previous binding on rebind and cleans every session on instance closure', async () => {
    service.bindSession('one', 'desk');
    service.bindSession('two', 'desk');
    const rebound = expect(
      service.navigate('one', { path: '/one' }),
    ).rejects.toThrow('unbound');
    const closed = expect(
      service.navigate('two', { path: '/two' }),
    ).rejects.toThrow('closed');
    service.bindSession('one', 'other');
    await rebound;
    service.unbindInstance('desk');
    await closed;
    expect(service.instanceFor('one')).toBe('other');
    expect(service.instanceFor('two')).toBeUndefined();
    const unbound = expect(
      service.navigate('one', { path: '/one' }),
    ).rejects.toThrow('unbound');
    service.unbindSession('one');
    await unbound;
    expect(service.instanceFor('one')).toBeUndefined();
    expect(jest.getTimerCount()).toBe(0);
  });
});
