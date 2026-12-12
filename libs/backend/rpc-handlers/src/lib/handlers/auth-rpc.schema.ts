/**
 * Zod schemas for {@link AuthRpcHandlers}.
 *
 * Extracted from `auth-rpc.handlers.ts` so the schemas can
 * be unit-tested in isolation without spinning up the full handler surface, and
 * so call-site code stays focused on RPC plumbing rather than validation shape.
 *
 * IMPORTANT — extraction contract:
 *   - The parse behaviour here MUST match the inline `z.object({...})` that
 *     previously lived inside `registerSaveSettings()`. Any valid payload that
 *     parsed before MUST still parse; any invalid payload that was rejected
 *     before MUST still be rejected with an equivalent error shape.
 *   - `anthropicProviderId` is a plain string validated by a CALL-TIME lookup
 *     against the merged provider registry. It used to be a `z.enum` built from
 *     `ANTHROPIC_PROVIDERS.map(p => p.id)` — evaluated once, at module load,
 *     from the static array — which rejected every user-defined provider id
 *     unconditionally, before `getAnthropicProvider()` was ever consulted
 *     (TASK_2026_236). The refinement below preserves the extraction contract
 *     exactly: the same ids parse, unknown ids still fail with an issue at
 *     path `anthropicProviderId`. What changed is WHEN and against WHAT — per
 *     parse, against built-ins PLUS whatever custom entries the backend has
 *     loaded into the registry cache via `setCustomProviderEntries()`.
 */

import { z } from 'zod';
import { getAnthropicProvider } from '@ptah-extension/agent-sdk';
import { isNativeApiProviderId } from '@ptah-extension/shared';

/**
 * Physical slots for the Codex App Server and agy API keys. Only
 * `codex-api` and `gemini-api` use these keys. The sign-in connections
 * `openai-codex` and `antigravity-cli` share their runtimes only.
 */
export const CODEX_API_KEY_PROVIDER_ID = 'codex';
export const ANTIGRAVITY_API_KEY_PROVIDER_ID = 'antigravity';

/**
 * Native API writes and deletes must name the physical slot.
 */
function isWritableKeyProviderId(id: string): boolean {
  if (isNativeApiProviderId(id)) return false;
  return (
    id === 'anthropic' ||
    id === CODEX_API_KEY_PROVIDER_ID ||
    id === ANTIGRAVITY_API_KEY_PROVIDER_ID ||
    getAnthropicProvider(id) !== undefined
  );
}

const expectedRevision = z.number().int().nonnegative();
const activationConfirmation = z.enum(['A', 'F', 'H']);

export const AuthActivateSavedCodexKeySchema = z.strictObject({
  expectedRevision,
  confirmation: activationConfirmation,
});

export const AuthSetCodexActiveAccountConsentSchema = z.discriminatedUnion('use', [
  z.strictObject({ use: z.literal(true), expectedRevision, confirmation: z.literal('E') }),
  z.strictObject({ use: z.literal(false), expectedRevision }),
]);

const codexKey = {
  provider: z.literal(CODEX_API_KEY_PROVIDER_ID),
  apiKey: z.string().trim().min(1),
  expectedRevision,
};
const CodexSaveSchema = z.discriminatedUnion('intent', [
  z.strictObject({ ...codexKey, intent: z.literal('store-only') }),
  z.strictObject({
    ...codexKey,
    intent: z.literal('store-and-activate'),
    confirmation: activationConfirmation,
  }),
]);

// Dispatch before parsing consent. Other providers keep their existing stripping
// and validation behavior. Invalid Codex commands cannot fall through to it.
function keyCommand<Native extends z.ZodType, Other extends z.ZodType>(
  field: 'provider' | 'providerId',
  codex: Native,
  other: Other,
) {
  return z.unknown().transform((input, ctx): z.output<Native> | z.output<Other> => {
    const isCodex = typeof input === 'object' && input !== null &&
      Reflect.get(input, field) === CODEX_API_KEY_PROVIDER_ID;
    const result = (isCodex ? codex : other).safeParse(input);
    if (result.success) return result.data;
    for (const issue of result.error.issues) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
    }
    return z.NEVER;
  });
}

const OtherSaveSchema = z
  .object({
    provider: z
      .string()
      .min(1)
      .refine(isWritableKeyProviderId, { message: 'Unknown provider id' }),
    apiKey: z.string(),
  })
  .refine(
    ({ provider, apiKey }) =>
      provider !== ANTIGRAVITY_API_KEY_PROVIDER_ID || apiKey.trim().length > 0,
    { message: 'API key is required', path: ['apiKey'] },
  );

export const AuthSetApiKeySchema = keyCommand('provider', CodexSaveSchema, OtherSaveSchema);

/** Secret-only direct Anthropic credential write. Never include input in errors. */
export const AuthSetDirectAnthropicApiKeySchema = z
  .object({ apiKey: z.string().max(512).trim().min(1).nullable() })
  .strict();

/**
 * Validated shape for the `auth:saveSettings` RPC method.
 *
 * Fields:
 *   - `authMethod`     — which auth strategy to persist (apiKey / claudeCli /
 *                        thirdParty). These are the three strategies understood
 *                        by the frontend settings UI.
 *   - `anthropicApiKey`, `providerApiKey` — optional raw credentials routed to
 *                        SecretStorage. Empty strings are sentinel values for
 *                        "clear the stored credential" (handled by the caller,
 *                        not this schema).
 *   - `anthropicProviderId` — optional provider selector, resolved through
 *                        `getAnthropicProvider()` at parse time so unknown
 *                        providers are rejected at the RPC boundary while
 *                        user-defined entries (which only exist at runtime) are
 *                        accepted.
 */
export const AuthSettingsSchema = z
  .object({
    authMethod: z.enum(['apiKey', 'claudeCli', 'thirdParty']),
    anthropicApiKey: z.string().optional(),
    providerApiKey: z.string().optional(),
    anthropicProviderId: z
      .string()
      .min(1)
      .refine((id) => getAnthropicProvider(id) !== undefined, {
        message: 'Unknown provider id',
      })
      .optional(),
    applyTo: z.enum(['global', 'app', 'workspace']).optional(),
  })
  .refine(
    ({ anthropicProviderId, providerApiKey }) =>
      providerApiKey === undefined ||
      !isNativeApiProviderId(anthropicProviderId),
    {
      message: 'This connection does not take a key here',
      path: ['providerApiKey'],
    },
  );

export type AuthSettingsInput = z.infer<typeof AuthSettingsSchema>;

/**
 * Validated shape for the `auth:deleteStoredKey` RPC method.
 *
 * `providerId` must be `'anthropic'`, a secret-only slot id or an id in the
 * merged provider registry. Native API connection ids are rejected.
 */
const OtherDeleteSchema = z.object({
  providerId: z
    .string()
    .min(1)
    .refine(isWritableKeyProviderId, { message: 'Unknown provider id' }),
});

export const AuthDeleteStoredKeySchema = keyCommand(
  'providerId',
  z.strictObject({
    providerId: z.literal(CODEX_API_KEY_PROVIDER_ID),
    expectedRevision,
    confirmation: z.enum(['C', 'D', 'I']),
  }),
  OtherDeleteSchema,
);

export type AuthDeleteStoredKeyInput = z.infer<
  typeof AuthDeleteStoredKeySchema
>;

/**
 * `auth:checkConnection` params. Only the shape is checked here; whether the id
 * is a known, checkable connection is decided per call by
 * `connectionCheckKind` (custom entries exist only at runtime).
 */
export const AuthCheckConnectionSchema = z
  .object({ providerId: z.string().trim().min(1).max(128) })
  .strict();

/** The three auth methods exposed to the rest of the handler. */
export type AuthMethod = 'apiKey' | 'claudeCli' | 'thirdParty';

/**
 * Parse the `authMethod` stored in config, normalizing legacy and new spellings.
 *
 * The CLI's `auth use` command and bootstrap migration shim write new spellings
 * (`'claude-cli'`, `'oauth'`) to disk. The frontend Settings UI writes legacy
 * spellings (`'claudeCli'`, `'thirdParty'`). Both must resolve to the same
 * canonical triad so the auth-status badge stays consistent with the actual
 * auth path resolved by `normalizeAuthMethod` in agent-sdk.
 *
 * Mapping (first match wins, default `'apiKey'`):
 *   'apiKey'                              → 'apiKey'
 *   'claudeCli' | 'claude-cli'            → 'claudeCli'
 *   'thirdParty' | 'oauth' | 'openrouter' → 'thirdParty'
 *   anything else (e.g. 'vscode-lm')      → 'apiKey' (safe default)
 *
 * Kept in lockstep with `normalizeAuthMethod` in
 * `libs/backend/agent-sdk/src/lib/helpers/auth-method.utils.ts`.
 */
export function parseAuthMethod(raw: string | null | undefined): AuthMethod {
  if (!raw) return 'apiKey';
  if (raw === 'apiKey') return 'apiKey';
  if (raw === 'claudeCli' || raw === 'claude-cli') return 'claudeCli';
  if (raw === 'thirdParty' || raw === 'oauth' || raw === 'openrouter') {
    return 'thirdParty';
  }
  return 'apiKey';
}
