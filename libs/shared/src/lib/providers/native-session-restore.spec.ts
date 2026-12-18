import { SessionId } from '../types/branded.types';
import {
  parseSessionRuntimeIdentity,
  SessionCredentialKindSchema,
} from '../types/session-runtime.schemas';
import type { SessionRuntimeIdentity } from '../types/session-runtime.types';
import {
  nativeSessionCredentialKind,
  resolveNativeSessionProvider,
  type NativeSessionRestoreInput,
} from './native-session-restore';

const SENTINEL = 'sentinel-gemini-key-not-real';

function identity(
  providerId: string,
  profile: 'antigravity' | 'grok' = 'antigravity',
): SessionRuntimeIdentity {
  return Object.freeze({
    version: 1,
    sessionId: SessionId.create(),
    providerId,
    workspaceId: '/workspace',
    runtime: 'provider-session',
    providerSession: Object.freeze({ profile }),
  });
}

const seed = (
  providerId = 'antigravity-cli',
  billingBasis?: 'api-key',
): NonNullable<NativeSessionRestoreInput['originalSeed']> => ({
  providerId,
  profile: 'antigravity',
  ...(billingBasis ? { billingBasis } : {}),
});

type Evidence = Omit<NativeSessionRestoreInput, 'identity'>;

describe('resolveNativeSessionProvider', () => {
  it.each<[string, string, Evidence, string]>([
    [
      'the original key seed',
      'antigravity-cli',
      { originalSeed: seed('antigravity-cli', 'api-key') },
      'gemini-api',
    ],
    [
      'a persisted key kind',
      'antigravity-cli',
      { credentialKind: 'api-key' },
      'gemini-api',
    ],
    [
      'recorded key billing',
      'antigravity-cli',
      { recordedBillingModes: ['api-key'] },
      'gemini-api',
    ],
    [
      'a persisted CLI kind',
      'antigravity-cli',
      { credentialKind: 'cli-sign-in' },
      'antigravity-cli',
    ],
    [
      'recorded plan billing',
      'antigravity-cli',
      { recordedBillingModes: ['subscription', 'unknown'] },
      'antigravity-cli',
    ],
    ['an explicit API id alone', 'gemini-api', {}, 'gemini-api'],
    [
      'an explicit API id with its seed',
      'gemini-api',
      { originalSeed: seed('gemini-api', 'api-key') },
      'gemini-api',
    ],
  ])('resolves %s', (_label, stored, evidence, expected) => {
    const original = identity(stored);
    const input = Object.freeze({ identity: original, ...evidence });
    const first = resolveNativeSessionProvider(input);

    expect(first).toEqual({
      ok: true,
      identity: { ...original, providerId: expected },
      writeBinding: original,
      credentialKind: nativeSessionCredentialKind(expected),
    });
    expect(resolveNativeSessionProvider(input)).toEqual(first);
    expect(original.providerId).toBe(stored);
    if (first.ok) {
      expect(parseSessionRuntimeIdentity(first.identity).ok).toBe(true);
    }
  });

  it.each<[string, string, Evidence]>([
    ['no evidence (totals alone)', 'antigravity-cli', {}],
    [
      'a seed without a billing basis',
      'antigravity-cli',
      { originalSeed: seed() },
    ],
    [
      'unknown billing only',
      'antigravity-cli',
      { recordedBillingModes: ['unknown'] },
    ],
  ])('keeps the CLI sign-in for %s (D-28)', (_label, stored, evidence) => {
    const storedIdentity = identity(stored);
    expect(
      resolveNativeSessionProvider({ identity: storedIdentity, ...evidence }),
    ).toEqual({
      ok: true,
      identity: storedIdentity,
      writeBinding: storedIdentity,
      credentialKind: 'cli-sign-in',
    });
  });

  it.each<[string, string, Evidence]>([
    [
      'a CLI kind with a key seed',
      'antigravity-cli',
      {
        credentialKind: 'cli-sign-in',
        originalSeed: seed('antigravity-cli', 'api-key'),
      },
    ],
    [
      'mixed billing',
      'antigravity-cli',
      { recordedBillingModes: ['subscription', 'api-key'] },
    ],
    [
      'an API id with a CLI kind',
      'gemini-api',
      { credentialKind: 'cli-sign-in' },
    ],
    ['an API id with a CLI seed', 'gemini-api', { originalSeed: seed() }],
    [
      'an unrelated seed provider',
      'antigravity-cli',
      { originalSeed: seed('grok-cli', 'api-key') },
    ],
  ])('blocks %s', (_label, stored, evidence) => {
    expect(
      resolveNativeSessionProvider({ identity: identity(stored), ...evidence }),
    ).toEqual({ ok: false, reason: 'contradictory-evidence' });
  });

  it('blocks a Gemini id bound to another profile', () => {
    expect(
      resolveNativeSessionProvider({
        identity: identity('gemini-api', 'grok'),
      }),
    ).toEqual({ ok: false, reason: 'runtime-mismatch' });
  });

  it.each(['openai-codex', 'codex-api'])('rejects %s on an ACP runtime', providerId => {
    expect(resolveNativeSessionProvider({ identity: identity(providerId) }))
      .toEqual({ ok: false, reason: 'runtime-mismatch' });
  });

  it.each(['claude-cli', 'anthropic', 'grok-cli'])(
    'leaves %s unchanged despite key evidence',
    (providerId) => {
      const original = identity(providerId);

      expect(
        resolveNativeSessionProvider({
          identity: original,
          credentialKind: 'api-key',
        }),
      ).toEqual({ ok: true, identity: original, writeBinding: original });
      expect(nativeSessionCredentialKind(providerId)).toBeUndefined();
    },
  );

  describe('Codex', () => {
    const binding = (providerId: string): SessionRuntimeIdentity => ({
      version: 1, sessionId: SessionId.create(), providerId, workspaceId: '/workspace',
      runtime: 'codex-app-server', codex: { normalizedHome: '/home/codex' },
    });

    it('infers API billing from the dedicated lane and preserves the stored binding', () => {
      const original = binding('codex');
      expect(resolveNativeSessionProvider({ cli: 'codex-api', identity: original })).toEqual({
        ok: true, cli: 'codex-api', billingMode: 'api-key', credentialKind: 'api-key',
        identity: { ...original, providerId: 'codex-api' }, writeBinding: original,
      });
    });

    it('keeps a legacy API payer distinguishable from the dedicated lane', () => {
      expect(resolveNativeSessionProvider({ cli: 'codex', identity: binding('codex-api') }))
        .toMatchObject({ ok: true, cli: 'codex', billingMode: 'api-key', identity: { providerId: 'codex-api' } });
      expect(resolveNativeSessionProvider({ cli: 'codex', identity: binding('openai-codex') }))
        .toMatchObject({ ok: true, cli: 'codex', billingMode: 'subscription' });
    });

    it.each<[string, Evidence, string]>([
      ['openai-codex', { originalSeed: { providerId: 'openai-codex', billingMode: 'api-key' } }, 'codex-api'],
      ['openai-codex', {}, 'openai-codex'],
      ['openai-codex', { recordedBillingModes: ['subscription'] }, 'openai-codex'],
      ['codex-api', {}, 'codex-api'],
      ['codex', { recordedBillingModes: ['api-key'] }, 'codex-api'],
      ['codex', { credentialKind: 'cli-sign-in' }, 'openai-codex'],
    ])('projects %s with %j to %s without changing the write binding', (id, evidence, expected) => {
      const original = Object.freeze(binding(id));
      expect(resolveNativeSessionProvider({ identity: original, ...evidence })).toEqual({
        ok: true, identity: { ...original, providerId: expected }, writeBinding: original,
        credentialKind: nativeSessionCredentialKind(expected),
      });
    });

    it.each<[string, Evidence]>([
      ['codex', { cli: 'codex-api', recordedBillingModes: ['subscription'] }],
      ['codex', {}],
      ['codex', { recordedBillingModes: ['unknown'] }],
      ['openai-codex', { recordedBillingModes: ['api-key', 'subscription'] }],
      ['openai-codex', { credentialKind: 'cli-sign-in', recordedBillingModes: ['api-key'] }],
      ['codex-api', { recordedBillingModes: ['subscription'] }],
      ['openai-codex', { originalSeed: seed('gemini-api', 'api-key') }],
    ])('refuses missing or conflicting evidence for %s with %j', (id, evidence) => {
      expect(resolveNativeSessionProvider({ identity: binding(id), ...evidence }).ok).toBe(false);
    });

    it('keeps the original seed out of results', () => {
      const originalSeed = { providerId: 'openai-codex', billingMode: 'api-key', key: SENTINEL } as const;
      const result = resolveNativeSessionProvider({ identity: binding('openai-codex'), originalSeed });
      expect(result.ok).toBe(true);
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
    });
  });

  it('never copies seed content into an outcome', () => {
    const tainted = { ...seed('antigravity-cli', 'api-key'), apiKey: SENTINEL };

    for (const credentialKind of ['api-key', 'cli-sign-in'] as const) {
      const outcome = resolveNativeSessionProvider({
        identity: identity('antigravity-cli'),
        originalSeed: tainted,
        credentialKind,
      });
      expect(JSON.stringify(outcome)).not.toContain(SENTINEL);
    }
  });

  it('accepts only the two credential kinds', () => {
    expect(SessionCredentialKindSchema.safeParse('cli-sign-in').success).toBe(
      true,
    );
    expect(SessionCredentialKindSchema.safeParse(SENTINEL).success).toBe(false);
  });
});
