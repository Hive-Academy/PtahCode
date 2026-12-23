import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import type { SpawnLaunchGuard } from '@ptah-extension/platform-core';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

export function pathRules(platform: NodeJS.Platform) {
  return platform === 'win32' ? win32 : posix;
}

export function fullyQualified(
  path: string,
  platform: NodeJS.Platform,
): boolean {
  return platform === 'win32'
    ? /^(?:[a-z]:[\\/]|[\\/]{2}(?![?.][\\/])[^\\/]+[\\/][^\\/]+)/i.test(path)
    : posix.isAbsolute(path);
}

export function ghPaths(
  platform = process.platform,
  env = process.env,
  home = homedir(),
) {
  const path = pathRules(platform);
  let root: string;
  if (platform === 'win32') {
    if (
      !env['LOCALAPPDATA'] ||
      !fullyQualified(env['LOCALAPPDATA'], platform)
    ) {
      throw new Error('Missing absolute LOCALAPPDATA');
    }
    root = path.join(env['LOCALAPPDATA'], 'Ptah', 'tools', 'gh');
  } else if (platform === 'darwin') {
    root = path.join(home, 'Library/Application Support/Ptah/tools/gh');
  } else {
    const data = env['XDG_DATA_HOME'];
    root = path.join(
      data && posix.isAbsolute(data) ? data : path.join(home, '.local/share'),
      'ptah/tools/gh',
    );
  }
  if (!fullyQualified(root, platform))
    throw new Error('Missing absolute tool root');
  const bin = path.join(root, 'bin');
  return {
    root,
    bin,
    executable: path.join(bin, platform === 'win32' ? 'gh.exe' : 'gh'),
  };
}

export function executableGuard(
  path: string,
  platform = process.platform,
): SpawnLaunchGuard {
  if (
    !fullyQualified(path, platform) ||
    /\.(?:bat|cmd|ps1|sh|vbs|js)$/i.test(path) ||
    (platform === 'win32' && !/\.exe$/i.test(path))
  )
    throw new Error('Invalid executable path');
  const realpath = realpathSync.native(path);
  accessSync(realpath, constants.X_OK);
  const fd = openSync(realpath, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Expected regular executable');
    const bytes = Buffer.alloc(4);
    readSync(fd, bytes, 0, 4, 0);
    const magic = bytes.toString('hex');
    const native =
      platform === 'win32'
        ? magic.startsWith('4d5a') && /\.exe$/i.test(realpath)
        : platform === 'darwin'
          ? [
              'feedface',
              'feedfacf',
              'cefaedfe',
              'cffaedfe',
              'cafebabe',
              'cafebabf',
              'bebafeca',
              'bfbafeca',
            ].includes(magic)
          : magic === '7f454c46';
    if (!native) throw new Error('Expected native executable');
    const { dev, ino } = fstatSync(fd, { bigint: true });
    return {
      fileIdentities: [
        {
          path,
          realpath,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          devIno: ino ? String(dev) + ':' + String(ino) : null,
        },
      ],
    };
  } finally {
    closeSync(fd);
  }
}
