import * as http from 'node:http';
import * as https from 'node:https';
import { z } from 'zod';
import type { PiSettingsModel } from '@ptah-extension/shared';
import { piSourceOrigin } from './pi-model-source';

type CatalogResult =
  | { models: PiSettingsModel[]; skippedIds?: boolean }
  | { failure: 'missing-key' | 'refused' | 'unavailable' | 'stale' | 'empty' };

/** One listed model; `loaded` is absent when the server does not say. */
export interface LoopbackModelRow {
  readonly id: string;
  readonly contextWindow: number | undefined;
  readonly loaded?: boolean;
}

/** A model list read, where `unreachable` means that nothing answered at the origin. */
export type LoopbackModelsResult =
  | { models: LoopbackModelRow[]; skippedIds?: boolean }
  /** `skippedIds`: the server listed models, but no ID passed validation. */
  | { failure: 'empty'; skippedIds?: true }
  | { failure: 'missing-key' | 'refused' | 'unavailable' | 'unreachable' };

// degradation-audit: optional-capability — Zod drops invalid optional context limits while retaining the model ID.
const tokens = z.number().int().positive().optional().catch(undefined);
const row = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_.:@/-]{1,256}$/),
  loaded_context_length: tokens,
  max_model_len: tokens,
  // Unsloth: the loaded size of a loaded model only.
  // degradation-audit: optional-capability — Zod drops an invalid optional flag, so the model counts as not reported.
  loaded: z.boolean().optional().catch(undefined),
  context_length: tokens,
});
const catalog = z.object({ data: z.array(z.unknown()).max(4096) });

/**
 * Reads `origin + '/v1/models'` once. The caller validated `origin` as a
 * server on this computer and owns the timeout `signal`. A model ID that
 * contains the key is dropped. Throws when the answer breaks off or is not
 * JSON of the expected shape.
 */
export async function requestLoopbackModels(
  origin: string,
  key: string | undefined,
  signal: AbortSignal,
): Promise<LoopbackModelsResult> {
  const transport = origin.startsWith('https:') ? https : http;
  // A private direct agent bypasses a proxy-configured global agent. Node's HTTP client never follows redirects.
  const agent = new transport.Agent({ keepAlive: false });
  try {
    const response = await new Promise<http.IncomingMessage | undefined>(
      (resolve) => {
        transport
          .get(
            origin + '/v1/models',
            {
              signal,
              agent,
              headers: key ? { Authorization: 'Bearer ' + key } : {},
            },
            resolve,
          )
          // A refused connection, an unknown host or the timeout: nothing answered.
          .once('error', () => resolve(undefined));
      },
    );
    if (!response) return { failure: 'unreachable' };
    try {
      if (response.statusCode === 401 || response.statusCode === 403) {
        return { failure: key ? 'refused' : 'missing-key' };
      }
      if (response.statusCode !== 200) return { failure: 'unavailable' };
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of response) {
        if (!Buffer.isBuffer(chunk)) return { failure: 'unavailable' };
        size += chunk.length;
        if (size > 1024 * 1024) return { failure: 'unavailable' };
        chunks.push(chunk);
      }
      const envelope = catalog.parse(
        JSON.parse(Buffer.concat(chunks).toString('utf8')),
      );
      const models = new Map<string, LoopbackModelRow>();
      let skippedIds = false;
      for (const raw of envelope.data) {
        const item = row.safeParse(raw).data;
        if (!item) {
          skippedIds = true;
          continue;
        }
        if (key && item.id.includes(key)) continue;
        const contextWindow =
          item.loaded_context_length ??
          item.max_model_len ??
          (item.loaded ? item.context_length : undefined);
        // A loaded context size is reported for a loaded model only.
        const loaded =
          item.loaded ??
          (item.loaded_context_length !== undefined ? true : undefined);
        models.set(item.id, {
          id: item.id,
          contextWindow,
          ...(loaded !== undefined ? { loaded } : {}),
        });
      }
      return models.size
        ? {
            models: [...models.values()],
            ...(skippedIds ? { skippedIds } : {}),
          }
        : {
            failure: 'empty',
            ...(skippedIds ? { skippedIds: true as const } : {}),
          };
    } finally {
      response.destroy();
    }
  } finally {
    agent.destroy();
  }
}

export function createStoredLoopbackCatalog(
  readKey: (id: string) => Promise<string | undefined>,
) {
  return async function list(
    connectionId: string,
    origin: string,
    isCurrent: () => boolean,
  ): Promise<CatalogResult> {
    const signal = AbortSignal.timeout(8000);
    try {
      if (
        piSourceOrigin('unsloth-local', connectionId, origin + '/v1') !==
          origin ||
        !isCurrent()
      ) {
        return { failure: 'stale' };
      }
      const deadline = new Promise<never>((_, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(Error('Catalog timeout')),
          { once: true },
        );
      });
      const key = await Promise.race([readKey(connectionId), deadline]);
      // Let the secret store publish queued key changes before checking permission.
      await new Promise<void>((resolve) => setImmediate(resolve));
      signal.throwIfAborted();
      if (!isCurrent()) return { failure: 'stale' };
      const result = await requestLoopbackModels(origin, key, signal);
      if (!isCurrent()) return { failure: 'stale' };
      if ('failure' in result) {
        return {
          failure:
            result.failure === 'unreachable' ? 'unavailable' : result.failure,
        };
      }
      return {
        models: result.models.map(({ id, contextWindow }) => ({
          id,
          contextWindow,
        })),
        ...(result.skippedIds ? { skippedIds: true } : {}),
      };
    } catch {
      return { failure: 'unavailable' };
    }
  };
}
