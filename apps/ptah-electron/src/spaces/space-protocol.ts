/**
 * Spaces (issue 2016): the `ptah-space:` scheme (`implementation-plan.md` 3.1).
 *
 * It serves one thing: the document of an open Space, one time for each launch.
 */
import { session, type CustomScheme } from 'electron';
import {
  buildSpaceCsp,
  classifySpaceServer,
  parseSpaceDocumentUrl,
  SPACE_PROTOCOL_SCHEME,
} from '@ptah-extension/shared/mcp-apps-contracts';
import {
  SPACE_APP_MIME_TYPE,
  type SpaceDocumentSource,
} from './space-document-source';
import { isPublicSuffixHost } from './space-public-suffix';

export const SPACE_DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Electron accepts one `registerSchemesAsPrivileged` call, so `main.ts` passes
 * this entry together with the other schemes.
 */
export const SPACE_SCHEME_PRIVILEGES: CustomScheme = {
  scheme: SPACE_PROTOCOL_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    corsEnabled: false,
    supportFetchAPI: false,
    allowServiceWorkers: false,
    bypassCSP: false,
  },
};

const notFound = (): Response => new Response(null, { status: 404 });

export function createSpaceHandler(
  source: SpaceDocumentSource,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const target = parseSpaceDocumentUrl(request.url);
    if (request.method !== 'GET' || !target) return notFound();
    try {
      const document = source.take(target.host, target.spaceKey);
      if (
        !document ||
        document.mimeType !== SPACE_APP_MIME_TYPE ||
        document.body.byteLength > SPACE_DOCUMENT_MAX_BYTES
      ) {
        return notFound();
      }
      const serverClass = classifySpaceServer(document.serverUrl);
      if (!serverClass) return notFound();
      const csp = buildSpaceCsp(document.csp, {
        serverClass,
        isPublicSuffix: isPublicSuffixHost,
      });
      for (const { list, value, reason } of csp.rejected) {
        console.warn(`[Spaces] CSP ${list} dropped "${value}": ${reason}`);
      }
      return new Response(Uint8Array.from(document.body), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': csp.header,
        },
      });
    } catch {
      // degradation-audit: optional-capability - a failed lookup fails closed.
      return notFound();
    }
  };
}

export function registerSpaceHandler(source: SpaceDocumentSource): void {
  session.defaultSession.protocol.handle(
    SPACE_PROTOCOL_SCHEME,
    createSpaceHandler(source),
  );
}
