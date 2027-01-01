import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertCodexApiExecutableSupported,
  CODEX_API_MIN_SUPPORTED_VERSION,
  CODEX_MIN_SUPPORTED_VERSION,
  CodexExecutableUnavailableError,
  CodexSelectionSnapshot,
  createNodeCodexExecutableProbes,
  initializeAccepted,
  isCodexVersionSupported,
  parseCodexVersion,
  selectCodexExecutable,
  type CodexExecutableProbes,
} from './select-codex-executable';

function probes(installed: readonly string[], versions: Readonly<Record<string, string>>,
  bundled = '/bundle/codex'): CodexExecutableProbes {
  return {
    installedCandidates: jest.fn(async () => installed),
    bundledCandidate: jest.fn(async () => bundled),
    canonicalNativePath: jest.fn(async (candidate) => candidate),
    readVersion: jest.fn(async (candidate) => {
      const version = versions[candidate];
      if (version === undefined) throw new Error('unreadable');
      return version;
    }),
  };
}

describe('Codex executable selection', () => {
  it.each([
    ['codex-cli 0.165.0', '0.165.0'],
    ['  codex v0.166.0-beta.1+build.4\n', '0.166.0'],
    ['codex-cli 1.2.3', '1.2.3'],
    ['codex-cli unknown', undefined],
    ['codex-cli 0.165', undefined],
  ])('parses %s', (output, expected) => {
    expect(parseCodexVersion(output)).toBe(expected);
  });

  it('compares numeric versions and rejects a prerelease at the stable floor', () => {
    expect(CODEX_MIN_SUPPORTED_VERSION).toBe('0.165.0');
    expect(isCodexVersionSupported('0.165.0-beta.1')).toBe(false);
    expect(isCodexVersionSupported('0.166.0-beta.1')).toBe(true);
    expect(isCodexVersionSupported('0.164.99')).toBe(false);
    expect(isCodexVersionSupported('v1.0.0')).toBe(true);
    expect(isCodexVersionSupported('unknown')).toBe(false);
  });

  it('prefers the first supported installed candidate and retains a probed bundle', async () => {
    const probe = probes(['/installed/first', '/installed/second'], {
      '/installed/first': 'codex-cli 0.165.0',
      '/installed/second': 'codex-cli 0.166.0',
      '/bundle/codex': 'codex-cli 0.165.0',
    });
    const result = await selectCodexExecutable(probe);
    expect(result.selected).toMatchObject({ path: '/installed/first', version: '0.165.0', source: 'installed' });
    expect(result.bundledFallback).toMatchObject({ source: 'bundled', version: '0.165.0' });
    expect(probe.readVersion).toHaveBeenCalledWith('/installed/first', 7000);
    expect(probe.readVersion).not.toHaveBeenCalledWith('/installed/second', 7000);
  });

  it('chooses bundle with the supported-minimum reason for an old install', async () => {
    const result = await selectCodexExecutable(probes(['/old'], {
      '/old': 'codex-cli 0.164.0', '/bundle/codex': 'codex-cli 0.165.0',
    }));
    expect(result.selected).toMatchObject({ source: 'bundled', version: '0.165.0' });
    expect(result.selected.reason).toBe('Installed Codex 0.164.0 is below the supported minimum 0.165.0; using bundled Codex 0.165.0.');
  });

  it('chooses bundle when installed is missing or unreadable', async () => {
    const result = await selectCodexExecutable(probes(['/missing'], {
      '/bundle/codex': 'codex-cli 0.165.0',
    }));
    expect(result.selected.reason).toBe('Installed Codex was not found or could not be started; using bundled Codex 0.165.0.');
  });

  it('fails with a safe message when both candidates are unusable', async () => {
    await expect(selectCodexExecutable(probes(['/old'], {
      '/old': 'codex-cli 0.164.0', '/bundle/codex': 'codex-cli 0.164.0',
    }))).rejects.toBeInstanceOf(CodexExecutableUnavailableError);
  });

  it('reprobes on each open and switches only once to the already probed bundle', async () => {
    const versions = { '/installed': 'codex-cli 0.165.0', '/bundle/codex': 'codex-cli 0.165.0' };
    const probe = probes(['/installed'], versions);
    const snapshot = new CodexSelectionSnapshot(probe);
    const first = await snapshot.selectForOpen();
    const fallback = await snapshot.activateFallback(first.selected, 'model/list');
    expect(snapshot.current()).toBe(fallback);
    expect(fallback.reason).toBe('Installed Codex 0.165.0 lacks required method model/list; using bundled Codex 0.165.0.');
    // A repeated call (a reopen that a grant held) gets the fallback that is already active.
    await expect(snapshot.activateFallback(first.selected)).resolves.toBe(fallback);
    expect(snapshot.current()).toBe(fallback);
    const next = await snapshot.selectForOpen();
    expect(probe.readVersion).toHaveBeenCalledTimes(4);
    expect(next.selected.source).toBe('bundled');
    expect(snapshot.current()).toBe(next.selected);
  });

  it('remembers an unsupported installed version and retries an upgraded version', async () => {
    const versions = { '/installed': 'codex-cli 0.166.0', '/bundle/codex': 'codex-cli 0.165.0' };
    const snapshot = new CodexSelectionSnapshot(probes(['/installed'], versions));
    const first = await snapshot.selectForOpen();
    snapshot.markUnsupported(first.selected, 'turn/start');
    expect(snapshot.current()).toMatchObject({ source: 'bundled' });
    const next = await snapshot.selectForOpen();
    expect(next.selected).toMatchObject({
      source: 'bundled',
      reason: 'Installed Codex 0.166.0 lacks required method turn/start; using bundled Codex 0.165.0.',
    });
    versions['/installed'] = 'codex-cli 0.167.0';
    const upgraded = await snapshot.selectForOpen();
    expect(upgraded.selected).toMatchObject({ source: 'installed', version: '0.167.0' });
    expect(snapshot.current()).toBe(upgraded.selected);
  });

  it('keys the unsupported mark by path and reported version, not the base version', async () => {
    const installed = ['/installed/a'];
    const versions: Record<string, string> = {
      '/installed/a': 'codex-cli 0.167.0-alpha.1',
      '/installed/b': 'codex-cli 0.167.0',
      '/bundle/codex': 'codex-cli 0.165.0',
    };
    const snapshot = new CodexSelectionSnapshot(probes(installed, versions));
    const prerelease = await snapshot.selectForOpen();
    expect(prerelease.selected).toMatchObject({ source: 'installed', version: '0.167.0' });
    snapshot.markUnsupported(prerelease.selected, 'turn/start');
    expect((await snapshot.selectForOpen()).selected.source).toBe('bundled');

    // The stable build with the same base version at the same path is probed again.
    versions['/installed/a'] = 'codex-cli 0.167.0';
    const stable = await snapshot.selectForOpen();
    expect(stable.selected).toMatchObject({ source: 'installed', path: '/installed/a' });

    // Another executable that reports the marked version is probed, not skipped.
    snapshot.markUnsupported(stable.selected, 'turn/start');
    installed.splice(0, installed.length, '/installed/b');
    expect((await snapshot.selectForOpen()).selected)
      .toMatchObject({ source: 'installed', path: '/installed/b' });
  });

  it('keeps installed Codex when an unsupported version has no bundle', async () => {
    const probe = probes(['/installed'], { '/installed': 'codex-cli 0.166.0' });
    probe.bundledCandidate = jest.fn(async () => undefined);
    const snapshot = new CodexSelectionSnapshot(probe);
    const first = await snapshot.selectForOpen();
    snapshot.markUnsupported(first.selected, 'turn/start');
    expect((await snapshot.selectForOpen()).selected.source).toBe('installed');
  });

  it('keeps two concurrent lane selections and their fallback budgets independent', async () => {
    let releaseFirst: (() => void) | undefined;
    let firstStarted: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const started = new Promise<void>((resolve) => { firstStarted = resolve; });
    let installedReads = 0;
    const probe: CodexExecutableProbes = {
      ...probes(['/installed'], {
        '/installed': 'codex-cli 0.166.0', '/bundle/codex': 'codex-cli 0.165.0',
      }),
      readVersion: async (path) => {
        if (path === '/installed' && ++installedReads === 1) {
          firstStarted?.();
          await blocked;
        }
        return path === '/installed' ? 'codex-cli 0.166.0' : 'codex-cli 0.165.0';
      },
    };
    const snapshot = new CodexSelectionSnapshot(probe);
    const firstOpen = snapshot.selectForOpen();
    await started;
    const second = await snapshot.selectForOpen();
    releaseFirst?.();
    const first = await firstOpen;
    expect(snapshot.current()).toBe(second.selected);
    expect(first.selected).not.toBe(second.selected);
    await expect(snapshot.activateFallback(first.selected, 'turn/start'))
      .resolves.toMatchObject({ source: 'bundled' });
    await expect(snapshot.activateFallback(second.selected, 'turn/start'))
      .resolves.toMatchObject({ source: 'bundled' });
  });

  it('does not let a concurrent history selection replace an active lane handle', async () => {
    const snapshot = new CodexSelectionSnapshot(probes(['/installed'], {
      '/installed': 'codex-cli 0.166.0', '/bundle/codex': 'codex-cli 0.165.0',
    }));
    const lane = await snapshot.selectForOpen();
    const historyRead = snapshot.selectForOpen();
    const history = await historyRead;
    expect(history.selected).not.toBe(lane.selected);
    await expect(snapshot.activateFallback(lane.selected, 'turn/start'))
      .resolves.toMatchObject({ path: '/bundle/codex' });
    expect(snapshot.current()).toBe(history.selected);
  });

  it('resolves a Windows cmd shim only through a neighboring native exe', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    const dir = await mkdtemp(join(tmpdir(), 'codex-selector-'));
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });
      const shim = join(dir, 'codex.cmd');
      const native = join(dir, 'codex.exe');
      await writeFile(shim, '@echo off\r\n');
      await writeFile(native, 'native');
      const probe = createNodeCodexExecutableProbes(async () => undefined);
      expect(await probe.canonicalNativePath(shim)).toBe(native);
      expect(await probe.canonicalNativePath(join(dir, 'missing.cmd'))).toBeUndefined();
    } finally {
      if (original) Object.defineProperty(process, 'platform', original);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Codex API executable gate', () => {
  const candidate = { source: 'installed', reason: '', version: '0.177.3', path: '/missing' } as const;
  const refusal = ' does not support Codex (API) (requires 0.177.3 or newer with shell isolation guards). Update Codex CLI to use Codex (API).';

  it.each(['0.165.0', '0.177.2', '0.177.3-beta', 'unknown'])('rejects %s without echoing diagnostics', async (version) => {
    expect(CODEX_API_MIN_SUPPORTED_VERSION).toBe('0.177.3');
    const reportedVersion = 'SENTINEL_KEY_9f8a7b ' + version;
    await expect(assertCodexApiExecutableSupported({ ...candidate, reportedVersion }))
      .rejects.toEqual(new Error('Installed Codex ' + (parseCodexVersion(version) ?? 'unknown') + refusal));
  });

  it('fails closed on stat errors', async () => {
    await expect(assertCodexApiExecutableSupported(candidate))
      .rejects.toEqual(new Error('Installed Codex 0.177.3' + refusal));
  });

  it('retries rejected and timed-out probes and retains only successful checks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-retry-'));
    const binary = { ...candidate, path: join(dir, 'fixture') };
    const child = jest.requireActual<{
      execFile(path: string, args: readonly string[], options: { env: NodeJS.ProcessEnv },
        done: (error: Error | null, stdout: string, stderr: string) => void): object;
    }>('node:child_process');
    const exec = jest.spyOn(child, 'execFile')
      .mockImplementationOnce(() => { throw new Error('temporary spawn failure'); })
      .mockImplementationOnce((_path, _args, _options, done) => {
        done(new Error('timeout'), '', '');
        return {};
      })
      .mockImplementation((_path, _args, _options, done) => {
        done(null, JSON.stringify({ id: 1, result: { userAgent: 'fixture' } }), '');
        return {};
      });
    const required = { SYSTEMROOT: dir, WINDIR: dir, TMP: dir, TEMP: dir, TMPDIR: dir };
    const env = jest.replaceProperty(process, 'env', {
      ...required, PTAH_CODEX_API_KEY: 'fake', OTHER_SECRET: 'fake', CODEX_HOME: dir,
    });
    try {
      await writeFile(binary.path, '');
      const check = () => assertCodexApiExecutableSupported(binary);
      await expect(check()).rejects.toThrow(refusal);
      await expect(check()).rejects.toThrow(refusal);
      await check();
      await check();
      expect(exec).toHaveBeenCalledTimes(3);
      for (const [, , options] of exec.mock.calls) {
        expect(options.env).toMatchObject(required);
        expect(options.env).not.toHaveProperty('PTAH_CODEX_API_KEY');
        expect(options.env).not.toHaveProperty('OTHER_SECRET');
        expect(options.env.CODEX_HOME).not.toBe(dir);
        expect(options.env.HOME).toBe(options.env.CODEX_HOME);
      }
    } finally {
      env.restore();
      exec.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  (process.platform === 'win32' ? it.skip : it)('probes primary and fallback in isolated homes and invalidates by mtime', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-guards-'));
    try {
      const primary = { ...candidate, path: join(dir, 'primary') };
      const fallback = { ...candidate, path: join(dir, 'fallback'), source: 'bundled' as const };
      const script = [
        '#!' + process.execPath,
        "const fs = require('node:fs');",
        "fs.appendFileSync(__filename + '.calls', process.env.CODEX_HOME + '\\n');",
        "if (process.env.CODEX_HOME !== process.cwd() || process.env.HOME !== process.cwd()) process.exit(2);",
        "if (Object.keys(process.env).some(k => /KEY|TOKEN|SECRET/.test(k))) process.exit(3);",
        "if (process.argv.slice(2).join(' ') !== 'app-server -c shell_environment_policy.ignore_default_excludes=false -c features.shell_snapshot=false') process.exit(4);",
        "process.stdin.once('data', data => {",
        "  if (JSON.parse(data).method !== 'initialize') process.exit(5);",
        "  if (__filename.endsWith('fallback')) console.error('config rejected SENTINEL_KEY_9f8a7b');",
        "  console.log(JSON.stringify({id:1,result:{userAgent:'fixture'}}));",
        "});",
      ].join('\n');
      for (const { path } of [primary, fallback]) await writeFile(path, script, { mode: 0o700 });
      await Promise.all([assertCodexApiExecutableSupported(primary), assertCodexApiExecutableSupported(primary)]);
      await expect(assertCodexApiExecutableSupported(primary, fallback))
        .rejects.toEqual(new Error('Installed Codex 0.177.3' + refusal));
      await expect(assertCodexApiExecutableSupported(primary, { ...fallback, version: '0.177.2' }))
        .rejects.toEqual(new Error('Installed Codex 0.177.2' + refusal));
      await utimes(primary.path, 1, 1);
      await assertCodexApiExecutableSupported(primary);
      const homes = async (path: string) => (await readFile(path + '.calls', 'utf8')).trim().split('\n');
      expect(await homes(primary.path)).toHaveLength(2);
      expect(await homes(fallback.path)).toHaveLength(1);
      for (const home of await homes(primary.path)) {
        await expect(readFile(home)).rejects.toMatchObject({ code: 'ENOENT' });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Codex API guard probe reply', () => {
  const reply = '{"id":1,"result":{"userAgent":"ptah_guard_probe/0.177.3","codexHome":"/tmp/x"}}';

  it('accepts the initialize reply when Codex writes notifications after it', () => {
    const stdout = [
      reply,
      '{"method":"configWarning","params":{"summary":"bubblewrap missing","details":null}}',
      '{"method":"remoteControl/status/changed","params":{"status":"off"}}',
      '',
    ].join('\n');
    expect(initializeAccepted(stdout)).toBe(true);
  });

  it('rejects an error reply, a missing reply and malformed output', () => {
    expect(initializeAccepted('{"id":1,"error":{"message":"config rejected"}}\n')).toBe(false);
    expect(initializeAccepted('{"method":"configWarning","params":{}}\n')).toBe(false);
    expect(initializeAccepted('not json\n' + reply)).toBe(false);
    expect(initializeAccepted('')).toBe(false);
  });
});
