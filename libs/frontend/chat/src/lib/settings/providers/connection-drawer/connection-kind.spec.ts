import type { ProvidersConnection } from '@ptah-extension/core';
import {
  connectionDrawerTabs, connectionKind, geminiApiCardInput, type ConnectionKind, type GeminiApiCardContext,
} from './connection-kind';

type KindInput = Pick<ProvidersConnection, 'authMode' | 'custom'>;

describe('connectionKind', () => {
  it.each<KindInput>([
    { authMode: 'cli', custom: false },
    { authMode: 'oauth', custom: false },
    { authMode: 'custom', custom: true },
  ])('the native Gemini API id overrides $authMode and custom flags', (input) => {
    expect(connectionKind({ id: 'gemini-api', ...input })).toBe('api-key');
  });

  it.each<[string, KindInput, ConnectionKind]>([
    ['Claude subscription / GitHub Copilot (native CLI)', { authMode: 'cli', custom: false }, 'claude-cli'],
    ['Claude API / Kimi Code / Ollama Cloud (key)', { authMode: 'apiKey', custom: false }, 'api-key'],
    ['OpenAI Codex (sign-in)', { authMode: 'oauth', custom: false }, 'oauth'],
    ['Ollama (local, native)', { authMode: 'local-native', custom: false }, 'local'],
    ['LM Studio (local, proxied)', { authMode: 'local-proxy', custom: false }, 'local'],
    ['a draft custom endpoint', { authMode: 'custom', custom: false }, 'custom'],
  ])('%s → %s', (_name, connection, kind) => {
    expect(connectionKind(connection)).toBe(kind);
  });

  it('an unknown auth mode from the host falls back to api-key, so the drawer always has tabs', () => {
    const unknown = { authMode: 'passkey', custom: false } as unknown as KindInput;
    expect(connectionKind(unknown)).toBe('api-key');
    expect(connectionDrawerTabs(connectionKind(unknown)).map((tab) => tab.id)).toEqual(['overview', 'credentials', 'models']);
  });

  it.each<KindInput['authMode']>(['apiKey', 'local-native', 'local-proxy', 'oauth', 'cli'])(
    'a user-defined entry is custom whatever its auth mode (%s)',
    (authMode) => {
      expect(connectionKind({ authMode, custom: true })).toBe('custom');
    },
  );
});

describe('geminiApiCardInput', () => {
  const context: GeminiApiCardContext = {
    statusReadFailed: false, lastCheck: null, checking: false, isDriver: false, usedByCount: null, now: 1234,
  };

  it.each([
    ['missing', { hasKey: false }, false],
    ['saved', { hasKey: true }, false],
    ['unreadable', { hasKey: true, keyUnreadable: true }, false],
    ['unavailable', { hasKey: true, keyUnreadable: true }, true],
  ] as const)('maps key status to %s and preserves unknown usage', (keyStatus, connection, statusReadFailed) => {
    expect(geminiApiCardInput(connection, { ...context, statusReadFailed })).toEqual({
      keyStatus, keyHint: null, hostSupported: true, runtimeInstalled: false,
      lastCheck: null, checking: false, isDriver: false, usedByCount: null, now: context.now,
    });
  });

  const checkedAt = '2026-12-12T10:01:00.000Z';
  it.each([
    { status: 'verified', reason: null, latencyMs: 42, checkedAt },
    { status: 'failed', reason: 'method-unsupported', latencyMs: null, checkedAt },
  ] as const)('passes through the $status check and completed usage count', (lastCheck) => {
    expect(geminiApiCardInput(
      { hasKey: true, keyHint: 'sentinel-hint', runtimeInstalled: true, nativeUnavailable: true },
      { ...context, lastCheck, checking: true, isDriver: true, usedByCount: 0 },
    )).toEqual({
      keyStatus: 'saved', keyHint: 'sentinel-hint', hostSupported: false, runtimeInstalled: true,
      lastCheck, checking: true, isDriver: true, usedByCount: 0, now: context.now,
    });
  });
});

describe('connectionDrawerTabs', () => {
  const ids = (kind: ConnectionKind) => connectionDrawerTabs(kind).map((tab) => tab.id);

  it.each<ConnectionKind>(['api-key', 'oauth', 'local'])(
    '%s has Overview, Credentials and Models & Tiers, and no Accounts or Advanced tab',
    (kind) => {
      expect(ids(kind)).toEqual(['overview', 'credentials', 'models']);
    },
  );

  it('claude-cli puts Accounts second, after Overview, and has no Advanced tab', () => {
    expect(ids('claude-cli')).toEqual(['overview', 'accounts', 'credentials', 'models']);
    expect(connectionDrawerTabs('claude-cli')[1].label).toBe('Accounts');
  });

  it('custom adds the Advanced tab last', () => {
    expect(ids('custom')).toEqual(['overview', 'credentials', 'models', 'advanced']);
  });

  it('labels the tabs as the drawer shows them, with none disabled', () => {
    const tabs = connectionDrawerTabs('custom');
    expect(tabs.map((tab) => tab.label)).toEqual(['Overview & Used By', 'Credentials', 'Models & Tiers', 'Advanced']);
    expect(tabs.some((tab) => tab.disabled)).toBe(false);
  });
});
