import * as os from 'node:os';
import * as path from 'node:path';
import {
  TERMINAL_EXIT_PROBE_MS,
  prepareProgramTerminalLaunch,
  prepareTerminalLaunch,
  prepareWindowsProgramLaunch,
  spawnProgramInTerminal,
  spawnTerminalProcess,
  terminalCommand,
  terminalExecutableCandidates,
} from './terminal-launch';

describe('terminal launch', () => {
  const root = path.resolve('workspace root');

  function terminal(executable: string) {
    return {
      id: 'terminal' as const,
      displayName: 'Terminal',
      executablePath: path.resolve(executable),
    };
  }

  describe('terminalExecutableCandidates', () => {
    it('prefers Git Bash beside the git install found on PATH on Windows', () => {
      expect(
        terminalExecutableCandidates(
          'win32',
          {
            PATH: 'C:\\Windows\\System32;D:\\Tools\\Git\\cmd;E:\\Git2\\mingw64\\bin',
            ProgramFiles: 'C:\\Program Files',
            LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
            ComSpec: 'C:\\Windows\\System32\\cmd.exe',
          },
          'C:\\Users\\me',
        ),
      ).toEqual([
        'D:\\Tools\\Git\\git-bash.exe',
        'E:\\Git2\\git-bash.exe',
        'C:\\Program Files\\Git\\git-bash.exe',
        'C:\\Users\\me\\AppData\\Local\\Programs\\Git\\git-bash.exe',
        'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe',
        'C:\\Windows\\System32\\cmd.exe',
      ]);
    });

    it('deduplicates the Program Files candidates case-insensitively', () => {
      const candidates = terminalExecutableCandidates(
        'win32',
        {
          PATH: 'C:\\Program Files\\Git\\cmd',
          ProgramFiles: 'C:\\Program Files',
          ProgramW6432: 'c:\\program files',
        },
        'C:\\Users\\me',
      );
      expect(
        candidates.filter((c) => c.toLowerCase().endsWith('git-bash.exe'))
          .length,
      ).toBe(2);
    });

    it('uses open on macOS and common emulators on Linux', () => {
      expect(terminalExecutableCandidates('darwin', {}, '/Users/me')).toEqual([
        '/usr/bin/open',
      ]);
      expect(terminalExecutableCandidates('linux', {}, '/home/me')[0]).toBe(
        '/usr/bin/x-terminal-emulator',
      );
      expect(terminalCommand('win32')).toBe('git-bash');
      expect(terminalCommand('darwin')).toBe('open');
      expect(terminalCommand('linux')).toBe('x-terminal-emulator');
    });
  });

  describe('prepareTerminalLaunch', () => {
    it('passes the root to Git Bash as one argv element', () => {
      expect(
        prepareTerminalLaunch(terminal('Git/git-bash.exe'), root, 'win32'),
      ).toEqual({
        command: path.resolve('Git/git-bash.exe'),
        args: [`--cd=${root}`],
        cwd: root,
        detached: false,
        needsConsole: true,
      });
    });

    it('never puts the root in argv for Windows Terminal or cmd', () => {
      const hostile = path.resolve('a; cmd /c calc & echo');
      const wt = prepareTerminalLaunch(terminal('wt.exe'), hostile, 'win32');
      expect(wt.args).toEqual(['-d', '.']);
      expect(wt.cwd).toBe(hostile);

      const cmd = prepareTerminalLaunch(terminal('cmd.exe'), hostile, 'win32');
      expect(cmd.args).toEqual(['/d', '/c', 'start', '', 'cmd.exe']);
      expect(cmd.cwd).toBe(hostile);
      expect(cmd.needsConsole).toBe(false);
    });

    it('opens Terminal.app on macOS and detaches POSIX launches', () => {
      expect(prepareTerminalLaunch(terminal('open'), root, 'darwin')).toEqual({
        command: path.resolve('open'),
        args: ['-a', 'Terminal', root],
        cwd: root,
        detached: true,
        needsConsole: false,
      });
    });

    it('passes the working directory flag each Linux emulator expects', () => {
      expect(
        prepareTerminalLaunch(terminal('gnome-terminal'), root, 'linux').args,
      ).toEqual([`--working-directory=${root}`]);
      expect(
        prepareTerminalLaunch(terminal('konsole'), root, 'linux').args,
      ).toEqual(['--workdir', root]);
      expect(
        prepareTerminalLaunch(terminal('x-terminal-emulator'), root, 'linux'),
      ).toMatchObject({ args: [], cwd: root, detached: true });
    });

    it('rejects a non-terminal target, a relative root and a missing path', () => {
      expect(() =>
        prepareTerminalLaunch(
          {
            id: 'zed',
            displayName: 'Zed',
            executablePath: path.resolve('zed'),
          },
          root,
        ),
      ).toThrow('Zed is not a terminal');
      expect(() =>
        prepareTerminalLaunch(terminal('xterm'), 'relative', 'linux'),
      ).toThrow('Workspace root must be absolute');
      expect(() =>
        prepareTerminalLaunch(
          { id: 'terminal', displayName: 'Terminal' },
          root,
        ),
      ).toThrow('Terminal has no executable launch path');
    });
  });

  describe('spawnTerminalProcess', () => {
    /**
     * What one fake handle reports. `exitCode` is the synchronous read the
     * probe does when the child may already be dead; `error` is delivered to
     * the probe's `error` listener at attach time.
     */
    interface FakeOutcome {
      readonly pid: number | null;
      readonly exitCode?: number | null;
      readonly error?: Error;
    }

    /** A spawner whose Nth call returns the Nth outcome. */
    function fakeSpawner(outcomes: readonly FakeOutcome[]): {
      readonly spawnProcess: jest.Mock;
    } {
      const handles = outcomes.map((outcome) => ({
        whenSpawned: Promise.resolve(outcome.pid),
        exitCode: outcome.exitCode ?? null,
        once: (
          event: 'exit' | 'error',
          listener: (...args: unknown[]) => void,
        ) => {
          if (event === 'error' && outcome.error) listener(outcome.error);
        },
        off: () => undefined,
      }));
      return { spawnProcess: jest.fn(() => handles.shift() as never) };
    }

    function terminalTarget(executablePath: string) {
      return {
        id: 'terminal' as const,
        displayName: 'Terminal',
        executablePath,
      };
    }

    /** The Linux list's first entry: the Debian alternatives link. */
    const linuxTerminal = '/usr/bin/x-terminal-emulator';

    const linuxList = [
      linuxTerminal,
      '/usr/bin/gnome-terminal',
      '/usr/bin/konsole',
      '/usr/bin/xfce4-terminal',
      '/usr/bin/xterm',
    ];

    it('spawns the launch plan through the spawner', async () => {
      const { spawnProcess } = fakeSpawner([{ pid: 42, exitCode: 0 }]);

      await expect(
        spawnTerminalProcess(
          { spawnProcess } as never,
          terminalTarget(linuxTerminal),
          root,
          'linux',
        ),
      ).resolves.toBeUndefined();
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      expect(spawnProcess).toHaveBeenCalledWith({
        command: path.normalize(linuxTerminal),
        args: [],
        cwd: root,
        env: process.env,
        detached: true,
        needsConsole: false,
      });
    });

    it('rejects when no terminal candidate starts', async () => {
      const { spawnProcess } = fakeSpawner([
        { pid: null },
        ...linuxList.map(() => ({ pid: null })),
      ]);

      await expect(
        spawnTerminalProcess(
          { spawnProcess } as never,
          terminalTarget(path.resolve('xterm')),
          root,
          'linux',
        ),
      ).rejects.toThrow('Failed to launch Terminal');
      expect(spawnProcess).toHaveBeenCalledTimes(1 + linuxList.length);
    });

    it('appends every built-in candidate after a detected path outside the built-in list', async () => {
      const customTerminal = path.resolve('custom-terminal');
      const { spawnProcess } = fakeSpawner([
        { pid: null },
        ...linuxList.map(() => ({ pid: null })),
      ]);

      await expect(
        spawnTerminalProcess(
          { spawnProcess } as never,
          terminalTarget(customTerminal),
          root,
          'linux',
        ),
      ).rejects.toThrow('Failed to launch Terminal');
      expect(
        spawnProcess.mock.calls.map(
          ([request]) => (request as { command: string }).command,
        ),
      ).toEqual(
        [customTerminal, ...linuxList].map((candidate) =>
          path.normalize(candidate),
        ),
      );
    });

    it('tries the next candidate when the first candidate never starts', async () => {
      const { spawnProcess } = fakeSpawner([
        { pid: null },
        { pid: 123, exitCode: 0 },
      ]);

      await expect(
        spawnTerminalProcess(
          { spawnProcess } as never,
          terminalTarget(linuxTerminal),
          root,
          'linux',
        ),
      ).resolves.toBeUndefined();

      expect(spawnProcess).toHaveBeenCalledTimes(2);
      expect(spawnProcess).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          command: path.normalize(linuxTerminal),
        }),
      );
      expect(spawnProcess).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          command: path.normalize('/usr/bin/gnome-terminal'),
        }),
      );
    });

    it('walks the whole built-in list before failing on a non-Windows host', async () => {
      const { spawnProcess } = fakeSpawner(
        linuxList.map(() => ({ pid: null })),
      );

      await expect(
        spawnTerminalProcess(
          { spawnProcess } as never,
          terminalTarget(linuxTerminal),
          root,
          'linux',
        ),
      ).rejects.toThrow('Failed to launch Terminal');

      expect(
        spawnProcess.mock.calls.map(
          ([request]) => (request as { command: string }).command,
        ),
      ).toEqual(linuxList.map((candidate) => path.normalize(candidate)));
    });

    it('tries the next candidate when the first candidate starts and exits at once with a non-zero code', async () => {
      const { spawnProcess } = fakeSpawner([
        { pid: 100, exitCode: 1 },
        { pid: 101, exitCode: 0 },
      ]);

      await expect(
        spawnTerminalProcess(
          { spawnProcess } as never,
          terminalTarget(linuxTerminal),
          root,
          'linux',
        ),
      ).resolves.toBeUndefined();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    });

    it('tries the next candidate when the spawner reports an error after the start', async () => {
      const { spawnProcess } = fakeSpawner([
        { pid: 11, error: new Error('spawn EACCES') },
        { pid: 12, exitCode: 0 },
      ]);

      await expect(
        spawnTerminalProcess(
          { spawnProcess } as never,
          terminalTarget(linuxTerminal),
          root,
          'linux',
        ),
      ).resolves.toBeUndefined();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    });

    it('rejects when the final candidate starts and then dies inside the probe window', async () => {
      jest.useFakeTimers();
      try {
        const { spawnProcess } = fakeSpawner([{ pid: 77, exitCode: 1 }]);

        await expect(
          spawnTerminalProcess(
            { spawnProcess } as never,
            terminalTarget('/usr/bin/open'),
            root,
            'darwin',
          ),
        ).rejects.toThrow('Failed to launch Terminal');
        expect(spawnProcess).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('reports success when the candidate stays alive through the probe window', async () => {
      jest.useFakeTimers();
      try {
        const { spawnProcess } = fakeSpawner([{ pid: 42 }]);

        const pending = spawnTerminalProcess(
          { spawnProcess } as never,
          terminalTarget(linuxTerminal),
          root,
          'linux',
        );
        const assertion = expect(pending).resolves.toBeUndefined();
        await jest.advanceTimersByTimeAsync(TERMINAL_EXIT_PROBE_MS);
        await assertion;
        expect(spawnProcess).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    describe('the built-in win32 list (production call shape)', () => {
      const originalComSpec = process.env['ComSpec'];

      beforeEach(() => {
        // The cmd.exe fallback must stay absolute on every host the suite
        // runs on (CI is Linux), so the test drives the ComSpec the built-in
        // list is built from.
        process.env['ComSpec'] = '/mock/path/cmd.exe';
      });

      afterEach(() => {
        if (originalComSpec === undefined) delete process.env['ComSpec'];
        else process.env['ComSpec'] = originalComSpec;
      });

      /** The wt.exe list entry, built the way production builds it. */
      function detectedWtPath(): string {
        const localAppData =
          process.env['LOCALAPPDATA'] ??
          path.win32.join(os.homedir(), 'AppData', 'Local');
        return path.win32.join(
          localAppData,
          'Microsoft',
          'WindowsApps',
          'wt.exe',
        );
      }

      it('falls back from a detected wt.exe to the cmd.exe candidate', async () => {
        const wt = detectedWtPath();
        const { spawnProcess } = fakeSpawner([
          { pid: null },
          { pid: 5, exitCode: 0 },
        ]);

        await expect(
          spawnTerminalProcess(
            { spawnProcess } as never,
            terminalTarget(wt),
            root,
            'win32',
          ),
        ).resolves.toBeUndefined();

        expect(spawnProcess).toHaveBeenCalledTimes(2);
        expect(spawnProcess).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({ command: path.normalize(wt) }),
        );
        expect(spawnProcess).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            command: path.normalize('/mock/path/cmd.exe'),
          }),
        );
      });

      it('counts a clean immediate exit of the WindowsApps wt.exe alias as a successful handoff', async () => {
        // A healthy app alias hands the request to Windows Terminal and exits
        // 0. Reading that as a broken package would open a second, unasked-for
        // cmd.exe window next to the terminal the user did get.
        const wt = detectedWtPath();
        const { spawnProcess } = fakeSpawner([{ pid: 9, exitCode: 0 }]);

        await expect(
          spawnTerminalProcess(
            { spawnProcess } as never,
            terminalTarget(wt),
            root,
            'win32',
          ),
        ).resolves.toBeUndefined();

        expect(spawnProcess).toHaveBeenCalledTimes(1);
      });

      it('falls back when the WindowsApps wt.exe stub exits non-zero', async () => {
        const wt = detectedWtPath();
        const { spawnProcess } = fakeSpawner([
          { pid: 9, exitCode: 1 },
          { pid: 10, exitCode: 0 },
        ]);

        await expect(
          spawnTerminalProcess(
            { spawnProcess } as never,
            terminalTarget(wt),
            root,
            'win32',
          ),
        ).resolves.toBeUndefined();

        expect(spawnProcess).toHaveBeenCalledTimes(2);
        expect(spawnProcess).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            command: path.normalize('/mock/path/cmd.exe'),
          }),
        );
      });

      it('counts the cmd.exe start trampoline fast clean exit as success', async () => {
        const { spawnProcess } = fakeSpawner([{ pid: 7, exitCode: 0 }]);

        await expect(
          spawnTerminalProcess(
            { spawnProcess } as never,
            terminalTarget('/mock/path/cmd.exe'),
            root,
            'win32',
          ),
        ).resolves.toBeUndefined();
        expect(spawnProcess).toHaveBeenCalledTimes(1);
      });
    });
  });
});

describe('program terminal launch (TASK_2026_2421)', () => {
  /** A spawner whose Nth call returns a handle that exited with the Nth code. */
  function exitingSpawner(outcomes: ReadonlyArray<{ pid: number | null; exitCode: number }>) {
    const handles = outcomes.map((outcome) => ({
      whenSpawned: Promise.resolve(outcome.pid),
      exitCode: outcome.exitCode,
      once: () => undefined,
      off: () => undefined,
    }));
    return {
      spawnProcess: jest.fn((_request: unknown) => handles.shift() as never),
    };
  }

  const program = '/home/me/.local/bin/claude';

  describe('prepareProgramTerminalLaunch', () => {
    it.each([
      ['/usr/bin/gnome-terminal', ['--', program]],
      ['/usr/bin/konsole', ['-e', program]],
      ['/usr/bin/xfce4-terminal', ['-x', program]],
      ['/usr/bin/xterm', ['-e', program]],
      ['/usr/bin/x-terminal-emulator', ['-e', program]],
    ])('pins the flag for %s', (terminal, args) => {
      expect(prepareProgramTerminalLaunch(terminal, program)).toEqual({
        command: terminal,
        args,
      });
    });

    it('passes the program to osascript as a script argument, never as source', () => {
      const launch = prepareProgramTerminalLaunch('/usr/bin/osascript', program);
      expect(launch.command).toBe('/usr/bin/osascript');
      expect(launch.args[launch.args.length - 1]).toBe(program);
      expect(launch.args.slice(0, -1).join(' ')).not.toContain(program);
      expect(launch.args).toContain(
        'tell application "Terminal" to do script (quoted form of item 1 of argv)',
      );
    });

    it('rejects a relative program and an unknown terminal', () => {
      expect(() => prepareProgramTerminalLaunch('/usr/bin/xterm', 'claude')).toThrow(
        'Program must be absolute',
      );
      expect(() => prepareProgramTerminalLaunch('/usr/bin/foot', program)).toThrow(
        'Unsupported terminal',
      );
    });
  });

  describe('prepareWindowsProgramLaunch', () => {
    it('uses ComSpec and passes the program as one argv element after an empty title', () => {
      const exe = 'C:\\Program Files (x86)\\nodejs\\codex.cmd';
      expect(
        prepareWindowsProgramLaunch(exe, { ComSpec: 'C:\\Windows\\system32\\cmd.exe' }),
      ).toEqual({
        command: 'C:\\Windows\\system32\\cmd.exe',
        args: ['/d', '/c', 'start', '', exe],
      });
    });

    it('falls back to SystemRoot\\System32\\cmd.exe without ComSpec', () => {
      expect(
        prepareWindowsProgramLaunch('C:\\bin\\kimi.exe', { SystemRoot: 'D:\\Win' })?.command,
      ).toBe('D:\\Win\\System32\\cmd.exe');
    });

    it('refuses cmd metacharacters and rejects a relative program', () => {
      for (const bad of [
        'C:\\a"b\\c.exe', 'C:\\a|b\\c.exe', 'C:\\a<b\\c.exe', 'C:\\a\nb\\c.exe',
        'C:\\Users\\a,b\\c.exe', 'C:\\a;b\\c.exe', 'C:\\a=b\\c.exe', 'C:\\a!b\\c.exe',
      ]) {
        expect(prepareWindowsProgramLaunch(bad, {})).toBeNull();
      }
      expect(() => prepareWindowsProgramLaunch('claude.exe', {})).toThrow(
        'Program must be absolute',
      );
    });
  });

  describe('spawnProgramInTerminal', () => {
    it('Windows: opens the program in a new console through a hidden cmd start trampoline', async () => {
      const spawner = exitingSpawner([{ pid: 7, exitCode: 0 }]);
      const exe = 'C:\\Users\\me\\.local\\bin\\claude.exe';
      await expect(
        spawnProgramInTerminal(spawner, exe, 'C:\\Users\\me', 'win32'),
      ).resolves.toBe('launched');
      const request = spawner.spawnProcess.mock.calls[0][0] as Record<string, unknown>;
      expect(String(request['command']).toLowerCase()).toMatch(/cmd\.exe$/);
      expect(request['args']).toEqual(['/d', '/c', 'start', '', exe]);
      expect(request['cwd']).toBe('C:\\Users\\me');
      // The program's stdio is the console `start` creates; a null-device
      // user console (`userConsole`) would leave the CLI deaf and mute.
      expect(request['ignoreStdio']).toBe(true);
      expect(request).not.toHaveProperty('userConsole');
      expect(request).not.toHaveProperty('needsConsole');
    });

    it('Windows: a program path with a cmd metacharacter is refused before any spawn', async () => {
      const spawner = exitingSpawner([{ pid: 7, exitCode: 0 }]);
      for (const exe of ['C:\\a%PATH%\\claude.exe', 'C:\\a&calc\\claude.exe', 'C:\\a^b\\c.exe']) {
        await expect(
          spawnProgramInTerminal(spawner, exe, 'C:\\', 'win32'),
        ).resolves.toBe('launch-failed');
      }
      expect(spawner.spawnProcess).not.toHaveBeenCalled();
    });

    it('Windows: a child that never started is launch-failed', async () => {
      const spawner = exitingSpawner([{ pid: null, exitCode: 0 }]);
      await expect(
        spawnProgramInTerminal(spawner, 'C:\\bin\\kimi.exe', 'C:\\', 'win32'),
      ).resolves.toBe('launch-failed');
    });

    it('macOS: drives Terminal.app through osascript', async () => {
      const spawner = exitingSpawner([{ pid: 9, exitCode: 0 }]);
      await expect(
        spawnProgramInTerminal(spawner, program, '/home/me', 'darwin'),
      ).resolves.toBe('launched');
      const request = spawner.spawnProcess.mock.calls[0][0] as {
        command: string;
        args: string[];
        detached: boolean;
      };
      expect(request.command).toBe('/usr/bin/osascript');
      expect(request.args[request.args.length - 1]).toBe(program);
      expect(request.detached).toBe(true);
    });

    it('macOS: a non-zero osascript exit (Automation denied) is launch-failed (A4)', async () => {
      const spawner = exitingSpawner([{ pid: 9, exitCode: 1 }]);
      await expect(
        spawnProgramInTerminal(spawner, program, '/home/me', 'darwin'),
      ).resolves.toBe('launch-failed');
    });

    it('Linux: no installed emulator is no-terminal', async () => {
      const spawner = exitingSpawner([]);
      await expect(
        spawnProgramInTerminal(spawner, program, '/home/me', 'linux', () => false),
      ).resolves.toBe('no-terminal');
      expect(spawner.spawnProcess).not.toHaveBeenCalled();
    });

    it('Linux: skips missing emulators and falls through a failing one', async () => {
      const installed = new Set(['/usr/bin/gnome-terminal', '/usr/bin/xterm']);
      const spawner = exitingSpawner([
        { pid: 3, exitCode: 1 },
        { pid: 4, exitCode: 0 },
      ]);
      await expect(
        spawnProgramInTerminal(spawner, program, '/home/me', 'linux', (p) => installed.has(p)),
      ).resolves.toBe('launched');
      const calls = spawner.spawnProcess.mock.calls.map(
        ([request]) => request as { command: string; args: string[] },
      );
      expect(calls).toEqual([
        expect.objectContaining({ command: '/usr/bin/gnome-terminal', args: ['--', program] }),
        expect.objectContaining({ command: '/usr/bin/xterm', args: ['-e', program] }),
      ]);
    });

    it('Linux: every emulator failing is launch-failed', async () => {
      const spawner = exitingSpawner([{ pid: 3, exitCode: 2 }]);
      await expect(
        spawnProgramInTerminal(spawner, program, '/home/me', 'linux', (p) => p === '/usr/bin/konsole'),
      ).resolves.toBe('launch-failed');
    });
  });
});
