import crypto, { createHash } from 'node:crypto';
import {
  mintDeviceToken,
  parseDeviceToken,
  verifyDeviceSecret,
} from './device-tokens';
it('hashes only the secret and verifies against a fixed length digest', () => {
  const { deviceId, token, tokenHash } = mintDeviceToken();
  const secret = token.split('.')[2];
  expect(Buffer.from(secret, 'base64url')).toHaveLength(32);
  expect(deviceId).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
  expect(parseDeviceToken(token)).toEqual({ deviceId, secret });
  expect(tokenHash).toBe(createHash('sha256').update(secret).digest('hex'));
  expect(verifyDeviceSecret(secret, tokenHash)).toBe(true);
  expect(verifyDeviceSecret('bad', tokenHash)).toBe(false);
  const compare = jest.spyOn(crypto, 'timingSafeEqual');
  try {
    expect(verifyDeviceSecret(secret, undefined)).toBe(false);
    expect(compare).toHaveBeenCalledWith(
      expect.any(Buffer),
      expect.any(Buffer),
    );
    expect(compare.mock.calls[0][1].byteLength).toBe(32);
  } finally {
    compare.mockRestore();
  }
  for (const bad of [
    token + 'x',
    token.slice(1),
    token.replace(deviceId, 'I'.repeat(12)),
    token + ' ',
  ])
    expect(parseDeviceToken(bad)).toBeNull();
});
