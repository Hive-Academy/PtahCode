import type { ClaudeAmbientStatusView, CodexReadinessView, ProvidersSettingsSection } from '@ptah-extension/core';
import { CLI_SETUP_PROVIDER_IDS, type CliDetectionResult } from '@ptah-extension/shared';
import {
  deriveClaudeReadiness, deriveCodexReadiness, deriveSelection, deriveChosen,
  deriveProviderSessionReadiness, isProviderSessionKind, PROVIDER_SESSION_KINDS,
} from './provider-readiness.derive';

const row: CliDetectionResult = {
  cli: 'claude', installed: true, path: '/bin/claude', version: '2.1.0', messagingMode: 'none',
};
const detection: ProvidersSettingsSection<readonly CliDetectionResult[]> = {
  status: 'ready', data: [row], error: null,
};
const ambient = (result: ClaudeAmbientStatusView['result'],
  extra: Partial<ClaudeAmbientStatusView> = {}): ClaudeAmbientStatusView =>
  ({ status: 'ready', result, localFailure: false, transportTimeout: false, ...extra });
const codex = (result: CodexReadinessView['result'],
  extra: Partial<CodexReadinessView> = {}): CodexReadinessView =>
  ({ status: 'ready', result, localFailure: false, transportTimeout: false, ...extra });
const found = { state: 'found' as const, path: '/bin/codex', version: '1.0', source: 'bundled' as const };
const response = (outcome: 'signed-in' | 'signed-out' | 'stale' | 'timeout' | 'unreadable') =>
  ({ binary: found, signIn: { outcome }, checkedAt: '2026-01-01T00:00:00.000Z' });

describe('provider readiness derivation', () => {
  it.each([
    ['unloaded', { ...detection, status: 'unloaded' as const, data: null }, ambient({ state: 'connected', checkedAt: null }), 'checking'],
    ['loading', { ...detection, status: 'loading' as const, data: null }, ambient({ state: 'connected', checkedAt: null }), 'checking'],
    ['missing', { ...detection, data: [{ ...row, installed: false }] }, ambient({ state: 'connected', checkedAt: null }), 'missing'],
    ['ready', detection, ambient({ state: 'connected', checkedAt: null }), 'ready'],
    ['signed-out', detection, ambient({ state: 'signed-out', checkedAt: null }), 'signed-out'],
    ['timeout', detection, ambient({ state: 'unknown', reason: 'timeout', checkedAt: null }), 'error'],
    ['unreadable', detection, ambient({ state: 'unknown', reason: 'unreadable', checkedAt: null }), 'error'],
  ] as const)('derives Claude %s', (_label, rows, status, expected) => {
    expect(deriveClaudeReadiness({ detection: rows, ambient: status }).state).toBe(expected);
  });

  it('preserves Claude installed facts on auth failure and marks pending timeout slow', () => {
    const status = ambient({ state: 'unknown', reason: 'timeout', checkedAt: null });
    expect(deriveClaudeReadiness({ detection, ambient: status, retrying: true })).toMatchObject({
      state: 'slow', path: '/bin/claude', version: '2.1.0',
    });
  });

  it.each([
    ['uninstalled row with ambient timeout', { ...detection, data: [{ ...row, installed: false }] }, ambient({ state: 'unknown', reason: 'timeout', checkedAt: null })],
    ['uninstalled row with local failure', { ...detection, data: [{ ...row, installed: false }] }, ambient(null, { localFailure: true })],
    ['ambient cli-missing with detection error', { status: 'error' as const, data: null, error: 'Could not load this section. Retry.' as const }, ambient({ state: 'unknown', reason: 'cli-missing', checkedAt: null })],
  ])('(parity row 2) missing wins over error: %s', (_label, rows, status) => {
    expect(deriveClaudeReadiness({ detection: rows, ambient: status })).toMatchObject({
      state: 'missing', errorCause: null,
    });
  });

  it('(parity row 2) detection error gives a local error even when ambient is connected', () => {
    expect(deriveClaudeReadiness({
      detection: { status: 'error', data: null, error: 'Could not load this section. Retry.' },
      ambient: ambient({ state: 'connected', checkedAt: null }),
    })).toMatchObject({ state: 'error', errorCause: 'local', failedFact: 'binary' });
  });

  it('(parity row 2) absent Claude row gives a local error', () => {
    expect(deriveClaudeReadiness({
      detection: { ...detection, data: [] },
      ambient: ambient({ state: 'connected', checkedAt: null }),
    })).toMatchObject({ state: 'error', errorCause: 'local', failedFact: 'binary' });
  });

  it('(parity row 2) ambient local failure gives a local error', () => {
    expect(deriveClaudeReadiness({
      detection, ambient: ambient(null, { localFailure: true }),
    })).toMatchObject({ state: 'error', errorCause: 'local', failedFact: 'sign-in' });
  });

  it.each([
    ['signed-in', 'ready'], ['signed-out', 'signed-out'], ['stale', 'stale'],
    ['timeout', 'error'], ['unreadable', 'error'],
  ] as const)('derives Codex %s', (outcome, expected) => {
    expect(deriveCodexReadiness(codex(response(outcome)))).toMatchObject({
      state: expected, path: '/bin/codex', version: '1.0', source: 'bundled',
    });
  });

  it('distinguishes Codex binary missing, binary unknown and transport timeout', () => {
    expect(deriveCodexReadiness(codex({ ...response('signed-in'), binary: { state: 'missing' } })).state)
      .toBe('missing');
    expect(deriveCodexReadiness(codex({ ...response('signed-in'), binary: { state: 'unknown', reason: 'local' } })))
      .toMatchObject({ state: 'error', failedFact: 'binary', errorCause: 'local' });
    expect(deriveCodexReadiness(codex(null, { transportTimeout: true }), true)).toMatchObject({
      state: 'slow', failedFact: 'sign-in',
    });
  });

  it('derives selection and chosen provider without consulting the other provider', () => {
    const base = { isLoading: false, isLoaded: true, authMethod: 'thirdParty',
      providerId: 'openai-codex', availableProviders: [] };
    const selection = deriveSelection(base);
    expect(selection).toEqual({ kind: 'openai-codex' });
    expect(deriveChosen(selection,
      deriveClaudeReadiness({ detection, ambient: ambient(null, { localFailure: true }) }),
      deriveCodexReadiness(codex(response('signed-in')))).readiness?.state).toBe('ready');
    expect(deriveSelection({ ...base, isLoaded: false, isLoading: true })).toEqual({ kind: 'loading' });
    expect(deriveSelection({ ...base, isLoaded: false })).toEqual({ kind: 'unreadable' });
    expect(deriveSelection({ ...base, authMethod: 'apiKey' })).toEqual({
      kind: 'other', name: 'Anthropic API key',
    });
  });

  describe('provider-session (Antigravity) readiness', () => {
    const row = (installed: boolean, authenticated: boolean, version?: string) =>
      ({ installed, authenticated, signInHint: 'run agy', ...(version ? { version } : {}) });
    const base = {
      provider: 'antigravity-cli' as const, authLoaded: true, reading: false, readFailed: false,
      readSettled: true,
    };

    it('keeps the installed CLI unverified while authentication is deferred to ACP', () => {
      expect(deriveProviderSessionReadiness({
        ...base, row: { ...row(true, false), authenticationCheckedOnOpen: true },
      })).toMatchObject({ state: 'unverified', authenticationCheckedOnOpen: true });
    });

    it.each([
      ['auth not loaded', { ...base, authLoaded: false, row: row(true, true) }, 'checking'],
      ['auth not loaded, no read yet', { ...base, authLoaded: false, readSettled: false, row: null }, 'checking'],
      ['auth never loaded, read failed', { ...base, authLoaded: false, readFailed: true, row: null }, 'error'],
      ['first read running', { ...base, reading: true, row: null }, 'checking'],
      ['not installed', { ...base, row: row(false, false) }, 'missing'],
      ['installed, signed out', { ...base, row: row(true, false) }, 'signed-out'],
      ['installed, signed in', { ...base, row: row(true, true) }, 'ready'],
      ['read failed, last row kept', { ...base, readFailed: true, row: row(true, true) }, 'ready'],
      ['read failed, signed-out row kept', { ...base, readFailed: true, row: row(true, false) }, 'signed-out'],
      ['row missing before any fresh read', { ...base, readSettled: false, row: null }, 'checking'],
      ['row missing after a completed read', { ...base, row: null }, 'error'],
      ['row missing after a failed first read', { ...base, readSettled: false, readFailed: true, row: null }, 'error'],
      ['row present before any fresh read', { ...base, readSettled: false, row: row(true, true) }, 'ready'],
    ])('%s', (_name, input, state) => {
      expect(deriveProviderSessionReadiness(input).state).toBe(state);
    });

    it('keeps the version and marks the binary as found on PATH', () => {
      expect(deriveProviderSessionReadiness({ ...base, row: row(true, true, '1.2.3') })).toMatchObject({
        provider: 'antigravity-cli', version: '1.2.3', source: 'installed', path: null,
      });
    });

    it('selects Antigravity as the main connection and reads its readiness', () => {
      const selection = deriveSelection({ isLoading: false, isLoaded: true, authMethod: 'thirdParty',
        providerId: 'antigravity-cli', availableProviders: [] });
      expect(selection).toEqual({ kind: 'antigravity-cli' });
      const ready = deriveProviderSessionReadiness({ ...base, row: row(true, true) });
      const chosen = deriveChosen(selection,
        deriveClaudeReadiness({ detection, ambient: ambient(null, { localFailure: true }) }),
        deriveCodexReadiness(codex(response('signed-out'))),
        { 'antigravity-cli': ready });
      expect(chosen).toMatchObject({ provider: 'antigravity-cli', name: 'Antigravity (subscription)' });
      expect(chosen.readiness?.state).toBe('ready');
    });

    it.each([
      ['copilot-cli', 'GitHub Copilot'],
      ['kimi-cli', 'Kimi Code'],
    ] as const)('maps %s from its status row and selects it as the main connection (A1)', (provider, name) => {
      expect(deriveProviderSessionReadiness({ ...base, provider, row: row(false, false) }).state).toBe('missing');
      const signedOut = deriveProviderSessionReadiness({ ...base, provider, row: row(true, false) });
      expect(signedOut).toMatchObject({ provider, state: 'signed-out', source: 'installed' });
      const selection = deriveSelection({ isLoading: false, isLoaded: true, authMethod: 'thirdParty',
        providerId: provider, availableProviders: [] });
      expect(selection).toEqual({ kind: provider });
      const chosen = deriveChosen(selection,
        deriveClaudeReadiness({ detection, ambient: ambient(null, { localFailure: true }) }),
        deriveCodexReadiness(codex(response('signed-out'))),
        { [provider]: signedOut });
      expect(chosen).toMatchObject({ provider, name });
      expect(chosen.readiness?.state).toBe('signed-out');
    });

    it('treats every non-native catalog CLI as a provider session', () => {
      expect(PROVIDER_SESSION_KINDS).toEqual(['antigravity-cli', 'copilot-cli', 'kimi-cli']);
      expect(CLI_SETUP_PROVIDER_IDS.filter(isProviderSessionKind)).toEqual([...PROVIDER_SESSION_KINDS]);
    });
  });
});
