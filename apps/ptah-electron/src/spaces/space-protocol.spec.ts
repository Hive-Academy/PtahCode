import {
  createSpaceHandler,
  SPACE_DOCUMENT_MAX_BYTES,
  SPACE_SCHEME_PRIVILEGES,
} from './space-protocol';
import { buildSpaceCsp } from '@ptah-extension/shared/mcp-apps-contracts';
import {
  SPACE_APP_MIME_TYPE,
  type SpaceDocument,
  type SpaceDocumentSource,
} from './space-document-source';

jest.mock('electron', () => ({ session: {} }));

const HOST = 'a'.repeat(26);
const KEY = 'b'.repeat(16);
const URL_OK = `ptah-space://${HOST}/s/${KEY}/index.html`;

function sourceOf(document: SpaceDocument | null): SpaceDocumentSource & {
  taken: string[];
} {
  const taken: string[] = [];
  return {
    taken,
    isOpen: () => document !== null,
    take: (host, spaceKey) => {
      taken.push(`${host}/${spaceKey}`);
      return document;
    },
    notifyTeardown: () => undefined,
  };
}

const document: SpaceDocument = {
  body: new TextEncoder().encode('<p>app</p>'),
  mimeType: SPACE_APP_MIME_TYPE,
  serverUrl: 'https://app.example.com/mcp',
  csp: { connectDomains: ['https://api.example.com', 'https:'] },
};

describe('ptah-space protocol handler', () => {
  it('serves the open document with its CSP and no-store headers', async () => {
    const source = sourceOf(document);
    const response = await createSpaceHandler(source)(new Request(URL_OK));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<p>app</p>');
    expect(Object.fromEntries(response.headers)).toEqual({
      'cache-control': 'no-store',
      'content-security-policy': buildSpaceCsp(document.csp, {
        serverClass: 'public',
        isPublicSuffix: () => false,
      }).header,
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
    });
    expect(source.taken).toEqual([`${HOST}/${KEY}`]);
  });

  it.each([
    `${URL_OK}?a=1`,
    `${URL_OK}#a`,
    `ptah-space://user@${HOST}/s/${KEY}/index.html`,
    `ptah-space://${HOST}:1/s/${KEY}/index.html`,
    `ptah-space://${HOST}/index.html`,
    `ptah-space://${HOST}/s/${KEY}/other.html`,
    `ptah-space://short/s/${KEY}/index.html`,
  ])('refuses %s without a lookup', async (url) => {
    const source = sourceOf(document);
    const request = { url, method: 'GET' } as Request;

    expect((await createSpaceHandler(source)(request)).status).toBe(404);
    expect(source.taken).toEqual([]);
  });

  it('refuses a method other than GET', async () => {
    const source = sourceOf(document);
    const response = await createSpaceHandler(source)(
      new Request(URL_OK, { method: 'POST' }),
    );

    expect(response.status).toBe(404);
    expect(source.taken).toEqual([]);
  });

  it.each([
    ['no open document', null],
    ['another mime type', { ...document, mimeType: 'text/html' }],
    [
      'a document over the size limit',
      { ...document, body: new Uint8Array(SPACE_DOCUMENT_MAX_BYTES + 1) },
    ],
    ['a server URL that is not a web URL', { ...document, serverUrl: 'x:y' }],
  ])('answers 404 for %s', async (_name, value) => {
    const response = await createSpaceHandler(sourceOf(value))(
      new Request(URL_OK),
    );

    expect(response.status).toBe(404);
  });

  it('answers 404 when the source throws', async () => {
    const source = sourceOf(document);
    source.take = () => {
      throw new Error('boom');
    };

    expect((await createSpaceHandler(source)(new Request(URL_OK))).status).toBe(
      404,
    );
  });

  it('keeps the scheme privileges narrow', () => {
    expect(SPACE_SCHEME_PRIVILEGES).toEqual({
      scheme: 'ptah-space',
      privileges: {
        standard: true,
        secure: true,
        corsEnabled: false,
        supportFetchAPI: false,
        allowServiceWorkers: false,
        bypassCSP: false,
      },
    });
  });
});
