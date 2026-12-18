import type { IncomingMessage, ServerResponse } from 'node:http';
import { sessionEndpoint } from './session-endpoint';
const matched = {
  class: 'loopback',
  scheme: 'http',
  authority: { host: 'localhost', port: 1234 },
} as const;
function check(authorization?: string) {
  const req = {
    headers: {
      cookie: 'token=secret',
      authorization,
      'tailscale-user-login': 'name',
    },
    url: '/api/session?token=secret',
  };
  const res = { writeHead: jest.fn(), end: jest.fn() };
  const verify = jest
    .fn()
    .mockReturnValue({ ok: true, record: { absoluteExpiresAt: 123 } });
  const run = () =>
    sessionEndpoint(
      req as unknown as IncomingMessage,
      res as unknown as ServerResponse,
      { verify },
      matched,
      'listener',
    );
  return { run, res, verify };
}
it('ignores cookie, query and identity headers', () => {
  const { run, res, verify } = check();
  run();
  expect(verify).not.toHaveBeenCalled();
  expect(res.writeHead).toHaveBeenCalledWith(
    401,
    expect.objectContaining({ 'Cache-Control': 'no-store' }),
  );
  expect(res.end).toHaveBeenCalledWith('{"reason":"invalid"}');
});
it('verifies bearer with listener context and returns only validity and expiry', () => {
  const { run, res, verify } = check('Bearer secret');
  run();
  expect(verify).toHaveBeenCalledWith('secret', {
    authorityClass: 'loopback',
    listenerInstanceId: 'listener',
    markExpired: false,
  });
  expect(res.end).toHaveBeenCalledWith('{"status":"valid","expiresAt":123}');
});
it.each(['invalid', 'expired', 'revoked'])('returns %s', (reason) => {
  const { run, res, verify } = check('Bearer secret');
  verify.mockReturnValue({ ok: false, reason });
  run();
  expect(res.writeHead.mock.calls[0][0]).toBe(401);
  expect(res.end).toHaveBeenCalledWith(JSON.stringify({ reason }));
});
