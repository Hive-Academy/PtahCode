/**
 * CodexAuthService Tests
 *
 * Covers:
 * - API key resolution (snake_case + SCREAMING_CASE fallback)
 * - OAuth access token resolution
 * - API endpoint selection (explicit override, ApiKey mode, OAuth with/without user endpoint)
 * - Header construction and error surface when unauthenticated
 * - Token staleness detection with frozen clock
 * - 5-second disk read cache behavior + clearCache invalidation
 * - getTokenStatus for UI warning badge rendering
 */

import 'reflect-metadata';
import { freezeTime, type FrozenClock } from '@ptah-extension/shared/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { MockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { CodexAuthService } from './codex-auth.service';
import { CodexHomeResolver } from './codex-home-resolver';
import { resolve } from 'node:path';
import type { CodexAuthFile } from './codex-provider.types';
import { type SdkAdapterEvents } from '@ptah-extension/agent-sdk';

// -----------------------------------------------------------------------------
// node:fs/promises mock — codex-auth reads ~/.codex/auth.json directly.
// This is an APPROVED EXCEPTION per the service's own file header: no
// platform abstraction is used for the auth file read.
// -----------------------------------------------------------------------------

jest.mock('node:fs/promises', () => ({
  readFile: jest.fn(),
}));

jest.mock('node:fs', () => ({
  watch: jest.fn(),
  existsSync: jest.fn(() => true),
}));

import { readFile } from 'node:fs/promises';
import { watch, existsSync } from 'node:fs';

const mockedWatch = watch as jest.MockedFunction<typeof watch>;
const mockedExistsSync = existsSync as jest.MockedFunction<typeof existsSync>;

const mockedReadFile = readFile as jest.MockedFunction<typeof readFile>;

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function enoent(path = '~/.codex/auth.json'): NodeJS.ErrnoException {
  const err = new Error(
    `ENOENT: no such file or directory, open '${path}'`,
  ) as NodeJS.ErrnoException;
  err.code = 'ENOENT';
  return err;
}

function seedAuthFile(auth: unknown): void {
  // Cast to `never` — readFile has overloads; the mock is used in string mode.
  mockedReadFile.mockResolvedValue(JSON.stringify(auth) as never);
}

function seedAuthFileSequence(...files: Array<CodexAuthFile | Error>): void {
  mockedReadFile.mockReset();
  for (const entry of files) {
    if (entry instanceof Error) {
      mockedReadFile.mockRejectedValueOnce(entry);
    } else {
      mockedReadFile.mockResolvedValueOnce(JSON.stringify(entry) as never);
    }
  }
}

// Frozen time anchor matching the ~1 hour OAuth token window.
const ANCHOR = '2026-04-24T12:00:00.000Z';

function isoMinutesAgo(minutes: number, nowMs: number): string {
  return new Date(nowMs - minutes * 60 * 1000).toISOString();
}

/**
 * A syntactically real JWT (header.payload.signature, base64url) whose payload
 * carries an `exp` claim `offsetSeconds` from the frozen clock. Signature is a
 * placeholder — nothing verifies it, by design.
 */
function jwtExpiringInSeconds(offsetSeconds: number, nowMs: number): string {
  const encode = (value: unknown): string =>
    Buffer.from(JSON.stringify(value), 'utf-8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return [
    encode({ alg: 'RS256', typ: 'JWT' }),
    encode({ exp: Math.floor(nowMs / 1000) + offsetSeconds }),
    'sig',
  ].join('.');
}

// -----------------------------------------------------------------------------
// Suite
// -----------------------------------------------------------------------------

describe('CodexAuthService', () => {
  let service: CodexAuthService;
  let logger: ReturnType<typeof createMockLogger>;
  let workspaceProvider: MockWorkspaceProvider;
  let clock: FrozenClock;
  let mockEvents: { emitAuthFileChanged: jest.Mock };

  beforeEach(() => {
    mockedReadFile.mockReset();
    mockedWatch.mockReset();
    mockedExistsSync.mockReset();
    mockedExistsSync.mockReturnValue(true);
    logger = createMockLogger();
    workspaceProvider = createMockWorkspaceProvider();
    mockEvents = { emitAuthFileChanged: jest.fn() };
    clock = freezeTime(ANCHOR);
    service = new CodexAuthService(
      logger as unknown as Logger,
      workspaceProvider,
      mockEvents as unknown as SdkAdapterEvents,
      new CodexHomeResolver(resolve('synthetic-auth-home')),
    );
  });

  afterEach(() => {
    clock.restore();
  });

  // ---------------------------------------------------------------------------
  // isAuthenticated
  // ---------------------------------------------------------------------------
  it('preserves the facade behavior with real lowercase ChatGPT auth.json fields', async () => {
    seedAuthFile({
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: {
        access_token: 'synthetic-access',
        refresh_token: 'synthetic-refresh',
        id_token: 'synthetic-id',
        account_id: null,
      },
      last_refresh: new Date().toISOString(),
      api_base_url: null,
    });
    expect(await service.isAuthenticated()).toBe(true);
    expect(await service.getTokenStatus()).toEqual({
      authenticated: true,
      stale: false,
    });
  });

  it('uses the injected Codex home for reads, writes, and watching', async () => {
    seedAuthFile({ openai_api_key: 'fake' });
    await service.isAuthenticated();
    expect(mockedReadFile).toHaveBeenCalledWith(
      resolve('synthetic-auth-home', 'auth.json'),
      'utf-8',
    );
    service.startWatchingAuthFile();
    expect(mockedWatch).toHaveBeenCalledWith(
      resolve('synthetic-auth-home'),
      expect.any(Function),
    );
  });

  describe('isAuthenticated', () => {
    it('returns true when openai_api_key (snake_case) is present', async () => {
      seedAuthFile({ openai_api_key: 'sk-live-abcd' });
      await expect(service.isAuthenticated()).resolves.toBe(true);
    });

    it('returns true when OPENAI_API_KEY (legacy SCREAMING_CASE) is present', async () => {
      seedAuthFile({ OPENAI_API_KEY: 'sk-legacy-zzz' });
      await expect(service.isAuthenticated()).resolves.toBe(true);
    });

    it('returns true when OAuth access_token is present without api key', async () => {
      seedAuthFile({
        auth_mode: 'Chatgpt',
        tokens: { access_token: 'oauth-access' },
        last_refresh: ANCHOR,
      });
      await expect(service.isAuthenticated()).resolves.toBe(true);
    });

    it('returns false when auth file has neither API key nor access_token', async () => {
      seedAuthFile({ auth_mode: 'ApiKey', tokens: {} });
      await expect(service.isAuthenticated()).resolves.toBe(false);
    });

    it('returns false when auth file is missing (ENOENT)', async () => {
      mockedReadFile.mockRejectedValue(enoent());
      await expect(service.isAuthenticated()).resolves.toBe(false);
    });

    it('returns false when auth file is invalid JSON', async () => {
      mockedReadFile.mockResolvedValue('not-json{' as never);
      await expect(service.isAuthenticated()).resolves.toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // getTokenStatus
  // ---------------------------------------------------------------------------
  describe('getTokenStatus', () => {
    it('reports authenticated + fresh for API key mode (never expires)', async () => {
      seedAuthFile({ openai_api_key: 'sk-live' });
      await expect(service.getTokenStatus()).resolves.toEqual({
        authenticated: true,
        stale: false,
      });
    });

    it('reports authenticated + fresh for recently refreshed OAuth token', async () => {
      seedAuthFile({
        tokens: { access_token: 'oauth' },
        last_refresh: isoMinutesAgo(10, clock.now),
      });
      await expect(service.getTokenStatus()).resolves.toEqual({
        authenticated: true,
        stale: false,
      });
    });

    it('reports authenticated + stale when OAuth token exceeds 50min window', async () => {
      seedAuthFile({
        tokens: { access_token: 'oauth' },
        last_refresh: isoMinutesAgo(55, clock.now),
      });
      await expect(service.getTokenStatus()).resolves.toEqual({
        authenticated: true,
        stale: true,
      });
    });

    it('reports authenticated + stale when last_refresh is missing', async () => {
      seedAuthFile({ tokens: { access_token: 'oauth' } });
      await expect(service.getTokenStatus()).resolves.toEqual({
        authenticated: true,
        stale: true,
      });
    });

    it('reports authenticated + stale when last_refresh is unparseable', async () => {
      seedAuthFile({
        tokens: { access_token: 'oauth' },
        last_refresh: 'not-a-date',
      });
      await expect(service.getTokenStatus()).resolves.toEqual({
        authenticated: true,
        stale: true,
      });
    });

    it('reports unauthenticated when auth file is missing', async () => {
      mockedReadFile.mockRejectedValue(enoent());
      await expect(service.getTokenStatus()).resolves.toEqual({
        authenticated: false,
        stale: false,
      });
    });

    it('reports unauthenticated when no api key and no access_token', async () => {
      seedAuthFile({ auth_mode: 'ApiKey', tokens: {} });
      await expect(service.getTokenStatus()).resolves.toEqual({
        authenticated: false,
        stale: false,
      });
    });

    // -------------------------------------------------------------------------
    // TASK_2026_342 — the token's own `exp` outranks the last_refresh heuristic.
    // The specs above use OPAQUE tokens, so they still exercise the fallback.
    // -------------------------------------------------------------------------

    it('reports FRESH for a JWT whose exp is days away despite an ancient last_refresh', async () => {
      // The measured real file: chatgpt auth_mode, no API key, last_refresh 20h
      // old, access_token valid for another 9 days. The 50-minute rule alone
      // reported this as stale on every single status response for a session.
      seedAuthFile({
        auth_mode: 'Chatgpt',
        tokens: { access_token: jwtExpiringInSeconds(9 * 86_400, clock.now) },
        last_refresh: isoMinutesAgo(20 * 60, clock.now),
      });
      await expect(service.getTokenStatus()).resolves.toEqual({
        authenticated: true,
        stale: false,
      });
    });

    it('reports STALE for a JWT whose exp is in the past despite a fresh last_refresh', async () => {
      seedAuthFile({
        auth_mode: 'Chatgpt',
        tokens: { access_token: jwtExpiringInSeconds(-60, clock.now) },
        last_refresh: isoMinutesAgo(1, clock.now),
      });
      await expect(service.getTokenStatus()).resolves.toEqual({
        authenticated: true,
        stale: true,
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Auth file watcher
  // ---------------------------------------------------------------------------
  describe('auth file watcher', () => {
    interface FakeWatcher {
      on: jest.Mock;
      close: jest.Mock;
    }
    let fakeWatcher: FakeWatcher;
    let watchCallback: (event: string, filename: string | null) => void;

    beforeEach(() => {
      fakeWatcher = { on: jest.fn(), close: jest.fn() };
      mockedWatch.mockImplementation(((
        _path: unknown,
        cb: (e: string, f: string | null) => void,
      ) => {
        watchCallback = cb;
        return fakeWatcher as unknown as ReturnType<typeof watch>;
      }) as never);
    });

    it('watches the ~/.codex directory and is idempotent', () => {
      service.startWatchingAuthFile();
      service.startWatchingAuthFile();
      expect(mockedWatch).toHaveBeenCalledTimes(1);
      const watchedDir = mockedWatch.mock.calls[0][0] as string;
      expect(watchedDir).toBe(resolve('synthetic-auth-home'));
    });

    it('skips watching when ~/.codex does not exist', () => {
      mockedExistsSync.mockReturnValue(false);
      service.startWatchingAuthFile();
      expect(mockedWatch).not.toHaveBeenCalled();
    });

    it('retries watching when the default home appears after an earlier start', () => {
      mockedExistsSync.mockReturnValue(false);
      service.startWatchingAuthFile();
      mockedExistsSync.mockReturnValue(true);
      service.startWatchingAuthFile();
      expect(mockedWatch).toHaveBeenCalledTimes(1);
      service.stopWatchingAuthFile();
      expect(fakeWatcher.close).toHaveBeenCalledTimes(1);
    });

    it('closes the watcher on stopWatchingAuthFile', () => {
      service.startWatchingAuthFile();
      service.stopWatchingAuthFile();
      expect(fakeWatcher.close).toHaveBeenCalledTimes(1);
    });

    it('emits authFileChanged (debounced) when auth.json changes', () => {
      service.startWatchingAuthFile();
      watchCallback('change', 'auth.json');
      watchCallback('change', 'auth.json'); // coalesced by debounce
      jest.advanceTimersByTime(300);
      expect(mockEvents.emitAuthFileChanged).toHaveBeenCalledTimes(1);
      expect(mockEvents.emitAuthFileChanged).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: 'openai-codex' }),
      );
    });

    it('ignores changes to unrelated files in ~/.codex', () => {
      service.startWatchingAuthFile();
      watchCallback('change', 'config.toml');
      jest.advanceTimersByTime(300);
      expect(mockEvents.emitAuthFileChanged).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Cache behavior (5s TTL)
  // ---------------------------------------------------------------------------
  describe('cache / clearCache', () => {
    it('re-uses cached auth file within 5 seconds', async () => {
      seedAuthFile({ openai_api_key: 'sk-live' });
      await service.isAuthenticated();
      await service.isAuthenticated();
      clock.advanceBy(4_000);
      await service.isAuthenticated();
      expect(mockedReadFile).toHaveBeenCalledTimes(1);
    });

    it('re-reads from disk after 5s TTL expires', async () => {
      seedAuthFileSequence(
        { openai_api_key: 'sk-first' },
        { openai_api_key: 'sk-second' },
      );
      await service.isAuthenticated();
      clock.advanceBy(5_001);
      await service.isAuthenticated();
      expect(mockedReadFile).toHaveBeenCalledTimes(2);
    });

    it('clearCache() resets to read fresh data even when inside the 5s TTL', async () => {
      seedAuthFileSequence(
        { openai_api_key: 'sk-first' },
        { openai_api_key: 'sk-second' },
      );
      await service.isAuthenticated();
      clock.advanceBy(1_000); // still well inside TTL
      service.clearCache();
      await service.isAuthenticated();
      expect(mockedReadFile).toHaveBeenCalledTimes(2);
    });

    it('drops the cache automatically when readFile fails after a prior success', async () => {
      seedAuthFileSequence({ openai_api_key: 'sk-first' }, enoent(), {
        openai_api_key: 'sk-second',
      });

      await service.isAuthenticated(); // fills cache
      clock.advanceBy(5_001); // invalidate TTL
      await service.isAuthenticated(); // ENOENT → cache cleared
      clock.advanceBy(100); // well inside any new TTL window
      await expect(service.isAuthenticated()).resolves.toBe(true);
      expect(mockedReadFile).toHaveBeenCalledTimes(3);
    });
  });
});
