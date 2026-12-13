import { createRemoteLog } from './log';
it('references client and prompt IDs and drops non-allowlisted fields', () => {
  const id = 'abcdefab-1234-4567-8abc-abcdefabcdef',
    write = jest.fn(),
    ref = jest.fn(() => 'cid#1234abcd');
  createRemoteLog(write, ref).event('answer', {
    clientId: id,
    promptId: id,
    source: 'remote',
    winner: true,
    headers: 'secret',
    params: id,
    method: { secret: id },
  });
  expect(ref).toHaveBeenCalledWith(id);
  expect(write).toHaveBeenCalledWith(
    '[remote-access] answer clientId=cid#1234abcd promptId=cid#1234abcd source=remote winner=true',
  );
});
it('preserves a host-issued device ID on refusals and redacts codes', () => {
  const write = jest.fn();
  const log = createRemoteLog(write, () => 'cid#1234abcd');
  log.event('rpc-refused', {
    method: 'settings:set',
    deviceId: '7K3QX9ZP2M4R',
  });
  expect(write).toHaveBeenCalledWith(
    '[remote-access] rpc-refused method=settings:set deviceId=7K3QX9ZP2M4R',
  );
  log.event('rpc-refused', { deviceId: '7K3Q-X9ZP' });
  expect(write).toHaveBeenLastCalledWith(
    '[remote-access] rpc-refused deviceId=[redacted]',
  );
});
it('redacts before cutting text, including partial tokens', () => {
  const write = jest.fn();
  createRemoteLog(write, () => 'cid#1234abcd').event('host-observation', {
    result: 'preserved',
    authority: 'node.ts.net:443',
    reason: 'x'.repeat(180) + 'ptr1.ABCDEFGH1234.' + 'a'.repeat(43),
    code: '1234-4567 ABCD1234 PTR1.truncated',
  });
  expect(write).toHaveBeenCalledWith(
    '[remote-access] host-observation result=preserved authority=node.ts.net:443 reason=' +
      'x'.repeat(180) +
      '[redacted] code=[redacted] [redacted] [redacted]',
  );
});
