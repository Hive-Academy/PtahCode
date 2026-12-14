import 'reflect-metadata';
import { CodexResumeProfileChangedError } from '@ptah-extension/codex-runtime';
import {
  resolveNativeSessionProvider,
  SessionId,
  type SessionRuntimeIdentity,
} from '@ptah-extension/shared';
import {
  blocksGatewayResumeFallback as blocksFallback,
  isNativeResumeProfileRefusal,
} from './gateway-native-resume-policy';

const binding = Object.freeze({
  version: 1,
  sessionId: SessionId.from('12345678-1234-4234-8234-123456789abc'),
  workspaceId: '/projects/session',
} as const);

describe('gateway native resume policy', () => {
  it.each(['openai-codex', 'codex-api'])(
    'blocks fallback for %s and keeps typed profile refusals distinct',
    providerId => {
      const identity: SessionRuntimeIdentity = {
        ...binding,
        runtime: 'codex-app-server',
        providerId,
        codex: { normalizedHome: '/original-home' },
      };
      const changed = new CodexResumeProfileChangedError();
      expect(blocksFallback(identity)).toBe(true);
      expect(isNativeResumeProfileRefusal(changed, identity)).toBe(true);
      expect(
        isNativeResumeProfileRefusal(new Error('wrapped', { cause: changed }), identity),
      ).toBe(true);
      expect(isNativeResumeProfileRefusal(new Error(changed.message), identity)).toBe(false);
    },
  );

  it.each([
    ['antigravity-cli', undefined, 'antigravity-cli'],
    ['antigravity-cli', 'api-key', 'gemini-api'],
    ['gemini-api', undefined, 'gemini-api'],
  ] as const)('blocks fallback for %s with billing %s', (providerId, billingBasis, expected) => {
    const identity = Object.freeze({
      ...binding,
      providerId,
      runtime: 'provider-session',
      providerSession: Object.freeze({ profile: 'antigravity' }),
    } as const);
    const restored = resolveNativeSessionProvider({
      identity,
      originalSeed: { providerId, profile: 'antigravity', billingBasis },
    });
    if (!restored.ok) throw new Error(restored.reason);
    expect(restored.identity.providerId).toBe(expected);
    expect(blocksFallback(restored.identity)).toBe(true);
    expect(
      isNativeResumeProfileRefusal(new CodexResumeProfileChangedError(), restored.identity),
    ).toBe(false);
    expect(identity.providerId).toBe(providerId);
  });

  it('preserves the legacy Claude retry path', () => {
    expect(blocksFallback(undefined)).toBe(false);
    expect(blocksFallback({
      ...binding,
      runtime: 'claude-sdk',
      providerId: 'claude-cli',
    })).toBe(false);
  });
});
