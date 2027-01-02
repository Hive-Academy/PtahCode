import {
  authProviderIdOfSecretKey,
  PROVIDER_KEY_SECRET_PREFIX,
} from '@ptah-extension/platform-core';
import {
  isBuiltInProviderId,
  piDefaultOutputLimit,
  UNSLOTH_PROVIDER_ENTRY,
} from '@ptah-extension/shared';
import { loopbackOrigin } from './loopback-origin';

/** Reviewed host routing data. Stored connections must be explicitly bound at setup. */
export const PI_MODEL_SOURCES = Object.freeze({
  'unsloth-local': Object.freeze({
    id: 'unsloth-local',
    label: 'Unsloth Local',
    selector: 'saved-local',
    protocol: 'openai-completions',
    origin: 'loopback',
    root: '/v1',
    route: '/chat/completions',
    keyRequired: true,
    slot: 'connection',
    header: 'bearer',
    models: 'saved',
    context: 'loaded',
    defaultTools: 'small',
    // A local model can read a long prompt for minutes before its first byte.
    firstByteMs: 300_000,
    idleMs: 180_000,
    totalMs: 2 * 60 * 60_000,
    pricing: 'local',
  } as const),
  anthropic: Object.freeze({
    id: 'anthropic',
    label: 'Anthropic',
    selector: 'anthropic',
    protocol: 'anthropic-messages',
    origin: 'https://api.anthropic.com',
    root: '/v1',
    route: '/messages',
    keyRequired: true,
    slot: 'direct',
    header: 'x-api-key',
    models: 'direct-catalog',
    context: 'catalog',
    defaultTools: 'full',
    firstByteMs: 60_000,
    idleMs: 90_000,
    totalMs: 30 * 60_000,
    pricing: 'metered',
  } as const),
});
export const PI_TOOL_RESULT_RESERVE = 512;
export type PiSourceId = keyof typeof PI_MODEL_SOURCES;
export interface PiStoredModel {
  readonly sourceId: PiSourceId;
  readonly connectionId: string;
  readonly protocol: (typeof PI_MODEL_SOURCES)[PiSourceId]['protocol'];
  readonly auth: 'api-key';
  readonly apiRoot: string;
  readonly model: string;
  readonly contextWindow: number;
  readonly outputLimit?: number;
  readonly keyRevision: number;
  readonly consentRevision: number;
  readonly endpointRevision: number;
}

function positive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

export function piSourceOrigin(
  sourceId: PiSourceId,
  connectionId: string,
  apiRoot: string,
): string {
  const record = PI_MODEL_SOURCES[sourceId];
  const fail = (): never => {
    throw new Error('Invalid Pi model source');
  };
  let origin: string;
  if (record.origin === 'loopback') {
    if (
      (isBuiltInProviderId(connectionId) &&
        connectionId !== UNSLOTH_PROVIDER_ENTRY.id) ||
      authProviderIdOfSecretKey(PROVIDER_KEY_SECRET_PREFIX + connectionId) !==
        connectionId
    )
      return fail();
    // No `localhost` mapping: the chat runtime sends the key to the saved
    // address as written, so only a literal loopback address qualifies.
    const root = /^(.*)\/v1\/?$/.exec(apiRoot);
    const loopback = root ? loopbackOrigin(root[1]) : undefined;
    if (!loopback) return fail();
    origin = loopback;
  } else {
    origin = record.origin;
    if (
      connectionId !== record.selector ||
      ![origin + record.root, origin + record.root + '/'].includes(apiRoot)
    )
      return fail();
  }
  return origin;
}

export function bindPiModel(stored: PiStoredModel) {
  const fail = (): never => {
    throw new Error('Invalid Pi model binding');
  };
  if (!Object.hasOwn(PI_MODEL_SOURCES, stored.sourceId)) return fail();
  const record = PI_MODEL_SOURCES[stored.sourceId];
  if (
    stored.auth !== 'api-key' ||
    stored.protocol !== record.protocol ||
    typeof stored.connectionId !== 'string' ||
    stored.connectionId.length > 256 ||
    typeof stored.model !== 'string' ||
    !/^[a-zA-Z0-9_.:@/-]{1,256}$/.test(stored.model) ||
    ![
      stored.keyRevision,
      stored.consentRevision,
      stored.endpointRevision,
      stored.contextWindow,
    ].every(positive) ||
    (stored.outputLimit !== undefined && !positive(stored.outputLimit))
  )
    return fail();
  const origin = piSourceOrigin(
    stored.sourceId,
    stored.connectionId,
    stored.apiRoot,
  );
  const maxOutput = Math.min(
    piDefaultOutputLimit(stored.contextWindow),
    stored.outputLimit ?? Infinity,
  );
  if (
    stored.contextWindow <= PI_TOOL_RESULT_RESERVE + maxOutput ||
    !positive(maxOutput)
  )
    return fail();
  return Object.freeze({
    sourceId: record.id,
    connectionId: stored.connectionId,
    model: stored.model,
    protocol: record.protocol,
    contextWindow: stored.contextWindow,
    keyRevision: stored.keyRevision,
    consentRevision: stored.consentRevision,
    endpointRevision: stored.endpointRevision,
    record,
    maxOutput,
    endpoint: origin + record.root + record.route,
  });
}
export type PiModelBinding = ReturnType<typeof bindPiModel>;
