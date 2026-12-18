/**
 * AuthSettingsSchema — unit specs.
 *
 * Surface under test: the Zod schema extracted from `auth-rpc.handlers.ts`.
 * This file locks in the shape/behaviour the handler depends on so
 * future edits to the schema cannot silently change what the saveSettings RPC
 * accepts or rejects.
 *
 * Coverage strategy:
 *   - authMethod literal union — only the three documented strategies parse.
 *   - anthropicProviderId — gated against the live MERGED registry (built-ins
 *     plus whatever custom entries the backend has loaded). We sample the
 *     first built-in rather than hardcoding an id, so this spec survives
 *     provider-list churn.
 *   - Optional fields — absent AND empty-string both parse (empty string is a
 *     sentinel for "clear credential" at the handler layer).
 *   - Safe-parse error path — `success: false` with a ZodError containing the
 *     expected field path, so callers can map parse failures to UX messaging.
 *
 * Source-under-test:
 *   `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts`
 */

import 'reflect-metadata';

import {
  ANTHROPIC_PROVIDERS,
  CustomProviderEntrySchema,
  clearCustomProviderEntries,
  setCustomProviderEntries,
} from '@ptah-extension/agent-sdk';

import {
  AuthActivateSavedCodexKeySchema,
  AuthSetCodexActiveAccountConsentSchema,
  AuthDeleteStoredKeySchema,
  AuthSetApiKeySchema,
  AuthSettingsSchema,
  parseAuthMethod,
} from './auth-rpc.schema';
import { CodexLoginParamsSchema } from './provider-account-rpc.schema';

describe('AuthSettingsSchema', () => {
  describe('authMethod', () => {
    it.each(['apiKey', 'claudeCli', 'thirdParty'] as const)(
      'accepts the "%s" auth method',
      (method) => {
        const result = AuthSettingsSchema.safeParse({ authMethod: method });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data.authMethod).toBe(method);
        }
      },
    );

    it.each(['openrouter', 'vscode-lm', 'auto', '', 'APIKEY'])(
      'rejects unknown / legacy auth method "%s"',
      (method) => {
        const result = AuthSettingsSchema.safeParse({ authMethod: method });
        expect(result.success).toBe(false);
        if (!result.success) {
          const paths = result.error.issues.map((i) => i.path.join('.'));
          expect(paths).toContain('authMethod');
        }
      },
    );

    it('rejects payloads missing authMethod entirely', () => {
      const result = AuthSettingsSchema.safeParse({});
      expect(result.success).toBe(false);
      if (!result.success) {
        const paths = result.error.issues.map((i) => i.path.join('.'));
        expect(paths).toContain('authMethod');
      }
    });
  });

  describe('anthropicProviderId', () => {
    it('accepts any id from the ANTHROPIC_PROVIDERS registry', () => {
      // The schema keys off the live provider list, so we assert against that
      // same list — any provider the registry knows about must parse.
      for (const provider of ANTHROPIC_PROVIDERS) {
        const result = AuthSettingsSchema.safeParse({
          authMethod: 'apiKey',
          anthropicProviderId: provider.id,
        });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data.anthropicProviderId).toBe(provider.id);
        }
      }
    });

    it('rejects ids that are not in the registry', () => {
      const unknownId = '__definitely-not-a-real-provider-id__';
      // Sanity-check our fake id doesn't collide with a real provider.
      expect(ANTHROPIC_PROVIDERS.map((p) => p.id)).not.toContain(unknownId);

      const result = AuthSettingsSchema.safeParse({
        authMethod: 'apiKey',
        anthropicProviderId: unknownId,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        const paths = result.error.issues.map((i) => i.path.join('.'));
        expect(paths).toContain('anthropicProviderId');
      }
    });

    it('treats anthropicProviderId as optional (absent)', () => {
      const result = AuthSettingsSchema.safeParse({ authMethod: 'apiKey' });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.anthropicProviderId).toBeUndefined();
      }
    });

    it('rejects an empty-string provider id', () => {
      const result = AuthSettingsSchema.safeParse({
        authMethod: 'apiKey',
        anthropicProviderId: '',
      });
      expect(result.success).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // TASK_2026_236 — the hard runtime blocker.
  //
  // This field used to be a `z.enum` built at MODULE LOAD from the static
  // `ANTHROPIC_PROVIDERS` array, so `auth:saveSettings` rejected every
  // user-defined provider id unconditionally — no amount of registry work
  // downstream was observable while that enum stood. The refinement now runs
  // per parse against the merged registry.
  // -------------------------------------------------------------------------
  describe('anthropicProviderId — user-defined entries', () => {
    const CUSTOM_ID = 'my-vllm-box';

    afterEach(() => {
      clearCustomProviderEntries();
    });

    it('accepts a custom id once the backend has registered the entry', () => {
      setCustomProviderEntries([
        CustomProviderEntrySchema.parse({
          id: CUSTOM_ID,
          name: 'My vLLM Box',
          baseUrl: 'http://192.168.1.50:8000',
          lane: 'openai',
        }),
      ]);

      const result = AuthSettingsSchema.safeParse({
        authMethod: 'thirdParty',
        anthropicProviderId: CUSTOM_ID,
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.anthropicProviderId).toBe(CUSTOM_ID);
      }
    });

    it('rejects that same id again once the entry is removed', () => {
      // Validation is resolved per parse, not captured at module load — the
      // whole point of the change.
      setCustomProviderEntries([
        CustomProviderEntrySchema.parse({
          id: CUSTOM_ID,
          name: 'My vLLM Box',
          baseUrl: 'http://192.168.1.50:8000',
          lane: 'openai',
        }),
      ]);
      expect(
        AuthSettingsSchema.safeParse({
          authMethod: 'thirdParty',
          anthropicProviderId: CUSTOM_ID,
        }).success,
      ).toBe(true);

      clearCustomProviderEntries();

      const result = AuthSettingsSchema.safeParse({
        authMethod: 'thirdParty',
        anthropicProviderId: CUSTOM_ID,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        const paths = result.error.issues.map((i) => i.path.join('.'));
        expect(paths).toContain('anthropicProviderId');
      }
    });

    it('still rejects an unknown id while custom entries are registered', () => {
      setCustomProviderEntries([
        CustomProviderEntrySchema.parse({
          id: CUSTOM_ID,
          name: 'My vLLM Box',
          baseUrl: 'http://192.168.1.50:8000',
          lane: 'openai',
        }),
      ]);

      const result = AuthSettingsSchema.safeParse({
        authMethod: 'thirdParty',
        anthropicProviderId: '__definitely-not-a-real-provider-id__',
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        const paths = result.error.issues.map((i) => i.path.join('.'));
        expect(paths).toContain('anthropicProviderId');
      }
    });
  });

  describe('credential fields', () => {
    it('accepts empty-string credentials (sentinel for "clear credential")', () => {
      // The handler interprets empty string specially — it MUST pass schema
      // validation so the handler can run the deletion branch.
      const result = AuthSettingsSchema.safeParse({
        authMethod: 'apiKey',
        anthropicApiKey: '',
        providerApiKey: '',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.anthropicApiKey).toBe('');
        expect(result.data.providerApiKey).toBe('');
      }
    });

    it('accepts populated credential strings unchanged', () => {
      const result = AuthSettingsSchema.safeParse({
        authMethod: 'apiKey',
        anthropicApiKey: 'sk-ant-abc123',
        providerApiKey: 'pk-xyz-456',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.anthropicApiKey).toBe('sk-ant-abc123');
        expect(result.data.providerApiKey).toBe('pk-xyz-456');
      }
    });

    it.each([
      ['anthropicApiKey', 42],
      ['providerApiKey', { nested: 'object' }],
      ['anthropicApiKey', null],
    ] as const)('rejects non-string %s (%p)', (field, value) => {
      const result = AuthSettingsSchema.safeParse({
        authMethod: 'apiKey',
        [field]: value,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        const paths = result.error.issues.map((i) => i.path.join('.'));
        expect(paths).toContain(field);
      }
    });
  });

  describe('parseAuthMethod', () => {
    it('returns "apiKey" for null / undefined', () => {
      expect(parseAuthMethod(null)).toBe('apiKey');
      expect(parseAuthMethod(undefined)).toBe('apiKey');
    });

    it('returns "apiKey" for empty string', () => {
      expect(parseAuthMethod('')).toBe('apiKey');
    });

    it('passes through recognized methods unchanged', () => {
      expect(parseAuthMethod('apiKey')).toBe('apiKey');
      expect(parseAuthMethod('claudeCli')).toBe('claudeCli');
      expect(parseAuthMethod('thirdParty')).toBe('thirdParty');
    });

    it('normalizes legacy "openrouter" alias to "thirdParty"', () => {
      expect(parseAuthMethod('openrouter')).toBe('thirdParty');
    });

    it('normalizes CLI-written "claude-cli" spelling to "claudeCli"', () => {
      // The CLI bootstrap migration shim rewrites legacy `'claudeCli'` →
      // `'claude-cli'` on disk. Without this mapping, the auth-status badge
      // silently fell back to 'API Key' even though the SDK still used the
      // Claude CLI for actual auth (see auth-method.utils.ts in agent-sdk).
      expect(parseAuthMethod('claude-cli')).toBe('claudeCli');
    });

    it('normalizes CLI-written "oauth" spelling to "thirdParty"', () => {
      expect(parseAuthMethod('oauth')).toBe('thirdParty');
    });

    it.each(['vscode-lm', 'auto', 'APIKEY', 'unknown', '   '])(
      'defaults unrecognized value "%s" to "apiKey"',
      (value) => {
        expect(parseAuthMethod(value)).toBe('apiKey');
      },
    );
  });

  describe('full payload parsing', () => {
    it('round-trips a complete valid payload', () => {
      const firstProvider = ANTHROPIC_PROVIDERS[0];
      expect(firstProvider).toBeDefined();

      const input = {
        authMethod: 'thirdParty' as const,
        anthropicApiKey: 'sk-ant-full',
        providerApiKey: 'pk-full',
        anthropicProviderId: firstProvider.id,
      };

      const result = AuthSettingsSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(input);
      }
    });

    it('strips unrelated fields via parse() default behaviour', () => {
      // Default Zod objects are passthrough-tolerant by default in v4 but the
      // schema uses plain z.object (no `.strict()` / `.passthrough()`), so
      // extra fields are dropped rather than causing failure. Lock in that
      // invariant — the handler relies on it to ignore future frontend fields.
      const result = AuthSettingsSchema.parse({
        authMethod: 'apiKey',
        unknownField: 'should be dropped',
      } as unknown as { authMethod: string });
      expect(result).toEqual({ authMethod: 'apiKey' });
    });
  });
});

describe('native API connections', () => {
  const SENTINEL = 'sentinel-native-key';
  const UNKNOWN_ID = '__unknown-provider-id__';

  it('accepts native API connections as selected providers and rejects an unknown id', () => {
    const parse = (anthropicProviderId: string) =>
      AuthSettingsSchema.safeParse({
        authMethod: 'thirdParty',
        anthropicProviderId,
      }).success;

    expect(parse('gemini-api')).toBe(true);
    expect(parse('codex-api')).toBe(true);
    expect(parse('openai-codex')).toBe(true);
    expect(parse(UNKNOWN_ID)).toBe(false);
  });

  it.each([
    ['gemini-api', SENTINEL],
    ['gemini-api', ''],
    ['codex-api', SENTINEL],
    ['codex-api', ''],
  ])(
    'rejects a generic providerApiKey write for %s (case %#)',
    (anthropicProviderId, providerApiKey) => {
      const result = AuthSettingsSchema.safeParse({
        authMethod: 'thirdParty',
        anthropicProviderId,
        providerApiKey,
      });

      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error)).not.toContain('sentinel');
    },
  );

  it.each(['antigravity', 'openrouter'])('ignores consent on %s', (provider) => {
    const save = { provider, apiKey: SENTINEL };
    const remove = { providerId: provider };
    for (const extra of [{}, { intent: false, expectedRevision: -1, confirmation: SENTINEL }]) {
      expect(AuthSetApiKeySchema.parse({ ...save, ...extra })).toEqual(save);
      expect(AuthDeleteStoredKeySchema.parse({ ...remove, ...extra })).toEqual(remove);
    }
  });

  it.each(['', '   '])(
    'rejects blank-as-delete "%s" for the antigravity slot',
    (apiKey) => {
      const result = AuthSetApiKeySchema.safeParse({
        provider: 'antigravity',
        apiKey,
      });

      expect(result.success).toBe(false);
    },
  );

  const revision = { expectedRevision: 0 };
  const save = { expectedKeyRevision: 0, provider: 'codex', apiKey: SENTINEL };
  const remove = { expectedKeyRevision: 0, providerId: 'codex' };

  it('stores only a trimmed nonblank key with a key revision', () => {
    expect(AuthSetApiKeySchema.parse({ ...save, apiKey: ' ' + SENTINEL + ' ' })).toEqual(save);
    for (const invalid of [
      { apiKey: '' }, { apiKey: '  ' }, { expectedKeyRevision: undefined },
      { expectedKeyRevision: -1 }, { expectedKeyRevision: 0.5 }, { expectedRevision: 0 },
      { confirmation: 'A' }, { intent: undefined }, { intent: 'store-and-activate' },
      { intent: 'store-and-activate', confirmation: 'B' }, { home: 'override' },
    ]) {
      const result = AuthSetApiKeySchema.safeParse({ ...save, ...invalid });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error)).not.toContain(SENTINEL);
    }
  });

  it.each(['A', 'F', 'H'])('recognizes legacy activation %s only on the obsolete RPC', confirmation => {
    const activate = { ...revision, confirmation };
    expect(AuthActivateSavedCodexKeySchema.parse(activate)).toEqual(activate);
    const input = { ...save, intent: 'store-and-activate', confirmation };
    expect(AuthSetApiKeySchema.safeParse(input).success).toBe(false);
  });

  it('requires only the key revision for deletion', () => {
    expect(AuthDeleteStoredKeySchema.parse(remove)).toEqual(remove);
    for (const expectedKeyRevision of [undefined, -1, 1.5, '0']) {
      expect(AuthDeleteStoredKeySchema.safeParse({ ...remove, expectedKeyRevision }).success).toBe(false);
    }
    expect(AuthDeleteStoredKeySchema.safeParse({ ...remove, confirmation: 'D' }).success).toBe(false);
  });

  it('requires E to start using an external account and no confirmation to stop', () => {
    const start = { ...revision, use: true, confirmation: 'E' };
    const stop = { ...revision, use: false };
    expect(AuthSetCodexActiveAccountConsentSchema.parse(start)).toEqual(start);
    expect(AuthSetCodexActiveAccountConsentSchema.parse(stop)).toEqual(stop);
    expect(AuthSetCodexActiveAccountConsentSchema.safeParse({ ...revision, use: true }).success).toBe(false);
    expect(AuthSetCodexActiveAccountConsentSchema.safeParse({ ...start, use: false }).success).toBe(false);
  });

  it('accepts ChatGPT login with or without B pending the fresh home check', () => {
    expect(CodexLoginParamsSchema.parse(revision)).toEqual(revision);
    const input = { ...revision, confirmation: 'B', mode: 'device', restart: true };
    expect(CodexLoginParamsSchema.parse(input)).toEqual(input);
  });

  it('rejects forged authority, invalid revisions and unrelated confirmations without echoing secrets', () => {
    for (const [schema, input] of [
      [AuthActivateSavedCodexKeySchema, { ...revision, confirmation: 'A' }],
      [AuthSetCodexActiveAccountConsentSchema, { ...revision, use: true, confirmation: 'E' }],
      [AuthDeleteStoredKeySchema, remove],
      [CodexLoginParamsSchema, { ...revision, confirmation: 'B' }],
    ] as const) {
      for (const invalid of [
        { apiKey: SENTINEL }, { provider: 'codex-api' }, { home: 'override' },
        { ptahActivated: true }, { consumers: [] }, { confirmation: SENTINEL },
        { expectedRevision: undefined }, { expectedRevision: -1 }, { expectedRevision: 0.5 },
      ]) {
        const result = schema.safeParse({ ...input, ...invalid });
        expect(result.success).toBe(false);
        expect(JSON.stringify(result.error)).not.toContain(SENTINEL);
      }
    }
  });

  it.each(['gemini-api', 'codex-api', UNKNOWN_ID])(
    'rejects a key write to "%s" without the key in the error',
    (provider) => {
      const result = AuthSetApiKeySchema.safeParse({
        provider,
        apiKey: SENTINEL,
      });

      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error)).not.toContain(SENTINEL);
    },
  );

  it('deletes through the slot id only', () => {
    const parse = (providerId: string) =>
      AuthDeleteStoredKeySchema.safeParse({ providerId }).success;

    expect(parse('antigravity')).toBe(true);
    expect(parse('antigravity-cli')).toBe(true);
    expect(parse('gemini-api')).toBe(false);
    expect(parse('codex')).toBe(false);
    expect(parse('codex-api')).toBe(false);
    expect(parse(UNKNOWN_ID)).toBe(false);
  });
});
