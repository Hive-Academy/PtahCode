import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  AuthStateService, ClaudeAmbientStatusService, CodexReadinessService,
  ProvidersSettingsStateService, VSCodeService,
  type ClaudeAmbientStatusView, type CodexReadinessView,
  type ProvidersSettingsSection,
} from '@ptah-extension/core';
import type { CliDetectionResult } from '@ptah-extension/shared';
import { ProviderReadinessStore } from './provider-readiness.store';

const row: CliDetectionResult = {
  cli: 'claude', installed: true, path: '/bin/claude', version: '2.1', messagingMode: 'none',
};
const detection: ProvidersSettingsSection<readonly CliDetectionResult[]> = {
  status: 'ready', data: [row], error: null,
};
const connected: ClaudeAmbientStatusView = {
  status: 'ready', result: { state: 'connected', checkedAt: null },
  localFailure: false, transportTimeout: false,
};
const timeout: ClaudeAmbientStatusView = {
  status: 'ready', result: { state: 'unknown', reason: 'timeout', checkedAt: null },
  localFailure: false, transportTimeout: false,
};
const signedIn: CodexReadinessView = {
  status: 'ready', result: {
    binary: { state: 'found', path: '/bin/codex', version: '1', source: 'installed' },
    signIn: { outcome: 'signed-in' }, checkedAt: '2026-01-01T00:00:00.000Z',
  }, localFailure: false, transportTimeout: false,
};
const codexTimeout: CodexReadinessView = {
  ...signedIn, result: { ...signedIn.result!, signIn: { outcome: 'timeout' } },
};

describe('ProviderReadinessStore', () => {
  const ambientView = signal<ClaudeAmbientStatusView>(connected);
  const codexView = signal<CodexReadinessView>(signedIn);
  let redetectClis: jest.Mock;
  let claudeRead: jest.Mock;
  let codexRead: jest.Mock;
  let refreshAuthStatus: jest.Mock;
  const sessionRow = signal<{ installed: boolean; authenticated: boolean; signInHint: string } | null>(null);
  const otherRows = signal<Record<string, { installed: boolean; authenticated: boolean; signInHint: string }>>({});

  function create(isElectron = true): ProviderReadinessStore {
    ambientView.set(connected);
    codexView.set(signedIn);
    redetectClis = jest.fn().mockResolvedValue(true);
    claudeRead = jest.fn().mockResolvedValue(undefined);
    codexRead = jest.fn().mockResolvedValue(undefined);
    refreshAuthStatus = jest.fn().mockResolvedValue(true);
    // The host answered with rows: a mount read needs no follow-up. Tests of
    // a cold start (no rows at all) clear this.
    otherRows.set({ 'copilot-cli': { installed: false, authenticated: false, signInHint: 'run copilot' } });
    TestBed.configureTestingModule({
      providers: [
        { provide: VSCodeService, useValue: { isElectron } },
        { provide: ProvidersSettingsStateService, useValue: {
          cliDetection: signal(detection), redetectClis,
        } },
        { provide: ClaudeAmbientStatusService, useValue: { view: ambientView, read: claudeRead } },
        { provide: CodexReadinessService, useValue: { view: codexView, read: codexRead } },
        { provide: AuthStateService, useValue: {
          isLoading: signal(false), isLoaded: signal(true),
          persistedAuthMethod: signal('thirdParty'), persistedProviderId: signal('openai-codex'),
          availableProviders: signal([]), refreshAuthStatus,
          providerSessionRow: (id: string | null) =>
            id === 'antigravity-cli' ? sessionRow() : (id && otherRows()[id]) || null,
        } },
      ],
    });
    return TestBed.inject(ProviderReadinessStore);
  }

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { TestBed.resetTestingModule(); jest.useRealTimers(); });

  it('joins concurrent mounts and reads again on a later mount (AC 5.9)', async () => {
    const store = create();
    const first = store.refresh('mount');
    const second = store.refresh('mount');
    expect(second).toBe(first);
    await first;
    await store.refresh('mount');
    expect(redetectClis).toHaveBeenCalledTimes(2);
    expect(claudeRead).toHaveBeenCalledTimes(2);
    expect(codexRead).toHaveBeenCalledTimes(2);
    expect(store.rechecking()).toBe(false);
  });

  it('reads the provider-session rows exactly once per mount, without raising rechecking()', async () => {
    const store = create();
    let release!: () => void;
    refreshAuthStatus.mockImplementation(() => new Promise<boolean>((resolve) => {
      release = () => {
        otherRows.set({ 'kimi-cli': { installed: true, authenticated: true, signInHint: 'run kimi' } });
        resolve(true);
      };
    }));
    const first = store.refresh('mount');
    const second = store.refresh('mount');
    expect(second).toBe(first);
    expect(refreshAuthStatus).toHaveBeenCalledTimes(1);
    expect(store.rechecking()).toBe(false);
    expect(store.kimi().state).toBe('checking');
    release();
    await first;
    expect(refreshAuthStatus).toHaveBeenCalledTimes(1);
    expect(store.kimi().state).toBe('ready');
    otherRows.set({});
  });

  it('shows a missing session row as checking through the mount follow-ups, then error if still missing', async () => {
    const store = create();
    otherRows.set({});
    expect(store.copilot().state).toBe('checking');
    expect(store.antigravity().state).toBe('checking');
    const mount = store.refresh('mount');
    await jest.advanceTimersByTimeAsync(0);
    expect(store.copilot().state).toBe('checking');
    await jest.advanceTimersByTimeAsync(5_000);
    expect(store.copilot().state).toBe('checking');
    await jest.advanceTimersByTimeAsync(5_000);
    await mount;
    expect(refreshAuthStatus).toHaveBeenCalledTimes(3);
    expect(store.copilot()).toMatchObject({ state: 'error', errorCause: 'local' });
  });

  it('follows up a cold-start mount read without rows and shows the rows once the host has them', async () => {
    const store = create();
    otherRows.set({});
    refreshAuthStatus
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(async () => {
        otherRows.set({ 'kimi-cli': { installed: true, authenticated: true, signInHint: 'run kimi' } });
        return true;
      });
    const mount = store.refresh('mount');
    await jest.advanceTimersByTimeAsync(0);
    expect(store.kimi().state).toBe('checking');
    await jest.advanceTimersByTimeAsync(5_000);
    await mount;
    expect(refreshAuthStatus).toHaveBeenCalledTimes(2);
    expect(store.kimi().state).toBe('ready');
    expect(store.copilot()).toMatchObject({ state: 'error' });
    otherRows.set({});
  });

  it('follows up a cold-start Re-check without rows too', async () => {
    const store = create();
    otherRows.set({});
    refreshAuthStatus
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(async () => {
        otherRows.set({ 'kimi-cli': { installed: true, authenticated: true, signInHint: 'run kimi' } });
        return true;
      });
    const recheck = store.recheckProvider('kimi-cli');
    await jest.advanceTimersByTimeAsync(0);
    expect(store.kimi().state).toBe('checking');
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(recheck).resolves.toBe(true);
    otherRows.set({});
  });

  it('a Re-check ends a mount waiting in its follow-up delay at once', async () => {
    const store = create();
    otherRows.set({});
    const mount = store.refresh('mount');
    await jest.advanceTimersByTimeAsync(0);
    refreshAuthStatus.mockImplementationOnce(async () => {
      otherRows.set({ 'kimi-cli': { installed: true, authenticated: true, signInHint: 'run kimi' } });
      return true;
    });
    await store.recheckProvider('kimi-cli');
    await mount;
    expect(store.kimi().state).toBe('ready');
    otherRows.set({});
  });

  it('a silent poll does not cut a mount follow-up short', async () => {
    const store = create();
    otherRows.set({});
    const mount = store.refresh('mount');
    await jest.advanceTimersByTimeAsync(0);
    await store.recheckProvider('kimi-cli', { silent: true });
    expect(store.kimi().state).toBe('checking');
    await jest.advanceTimersByTimeAsync(10_000);
    await mount;
    expect(store.kimi().state).toBe('error');
  });

  it('reports a failed silent poll when no session row is known', async () => {
    const store = create();
    otherRows.set({});
    refreshAuthStatus.mockResolvedValue(false);
    await store.recheckProvider('kimi-cli', { silent: true });
    expect(store.kimi().state).toBe('error');
  });

  it('keeps the last verdict on a failed silent poll while a row is known', async () => {
    const store = create();
    otherRows.set({ 'kimi-cli': { installed: true, authenticated: false, signInHint: 'run kimi' } });
    refreshAuthStatus.mockResolvedValue(false);
    await store.recheckProvider('kimi-cli', { silent: true });
    expect(store.kimi().state).toBe('signed-out');
    otherRows.set({});
  });

  it('shows a missing session row as error when the first read fails', async () => {
    const store = create();
    refreshAuthStatus.mockResolvedValue(false);
    await store.refresh('mount');
    expect(store.kimi().state).toBe('error');
  });

  it('derives Antigravity from its status row and re-reads it on Re-check', async () => {
    const store = create();
    sessionRow.set({ installed: true, authenticated: false, signInHint: 'run agy' });
    expect(store.antigravity().state).toBe('signed-out');
    refreshAuthStatus.mockImplementation(async () => {
      sessionRow.set({ installed: true, authenticated: true, signInHint: 'run agy' });
      return true;
    });
    await store.refresh('recheck');
    expect(refreshAuthStatus).toHaveBeenCalled();
    expect(store.antigravity().state).toBe('ready');
    expect(store.rechecking()).toBe(false);
    sessionRow.set(null);
  });

  it('derives Copilot and Kimi from their own status rows (A1)', () => {
    const store = create();
    otherRows.set({
      'copilot-cli': { installed: false, authenticated: false, signInHint: 'run copilot' },
      'kimi-cli': { installed: true, authenticated: true, signInHint: 'run kimi' },
    });
    expect(store.copilot().state).toBe('missing');
    expect(store.kimi().state).toBe('ready');
    expect(store.readiness('copilot-cli')).toBe(store.copilot());
    expect(store.readiness('claude-cli')).toBe(store.claude());
    otherRows.set({});
  });

  it('recheckProvider re-reads only the auth status for a provider session and reports sign-in', async () => {
    const store = create();
    otherRows.set({ 'kimi-cli': { installed: true, authenticated: false, signInHint: 'run kimi' } });
    refreshAuthStatus.mockImplementation(async () => {
      otherRows.set({ 'kimi-cli': { installed: true, authenticated: true, signInHint: 'run kimi' } });
      return true;
    });
    await expect(store.recheckProvider('kimi-cli')).resolves.toBe(true);
    expect(refreshAuthStatus).toHaveBeenCalledTimes(1);
    expect(redetectClis).not.toHaveBeenCalled();
    expect(codexRead).not.toHaveBeenCalled();
    otherRows.set({});
  });

  it('a user recheck of a provider session raises rechecking(); a silent poll does not', async () => {
    const store = create();
    otherRows.set({ 'kimi-cli': { installed: true, authenticated: false, signInHint: 'run kimi' } });
    let release!: () => void;
    refreshAuthStatus.mockImplementation(() => new Promise<boolean>((resolve) => { release = () => resolve(true); }));
    const user = store.recheckProvider('kimi-cli');
    expect(store.rechecking()).toBe(true);
    release();
    await user;
    expect(store.rechecking()).toBe(false);
    const silent = store.recheckProvider('kimi-cli', { silent: true });
    expect(store.rechecking()).toBe(false);
    expect(store.kimi().state).toBe('signed-out');
    release();
    await silent;
    expect(store.rechecking()).toBe(false);
    otherRows.set({});
  });

  it('a silent Claude poll re-reads without raising rechecking()', async () => {
    const store = create();
    let release!: () => void;
    claudeRead.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    const pending = store.recheckProvider('claude-cli', { silent: true });
    await Promise.resolve();
    expect(store.rechecking()).toBe(false);
    release();
    await expect(pending).resolves.toBe(true);
    expect(claudeRead).toHaveBeenCalledWith(true, 'recheck');
    const user = store.recheckProvider('claude-cli');
    expect(store.rechecking()).toBe(true);
    release();
    await user;
    expect(store.rechecking()).toBe(false);
  });

  it('a silent Claude poll keeps the signed-out verdict on screen while it reads, then publishes', async () => {
    const store = create();
    const signedOut = { ...connected, result: { state: 'signed-out', checkedAt: null } } as ClaudeAmbientStatusView;
    ambientView.set(signedOut);
    expect(store.claude().state).toBe('signed-out');
    let release!: () => void;
    claudeRead.mockImplementation(() => {
      // The real reader publishes `checking` as soon as it starts.
      ambientView.set({ ...signedOut, status: 'checking' });
      return new Promise<void>((resolve) => { release = () => { ambientView.set(connected); resolve(); }; });
    });
    const poll = store.recheckProvider('claude-cli', { silent: true });
    await Promise.resolve();
    expect(store.claude().state).toBe('signed-out');
    // A second poll joins the running one instead of superseding it.
    const second = store.recheckProvider('claude-cli', { silent: true });
    expect(claudeRead).toHaveBeenCalledTimes(1);
    release();
    await expect(poll).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(store.claude().state).toBe('ready');
  });

  it('a visible Claude Re-check during a silent poll shows checking at once', async () => {
    const store = create();
    const signedOut = { ...connected, result: { state: 'signed-out', checkedAt: null } } as ClaudeAmbientStatusView;
    ambientView.set(signedOut);
    claudeRead.mockImplementation(() => {
      ambientView.set({ ...signedOut, status: 'checking' });
      return new Promise<void>(() => undefined);
    });
    void store.recheckProvider('claude-cli', { silent: true });
    await Promise.resolve();
    expect(store.claude().state).toBe('signed-out');
    void store.recheckProvider('claude-cli');
    expect(store.claude().state).toBe('checking');
  });

  it('a superseded session read still awaiting its RPC does not hold the cards on checking', async () => {
    const store = create();
    otherRows.set({});
    const releases: Array<() => void> = [];
    refreshAuthStatus.mockImplementation(() => new Promise<boolean>((resolve) => {
      releases.push(() => resolve(true));
    }));
    const mount = store.refresh('mount');
    await jest.advanceTimersByTimeAsync(0);
    const sessionReadsBefore = releases.length;
    const recheck = store.recheckProvider('kimi-cli');
    await jest.advanceTimersByTimeAsync(0);
    // The Re-check (newest) gets rows; the mount's RPC is still pending.
    otherRows.set({ 'kimi-cli': { installed: true, authenticated: false, signInHint: 'run kimi' } });
    releases[sessionReadsBefore]();
    await recheck;
    expect(store.kimi().state).toBe('signed-out');
    expect(store.copilot().state).toBe('error');
    for (const release of releases.slice(0, sessionReadsBefore)) release();
    await jest.advanceTimersByTimeAsync(10_000);
    await mount;
    otherRows.set({});
  });

  it('recheckProvider re-reads only Claude for Claude and resolves false while signed out', async () => {
    const store = create();
    ambientView.set({ ...connected, result: { state: 'signed-out', checkedAt: null } } as ClaudeAmbientStatusView);
    await expect(store.recheckProvider('claude-cli')).resolves.toBe(false);
    expect(claudeRead).toHaveBeenCalledWith(true, 'recheck');
    expect(codexRead).not.toHaveBeenCalled();
    expect(refreshAuthStatus).not.toHaveBeenCalled();
  });

  it('recheckProvider resolves true once Codex is signed in, and false off Electron', async () => {
    await expect(create().recheckProvider('openai-codex')).resolves.toBe(true);
    expect(codexRead).toHaveBeenCalledWith(true, 'recheck');
    TestBed.resetTestingModule();
    await expect(create(false).recheckProvider('openai-codex')).resolves.toBe(false);
  });

  it('keeps the last Antigravity row when the Re-check read fails', async () => {
    const store = create();
    sessionRow.set({ installed: true, authenticated: true, signInHint: 'run agy' });
    refreshAuthStatus.mockResolvedValue(false);
    await store.refresh('recheck');
    expect(store.antigravity().state).toBe('ready');
    sessionRow.set(null);
  });

  it('marks Antigravity "could not check" when the Re-check read fails with no row', async () => {
    const store = create();
    sessionRow.set(null);
    refreshAuthStatus.mockResolvedValue(false);
    await store.refresh('recheck');
    expect(store.antigravity().state).toBe('error');
  });

  it('keeps selection unconfirmed when refresh returns false after an earlier load', async () => {
    const store = create();
    store.markSelectionNotConfirmed();
    refreshAuthStatus.mockResolvedValue(false);
    expect(await store.retrySelection()).toBe(false);
    expect(store.selection().kind).toBe('not-confirmed');
  });

  it('keeps slow visible while a Claude follow-up read is pending', async () => {
    const store = create();
    let finishFollowUp!: () => void;
    claudeRead.mockImplementationOnce(async () => { ambientView.set(timeout); })
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishFollowUp = resolve; }))
      .mockImplementationOnce(async () => { ambientView.set(timeout); });
    const cycle = store.refresh('mount');
    await Promise.resolve(); await Promise.resolve();
    expect(store.claude().state).toBe('slow');
    ambientView.set({ ...timeout, status: 'checking' });
    await jest.advanceTimersByTimeAsync(5_000);
    expect(store.claude().state).toBe('slow');
    ambientView.set(timeout);
    finishFollowUp();
    await jest.advanceTimersByTimeAsync(5_000);
    await cycle;
    expect(store.claude()).toMatchObject({ state: 'error', errorCause: 'timeout' });
  });

  it('turns a rejected core read into a terminal local error', async () => {
    const store = create();
    codexView.set({ ...signedIn, status: 'checking' });
    codexRead.mockRejectedValue(new Error('read failed'));
    await store.refresh('mount');
    expect(store.codex()).toMatchObject({ state: 'error', errorCause: 'local' });
    expect(store.claude().state).toBe('ready');
  });

  it('runs at most two 5 s fresh Claude follow-ups then settles', async () => {
    const store = create();
    claudeRead.mockImplementationOnce(async () => { ambientView.set(timeout); })
      .mockImplementationOnce(async () => { ambientView.set(timeout); })
      .mockImplementationOnce(async () => { ambientView.set(connected); });
    const cycle = store.refresh('mount');
    await Promise.resolve(); await Promise.resolve();
    expect(store.claude().state).toBe('slow');
    await jest.advanceTimersByTimeAsync(10_000);
    await cycle;
    expect(claudeRead.mock.calls).toEqual([
      [false, 'mount'], [true, 'follow-up'], [true, 'follow-up'],
    ]);
    expect(store.claude().state).toBe('ready');
  });

  it('makes three timeouts terminal with no fourth probe', async () => {
    const store = create();
    claudeRead.mockImplementation(async () => { ambientView.set(timeout); });
    const cycle = store.refresh('mount');
    await Promise.resolve(); await Promise.resolve();
    await jest.advanceTimersByTimeAsync(10_000);
    await cycle;
    expect(store.claude()).toMatchObject({ state: 'error', errorCause: 'timeout' });
    await jest.advanceTimersByTimeAsync(120_000);
    expect(claudeRead).toHaveBeenCalledTimes(3);
  });

  it('recheck timeout is terminal and rechecking only lasts for recheck', async () => {
    const store = create();
    codexRead.mockImplementation(async () => { codexView.set(codexTimeout); });
    const cycle = store.recheckCodex();
    expect(store.rechecking()).toBe(true);
    await cycle;
    expect(store.rechecking()).toBe(false);
    expect(store.codex()).toMatchObject({ state: 'error', errorCause: 'timeout' });
    expect(codexRead.mock.calls).toEqual([[true, 'recheck']]);
  });

  it('keeps Codex readiness when Claude fails (AC 1.7)', async () => {
    const store = create();
    claudeRead.mockImplementation(async () => { ambientView.set({
      ...connected, result: null, localFailure: true,
    }); });
    await store.refresh('mount');
    expect(store.claude().state).toBe('error');
    expect(store.codex().state).toBe('ready');
    expect(store.chosen().readiness?.state).toBe('ready');
  });

  it('makes no calls outside Electron (AC 6.2)', async () => {
    const store = create(false);
    await store.refresh('mount');
    await store.refresh('recheck');
    await store.recheckCodex();
    expect(redetectClis).not.toHaveBeenCalled();
    expect(claudeRead).not.toHaveBeenCalled();
    expect(codexRead).not.toHaveBeenCalled();
  });
});
