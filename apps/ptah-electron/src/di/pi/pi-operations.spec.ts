import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { existsSync, renameSync, statSync, symlinkSync } from 'node:fs';
import {
  chmod,
  mkdtemp,
  open,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  ProviderApprovalSink,
  ProviderSessionPermission,
} from '@ptah-extension/provider-session-contracts';
import { PiGate } from './pi-gate';
import {
  checkPiHostSupport,
  derivePiExecutableDirectories,
  type PiNativeOperationOptions,
  type PiHostProbes,
  createPiNativeOperations,
} from './pi-operations';

describe('Linux host preflight', () => {
  function probes(): PiHostProbes {
    return {
      platform: 'linux',
      executable: () => true,
      procAvailable: () => true,
    };
  }
  it.each([
    'platform',
    'python3-unavailable',
    'bash-unavailable',
    'proc-unavailable',
  ] as const)('reports %s', (reason) => {
    const host = probes();
    if (reason === 'platform') host.platform = 'darwin';
    if (reason === 'python3-unavailable')
      host.executable = (path) => path !== '/usr/bin/python3';
    if (reason === 'bash-unavailable')
      host.executable = (path) => path !== '/bin/bash';
    if (reason === 'proc-unavailable') host.procAvailable = () => false;
    expect(checkPiHostSupport(host)).toEqual({ supported: false, reason });
  });
  it('rechecks dependencies when the host changes', () => {
    const host = probes();
    expect(checkPiHostSupport(host)).toEqual({ supported: true });
    host.procAvailable = () => false;
    expect(checkPiHostSupport(host)).toEqual({
      supported: false,
      reason: 'proc-unavailable',
    });
    host.procAvailable = () => true;
    expect(checkPiHostSupport(host)).toEqual({ supported: true });
    expect(checkPiHostSupport()).toEqual({ supported: true });
  });
});

describe('Pi host operations', () => {
  let root: string, outside: string;
  beforeEach(async () => {
    root = await mkdtemp('/tmp/pi-root-');
    outside = await mkdtemp('/tmp/pi-out-');
  });
  afterEach(async () => {
    await Promise.all(
      [root, outside].map((path) => rm(path, { recursive: true, force: true })),
    );
  });
  function fixture(
    mode: ProviderSessionPermission = 'ask',
    options: PiNativeOperationOptions = {},
    onCheck?: (controller: AbortController) => void,
  ) {
    const request = jest
      .fn<
        ReturnType<ProviderApprovalSink['request']>,
        Parameters<ProviderApprovalSink['request']>
      >()
      .mockResolvedValue('accept');
    const life = new AbortController();
    const gate = new PiGate(
      () => {
        onCheck?.(life);
        if (life.signal.aborted) return undefined;
        return {
          mode,
          turnId: 't',
          sessionId: 'chat',
          threadId: 'thread',
          generation: 1,
          revision: 1,
          capability: 'privileged',
        };
      },
      life.signal,
      { request },
      () => 'valid',
    );
    const ops = createPiNativeOperations([root], options);
    let id = 0;
    return {
      request,
      life,
      call: (name: string, args: unknown) =>
        gate.call(String(++id), name, args, life.signal, ops),
    };
  }
  it('runs the four SDK shapes through the gate and displays exact host edits', async () => {
    const f = fixture();
    const path = 'file';
    await f.call('write', { path, content: 'zero\none\ntwo' });
    await f.call('edit', {
      path,
      edits: [
        { oldText: 'two', newText: '2' },
        { oldText: 'zero', newText: '0' },
      ],
    });
    expect(f.request.mock.calls[1][0].input).toMatchObject({
      target: join(root, path),
      diff: { before: 'zero\none\ntwo', after: '0\none\n2' },
    });
    await expect(f.call('read', { path, offset: 2, limit: 1 })).resolves.toBe(
      'one',
    );
    await expect(f.call('bash', { command: 'pwd -P' })).resolves.toMatchObject({
      output: root + '\n',
      exitCode: 0,
    });
    expect(f.request).toHaveBeenCalledTimes(3);
  });
  it('leaves the original file intact if staged fsync fails', async () => {
    const path = join(root, 'original');
    await writeFile(path, 'before');
    const handle = await open(path);
    const sync = jest
      .spyOn(Object.getPrototypeOf(handle) as typeof handle, 'sync')
      .mockRejectedValueOnce(new Error('sync failed'));
    try {
      await expect(
        fixture('yolo').call('write', { path: 'original', content: 'after' }),
      ).rejects.toThrow('sync failed');
      expect(await readFile(path, 'utf8')).toBe('before');
      expect(await readdir(root)).toEqual(['original']);
    } finally {
      sync.mockRestore();
      await handle.close();
    }
  });
  it('creates no files or shell on denial, abort or malformed input', async () => {
    const f = fixture();
    f.request.mockResolvedValue('decline');
    await expect(
      f.call('write', { path: 'x', content: 'x' }),
    ).rejects.toThrow();
    await expect(f.call('bash', { command: 'touch x' })).rejects.toThrow();
    await expect(
      f.call('bash', { command: 'touch x', env: {} }),
    ).rejects.toThrow();
    f.life.abort();
    await expect(f.call('bash', { command: 'touch x' })).rejects.toThrow();
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(await readdir(root)).toEqual([]);
  });
  it.each(['missing', 'aa'])(
    'requires a unique match for %s including overlaps',
    async (oldText) => {
      await writeFile(join(root, 'file'), 'aaa');
      const f = fixture();
      await expect(
        f.call('edit', { path: 'file', edits: [{ oldText, newText: 'x' }] }),
      ).rejects.toThrow();
      expect(await readFile(join(root, 'file'), 'utf8')).toBe('aaa');
      expect(f.request).not.toHaveBeenCalled();
    },
  );
  it('rejects direct escape, directory links, file links and file swaps during approval', async () => {
    await writeFile(join(outside, 'file'), 'safe');
    await symlink(outside, join(root, 'link'));
    await symlink(join(outside, 'file'), join(root, 'file'));
    const f = fixture();
    for (const path of [join(outside, 'file'), 'link/file', 'file'])
      await expect(f.call('write', { path, content: 'bad' })).rejects.toThrow();
    expect(f.request).not.toHaveBeenCalled();
    await writeFile(join(root, 'x'), 'first');
    f.request.mockImplementation(async () => {
      await rename(join(root, 'x'), join(root, 'old'));
      await writeFile(join(root, 'x'), 'second');
      return 'accept';
    });
    await expect(
      f.call('write', { path: 'x', content: 'bad' }),
    ).rejects.toThrow();
    expect(await readFile(join(root, 'x'), 'utf8')).toBe('second');
    expect(await readFile(join(outside, 'file'), 'utf8')).toBe('safe');
  });
  it('rejects a parent replaced during approval', async () => {
    await mkdir(join(root, 'sub'));
    const f = fixture();
    f.request.mockImplementation(async () => {
      await rename(join(root, 'sub'), join(root, 'old'));
      await symlink(outside, join(root, 'sub'));
      return 'accept';
    });
    await expect(
      f.call('write', { path: 'sub/x', content: 'bad' }),
    ).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
    expect(await readdir(join(root, 'old'))).toEqual([]);
  });
  it('allows only one concurrent create with two approvals of an absent file', async () => {
    const f = fixture();
    let release!: () => void;
    const both = new Promise<void>((r) => (release = r));
    f.request.mockImplementation(async () => {
      if (f.request.mock.calls.length === 2) release();
      await both;
      return 'accept';
    });
    const results = await Promise.allSettled(
      ['a', 'b'].map((content) => f.call('write', { path: 'file', content })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(['a', 'b']).toContain(await readFile(join(root, 'file'), 'utf8'));
    expect(await readdir(root)).toEqual(['file']);
  });
  it('lists and creates exactly the missing parents of a new file', async () => {
    await mkdir(join(root, 'existing'));
    const f = fixture();
    const first = join(root, 'existing', 'one'),
      second = join(first, 'two');
    f.request.mockImplementation(async (card) => {
      expect(card.input).toMatchObject({ foldersToCreate: [first, second] });
      expect(await readdir(join(root, 'existing'))).toEqual([]);
      return 'accept';
    });
    await f.call('write', { path: 'existing/one/two/file', content: 'nested' });
    expect(await readFile(join(second, 'file'), 'utf8')).toBe('nested');
    await writeFile(join(root, 'ordinary'), '');
    const rights = (path: string) => statSync(path).mode & 0o777;
    expect(rights(join(second, 'file'))).toBe(rights(join(root, 'ordinary')));
    expect(rights(second)).toBe(0o777 & ~process.umask());
    expect(f.request).toHaveBeenCalledTimes(1);
  });
  it('leaves no directories after a declined nested write', async () => {
    const f = fixture();
    f.request.mockResolvedValue('decline');
    await expect(
      f.call('write', { path: 'one/two/file', content: 'no' }),
    ).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });
  it.each(['one', 'one/two', 'one/two/three'])(
    'rejects a symlink substituted at %s during directory creation',
    async (level) => {
      let swapped = false;
      const suspect = join(root, level);
      const f = fixture('ask', {}, () => {
        if (!swapped && existsSync(suspect)) {
          swapped = true;
          renameSync(suspect, join(root, 'displaced'));
          symlinkSync(outside, suspect);
        }
      });
      await expect(
        f.call('write', { path: 'one/two/three/file', content: 'bad' }),
      ).rejects.toThrow();
      expect(swapped).toBe(true);
      expect(await readdir(outside)).toEqual([]);
      expect(await readdir(join(root, 'displaced'))).toEqual([]);
    },
  );
  it('rolls back its empty parents when aborted partway through a nested write', async () => {
    const f = fixture('ask', {}, (life) => {
      if (existsSync(join(root, 'one/two'))) life.abort();
    });
    await expect(
      f.call('write', { path: 'one/two/three/file', content: 'bad' }),
    ).rejects.toThrow();
    expect(f.life.signal.aborted).toBe(true);
    expect(await readdir(root)).toEqual([]);
  });
  it('invalidates an approval when a parallel write creates the same missing parent', async () => {
    const f = fixture();
    let release!: () => void;
    const both = new Promise<void>((r) => (release = r));
    f.request.mockImplementation(async () => {
      if (f.request.mock.calls.length === 2) release();
      await both;
      return 'accept';
    });
    const results = await Promise.allSettled(
      ['a', 'b'].map((file) =>
        f.call('write', { path: 'new/' + file, content: file }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await readdir(join(root, 'new'))).toHaveLength(1);
    expect(f.request).toHaveBeenCalledTimes(2);
  });
  it('filters the supplied PATH by absolute canonical directory, scope, mode and uniqueness', async () => {
    const bin = join(outside, 'bin'),
      group = join(outside, 'group'),
      other = join(outside, 'other');
    await Promise.all(
      [bin, group, other, join(root, 'bin')].map((dir) => mkdir(dir)),
    );
    await chmod(bin, 0o755);
    await chmod(join(root, 'bin'), 0o755);
    await chmod(group, 0o775);
    await chmod(other, 0o757);
    await writeFile(join(outside, 'file'), 'data');
    await symlink(bin, join(outside, 'link'));
    const hostPath = [
      '',
      'relative',
      '/bin',
      '/usr/bin',
      bin,
      bin,
      bin + '/.',
      group,
      other,
      join(root, 'bin'),
      root,
      join(outside, 'link'),
      join(outside, 'file'),
      join(outside, 'absent'),
      outside,
    ].join(':');
    expect(derivePiExecutableDirectories(hostPath, [root])).toEqual([
      bin,
      outside,
    ]);
  });
  it('can select entirely from supplied filesystem metadata', () => {
    const snapshot = new Map([
      [
        '/virtual/node/bin',
        { canonicalPath: '/virtual/node/bin', mode: 0o40755 },
      ],
    ]);
    expect(
      derivePiExecutableDirectories(
        ':/virtual/node/bin:/missing:/virtual/node/bin',
        [],
        (path) => snapshot.get(path),
      ),
    ).toEqual(['/virtual/node/bin']);
  });
  it('finds a real node binary in an approved executable directory after the fixed directories', async () => {
    await symlink(process.execPath, join(outside, 'node'));
    const f = fixture('ask', { extraExecutableDirectories: [outside] });
    const command =
      'printf "%s\\n" "$PATH"; node_bin=$(type -aP node | tail -n 1); echo "$node_bin"; "$node_bin" -p "process.version"';
    const result = await f.call('bash', { command });
    expect(result).toMatchObject({
      exitCode: 0,
      output:
        '/usr/bin:/bin:' +
        outside +
        '\n' +
        join(outside, 'node') +
        '\n' +
        process.version +
        '\n',
    });
    expect(JSON.stringify(f.request.mock.calls[0][0].input)).not.toContain(
      outside,
    );
  });
  it('invalidates the shell approval if an extra directory becomes group-writable', async () => {
    const f = fixture('ask', { extraExecutableDirectories: [outside] });
    f.request.mockImplementation(async () => {
      await chmod(outside, 0o770);
      return 'accept';
    });
    await expect(f.call('bash', { command: 'touch ran' })).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });
  it('keeps a fixed byte budget across stdout and stderr', async () => {
    const f = fixture('yolo');
    const result = await f.call('bash', {
      command: 'head -c 2000000 /dev/zero >&2; echo end',
    });
    expect(result).toMatchObject({ truncated: true, exitCode: 0 });
    expect(
      typeof result !== 'string' && Buffer.byteLength(result.output),
    ).toBeLessThanOrEqual(65536);
  });
  it('keeps UTF-8 head and tail with an exact omitted byte count', async () => {
    const result = await fixture('yolo').call('bash', {
      command: "printf 'HEAD'; printf '界%.0s' {1..40000}; printf 'TAIL'",
    });
    if (typeof result === 'string') throw new Error('Expected bash output');
    const match = /^(HEAD界+)\n\[(\d+) bytes omitted\]\n(界+TAIL)$/u.exec(
      result.output,
    );
    expect(match).toBeTruthy();
    if (match)
      expect(Buffer.byteLength(match[1] + match[3]) + Number(match[2])).toBe(
        120008,
      );
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(65536);
  });
  it('kills a stalled supervisor group five seconds after abort and releases listeners', async () => {
    const processes =
      jest.requireActual<typeof import('node:child_process')>(
        'node:child_process',
      );
    const child = Object.assign(new ChildProcess(), {
      pid: 12345,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    const spawn = jest.spyOn(processes, 'spawn').mockReturnValue(child);
    const kill = jest.spyOn(process, 'kill').mockReturnValue(true);
    jest.useFakeTimers();
    try {
      const f = fixture('yolo');
      const result = f.call('bash', { command: 'echo waiting' });
      for (let i = 0; i < 100 && !spawn.mock.calls.length; i++) await delay(10);
      expect(spawn).toHaveBeenCalled();
      child.emit('spawn');
      child.stdout.write('waiting');
      f.life.abort();
      await jest.advanceTimersByTimeAsync(4999);
      expect(kill).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(kill).toHaveBeenCalledWith(-12345, 'SIGKILL');
      await expect(result).resolves.toMatchObject({
        exitCode: 130,
        output: '[Pi bash aborted]\nwaiting',
      });
      expect(child.eventNames()).toEqual([]);
      expect(child.stdin.listenerCount('error')).toBe(0);
      expect(child.stdout.listenerCount('data')).toBe(0);
      expect(child.stderr.listenerCount('data')).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
      spawn.mockRestore();
      kill.mockRestore();
    }
  });
  it('constructs child and grandchild environments without the parent sentinels', async () => {
    const env = jest.replaceProperty(process, 'env', {
      ...process.env,
      PI_TEST_KEY: 'fake-pi-key',
      DBUS_SESSION_BUS_ADDRESS: 'fake-dbus',
    });
    try {
      const f = fixture('yolo');
      const result = await f.call('bash', { command: 'env; /bin/bash -c env' });
      expect(result).toMatchObject({ exitCode: 0 });
      expect(JSON.stringify(result)).toContain('HOME=/tmp/ptah-pi-home-');
      expect(JSON.stringify(result)).not.toMatch(
        /PI_TEST_KEY|fake-pi-key|DBUS_SESSION_BUS_ADDRESS|fake-dbus/,
      );
    } finally {
      env.restore();
    }
  });
  it.each(['abort', 'timeout'])(
    'kills the running child and its descendants on %s',
    async (reason) => {
      const f = fixture('yolo');
      const result = expect(
        f.call('bash', {
          command:
            'echo partial; setsid /bin/sh -c "touch started; sleep 1.4; touch escaped" & wait',
          timeout: reason === 'timeout' ? 1 : 5,
        }),
      ).resolves.toMatchObject({
        output:
          reason === 'timeout'
            ? '[Pi bash timed out]\npartial\n'
            : '[Pi bash aborted]\npartial\n',
        exitCode: reason === 'timeout' ? 124 : 130,
      });
      for (
        let i = 0;
        i < 100 && !(await readdir(root)).includes('started');
        i++
      )
        await delay(10);
      expect(await readdir(root)).toContain('started');
      if (reason === 'abort') f.life.abort();
      await result;
      await delay(reason === 'abort' ? 1550 : 550);
      expect(await readdir(root)).toEqual(['started']);
    },
  );
  it('caps the returned UTF-8 byte length even for binary shell output', async () => {
    const f = fixture('yolo');
    const result = await f.call('bash', {
      command: "head -c 100000 /dev/zero | tr '\\000' '\\377'",
    });
    expect(result).toMatchObject({ truncated: true, exitCode: 0 });
    expect(
      typeof result !== 'string' && Buffer.byteLength(result.output),
    ).toBeLessThanOrEqual(65536);
  });
  it('refuses oversized files and input before prompting', async () => {
    const f = fixture('ask');
    await writeFile(join(root, 'large'), Buffer.alloc(1024 * 1024 + 1));
    await expect(f.call('read', { path: 'large' })).rejects.toThrow();
    await expect(
      f.call('write', { path: 'new', content: 'x'.repeat(1024 * 1024) }),
    ).rejects.toThrow();
    expect(await readdir(root)).toEqual(['large']);
    expect(f.request).not.toHaveBeenCalled();
  });
  it('binds an absolute target in a second authorized workspace', async () => {
    const life = new AbortController();
    const gate = new PiGate(
      () => ({
        sessionId: 'chat',
        threadId: 'thread',
        generation: 1,
        turnId: 'a',
        mode: 'auto-edit',
        revision: 1,
        capability: 'privileged',
      }),
      life.signal,
      undefined,
      () => 'valid',
    );
    const ops = createPiNativeOperations([root, outside]);
    await gate.call(
      'create',
      'write',
      { path: join(outside, 'second'), content: 'two' },
      life.signal,
      ops,
    );
    expect(await readFile(join(outside, 'second'), 'utf8')).toBe('two');
    expect(await readdir(root)).toEqual([]);
  });
  it.each(['guard', 'supervisor'] as const)(
    'reaps the shell, ordinary child and detached child when the %s takes SIGKILL',
    async (victim) => {
      const f = fixture('yolo');
      const command = [
        'sleep 20 & ordinary=$!',
        'setsid /bin/sleep 20 & detached=$!',
        'printf "%s %s %s %s" "$PPID" "$$" "$ordinary" "$detached" > ids.tmp',
        'mv ids.tmp ids',
        'wait',
      ].join('\n');
      const outcome = f.call('bash', { command, timeout: 4 }).then(
        (value) => value,
        () => undefined,
      );
      const live = async (pid: number) => {
        try {
          const stat = await readFile('/proc/' + pid + '/stat', 'utf8');
          return !['Z', 'X'].includes(stat.slice(stat.lastIndexOf(')') + 2)[0]);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
          throw error;
        }
      };
      const descendants: number[] = [];
      try {
        for (let i = 0; i < 200 && !(await readdir(root)).includes('ids'); i++)
          await delay(10);
        const [supervisor, ...shellAndChildren] = (
          await readFile(join(root, 'ids'), 'utf8')
        )
          .split(' ')
          .map(Number);
        descendants.push(...shellAndChildren);
        const status = await readFile(
          '/proc/' + supervisor + '/status',
          'utf8',
        );
        const guard = Number(/^PPid:\s+(\d+)/m.exec(status)?.[1]);
        expect(guard).toBeGreaterThan(1);
        const args = (
          await readFile('/proc/' + guard + '/cmdline', 'utf8')
        ).split('\0');
        expect(args.slice(0, 4)).toEqual([
          '/usr/bin/python3',
          '-I',
          '-S',
          '-c',
        ]);
        expect(args.slice(-3)).toEqual(['/bin/bash', command, '']);
        const keys = (await readFile('/proc/' + guard + '/environ', 'utf8'))
          .split('\0')
          .filter(Boolean)
          .map((pair) => pair.split('=')[0]);
        expect(keys.sort()).toEqual(['HOME', 'LANG', 'PATH']);
        expect(await Promise.all(descendants.map(live))).toEqual([
          true,
          true,
          true,
        ]);
        const detached = descendants[2];
        let session = 0;
        for (let i = 0; i < 100 && session !== detached; i++) {
          const stat = await readFile('/proc/' + detached + '/stat', 'utf8');
          session = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[3]);
          if (session !== detached) await delay(5);
        }
        expect(session).toBe(detached);
        process.kill(victim === 'guard' ? guard : supervisor, 'SIGKILL');
        const result = await outcome;
        if (victim === 'guard') expect(result).toBeUndefined();
        else expect(result).toMatchObject({ exitCode: 137 });
        expect(await Promise.all(descendants.map(live))).toEqual([
          false,
          false,
          false,
        ]);
      } finally {
        f.life.abort();
        for (const pid of descendants) {
          if (await live(pid)) process.kill(pid, 'SIGKILL');
        }
        await outcome;
      }
    },
  );
});
