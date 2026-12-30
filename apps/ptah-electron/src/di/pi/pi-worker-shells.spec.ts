import { execFile, spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { BashOperations } from '@earendil-works/pi-coding-agent';
import {
  assertSignalablePid,
  parsePidText,
  signalPid,
  signalProcessGroup,
} from '../safe-pid';
import { waitForPidFile as waitForSharedPidFile } from './pi-test-pids';
import {
  ownedBashOperations,
  guardedKill,
  stopWorkerShells,
  stopWorkerShellsAsync,
  WorkerShellSurvivorError,
} from './pi-worker-shells';

const run = promisify(execFile);

function detachedLocalBash(): BashOperations {
  return {
    exec(command, cwd, options) {
      return new Promise((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(new Error('aborted'));
          return;
        }
        const child = spawn('/bin/sh', ['-c', command], {
          cwd,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        child.stdout?.on('data', (chunk: Buffer) => {
          options.onData(chunk);
        });
        child.stderr?.on('data', (chunk: Buffer) => {
          options.onData(chunk);
        });
        const onAbort = () => {
          if (child.pid) {
            try {
              signalProcessGroup(child.pid, 'SIGKILL');
            } catch {
              // degradation-audit: cleanup — test child already exited.
            }
          }
        };
        options.signal?.addEventListener('abort', onAbort, { once: true });
        child.once('error', (error) => {
          options.signal?.removeEventListener('abort', onAbort);
          reject(error);
        });
        child.once('close', (code) => {
          options.signal?.removeEventListener('abort', onAbort);
          if (options.signal?.aborted) {
            resolve({ exitCode: 130 });
            return;
          }
          resolve({ exitCode: code ?? 0 });
        });
      });
    },
  };
}

const isAlive = (pid: number) => {
  // A probe with pid 0 would succeed and hide a bad pid.
  assertSignalablePid(pid);
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitForPidFile = (file: string) =>
  waitForSharedPidFile(file, { attempts: 250, intervalMs: 20 });

async function waitUntilExited(pid: number): Promise<boolean> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return !isAlive(pid);
}

(process.platform === 'win32' ? it.skip : it)(
  'keeps the FIFO reader out of the user command children',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-reader-spec-'));
    const owner = 'reader-regression';
    try {
      const operations = ownedBashOperations(
        {
          async exec(command, cwd) {
            const { stdout } = await run('/bin/sh', ['-c', command], {
              cwd,
              timeout: 3000,
              windowsHide: true,
            });
            return { exitCode: 0, output: stdout };
          },
        },
        owner,
        root,
      );
      // Inspect from inside the exec'd command. A reader parented here would
      // make waitpid(-1) wait for the release that only follows this return.
      const script = `
        const { execFileSync } = require('node:child_process');
        const table = execFileSync('/bin/ps', ['-Aww', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', windowsHide: true });
        const reader = table.split('\\n').find(line => line.includes('ptah-pi/${owner}/') && /IFS= read/.test(line) && !line.includes('const table'));
        if (!reader) throw Error('missing reader');
        if (Number(reader.trim().split(/\\s+/)[1]) === process.pid) throw Error('reader is a child');
        console.log('reader independent');
      `;
      const command = `exec '${process.execPath.replaceAll("'", "'\\''")}' -e '${script.replaceAll("'", "'\\''")}'`;
      await expect(
        operations.exec(command, root, { onData: () => undefined }),
      ).resolves.toMatchObject({ exitCode: 0, output: 'reader independent\n' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

(process.platform === 'linux' ? it : it.skip)(
  'isolates per-call aborts from earlier completed background jobs and kills all chat jobs on detached group/session cleanup',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-owner-isolation-'));
    const ledgerPath = join(root, 'shells.ledger');
    const owner = 'owner-' + process.pid + '-' + Date.now();
    let job1Pid: number | undefined;
    let job2Pid: number | undefined;
    try {
      const operations = ownedBashOperations(
        detachedLocalBash(),
        owner,
        root,
        ledgerPath,
      );

      const pid1File = join(root, 'job1.pid');
      const pid2File = join(root, 'job2.pid');
      const sleepJs = join(root, 'sleep.js');
      const detachedJs = join(root, 'detached.js');
      writeFileSync(
        sleepJs,
        `const fs = require('node:fs');
fs.writeFileSync(process.argv[2], String(process.pid));
setTimeout(() => {}, 30000);
`,
      );
      writeFileSync(
        detachedJs,
        `require('node:child_process').spawn(process.execPath, [${JSON.stringify(sleepJs)}, ${JSON.stringify(pid2File)}], {
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
}).unref();
setTimeout(() => {}, 30000);
`,
      );
      const quote = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
      const node = quote(process.execPath);

      // Call 1: completes and leaves a background job alive in the detached shell's group/session
      await operations.exec(
        `(${node} ${quote(sleepJs)} ${quote(pid1File)} </dev/null >/dev/null 2>&1 &)`,
        root,
        { onData: () => undefined },
      );
      job1Pid = await waitForPidFile(pid1File);
      expect(isAlive(job1Pid)).toBe(true);
      expect(existsSync(ledgerPath)).toBe(true);

      // Call 2: starts a detached child while parent stays alive and is aborted
      const call2Abort = new AbortController();
      const call2Promise = operations.exec(
        `${node} ${quote(detachedJs)}`,
        root,
        { onData: () => undefined, signal: call2Abort.signal },
      );
      job2Pid = await waitForPidFile(pid2File);
      expect(isAlive(job2Pid)).toBe(true);
      call2Abort.abort();
      await call2Promise;

      // Call 2's detached child was stopped, while Call 1's background job remains alive
      expect(await waitUntilExited(job2Pid)).toBe(true);
      job2Pid = undefined;
      expect(isAlive(job1Pid)).toBe(true);

      // Chat close / worker crash cleanup kills all processes in recorded detached groups/sessions
      await stopWorkerShellsAsync(owner, { ledgerPath, graceMs: 100 });
      expect(await waitUntilExited(job1Pid)).toBe(true);
      job1Pid = undefined;
    } finally {
      for (const pid of [job1Pid, job2Pid]) {
        if (pid !== undefined) {
          try {
            signalPid(pid, 'SIGKILL');
          } catch {
            // degradation-audit: cleanup — test process already exited.
          }
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
);

(process.platform === 'linux' ? it : it.skip)(
  'sends SIGTERM with grace before SIGKILL on async cleanup and leaves setsid daemons with lost parents untouched',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-grace-setsid-'));
    const ledgerPath = join(root, 'shells.ledger');
    const owner = 'grace-' + process.pid + '-' + Date.now();
    let termJobPid: number | undefined;
    let stubbornJobPid: number | undefined;
    let setsidDaemonPid: number | undefined;
    try {
      const operations = ownedBashOperations(
        detachedLocalBash(),
        owner,
        root,
        ledgerPath,
      );
      const termFile = join(root, 'term.seen');
      const termPidFile = join(root, 'term.pid');
      const stubbornPidFile = join(root, 'stubborn.pid');
      const daemonPidFile = join(root, 'daemon.pid');
      const termJs = join(root, 'term.js');
      const stubbornJs = join(root, 'stubborn.js');
      const daemonJs = join(root, 'daemon.js');
      const launcherJs = join(root, 'launcher.js');

      writeFileSync(
        termJs,
        `const fs = require('node:fs');
process.on('SIGTERM', () => {
  fs.writeFileSync(${JSON.stringify(termFile)}, 'sigterm');
  process.exit(0);
});
fs.writeFileSync(${JSON.stringify(termPidFile)}, String(process.pid));
setTimeout(() => {}, 30000);
`,
      );
      writeFileSync(
        stubbornJs,
        `const fs = require('node:fs');
process.on('SIGTERM', () => {});
fs.writeFileSync(${JSON.stringify(stubbornPidFile)}, String(process.pid));
setTimeout(() => {}, 30000);
`,
      );
      writeFileSync(
        daemonJs,
        `const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(daemonPidFile)}, String(process.pid));
setTimeout(() => {}, 30000);
`,
      );
      writeFileSync(
        launcherJs,
        `require('node:child_process').spawn(process.execPath, [${JSON.stringify(daemonJs)}], {
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
}).unref();
`,
      );
      const q = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
      const node = q(process.execPath);

      await operations.exec(
        `(${node} ${q(termJs)} </dev/null >/dev/null 2>&1 &); (${node} ${q(stubbornJs)} </dev/null >/dev/null 2>&1 &)`,
        root,
        { onData: () => undefined },
      );
      await operations.exec(`${node} ${q(launcherJs)}`, root, {
        onData: () => undefined,
      });

      termJobPid = await waitForPidFile(termPidFile);
      stubbornJobPid = await waitForPidFile(stubbornPidFile);
      setsidDaemonPid = await waitForPidFile(daemonPidFile);

      expect(isAlive(termJobPid)).toBe(true);
      expect(isAlive(stubbornJobPid)).toBe(true);
      expect(isAlive(setsidDaemonPid)).toBe(true);

      const warnings: string[] = [];
      await stopWorkerShellsAsync(owner, {
        ledgerPath,
        graceMs: 250,
        warn: (message) => warnings.push(message),
      });

      expect(await waitUntilExited(termJobPid)).toBe(true);
      expect(await waitUntilExited(stubbornJobPid)).toBe(true);
      expect(existsSync(termFile)).toBe(true);
      termJobPid = undefined;
      stubbornJobPid = undefined;

      // setsid daemon with lost parent link was NOT signalled, and its pid and count only were warned
      expect(isAlive(setsidDaemonPid)).toBe(true);
      expect(warnings).toEqual([
        `PI_SHELL_DETACHED_TAGGED_SURVIVED count=1 pids=${setsidDaemonPid}`,
      ]);
      expect(warnings[0]).not.toContain('daemon.js');
      expect(warnings[0]).not.toContain('PTAH_PI_OWNER');
      expect(warnings[0]).not.toContain(owner);
    } finally {
      for (const pid of [termJobPid, stubbornJobPid, setsidDaemonPid]) {
        if (pid !== undefined) {
          try {
            signalPid(pid, 'SIGKILL');
          } catch {
            // degradation-audit: cleanup — test process already exited.
          }
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
);

(process.platform === 'linux' ? it : it.skip)(
  'verifies cmd-only evidence against procfs starttime on Linux so SIGKILL follows SIGTERM grace',
  async () => {
    const owner = 'cmd-start-' + process.pid + '-' + Date.now();
    // Spawn detached /bin/sh with cmd marker only (no PTAH_PI_OWNER env) and trapped SIGTERM
    const child = spawn(
      '/bin/sh',
      [
        '-c',
        `: ptah-pi/${owner}/call-1; trap '' TERM; while :; do sleep 1; done`,
      ],
      {
        detached: true,
        stdio: 'ignore',
        env: { PATH: '/usr/bin:/bin' },
        windowsHide: true,
      },
    );
    child.unref();
    const pid = child.pid;
    if (!pid) throw new Error('Expected spawned child pid');
    try {
      await stopWorkerShellsAsync(owner, { graceMs: 60 });
      expect(await waitUntilExited(pid)).toBe(true);
    } finally {
      if (isAlive(pid)) {
        try {
          signalProcessGroup(pid, 'SIGKILL');
        } catch {
          // degradation-audit: cleanup — test process already exited.
        }
      }
    }
  },
);

describe('guardedKill', () => {
  let kill: jest.SpyInstance;
  beforeEach(() => {
    kill = jest.spyOn(process, 'kill').mockImplementation(() => true);
  });
  afterEach(() => {
    kill.mockRestore();
  });

  it.each([
    0,
    -0,
    1,
    -1,
    -2.5,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    process.pid,
    -process.pid,
  ])('refuses target %s before it reaches process.kill', (target) => {
    expect(() => guardedKill(target, 0)).toThrow('Refusing to signal pid');
    expect(() => guardedKill(target, 'SIGKILL')).toThrow(
      'Refusing to signal pid',
    );
    expect(kill).not.toHaveBeenCalled();
  });

  it('signals a pid and a process group', () => {
    guardedKill(4242, 'SIGSTOP');
    guardedKill(-4242, 'SIGKILL');
    expect(kill.mock.calls).toEqual([
      [4242, 'SIGSTOP'],
      [-4242, 'SIGKILL'],
    ]);
  });
});

describe('stopWorkerShells injected safety and platform fixtures', () => {
  it.each([0, 1])(
    'never signals a process group %s that ps reports for a worker child',
    (group) => {
      const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
      stopWorkerShells(150, {
        platform: 'linux',
        hostPid: 100,
        listProcesses: () =>
          [
            '    1     0     1     1 /sbin/init',
            '  100     1   100   100 /usr/bin/electron',
            '  150   100   150   150 /usr/bin/worker',
            `  300   150 ${group}     ${group} /bin/sleep 300`,
          ].join('\n'),
        readProcStartTime: () => '42',
        readProcEnviron: () => '',
        kill: (target, signal) => {
          signals.push({ target, signal });
        },
      });
      expect(signals.length).toBeGreaterThan(0);
      for (const { target } of signals) {
        expect(target).toBeGreaterThan(1);
      }
    },
  );

  it('guards PID reuse on Linux by resuming instead of killing when starttime mismatches', () => {
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    let statCalls = 0;
    stopWorkerShells('owner-linux', {
      platform: 'linux',
      hostPid: 100,
      recordedGroups: new Set([200]),
      recordedSessions: new Set(['200']),
      listProcesses: () =>
        [
          '    1     0     1     1 /sbin/init',
          '   50     1    50    50 /usr/bin/parent',
          '  100    50   100   100 /usr/bin/electron',
          '  200     1   200   200 /bin/sleep 300',
          '  300     1   300   300 /bin/unrelated',
        ].join('\n'),
      readProcStartTime: (pid) => {
        if (pid !== 200) return '1000';
        statCalls++;
        // First 2 reads during discovery see '555'; verification read after SIGSTOP sees reused '999'
        return statCalls <= 2 ? '555' : '999';
      },
      readProcEnviron: (pid) =>
        pid === 200 ? 'PTAH_PI_OWNER=owner-linux/call-1\0' : '',
      kill: (target, signal) => {
        signals.push({ target, signal });
      },
    });
    expect(signals).toEqual([
      { target: -200, signal: 'SIGSTOP' },
      { target: -200, signal: 'SIGCONT' },
    ]);
  });

  it('never selects a process by PTAH_PI_OWNER env tag alone without recorded shell group/session or parent/cmd link', () => {
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    stopWorkerShells('owner-conservative', {
      platform: 'linux',
      hostPid: 100,
      recordedGroups: new Set([200]),
      recordedSessions: new Set(['200']),
      listProcesses: () =>
        [
          '    1     0     1     1 /sbin/init',
          '  100     1   100   100 /usr/bin/electron',
          // Separate sessions with lost parent links (tmux, ssh-agent, code ., xdg-open, daemon)
          '  401     1   401   401 tmux new-session -d',
          '  402     1   402   402 ssh-agent',
          '  403     1   403   403 /usr/share/code/code .',
          // Process inside the chat's recorded group/session
          '  205     1   200   200 /bin/sleep 300',
        ].join('\n'),
      readProcStartTime: () => '42',
      readProcEnviron: (pid) =>
        pid >= 200 ? 'PTAH_PI_OWNER=owner-conservative/call-1\0' : '',
      kill: (target, signal) => {
        signals.push({ target, signal });
      },
    });
    expect(signals).toEqual([
      { target: -200, signal: 'SIGSTOP' },
      { target: -200, signal: 'SIGKILL' },
    ]);
  });

  it('terminates the stop loop cleanly when SIGSTOP gets ESRCH without spinning', () => {
    let listCalls = 0;
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    stopWorkerShells('owner-esrch', {
      platform: 'linux',
      hostPid: 100,
      recordedGroups: new Set([200]),
      listProcesses: () => {
        listCalls++;
        if (listCalls > 5) throw new Error('stop loop spun excessively');
        return [
          '    1     0     1     1 /sbin/init',
          '  100     1   100   100 /usr/bin/electron',
          '  200     1   200   200 /bin/sleep 300',
        ].join('\n');
      },
      readProcStartTime: () => '42',
      readProcEnviron: (pid) =>
        pid === 200 ? 'PTAH_PI_OWNER=owner-esrch/call-1\0' : '',
      kill: (target, signal) => {
        signals.push({ target, signal });
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      },
    });
    expect(listCalls).toBe(2);
    expect(signals).toEqual([{ target: -200, signal: 'SIGSTOP' }]);
  });

  it('never leaves a SIGSTOPped group without KILL or CONT when env members exit before verification', () => {
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    let readCount = 0;
    stopWorkerShells('owner-gone', {
      platform: 'linux',
      hostPid: 100,
      recordedGroups: new Set([200]),
      listProcesses: () =>
        [
          '    1     0     1     1 /sbin/init',
          '  100     1   100   100 /usr/bin/electron',
          '  200     1   200   200 /bin/sleep 300',
        ].join('\n'),
      readProcStartTime: () => {
        readCount++;
        return readCount <= 2 ? '42' : undefined;
      },
      readProcEnviron: () =>
        readCount <= 2 ? 'PTAH_PI_OWNER=owner-gone/call-1\0' : undefined,
      kill: (target, signal) => {
        signals.push({ target, signal });
      },
    });
    expect(signals).toEqual([
      { target: -200, signal: 'SIGSTOP' },
      { target: -200, signal: 'SIGCONT' },
    ]);
  });

  it('does not let a zombie env member outvote live cmd/tree members in the same group', () => {
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    let verifyPhase = false;
    stopWorkerShells('owner-zombie', {
      platform: 'linux',
      hostPid: 100,
      recordedGroups: new Set([200]),
      listProcesses: () =>
        [
          '    1     0     1     1 /sbin/init',
          '  100     1   100   100 /usr/bin/electron',
          // 200 is env-tagged and turns zombie before verification; 201 is a live tree child in group 200
          '  200     1   200   200 /bin/sh',
          '  201   200   200   200 /bin/sleep 300',
        ].join('\n'),
      readProcStartTime: (pid) =>
        pid === 200 || pid === 201 ? '42' : undefined,
      readProcState: (pid) => (verifyPhase && pid === 200 ? 'Z' : 'S'),
      readProcEnviron: (pid) =>
        pid === 200 && !verifyPhase
          ? 'PTAH_PI_OWNER=owner-zombie/call-1\0'
          : '',
      kill: (target, signal) => {
        if (signal === 'SIGSTOP') verifyPhase = true;
        signals.push({ target, signal });
      },
    });
    expect(signals).toEqual([
      { target: -200, signal: 'SIGSTOP' },
      { target: -200, signal: 'SIGKILL' },
    ]);
  });

  it('never signals host, ancestors, or host process group even when sharing group or carrying tag', () => {
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    stopWorkerShells('owner-safe', {
      platform: 'linux',
      hostPid: 100,
      listProcesses: () =>
        [
          '    1     0     1     1 /sbin/init',
          '   50     1    50    50 /usr/bin/parent',
          '  100    50   100   100 /usr/bin/electron',
          // 202 is cmd-tagged inside protected group 100 with child 201 also in group 100
          '  202     1   100   100 /bin/sh -c : ptah-pi/owner-safe/call-1; sleep 30',
          '  201   202   100   100 /bin/shared-group-child',
        ].join('\n'),
      readProcStartTime: () => '42',
      readProcEnviron: (pid) =>
        pid === 50 || pid === 100 || pid === 201
          ? 'PTAH_PI_OWNER=owner-safe/call-1\0'
          : '',
      kill: (target, signal) => {
        signals.push({ target, signal });
      },
    });
    // Must only target 202 and 201 individually, never -100, -50, 100, 50, or 1
    expect(signals).toEqual([
      { target: 202, signal: 'SIGSTOP' },
      { target: 201, signal: 'SIGSTOP' },
      { target: 202, signal: 'SIGKILL' },
      { target: 201, signal: 'SIGKILL' },
    ]);
  });

  it('ends a macOS ps sess=0 orphan grandchild in a recorded shell group and verifies before kill', () => {
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    const listedFlags: Array<{
      platform: NodeJS.Platform;
      includeEnv: boolean;
    }> = [];
    const verifiedPids: number[] = [];
    stopWorkerShells('mac-owner', {
      platform: 'darwin',
      hostPid: 100,
      recordedGroups: new Set([505]),
      listProcesses: (platform, includeEnv) => {
        listedFlags.push({ platform, includeEnv });
        return [
          '    1     0     1 0 Wed Dec 23 13:07:42 2026 /sbin/launchd',
          '   50     1    50 0 Wed Dec 23 13:07:42 2026 /Applications/Ptah.app',
          '  100    50   100 0 Wed Dec 23 13:07:42 2026 /Applications/Ptah.app/Helper',
          '  505     1   505 0 Wed Dec 23 13:10:00 2026 /usr/bin/node orphan.js HOME=/Users/dev PTAH_PI_OWNER=mac-owner/call-1',
          '  606     1   606 0 Wed Dec 23 13:10:01 2026 /usr/bin/node other.js PTAH_PI_OWNER=other-chat/call-1',
        ].join('\n');
      },
      verifyMacProcesses: (pids) => {
        verifiedPids.push(...pids);
        return new Map([
          [
            505,
            {
              startTime: 'Wed Dec 23 13:10:00 2026',
              args: '/usr/bin/node orphan.js HOME=/Users/dev PTAH_PI_OWNER=mac-owner/call-1',
            },
          ],
        ]);
      },
      kill: (target, signal) => {
        signals.push({ target, signal });
      },
    });
    expect(
      listedFlags.every((c) => c.platform === 'darwin' && c.includeEnv),
    ).toBe(true);
    expect(verifiedPids).toEqual([505]);
    expect(signals).toEqual([
      { target: -505, signal: 'SIGSTOP' },
      { target: -505, signal: 'SIGKILL' },
    ]);
  });

  it('guards PID reuse on macOS by resuming if lstart or PTAH_PI_OWNER no longer matches', () => {
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    stopWorkerShells('mac-owner', {
      platform: 'darwin',
      hostPid: 100,
      recordedGroups: new Set([505]),
      listProcesses: () =>
        [
          '    1     0     1 0 Wed Dec 23 13:07:42 2026 /sbin/launchd',
          '  100     1   100 0 Wed Dec 23 13:07:42 2026 /Applications/Ptah.app',
          '  505     1   505 0 Wed Dec 23 13:10:00 2026 /usr/bin/node orphan.js PTAH_PI_OWNER=mac-owner/call-1',
        ].join('\n'),
      verifyMacProcesses: () =>
        new Map([
          [
            505,
            {
              startTime: 'Wed Dec 23 13:10:05 2026',
              args: '/usr/bin/unrelated',
            },
          ],
        ]),
      kill: (target, signal) => {
        signals.push({ target, signal });
      },
    });
    expect(signals).toEqual([
      { target: -505, signal: 'SIGSTOP' },
      { target: -505, signal: 'SIGCONT' },
    ]);
  });

  it('logs macOS ps re-check failures and ps -AEww fallback/timeout without failing silently', () => {
    const warnings: string[] = [];
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    stopWorkerShells('mac-owner', {
      platform: 'darwin',
      hostPid: 100,
      recordedGroups: new Set([505]),
      listProcesses: () =>
        [
          '    1     0     1 0 Wed Dec 23 13:07:42 2026 /sbin/launchd',
          '  100     1   100 0 Wed Dec 23 13:07:42 2026 /Applications/Ptah.app',
          '  505     1   505 0 Wed Dec 23 13:10:00 2026 /usr/bin/node orphan.js PTAH_PI_OWNER=mac-owner/call-1',
        ].join('\n'),
      verifyMacProcesses: () => {
        throw new Error('ps failed');
      },
      warn: (message) => {
        warnings.push(message);
      },
      kill: (target, signal) => {
        signals.push({ target, signal });
      },
    });
    expect(warnings).toContain('PI_SHELL_MAC_RECHECK_FAILED Error');
    expect(signals).toEqual([
      { target: -505, signal: 'SIGSTOP' },
      { target: -505, signal: 'SIGCONT' },
    ]);

    const cp =
      jest.requireActual<typeof import('node:child_process')>(
        'node:child_process',
      );
    const execSpy = jest.spyOn(cp, 'execFileSync');
    const warnSpy = jest.fn();
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    try {
      // Simulate ps -AEww maxBuffer overflow with secret in stdout/message falling back to -Aww
      execSpy
        .mockImplementationOnce(() => {
          throw Object.assign(
            new Error('maxBuffer EXAMPLE_VALUE=do-not-log-msg'),
            {
              code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
              stdout: 'EXAMPLE_VALUE=do-not-log-stdout\n',
              stderr: 'EXAMPLE_VALUE=do-not-log-stderr\n',
            },
          );
        })
        .mockImplementationOnce(
          () => '    1     0     1 0 Wed Dec 23 13:07:42 2026 /sbin/launchd\n',
        );
      stopWorkerShells('mac-owner', {
        platform: 'darwin',
        hostPid: 100,
        warn: warnSpy,
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        'PI_SHELL_PS_ENV_FALLBACK ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      );
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('do-not-log');

      // Simulate ps timeout with secret in stdout/stderr via default console.warn
      warnSpy.mockClear();
      execSpy.mockImplementationOnce(() => {
        throw Object.assign(
          new Error('timed out EXAMPLE_VALUE=do-not-log-timeout-msg'),
          {
            code: 'ETIMEDOUT',
            killed: true,
            signal: 'SIGKILL',
            stdout: 'EXAMPLE_VALUE=do-not-log-timeout-stdout\n',
            stderr: 'EXAMPLE_VALUE=do-not-log-timeout-stderr\n',
          },
        );
      });
      expect(() =>
        stopWorkerShells('mac-owner', {
          platform: 'darwin',
          hostPid: 100,
        }),
      ).toThrow('timed out');
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        'PI_SHELL_PS_TIMED_OUT ETIMEDOUT',
      );
      expect(JSON.stringify(consoleWarnSpy.mock.calls)).not.toContain(
        'do-not-log',
      );
    } finally {
      consoleWarnSpy.mockRestore();
      execSpy.mockRestore();
    }
  });

  it('warns with pid and count only (no command line or env) when unlinked session-detached tagged processes remain at close', async () => {
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    const warnings: Array<{ message: string; extra: unknown[] }> = [];
    await stopWorkerShellsAsync('owner-warn-detached', {
      platform: 'linux',
      hostPid: 100,
      recordedGroups: new Set([200]),
      recordedSessions: new Set(['200']),
      listProcesses: () =>
        [
          '    1     0     1     1 /sbin/init',
          '  100     1   100   100 /usr/bin/electron',
          '  401     1   401   401 /usr/bin/secret-cmd --token=abc',
          '  402     1   402   402 tmux new-session -d',
          // Zombie env-tagged process should not be reported
          '  403     1   403   403 [node] <defunct>',
        ].join('\n'),
      readProcStartTime: () => '42',
      readProcState: (pid) => (pid === 403 ? 'Z' : 'S'),
      readProcEnviron: (pid) =>
        pid >= 401
          ? 'PTAH_PI_OWNER=owner-warn-detached/call-1\0SECRET_TOKEN=topsecret\0'
          : '',
      warn: (message, ...extra) => {
        warnings.push({ message, extra });
      },
      kill: (target, signal) => {
        signals.push({ target, signal });
      },
    });
    expect(signals).toEqual([]);
    expect(warnings).toEqual([
      {
        message: 'PI_SHELL_DETACHED_TAGGED_SURVIVED count=2 pids=401,402',
        extra: [],
      },
    ]);
    expect(warnings[0]?.message).not.toContain('secret-cmd');
    expect(warnings[0]?.message).not.toContain('tmux');
    expect(warnings[0]?.message).not.toContain('PTAH_PI_OWNER');
    expect(warnings[0]?.message).not.toContain('SECRET_TOKEN');
  });

  (process.platform === 'linux' ? it : it.skip)(
    'sweeps a child forked during SIGTERM grace even when the earlier parent exits before grace ends',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'pi-grace-fork-'));
      const ledgerPath = join(root, 'shells.ledger');
      const owner = 'grace-fork-' + process.pid + '-' + Date.now();
      let lateChildPid: number | undefined;
      try {
        const operations = ownedBashOperations(
          detachedLocalBash(),
          owner,
          root,
          ledgerPath,
        );
        const readyFile = join(root, 'parent.ready');
        const latePidFile = join(root, 'late.pid');
        const lateJs = join(root, 'late.js');
        const parentJs = join(root, 'parent.js');
        writeFileSync(
          lateJs,
          `require('node:fs').writeFileSync(${JSON.stringify(latePidFile)}, String(process.pid));
setTimeout(() => {}, 30000);
`,
        );
        writeFileSync(
          parentJs,
          `const fs = require('node:fs');
const { spawn } = require('node:child_process');
process.on('SIGTERM', () => {
  const c = spawn(process.execPath, [${JSON.stringify(lateJs)}], {
    stdio: 'ignore',
    windowsHide: true,
  });
  c.unref();
  const limit = Date.now() + 2000;
  while (!fs.existsSync(${JSON.stringify(latePidFile)}) && Date.now() < limit) {}
  process.exit(0);
});
fs.writeFileSync(${JSON.stringify(readyFile)}, String(process.pid));
setTimeout(() => {}, 30000);
`,
        );
        const q = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
        await operations.exec(
          `(${q(process.execPath)} ${q(parentJs)} </dev/null >/dev/null 2>&1 &)`,
          root,
          { onData: () => undefined },
        );
        await waitForPidFile(readyFile);
        await stopWorkerShellsAsync(owner, { ledgerPath, graceMs: 300 });
        lateChildPid = existsSync(latePidFile)
          ? parsePidText(readFileSync(latePidFile, 'utf8'))
          : undefined;
        if (lateChildPid !== undefined) {
          expect(await waitUntilExited(lateChildPid)).toBe(true);
          lateChildPid = undefined;
        } else {
          throw new Error('Expected parent to spawn late child on SIGTERM');
        }
      } finally {
        if (lateChildPid !== undefined) {
          try {
            signalPid(lateChildPid, 'SIGKILL');
          } catch {
            // degradation-audit: cleanup — test child already exited.
          }
        }
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('keeps the survivor error when the follow-up scan throws', async () => {
    let terminated = false;
    let failedScans = 0;
    const eperm = Object.assign(new Error('operation not permitted'), {
      code: 'EPERM',
    });
    await expect(
      stopWorkerShellsAsync('owner-scan', {
        platform: 'linux',
        hostPid: 100,
        graceMs: 1,
        recordedGroups: new Set([200, 300]),
        listProcesses: () => {
          if (terminated) {
            failedScans++;
            throw new Error('scan failed');
          }
          return [
            '    1     0     1     1 /sbin/init',
            '  100     1   100   100 /usr/bin/electron',
            '  200     1   200   200 /bin/sleep 30',
            '  300     1   300   300 /bin/sh',
          ].join('\n');
        },
        readProcStartTime: () => '42',
        readProcState: () => 'S',
        readProcEnviron: (pid) =>
          pid === 200 || pid === 300 ? 'PTAH_PI_OWNER=owner-scan/call-1\0' : '',
        kill: (target, signal) => {
          if (target === -200 && signal === 'SIGTERM') throw eperm;
          if (target === -300 && signal === 'SIGTERM') terminated = true;
        },
      }),
    ).rejects.toBeInstanceOf(WorkerShellSurvivorError);
    expect(failedScans).toBe(1);
  });

  it('kills follow-up children and keeps the first error when the initial pass hits EPERM', async () => {
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    let scanCount = 0;
    const eperm = Object.assign(new Error('operation not permitted'), {
      code: 'EPERM',
    });
    await expect(
      stopWorkerShellsAsync('owner-eperm', {
        platform: 'linux',
        hostPid: 100,
        graceMs: 50,
        recordedGroups: new Set([200, 300, 301]),
        listProcesses: () => {
          scanCount++;
          if (scanCount === 1) {
            return [
              '    1     0     1     1 /sbin/init',
              '  100     1   100   100 /usr/bin/electron',
              '  200     1   200   200 /bin/sleep 30',
              '  300     1   300   300 /bin/sh',
            ].join('\n');
          }
          return [
            '    1     0     1     1 /sbin/init',
            '  100     1   100   100 /usr/bin/electron',
            '  301     1   301   301 /bin/sleep 30',
          ].join('\n');
        },
        readProcStartTime: (pid) => (pid >= 200 ? '42' : undefined),
        readProcState: () => 'S',
        readProcEnviron: (pid) => {
          if (pid === 200) return 'PTAH_PI_OWNER=owner-eperm/call-1\0';
          if (pid === 300 || pid === 301)
            return 'PTAH_PI_OWNER=owner-eperm/call-2\0';
          return '';
        },
        kill: (target, signal) => {
          signals.push({ target, signal });
          if (target === -200 && signal === 'SIGTERM') throw eperm;
          if (target === -300 && signal === 0) {
            throw Object.assign(new Error('no such process'), {
              code: 'ESRCH',
            });
          }
        },
      }),
    ).rejects.toThrow('process group 200 survived cleanup: permission denied');
    expect(signals).toEqual(
      expect.arrayContaining([
        { target: -301, signal: 'SIGSTOP' },
        { target: -301, signal: 'SIGKILL' },
      ]),
    );
  });

  describe('macOS EPERM on SIGCONT directly after SIGTERM', () => {
    const lstart = 'Wed Dec 23 13:10:00 2026';
    const args = '/bin/sleep 30 PTAH_PI_OWNER=mac-owner/call-1';
    const stop = async (listMacProcessStates: () => string) => {
      let terminated = false;
      const warnings: string[] = [];
      const signals: Array<NodeJS.Signals | 0> = [];
      const result = await stopWorkerShellsAsync('mac-owner', {
        platform: 'darwin',
        hostPid: 100,
        graceMs: 1,
        recordedGroups: new Set([505]),
        listProcesses: () =>
          [
            `    1     0     1 0 ${lstart} /sbin/launchd`,
            `  100     1   100 0 ${lstart} /Applications/Ptah.app`,
            `  505     1   505 0 ${lstart} ${terminated ? '<defunct>' : args}`,
          ].join('\n'),
        verifyMacProcesses: () =>
          new Map([
            [505, { startTime: lstart, args: terminated ? '<defunct>' : args }],
          ]),
        listMacProcessStates,
        warn: (message) => warnings.push(message),
        kill: (target, signal) => {
          expect(target).toBe(-505);
          signals.push(signal);
          if (terminated)
            throw Object.assign(new Error('operation not permitted'), {
              code: 'EPERM',
            });
          if (signal === 'SIGTERM') terminated = true;
        },
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(signals.slice(0, 3)).toEqual(['SIGSTOP', 'SIGTERM', 'SIGCONT']);
      return { result, warnings };
    };

    it.each([
      { name: 'zombie', table: '    1     1 Ss\n  505   505 Z\n' },
      {
        name: 'zombie, with flags',
        table: '    1     1 Ss\n  505   505 Z+\n  506   505 ZE\n',
      },
      { name: 'gone', table: '    1     1 Ss\n' },
    ])('is no survivor when each member is $name', async ({ table }) => {
      expect(await stop(() => table)).toEqual({
        result: undefined,
        warnings: [],
      });
    });

    it.each([
      { name: 'live', state: 'S+' },
      { name: 'exiting but not a zombie', state: '?Es' },
    ])('is a survivor when one member stays $name', async ({ state }) => {
      const read = jest.fn(
        () => `    1     1 Ss\n  505   505 Z\n  506   505 ${state}\n`,
      );
      const { result } = await stop(read);
      expect(result).toBeInstanceOf(WorkerShellSurvivorError);
      expect(read.mock.calls.length % 3).toBe(0);
    });

    it('is no survivor when an exiting member is a zombie on a later read', async () => {
      const read = jest
        .fn(() => '    1     1 Ss\n  505   505 Z\n')
        .mockReturnValueOnce('    1     1 Ss\n  505   505 ?Es\n')
        .mockReturnValueOnce('    1     1 Ss\n  505   505 ?Es\n');
      expect(await stop(read)).toEqual({ result: undefined, warnings: [] });
    });

    it('is a survivor when a later state read fails', async () => {
      const read = jest
        .fn((): string => {
          throw new Error('ps failed');
        })
        .mockReturnValueOnce('    1     1 Ss\n  505   505 ?Es\n');
      const { result, warnings } = await stop(read);
      expect(result).toBeInstanceOf(WorkerShellSurvivorError);
      expect(warnings).toContain('PI_SHELL_MAC_STATE_FAILED Error');
    });

    it.each([
      {
        name: 'fails',
        read: () => {
          throw new Error('ps failed');
        },
      },
      { name: 'is empty', read: () => '' },
      { name: 'cannot be parsed', read: () => '  505   505 Z\n  506 S\n' },
    ])('is a survivor when the state read $name', async ({ read }) => {
      const { result, warnings } = await stop(read);
      expect(result).toBeInstanceOf(WorkerShellSurvivorError);
      expect(warnings).toContain('PI_SHELL_MAC_STATE_FAILED Error');
    });
  });
});
