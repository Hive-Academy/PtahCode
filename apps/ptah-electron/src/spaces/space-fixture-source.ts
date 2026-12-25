/**
 * E2E only: serves Space documents from a directory until the app connection
 * manager exists. `main.ts` installs it only for an unpackaged `PTAH_E2E` run.
 *
 * `<host>.<spaceKey>.html` is the document. `<host>.<spaceKey>.json` holds
 * `{ serverUrl, csp }`, the values that a real launch takes from the connection
 * and from `_meta.ui.csp`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildSpaceCsp,
  classifySpaceServer,
} from '@ptah-extension/shared/mcp-apps-contracts';
import {
  SPACE_APP_MIME_TYPE,
  type SpaceDocumentSource,
} from './space-document-source';
import { isPublicSuffixHost } from './space-public-suffix';

export function createSpaceFixtureSource(
  directory: string,
): SpaceDocumentSource {
  const served = new Set<string>();
  const file = (host: string, spaceKey: string, extension: string): string =>
    join(directory, `${host}.${spaceKey}.${extension}`);
  const isOpen = (host: string, spaceKey: string): boolean =>
    !served.has(`${host}.${spaceKey}`) &&
    existsSync(file(host, spaceKey, 'html'));

  return {
    isOpen,
    take(host, spaceKey) {
      if (!isOpen(host, spaceKey)) return null;
      const meta = JSON.parse(
        readFileSync(file(host, spaceKey, 'json'), 'utf8'),
      ) as { serverUrl: string; csp?: Record<string, unknown> };
      const serverClass = classifySpaceServer(meta.serverUrl);
      if (!serverClass) return null;
      served.add(`${host}.${spaceKey}`);
      return {
        body: readFileSync(file(host, spaceKey, 'html')),
        mimeType: SPACE_APP_MIME_TYPE,
        contentSecurityPolicy: buildSpaceCsp(meta.csp, {
          serverClass,
          isPublicSuffix: isPublicSuffixHost,
        }).header,
      };
    },
    notifyTeardown(host, spaceKey) {
      console.info(`[Spaces] frame teardown ${host}/${spaceKey}`);
    },
  };
}
