import { EventEmitter } from 'node:events';
import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process';
import {
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  ANTIGRAVITY_CLI_ARGS,
  ANTIGRAVITY_CLI_CACHE_MS,
  ANTIGRAVITY_CLI_KILL_BACKOFF_MS,
  ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS,
  ANTIGRAVITY_CLI_MAX_STDOUT_BYTES,
  ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS,
  ANTIGRAVITY_CLI_TIMEOUT_MS,
  antigravityCliCandidates,
  antigravityCliEnv,
  createAntigravityCliUsageReader,
  lastJsonObject,
  parseAgyUsageOutput,
  prewarmAntigravityCliUsage,
  readAntigravityCliUsage,
  resetAntigravityCliUsageForTests,
  type AgySpawn,
  type AntigravityCliUsageOptions,
} from './antigravity-cli-usage.source';
import { FALLBACK_SHORT_BACKOFF_MS } from './fallback-usage.constants';
import { antigravityUsageJsonFixture } from './antigravity-usage.fixture';

// The production spawn must never run in these specs; the harness injects its own.
jest.mock('node:child_process', () => ({
  ...jest.requireActual<typeof import('node:child_process')>(
    'node:child_process',
  ),
  spawn: jest.fn(),
}));

type FakeChild = EventEmitter & {
  pid: number | undefined;
  stdout: EventEmitter;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  kill: jest.Mock;
};

function fakeChild(pid: number | undefined): FakeChild {
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdout: new EventEmitter(),
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: jest.fn(),
  });
  child.kill.mockImplementation(() => close(child, null));
  return child;
}

function close(child: FakeChild, code: number | null): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (code === null) child.signalCode = 'SIGKILL';
  else child.exitCode = code;
  child.emit('exit', code);
  child.emit('close', code);
}

interface Behaviour {
  (child: FakeChild): void;
  readonly noPid?: true;
}
// A promise tick, not `queueMicrotask`: fake timers replace `queueMicrotask`.
const soon = (run: () => void): void => void Promise.resolve().then(run);
const answer =
  (body: unknown, code = 0): Behaviour =>
  (child) =>
    soon(() => {
      child.stdout.emit(
        'data',
        Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
      );
      close(child, code);
    });
const hang: Behaviour = () => undefined;
const notFound: Behaviour = Object.assign(
  (child: FakeChild) =>
    queueMicrotask(() => {
      child.emit(
        'error',
        Object.assign(new Error('spawn agy ENOENT'), { code: 'ENOENT' }),
      );
      close(child, -2);
    }),
  { noPid: true as const },
);

let testIndex = 0;
function harness(behaviours: Behaviour[]) {
  testIndex += 1;
  const logger = createMockLogger();
  const calls: Array<{
    executable: string;
    args: string[];
    options: SpawnOptions;
  }> = [];
  const spawnProcess = jest.fn(
    (executable: string, args: string[], options: SpawnOptions) => {
      calls.push({ executable, args, options });
      const behaviour =
        behaviours[Math.min(calls.length - 1, behaviours.length - 1)];
      const child = fakeChild(behaviour.noPid ? undefined : 4242);
      behaviour(child);
      return child;
    },
  );
  const temporaryCwd = {
    create: jest.fn(async () => 'fake-agy-usage-cwd'),
    remove: jest.fn(async () => undefined),
  };
  const killTree = jest.fn(async () => undefined);
  const options = (
    more: Partial<AntigravityCliUsageOptions> = {},
  ): AntigravityCliUsageOptions => ({
    ownerKey: `antigravity#cli-store:test-${testIndex}`,
    logger: logger as Partial<Logger> as Logger,
    env: {
      HOME: evidenceHome,
      PATH: '/bin',
      PTAH_MCP_TOKEN: 'never-forwarded',
      GEMINI_API_KEY: 'not-forwarded',
    },
    executables: ['agy'],
    spawnProcess: spawnProcess as unknown as AgySpawn,
    killTree,
    temporaryCwd,
    ...more,
  });
  return { logger, calls, spawnProcess, temporaryCwd, killTree, options };
}

/** The serialized run record the executor hands the parser. */
const run = (body: unknown, exitCode: number | null = 0) =>
  JSON.stringify({
    exitCode,
    stdout: typeof body === 'string' ? body : JSON.stringify(body),
  });

let evidenceHome: string;
beforeEach(() => {
  resetAntigravityCliUsageForTests();
  evidenceHome = mkdtempSync(join(tmpdir(), 'agy-reader-evidence-'));
  mkdirSync(join(evidenceHome, '.gemini'));
  writeFileSync(
    join(evidenceHome, '.gemini', 'google_accounts.json'),
    JSON.stringify({ active: 'synthetic-account' }),
  );
});
afterEach(() => rmSync(evidenceHome, { recursive: true, force: true }));

describe('parseAgyUsageOutput', () => {
  it('accepts the probe JSON only with exit 0 and the full no-turn proof', () => {
    expect(
      parseAgyUsageOutput(run(antigravityUsageJsonFixture()), 1),
    ).toMatchObject({ kind: 'windows' });
    expect(
      parseAgyUsageOutput(run(antigravityUsageJsonFixture(), 1), 1),
    ).toEqual({ kind: 'failed', reason: 'cli-exit-error' });
  });

  it('tolerates a banner line before the JSON', () => {
    const stdout = `A new agy version is available\n${JSON.stringify(antigravityUsageJsonFixture(), null, 2)}\n`;
    expect(parseAgyUsageOutput(run(stdout), 1)).toMatchObject({
      kind: 'windows',
    });
    expect(lastJsonObject('note {"a":{"b":1}} tail')).toEqual({ a: { b: 1 } });
  });

  it.each([0, 1, null])(
    'reports billing evidence whatever the exit code (%s)',
    (exitCode) => {
      expect(
        parseAgyUsageOutput(
          run(antigravityUsageJsonFixture({ num_turns: 1 }), exitCode),
          1,
        ),
      ).toEqual({ kind: 'billed' });
      expect(
        parseAgyUsageOutput(
          run(
            antigravityUsageJsonFixture({ usage: { output_tokens: 12 } }),
            exitCode,
          ),
          1,
        ),
      ).toEqual({ kind: 'billed' });
      expect(
        parseAgyUsageOutput(
          run(
            `banner\n${JSON.stringify({ num_turns: 2, usage: {} })}`,
            exitCode,
          ),
          1,
        ),
      ).toEqual({ kind: 'billed' });
    },
  );

  it('does not treat unproven output without billing evidence as billed', () => {
    expect(parseAgyUsageOutput(run('Here is your usage summary'), 1)).toEqual({
      kind: 'failed',
      reason: 'cli-parse-failed',
    });
    expect(
      parseAgyUsageOutput(
        run(antigravityUsageJsonFixture({ num_turns: undefined })),
        1,
      ),
    ).toEqual({ kind: 'failed', reason: 'cli-parse-failed' });
    expect(
      parseAgyUsageOutput(
        run(
          antigravityUsageJsonFixture({ command: { name: 'help', data: {} } }),
        ),
        1,
      ),
    ).toEqual({ kind: 'failed', reason: 'cli-parse-failed' });
  });

  it('says "not signed in" only when agy JSON reply says so, never from other error text', () => {
    const auth = {
      num_turns: 0,
      usage: {},
      status: 'error',
      error: { message: 'Not signed in. Run agy to sign in.' },
    };
    expect(parseAgyUsageOutput(run(auth, 1), 1)).toEqual({
      kind: 'failed',
      reason: 'cli-not-signed-in',
    });
    const network = {
      num_turns: 0,
      usage: {},
      status: 'error',
      error: 'network unreachable',
    };
    expect(parseAgyUsageOutput(run(network, 1), 1)).toEqual({
      kind: 'failed',
      reason: 'cli-exit-error',
    });
    expect(
      parseAgyUsageOutput(run('Error: please sign in again', 1), 1),
    ).toEqual({ kind: 'failed', reason: 'cli-exit-error' });
  });
});

describe('readAntigravityCliUsage', () => {
  it('reads the probe JSON into per-pool windows through a guarded spawn', async () => {
    const { calls, options, temporaryCwd } = harness([
      answer(antigravityUsageJsonFixture()),
    ]);
    const reading = await readAntigravityCliUsage(undefined, options());
    expect(reading).toMatchObject({
      status: 'available',
      windowSetEstablished: true,
    });
    expect(reading.windows.map((window) => window.key)).toEqual([
      'other:cli-gemini-models-five_hour',
      'other:cli-gemini-models-weekly',
      'other:cli-claude-and-gpt-models-five_hour',
      'other:cli-claude-and-gpt-models-weekly',
    ]);
    expect(calls).toHaveLength(1);
    const [{ executable, args, options: spawnOptions }] = calls;
    expect(executable).toBe('agy');
    expect(args).toEqual([
      '-p',
      '/usage',
      '--output-format',
      'json',
      '--print-timeout',
      '10s',
      '--model',
      'gemini-4-hydrogen-low',
    ]);
    expect(args).toEqual([...ANTIGRAVITY_CLI_ARGS]);
    expect(spawnOptions).toMatchObject({
      shell: false,
      cwd: 'fake-agy-usage-cwd',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    expect(spawnOptions.env).toEqual(
      antigravityCliEnv({ HOME: evidenceHome, PATH: '/bin' }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(temporaryCwd.remove).toHaveBeenCalledWith('fake-agy-usage-cwd');
  });

  it('answers "not signed in" without spawning when the profile holds no account', async () => {
    const { options, spawnProcess } = harness([
      answer(antigravityUsageJsonFixture()),
    ]);
    const reading = await readAntigravityCliUsage(
      undefined,
      options({
        env: { PATH: '/bin', HOME: resolve('empty-profile') },
        exists: () => false,
      }),
    );
    expect(reading).toMatchObject({
      status: 'no-usage-source',
      statusReason: 'cli-not-signed-in',
      windows: [],
    });
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('retires cached usage and backoff when profile account evidence disappears', async () => {
    const home = evidenceHome;
    let hasAccount = true;
    let time = 100_000;
    const { options, spawnProcess } = harness([
      answer(antigravityUsageJsonFixture()),
    ]);
    const opts = () =>
      options({
        now: () => time,
        env: { PATH: '/bin', HOME: home },
        exists: (path) =>
          hasAccount && path === join(home, '.gemini', 'google_accounts.json'),
      });

    const first = await readAntigravityCliUsage(undefined, opts());
    expect(first).toMatchObject({ status: 'available' });
    expect(spawnProcess).toHaveBeenCalledTimes(1);

    // Account files are removed: the source immediately reports signed-out
    // and invalidates the fallback runner cache without spawning.
    hasAccount = false;
    time += 100;
    const second = await readAntigravityCliUsage(undefined, opts());
    expect(second).toMatchObject({
      status: 'no-usage-source',
      statusReason: 'cli-not-signed-in',
      windows: [],
    });
    expect(spawnProcess).toHaveBeenCalledTimes(1);

    // Re-establishing account files later runs a fresh probe rather than
    // serving the pre-signout fallback cache.
    hasAccount = true;
    time += 100;
    const third = await readAntigravityCliUsage(undefined, opts());
    expect(third).toMatchObject({ status: 'available' });
    expect(spawnProcess).toHaveBeenCalledTimes(2);
  });

  it('refuses unknown Antigravity owners in createAntigravityCliUsageReader', async () => {
    const logger = createMockLogger() as Partial<Logger> as Logger;
    const reader = createAntigravityCliUsageReader(logger);
    const reading = await reader({
      target: {
        providerId: 'antigravity',
        ownerRef: {
          key: 'antigravity#unknown:0123456789abcdef',
          providerId: 'antigravity',
          identityKind: 'unknown',
          label: 'Antigravity (owner unknown)',
        },
      },
      refresh: false,
    });
    expect(reading).toMatchObject({
      status: 'service-unavailable',
      statusReason: 'account-unverified',
      sourceInvalid: true,
      windows: [],
    });
  });

  it('runs agy when the profile holds account material', async () => {
    const { options, spawnProcess } = harness([
      answer(antigravityUsageJsonFixture()),
    ]);
    const home = evidenceHome;
    const reading = await readAntigravityCliUsage(
      undefined,
      options({
        env: { PATH: '/bin', HOME: home },
        exists: (path) =>
          path === join(home, '.gemini', 'google_accounts.json'),
      }),
    );
    expect(reading).toMatchObject({ status: 'available' });
    expect(spawnProcess).toHaveBeenCalledTimes(1);
  });

  it('falls back to the tab-separated response only when command is absent', async () => {
    const body = antigravityUsageJsonFixture();
    delete body['command'];
    const { options } = harness([answer(body)]);
    const reading = await readAntigravityCliUsage(undefined, options());
    expect(reading.status).toBe('available');
    expect(reading.windows[0]).toMatchObject({
      key: 'other:cli-gemini-models-weekly',
      used: { kind: 'percent', percent: 20 },
    });
  });

  it.each([
    [
      'a model turn with exit 0',
      antigravityUsageJsonFixture({ num_turns: 1 }),
      0,
    ],
    [
      'a model turn with a non-zero exit',
      antigravityUsageJsonFixture({ num_turns: 1 }),
      3,
    ],
    [
      'a non-zero counter with a non-zero exit',
      { num_turns: 0, usage: { input_tokens: 40 } },
      1,
    ],
  ])(
    'trips the breaker on %s, logging once without the reply',
    async (_name, body, code) => {
      const { options, calls, logger } = harness([answer(body, code)]);
      expect(await readAntigravityCliUsage(undefined, options())).toMatchObject(
        {
          status: 'service-unavailable',
          statusReason: 'cli-unavailable',
          sourceFailures: [
            { source: 'cli-command', cause: 'cli-guard-rejected' },
          ],
        },
      );
      expect(
        await readAntigravityCliUsage(
          undefined,
          options({ ownerKey: 'antigravity#cli-store:other' }),
        ),
      ).toMatchObject({ sourceFailures: [{ cause: 'cli-disabled' }] });
      expect(calls).toHaveLength(1);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(
        /Gemini Models|groups|input_tokens/,
      );
    },
  );

  it('does not reuse a parsed error reply as a reading: a refresh runs agy again', async () => {
    jest.useFakeTimers();
    try {
      const { options, spawnProcess } = harness([
        answer({ num_turns: 0, usage: {}, error: 'quota service down' }, 1),
        answer(antigravityUsageJsonFixture()),
      ]);
      expect(await readAntigravityCliUsage(undefined, options())).toMatchObject(
        { statusReason: 'cli-exit-error' },
      );
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
      );
      expect(
        (await readAntigravityCliUsage(undefined, options({ refresh: true })))
          .status,
      ).toBe('available');
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the failure backoff when the caller stopped waiting before the error reply', async () => {
    let release: (() => void) | undefined;
    const late: Behaviour = (child) => {
      release = () => {
        child.stdout.emit(
          'data',
          Buffer.from(
            JSON.stringify({
              num_turns: 0,
              usage: {},
              error: 'quota service down',
            }),
          ),
        );
        close(child, 1);
      };
    };
    const { options, spawnProcess } = harness([
      late,
      answer(antigravityUsageJsonFixture()),
    ]);
    const caller = new AbortController();
    const pending = readAntigravityCliUsage(caller.signal, options());
    for (let i = 0; i < 20 && !release; i++)
      await new Promise((resolve) => setImmediate(resolve));
    const joined = readAntigravityCliUsage(undefined, options());
    caller.abort();
    await pending;
    release?.();
    await expect(joined).resolves.toMatchObject({
      statusReason: 'cli-exit-error',
    });
    expect(await readAntigravityCliUsage(undefined, options())).toMatchObject({
      statusReason: 'cli-exit-error',
    });
    expect(spawnProcess).toHaveBeenCalledTimes(1);
  });

  it('clears an older failure backoff when a refresh run answers after its caller stopped waiting', async () => {
    jest.useFakeTimers();
    try {
      let release: (() => void) | undefined;
      const late: Behaviour = (child) => {
        release = () => {
          child.stdout.emit(
            'data',
            Buffer.from(JSON.stringify(antigravityUsageJsonFixture())),
          );
          close(child, 0);
        };
      };
      const { options, spawnProcess } = harness([
        answer({ num_turns: 0, usage: {}, error: 'quota service down' }, 1),
        late,
      ]);
      expect(await readAntigravityCliUsage(undefined, options())).toMatchObject(
        { statusReason: 'cli-exit-error' },
      );
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
      );
      const caller = new AbortController();
      const pending = readAntigravityCliUsage(
        caller.signal,
        options({ refresh: true }),
      );
      for (let i = 0; i < 20 && !release; i++) await Promise.resolve();
      const joined = readAntigravityCliUsage(undefined, options());
      caller.abort();
      await pending;
      release?.();
      await expect(joined).resolves.toMatchObject({ status: 'available' });
      expect((await readAntigravityCliUsage(undefined, options())).status).toBe(
        'available',
      );
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not trip on a clean non-billing error reply, and backs it off', async () => {
    const { options, calls } = harness([
      answer({ num_turns: 0, usage: {}, error: 'quota service down' }, 1),
      answer(antigravityUsageJsonFixture()),
    ]);
    expect(await readAntigravityCliUsage(undefined, options())).toMatchObject({
      statusReason: 'cli-exit-error',
    });
    expect(await readAntigravityCliUsage(undefined, options())).toMatchObject({
      statusReason: 'cli-exit-error',
    });
    expect(calls).toHaveLength(1);
    let clock = Date.now() + FALLBACK_SHORT_BACKOFF_MS + 1;
    expect(
      (
        await readAntigravityCliUsage(
          undefined,
          options({ now: () => clock++ }),
        )
      ).status,
    ).toBe('available');
  });

  it('carries the failure backoff end as the retry instant on fresh and held readings', async () => {
    const { options } = harness([
      answer({ num_turns: 0, usage: {}, error: 'quota service down' }, 1),
    ]);
    const fixed = { now: () => 50_000 };
    const retryAfter = 50_000 + FALLBACK_SHORT_BACKOFF_MS;
    expect(
      await readAntigravityCliUsage(undefined, options(fixed)),
    ).toMatchObject({ statusReason: 'cli-exit-error', retryAfter });
    expect(
      await readAntigravityCliUsage(undefined, options(fixed)),
    ).toMatchObject({ statusReason: 'cli-exit-error', retryAfter });
  });

  describe('a run that outlasts its window', () => {
    const killedRead = async (read: () => Promise<unknown>) => {
      const pending = read();
      await jest.advanceTimersByTimeAsync(ANTIGRAVITY_CLI_TIMEOUT_MS + 1_000);
      return pending;
    };
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('kills the run after agy own timeout and keeps the source alive', async () => {
      const { options, killTree, spawnProcess } = harness([hang]);
      expect(ANTIGRAVITY_CLI_TIMEOUT_MS).toBeGreaterThan(10_000);
      expect(ANTIGRAVITY_CLI_ARGS).toContain('10s');
      expect(
        await killedRead(() => readAntigravityCliUsage(undefined, options())),
      ).toMatchObject({ statusReason: 'cli-timeout' });
      expect(killTree).toHaveBeenCalledWith(4242);
      // The failed read is held for the kill backoff: no new process.
      expect(await readAntigravityCliUsage(undefined, options())).toMatchObject(
        { statusReason: 'cli-timeout' },
      );
      expect(spawnProcess).toHaveBeenCalledTimes(1);
    });

    it('carries the kill backoff end as the retry instant, also on held reads', async () => {
      const { options } = harness([hang]);
      const started = Date.now();
      const retryAfter =
        started +
        ANTIGRAVITY_CLI_TIMEOUT_MS +
        (ANTIGRAVITY_CLI_KILL_BACKOFF_MS[0] ?? 0);
      expect(
        await killedRead(() => readAntigravityCliUsage(undefined, options())),
      ).toMatchObject({ statusReason: 'cli-timeout', retryAfter });
      expect(await readAntigravityCliUsage(undefined, options())).toMatchObject(
        { statusReason: 'cli-timeout', retryAfter },
      );
    });

    it('retries after the kill backoff and reads the windows', async () => {
      const { options, spawnProcess, logger } = harness([
        hang,
        answer(antigravityUsageJsonFixture()),
      ]);
      await killedRead(() => readAntigravityCliUsage(undefined, options()));
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_KILL_BACKOFF_MS[0]! + 1,
      );
      const reading = await readAntigravityCliUsage(undefined, options());
      expect(reading.status).toBe('available');
      expect(reading.windows.length).toBeGreaterThan(0);
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('killed without billing evidence'),
        expect.anything(),
      );
    });

    it('grows the backoff, then disables after the maximum kills in a row', async () => {
      const { options, spawnProcess } = harness([hang]);
      for (
        let kill = 1;
        kill <= ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS;
        kill++
      ) {
        await killedRead(() => readAntigravityCliUsage(undefined, options()));
        expect(spawnProcess).toHaveBeenCalledTimes(kill);
        await jest.advanceTimersByTimeAsync(
          ANTIGRAVITY_CLI_KILL_BACKOFF_MS[1]! + 1,
        );
      }
      expect(await readAntigravityCliUsage(undefined, options())).toMatchObject(
        { sourceFailures: [{ cause: 'cli-disabled' }] },
      );
      expect(spawnProcess).toHaveBeenCalledTimes(
        ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS,
      );
    });

    it('uses the longer backoff after the second kill', async () => {
      const { options, spawnProcess } = harness([hang]);
      await killedRead(() => readAntigravityCliUsage(undefined, options()));
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_KILL_BACKOFF_MS[0]! + 1,
      );
      await killedRead(() => readAntigravityCliUsage(undefined, options()));
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_KILL_BACKOFF_MS[0]! + 1,
      );
      await readAntigravityCliUsage(undefined, options());
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    });

    it('lets a manual refresh retry after the kill-disable, and a good answer re-enables it', async () => {
      const { options, spawnProcess } = harness([
        hang,
        hang,
        hang,
        answer(antigravityUsageJsonFixture()),
      ]);
      for (let kill = 0; kill < ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS; kill++) {
        await killedRead(() =>
          readAntigravityCliUsage(undefined, options({ refresh: true })),
        );
        await jest.advanceTimersByTimeAsync(
          ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
        );
      }
      expect(await readAntigravityCliUsage(undefined, options())).toMatchObject(
        { sourceFailures: [{ cause: 'cli-disabled' }] },
      );
      expect(spawnProcess).toHaveBeenCalledTimes(
        ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS,
      );
      const refreshed = await readAntigravityCliUsage(
        undefined,
        options({ refresh: true }),
      );
      expect(refreshed.status).toBe('available');
      expect(spawnProcess).toHaveBeenCalledTimes(
        ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS + 1,
      );
      // The source works again without a refresh.
      await jest.advanceTimersByTimeAsync(ANTIGRAVITY_CLI_CACHE_MS + 1);
      expect((await readAntigravityCliUsage(undefined, options())).status).toBe(
        'available',
      );
    });

    it('does not start a refresh run faster than the refresh gap', async () => {
      const { options, spawnProcess } = harness([
        hang,
        answer(antigravityUsageJsonFixture()),
      ]);
      await killedRead(() => readAntigravityCliUsage(undefined, options()));
      // The gap runs from the end of the killed run: it has not passed yet.
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS / 2,
      );
      expect(
        await readAntigravityCliUsage(undefined, options({ refresh: true })),
      ).toMatchObject({ statusReason: 'cli-timeout' });
      expect(spawnProcess).toHaveBeenCalledTimes(1);
    });

    it('keeps the kill backoff for a normal read, but a manual refresh passes it', async () => {
      const { options, spawnProcess } = harness([
        hang,
        answer(antigravityUsageJsonFixture()),
      ]);
      await killedRead(() => readAntigravityCliUsage(undefined, options()));
      await jest.advanceTimersByTimeAsync(ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS);
      await readAntigravityCliUsage(undefined, options());
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      expect(
        (await readAntigravityCliUsage(undefined, options({ refresh: true })))
          .status,
      ).toBe('available');
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    });

    it('keeps the kill backoff when another caller waits through the timeout', async () => {
      const { options, spawnProcess } = harness([
        hang,
        answer(antigravityUsageJsonFixture()),
      ]);
      const caller = new AbortController();
      const pending = readAntigravityCliUsage(caller.signal, options());
      await jest.advanceTimersByTimeAsync(ANTIGRAVITY_CLI_TIMEOUT_MS - 1_000);
      const joined = readAntigravityCliUsage(undefined, options());
      caller.abort();
      await pending;
      await jest.advanceTimersByTimeAsync(2_000);
      await expect(joined).resolves.toMatchObject({
        statusReason: 'cli-timeout',
      });
      expect(await readAntigravityCliUsage(undefined, options())).toMatchObject(
        { statusReason: 'cli-timeout' },
      );
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_KILL_BACKOFF_MS[0]! + 1,
      );
      expect((await readAntigravityCliUsage(undefined, options())).status).toBe(
        'available',
      );
    });

    it('does not count a run stopped for too much output as a kill', async () => {
      const flood: Behaviour = (child) =>
        soon(() =>
          child.stdout.emit(
            'data',
            Buffer.alloc(ANTIGRAVITY_CLI_MAX_STDOUT_BYTES + 1, 'x'),
          ),
        );
      const { options, spawnProcess } = harness([flood, flood, flood, flood]);
      for (
        let run = 0;
        run < ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS + 1;
        run++
      ) {
        expect(
          await readAntigravityCliUsage(undefined, options({ refresh: true })),
        ).toMatchObject({ statusReason: 'cli-parse-failed' });
        await jest.advanceTimersByTimeAsync(
          ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
        );
      }
      expect(spawnProcess).toHaveBeenCalledTimes(
        ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS + 1,
      );
    });

    it('re-enables the source when a joined caller receives the refresh answer', async () => {
      const slowGood: Behaviour = (child) => {
        setTimeout(() => {
          child.stdout.emit(
            'data',
            Buffer.from(JSON.stringify(antigravityUsageJsonFixture())),
          );
          close(child, 0);
        }, 2_000);
      };
      const { options, spawnProcess } = harness([hang, hang, hang, slowGood]);
      for (let kill = 0; kill < ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS; kill++) {
        await killedRead(() =>
          readAntigravityCliUsage(undefined, options({ refresh: true })),
        );
        await jest.advanceTimersByTimeAsync(
          ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
        );
      }
      const caller = new AbortController();
      const pending = readAntigravityCliUsage(
        caller.signal,
        options({ refresh: true }),
      );
      await jest.advanceTimersByTimeAsync(500);
      const joined = readAntigravityCliUsage(undefined, options());
      caller.abort();
      await pending;
      await jest.advanceTimersByTimeAsync(2_000);
      await expect(joined).resolves.toMatchObject({ status: 'available' });
      expect((await readAntigravityCliUsage(undefined, options())).status).toBe(
        'available',
      );
      expect(spawnProcess).toHaveBeenCalledTimes(
        ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS + 1,
      );
    });

    it('disables for good when the killed run had already shown a model turn', async () => {
      const turnThenHang: Behaviour = (child) =>
        soon(() =>
          child.stdout.emit(
            'data',
            Buffer.from(
              JSON.stringify(antigravityUsageJsonFixture({ num_turns: 1 })),
            ),
          ),
        );
      const { options, spawnProcess } = harness([
        turnThenHang,
        answer(antigravityUsageJsonFixture()),
      ]);
      await killedRead(() => readAntigravityCliUsage(undefined, options()));
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
      );
      for (const refresh of [false, true])
        expect(
          await readAntigravityCliUsage(undefined, options({ refresh })),
        ).toMatchObject({ sourceFailures: [{ cause: 'cli-disabled' }] });
      expect(spawnProcess).toHaveBeenCalledTimes(1);
    });

    it('a slow first run at app start still answers inside its window, with no kill', async () => {
      const slow: Behaviour = (child) => {
        setTimeout(() => {
          child.stdout.emit(
            'data',
            Buffer.from(JSON.stringify(antigravityUsageJsonFixture())),
          );
          close(child, 0);
        }, 9_000);
      };
      const { options, killTree } = harness([slow]);
      const pending = readAntigravityCliUsage(undefined, options());
      await jest.advanceTimersByTimeAsync(9_500);
      expect((await pending).status).toBe('available');
      expect(killTree).not.toHaveBeenCalled();
    });
  });

  it('keeps the billing trip for a refresh, too', async () => {
    const { options, spawnProcess } = harness([
      answer(antigravityUsageJsonFixture({ num_turns: 1 })),
    ]);
    await readAntigravityCliUsage(undefined, options());
    expect(
      await readAntigravityCliUsage(undefined, options({ refresh: true })),
    ).toMatchObject({ sourceFailures: [{ cause: 'cli-disabled' }] });
    expect(spawnProcess).toHaveBeenCalledTimes(1);
  });

  it('spawns with the full window, never a squeezed timeout', async () => {
    jest.useFakeTimers();
    try {
      const { options, killTree } = harness([hang]);
      const pending = readAntigravityCliUsage(undefined, options());
      await jest.advanceTimersByTimeAsync(ANTIGRAVITY_CLI_TIMEOUT_MS - 100);
      expect(killTree).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(await pending).toMatchObject({ statusReason: 'cli-timeout' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('shares one process between concurrent reads and reuses the reading for the same CLI store', async () => {
    let now = 1_000_000;
    const { options, calls } = harness([answer(antigravityUsageJsonFixture())]);
    const shared = options({ now: () => now });
    const [first, second] = await Promise.all([
      readAntigravityCliUsage(undefined, shared),
      readAntigravityCliUsage(undefined, shared),
    ]);
    expect(first.status).toBe('available');
    expect(second.status).toBe('available');
    now += ANTIGRAVITY_CLI_CACHE_MS - 1;
    expect((await readAntigravityCliUsage(undefined, shared)).fetchedAt).toBe(
      1_000_000,
    );
    expect(calls).toHaveLength(1);
  });

  it("never serves one account's cached reading for another account", async () => {
    const { options, calls } = harness([answer(antigravityUsageJsonFixture())]);
    expect(
      (
        await readAntigravityCliUsage(
          undefined,
          options({ ownerKey: 'antigravity#cli-store:a' }),
        )
      ).status,
    ).toBe('available');
    expect(
      (
        await readAntigravityCliUsage(
          undefined,
          options({ ownerKey: 'antigravity#cli-store:b' }),
        )
      ).status,
    ).toBe('available');
    expect(calls).toHaveLength(2);
  });

  it('tries the next candidate when one is missing, and backs off a missing binary', async () => {
    const found = harness([notFound, answer(antigravityUsageJsonFixture())]);
    expect(
      (
        await readAntigravityCliUsage(
          undefined,
          found.options({ executables: ['agy', 'C:/agy/bin/agy.exe'] }),
        )
      ).status,
    ).toBe('available');
    expect(found.calls.map((call) => call.executable)).toEqual([
      'agy',
      'C:/agy/bin/agy.exe',
    ]);
    const missing = harness([notFound]);
    expect(
      await readAntigravityCliUsage(undefined, missing.options()),
    ).toMatchObject({ statusReason: 'cli-not-found' });
    expect(
      await readAntigravityCliUsage(undefined, missing.options()),
    ).toMatchObject({ statusReason: 'cli-not-found' });
    expect(missing.calls).toHaveLength(1);
    expect(missing.logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('disabled'),
      expect.anything(),
    );
    expect(
      await readAntigravityCliUsage(
        undefined,
        missing.options({ executables: [] }),
      ),
    ).toMatchObject({ statusReason: 'cli-not-found' });
  });

  describe('a manual refresh and the cached reading', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('runs an accepted refresh after the invalidated child settles', async () => {
      const { options, spawnProcess, killTree } = harness([
        hang,
        answer(antigravityUsageJsonFixture()),
      ]);
      const prewarm = readAntigravityCliUsage(undefined, options());
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
      );
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      const refresh = readAntigravityCliUsage(
        undefined,
        options({ refresh: true }),
      );
      await jest.advanceTimersByTimeAsync(0);
      await expect(prewarm).resolves.toMatchObject({
        statusReason: 'cli-unavailable',
      });
      await expect(refresh).resolves.toMatchObject({ status: 'available' });
      expect(killTree).toHaveBeenCalledWith(4242);
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    });

    it('honors billing evidence from a child stopped by refresh invalidation', async () => {
      const { options, spawnProcess, killTree } = harness([
        (child) => {
          killTree.mockImplementationOnce(async () => {
            child.stdout.emit(
              'data',
              Buffer.from(
                JSON.stringify({ num_turns: 1, usage: { input_tokens: 5 } }),
              ),
            );
            close(child, null);
          });
        },
      ]);
      const prewarm = readAntigravityCliUsage(undefined, options());
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
      );
      const refresh = readAntigravityCliUsage(
        undefined,
        options({ refresh: true }),
      );
      await jest.advanceTimersByTimeAsync(0);
      await prewarm;
      await expect(refresh).resolves.toMatchObject({
        sourceFailures: [{ cause: 'cli-disabled' }],
      });
      expect(spawnProcess).toHaveBeenCalledTimes(1);
    });

    it('does not restore backoff when an invalidated child returns an unparseable reply', async () => {
      let closeWithBadReply: () => void = () => undefined;
      const { options, spawnProcess } = harness([
        (child) => {
          closeWithBadReply = () => {
            child.stdout.emit('data', Buffer.from('malformed reply'));
            close(child, 0);
          };
        },
        answer(antigravityUsageJsonFixture()),
      ]);
      const prewarm = readAntigravityCliUsage(undefined, options());
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
      );
      // Queue the parse continuation before invalidation, then cancel the refresh
      // so a successful replacement cannot obscure stale backoff.
      closeWithBadReply();
      const caller = new AbortController();
      const refresh = readAntigravityCliUsage(
        caller.signal,
        options({ refresh: true }),
      );
      caller.abort();
      await jest.advanceTimersByTimeAsync(0);
      await Promise.all([prewarm, refresh]);
      await expect(
        readAntigravityCliUsage(undefined, options()),
      ).resolves.toMatchObject({ status: 'available' });
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    });

    it('bypasses the cached reading past the refresh gap, and reuses it inside the gap', async () => {
      const { options, spawnProcess } = harness([
        answer(antigravityUsageJsonFixture()),
      ]);
      expect((await readAntigravityCliUsage(undefined, options())).status).toBe(
        'available',
      );
      // Inside the refresh gap a refresh is paced like a normal read: the cache answers.
      expect(
        (await readAntigravityCliUsage(undefined, options({ refresh: true })))
          .status,
      ).toBe('available');
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
      );
      expect(ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS).toBeLessThan(
        ANTIGRAVITY_CLI_CACHE_MS,
      );
      expect(
        (await readAntigravityCliUsage(undefined, options({ refresh: true })))
          .status,
      ).toBe('available');
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    });

    it('evicts the fallback executable reading even when the PATH refresh succeeds', async () => {
      const executables = ['agy', 'C:/agy/bin/agy.exe'];
      const freshAnswer = answer(antigravityUsageJsonFixture());
      const { options, calls } = harness([
        notFound,
        freshAnswer,
        freshAnswer,
        answer({ num_turns: 0, usage: {}, error: 'quota service down' }, 1),
      ]);
      const first = readAntigravityCliUsage(
        undefined,
        options({ executables }),
      );
      await jest.advanceTimersByTimeAsync(0);
      expect((await first).status).toBe('available');
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
      );
      expect(
        (
          await readAntigravityCliUsage(
            undefined,
            options({ executables, refresh: true }),
          )
        ).status,
      ).toBe('available');
      // Discovery no longer lists the PATH executable. The install binary must run again.
      expect(
        await readAntigravityCliUsage(
          undefined,
          options({ executables: executables.slice(1) }),
        ),
      ).toMatchObject({ status: 'service-unavailable', windows: [] });
      expect(calls.map((call) => call.executable)).toEqual([
        ...executables,
        ...executables,
      ]);
    });

    it('does not replay the previous windows when the refresh run fails', async () => {
      const { options, spawnProcess } = harness([
        answer(antigravityUsageJsonFixture()),
        answer({ num_turns: 0, usage: {}, error: 'quota service down' }, 1),
      ]);
      expect((await readAntigravityCliUsage(undefined, options())).status).toBe(
        'available',
      );
      await jest.advanceTimersByTimeAsync(
        ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS + 1,
      );
      expect(
        await readAntigravityCliUsage(undefined, options({ refresh: true })),
      ).toMatchObject({
        status: 'service-unavailable',
        statusReason: 'cli-exit-error',
        windows: [],
      });
      // The next normal read, still inside the old reading's cache time, does not get it back.
      expect(await readAntigravityCliUsage(undefined, options())).toMatchObject(
        {
          status: 'service-unavailable',
          statusReason: 'cli-exit-error',
          windows: [],
        },
      );
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    });
  });

  describe('a run cancelled by its owner (prewarm teardown)', () => {
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 20; i++)
        await new Promise((resolve) => setImmediate(resolve));
    };
    const started = async (spawnProcess: jest.Mock): Promise<void> => {
      for (let i = 0; i < 50 && spawnProcess.mock.calls.length === 0; i++)
        await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(1);
    };

    it('starts nothing for an already-aborted prewarm', async () => {
      const owner = new AbortController();
      owner.abort();
      prewarmAntigravityCliUsage(
        createMockLogger() as Partial<Logger> as Logger,
        owner.signal,
      );
      await settle();
      expect(jest.mocked(nodeSpawn)).not.toHaveBeenCalled();
    });

    it('kills the child, removes its directory and counts no kill when aborted mid-run', async () => {
      const { options, spawnProcess, killTree, temporaryCwd, logger } = harness(
        [hang, answer(antigravityUsageJsonFixture())],
      );
      const owner = new AbortController();
      const pending = readAntigravityCliUsage(owner.signal, options());
      await started(spawnProcess);
      owner.abort();
      expect(await pending).toMatchObject({ statusReason: 'cli-unavailable' });
      await settle();
      expect(killTree).toHaveBeenCalledWith(4242);
      expect(temporaryCwd.remove).toHaveBeenCalledWith('fake-agy-usage-cwd');
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.stringContaining('killed'),
        expect.anything(),
      );
      // No kill backoff: the next read runs agy at once.
      expect((await readAntigravityCliUsage(undefined, options())).status).toBe(
        'available',
      );
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    });

    it('still trips the breaker when the cancelled run had shown a model turn', async () => {
      const billedThenHang: Behaviour = (child) =>
        soon(() =>
          child.stdout.emit(
            'data',
            Buffer.from(
              JSON.stringify({ num_turns: 1, usage: { input_tokens: 5 } }),
            ),
          ),
        );
      const { options, spawnProcess } = harness([
        billedThenHang,
        answer(antigravityUsageJsonFixture()),
      ]);
      const owner = new AbortController();
      const pending = readAntigravityCliUsage(
        owner.signal,
        options({ runSignal: owner.signal }),
      );
      await started(spawnProcess);
      await settle();
      owner.abort();
      await pending;
      await settle();
      expect(
        await readAntigravityCliUsage(undefined, options({ refresh: true })),
      ).toMatchObject({ sourceFailures: [{ cause: 'cli-disabled' }] });
      expect(spawnProcess).toHaveBeenCalledTimes(1);
    });

    it('keeps directory preparation alive for a joined reader after prewarm teardown', async () => {
      const { options, spawnProcess, temporaryCwd } = harness([
        answer(antigravityUsageJsonFixture()),
      ]);
      let finishCreation: (cwd: string) => void = () => undefined;
      temporaryCwd.create.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishCreation = resolve;
          }),
      );
      const owner = new AbortController();
      const prewarm = readAntigravityCliUsage(owner.signal, options());
      const joined = readAntigravityCliUsage(undefined, options());
      await settle();
      owner.abort();
      await expect(prewarm).resolves.toMatchObject({
        statusReason: 'cli-unavailable',
      });
      expect(spawnProcess).not.toHaveBeenCalled();
      finishCreation('shared-agy-usage-cwd');
      await expect(joined).resolves.toMatchObject({ status: 'available' });
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      await settle();
      expect(temporaryCwd.remove).toHaveBeenCalledWith('shared-agy-usage-cwd');
    });

    it('trips the breaker for billing output delivered after abort and before close', async () => {
      const { options, spawnProcess, killTree, logger } = harness([
        (child) => {
          killTree.mockImplementationOnce(async () => {
            child.stdout.emit(
              'data',
              Buffer.from(
                JSON.stringify({ num_turns: 1, usage: { input_tokens: 5 } }),
              ),
            );
            close(child, null);
          });
        },
      ]);
      const owner = new AbortController();
      const prewarm = readAntigravityCliUsage(
        owner.signal,
        options({ runSignal: owner.signal }),
      );
      await started(spawnProcess);
      owner.abort();
      await prewarm;
      expect(
        await readAntigravityCliUsage(undefined, options({ refresh: true })),
      ).toMatchObject({ sourceFailures: [{ cause: 'cli-disabled' }] });
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.stringContaining('killed'),
        expect.anything(),
      );
    });

    it('keeps timeout kill backoff when the owner aborts during termination', async () => {
      jest.useFakeTimers();
      try {
        const { options, spawnProcess, logger } = harness([hang]);
        const owner = new AbortController();
        const pending = readAntigravityCliUsage(
          undefined,
          options({ runSignal: owner.signal }),
        );
        await jest.advanceTimersByTimeAsync(0);
        expect(spawnProcess).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(ANTIGRAVITY_CLI_TIMEOUT_MS);
        owner.abort();
        expect(await pending).toMatchObject({ statusReason: 'cli-timeout' });
        expect(logger.warn).toHaveBeenCalledWith(
          expect.stringContaining('killed without billing'),
          expect.anything(),
        );
        expect(
          await readAntigravityCliUsage(undefined, options()),
        ).toMatchObject({ statusReason: 'cli-timeout' });
        expect(spawnProcess).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('keeps the shared child alive when the prewarm caller cancels', async () => {
      let finish: () => void = () => undefined;
      const { options, spawnProcess, killTree } = harness([
        (child) => {
          finish = () => answer(antigravityUsageJsonFixture())(child);
        },
      ]);
      const owner = new AbortController();
      const prewarm = readAntigravityCliUsage(
        owner.signal,
        options({ runSignal: owner.signal }),
      );
      await started(spawnProcess);
      const joined = readAntigravityCliUsage(undefined, options());
      owner.abort();
      await expect(prewarm).resolves.toMatchObject({
        statusReason: 'cli-unavailable',
      });
      expect(killTree).not.toHaveBeenCalled();
      finish();
      await expect(joined).resolves.toMatchObject({ status: 'available' });
      expect(spawnProcess).toHaveBeenCalledTimes(1);
    });
  });
});

describe('agy process inputs', () => {
  it('Windows: the first agy.exe on PATH, then the install directory; a .cmd shim is skipped', () => {
    const files = new Set([
      'C:\\tools\\agy.exe',
      'C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.exe',
    ]);
    expect(
      antigravityCliCandidates(
        {
          Path: 'C:\\shims;"C:\\tools"',
          LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
        },
        'win32',
        (path) => files.has(path),
      ),
    ).toEqual([
      'C:\\tools\\agy.exe',
      'C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.exe',
    ]);
    // Only agy.cmd in C:\shims: nothing that runs without a shell.
    expect(
      antigravityCliCandidates(
        { PATH: 'C:\\shims' },
        'win32',
        (path) => path === 'C:\\shims\\agy.cmd',
      ),
    ).toEqual([]);
    expect(antigravityCliCandidates({}, 'linux', () => true)).toEqual(['agy']);
  });

  it('forwards only the allow-listed environment, without API keys or ADC', () => {
    expect(
      antigravityCliEnv(
        {
          Path: 'p',
          SystemRoot: 'C:\\Windows',
          HOME: '/h',
          PTAH_SESSION_ID: 's',
          ANTHROPIC_API_KEY: 'k',
          GEMINI_API_KEY: 'k',
          GOOGLE_API_KEY: 'k',
          GOOGLE_APPLICATION_CREDENTIALS: '/adc.json',
          GOOGLE_CLOUD_PROJECT: 'p',
        },
        'linux',
      ),
    ).toEqual({ Path: 'p', SystemRoot: 'C:\\Windows', HOME: '/h' });
  });

  it('pins the Windows child home to the profile home', () => {
    expect(
      antigravityCliEnv(
        {
          Path: 'p',
          HOME: 'C:\\isolated',
          USERPROFILE: 'C:\\Users\\dev',
          HOMEDRIVE: 'C:',
          HOMEPATH: '\\Users\\dev',
          APPDATA: 'C:\\Users\\dev\\AppData\\Roaming',
          LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
          XDG_RUNTIME_DIR: 'C:\\run',
        },
        'win32',
      ),
    ).toEqual({
      Path: 'p',
      HOME: 'C:\\isolated',
      USERPROFILE: 'C:\\isolated',
      HOMEDRIVE: 'C:',
      HOMEPATH: '\\isolated',
      APPDATA: 'C:\\Users\\dev\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
      XDG_RUNTIME_DIR: 'C:\\run',
    });
  });

  it('drops config directories outside the home and keeps the ones inside it', () => {
    expect(
      antigravityCliEnv(
        {
          HOME: '/isolated',
          XDG_CONFIG_HOME: '/real/.config',
          XDG_DATA_HOME: '/isolated/data',
          // A descendant whose name merely starts with dots is still inside.
          XDG_CACHE_HOME: '/isolated/..cache',
          // Parent traversal and a sibling prefix are not.
          XDG_STATE_HOME: '/isolated/../real/state',
          XDG_RUNTIME_DIR: '/run/user/1000',
          ANTIGRAVITY_HOME: '/real/.gemini',
        },
        'linux',
      ),
    ).toEqual({
      HOME: '/isolated',
      XDG_DATA_HOME: '/isolated/data',
      XDG_CACHE_HOME: '/isolated/..cache',
      XDG_RUNTIME_DIR: '/run/user/1000',
    });
  });

  it('drops profile-location overrides that escape the isolated home through symlinks', () => {
    const root = realpathSync.native(
      mkdtempSync(join(tmpdir(), 'agy-env-symlink-')),
    );
    try {
      const home = join(root, 'home');
      const outside = join(root, 'outside');
      const inside = join(home, 'inside-target');
      mkdirSync(inside, { recursive: true, mode: 0o700 });
      mkdirSync(outside, { recursive: true });
      const dirType = process.platform === 'win32' ? 'junction' : 'dir';
      symlinkSync(outside, join(home, '..config'), dirType);
      symlinkSync(outside, join(home, 'escape'), dirType);
      symlinkSync(inside, join(home, '..local'), dirType);
      symlinkSync(join(outside, 'missing'), join(home, '..dangling'), dirType);

      expect(
        antigravityCliEnv({
          HOME: home,
          XDG_CONFIG_HOME: join(home, '..config'),
          XDG_DATA_HOME: join(home, '..config', 'nonexistent'),
          XDG_STATE_HOME: `${home}${sep}escape${sep}..${sep}inside`,
          XDG_CACHE_HOME: join(home, '..dangling'),
          ANTIGRAVITY_HOME: join(home, '..local'),
        }),
      ).toEqual({
        HOME: home,
        ...(process.platform === 'win32' && /^[A-Za-z]:/.test(home)
          ? {
              USERPROFILE: home,
              HOMEDRIVE: home.slice(0, 2),
              HOMEPATH: home.slice(2) || '\\',
            }
          : {}),
        ANTIGRAVITY_HOME: join(home, '..local'),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Antigravity evidence at the process boundary', () => {
  it.each([
    'directory-link',
    'file-link',
    'directory-marker',
    'malformed',
  ] as const)('does not spawn with %s evidence', async (kind) => {
    const profile = join(evidenceHome, '.gemini');
    const marker = join(profile, 'google_accounts.json');
    const foreign = mkdtempSync(join(tmpdir(), 'agy-foreign-'));
    const dirType = process.platform === 'win32' ? 'junction' : 'dir';
    try {
      writeFileSync(
        join(foreign, 'google_accounts.json'),
        JSON.stringify({ active: 'foreign-synthetic-account' }),
      );
      if (kind === 'directory-link') {
        rmSync(profile, { recursive: true });
        symlinkSync(foreign, profile, dirType);
      } else {
        rmSync(marker);
        if (kind === 'file-link')
          symlinkSync(join(foreign, 'google_accounts.json'), marker, 'file');
        if (kind === 'directory-marker') mkdirSync(marker);
        if (kind === 'malformed') writeFileSync(marker, '{');
      }
      const h = harness([answer(antigravityUsageJsonFixture())]);
      const reading = await readAntigravityCliUsage(
        undefined,
        h.options({ env: { HOME: evidenceHome } }),
      );
      expect(reading).toMatchObject({ status: 'no-usage-source', windows: [] });
      expect(h.spawnProcess).not.toHaveBeenCalled();
    } finally {
      rmSync(foreign, { recursive: true, force: true });
    }
  });

  it('rechecks profile evidence after working-directory creation yields', async () => {
    const h = harness([answer(antigravityUsageJsonFixture())]);
    h.temporaryCwd.create.mockImplementation(async () => {
      await Promise.resolve();
      rmSync(join(evidenceHome, '.gemini', 'google_accounts.json'));
      return 'fake-agy-usage-cwd';
    });
    expect(
      await readAntigravityCliUsage(
        undefined,
        h.options({ env: { HOME: evidenceHome } }),
      ),
    ).toMatchObject({ status: 'no-usage-source', windows: [] });
    expect(h.spawnProcess).not.toHaveBeenCalled();
  });

  it('drops an override swapped to a foreign link during working-directory creation', async () => {
    const h = harness([answer(antigravityUsageJsonFixture())]);
    const override = join(evidenceHome, 'config');
    const foreign = mkdtempSync(join(tmpdir(), 'agy-foreign-config-'));
    mkdirSync(override);
    h.temporaryCwd.create.mockImplementation(async () => {
      await Promise.resolve();
      rmSync(override, { recursive: true });
      symlinkSync(
        foreign,
        override,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      return 'fake-agy-usage-cwd';
    });
    try {
      await readAntigravityCliUsage(
        undefined,
        h.options({ env: { HOME: evidenceHome, XDG_CONFIG_HOME: override } }),
      );
      expect(h.calls[0]?.options.env?.['XDG_CONFIG_HOME']).toBeUndefined();
      expect(h.spawnProcess).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(foreign, { recursive: true, force: true });
    }
  });
});

describe('Antigravity failure settlement after sign-out', () => {
  it('fails closed without a named home', async () => {
    const h = harness([answer(antigravityUsageJsonFixture())]);
    expect(
      await readAntigravityCliUsage(undefined, h.options({ env: {} })),
    ).toMatchObject({ status: 'no-usage-source', windows: [] });
    expect(h.spawnProcess).not.toHaveBeenCalled();
  });

  it('rechecks evidence when a deferred child times out and ignores late output', async () => {
    jest.useFakeTimers();
    let child: FakeChild | undefined;
    const h = harness([
      (spawned) => {
        child = spawned;
      },
    ]);
    try {
      const pending = readAntigravityCliUsage(undefined, h.options());
      await jest.advanceTimersByTimeAsync(0);
      expect(h.spawnProcess).toHaveBeenCalledTimes(1);
      rmSync(join(evidenceHome, '.gemini', 'google_accounts.json'));
      await jest.advanceTimersByTimeAsync(ANTIGRAVITY_CLI_TIMEOUT_MS + 1000);
      expect(await pending).toMatchObject({
        status: 'no-usage-source',
        windows: [],
      });
      child?.stdout.emit(
        'data',
        Buffer.from(JSON.stringify(antigravityUsageJsonFixture())),
      );
      expect(
        await readAntigravityCliUsage(undefined, h.options()),
      ).toMatchObject({ status: 'no-usage-source', windows: [] });
      expect(h.spawnProcess).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
