import { initialStatus, statusView } from './remote-access-status';
it('suppresses both URLs until admission and binding, and distinguishes freshness suspension', () => {
  const source = initialStatus({ local: 47811, tailnet: 47812 });
  source.mode = 'managed';
  source.state = 'tailnet-available';
  const input = {
    bound: true,
    admitting: true,
    tailnet: 'https://node.test:47812',
    counts: { connectedSockets: 2, pairedDevices: 1 },
    now: 100,
  };
  for (const patch of [{ bound: false }, { admitting: false }])
    expect(statusView(source, { ...input, ...patch }).urls).toEqual({
      loopback: null,
      tailnet: null,
    });
  expect(statusView(source, input)).toMatchObject({
    counts: input.counts,
    urls: { tailnet: input.tailnet, loopback: 'http://127.0.0.1:47811' },
  });
  expect(statusView(source, { ...input, tailnet: null })).toMatchObject({
    state: 'local-only',
    newConnectionsPaused: true,
  });
  source.hostRewritten = true;
  expect(statusView(source, input).urls.tailnet).toBeNull();
  expect(JSON.stringify(source)).not.toMatch(/token|hash|"code"/i);
});
