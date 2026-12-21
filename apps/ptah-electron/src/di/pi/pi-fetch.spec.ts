import { promises as dns } from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { Readable } from 'node:stream';
import { piFetchOperation, piFetchTool } from './pi-fetch';

// Exercise the real classifier without initializing the browser or Chrome services.
jest.mock('@ptah-extension/vscode-lm-tools', () =>
  jest.requireActual(
    '../../../../../libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/private-network',
  ),
);
jest.mock('chrome-launcher', () => {
  throw Error('Unexpected Chrome import');
});
jest.mock('chrome-remote-interface', () => {
  throw Error('Unexpected browser import');
});
jest.mock('node:http', () => ({ request: jest.fn() }));
jest.mock('node:https', () => ({ request: jest.fn() }));
jest.mock('node:dns', () => ({ promises: { lookup: jest.fn() } }));
// Jest uses CommonJS here. Run the installed ESM parser in Node and omit circular links.
jest.mock('parse5', () => ({
  parse(html: string) {
    const { execFileSync } =
      jest.requireActual<typeof import('node:child_process')>(
        'node:child_process',
      );
    const script = `import {parse} from 'parse5';
      import {readFileSync} from 'node:fs';
      console.log(JSON.stringify(parse(readFileSync(0, 'utf8')), (key, value) =>
        key === 'parentNode' ? undefined : value));`;
    return JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        input: html,
        encoding: 'utf8',
      }),
    );
  },
}));

const lookup = dns.lookup as jest.Mock;
const get = https.request as jest.Mock;
const ok = () => undefined;
const site = 'https://example.org/';
function prepare(url = site) {
  return piFetchOperation.prepare({ url }, ok);
}
async function run(url = site, signal = new AbortController().signal) {
  return (await prepare(url)).execute(ok, signal);
}

function reply(
  statusCode = 200,
  headers: http.IncomingHttpHeaders = { 'content-type': 'text/plain' },
  parts: (string | Buffer)[] = ['ok'],
) {
  const response = Object.assign(Readable.from(parts), { statusCode, headers });
  return (
    _url: URL,
    _options: http.RequestOptions,
    done: (value: typeof response) => void,
  ) => ({
    on: () => ({ end: () => done(response) }),
  });
}

describe(piFetchTool.name, () => {
  beforeEach(() => {
    jest.resetAllMocks();
    lookup.mockResolvedValue([{ address: '93.184.216.34' }]);
    get.mockImplementation(reply());
  });

  it('does no DNS before approval and pins one checked address without session headers', async () => {
    expect(piFetchOperation.kind).toBe('ordinary');
    const page = await prepare(site + '#fragment');
    expect(page.card).toEqual({ url: site });
    expect(lookup).not.toHaveBeenCalled();
    await expect(
      page.execute(ok, new AbortController().signal),
    ).resolves.toContain('Untrusted');
    expect(lookup).toHaveBeenCalledWith('example.org', { all: true });
    const [url, options] = get.mock.calls[0];
    expect(url.hostname).toBe('example.org');
    expect(options.agent).toBe(false);
    expect(options.headers).toEqual({ 'Accept-Encoding': 'identity' });
    const connected = jest.fn();
    options.lookup('example.org', {}, connected);
    expect(connected).toHaveBeenCalledWith(null, '93.184.216.34', 4);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it.each([
    'ftp://example.org',
    'https://user@example.org',
    'http://example.org:8080',
    'http://127.1',
    'http://[::ffff:10.0.0.1]',
    'http://metadata.google.internal',
    'invalid',
  ])('rejects %s', async (url) => {
    await expect(run(url)).rejects.toThrow('public');
    expect(lookup).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it.each([
    '10.0.0.1',
    '169.254.169.254',
    '::1',
    'fc00::3',
    'bad',
    '2002:abcd::1',
  ])('checks every DNS answer including %s', async (address) => {
    lookup.mockResolvedValue([{ address: '93.184.216.34' }, { address }]);
    await expect(run()).rejects.toThrow('public');
    expect(get).not.toHaveBeenCalled();
  });

  it('prefers a checked IPv4 address and still accepts IPv6-only hosts', async () => {
    const v6 = { address: '2606:4700:4700::1111' };
    lookup
      .mockResolvedValueOnce([v6, { address: '93.184.216.34' }])
      .mockResolvedValueOnce([v6]);
    await run();
    await run();
    expect(get.mock.calls.map(([, options]) => options.family)).toEqual([4, 6]);
  });

  it('marks only truncated pages and stops before a split character', async () => {
    const type = { 'content-type': 'text/plain' };
    const prefix = 'a'.repeat(63999);
    get
      .mockImplementationOnce(reply(200, type, [prefix + '😀']))
      .mockImplementationOnce(reply(200, type, [prefix + 'b']));
    const page = await run();
    expect(page).toContain('Page truncated');
    expect(page.split('\n').at(-1)).toBe(prefix);
    expect(await run()).not.toContain('truncated');
  });

  it('explains unsupported charsets and invalid UTF-8', async () => {
    get
      .mockImplementationOnce(
        reply(200, { 'content-type': 'text/html; Charset="iso-8859-1"' }),
      )
      .mockImplementationOnce(
        reply(200, { 'content-type': 'text/plain' }, [Buffer.from([255])]),
      );
    await expect(run()).rejects.toThrow(/charset.*UTF-8/);
    await expect(run()).rejects.toThrow(/decode.*UTF-8/);
  });

  it('checks the same name again after a relative redirect', async () => {
    lookup
      .mockResolvedValueOnce([{ address: '93.184.216.34' }])
      .mockResolvedValueOnce([{ address: '127.0.0.1' }]);
    get.mockImplementationOnce(reply(302, { location: '/next' }));
    await expect(run()).rejects.toThrow('public');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('permits five redirects, blocks a sixth and rejects redirect credentials', async () => {
    for (let i = 0; i < 5; i++)
      get.mockImplementationOnce(reply(301, { location: site }));
    await expect(run()).resolves.toContain('ok');
    get.mockImplementation(reply(307, { location: site }));
    await expect(run()).rejects.toThrow('five');
    expect(get).toHaveBeenCalledTimes(12);
    get.mockImplementationOnce(
      reply(308, { location: 'http://user@example.org' }),
    );
    await expect(run()).rejects.toThrow('public');
  });

  it('parses HTML as text and drops scripts and styles', async () => {
    (http.request as jest.Mock).mockImplementation(
      reply(200, { 'content-type': 'text/html; charset=utf-8' }, [
        '<p>A &amp; B</p><script>evil</script><style>bad</style>',
      ]),
    );
    expect(await run('http://example.org:80')).toMatch(/\nA & B$/);
  });

  it('bounds bytes before and during streaming and rejects binary and compressed data', async () => {
    const type = { 'content-type': 'text/plain' };
    get
      .mockImplementationOnce(
        reply(200, { ...type, 'content-length': '1048577' }),
      )
      .mockImplementationOnce(reply(200, type, ['a'.repeat(1048576), 'b']))
      .mockImplementationOnce(reply(200, { 'content-type': 'image/png' }))
      .mockImplementationOnce(
        reply(200, { ...type, 'content-encoding': 'gzip' }),
      );
    for (const message of ['1 MiB', '1 MiB', 'text', 'text'])
      await expect(run()).rejects.toThrow(message);
  });

  it('enforces one deadline across resolution and redirects', async () => {
    const deadline = new AbortController();
    const timer = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(deadline.signal);
    try {
      get.mockImplementationOnce(reply(302, { location: '/next' }));
      lookup
        .mockResolvedValueOnce([{ address: '93.184.216.34' }])
        .mockImplementationOnce(() => {
          deadline.abort();
          return new Promise(() => undefined);
        });
      await expect(run()).rejects.toThrow('timed out');
      expect(timer).toHaveBeenCalledWith(10000);
      expect(timer).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledTimes(1);
    } finally {
      timer.mockRestore();
    }
  });

  it('cancels stalled resolution and sanitizes network errors', async () => {
    const stop = new AbortController();
    lookup
      .mockImplementationOnce(() => {
        stop.abort();
        return new Promise(() => undefined);
      })
      .mockRejectedValueOnce(new Error('private detail'));
    await expect(run(site, stop.signal)).rejects.toThrow('stopped');
    await expect(run()).rejects.toThrow(/^WebFetch failed\.$/);
    expect(get).not.toHaveBeenCalled();
  });
});
