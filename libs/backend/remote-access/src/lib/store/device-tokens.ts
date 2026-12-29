import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PAIRING_CODE_ALPHABET } from '@ptah-extension/worker-protocol';
import { TOKENS } from '../remote-access.constants';
const dummy = randomBytes(32);
export const DEVICE_ID_PATTERN = new RegExp(
  '^[' + PAIRING_CODE_ALPHABET + ']{' + TOKENS.idChars + '}$',
);
const secretPattern = new RegExp(
  '^[A-Za-z0-9_-]{' + Math.ceil((TOKENS.secretBytes * 8) / 6) + '}$',
);
function digest(secret: string) {
  return createHash('sha256').update(secret).digest();
}
export function mintDeviceToken() {
  const deviceId = Array.from(
    randomBytes(TOKENS.idChars),
    (byte) => PAIRING_CODE_ALPHABET[byte & 31],
  ).join('');
  const secret = randomBytes(TOKENS.secretBytes).toString('base64url');
  return {
    deviceId,
    token: [TOKENS.prefix, deviceId, secret].join('.'),
    tokenHash: digest(secret).toString('hex'),
  };
}
export function parseDeviceToken(token: string) {
  const parts = token.split('.');
  const [prefix, deviceId, secret] = parts;
  return parts.length === 3 &&
    prefix === TOKENS.prefix &&
    DEVICE_ID_PATTERN.test(deviceId) &&
    secretPattern.test(secret)
    ? { deviceId, secret }
    : null;
}
export function verifyDeviceSecret(
  secret: string,
  hash: string | undefined,
): boolean {
  const expected = hash ? Buffer.from(hash, 'hex') : dummy;
  return timingSafeEqual(digest(secret), expected) && hash !== undefined;
}
