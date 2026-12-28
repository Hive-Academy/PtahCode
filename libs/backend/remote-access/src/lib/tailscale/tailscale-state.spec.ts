import type {
  CliResult,
  TailscaleCli,
  TailscaleCommand,
} from './tailscale-cli';
import {
  pollTailscale,
  inspectTailscale,
  classifyServeResult,
} from './tailscale-state';

const running = {
  BackendState: 'Running',
  Self: { DNSName: 'Node.TS.net.' },
  CertDomains: ['node.ts.net'],
};
const ok = (stdout: string): CliResult => ({ exitCode: 0, stdout, stderr: '' });
const failed = (stderr: string): CliResult => ({
  exitCode: 1,
  stdout: '',
  stderr,
});
const timeout: CliResult = {
  exitCode: null,
  stdout: '',
  stderr: '',
  failure: 'timeout',
};
function fake({
  version = ok('1.52.0\n  build details'),
  status = ok(JSON.stringify(running)),
  serve = ok('{}'),
} = {}): TailscaleCli {
  return {
    path: '/bin/ts',
    run: jest.fn(async ({ kind }: TailscaleCommand) => {
      switch (kind) {
        case 'version':
          return version;
        case 'status':
          return status;
        case 'serve-status':
          return serve;
        default:
          throw Error('unexpected mutation');
      }
    }),
  };
}
it('handles absence and requires a parseable supported first line', async () => {
  expect((await inspectTailscale(null)).state).toBe('not-installed');
  for (const [text, state] of [
    ['1.51.9', 'version-too-old'],
    ['0.99', 'version-too-old'],
    ['1.52', 'ready'],
    ['2.0.1', 'ready'],
    ['1.52.bad', 'unknown'],
    ['v1.52', 'unknown'],
    ['junk\n1.60', 'unknown'],
  ]) {
    const cli = fake({ version: ok(text) });
    expect((await inspectTailscale(cli)).state).toBe(state);
    if (state !== 'ready') expect(cli.run).toHaveBeenCalledTimes(1);
  }
});
it('normalizes Self and discards raw output', async () => {
  expect(await inspectTailscale(fake())).toEqual({
    state: 'ready',
    dnsName: 'node.ts.net',
    version: '1.52.0',
    entries: [],
    consentUrl: null,
  });
});
it.each([
  ['Stopped', 'not-running'],
  ['NeedsLogin', 'logged-out'],
  ['NeedsMachineAuth', 'needs-machine-auth'],
  ['Starting', 'unknown'],
])('classifies backend %s', async (BackendState, state) => {
  expect(
    (
      await inspectTailscale(
        fake({ status: ok(JSON.stringify({ BackendState })) }),
      )
    ).state,
  ).toBe(state);
});
it('classifies stopped daemon, absent certificates, malformed status and timeout', async () => {
  expect(
    (await inspectTailscale(fake({ status: failed('daemon down') }))).state,
  ).toBe('not-running');
  for (const CertDomains of [undefined, []]) {
    expect(
      (
        await inspectTailscale(
          fake({ status: ok(JSON.stringify({ ...running, CertDomains })) }),
        )
      ).state,
    ).toBe('https-disabled');
  }
  for (const status of [
    timeout,
    ok('{'),
    ok('{}'),
    ok(JSON.stringify({ ...running, Self: { DNSName: 'node.ts.net:443' } })),
    ok(JSON.stringify({ ...running, CertDomains: 42 })),
  ]) {
    expect((await inspectTailscale(fake({ status }))).state).toBe('unknown');
  }
});
it('keeps readable exposure evidence without DNS', async () => {
  const result = await inspectTailscale(
    fake({
      status: ok(JSON.stringify({ ...running, Self: {} })),
      serve: ok('{"TCP":{"443":{"TCPForward":"localhost:80"}}}'),
    }),
  );
  expect(result).toMatchObject({
    state: 'unknown',
    dnsName: null,
    entries: [{ kind: 'tcp-forward' }],
  });
});
it.each([
  'Access denied',
  'permission denied',
  'Access is denied',
  'must be root',
  'run sudo',
  'not the operator',
])('recognizes %s on serve failure', async (text) => {
  expect((await inspectTailscale(fake({ serve: failed(text) }))).state).toBe(
    'permission-denied',
  );
});
it('never treats unreadable or partial Serve output as ready', async () => {
  for (const serve of [
    timeout,
    failed('error'),
    ok('{'),
    ok('null'),
    ok('{"TCP":{"443":{"HTTPS":true}}}'),
    { ...timeout, failure: 'overflow' as const },
  ]) {
    expect((await inspectTailscale(fake({ serve }))).state).toBe('unknown');
  }
});
it('extracts only Tailscale consent links including a blocking add', async () => {
  const consentUrl = 'https://login.tailscale.com/f/enable?id=abc';
  const stderr = 'See ' + consentUrl + ' now';
  expect(classifyServeResult({ ...timeout, stderr })).toEqual({
    state: 'https-disabled',
    consentUrl,
  });
  expect(await inspectTailscale(fake({ serve: failed(stderr) }))).toMatchObject(
    { state: 'https-disabled', consentUrl },
  );
  expect(
    await inspectTailscale(
      fake({ serve: failed('not enabled https://evil.example/f/xyz') }),
    ),
  ).toMatchObject({ state: 'https-disabled', consentUrl: null });
});

it('only reads backend and Serve during a monitor tick', async () => {
  const cli = fake();
  expect((await pollTailscale(cli, '1.52')).state).toBe('ready');
  expect(cli.run).toHaveBeenCalledTimes(2);
  expect(cli.run).toHaveBeenNthCalledWith(1, { kind: 'status' });
  expect(cli.run).toHaveBeenNthCalledWith(2, { kind: 'serve-status' });
});
