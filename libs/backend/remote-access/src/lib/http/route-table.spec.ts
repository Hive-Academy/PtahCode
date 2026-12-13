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
        (id === 'RT-03'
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
          ['RT-03', 'RT-05'].includes(id)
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
it('ignores forwarded and identity headers without changing authority or pairing state', () => {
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
      authority: { class: 'loopback' },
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
    expect(classifyRequest(input, a, files)).toMatchObject({ rule: 'origin' });
  }
});
