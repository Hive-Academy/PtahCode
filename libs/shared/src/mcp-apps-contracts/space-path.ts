/**
 * Spaces (issue 2016): origin, document URL and app path rules.
 *
 * One origin for each app connection, one path for each Space of that
 * connection (`implementation-plan.md` 3.1, decision D10):
 *
 *   ptah-space://<host>/s/<spaceKey>/index.html
 *
 * - `host` = first 26 characters of lower-case RFC 4648 base32 of
 *   SHA-256(JSON.stringify([connectionId, serverOrigin])).
 * - `spaceKey` = first 16 characters of lower-case RFC 4648 base32 of
 *   SHA-256(launch tool name).
 *
 * The digest is computed by the caller (the Electron main process has
 * `node:crypto`), so this file stays free of platform imports.
 */
import { z } from 'zod';

export const SPACE_PROTOCOL_SCHEME = 'ptah-space';
export const SPACE_HOST_LENGTH = 26;
export const SPACE_KEY_LENGTH = 16;
export const SPACE_PATH_MAX_LENGTH = 2048;

const SPACE_HOST_PATTERN = /^[a-z2-7]{26}$/;
const SPACE_KEY_PATTERN = /^[a-z2-7]{16}$/;
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const BITS_PER_CHAR = 5;

/** Lower-case RFC 4648 base32, no padding. */
export function encodeBase32Lower(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= BITS_PER_CHAR) {
      bits -= BITS_PER_CHAR;
      out += BASE32_ALPHABET[(buffer >>> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(buffer << (BITS_PER_CHAR - bits)) & 31];
  }
  return out;
}

function base32Prefix(digest: Uint8Array, length: number): string {
  const neededBytes = Math.ceil((length * BITS_PER_CHAR) / 8);
  if (digest.byteLength < neededBytes) {
    throw new RangeError(`Digest needs at least ${neededBytes} bytes`);
  }
  return encodeBase32Lower(digest.subarray(0, neededBytes)).slice(0, length);
}

/** The text that the caller hashes with SHA-256 to make the Space host. */
export function spaceHostDigestInput(
  connectionId: string,
  serverOrigin: string,
): string {
  return JSON.stringify([connectionId, serverOrigin]);
}

export function spaceHostFromDigest(digest: Uint8Array): string {
  return base32Prefix(digest, SPACE_HOST_LENGTH);
}

export function spaceKeyFromDigest(digest: Uint8Array): string {
  return base32Prefix(digest, SPACE_KEY_LENGTH);
}

export function isValidSpaceHost(host: unknown): host is string {
  return typeof host === 'string' && SPACE_HOST_PATTERN.test(host);
}

export function isValidSpaceKey(key: unknown): key is string {
  return typeof key === 'string' && SPACE_KEY_PATTERN.test(key);
}

export function spaceOrigin(host: string): string {
  if (!isValidSpaceHost(host)) throw new TypeError('Invalid Space host');
  return `${SPACE_PROTOCOL_SCHEME}://${host}`;
}

export function buildSpaceDocumentUrl(host: string, spaceKey: string): string {
  if (!isValidSpaceKey(spaceKey)) throw new TypeError('Invalid Space key');
  return `${spaceOrigin(host)}/s/${spaceKey}/index.html`;
}

const DOCUMENT_URL_PATTERN =
  /^ptah-space:\/\/([a-z2-7]{26})\/s\/([a-z2-7]{16})\/index\.html$/;

/**
 * Strict parse of a Space document URL. The raw string must match the exact
 * form, so a query, hash, credentials, port, other path or upper-case host is
 * refused before any URL normalization can hide it.
 */
export function parseSpaceDocumentUrl(
  url: string,
): { host: string; spaceKey: string } | null {
  const match = DOCUMENT_URL_PATTERN.exec(url);
  if (!match) return null;
  return { host: match[1], spaceKey: match[2] };
}

// C0 controls, DEL and C1 controls.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * App path rule (`implementation-plan.md` 3.4): a string of at most 2048
 * characters that starts with `/`, does not start with `//`, and has no
 * backslash and no control characters. A leading `/` means it cannot carry a
 * scheme. Paths are app paths, never URLs (issue section 4).
 */
export function isValidSpacePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length <= SPACE_PATH_MAX_LENGTH &&
    path.startsWith('/') &&
    !path.startsWith('//') &&
    !path.includes('\\') &&
    !CONTROL_CHARS.test(path)
  );
}

export const SpacePathSchema = z
  .string()
  .refine((value) => isValidSpacePath(value), 'Invalid app path');
