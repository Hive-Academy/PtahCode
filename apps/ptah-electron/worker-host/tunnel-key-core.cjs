'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ACCOUNT = 'ptah-tunnel';
const SHELL = '/usr/sbin/nologin';
const DESTINATION = '127.0.0.1:41873';
const DROP_IN = '60-ptah-tunnel.conf';
const INCLUDE = 'Include /etc/ssh/sshd_config.d/*.conf';
const KEY_PREFIX = `restrict,port-forwarding,permitopen="${DESTINATION}"`;
const MAX_REQUEST = 1024;
const VERSION = '1';
const DIRECTIVES = {
  MaxSessions: '0',
  AllowTcpForwarding: 'local',
  PermitOpen: DESTINATION,
  AllowStreamLocalForwarding: 'no',
  PermitTTY: 'no',
  X11Forwarding: 'no',
  AllowAgentForwarding: 'no',
  PermitTunnel: 'no',
  GatewayPorts: 'no',
  PermitUserRC: 'no',
  ForceCommand: SHELL,
  DisableForwarding: 'no',
  ChrootDirectory: 'none',
  AuthorizedKeysCommand: 'none',
  AuthorizedPrincipalsFile: 'none',
  AuthorizedPrincipalsCommand: 'none',
  TrustedUserCAKeys: 'none',
  PubkeyAuthentication: 'yes',
  PubkeyAcceptedKeyTypes: 'ssh-ed25519',
  AuthenticationMethods: 'publickey',
  PasswordAuthentication: 'no',
  PermitEmptyPasswords: 'no',
  HostbasedAuthentication: 'no',
  GSSAPIAuthentication: 'no',
};

const SYSTEM = Object.freeze({
  root: '/',
  home: '/var/lib/ptah-tunnel',
  config: '/etc/ssh/sshd_config',
  configDir: '/etc/ssh/sshd_config.d',
  pidFile: '/run/sshd.pid',
  systemd: '/run/systemd/system',
  proc: '/proc',
});
const EXECUTABLES = Object.freeze({
  getent: '/usr/bin/getent',
  id: '/usr/bin/id',
  useradd: '/usr/sbin/useradd',
  sshd: '/usr/sbin/sshd',
  systemctl: '/usr/bin/systemctl',
  flock: '/usr/bin/flock',
});
const ENV = Object.freeze({
  PATH: '/usr/sbin:/usr/bin:/sbin:/bin',
  LANG: 'C',
  LC_ALL: 'C',
});

class HelperError extends Error {}

function requireState(condition, reason) {
  if (!condition) {
    throw new HelperError(reason);
  }
}

function canonicalBlob(blob, reason) {
  const bytes = Buffer.from(blob, 'base64');
  const type = Buffer.from('ssh-ed25519');
  requireState(
    bytes.toString('base64') === blob &&
      bytes.length === 51 &&
      bytes.readUInt32BE(0) === type.length &&
      bytes.subarray(4, 15).equals(type) &&
      bytes.readUInt32BE(15) === 32,
    reason,
  );
  return blob;
}

function parseRequest(input) {
  const reason = 'invalid-request';
  requireState(Buffer.isBuffer(input) && input.length <= MAX_REQUEST, reason);
  const line = input.toString('utf8');
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    throw new HelperError(reason);
  }
  requireState(record && typeof record === 'object', reason);
  const { operationId, tag, publicKey } = record;
  const token = /^[A-Za-z0-9_-]{1,64}$/;
  requireState(
    typeof operationId === 'string' &&
      token.test(operationId) &&
      typeof tag === 'string' &&
      token.test(tag) &&
      typeof publicKey === 'string' &&
      line === JSON.stringify({ operationId, tag, publicKey }) + '\n',
    reason,
  );
  const match = /^ssh-ed25519 ([A-Za-z0-9+/]+)$/.exec(publicKey);
  requireState(match, reason);
  return { tag, blob: canonicalBlob(match[1], reason) };
}

function keyLine({ blob, tag }) {
  return `${KEY_PREFIX} ssh-ed25519 ${blob} ${tag}`;
}

function readKeys(contents) {
  if (!contents) {
    return [];
  }
  const lines = contents.split('\n');
  requireState(lines.pop() === '', 'unsafe-key-file');
  const tags = new Set();
  const blobs = new Set();
  return lines.map((line) => {
    const match = /^ssh-ed25519 ([A-Za-z0-9+/]+) ([A-Za-z0-9_-]{1,64})$/.exec(
      line.slice(KEY_PREFIX.length + 1),
    );
    requireState(line.startsWith(KEY_PREFIX + ' ') && match, 'unsafe-key-file');
    const blob = canonicalBlob(match[1], 'unsafe-key-file');
    const tag = match[2];
    requireState(!tags.has(tag) && !blobs.has(blob), 'unsafe-key-file');
    tags.add(tag);
    blobs.add(blob);
    return { blob, tag };
  });
}

function parseAccount(line) {
  const [user, , uid, gid, , home, shell] = line.trimEnd().split(':');
  requireState(
    /^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(user) &&
      /^\d+$/.test(uid) &&
      /^\d+$/.test(gid) &&
      Number(uid) < 4294967295 &&
      Number(gid) < 4294967295,
    'unsafe-account',
  );
  return { user, uid: Number(uid), gid: Number(gid), home, shell };
}

function makeHelper({ paths, run, io = fs, signal, pause }) {
  const sshDir = path.join(paths.home, '.ssh');
  const keyFile = path.join(sshDir, 'authorized_keys');
  const dropIn = path.join(paths.configDir, DROP_IN);
  const directives = { ...DIRECTIVES, AuthorizedKeysFile: keyFile };
  const config = [
    `Match User ${ACCOUNT}`,
    ...Object.entries(directives).map(([key, value]) => `    ${key} ${value}`),
    'Match all',
    '',
  ].join('\n');

  function metadata(file) {
    try {
      return io.lstatSync(file);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
      return undefined;
    }
  }

  function directory(file, uid, gid, mode, reason, optional = false) {
    const info = metadata(file);
    if (!info && optional) {
      return false;
    }
    requireState(
      info?.isDirectory() &&
        info.uid === uid &&
        (gid === undefined || info.gid === gid) &&
        (mode === undefined
          ? !(info.mode & 0o7022)
          : (info.mode & 0o7777) === mode),
      reason,
    );
    return info;
  }

  function trustedAncestors(dir, reason) {
    const relative = path.relative(paths.root, dir);
    requireState(
      !relative.startsWith('..') && !path.isAbsolute(relative),
      reason,
    );
    let current = paths.root;
    directory(current, 0, 0, undefined, reason);
    for (const part of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      directory(current, 0, 0, undefined, reason);
    }
  }

  function readFile(
    file,
    { uid = 0, gid = 0, mode, reason, optional = false },
  ) {
    const check = (info) =>
      info.isFile() &&
      info.nlink === 1 &&
      info.uid === uid &&
      info.gid === gid &&
      (mode === undefined
        ? !(info.mode & 0o7022)
        : (info.mode & 0o7777) === mode);
    const info = metadata(file);
    if (!info && optional) {
      return undefined;
    }
    requireState(info && check(info), reason);
    const fd = io.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    try {
      const opened = io.fstatSync(fd);
      requireState(
        check(opened) && info.dev === opened.dev && info.ino === opened.ino,
        reason,
      );
      return io.readFileSync(fd, 'utf8');
    } finally {
      io.closeSync(fd);
    }
  }

  function syncDirectory(dir) {
    const fd = io.openSync(
      dir,
      fs.constants.O_RDONLY |
        fs.constants.O_DIRECTORY |
        fs.constants.O_NOFOLLOW,
    );
    try {
      io.fsyncSync(fd);
    } finally {
      io.closeSync(fd);
    }
  }

  function atomicWrite(file, contents, uid, gid, mode, markPublished) {
    const dir = path.dirname(file);
    const temp = path.join(dir, `.ptah-${randomBytes(16).toString('hex')}.tmp`);
    const fd = io.openSync(
      temp,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        fs.constants.O_NOFOLLOW,
      0o600,
    );
    let renamed = false;
    try {
      try {
        io.writeFileSync(fd, contents, 'utf8');
        io.fchownSync(fd, uid, gid);
        io.fchmodSync(fd, mode);
        io.fsyncSync(fd);
      } finally {
        io.closeSync(fd);
      }
      io.renameSync(temp, file);
      renamed = true;
      markPublished?.();
      syncDirectory(dir);
    } finally {
      if (!renamed) {
        try {
          io.unlinkSync(temp);
        } catch {
          // Preserve the failure that prevented publication.
        }
      }
    }
  }

  function restoreFile(file, contents, uid, gid, mode) {
    if (contents === undefined) {
      io.unlinkSync(file);
      syncDirectory(path.dirname(file));
    } else {
      atomicWrite(file, contents, uid, gid, mode);
    }
  }

  function invoke(command, args, reason, options = {}) {
    const result = run(command, args, options.fd);
    requireState(
      !result.error &&
        (result.status === 0 ||
          (options.alsoAccept !== undefined &&
            result.status === options.alsoAccept)),
      reason,
    );
    return result;
  }

  function withLock(action) {
    const lockDir = path.dirname(paths.home);
    trustedAncestors(lockDir, 'unsafe-account');
    // flock attaches to the open file description shared by this process and
    // the child. Holding the directory fd avoids creating a lock file.
    const fd = io.openSync(
      lockDir,
      fs.constants.O_RDONLY |
        fs.constants.O_DIRECTORY |
        fs.constants.O_NOFOLLOW,
    );
    try {
      invoke('flock', ['-x', '-w', '15', '3'], 'lock-unavailable', { fd });
      return action();
    } finally {
      io.closeSync(fd);
    }
  }

  function getAccount(name) {
    const result = invoke('getent', ['passwd', name], 'unsafe-account', {
      alsoAccept: 2,
    });
    return result.status === 0 ? parseAccount(result.stdout) : undefined;
  }

  function accountState() {
    const account = getAccount(ACCOUNT);
    if (account) {
      requireState(
        account.user === ACCOUNT &&
          account.uid > 0 &&
          account.gid > 0 &&
          account.home === paths.home &&
          account.shell === SHELL &&
          getAccount(String(account.uid))?.user === ACCOUNT,
        'unsafe-account',
      );
      const group = invoke(
        'id',
        ['-Gn', ACCOUNT],
        'unsafe-account',
      ).stdout.trim();
      const shadow = invoke('getent', ['shadow', ACCOUNT], 'unsafe-account')
        .stdout.trimEnd()
        .split(':');
      requireState(
        group === ACCOUNT &&
          shadow.length === 9 &&
          shadow[0] === ACCOUNT &&
          /^[!*]/.test(shadow[1]) &&
          shadow[7] === '',
        'unsafe-account',
      );
    }

    const home = directory(paths.home, 0, 0, undefined, 'unsafe-account', true);
    requireState(!home || (account && home.mode & 0o001), 'unsafe-account');
    const ssh =
      home &&
      directory(
        sshDir,
        account.uid,
        account.gid,
        0o700,
        'unsafe-account',
        true,
      );
    const contents = ssh
      ? readFile(keyFile, {
          uid: account.uid,
          gid: account.gid,
          mode: 0o600,
          reason: 'unsafe-account',
          optional: true,
        })
      : undefined;
    return { account, home, ssh, contents, keys: readKeys(contents) };
  }

  function publishDirectory(dir, uid, gid, mode) {
    const parent = path.dirname(dir);
    const temp = io.mkdtempSync(path.join(parent, '.ptah-'));
    let renamed = false;
    try {
      io.chmodSync(temp, mode);
      io.chownSync(temp, uid, gid);
      syncDirectory(temp);
      io.renameSync(temp, dir);
      renamed = true;
      syncDirectory(parent);
    } finally {
      if (!renamed) {
        io.rmdirSync(temp);
      }
    }
  }

  function syntaxCheck(reason = 'unsupported-sshd-layout') {
    invoke('sshd', ['-t', '-f', paths.config], reason);
  }

  function effective(user) {
    const { stdout } = invoke(
      'sshd',
      [
        '-T',
        '-f',
        paths.config,
        '-C',
        `user=${user},host=client.invalid,addr=192.0.2.1,laddr=192.0.2.2,lport=22`,
      ],
      'unsupported-sshd-layout',
    );
    const values = new Map();
    for (const line of stdout.trimEnd().split('\n')) {
      const sep = line.indexOf(' ');
      requireState(sep > 0, 'unsupported-sshd-layout');
      const key = line.slice(0, sep);
      const value = line.slice(sep + 1);
      values.set(key, values.has(key) ? `${values.get(key)} ${value}` : value);
    }
    return values;
  }

  function policyPatterns(values, key, identity) {
    return (values.get(key) ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((pattern) => {
        // Accept only patterns whose effect is independent of the remote address.
        requireState(
          /^[A-Za-z0-9_.?*-]+$/.test(pattern),
          'unsupported-sshd-layout',
        );
        const expression = pattern
          .replace(/\./g, '\\.')
          .replace(/\*/g, '.*')
          .replace(/\?/g, '.');
        return new RegExp(`^${expression}$`).test(identity);
      });
  }

  function checkTunnelPolicy() {
    const values = effective(ACCOUNT);
    for (const [key, expected] of Object.entries(directives)) {
      const actual =
        key === 'PubkeyAcceptedKeyTypes'
          ? (values.get('pubkeyacceptedalgorithms') ??
            values.get('pubkeyacceptedkeytypes'))
          : values.get(key.toLowerCase());
      requireState(actual === expected, 'unsupported-sshd-layout');
    }
    requireState(
      values.get('strictmodes') === 'yes' && values.get('usepam') === 'yes',
      'unsupported-sshd-layout',
    );
    for (const kind of ['users', 'groups']) {
      const allowed = policyPatterns(values, `allow${kind}`, ACCOUNT);
      const denied = policyPatterns(values, `deny${kind}`, ACCOUNT);
      requireState(
        (allowed.length === 0 || allowed.includes(true)) &&
          !denied.includes(true),
        'unsupported-sshd-layout',
      );
    }
  }

  function checkInclude() {
    const reason = 'unsupported-sshd-layout';
    trustedAncestors(path.dirname(paths.config), reason);
    trustedAncestors(paths.configDir, reason);
    const main = readFile(paths.config, { reason });
    const lines = main.split('\n').map((line) => line.split('#')[0].trim());
    const index = lines.findIndex(
      (line) =>
        line.replace(/\s+/g, ' ').replace(/^include /i, 'Include ') === INCLUDE,
    );
    requireState(
      index >= 0 &&
        !lines
          .slice(0, index)
          .some((line) => /^(include|match)(\s|=|$)/i.test(line)),
      reason,
    );
    for (const name of io.readdirSync(paths.configDir)) {
      if (
        name.startsWith('.') ||
        !name.endsWith('.conf') ||
        Buffer.compare(Buffer.from(name), Buffer.from(DROP_IN)) >= 0
      ) {
        continue;
      }
      const earlier = readFile(path.join(paths.configDir, name), { reason });
      requireState(!/^\s*(match|include)(\s|=|$)/im.test(earlier), reason);
    }
    const previous = readFile(dropIn, { reason, mode: 0o644, optional: true });
    requireState(previous === undefined || previous === config, reason);
    return previous;
  }

  function baseline(operatorUid) {
    const operator = getAccount(operatorUid);
    requireState(
      operator &&
        operator.uid === Number(operatorUid) &&
        operator.user !== ACCOUNT,
      'unsafe-account',
    );
    const accounts = invoke('getent', ['passwd'], 'unsafe-account')
      .stdout.trimEnd()
      .split('\n')
      .map(parseAccount);
    const candidates = accounts.filter(
      ({ user, uid }) => user !== operator.user && user !== ACCOUNT && uid > 0,
    );
    const unrelated =
      candidates.find(({ shell }) =>
        /\/(?:bash|sh|dash|zsh|ksh)$/.test(shell),
      ) ?? candidates[0];
    requireState(unrelated, 'unsupported-sshd-layout');
    return [operator, unrelated].map(({ user }) => ({
      user,
      policy: effective(user),
    }));
  }

  function checkBaseline(before) {
    for (const { user, policy } of before) {
      const after = effective(user);
      requireState(
        policy.size === after.size &&
          [...policy].every(([key, value]) => after.get(key) === value),
        'unsupported-sshd-layout',
      );
    }
  }

  function observeMaster(pid) {
    const reason = 'reload-unavailable';
    requireState(
      /^[1-9]\d{0,9}$/.test(pid) && Number(pid) <= 2147483647,
      reason,
    );
    const procDir = path.join(paths.proc, pid);
    requireState(metadata(procDir)?.uid === 0, reason);
    requireState(
      io.readlinkSync(path.join(procDir, 'exe')) === EXECUTABLES.sshd,
      reason,
    );
    const title = io
      .readFileSync(path.join(procDir, 'cmdline'), 'utf8')
      .split('\0')[0];
    requireState(
      /^sshd: \/usr\/sbin\/sshd(?: -[De46])* \[listener\](?: |$)/.test(title),
      reason,
    );
    const stat = io.readFileSync(path.join(procDir, 'stat'), 'utf8');
    const fields = stat
      .slice(stat.lastIndexOf(')') + 2)
      .trim()
      .split(/\s+/);
    const startTime = fields[19];
    const startStack = fields[25];
    requireState(
      /^\d+$/.test(startTime) && /^[1-9]\d*$/.test(startStack),
      reason,
    );

    const listeners = new Set();
    for (const table of ['tcp', 'tcp6']) {
      const file = path.join(paths.proc, 'net', table);
      if (table === 'tcp6' && !metadata(file)) {
        continue;
      }
      for (const line of io.readFileSync(file, 'utf8').split('\n').slice(1)) {
        const columns = line.trim().split(/\s+/);
        if (columns[3] === '0A') {
          listeners.add(columns[9]);
        }
      }
    }
    const fds = path.join(procDir, 'fd');
    const listening = io.readdirSync(fds).some((name) => {
      try {
        const match = /^socket:\[(\d+)\]$/.exec(
          io.readlinkSync(path.join(fds, name)),
        );
        return match && listeners.has(match[1]);
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw error;
        }
        return false;
      }
    });
    requireState(listening, reason);
    return { startTime, startStack };
  }

  function unitState(unit) {
    const result = invoke(
      'systemctl',
      ['show', '--property=LoadState,ActiveState,MainPID', unit],
      'reload-unavailable',
      { alsoAccept: 1 },
    );
    const fields = new Map(
      result.stdout
        .trimEnd()
        .split('\n')
        .map((line) => line.split('=')),
    );
    if (fields.get('LoadState') === 'not-found') {
      return undefined;
    }
    const pid = fields.get('MainPID');
    requireState(
      result.status === 0 &&
        fields.get('LoadState') === 'loaded' &&
        fields.get('ActiveState') === 'active' &&
        pid,
      'reload-unavailable',
    );
    return pid;
  }

  function reloadTarget() {
    if (metadata(paths.systemd)) {
      trustedAncestors(paths.systemd, 'reload-unavailable');
      for (const unit of ['ssh.service', 'sshd.service']) {
        const pid = unitState(unit);
        if (pid !== undefined) {
          return { pid, unit, startTime: observeMaster(pid).startTime };
        }
      }
    }
    trustedAncestors(path.dirname(paths.pidFile), 'reload-unavailable');
    const pid = readFile(paths.pidFile, {
      reason: 'reload-unavailable',
      optional: true,
    })?.trim();
    return { pid, startTime: observeMaster(pid).startTime };
  }

  function reload({ unit, pid, startTime }) {
    const before = observeMaster(pid);
    requireState(before.startTime === startTime, 'reload-failed');
    if (unit) {
      invoke('systemctl', ['reload', unit], 'reload-failed');
    } else {
      try {
        signal(Number(pid));
      } catch {
        throw new HelperError('reload-failed');
      }
    }
    // SIGHUP triggers an exec in the same PID on Linux. A changed stack
    // address plus the verified listener socket is evidence of a new image.
    for (let attempt = 0; attempt < 100; attempt++) {
      let after;
      try {
        after = observeMaster(pid);
      } catch (error) {
        if (
          !(error instanceof HelperError) &&
          error.code !== 'ENOENT' &&
          error.code !== 'ESRCH'
        ) {
          throw error;
        }
      }
      if (after) {
        requireState(after.startTime === startTime, 'reload-failed');
        if (after.startStack !== before.startStack) {
          requireState(!unit || unitState(unit) === pid, 'reload-failed');
          return;
        }
      }
      pause();
    }
    throw new HelperError('reload-failed');
  }

  function install(request, state, operatorUid) {
    const collision = state.keys.find(
      ({ tag, blob }) => tag === request.tag || blob === request.blob,
    );
    requireState(
      !collision ||
        (collision.tag === request.tag && collision.blob === request.blob),
      'key-conflict',
    );

    const previous = checkInclude();
    requireState(
      previous !== undefined || state.keys.length === 0,
      'unsupported-sshd-layout',
    );
    syntaxCheck();
    const before = baseline(operatorUid);
    const target = reloadTarget();
    if (!state.account) {
      invoke(
        'useradd',
        [
          '--system',
          '--no-create-home',
          '--no-log-init',
          '--user-group',
          '--home-dir',
          paths.home,
          '--shell',
          SHELL,
          ACCOUNT,
        ],
        'account-create-failed',
      );
      state = accountState();
      requireState(state.account, 'account-create-failed');
    }

    let configPublished = false;
    let reloadAttempted = false;
    let keyPublished = false;
    try {
      if (previous === undefined) {
        atomicWrite(dropIn, config, 0, 0, 0o644, () => {
          configPublished = true;
        });
      }
      syntaxCheck();
      checkTunnelPolicy();
      checkBaseline(before);
      reloadAttempted = true;
      reload(target);
      if (!collision) {
        const { uid, gid } = state.account;
        if (!state.home) {
          publishDirectory(paths.home, 0, 0, 0o755);
        }
        if (!state.ssh) {
          publishDirectory(sshDir, uid, gid, 0o700);
        }
        atomicWrite(
          keyFile,
          (state.contents ?? '') + keyLine(request) + '\n',
          uid,
          gid,
          0o600,
          () => {
            keyPublished = true;
          },
        );
      }
    } catch (error) {
      let rollbackFailed = false;
      if (keyPublished) {
        try {
          restoreFile(
            keyFile,
            state.contents,
            state.account.uid,
            state.account.gid,
            0o600,
          );
        } catch {
          rollbackFailed = true;
        }
      }
      // If key restoration failed, keep the restrictive policy loaded.
      if (!rollbackFailed && (configPublished || reloadAttempted)) {
        try {
          if (configPublished) {
            restoreFile(dropIn, previous, 0, 0, 0o644);
          }
          syntaxCheck('rollback-failed');
          if (reloadAttempted) {
            reload(target);
          }
        } catch {
          rollbackFailed = true;
        }
      }
      if (rollbackFailed) {
        throw new HelperError('rollback-failed');
      }
      throw error;
    }
  }

  function remove(request, state) {
    const lines = state.keys.map(keyLine);
    const index = lines.indexOf(keyLine(request));
    if (index < 0) {
      requireState(
        !state.keys.some(
          ({ tag, blob }) => tag === request.tag || blob === request.blob,
        ),
        'key-conflict',
      );
      return;
    }
    lines.splice(index, 1);
    const next = lines.length ? lines.join('\n') + '\n' : '';
    atomicWrite(keyFile, next, state.account.uid, state.account.gid, 0o600);
  }

  return (verb, input, operatorUid = '0') => {
    requireState(verb === 'install' || verb === 'remove', 'invalid-command');
    const request = parseRequest(input);
    requireState(/^\d{1,10}$/.test(operatorUid), 'unsafe-account');
    withLock(() => {
      const state = accountState();
      if (verb === 'install') {
        install(request, state, operatorUid);
      } else {
        remove(request, state);
      }
    });
  };
}

function runSystem(command, args, fd) {
  return spawnSync(EXECUTABLES[command], args, {
    cwd: '/',
    env: ENV,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe', ...(fd === undefined ? [] : [fd])],
    timeout: 20000,
  });
}

function readStdin() {
  const bytes = Buffer.alloc(MAX_REQUEST + 1);
  let size = 0;
  while (size < bytes.length) {
    const count = fs.readSync(0, bytes, size, bytes.length - size, null);
    if (!count) {
      break;
    }
    size += count;
  }
  return bytes.subarray(0, size);
}

function main(args) {
  if (args.length === 1 && args[0] === '--version') {
    process.stdout.write(VERSION + '\n');
    return;
  }
  requireState(
    args.length === 1 && ['install', 'remove'].includes(args[0]),
    'invalid-command',
  );
  requireState(process.geteuid() === 0, 'root-required');
  const helper = makeHelper({
    paths: SYSTEM,
    run: runSystem,
    signal: (pid) => process.kill(pid, 'SIGHUP'),
    pause: () =>
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50),
  });
  helper(args[0], readStdin(), process.env.PTAH_OPERATOR_UID ?? '0');
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const reason =
      error instanceof HelperError ? error.message : 'helper-failed';
    process.stderr.write(`ptah-tunnel-key: ${reason}\n`);
    process.exitCode = 1;
  }
} else {
  module.exports = { makeHelper };
}
