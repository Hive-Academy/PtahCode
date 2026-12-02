import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Command = 'getent' | 'id' | 'useradd' | 'sshd' | 'systemctl' | 'flock';
interface Result {
  status: number;
  stdout: string;
}
interface HarnessOptions {
  paths: Record<string, string>;
  io: object;
  run: (command: Command, args: string[], fd?: number) => Result;
  signal: (pid: number) => void;
  pause: () => void;
}
const { makeHelper } = jest.requireActual<{
  makeHelper: (
    options: HarnessOptions,
  ) => (verb: string, input: Buffer, operatorUid?: string) => void;
}>('./tunnel-key-core.cjs');

const account = 'ptah-tunnel';
const shell = '/usr/sbin/nologin';
const include = 'Include /etc/ssh/sshd_config.d/*.conf\n';
const uid = 731;
const pid = 81;
const blob = (fill: number) =>
  Buffer.concat([
    Buffer.from([0, 0, 0, 11]),
    Buffer.from('ssh-ed25519'),
    Buffer.from([0, 0, 0, 32]),
    Buffer.alloc(32, fill),
  ]).toString('base64');
const request = {
  operationId: 'operation-1',
  tag: 'test_key',
  publicKey: `ssh-ed25519 ${blob(1)}`,
};
const keyLine = (tag: string, value: string) =>
  `restrict,port-forwarding,permitopen="127.0.0.1:41873" ssh-ed25519 ${value} ${tag}\n`;
const encode = (value: object) => Buffer.from(JSON.stringify(value) + '\n');
const success = (stdout = ''): Result => ({ status: 0, stdout });
const failure = (status = 1): Result => ({ status, stdout: '' });
const missingUnit = { status: 1, stdout: 'LoadState=not-found\n' };

function fixture() {
  const root = fs.mkdtempSync(join(tmpdir(), 'ptah-key-'));
  const paths = {
    root,
    home: join(root, 'var', 'lib', account),
    config: join(root, 'etc', 'ssh', 'sshd_config'),
    configDir: join(root, 'etc', 'ssh', 'sshd_config.d'),
    pidFile: join(root, 'run', 'sshd.pid'),
    systemd: join(root, 'run', 'systemd', 'system'),
    proc: join(root, 'proc'),
  };
  const sshDir = join(paths.home, '.ssh');
  const keys = join(sshDir, 'authorized_keys');
  const dropIn = join(paths.configDir, '60-ptah-tunnel.conf');
  const master = join(paths.proc, String(pid));
  for (const dir of [
    paths.configDir,
    join(root, 'var', 'lib'),
    join(master, 'fd'),
    join(paths.proc, 'net'),
    join(root, 'run'),
  ]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  }
  fs.writeFileSync(paths.config, include, { mode: 0o644 });
  fs.writeFileSync(paths.pidFile, String(pid), { mode: 0o644 });
  fs.symlinkSync('/usr/sbin/sshd', join(master, 'exe'));
  fs.symlinkSync('socket:[42]', join(master, 'fd', '4'));
  fs.writeFileSync(
    join(master, 'cmdline'),
    'sshd: /usr/sbin/sshd -D -e [listener]\0',
  );
  fs.writeFileSync(
    join(paths.proc, 'net', 'tcp'),
    'header\n0: local remote 0A 0 0 0 0 0 42\n',
  );

  let stack = 1000;
  const reexec = () => {
    const fields = Array<string>(26).fill('0');
    fields[19] = '123';
    fields[25] = String(++stack);
    fs.writeFileSync(
      join(master, 'stat'),
      `${pid} (sshd) ${fields.join(' ')}\n`,
    );
  };
  reexec();

  // Preserve POSIX ownership semantics on CI without root or chown.
  const owners = new Map<number, { uid: number; gid: number }>();
  function statWithOwner(info: fs.Stats) {
    return Object.assign(info, owners.get(info.ino) ?? { uid: 0, gid: 0 });
  }
  const io = {
    openSync: fs.openSync,
    closeSync: fs.closeSync,
    readFileSync: fs.readFileSync,
    writeFileSync: fs.writeFileSync,
    readdirSync: fs.readdirSync,
    readlinkSync: fs.readlinkSync,
    fsyncSync: fs.fsyncSync,
    chmodSync: fs.chmodSync,
    fchmodSync: fs.fchmodSync,
    mkdtempSync: fs.mkdtempSync,
    rmdirSync: fs.rmdirSync,
    renameSync: fs.renameSync,
    unlinkSync: fs.unlinkSync,
    lstatSync: (file: string) => statWithOwner(fs.lstatSync(file)),
    fstatSync: (fd: number) => statWithOwner(fs.fstatSync(fd)),
    chownSync: (file: string, uid: number, gid: number) => {
      owners.set(fs.lstatSync(file).ino, { uid, gid });
    },
    fchownSync: (fd: number, uid: number, gid: number) => {
      owners.set(fs.fstatSync(fd).ino, { uid, gid });
    },
  };

  const calls: string[] = [];
  const state = {
    account: undefined as string | undefined,
    group: account,
    shadow: `${account}:!:20000::::::\n`,
    unit: undefined as string | undefined,
    beforeRun: undefined as
      | ((...args: Parameters<HarnessOptions['run']>) => Result | undefined)
      | undefined,
    policy: (_user: string, output: string) => output,
    signal: reexec,
  };
  const accountLine = (id = uid, home = paths.home, login = shell) =>
    `${account}:x:${id}:${uid}::${home}:${login}\n`;
  const passwdLine = (name: string, id: number) =>
    `${name}:x:${id}:${id}::/home/${name}:/bin/sh\n`;
  const operator = passwdLine('operator', 1000);
  const unrelated = passwdLine('unrelated', 1001);
  const run: HarnessOptions['run'] = (command, args, fd) => {
    calls.push([command, ...args].join(' '));
    const override = state.beforeRun?.(command, args, fd);
    if (override) {
      return override;
    }
    switch (command) {
      case 'getent': {
        const [database, selector] = args;
        if (database === 'shadow') return success(state.shadow);
        if (selector === '1000') return success(operator);
        if (!selector) return success(operator + unrelated);
        return state.account ? success(state.account) : failure(2);
      }
      case 'id':
        return success(state.group + '\n');
      case 'flock':
        return success();
      case 'useradd':
        state.account = accountLine();
        return success();
      case 'sshd': {
        if (args[0] === '-t') return success();
        const user = args[4].split(',')[0].slice('user='.length);
        let output = 'usepam yes\nstrictmodes yes\npermittty yes\n';
        if (user === account && fs.existsSync(dropIn)) {
          const policy = fs
            .readFileSync(dropIn, 'utf8')
            .split('\n')
            .filter((line) => line.startsWith('    '))
            .map((line) =>
              line.trim().replace(/^\S+/, (name) => name.toLowerCase()),
            )
            .join('\n');
          output = 'usepam yes\nstrictmodes yes\n' + policy + '\n';
        }
        return success(state.policy(user, output));
      }
      case 'systemctl':
        if (args[0] === 'show') {
          return args[2] === state.unit
            ? success(`LoadState=loaded\nActiveState=active\nMainPID=${pid}\n`)
            : missingUnit;
        }
        state.signal();
        return success();
    }
  };
  const invoke = makeHelper({
    paths,
    io,
    run,
    signal: (id) => {
      calls.push(`signal ${id}`);
      state.signal();
    },
    pause: () => undefined,
  });
  const execute = (verb = 'install', input = encode(request)) =>
    invoke(verb, input, '1000');

  return {
    paths,
    keys,
    sshDir,
    dropIn,
    master,
    accountLine,
    state,
    calls,
    io,
    execute,
    close: () => fs.rmSync(root, { recursive: true, force: true }),
    read: () => fs.readFileSync(keys, 'utf8'),
  };
}

const describeLinux = process.platform === 'linux' ? describe : describe.skip;
describeLinux('tunnel-key helper', () => {
  let h: ReturnType<typeof fixture>;

  beforeEach(() => {
    h = fixture();
  });
  afterEach(() => h.close());

  it.each([
    ['unsupported type', { publicKey: `ssh-rsa ${blob(1)}` }],
    ['option prefix', { publicKey: `restrict ${request.publicKey}` }],
    ['comment', { publicKey: request.publicKey + ' comment' }],
    ['CR', { publicKey: request.publicKey + '\r' }],
    ['LF', { publicKey: request.publicKey + '\n' }],
    ['NUL', { publicKey: request.publicKey + '\0' }],
    ['malformed base64', { publicKey: 'ssh-ed25519 $$$' }],
    ['noncanonical base64', { publicKey: request.publicKey + '=' }],
    [
      'mismatched blob type',
      {
        publicKey: `ssh-ed25519 ${Buffer.from(blob(1), 'base64').fill(0, 4, 15).toString('base64')}`,
      },
    ],
    [
      'incorrect key length',
      { publicKey: `ssh-ed25519 ${blob(1).slice(0, -4)}` },
    ],
    [
      'bad encoded key length',
      {
        publicKey: `ssh-ed25519 ${Buffer.concat([Buffer.from(blob(1), 'base64').subarray(0, 18), Buffer.alloc(33)]).toString('base64')}`,
      },
    ],
    ['unknown field', { path: '/tmp/untrusted' }],
    ['invalid operation ID', { operationId: 'bad;id' }],
    ['oversized operation ID', { operationId: 'a'.repeat(65) }],
    ['invalid tag', { tag: 'bad tag' }],
    ['LF in tag', { tag: 'bad\n' }],
    ['missing tag', { tag: undefined }],
  ])('rejects %s before even locking', (_label, patch) => {
    expect(() =>
      h.execute('install', encode({ ...request, ...patch })),
    ).toThrow('invalid-request');
    expect(h.calls).toEqual([]);
    expect(fs.existsSync(h.dropIn)).toBe(false);
    expect(fs.existsSync(h.paths.home)).toBe(false);
  });

  it.each([
    ['oversized input', Buffer.alloc(1025, 65)],
    ['extra record', Buffer.concat([encode(request), encode(request)])],
    ['unterminated record', encode(request).subarray(0, -1)],
    [
      'duplicate JSON field',
      Buffer.from(encode(request).toString().replace('{', '{"tag":"other",')),
    ],
    ['extra whitespace', Buffer.concat([Buffer.from(' '), encode(request)])],
  ])('rejects %s before even locking', (_label, input) => {
    expect(() => h.execute('remove', input)).toThrow('invalid-request');
    expect(h.calls).toEqual([]);
  });

  it('creates the account and validates and reloads before enabling the first key', () => {
    const reexec = h.state.signal;
    h.state.signal = () => {
      expect(fs.existsSync(h.keys)).toBe(false);
      const policy = fs.readFileSync(h.dropIn, 'utf8');
      expect(policy).toMatch(/^Match User ptah-tunnel\n/);
      expect(policy).toMatch(/\nMatch all\n$/);
      expect(policy.split('\n')).toEqual(
        expect.arrayContaining([
          '    MaxSessions 0',
          '    ForceCommand /usr/sbin/nologin',
          '    AllowTcpForwarding local',
          '    PermitOpen 127.0.0.1:41873',
          '    AllowStreamLocalForwarding no',
          '    PermitTTY no',
          '    X11Forwarding no',
          '    AllowAgentForwarding no',
          '    PermitTunnel no',
          '    GatewayPorts no',
          '    PermitUserRC no',
          '    AuthorizedKeysCommand none',
          '    TrustedUserCAKeys none',
          '    AuthenticationMethods publickey',
          `    AuthorizedKeysFile ${h.keys}`,
        ]),
      );
      expect(h.calls.at(-2)).toContain('user=unrelated,');
      reexec();
    };

    h.execute();
    expect(h.read()).toBe(keyLine(request.tag, blob(1)));
    expect(h.io.lstatSync(h.dropIn).mode & 0o777).toBe(0o644);
    expect(h.io.lstatSync(h.sshDir)).toMatchObject({ uid, gid: uid });
    expect(h.io.lstatSync(h.sshDir).mode & 0o777).toBe(0o700);
    expect(h.io.lstatSync(h.keys)).toMatchObject({ uid, gid: uid });
    expect(h.io.lstatSync(h.keys).mode & 0o777).toBe(0o600);
    expect(h.calls.filter((call) => call.startsWith('sshd -t'))).toHaveLength(
      2,
    );
    expect(
      h.calls.filter((call) => call.includes('user=operator,')),
    ).toHaveLength(2);
    expect(
      h.calls.filter((call) => call.includes('user=unrelated,')),
    ).toHaveLength(2);
  });

  it('reuses a verified account and makes identical retries idempotent', () => {
    h.state.account = h.accountLine();
    h.execute();
    h.execute();
    expect(h.read()).toBe(keyLine(request.tag, blob(1)));
    expect(h.calls.some((call) => call.startsWith('useradd '))).toBe(false);
  });

  it.each([
    [
      'UID zero',
      (f: typeof h) => {
        f.state.account = f.accountLine(0);
      },
    ],
    [
      'shell drift',
      (f: typeof h) => {
        f.state.account = f.accountLine(uid, f.paths.home, '/bin/sh');
      },
    ],
    [
      'home drift',
      (f: typeof h) => {
        f.state.account = f.accountLine(uid, '/tmp');
      },
    ],
    [
      'group drift',
      (f: typeof h) => {
        f.state.group = 'ptah-tunnel sudo';
      },
    ],
    [
      'unlocked account',
      (f: typeof h) => {
        f.state.shadow = `${account}:hash:20000::::::\n`;
      },
    ],
    [
      'home owner',
      (f: typeof h) => {
        f.io.chownSync(f.paths.home, uid, uid);
      },
    ],
    [
      'home mode',
      (f: typeof h) => {
        fs.chmodSync(f.paths.home, 0o775);
      },
    ],
    [
      'home without traversal for the dedicated UID',
      (f: typeof h) => {
        fs.chmodSync(f.paths.home, 0o700);
      },
    ],
    [
      'ssh owner',
      (f: typeof h) => {
        f.io.chownSync(f.sshDir, 1, 1);
      },
    ],
    [
      'ssh mode',
      (f: typeof h) => {
        fs.chmodSync(f.sshDir, 0o755);
      },
    ],
    [
      'key owner',
      (f: typeof h) => {
        f.io.chownSync(f.keys, 1, 1);
      },
    ],
    [
      'key mode',
      (f: typeof h) => {
        fs.chmodSync(f.keys, 0o644);
      },
    ],
    [
      'home symlink',
      (f: typeof h) => {
        fs.renameSync(f.paths.home, f.paths.home + '-real');
        fs.symlinkSync(f.paths.home + '-real', f.paths.home);
      },
    ],
    [
      'ssh symlink',
      (f: typeof h) => {
        fs.renameSync(f.sshDir, f.sshDir + '-real');
        fs.symlinkSync(f.sshDir + '-real', f.sshDir);
      },
    ],
    [
      'key symlink',
      (f: typeof h) => {
        fs.renameSync(f.keys, f.keys + '-real');
        fs.symlinkSync(f.keys + '-real', f.keys);
      },
    ],
    [
      'key hardlink',
      (f: typeof h) => {
        fs.linkSync(f.keys, f.keys + '-other');
      },
    ],
  ])('rejects %s before provisioning changes', (_label, drift) => {
    h.execute();
    drift(h);
    h.calls.length = 0;
    expect(() => h.execute()).toThrow('unsafe-account');
    expect(h.read()).toBe(keyLine(request.tag, blob(1)));
    expect(h.calls.every((call) => /^(flock|getent|id) /.test(call))).toBe(
      true,
    );
  });

  it.each([
    ['blob under another tag', { tag: 'other' }],
    ['tag for different bytes', { publicKey: `ssh-ed25519 ${blob(2)}` }],
  ])('rejects a duplicate %s before SSH operations', (_label, change) => {
    h.execute();
    h.calls.length = 0;
    expect(() =>
      h.execute('install', encode({ ...request, ...change })),
    ).toThrow('key-conflict');
    expect(h.read()).toBe(keyLine(request.tag, blob(1)));
    expect(h.calls.every((call) => /^(flock|getent|id) /.test(call))).toBe(
      true,
    );
  });

  it.each([
    [
      'missing global Include',
      (f: typeof h) => fs.writeFileSync(f.paths.config, '# no include\n'),
    ],
    [
      'Match before Include',
      (f: typeof h) =>
        fs.writeFileSync(f.paths.config, 'Match User ptah-tunnel\n' + include),
    ],
    [
      'earlier Match drop-in',
      (f: typeof h) =>
        fs.writeFileSync(
          join(f.paths.configDir, '10-shadow.conf'),
          'Match User ptah-tunnel\n',
        ),
    ],
    [
      'earlier nested Include',
      (f: typeof h) =>
        fs.writeFileSync(join(f.paths.configDir, '10-nested.conf'), include),
    ],
    [
      'unmanaged drop-in',
      (f: typeof h) => fs.writeFileSync(f.dropIn, '# manually managed\n'),
    ],
    [
      'config symlink',
      (f: typeof h) => {
        fs.renameSync(f.paths.config, f.paths.config + '-real');
        fs.symlinkSync(f.paths.config + '-real', f.paths.config);
      },
    ],
    [
      'drop-in symlink',
      (f: typeof h) => fs.symlinkSync(f.paths.config, f.dropIn),
    ],
  ])(
    'rejects %s before creating an account or reloading',
    (_label, misconfigure) => {
      misconfigure(h);
      expect(() => h.execute()).toThrow('unsupported-sshd-layout');
      expect(h.state.account).toBeUndefined();
      expect(
        h.calls.some((call) => /^(signal|sshd|systemctl) /.test(call)),
      ).toBe(false);
    },
  );

  it.each([
    ['shadowed forwarding policy', 'allowtcpforwarding', 'yes'],
    ['alternate keys file', 'authorizedkeysfile', '/tmp/other-keys'],
    ['alternate keys command', 'authorizedkeyscommand', '/usr/bin/other'],
    ['alternate certificate authority', 'trustedusercakeys', '/etc/ssh/ca.pub'],
    [
      'alternate principals command',
      'authorizedprincipalscommand',
      '/usr/bin/other',
    ],
    ['disallowed user', 'allowusers', 'operator'],
    ['disallowed group', 'allowgroups', 'operators'],
    ['denied user', 'denyusers', 'ptah-*'],
    ['denied group', 'denygroups', 'ptah-*'],
    ['host-based allow rule', 'allowusers', 'ptah-tunnel@*.example'],
  ])(
    'restores config without enabling a key for %s',
    (_label, setting, value) => {
      h.state.policy = (user, output) =>
        user === account
          ? output.replace(new RegExp(`^${setting} .*\\n`, 'm'), '') +
            `${setting} ${value}\n`
          : output;
      expect(() => h.execute()).toThrow('unsupported-sshd-layout');
      expect(fs.existsSync(h.dropIn)).toBe(false);
      expect(fs.existsSync(h.keys)).toBe(false);
      expect(h.calls.some((call) => call.startsWith('signal '))).toBe(false);
      expect(h.calls.filter((call) => call.startsWith('sshd -t'))).toHaveLength(
        3,
      );
    },
  );

  it.each(['operator', 'unrelated'])(
    'restores config if %s effective policy changes',
    (changed) => {
      h.state.policy = (user, output) =>
        user === changed && fs.existsSync(h.dropIn)
          ? output.replace('permittty yes', 'permittty no')
          : output;
      expect(() => h.execute()).toThrow('unsupported-sshd-layout');
      expect(fs.existsSync(h.dropIn)).toBe(false);
      expect(fs.existsSync(h.keys)).toBe(false);
    },
  );

  it.each(['ssh.service', 'sshd.service'])(
    'reloads the detected %s unit',
    (unit) => {
      fs.mkdirSync(h.paths.systemd, { recursive: true, mode: 0o755 });
      h.state.unit = unit;
      h.execute();
      expect(h.calls).toContain(`systemctl reload ${unit}`);
      expect(h.calls.some((call) => call.startsWith('signal '))).toBe(false);
    },
  );

  it('falls back to a verified sshd listener PID when both units are absent', () => {
    fs.mkdirSync(h.paths.systemd, { recursive: true, mode: 0o755 });
    h.execute();
    expect(h.calls.some((call) => call.endsWith(' ssh.service'))).toBe(true);
    expect(h.calls.some((call) => call.endsWith(' sshd.service'))).toBe(true);
    expect(h.calls).toContain(`signal ${pid}`);
  });

  it.each([
    'missing pid',
    'wrong executable',
    'unsafe arguments',
    'no listener',
  ])('refuses PID fallback with %s', (issue) => {
    if (issue === 'missing pid') fs.unlinkSync(h.paths.pidFile);
    if (issue === 'wrong executable') {
      fs.unlinkSync(join(h.master, 'exe'));
      fs.symlinkSync('/usr/bin/other', join(h.master, 'exe'));
    }
    if (issue === 'unsafe arguments') {
      fs.writeFileSync(
        join(h.master, 'cmdline'),
        'sshd: /usr/sbin/sshd -f /other [listener]',
      );
    }
    if (issue === 'no listener') fs.unlinkSync(join(h.master, 'fd', '4'));
    expect(() => h.execute()).toThrow('reload-unavailable');
    expect(h.state.account).toBeUndefined();
    expect(fs.existsSync(h.dropIn)).toBe(false);
    expect(fs.existsSync(h.keys)).toBe(false);
  });

  it('stops on account-creation failure', () => {
    h.state.beforeRun = (cmd) => (cmd === 'useradd' ? failure() : undefined);
    expect(() => h.execute()).toThrow('account-create-failed');
    expect(fs.existsSync(h.dropIn)).toBe(false);
    expect(fs.existsSync(h.keys)).toBe(false);
  });

  it('restores the prior file state after published config fails sshd -t', () => {
    h.state.beforeRun = (cmd, args) =>
      cmd === 'sshd' && args[0] === '-t' && fs.existsSync(h.dropIn)
        ? failure()
        : undefined;
    expect(() => h.execute()).toThrow('unsupported-sshd-layout');
    expect(fs.existsSync(h.dropIn)).toBe(false);
    expect(fs.existsSync(h.keys)).toBe(false);
  });

  it('restores and reloads prior policy after an actual unit reload error', () => {
    fs.mkdirSync(h.paths.systemd, { recursive: true, mode: 0o755 });
    h.state.unit = 'ssh.service';
    h.state.beforeRun = (cmd, args) =>
      cmd === 'systemctl' && args[0] === 'reload' && fs.existsSync(h.dropIn)
        ? failure()
        : undefined;
    expect(() => h.execute()).toThrow('reload-failed');
    expect(
      h.calls.filter((call) => call === 'systemctl reload ssh.service'),
    ).toHaveLength(2);
    expect(h.calls.some((call) => call.startsWith('signal '))).toBe(false);
    expect(fs.existsSync(h.dropIn)).toBe(false);
    expect(fs.existsSync(h.keys)).toBe(false);
  });

  it('treats signal delivery without listener re-exec as a failed reload', () => {
    const reexec = h.state.signal;
    h.state.signal = () => {
      if (!fs.existsSync(h.dropIn)) reexec();
    };
    expect(() => h.execute()).toThrow('reload-failed');
    expect(h.calls.filter((call) => call === `signal ${pid}`)).toHaveLength(2);
    expect(fs.existsSync(h.dropIn)).toBe(false);
    expect(fs.existsSync(h.keys)).toBe(false);
  });

  it('reports a failed rollback reload and keeps the key inactive', () => {
    h.state.signal = () => undefined;
    expect(() => h.execute()).toThrow('rollback-failed');
    expect(fs.existsSync(h.dropIn)).toBe(false);
    expect(fs.existsSync(h.keys)).toBe(false);
  });

  it('reports a failed config restore and keeps the key inactive', () => {
    const unlink = h.io.unlinkSync;
    h.io.unlinkSync = (file) => {
      if (file === h.dropIn) throw new Error('injected rollback write error');
      unlink(file);
    };
    h.state.policy = (user, output) =>
      user === account
        ? output.replace('permittty no', 'permittty yes')
        : output;
    expect(() => h.execute()).toThrow('rollback-failed');
    expect(fs.existsSync(h.dropIn)).toBe(true);
    expect(fs.existsSync(h.keys)).toBe(false);
  });

  it.each(['config', 'key'])(
    'leaves no partial file after a %s rename error',
    (at) => {
      const rename = h.io.renameSync;
      h.io.renameSync = (from, to) => {
        if (to === (at === 'config' ? h.dropIn : h.keys)) {
          throw new Error('injected atomic rename failure');
        }
        rename(from, to);
      };
      expect(() => h.execute()).toThrow('injected atomic rename failure');
      expect(fs.existsSync(h.dropIn)).toBe(false);
      expect(fs.existsSync(h.keys)).toBe(false);
      expect(fs.readdirSync(h.paths.configDir)).toEqual([]);
      if (fs.existsSync(h.sshDir)) expect(fs.readdirSync(h.sshDir)).toEqual([]);
    },
  );

  it('restores the prior state when the key rename succeeds but directory fsync fails', () => {
    const sync = h.io.fsyncSync;
    h.io.fsyncSync = (fd) => {
      if (fs.existsSync(h.keys))
        throw new Error('injected directory fsync failure');
      sync(fd);
    };
    expect(() => h.execute()).toThrow('injected directory fsync failure');
    expect(fs.existsSync(h.keys)).toBe(false);
    expect(fs.existsSync(h.dropIn)).toBe(false);
  });

  it('restores prior authorized_keys bytes and ownership after a second install fails after rename', () => {
    h.execute();
    const prior = fs.readFileSync(h.keys);
    const sync = h.io.fsyncSync;
    let injected = false;
    h.io.fsyncSync = (fd) => {
      if (
        !injected &&
        h.io.fstatSync(fd).isDirectory() &&
        h.read().includes(blob(2))
      ) {
        injected = true;
        throw new Error('injected directory fsync failure');
      }
      sync(fd);
    };
    expect(() =>
      h.execute(
        'install',
        encode({ ...request, tag: 'other', publicKey: `ssh-ed25519 ${blob(2)}` }),
      ),
    ).toThrow('injected directory fsync failure');
    expect(fs.readFileSync(h.keys)).toEqual(prior);
    const { mode, uid: owner, gid } = h.io.lstatSync(h.keys);
    expect({ mode: mode & 0o777, uid: owner, gid }).toEqual({
      mode: 0o600,
      uid,
      gid: uid,
    });
  });

  it('retries after a crash left the verified drop-in and account without a key', () => {
    h.execute();
    const config = fs.readFileSync(h.dropIn);
    fs.rmSync(h.paths.home, { recursive: true });
    h.calls.length = 0;
    h.execute();
    expect(h.read()).toBe(keyLine(request.tag, blob(1)));
    expect(fs.readFileSync(h.dropIn)).toEqual(config);
    expect(h.calls.some((call) => call.startsWith('useradd '))).toBe(false);
    expect(h.calls).toContain(`signal ${pid}`);
  });

  it('removes the exact line, preserves other keys, and retains empty account state', () => {
    const other = {
      ...request,
      tag: 'other',
      publicKey: `ssh-ed25519 ${blob(2)}`,
    };
    h.execute();
    h.execute('install', encode(other));
    h.calls.length = 0;
    expect(() =>
      h.execute('remove', encode({ ...other, tag: request.tag })),
    ).toThrow('key-conflict');
    expect(() =>
      h.execute('remove', encode({ ...other, tag: 'different' })),
    ).toThrow('key-conflict');
    expect(() =>
      h.execute(
        'remove',
        encode({ ...other, publicKey: `ssh-ed25519 ${blob(3)}` }),
      ),
    ).toThrow('key-conflict');
    expect(h.read()).toBe(
      keyLine(request.tag, blob(1)) + keyLine(other.tag, blob(2)),
    );
    h.execute('remove');
    h.execute('remove');
    expect(h.read()).toBe(keyLine(other.tag, blob(2)));
    h.execute('remove', encode(other));
    expect(h.read()).toBe('');
    expect(fs.existsSync(h.dropIn)).toBe(true);
    expect(h.state.account).toBe(h.accountLine());
    expect(h.calls.every((call) => /^(flock|getent|id) /.test(call))).toBe(
      true,
    );
  });

  it('preserves keys on a remove rename failure even when temp cleanup also fails', () => {
    h.execute();
    const prior = fs.readFileSync(h.keys);
    h.io.renameSync = () => {
      throw new Error('injected rename failure');
    };
    h.io.unlinkSync = () => {
      throw new Error('injected temp cleanup failure');
    };
    expect(() => h.execute('remove')).toThrow('injected rename failure');
    expect(fs.readFileSync(h.keys)).toEqual(prior);
  });

  it('can retry removal after directory fsync fails after rename', () => {
    h.execute();
    const sync = h.io.fsyncSync;
    h.io.fsyncSync = (fd) => {
      if (h.io.fstatSync(fd).isDirectory()) {
        throw new Error('injected directory fsync failure');
      }
      sync(fd);
    };
    expect(() => h.execute('remove')).toThrow('injected directory fsync failure');
    expect(h.read()).toBe('');
    expect(() => h.execute('remove')).not.toThrow();
  });

  it('runs through a real advisory lock before reading concurrent writes', async () => {
    h.execute();
    const first = h.read();
    const concurrent = keyLine('concurrent', blob(2));
    const locker = spawn('/usr/bin/flock', [
      '-x',
      join(h.paths.root, 'var', 'lib'),
      process.execPath,
      '-e',
      `const fs = require('node:fs');
      process.stdout.write('locked\\n');
      setTimeout(() => fs.writeFileSync(process.argv[1], process.argv[2]), 800);`,
      h.keys,
      first + concurrent,
    ]);
    const ready = new Promise<void>((resolve, reject) => {
      locker.once('error', reject);
      locker.once('exit', (status) =>
        reject(new Error(`lock holder exited: ${status}`)),
      );
      locker.stdout.once('data', () => resolve());
    });
    await ready;
    h.state.beforeRun = (command, args, fd) => {
      if (command !== 'flock') return undefined;
      expect(fd).toBeDefined();
      const result = spawnSync('/usr/bin/flock', args, {
        stdio: ['ignore', 'pipe', 'pipe', fd ?? 'ignore'],
        timeout: 3000,
      });
      return { status: result.status ?? 1, stdout: '' };
    };
    const reexec = h.state.signal;
    h.state.signal = () => {
      const attempted = spawnSync('/usr/bin/flock', [
        '-n',
        join(h.paths.root, 'var', 'lib'),
        '/bin/true',
      ]);
      expect(attempted.status).toBe(1);
      reexec();
    };
    const third = {
      ...request,
      tag: 'third',
      publicKey: `ssh-ed25519 ${blob(3)}`,
    };
    h.execute('install', encode(third));
    expect(h.read()).toBe(first + concurrent + keyLine('third', blob(3)));
  });

  it('keeps the injectable harness off the production command interface', () => {
    const entry = join(__dirname, 'ptah-tunnel-key');
    const launcher = fs.readFileSync(entry, 'utf8');
    expect(spawnSync('/bin/sh', ['-n', entry]).status).toBe(0);
    expect(fs.statSync(entry).mode & 0o777).toBe(0o755);
    expect(launcher).toContain(
      '/usr/bin/env -i LANG=C LC_ALL=C ELECTRON_RUN_AS_NODE=1',
    );
    expect(launcher).toContain(
      '/opt/Ptah/ptah-desktop /opt/Ptah/resources/bin/tunnel-key-core.cjs "$@"',
    );
    const core = fs.readFileSync(
      join(__dirname, 'tunnel-key-core.cjs'),
      'utf8',
    );
    expect(core.match(/process\.env\.[\w]+/g)).toEqual([
      'process.env.PTAH_OPERATOR_UID',
    ]);
    expect(core).toContain('paths: SYSTEM');
    expect(core).toContain("home: '/var/lib/ptah-tunnel'");
    expect(core).toContain("config: '/etc/ssh/sshd_config'");
    expect(core).toContain(
      "args.length === 1 && ['install', 'remove'].includes(args[0])",
    );
    expect(() => h.execute('--config')).toThrow('invalid-command');
    expect(h.calls).toEqual([]);
  });
});
