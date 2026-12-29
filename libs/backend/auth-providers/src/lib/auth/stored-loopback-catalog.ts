import * as http from 'node:http';
import * as https from 'node:https';
import { z } from 'zod';
import type { PiSettingsModel } from '@ptah-extension/shared';
import { piSourceOrigin } from './pi-model-source';

type CatalogResult =
  | { models: PiSettingsModel[]; skippedIds?: boolean }
  | { failure: 'missing-key' | 'refused' | 'unavailable' | 'stale' | 'empty' };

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

async function requestModels(
  origin: string,
  key: string | undefined,
  signal: AbortSignal,
): Promise<CatalogResult> {
  const transport = origin.startsWith('https:') ? https : http;
  // A private direct agent bypasses a proxy-configured global agent. Node's HTTP client never follows redirects.
  const agent = new transport.Agent({ keepAlive: false });
  try {
    const response = await new Promise<http.IncomingMessage>(
      (resolve, reject) => {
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
          .once('error', reject);
      },
    );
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
      const models = new Map<string, PiSettingsModel>();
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
        models.set(item.id, { id: item.id, contextWindow });
      }
      return models.size
        ? {
            models: [...models.values()],
            ...(skippedIds ? { skippedIds } : {}),
          }
        : { failure: 'empty' };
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
      const result = await requestModels(origin, key, signal);
      return isCurrent() ? result : { failure: 'stale' };
    } catch {
      return { failure: 'unavailable' };
    }
  };
}
