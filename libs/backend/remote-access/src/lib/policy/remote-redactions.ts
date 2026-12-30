import {
  CustomProviderEntrySchema,
  HOOK_OUTPUT_TAIL_BYTES,
  HOOK_OUTPUT_TRUNCATED_NOTE,
  redactSecrets,
  type AgentGetQueuedMessageBodyResult,
  type AuthGetApiKeyStatusResult,
  type AuthGetAuthStatusResponse,
  type GitRemotesResult,
  type ProviderListCustomEntriesResult,
  type ProviderAddCustomEntryResult,
} from '@ptah-extension/shared';
import { z } from 'zod';
import { findSecretShapes, URL_USERINFO_PATTERN } from './secret-shape';

// z.object strips unlisted fields, but by itself would also accept class instances.
const plain = z.custom<Record<string, unknown>>((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
});

function project<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new Error('Unexpected RPC response shape');
  return result.data;
}

const hidden = '(hidden)';

// A3-1: maskedKeyDisplay is meant to show an already-masked hint (bullets, a
// fixed "(connected)" label, ...), never the key itself. Every current
// producer is a static per-provider string, but nothing enforces that, so
// scrub it the same way redactUrl double-checks a classified value: a
// MASKED_HINT_PATTERN finding is the expected shape and stays; any other
// secret-shaped finding (an unmasked key, a device token, URL userinfo)
// replaces the value instead of forwarding it.
function redactMaskedKeyDisplay(value: string): string {
  const risky = findSecretShapes(value).some(
    (finding) => finding.rule !== 'MASKED_HINT_PATTERN',
  );
  return risky ? hidden : value;
}

const nativeStatus = plain
  .pipe(
    z.object({
      status: z.enum(['saved', 'missing', 'unreadable', 'disabled']),
      keyHint: z.string().optional(),
      revision: z.number().int().nonnegative().optional(),
    }),
  )
  .transform(({ status, revision }) =>
    revision === undefined ? { status } : { status, revision },
  );

const authStatus = plain.pipe(
  z.object({
    hasApiKey: z.boolean(),
    apiKeyHint: z.string().optional(),
    hasOpenRouterKey: z.boolean(),
    hasAnyProviderKey: z.boolean().optional(),
    authMethod: z.enum(['apiKey', 'claudeCli', 'thirdParty']),
    anthropicProviderId: z.string(),
    availableProviders: z.array(
      plain.pipe(
        z.object({
          id: z.string(),
          name: z.string(),
          description: z.string(),
          helpUrl: z.string(),
          keyPrefix: z.string(),
          keyPlaceholder: z.string(),
          maskedKeyDisplay: z.string().transform(redactMaskedKeyDisplay),
          hasDynamicModels: z.boolean().optional(),
          authType: z.enum(['apiKey', 'oauth', 'none']).optional(),
          isLocal: z.boolean().optional(),
          baseUrl: z
            .string()
            .optional()
            .transform((url) => (url === undefined ? url : redactUrl(url))),
          supportsOptionalApiKey: z.boolean().optional(),
          apiKeyFallback: z.boolean().optional(),
          nativeAuth: z.boolean().optional(),
        }),
      ),
    ),
    codexAuthenticated: z.boolean().optional(),
    codexTokenStale: z.boolean().optional(),
    claudeCliInstalled: z.boolean().optional(),
    codexHome: plain
      .pipe(
        z.object({
          homeAccount: z.enum([
            'chatgpt',
            'apiKey',
            'signedOut',
            'unknown',
            'homeMissing',
          ]),
          installed: z.boolean(),
          ptahActivated: z.boolean(),
          activeAccountConfirmed: z.boolean(),
          revision: z.number(),
          busy: z.boolean(),
          reason: z
            .enum([
              'missing-executable',
              'unknown',
              'home-missing',
              'storage',
              'slot',
              'stale',
            ])
            .optional(),
        }),
      )
      .optional(),
    nativeApiKeyStatus: plain
      .pipe(z.record(z.string(), nativeStatus))
      .optional(),
    providerSessionStatus: plain
      .pipe(
        z.record(
          z.string(),
          plain.pipe(
            z.object({
              installed: z.boolean(),
              authenticated: z.boolean(),
              authenticationCheckedOnOpen: z.literal(true).optional(),
              version: z.string().optional(),
              signInHint: z.string(),
            }),
          ),
        ),
      )
      .optional(),
  }),
);

export function redactAuthStatus(data: unknown): unknown {
  const result = project(authStatus, data);
  delete result.apiKeyHint;
  return result satisfies AuthGetAuthStatusResponse;
}

const apiKeyStatus = plain.pipe(
  z.object({
    providers: z.array(
      plain.pipe(
        z.object({
          provider: z.string(),
          nativeApiProviderId: z.enum(['gemini-api', 'codex-api']).optional(),
          displayName: z.string(),
          hasApiKey: z.boolean(),
          isDefault: z.boolean(),
          keyHint: z.string().optional(),
          keyUnreadable: z.literal(true).optional(),
        }),
      ),
    ),
  }),
);

export function redactApiKeyStatus(data: unknown): unknown {
  const result = project(apiKeyStatus, data);
  for (const provider of result.providers) delete provider.keyHint;
  return result satisfies AuthGetApiKeyStatusResult;
}

const protocols = new Set(['http:', 'https:', 'ssh:', 'git:', 'file:']);
export const SCP_REMOTE_PATTERN =
  /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+:(?!:|\/\/)[^\s?#]*$/;

function hasHelperPrefix(url: string): boolean {
  return url.split(/[/\s]/, 1)[0].includes('::');
}

function projectUrl(url: string): string {
  if (!url) return '';
  if (hasHelperPrefix(url)) return hidden;
  if (url.includes('://')) {
    try {
      const { protocol, hostname, port, pathname } = new URL(url);
      if (!protocols.has(protocol)) return hidden;
      return protocol + '//' + hostname + (port ? ':' + port : '') + pathname;
    } catch {
      return hidden;
    }
  }

  if (SCP_REMOTE_PATTERN.test(url)) return url;
  // Neither a scheme nor scp-shorthand remote: a local filesystem path, which
  // can be relative ("../shared.git") just as legitimately as absolute.
  // redactUrl's own recheck below still catches anything secret-shaped here.
  return !/[?#@]/.test(url) && !url.includes('::') ? url : hidden;
}

function redactUrl(url: string): string {
  const emitted = projectUrl(url);
  // Recheck the actual wire value independently of how it was classified.
  if (
    findSecretShapes(emitted).length ||
    /[?#]/.test(emitted) ||
    URL_USERINFO_PATTERN.test(emitted) ||
    hasHelperPrefix(emitted)
  ) {
    return hidden;
  }
  return emitted;
}

const gitRemotes = plain.pipe(
  z.object({
    remotes: z.array(
      plain.pipe(
        z.object({
          name: z.string(),
          fetchUrl: z.string(),
          pushUrl: z.string(),
        }),
      ),
    ),
  }),
);

export function redactGitRemotes(data: unknown): unknown {
  const { remotes } = project(gitRemotes, data);
  return {
    remotes: remotes.map(({ name, fetchUrl, pushUrl }) => ({
      name,
      fetchUrl: redactUrl(fetchUrl),
      pushUrl: redactUrl(pushUrl),
    })),
  } satisfies GitRemotesResult;
}

// A custom provider's baseUrl is validated only for an http(s) scheme, so a
// user can store one with embedded basic-auth userinfo; listCustomEntries
// must not hand that back to a remote client unredacted.
const customProviderEntry = plain
  .pipe(CustomProviderEntrySchema)
  .transform((entry) => ({
    ...entry,
    baseUrl: redactUrl(entry.baseUrl),
    ...(entry.modelsEndpoint
      ? { modelsEndpoint: redactUrl(entry.modelsEndpoint) }
      : {}),
  }));
const customProviderEntries = plain.pipe(
  z.object({
    entries: z.array(customProviderEntry),
  }),
);

export function redactCustomProviderEntries(data: unknown): unknown {
  return project(
    customProviderEntries,
    data,
  ) satisfies ProviderListCustomEntriesResult;
}

/** The reply of `provider:addCustomEntry` and `provider:updateCustomEntry`. */
export function redactCustomProviderEntry(data: unknown): unknown {
  return project(
    plain.pipe(z.object({ entry: customProviderEntry })),
    data,
  ) satisfies ProviderAddCustomEntryResult;
}

const uploadPath =
  /(?:^|[\\/])uploads[\\/][A-Za-z0-9_-]+[\\/]([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?:\.[A-Za-z0-9]+)?$/i;

function redactFile(file: string): string {
  const match = uploadPath.exec(file);
  return match ? 'ptah-upload:' + match[1] : '(host file)';
}

const redactedFiles = z.array(z.string().transform(redactFile));
const redactedImages = z.array(
  plain.pipe(
    z.object({
      mediaType: z.string(),
      data: z.string().transform(() => ''),
    }),
  ),
);

const queuedItem = plain.pipe(
  z.object({
    clientMessageId: z.string(),
    content: z.string(),
    files: redactedFiles.optional(),
    images: redactedImages.optional(),
  }),
);

const queuedList = plain.pipe(
  z.object({
    items: z.array(queuedItem),
    receipt: z
      .enum(['queued', 'delivered', 'steered', 'pending', 'rejected'])
      .optional(),
    receiptErrorCode: z.string().optional(),
    receiptCommitted: z.boolean().optional(),
  }),
);

export function redactQueuedList(data: unknown): unknown {
  const result = project(queuedList, data);
  if (result.receipt === undefined) delete result.receipt;
  if (result.receiptErrorCode === undefined) delete result.receiptErrorCode;
  if (result.receiptCommitted === undefined) delete result.receiptCommitted;
  return result;
}

// agent:getQueuedMessageBody returns the stored turn verbatim: its files are
// host paths (profile dir, device dir, file name) and its images are held
// bytes. Project them the same way chat:queued-list does.
const queuedMessageBody = plain.pipe(
  z.object({
    text: z.string(),
    turn: plain
      .pipe(
        z.object({
          model: z.string().optional(),
          reasoningEffort: z.string().optional(),
          files: redactedFiles.optional(),
          images: redactedImages.optional(),
        }),
      )
      .optional(),
  }),
);

export function redactQueuedMessageBody(data: unknown): unknown {
  const { text, turn } = project(queuedMessageBody, data);
  if (turn === undefined)
    return { text } satisfies AgentGetQueuedMessageBodyResult;
  const { model, reasoningEffort, files, images } = turn;
  return {
    text,
    turn: {
      ...(model !== undefined ? { model } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(files !== undefined ? { files } : {}),
      ...(images !== undefined ? { images } : {}),
    },
  } satisfies AgentGetQueuedMessageBodyResult;
}

const providerBaseUrls = plain.pipe(
  z.object({
    baseUrl: z
      .string()
      .nullable()
      .transform((url) => (url === null ? null : redactUrl(url))),
    defaultBaseUrl: z
      .string()
      .nullable()
      .transform((url) => (url === null ? null : redactUrl(url))),
  }),
);

export function redactProviderBaseUrls(data: unknown): unknown {
  return project(providerBaseUrls, data);
}

const providerStatus = plain.pipe(
  z.object({
    defaultProvider: z.string(),
    providers: z.array(
      plain.pipe(
        z.object({
          name: z.string(),
          displayName: z.string(),
          hasApiKey: z.boolean(),
          isDefault: z.boolean(),
          authType: z.enum(['apiKey', 'oauth', 'cli', 'none']),
          requiresProxy: z.boolean(),
          isLocal: z.boolean(),
          baseUrl: z
            .string()
            .nullable()
            .transform((url) => (url === null ? null : redactUrl(url))),
          baseUrlOverridden: z.boolean(),
        }),
      ),
    ),
  }),
);

export function redactProviderStatus(data: unknown): unknown {
  return project(providerStatus, data);
}

/** Masks credentials in a Git text; a URL loses its user part completely. */
export function redactGitText(text: string): string {
  return redactSecrets(text).replaceAll('[REDACTED]@', '');
}

/** Shown on a device in place of a hook output that the host shortened. */
export const HOOK_OUTPUT_WITHHELD_NOTE = `[The output is longer than ${HOOK_OUTPUT_TAIL_BYTES / 1024} KiB, so it is not shown on a paired device.]\n`;

/**
 * The host keeps only the end of a long hook output, below a note line. That
 * end can start inside a credential of any length, quoted over many lines,
 * where the mask cannot see it. No cut makes the rest safe, so a device gets a
 * note only.
 */
function redactHookOutput(text: string): string {
  return text.startsWith(HOOK_OUTPUT_TRUNCATED_NOTE)
    ? HOOK_OUTPUT_WITHHELD_NOTE
    : redactGitText(text);
}

/**
 * The result of a Git write with credentials masked in every text that Git or
 * a hook can write. The rest of the text stays, so that a device shows why a
 * commit or a push failed.
 */
export function redactGitWriteResult(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('Unexpected Git response shape');
  const result: Record<string, unknown> = { ...data };
  for (const key of [
    'error',
    'message',
    'stdout',
    'stderr',
    'hookOutput',
    'subject',
  ]) {
    const text = result[key];
    if (typeof text !== 'string') continue;
    result[key] =
      key === 'hookOutput' ? redactHookOutput(text) : redactGitText(text);
  }
  return result;
}
