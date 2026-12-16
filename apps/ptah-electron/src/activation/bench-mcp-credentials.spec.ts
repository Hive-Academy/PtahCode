import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DependencyContainer } from 'tsyringe';

import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';

import {
  BENCH_CREDENTIALS_FAILED_PREFIX,
  BENCH_CREDENTIALS_LINE_PREFIX,
  BENCH_ISOLATED_HOME_ENV,
  BENCH_MCP_ROOTS_ENV,
  BENCH_MCP_TTL_MS,
  BENCH_TEMP_HOME_PREFIX,
  isBenchTempHome,
  issueBenchMcpCredentials,
  readBenchMcpRoots,
} from './bench-mcp-credentials';

// A home the bench launcher could have made: `mkdtemp` under the OS temp dir.
const HOME = join(tmpdir(), `${BENCH_TEMP_HOME_PREFIX}ab12cd`);

/** An environment a launched bench app has: isolated home, roots requested. */
const benchEnv = (roots: unknown, home: string = HOME): NodeJS.ProcessEnv => ({
  [BENCH_ISOLATED_HOME_ENV]: home,
  [BENCH_MCP_ROOTS_ENV]:
    typeof roots === 'string' ? roots : JSON.stringify(roots),
});

interface LoggerSpy {
  readonly logger: Logger;
  readonly info: jest.Mock;
  readonly warn: jest.Mock;
}

const loggerSpy = (): LoggerSpy => {
  const info = jest.fn();
  const warn = jest.fn();
  return {
    info,
    warn,
    logger: {
      info,
      warn,
      debug: jest.fn(),
      error: jest.fn(),
    } as unknown as Logger,
  };
};

interface ContainerSpy {
  readonly container: DependencyContainer;
  readonly issue: jest.Mock;
}

const containerSpy = (registered = true): ContainerSpy => {
  const issue = jest
    .fn()
    .mockImplementation(
      (binding: { workspaceRoot: string }) =>
        `token-for-${binding.workspaceRoot}`,
    );
  return {
    issue,
    container: {
      isRegistered: (token: unknown) =>
        registered && token === PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS,
      resolve: () => ({ issue }),
    } as unknown as DependencyContainer,
  };
};

describe('isBenchTempHome', () => {
  it('pins the launcher mkdtemp prefix, which a library boundary cannot share', () => {
    // tools/mcp-bench/src/transport/electron-host.ts exports the same literal,
    // and its own spec pins it too. Change both together or neither.
    expect(BENCH_TEMP_HOME_PREFIX).toBe('ptah-mcp-bench-electron-');
  });

  it('accepts a directory the launcher made', () => {
    expect(
      isBenchTempHome('/tmp/ptah-mcp-bench-electron-x1y2z3', '/tmp', 'linux'),
    ).toBe(true);
  });

  it.each([
    ['a real POSIX home', '/home/user', '/tmp', 'linux'],
    ['a real win32 home', 'C:\\Users\\abdo', 'C:\\Temp', 'win32'],
    [
      'a temp directory of another tool',
      '/tmp/some-other-tool-1',
      '/tmp',
      'linux',
    ],
    [
      'the prefix outside the temp directory',
      '/home/user/ptah-mcp-bench-electron-1',
      '/tmp',
      'linux',
    ],
    ['the temp directory itself', '/tmp', '/tmp', 'linux'],
  ])('refuses %s', (_case, home, temp, platform) => {
    expect(isBenchTempHome(home, temp, platform as NodeJS.Platform)).toBe(
      false,
    );
  });

  it('compares case-insensitively on win32 only', () => {
    const home = 'C:\\Temp\\ptah-mcp-bench-electron-1';

    expect(isBenchTempHome(home, 'c:\\temp', 'win32')).toBe(true);
    expect(isBenchTempHome(home, 'c:\\temp', 'linux')).toBe(false);
  });
});

describe('readBenchMcpRoots', () => {
  it('returns the absolute roots of a launched bench app, without duplicates', () => {
    const roots = readBenchMcpRoots(
      benchEnv(['/a', '/b', '/a']),
      undefined,
      HOME,
    );

    expect(roots).toEqual(['/a', '/b']);
  });

  it('accepts a win32 drive path and a UNC path', () => {
    expect(
      readBenchMcpRoots(
        benchEnv(['C:\\corpus', '\\\\share\\corpus']),
        undefined,
        HOME,
      ),
    ).toEqual(['C:\\corpus', '\\\\share\\corpus']);
  });

  it.each([
    ['the roots variable is unset', { [BENCH_ISOLATED_HOME_ENV]: HOME }],
    [
      'the roots variable is empty',
      {
        [BENCH_ISOLATED_HOME_ENV]: HOME,
        [BENCH_MCP_ROOTS_ENV]: '',
      },
    ],
    ['the isolated home is unset', { [BENCH_MCP_ROOTS_ENV]: '["/a"]' }],
    [
      'the isolated home is empty',
      {
        [BENCH_ISOLATED_HOME_ENV]: '',
        [BENCH_MCP_ROOTS_ENV]: '["/a"]',
      },
    ],
  ])('mints nothing when %s', (_case, env) => {
    const { logger, warn } = loggerSpy();

    expect(readBenchMcpRoots(env, logger, HOME)).toBeNull();
    // Silent: a desktop app must write no bench diagnostic.
    expect(warn).not.toHaveBeenCalled();
  });

  it('mints nothing, and says nothing, when the home is not the isolated one', () => {
    const { logger, warn } = loggerSpy();

    // Exactly a user's desktop app that inherited both variables somehow.
    expect(
      readBenchMcpRoots(benchEnv(['/a'], HOME), logger, '/home/user'),
    ).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('mints nothing when both variables name the real home', () => {
    const { logger, warn } = loggerSpy();

    // The matching pair proves nothing on its own: a user can export both.
    // Layer 3 refuses because a real home is not a launcher temp directory.
    expect(
      readBenchMcpRoots(benchEnv(['/a'], '/home/user'), logger, '/home/user'),
    ).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['not JSON', 'not json', /is not JSON/],
    ['an object', '{"a":1}', /non-empty JSON array/],
    ['an empty array', '[]', /non-empty JSON array/],
    ['a relative path', '["corpus/x"]', /absolute paths/],
    ['a bare drive letter', '["C:"]', /absolute paths/],
    ['a non-string entry', '[7]', /absolute paths/],
  ])(
    'refuses the whole request and reports the reason when a root is %s',
    (_case, raw, message) => {
      const { logger, warn } = loggerSpy();

      expect(readBenchMcpRoots(benchEnv(raw), logger, HOME)).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(message));
      // On the line the launcher watches, so it fails fast instead of waiting.
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(BENCH_CREDENTIALS_FAILED_PREFIX),
      );
    },
  );
});

describe('issueBenchMcpCredentials', () => {
  it('mints one privileged workspace credential per root and logs them as one line', async () => {
    const { logger, info, warn } = loggerSpy();
    const { container, issue } = containerSpy();

    await issueBenchMcpCredentials({
      container,
      logger,
      env: benchEnv(['/a', '/b']),
      home: HOME,
    });

    expect(issue).toHaveBeenCalledTimes(2);
    expect(issue).toHaveBeenCalledWith(
      { kind: 'workspace', workspaceRoot: '/a', capability: 'privileged' },
      `mcp-bench-electron:${process.pid}`,
      BENCH_MCP_TTL_MS,
    );
    expect(info).toHaveBeenCalledWith(
      `${BENCH_CREDENTIALS_LINE_PREFIX}${JSON.stringify({
        '/a': 'token-for-/a',
        '/b': 'token-for-/b',
      })}`,
      'CodeExecutionMCP',
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('does nothing at all in a normal app run', async () => {
    const { logger, info, warn } = loggerSpy();
    const { container, issue } = containerSpy();

    await issueBenchMcpCredentials({
      container,
      logger,
      env: { HOME: '/home/user' },
      home: '/home/user',
    });

    expect(issue).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('does nothing when a desktop app carries the variables but the real home', async () => {
    const { logger, info } = loggerSpy();
    const { container, issue } = containerSpy();

    await issueBenchMcpCredentials({
      container,
      logger,
      env: benchEnv(['/a']),
      home: '/home/user',
    });

    expect(issue).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('warns and mints nothing when the credential registry is absent', async () => {
    const { logger, info, warn } = loggerSpy();
    const { container, issue } = containerSpy(false);

    await issueBenchMcpCredentials({
      container,
      logger,
      env: benchEnv(['/a']),
      home: HOME,
    });

    expect(issue).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      `${BENCH_CREDENTIALS_FAILED_PREFIX}MCP_CALLER_CREDENTIALS is not registered`,
    );
  });

  it('never throws when the registry fails, and logs no partial line', async () => {
    const { logger, info, warn } = loggerSpy();
    const { container, issue } = containerSpy();
    issue
      .mockResolvedValueOnce('token-for-/a')
      .mockRejectedValueOnce(new Error('registry down'));

    await expect(
      issueBenchMcpCredentials({
        container,
        logger,
        env: benchEnv(['/a', '/b']),
        home: HOME,
      }),
    ).resolves.toBeUndefined();

    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      `${BENCH_CREDENTIALS_FAILED_PREFIX}registry down`,
    );
  });
});
