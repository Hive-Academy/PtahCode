import { TestBed } from '@angular/core/testing';
import { GIT_ROOT_MISSING_MESSAGE } from '@ptah-extension/shared';
import { rpcCall } from './rpc-call.util';
import { VSCodeService } from './vscode.service';
import {
  MAX_UNAVAILABLE_GIT_ROOT_MS,
  UNAVAILABLE_GIT_ROOT_MS,
  UnavailableGitRootsStore,
} from './unavailable-git-roots.store';

jest.mock('./rpc-call.util', () => ({ rpcCall: jest.fn() }));

describe('UnavailableGitRootsStore', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.mocked(rpcCall).mockReset();
    TestBed.resetTestingModule();
    jest.useRealTimers();
  });

  it('rejects blank paths without probing or aliasing the filesystem root', async () => {
    jest.useFakeTimers();
    TestBed.configureTestingModule({ providers: [{ provide: VSCodeService, useValue: {} }] });
    const roots = TestBed.inject(UnavailableGitRootsStore);
    const missing = { success: false, error: GIT_ROOT_MISSING_MESSAGE };
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(roots.pauseIfUnavailable('', missing)).toBe(false);
    expect(roots.pauseIfUnavailable('   ', missing)).toBe(false);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(rpcCall).not.toHaveBeenCalled();
    expect(roots.pauseIfUnavailable('/', missing)).toBe(true);
    expect(roots.isPaused('/')).toBe(true);
    expect(roots.isPaused('')).toBe(false);
    expect(roots.isPaused('   ')).toBe(false);
  });

  it('prefers RPC codes, shares one backoff and warning per episode, and resumes on success', async () => {
    jest.useFakeTimers();
    TestBed.configureTestingModule({ providers: [{ provide: VSCodeService, useValue: {} }] });
    const roots = TestBed.inject(UnavailableGitRootsStore);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const resumed = jest.fn();
    roots.resumed$.subscribe(resumed);
    const missing = { success: false, error: GIT_ROOT_MISSING_MESSAGE };
    expect(roots.pauseIfUnavailable('/a', { ...missing, errorCode: 'GIT_ROOT_PROBE_FAILED' })).toBe(false);
    expect(roots.isPaused('/a')).toBe(false);
    roots.pauseIfUnavailable('/a', { success: false, errorCode: 'GIT_ROOT_UNAVAILABLE' });
    roots.pauseIfUnavailable('/A/', missing);
    expect(roots.isPaused('/a')).toBe(true);
    expect(roots.isPaused('/b')).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    const call = jest.mocked(rpcCall);
    call.mockResolvedValueOnce(missing).mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(missing).mockResolvedValueOnce({ success: true, data: { remotes: [] } });
    for (const [index, delay] of [5_000, 15_000, 60_000, 60_000].entries()) {
      await jest.advanceTimersByTimeAsync(delay - 1);
      expect(call).toHaveBeenCalledTimes(index);
      expect(roots.isPaused('/a')).toBe(true);
      await jest.advanceTimersByTimeAsync(1);
      expect(call).toHaveBeenCalledTimes(index + 1);
    }
    expect(call).toHaveBeenCalledWith({}, 'git:remotes', { workspaceRoot: '/a' }, 10_000);
    expect(resumed).toHaveBeenCalledWith('/a');
    expect(roots.isPaused('/a')).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    roots.pauseIfUnavailable('/a', missing);
    expect(warn).toHaveBeenCalledTimes(2);
    TestBed.resetTestingModule();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(call).toHaveBeenCalledTimes(4);
  });

  it('shares a refused root, recovers on success, and expires stale exclusions', () => {
    jest.useFakeTimers();
    const roots = TestBed.inject(UnavailableGitRootsStore);
    roots.mark('/repo/child');
    expect(roots.roots().map((entry) => entry.path)).toEqual(['/repo/child']);
    roots.clear('/repo/child');
    expect(roots.roots()).toEqual([]);
    roots.mark('/repo/child');
    jest.advanceTimersByTime(UNAVAILABLE_GIT_ROOT_MS + 1);
    expect(roots.roots()).toEqual([]);
  });

  it('escalates the window after each expiry and caps it at 15 minutes', () => {
    jest.useFakeTimers();
    const roots = TestBed.inject(UnavailableGitRootsStore);
    const root = '/repo/child';
    const markAndExpire = (expectedWindow: number): void => {
      roots.mark(root);
      expect(roots.roots()[0]?.until).toBe(Date.now() + expectedWindow);
      jest.advanceTimersByTime(expectedWindow + 1);
      expect(roots.roots()).toEqual([]);
    };

    markAndExpire(UNAVAILABLE_GIT_ROOT_MS);
    markAndExpire(2 * UNAVAILABLE_GIT_ROOT_MS);
    markAndExpire(4 * UNAVAILABLE_GIT_ROOT_MS);
    markAndExpire(8 * UNAVAILABLE_GIT_ROOT_MS);
    // The fifth refusal would ask for 16 minutes; the cap keeps it at 15.
    markAndExpire(MAX_UNAVAILABLE_GIT_ROOT_MS);
    markAndExpire(MAX_UNAVAILABLE_GIT_ROOT_MS);
  });

  it('adds no strike while the root is still excluded', () => {
    jest.useFakeTimers();
    const roots = TestBed.inject(UnavailableGitRootsStore);
    const root = '/repo/child';

    roots.mark(root);
    jest.advanceTimersByTime(10_000);
    roots.mark(root);
    // The re-mark refreshes the current window instead of doubling it.
    expect(roots.roots()[0]?.until).toBe(Date.now() + UNAVAILABLE_GIT_ROOT_MS);
    jest.advanceTimersByTime(UNAVAILABLE_GIT_ROOT_MS + 1);
    expect(roots.roots()).toEqual([]);

    roots.mark(root);
    expect(roots.roots()[0]?.until).toBe(Date.now() + 2 * UNAVAILABLE_GIT_ROOT_MS);
  });

  it('forgets the strikes on clear, so the next window starts at 60 s', () => {
    jest.useFakeTimers();
    const roots = TestBed.inject(UnavailableGitRootsStore);
    const root = '/repo/child';

    roots.mark(root);
    jest.advanceTimersByTime(UNAVAILABLE_GIT_ROOT_MS + 1);
    roots.mark(root);
    expect(roots.roots()[0]?.until).toBe(Date.now() + 2 * UNAVAILABLE_GIT_ROOT_MS);

    roots.clear(root);
    roots.mark(root);
    expect(roots.roots()[0]?.until).toBe(Date.now() + UNAVAILABLE_GIT_ROOT_MS);
  });

  it('keeps strikes when releasing a root for an organization retry', () => {
    jest.useFakeTimers();
    const roots = TestBed.inject(UnavailableGitRootsStore);
    roots.mark('/repo/child');
    roots.release('/repo/child');
    expect(roots.roots()).toEqual([]);
    roots.mark('/repo/child');
    expect(roots.roots()[0]?.until).toBe(Date.now() + 2 * UNAVAILABLE_GIT_ROOT_MS);
  });

  it('adds a strike if the window passed before its timer callback', () => {
    jest.useFakeTimers();
    const roots = TestBed.inject(UnavailableGitRootsStore);
    roots.mark('/repo/child');
    jest.setSystemTime(Date.now() + UNAVAILABLE_GIT_ROOT_MS + 1);
    roots.mark('/repo/child');
    expect(roots.roots()[0]?.until).toBe(Date.now() + 2 * UNAVAILABLE_GIT_ROOT_MS);
  });

  it('evicts the oldest strike when a 201st root is refused', () => {
    jest.useFakeTimers();
    const roots = TestBed.inject(UnavailableGitRootsStore);
    for (let index = 0; index < 201; index++) {
      roots.mark(`/repo/${index}`);
      roots.release(`/repo/${index}`);
    }
    roots.mark('/repo/0');
    expect(roots.roots()[0]?.until).toBe(Date.now() + UNAVAILABLE_GIT_ROOT_MS);
    roots.release('/repo/0');
    roots.mark('/repo/200');
    expect(roots.roots()[0]?.until).toBe(Date.now() + 2 * UNAVAILABLE_GIT_ROOT_MS);
  });
});
