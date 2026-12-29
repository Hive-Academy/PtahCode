import type { OwnershipRecordV1 } from '../store/remote-access-settings-store';
import {
  evaluateExposure,
  parseServeStatus,
  type ExposureInput,
} from './serve-config';
const target = 'http://127.0.0.1:47811';
const dnsName = 'node.ts.net';
const tailnetPort = 47812;
const manual = { host: dnsName, port: 443 };
const record: OwnershipRecordV1 = {
  path: '/',
  target,
  dnsName,
  tailnetPort,
  cliPath: '/cli',
  state: 'applied',
  generation: 1,
  updatedAt: 1,
  addArgv: ['serve', '--bg', '--https=47812', target],
};
function web(
  port = tailnetPort,
  handler: unknown = { Proxy: target },
  host = dnsName,
  path = '/',
) {
  return {
    TCP: { [port]: { HTTPS: true } },
    Web: { [host + ':' + port]: { Handlers: { [path]: handler } } },
  };
}
function funnel(port: number, Proxy: string, host = 'other.ts.net') {
  return {
    ...web(port, { Proxy }, host),
    AllowFunnel: { [host + ':' + port]: true },
  };
}
function check(json: unknown, patch: Partial<ExposureInput> = {}) {
  return evaluateExposure({
    entries: parseServeStatus(json),
    dnsName,
    tailnetPort,
    localPort: 47811,
    listenerInstanceId: 'listener',
    record,
    manual: null,
    ...patch,
  });
}

it('requires an exact exclusive root and matching ownership record', () => {
  expect(check({}).configured.kind).toBe('free');
  expect(
    check(web(tailnetPort, { Proxy: 'http://localhost:47811/' })).configured
      .kind,
  ).toBe('manual');
  for (const Proxy of [target, target + '/']) {
    expect(check(web(tailnetPort, { Proxy }))).toMatchObject({
      decision: 'verified',
      configured: { kind: 'owned' },
    });
  }
  for (const candidate of [
    null,
    { ...record, dnsName: 'old.ts.net' },
    { ...record, tailnetPort: 443 },
    { ...record, addArgv: ['wrong'] },
  ]) {
    expect(check(web(), { record: candidate })).toMatchObject({
      configured: { kind: 'manual' },
      discovered: { port: tailnetPort },
    });
  }
  expect(check({ Foreground: { one: web() } }).configured.kind).toBe('manual');
  expect(check(web(), { dnsName: null })).toMatchObject({
    configured: { kind: 'unknown' },
    decision: 'unknown',
  });
});
it('detects every foreign handler or path even with a valid root', () => {
  for (const handler of [
    { Text: 'hello' },
    { Redirect: 'https://test.test' },
    { Path: '/srv' },
    { Proxy: target + '/admin/..' },
    { Proxy: 'http://[::1]:47811' },
    { Proxy: 'https://localhost:47811' },
    { Proxy: 'http://localhost:47810' },
  ]) {
    expect(check(web(tailnetPort, handler)).configured.kind).toBe('conflict');
  }
  expect(
    check(web(tailnetPort, { Proxy: target }, dnsName, '/sub')).decision,
  ).toBe('conflict');
  expect(
    check(web(tailnetPort, { Proxy: target }, 'foreign.ts.net')).decision,
  ).toBe('conflict');
  const other = web(tailnetPort, { Proxy: target }, 'other.ts.net');
  expect(
    check({ ...web(), Web: { ...web().Web, ...other.Web } }).decision,
  ).toBe('conflict');
  for (const tcp of [
    { HTTP: true },
    { TCPForward: '127.0.0.1:47811' },
    { TerminateTLS: dnsName },
  ]) {
    expect(check({ TCP: { 47812: tcp } }).decision).toBe('conflict');
  }
});
it('retains duplicates from nested foreground sessions and services', () => {
  const config = {
    ...web(),
    Foreground: { one: { ...web(), Services: { svc: web() } } },
  };
  const entries = parseServeStatus(config);
  expect(entries).toHaveLength(6);
  expect(entries).toEqual(
    expect.arrayContaining(
      ['config', 'foreground:one', 'service:svc'].map((source) =>
        expect.objectContaining({ source, kind: 'web-proxy' }),
      ),
    ),
  );
  expect(check(config).decision).toBe('conflict');
});
it('reports independent manual and configured authorities and discovery on other ports', () => {
  for (const port of [443, 7443]) {
    const result = check(web(port), { manual: { ...manual, port } });
    expect(result).toMatchObject({
      configured: { kind: 'free' },
      manual: { kind: 'manual', port },
      discovered: { port },
    });
  }
  expect(
    check({ TCP: { 443: { TCPForward: 'localhost:47811' } } }).discovered,
  ).toEqual({ port: 443 });
  expect(check({}, { manual }).provenConflicts).toEqual([
    { authority: 'manual', port: 443 },
  ]);
});
it('checks both ports globally before local forwards or conflicts without DNS', () => {
  for (const port of [443, tailnetPort]) {
    const result = check(
      {
        ...funnel(8443, target),
        Services: { svc: funnel(port, 'http://localhost:9999') },
      },
      { dnsName: null, manual },
    );
    expect(result).toMatchObject({
      decision: 'blocked',
      listenerInstanceId: 'listener',
      tailnetPort,
      localPort: 47811,
      funnel: { kind: 'funnel', target: 'ptah-port', funnelPort: port },
    });
  }
  expect(check({ AllowFunnel: { 'other.ts.net:47812': true } }).decision).toBe(
    'blocked',
  );
});
it('detects arbitrary target paths and TCP forwarding on other Funnel ports', () => {
  for (const Proxy of [
    target,
    target + '/prefix',
    'https://localhost:47811/sub',
    'https+insecure://[::1]:47811/foo',
  ]) {
    expect(check(funnel(8443, Proxy), { dnsName: null }).funnel).toEqual({
      kind: 'funnel',
      target: 'local-target',
      funnelPort: 8443,
    });
  }
  const tcp = {
    TCP: { 8443: { TCPForward: 'localhost:47811' } },
    AllowFunnel: { 'foreign.ts.net:8443': true },
  };
  expect(check({ Foreground: { one: tcp } }).decision).toBe('blocked');
  expect(check(funnel(8443, 'http://localhost:47810')).funnel.kind).toBe(
    'none',
  );
});
it('preserves proven configured conflicts even if manual passes or DNS is missing', () => {
  const config = {
    ...web(443),
    TCP: { ...web(443).TCP, 47812: { TCPForward: 'localhost:80' } },
  };
  for (const host of [dnsName, null]) {
    const result = check(config, { manual, dnsName: host });
    expect(result).toMatchObject({
      manual: { kind: 'manual' },
      decision: 'conflict',
      provenConflicts: [{ authority: 'configured', port: 47812 }],
    });
    if (!host) expect(result.unverifiable).toContain('dns');
  }
});
it('keeps manual withdrawal evidence alongside an unknown Funnel target and malformed siblings', () => {
  const config = {
    ...funnel(8443, 'socket:bad'),
    Foreground: {
      bad: null,
      good: web(443, { Proxy: target }, dnsName, '/other'),
    },
  };
  const result = check(config, { manual });
  expect(result).toMatchObject({
    decision: 'conflict',
    funnel: { kind: 'unknown' },
    provenConflicts: [{ authority: 'manual', port: 443 }],
  });
  expect(result.unverifiable).toContain('funnel');
  expect(check(funnel(8443, 'socket:bad')).decision).toBe('unknown');
});
it('fails closed for malformed maps, partial configurations and unsupported targets', () => {
  for (const json of [
    null,
    [],
    false,
    { Other: {} },
    { Web: null },
    { TCP: { 47812: { HTTPS: true } } },
    { Web: web().Web },
    { TCP: { bad: {} } },
    { ...web(), Services: [{}] },
    web(47812, {}),
    web(47812, { Proxy: '???' }),
    web(47812, { Proxy: target, Unknown: true }),
  ]) {
    expect(check(json)).toMatchObject({
      decision: 'unknown',
      configured: { kind: 'unknown' },
    });
  }
});

it('finds Funnel even on a short foreign SNI name and across config sources', () => {
  const result = check({
    Foreground: { one: web(8443, { Proxy: target }, 'other') },
    AllowFunnel: { 'other:8443': true },
  });
  expect(result.funnel).toEqual({
    kind: 'funnel',
    target: 'local-target',
    funnelPort: 8443,
  });
});
