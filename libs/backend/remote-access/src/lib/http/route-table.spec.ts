import { PairingCodeManager } from '../pairing/pairing-code-manager';
import { RemoteAccessSettingsStore } from '../store/remote-access-settings-store';
import { classifyRequest } from './route-table';
import { AllowedAuthorities } from './origin-policy';
import type { StaticResolver } from './static-files';
const allowed = new AllowedAuthorities(47811, Date);
const host = '127.0.0.1:47811';
const origin = 'http://' + host;
const files: StaticResolver = {
  resolve: (root, parts) =>
    root === 'assets' || parts[0] === 'main.js'
      ? { path: parts.join('/'), mime: 'test', cache: 'no-store' }
      : null,
};
it.each([
  ['/', 'RT-01'],
  ['/index.html', 'RT-01'],
  ['/main.js', 'RT-01'],
  ['/__ptah/bridge.js', 'RT-01'],
  ['/__ptah/overlay.css', 'RT-01'],
  ['/pair?reason=expired', 'RT-02'],
  ['/pair/pair.js', 'RT-02'],
  ['/pair/pair.css', 'RT-02'],
  ['/api/pair', 'RT-03'],
  ['/api/session', 'RT-04'],
  ['/ws', 'RT-05'],
  ['/api/upload', 'RT-06'],
  ['/api/upload/x', '404'],
  ['/missing', '404'],
])('checks every method and upgrade flag for %s', (rawUrl, id) => {
  for (const method of [
    'GET',
    'HEAD',
    'POST',
    'PUT',
    'DELETE',
    'OPTIONS',
    'PATCH',
  ])
    for (const isUpgrade of [true, false]) {
      const input = { host, origin, rawUrl, method, isUpgrade };
      const valid =
        isUpgrade === (id === 'RT-05') &&
        (['RT-03', 'RT-06'].includes(id)
          ? method === 'POST'
          : method === 'GET' ||
            (method === 'HEAD' && ['RT-01', 'RT-02'].includes(id)));
      const refusal = id === '404' ? 404 : valid ? null : 405;
      expect(classifyRequest(input, allowed, files)).toMatchObject(
        refusal ? { status: refusal } : { outcome: 'route', row: { id } },
      );
      expect(
        classifyRequest({ ...input, origin: 'null' }, allowed, files),
      ).toMatchObject({ status: refusal ?? 403 });
      if (!refusal)
        expect(
          classifyRequest({ ...input, origin: undefined }, allowed, files),
        ).toMatchObject(
          ['RT-03', 'RT-05', 'RT-06'].includes(id)
            ? { rule: 'origin' }
            : { outcome: 'route' },
        );
    }
});
it.each([
  '/../x',
  '/%2e%2e/ws',
  'http://test/pair',
  '/./pair',
  '/a/../ws',
  '/%70air',
])('checks Host before %s', (rawUrl) => {
  for (const isUpgrade of [true, false]) {
    const input = { method: 'GET', rawUrl, origin, isUpgrade };
    expect(
      classifyRequest({ ...input, host: 'evil.net' }, allowed, files),
    ).toMatchObject({ status: 403, rule: 'host' });
    expect(classifyRequest({ ...input, host }, allowed, files)).toMatchObject({
      status: 404,
    });
  }
});
it('routes RT-06 to the upload api only with the exact Origin, never Origin: null', () => {
  const input = {
    host,
    method: 'POST',
    rawUrl: '/api/upload',
    isUpgrade: false,
  };
  expect(classifyRequest({ ...input, origin }, allowed, files)).toEqual({
    outcome: 'route',
    row: {
      id: 'RT-06',
      methods: ['POST'],
      upgrade: false,
      origin: 'required-exact',
    },
    target: { kind: 'api', name: 'upload' },
    authority: allowed.matchHost(host),
  });
  for (const bad of [
    undefined,
    'null',
    'http://127.0.0.1:47812',
    'https://127.0.0.1:47811',
    'http://evil.net',
  ])
    expect(classifyRequest({ ...input, origin: bad }, allowed, files)).toEqual({
      outcome: 'refuse',
      status: 403,
      rule: 'origin',
    });
});
const PROXY_HEADER_SAMPLES: Record<string, string> = {
  'X-Forwarded-For': '100.64.0.1',
  'X-Forwarded-Host': 'node.ts.net',
  'X-Forwarded-Proto': 'https',
  // Not in any fixed list: proves the X-Forwarded-* rule is a prefix match.
  'X-Forwarded-Port': '443',
  'X-Forwarded-Foo': 'bar',
  'x-FORWARDED-server': 'proxy.example',
  Forwarded: 'for=100.64.0.1',
  'Tailscale-User-Login': 'owner',
};
const LOOPBACK_ROUTES = [
  ['/', 'GET', false],
  ['/api/pair', 'POST', false],
  ['/api/upload', 'POST', false],
  ['/ws', 'GET', true],
] as const;
it.each(Object.entries(PROXY_HEADER_SAMPLES))(
  'blocks a loopback Host carrying %s, on every route (P2-Q1)',
  (name, value) => {
    const a = new AllowedAuthorities(47811, Date);
    const headers = { [name]: value };
    for (const [rawUrl, method, isUpgrade] of LOOPBACK_ROUTES)
      expect(
        classifyRequest(
          { host, origin, method, isUpgrade, rawUrl, headers },
          a,
          files,
        ),
      ).toMatchObject({ status: 403, rule: 'host' });
  },
);
it('still routes a plain loopback request carrying no forwarded or identity header', () => {
  const a = new AllowedAuthorities(47811, Date);
  for (const [rawUrl, method, isUpgrade] of LOOPBACK_ROUTES)
    expect(
      classifyRequest({ host, origin, method, isUpgrade, rawUrl }, a, files),
    ).toMatchObject({ outcome: 'route', authority: { class: 'loopback' } });
});
it('does not treat a header that only contains x-forwarded- (not as a prefix) as proxied', () => {
  const a = new AllowedAuthorities(47811, Date);
  for (const name of ['X-Not-X-Forwarded-For', 'X-Forwarded', 'Forwarded-For'])
    for (const [rawUrl, method, isUpgrade] of LOOPBACK_ROUTES)
      expect(
        classifyRequest(
          { host, origin, method, isUpgrade, rawUrl, headers: { [name]: 'x' } },
          a,
          files,
        ),
      ).toMatchObject({ outcome: 'route', authority: { class: 'loopback' } });
});
it('still routes a tailnet Host carrying the headers Serve always adds', () => {
  const a = new AllowedAuthorities(47811, Date);
  a.setManual({ host: 'node.ts.net', port: 443 }, true);
  const tailnetHost = 'node.ts.net';
  const tailnetOrigin = 'https://node.ts.net';
  const headers = {
    'X-Forwarded-For': '100.64.0.1',
    'Tailscale-User-Login': 'owner',
  };
  for (const [rawUrl, method, isUpgrade] of LOOPBACK_ROUTES)
    expect(
      classifyRequest(
        {
          host: tailnetHost,
          origin: tailnetOrigin,
          method,
          isUpgrade,
          rawUrl,
          headers,
        },
        a,
        files,
      ),
    ).toMatchObject({
      outcome: 'route',
      authority: { class: 'tailnet-manual' },
    });
});
it('denies only the request that forges a header, without changing authority or pairing state', () => {
  const a = new AllowedAuthorities(47811, Date);
  a.setManual({ host: 'node.ts.net', port: 443 }, true);
  const manager = new PairingCodeManager(Date);
  manager.create(60, { kind: 'loopback' });
  const code = manager.active;
  const settings = new RemoteAccessSettingsStore('unused');
  const snapshot = settings.current;
  const before = a.matchHost('node.ts.net');
  const headers = {
    'X-Forwarded-Host': 'node.ts.net',
    'Tailscale-User-Login': 'owner',
  };
  for (const method of ['GET', 'HEAD']) {
    const input = {
      host,
      origin,
      method,
      isUpgrade: false,
      rawUrl: '/',
      headers,
    };
    expect(classifyRequest(input, a, files)).toMatchObject({
      status: 403,
      rule: 'host',
    });
    expect(a.matchHost('node.ts.net')).toEqual(before);
    expect(manager.active).toEqual(code);
    expect(settings.current).toEqual(snapshot);
  }
  for (const isUpgrade of [true, false]) {
    const input = {
      host,
      origin: 'https://node.ts.net',
      method: isUpgrade ? 'GET' : 'POST',
      isUpgrade,
      rawUrl: isUpgrade ? '/ws' : '/api/pair',
      headers,
    };
    expect(classifyRequest(input, a, files)).toMatchObject({
      status: 403,
      rule: 'host',
    });
  }
});
