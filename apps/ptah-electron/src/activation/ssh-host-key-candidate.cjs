'use strict';

const { lstatSync, writeFileSync } = require('node:fs');
const { basename, isAbsolute, join } = require('node:path');

const keyTypes = new Set([
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'ssh-rsa',
]);

function isPublicKey(key, type) {
  const fields = [];
  let offset = 0;
  while (offset < key.length && fields.length < 3) {
    if (key.length - offset < 4) return false;
    const end = offset + 4 + key.readUInt32BE(offset);
    if (end > key.length) return false;
    fields.push(key.subarray(offset + 4, end));
    offset = end;
  }
  if (offset !== key.length || fields[0]?.toString() !== type) return false;
  if (type === 'ssh-ed25519')
    return fields.length === 2 && fields[1].length === 32;
  if (fields.length !== 3) return false;
  if (type === 'ssh-rsa') {
    return fields
      .slice(1)
      .every(
        (field) =>
          field.length > 0 &&
          field[0] < 128 &&
          (field[0] !== 0 || (field.length > 1 && field[1] >= 128)),
      );
  }
  const curve = type.slice('ecdsa-sha2-'.length);
  const size = Math.ceil(Number(curve.slice(5)) / 8);
  return (
    fields[1].toString() === curve &&
    fields[2].length === 1 + 2 * size &&
    fields[2][0] === 4
  );
}

function reportCandidate() {
  const [handle, reason, type, encoded] = process.argv.slice(2);
  if (process.argv.length !== 6 || !/^[A-Za-z0-9]{6}$/.test(handle)) return;
  if (reason !== 'HOSTNAME' || !keyTypes.has(type)) return;
  if (encoded.length > 4000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return;

  const key = Buffer.from(encoded, 'base64');
  if (key.toString('base64') !== encoded || !isPublicKey(key, type)) return;

  const directory = process.env.PTAH_SSH_CANDIDATE_DIR;
  if (
    !directory ||
    !isAbsolute(directory) ||
    basename(directory) !== 'probe-' + handle
  )
    return;

  const stat = lstatSync(directory);
  const uid = process.getuid?.();
  if (
    !stat.isDirectory() ||
    (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0))
  )
    return;

  writeFileSync(join(directory, 'candidate'), type + ' ' + encoded + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
}

try {
  reportCandidate();
} catch {
  // No stdout trust records or raw errors ever leave this helper.
  process.exitCode = 1;
}
