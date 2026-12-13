import {
  AllowedAuthorities,
  parseHostHeader,
  parseOrigin,
  parseManualOrigin,
  originKind,
} from './origin-policy';
const tail = { host: 'node.ts.net', port: 443 };
it('matches fresh managed hosts and confirmed manual hosts with canonical ports', () => {
  let now = 180000;
  const allowed = new AllowedAuthorities(47811, { now: () => now });
  allowed.setManaged(tail, 0);
  const matched = allowed.matchHost('NODE.ts.net');
  expect(matched?.class).toBe('tailnet-managed');
  if (!matched) throw Error();
  expect(allowed.matchOrigin('https://node.ts.net:443', matched)).toBe(true);
  for (const value of [
    undefined,
    'null',
    'https://foreign.ts.net',
    'http://node.ts.net:443',
    'https://node.ts.net:444',
  ])
    expect(allowed.matchOrigin(value, matched)).toBe(false);
  now++;
  expect(allowed.matchHost(tail.host)).toBeNull();
  allowed.setManual(tail, false);
  expect(allowed.matchHost(tail.host)).toBeNull();
  allowed.setManual(tail, true);
  for (const host of ['node.ts.net', 'node.ts.net:443'])
    expect(allowed.matchHost(host)?.class).toBe('tailnet-manual');
  allowed.suspend();
  expect(allowed.matchHost(tail.host)).toBeNull();
  allowed.restoreAfterManualSignOut();
  expect(allowed.matchHost(tail.host)).toBeTruthy();
  allowed.setTailnetSuppressed(true);
  expect(allowed.matchHost(tail.host)).toBeNull();
  for (const host of ['localhost:47811', '127.0.0.1:47811']) {
    const local = allowed.matchHost(host);
    if (!local) throw Error();
    expect(allowed.matchOrigin('http://' + host, local)).toBe(true);
    expect(allowed.matchOrigin('https://node.ts.net', local)).toBe(false);
  }
  allowed.setTailnetSuppressed(false);
  allowed.suspend(true);
  allowed.restoreAfterManualSignOut();
  expect(allowed.matchHost(tail.host)).toBeNull();
  expect(originKind('loopback')).toBe('loopback');
  expect(originKind('tailnet-managed')).toBe('tailnet');
  expect(originKind('tailnet-manual')).toBe('tailnet');
});
it.each([
  '[::1]',
  'user@node.net',
  'node.net.',
  'node.net:',
  'node.net:x',
  'node.net:65536',
  'node.net:0',
  '192.168.1.1',
  'node.net/',
  'node.net?',
  'node.net#',
])('rejects %s', (value) => {
  expect(parseHostHeader(value)).toBeNull();
  expect(parseOrigin('https://' + value)).toBeNull();
});
it('requires explicit lowercase HTTPS DNS origins', () => {
  for (const input of [
    'http://node.net',
    'https://127.0.0.1',
    'https://localhost',
    'https://Node.net',
    'https://127.1',
    'https://a..b',
    'https://-a.net',
  ])
    expect(parseManualOrigin(input)).toMatchObject({ ok: false });
  expect(parseManualOrigin('https://node.ts.net:443')).toEqual({
    canonical: 'https://node.ts.net',
    authority: tail,
  });
  expect(parseManualOrigin('https://node.ts.net:65535')).toMatchObject({
    canonical: 'https://node.ts.net:65535',
  });
});
