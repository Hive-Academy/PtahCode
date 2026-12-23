import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { get } from 'node:https';
import type { GhAsset } from './gh-release-catalog';
import type { GhRequestPort } from './github-ports';

export const ghRequest: GhRequestPort = {
  request(url, signal) {
    return new Promise((resolve, reject) => {
      const req = get(url, { signal, agent: false }, (response) => {
        resolve({
          status: response.statusCode ?? 0,
          location: response.headers.location,
          body: response,
        });
      });
      req.once('error', () => reject(new Error('download')));
    });
  },
};

export async function downloadGh(
  asset: GhAsset,
  file: FileHandle,
  signal: AbortSignal,
  port = ghRequest,
): Promise<void> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const deadline = setTimeout(abort, 600_000);
  const idle = setTimeout(abort, 30_000);
  signal.addEventListener('abort', abort, { once: true });
  let failure = 'download';
  try {
    signal.throwIfAborted();
    let url = new URL(asset.url);
    for (let hop = 0; hop <= 3; hop++) {
      if (
        url.protocol !== 'https:' ||
        url.port ||
        url.username ||
        url.password ||
        !(
          url.href === asset.url ||
          url.hostname === 'release-assets.githubusercontent.com'
        )
      )
        throw new Error('download');
      const response = await port.request(url.href, controller.signal);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body[Symbol.asyncIterator]().return?.();
        if (!response.location) throw new Error('download');
        url = new URL(response.location, url);
        continue;
      }
      if (response.status !== 200) throw new Error('download');
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of response.body) {
        controller.signal.throwIfAborted();
        if (chunk.length === 0) continue;
        idle.refresh();
        size += chunk.length;
        if (size > asset.bytes) {
          failure = 'integrity';
          throw new Error(failure);
        }
        hash.update(chunk);
        await file.writeFile(chunk);
      }
      controller.signal.throwIfAborted();
      if (size === asset.bytes && hash.digest('hex') === asset.sha256) return;
      failure = 'integrity';
      throw new Error(failure);
    }
    throw new Error(failure);
  } catch {
    throw new Error(signal.aborted ? 'cancelled' : failure);
  } finally {
    abort();
    clearTimeout(deadline);
    clearTimeout(idle);
    signal.removeEventListener('abort', abort);
  }
}
