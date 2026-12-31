/**
 * Unit tests for KeenableSearchProvider.
 *
 * Keenable uses native fetch() - no SDK. We stub `global.fetch` directly and
 * verify request shape (URL, headers, body), response parsing, and error
 * mapping for 401/429/5xx/timeout.
 */

import 'reflect-metadata';

import { KeenableSearchProvider } from './keenable.provider';

type FetchArgs = Parameters<typeof fetch>;
type FetchReturn = ReturnType<typeof fetch>;

const KEENABLE_URL = 'https://api.keenable.ai/v1/search';

interface StubResponseInit {
  ok: boolean;
  status: number;
  statusText?: string;
  body: unknown;
}

function stubResponse(init: StubResponseInit): Response {
  return {
    ok: init.ok,
    status: init.status,
    statusText: init.statusText ?? '',
    json: jest.fn().mockResolvedValue(init.body),
  } as unknown as Response;
}

const originalFetch = global.fetch;

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  global.fetch = originalFetch;
});

function mockFetch(init: StubResponseInit) {
  const fetchMock = jest.fn<FetchReturn, FetchArgs>();
  fetchMock.mockResolvedValue(stubResponse(init));
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe('KeenableSearchProvider', () => {
  it('exposes provider name "keenable"', () => {
    expect(new KeenableSearchProvider('k').name).toBe('keenable');
  });

  it('POSTs query and max_results to the keyed Keenable endpoint with X-API-Key', async () => {
    const fetchMock = mockFetch({
      ok: true,
      status: 200,
      body: { results: [] },
    });
    await new KeenableSearchProvider('keen_test').search('typescript tips', 4);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(KEENABLE_URL);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'X-API-Key': 'keen_test',
      'Content-Type': 'application/json',
    });
    expect(init?.body).toBe(
      JSON.stringify({ query: 'typescript tips', max_results: 4 }),
    );
    expect(init?.signal).toBeDefined();
  });

  it('caps max_results at 50', async () => {
    const fetchMock = mockFetch({
      ok: true,
      status: 200,
      body: { results: [] },
    });
    await new KeenableSearchProvider('k').search('q', 80);
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.body).toBe(JSON.stringify({ query: 'q', max_results: 50 }));
  });

  it('maps results into the canonical shape using snippet', async () => {
    mockFetch({
      ok: true,
      status: 200,
      body: {
        results: [
          { title: 'One', url: 'https://example.com/1', snippet: 'First' },
          { url: 'https://example.com/2' },
        ],
      },
    });
    const out = await new KeenableSearchProvider('k').search('q', 5);
    expect(out.summary).toBeUndefined();
    expect(out.results).toEqual([
      { title: 'One', url: 'https://example.com/1', snippet: 'First' },
      { title: '', url: 'https://example.com/2', snippet: '' },
    ]);
  });

  it('drops items without a string url and blanks non-string text', async () => {
    mockFetch({
      ok: true,
      status: 200,
      body: {
        results: [
          { title: 'No url', snippet: 's' },
          { title: 'Numeric url', url: 123, snippet: 's' },
          null,
          'text',
          { title: 7, url: 'https://example.com/ok', snippet: { a: 1 } },
        ],
      },
    });
    const out = await new KeenableSearchProvider('k').search('q', 5);
    expect(out.results).toEqual([
      { title: '', url: 'https://example.com/ok', snippet: '' },
    ]);
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'oops'],
  ])('fails with a provider error when the body is %s', async (_l, body) => {
    mockFetch({ ok: true, status: 200, body });
    await expect(
      new KeenableSearchProvider('k').search('q', 5),
    ).rejects.toThrow('Keenable API error: unexpected response body.');
  });

  it.each([
    ['an object', {}],
    ['a string', 'x'],
    ['null', null],
  ])('fails with a provider error when results is %s', async (_l, results) => {
    mockFetch({ ok: true, status: 200, body: { results } });
    await expect(
      new KeenableSearchProvider('k').search('q', 5),
    ).rejects.toThrow('Keenable API error: unexpected results format.');
  });

  it('returns no results when the response has none', async () => {
    mockFetch({ ok: true, status: 200, body: {} });
    const out = await new KeenableSearchProvider('k').search('q', 5);
    expect(out.results).toEqual([]);
  });

  it.each([401, 403])(
    'maps HTTP %s to an invalid key error',
    async (status) => {
      mockFetch({ ok: false, status, body: {} });
      await expect(
        new KeenableSearchProvider('k').search('q', 5),
      ).rejects.toThrow(/invalid or expired API key/);
    },
  );

  it('maps HTTP 429 to a rate limit error', async () => {
    mockFetch({ ok: false, status: 429, body: {} });
    await expect(
      new KeenableSearchProvider('k').search('q', 5),
    ).rejects.toThrow(/rate limit exceeded/);
  });

  it('maps other failures to an HTTP error', async () => {
    mockFetch({ ok: false, status: 500, statusText: 'Server Error', body: {} });
    await expect(
      new KeenableSearchProvider('k').search('q', 5),
    ).rejects.toThrow('Keenable API error: HTTP 500 Server Error');
  });

  it('maps an aborted request to a timeout error', async () => {
    const fetchMock = jest.fn<FetchReturn, FetchArgs>();
    fetchMock.mockRejectedValue(
      Object.assign(new Error('aborted'), { name: 'AbortError' }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    await expect(
      new KeenableSearchProvider('k').search('q', 5),
    ).rejects.toThrow(/timed out/);
  });
});
