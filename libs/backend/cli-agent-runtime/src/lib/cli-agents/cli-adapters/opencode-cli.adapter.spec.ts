/**
 * OpencodeCliAdapter Unit Tests
 *
 * The adapter spawns the `opencode` binary in `run --format json` mode and
 * parses JSONL events from stdout. Tests mock cli-adapter.utils (spawnCli /
 * resolveCliPath / probeCliVersion), fs (existsSync — keeps the Windows
 * native-binary fallback inert) and fs/promises (opencode.json read/write) so
 * no real process or disk write happens. Covers: detect() (installed/not),
 * listModels() parsing, runSdk() arg construction, JSONL→segment mapping for
 * text / tool_use (bash + generic) / step_finish / error, session-id capture,
 * and MCP config read-merge-write.
 */
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';

interface FakeChildControls {
  stdout: PassThrough;
  stderr: PassThrough;
  emitClose: (code: number | null, signal?: NodeJS.Signals | null) => void;
  emitError: (err: Error) => void;
  killed: boolean;
  kill: jest.Mock;
  child: EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    stdin: { end: jest.Mock; write: jest.Mock };
    kill: jest.Mock;
    killed: boolean;
    pid: number;
    whenSpawned: Promise<number | null>;
  };
}

/** A stable fake PID so abort handlers route through killProcessTree(pid). */
const FAKE_PID = 4242;

function createFakeChild(): FakeChildControls {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.setEncoding('utf8');
  stderr.setEncoding('utf8');

  const emitter = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    stdin: { end: jest.Mock; write: jest.Mock };
    kill: jest.Mock;
    killed: boolean;
    pid: number;
    whenSpawned: Promise<number | null>;
  };
  emitter.stdout = stdout;
  emitter.stderr = stderr;
  emitter.stdin = { end: jest.fn(), write: jest.fn() };
  emitter.pid = FAKE_PID;
  emitter.whenSpawned = Promise.resolve(FAKE_PID);
  emitter.killed = false;
  emitter.kill = jest.fn((_signal?: string) => {
    emitter.killed = true;
    return true;
  });

  return {
    stdout,
    stderr,
    emitClose: (code, signal) => emitter.emit('close', code, signal ?? null),
    emitError: (err) => emitter.emit('error', err),
    get killed() {
      return emitter.killed;
    },
    kill: emitter.kill,
    child: emitter,
  };
}

let currentChild: FakeChildControls | null = null;

const mockSpawnCli = jest.fn();
/** Receives the `run --help` probes, so `mockSpawnCli` sees only real spawns. */
const mockHelpProbe = jest.fn();
const mockResolveCliPath = jest.fn();
const mockProbeCliVersion = jest.fn();
const mockKillProcessTree = jest.fn();

/** `opencode run --help` flag lines as printed by opencode 2.0.12. */
const V2_RUN_HELP = [
  '  --standalone            Run with a private server instead of the background service',
  '  --print-logs            Print logs to stderr (server logs require --standalone)',
].join('\n');

/** A probe child that prints `stdout`, then closes with `code`. */
function helpProbeChild(stdout: string, code = 0): FakeChildControls['child'] {
  const fake = createFakeChild();
  setImmediate(() => {
    fake.stdout.write(stdout);
    setImmediate(() => fake.emitClose(code));
  });
  return fake.child;
}

jest.mock('./cli-adapter.utils', () => {
  const actual = jest.requireActual<typeof import('./cli-adapter.utils')>(
    './cli-adapter.utils',
  );
  return {
    ...actual,
    spawnCli: (...args: unknown[]) =>
      (args[1] as string[]).includes('--help')
        ? mockHelpProbe(...args)
        : mockSpawnCli(...args),
    resolveCliPath: (...args: unknown[]) => mockResolveCliPath(...args),
    probeCliVersion: (...args: unknown[]) => mockProbeCliVersion(...args),
  };
});

jest.mock('@ptah-extension/platform-core', () => {
  const actual = jest.requireActual<
    typeof import('@ptah-extension/platform-core')
  >('@ptah-extension/platform-core');
  return {
    ...actual,
    killProcessTree: (...args: unknown[]) => mockKillProcessTree(...args),
  };
});

const mockExistsSync = jest.fn();

jest.mock('fs', () => {
  const actual = jest.requireActual<typeof import('fs')>('fs');
  return {
    ...actual,
    existsSync: (...args: unknown[]) => mockExistsSync(...args),
  };
});

const mockReadFile = jest.fn();
const mockWriteFile = jest.fn();

jest.mock('fs/promises', () => ({
  readFile: (...args: unknown[]) => mockReadFile(...args),
  writeFile: (...args: unknown[]) => mockWriteFile(...args),
}));

import path from 'path';
import {
  OPENCODE_ONE_FILE_TEXT,
  OpencodeCliAdapter,
  resolveOpencodeNativeBinary,
} from './opencode-cli.adapter';
import type { CliCommandOptions, SdkHandle } from './cli-adapter.interface';
import { bestMessagingCapability } from './cli-adapter.interface';
import { laneTurnInputContractViolations } from '../testing/lane-turn-input-contract';
import type {
  AgentRoleDefinition,
  CliOutputSegment,
} from '@ptah-extension/shared';
import { buildTaskPrompt, renderRoleBlock } from './cli-adapter.utils';
import { resolveCliLanePolicy } from '../cli-lane-policy-resolver';
import {
  resetSharedAmbientEnvSeedForTests,
  sharedAmbientEnvSeed,
} from '@ptah-extension/agent-sdk';

/** Drain a handle's raw output + structured segments into arrays. */
function collect(handle: SdkHandle): {
  output: string[];
  segments: CliOutputSegment[];
} {
  const output: string[] = [];
  const segments: CliOutputSegment[] = [];
  handle.onOutput((data) => output.push(data));
  handle.onSegment?.((seg) => segments.push(seg));
  return { output, segments };
}

/** Flush a pending microtask so async setup inside runSdk settles. */
const flush = () => Promise.resolve();

describe('OpencodeCliAdapter', () => {
  let adapter: OpencodeCliAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
    currentChild = null;
    mockSpawnCli.mockImplementation(() => {
      currentChild = createFakeChild();
      return currentChild.child;
    });
    mockHelpProbe.mockImplementation(() => helpProbeChild(V2_RUN_HELP));
    // Keep the Windows native-binary fallback inert: no candidate exists.
    mockExistsSync.mockReturnValue(false);
    // Default: no opencode.json on disk.
    mockReadFile.mockRejectedValue(new Error('missing'));
    mockWriteFile.mockResolvedValue(undefined);
    adapter = new OpencodeCliAdapter();
  });

  it('advertises an empty effort list for routing', () => {
    expect(adapter.laneEfforts()).toEqual([]);
  });

  describe('detect()', () => {
    it('reports installed when resolveCliPath finds the binary', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      mockProbeCliVersion.mockResolvedValue('opencode 0.4.2');

      const result = await adapter.detect();
      expect(result.cli).toBe('opencode');
      expect(result.installed).toBe(true);
      expect(result.path).toBe('/usr/local/bin/opencode');
      expect(result.version).toBe('opencode 0.4.2');
      expect(result.messagingMode).toBe('queue');
    });

    it('reports NOT installed when resolveCliPath returns null', async () => {
      mockResolveCliPath.mockResolvedValue(null);
      const result = await adapter.detect();
      expect(result.installed).toBe(false);
    });
  });

  describe('listModels()', () => {
    it('tree-kills the model probe once on timeout', async () => {
      // The worker has not forwarded exit; the fake child deliberately emits no exit event.
      jest.useFakeTimers();
      const realPlatform = process.platform;
      Object.defineProperty(process, 'platform', {
        value: 'linux',
        configurable: true,
      });
      try {
        mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
        const models = adapter.listModels();
        await jest.advanceTimersByTimeAsync(8000);
        expect(await models).toEqual([]);
        expect(mockKillProcessTree).toHaveBeenCalledTimes(1);
        expect(mockKillProcessTree).toHaveBeenCalledWith(
          FAKE_PID,
          'SIGTERM',
          undefined,
          { groupOnly: process.platform !== 'win32' },
        );
        expect(
          mockSpawnCli.mock.calls.at(-1)?.[2]?.windowsJobPolicy ?? 'no-job',
        ).toBe('no-job');
        expect(mockSpawnCli).toHaveBeenCalledWith(
          '/usr/local/bin/opencode',
          ['models'],
          expect.objectContaining({ detached: true }),
        );
        expect(currentChild?.kill).not.toHaveBeenCalled();
      } finally {
        Object.defineProperty(process, 'platform', {
          value: realPlatform,
          configurable: true,
        });
        jest.useRealTimers();
      }
    });
    it('parses `opencode models` stdout into provider/model ids', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const models = adapter.listModels();

      await flush();
      currentChild?.stdout.write(
        'anthropic/claude-sonnet-4-5\nopenai/gpt-4o\n\n',
      );
      currentChild?.emitClose(0);

      expect(await models).toEqual([
        {
          id: 'anthropic/claude-sonnet-4-5',
          name: 'anthropic/claude-sonnet-4-5',
        },
        { id: 'openai/gpt-4o', name: 'openai/gpt-4o' },
      ]);
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      const [, argsArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(argsArg).toEqual(['models']);
    });

    it('retries once and returns parsed model list when a cold first probe exits 0 with empty stdout', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const modelsPromise = adapter.listModels();

      // First probe: cold background service starts, exits 0 with empty stdout.
      await flush();
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      currentChild?.emitClose(0);

      // Second probe: warm server answers with model list.
      await flush();
      expect(mockSpawnCli).toHaveBeenCalledTimes(2);
      currentChild?.stdout.write(
        'anthropic/claude-sonnet-4-5\nopenai/gpt-4o\n',
      );
      currentChild?.emitClose(0);

      const models = await modelsPromise;
      expect(models).toEqual([
        {
          id: 'anthropic/claude-sonnet-4-5',
          name: 'anthropic/claude-sonnet-4-5',
        },
        { id: 'openai/gpt-4o', name: 'openai/gpt-4o' },
      ]);
    });

    it('returns an empty list when two consecutive probes produce no output without looping', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const modelsPromise = adapter.listModels();

      // First probe: exit 0, empty stdout
      await flush();
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      currentChild?.emitClose(0);

      // Second probe: exit 0, empty stdout
      await flush();
      expect(mockSpawnCli).toHaveBeenCalledTimes(2);
      currentChild?.emitClose(0);

      const models = await modelsPromise;
      expect(models).toEqual([]);
      expect(mockSpawnCli).toHaveBeenCalledTimes(2);
    });

    it.each([1, 2])(
      'rejects partial stdout from failed attempt %i',
      async (attempt) => {
        mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
        const modelsPromise = adapter.listModels();

        await flush();
        if (attempt === 2) {
          currentChild?.emitClose(0);
          await flush();
        }
        currentChild?.stdout.write('anthropic/claude-sonnet-4-5\n');
        currentChild?.emitClose(1);

        expect(await modelsPromise).toEqual([]);
        expect(mockSpawnCli).toHaveBeenCalledTimes(attempt);
      },
    );

    it('does not retry when the probe encounters a spawn error', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const modelsPromise = adapter.listModels();

      await flush();
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      currentChild?.emitError(new Error('spawn ENOENT'));

      const models = await modelsPromise;
      expect(models).toEqual([]);
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
    });

    it('does not retry when the probe exits with a non-zero code', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const modelsPromise = adapter.listModels();

      await flush();
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      currentChild?.emitClose(1);

      const models = await modelsPromise;
      expect(models).toEqual([]);
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
    });
  });

  describe('ensureTokensFresh()', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
      // Clear any provider API keys that might be set in the ambient environment.
      for (const key of [
        'ANTHROPIC_API_KEY',
        'OPENAI_API_KEY',
        'OPENROUTER_API_KEY',
        'GOOGLE_GENERATIVE_AI_API_KEY',
        'GEMINI_API_KEY',
        'GROQ_API_KEY',
        'MISTRAL_API_KEY',
        'DEEPSEEK_API_KEY',
        'XAI_API_KEY',
      ]) {
        delete process.env[key];
      }
      // The verdict now reads the composed lane base, whose provider half
      // comes from the ambient seed rather than live `process.env` (#1715,
      // B9 + the CodeRabbit refinement on PR #1723). The seed captures once
      // per process, so without this reset these tests would depend on
      // whichever earlier test happened to trigger the capture.
      resetSharedAmbientEnvSeedForTests();
    });

    afterEach(() => {
      process.env = { ...originalEnv };
      resetSharedAmbientEnvSeedForTests();
    });

    it('returns true when opencode auth list reports stored credentials', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const freshPromise = adapter.ensureTokensFresh();

      await flush();
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      const [, args] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(args).toEqual(['auth', 'list']);

      currentChild?.stdout.write('OpenCode  Default  stored\n');
      currentChild?.emitClose(0);

      const result = await freshPromise;
      expect(result).toBe(true);
    });

    it('returns false when opencode auth list reports no authenticated integrations', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const freshPromise = adapter.ensureTokensFresh();

      await flush();
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      currentChild?.stdout.write('No authenticated integrations\n');
      currentChild?.emitClose(0);

      const result = await freshPromise;
      expect(result).toBe(false);
    });

    it('returns true when auth list reports no authenticated integrations but a provider env var is present', async () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const freshPromise = adapter.ensureTokensFresh();

      await flush();
      currentChild?.stdout.write('No authenticated integrations\n');
      currentChild?.emitClose(0);

      const result = await freshPromise;
      expect(result).toBe(true);
    });

    it('returns true for a user export AuthManager has since deleted from process.env', async () => {
      // The CodeRabbit finding on PR #1723: `clearAllAuthEnvVars` deletes the
      // user's own key from the live environment on every configuration, and
      // the ambient seed restores it for the child. A verdict read from
      // `process.env` therefore said "signed out" for a lane that was about
      // to receive a working credential.
      process.env['ANTHROPIC_API_KEY'] = 'user-exported-key';
      sharedAmbientEnvSeed(); // the host captures at startup...
      delete process.env['ANTHROPIC_API_KEY']; // ...then a configure wipes it
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const freshPromise = adapter.ensureTokensFresh();

      await flush();
      currentChild?.stdout.write('No authenticated integrations\n');
      currentChild?.emitClose(0);

      expect(await freshPromise).toBe(true);
    });

    it('returns false for a provider value Ptah wrote, which no lane receives', async () => {
      // The other direction: a value that appeared after the capture is one
      // Ptah wrote for some other provider, `cliLaneBaseEnv` strips it, and
      // the child never sees it — so it must not count as a sign-in either.
      sharedAmbientEnvSeed(); // capture an environment without the key
      process.env['OPENROUTER_API_KEY'] = 'ptah-wrote-this';
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const freshPromise = adapter.ensureTokensFresh();

      await flush();
      currentChild?.stdout.write('No authenticated integrations\n');
      currentChild?.emitClose(0);

      expect(await freshPromise).toBe(false);
    });

    it('returns false when auth list fails and no provider env var is present', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const freshPromise = adapter.ensureTokensFresh();

      await flush();
      currentChild?.emitError(new Error('spawn error'));

      const result = await freshPromise;
      expect(result).toBe(false);
    });

    it('returns true for a key stored in Ptah, which is no longer in process.env', async () => {
      // The regression this guards: `llm:setApiKey` used to write the key into
      // the host env, so the fallback above saw it. B7 removed that write and
      // `runSdk` delivers the key per lane instead — but this verdict drives
      // the UI's sign-in state, so reading only `process.env` would report a
      // lane as signed out while its child authenticates perfectly well.
      const withSecrets = new OpencodeCliAdapter(
        undefined,
        undefined,
        undefined,
        {
          getProviderKey: jest.fn(async () => 'sk-or-stored'),
        },
      );
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const freshPromise = withSecrets.ensureTokensFresh();

      await flush();
      currentChild?.stdout.write('No authenticated integrations\n');
      currentChild?.emitClose(0);

      expect(await freshPromise).toBe(true);
    });

    it('returns false when no key is stored and none is exported', async () => {
      const withSecrets = new OpencodeCliAdapter(
        undefined,
        undefined,
        undefined,
        {
          getProviderKey: jest.fn(async () => undefined),
        },
      );
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      const freshPromise = withSecrets.ensureTokensFresh();

      await flush();
      currentChild?.stdout.write('No authenticated integrations\n');
      currentChild?.emitClose(0);

      expect(await freshPromise).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // The stored OpenRouter key travels in this lane's own spawn env.
  //
  // GitHub issue #1715, decision O-6: `llm:setApiKey` used to write the key
  // into the host's `process.env`, so this lane got it only because every
  // child inherits the host env — and so did every unrelated lane. The global
  // write is gone, so the delivery has to be explicit here or the capability
  // would be lost.
  // ---------------------------------------------------------------------------

  describe('runSdk() — stored provider key delivery', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };

    const spawnEnv = (): NodeJS.ProcessEnv =>
      mockSpawnCli.mock.calls[0][2].env as NodeJS.ProcessEnv;

    async function runWith(
      getProviderKey: jest.Mock<Promise<string | undefined>, [string]>,
    ): Promise<void> {
      const withSecrets = new OpencodeCliAdapter(
        undefined,
        undefined,
        undefined,
        { getProviderKey },
      );
      const handle = await withSecrets.runSdk(baseOptions);
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;
    }

    it('passes the stored OpenRouter key to the child', async () => {
      const getProviderKey = jest.fn<Promise<string | undefined>, [string]>(
        async () => 'sk-or-stored',
      );

      await runWith(getProviderKey);

      expect(getProviderKey).toHaveBeenCalledWith('openrouter');
      expect(spawnEnv()['OPENROUTER_API_KEY']).toBe('sk-or-stored');
    });

    it('never passes Ptah’s Anthropic key, which stays out by default', async () => {
      // O-5: forwarding the user's Anthropic credential to a third-party CLI
      // is the removal Gate 2 kept out. Only the lane's own provider key
      // travels, so a stored Anthropic key must not be requested or sent.
      const getProviderKey = jest.fn<Promise<string | undefined>, [string]>(
        async (id) => (id === 'openrouter' ? 'sk-or-stored' : 'sk-ant-stored'),
      );

      await runWith(getProviderKey);

      expect(getProviderKey).toHaveBeenCalledTimes(1);
      expect(getProviderKey).not.toHaveBeenCalledWith('anthropic');
      expect(spawnEnv()['ANTHROPIC_API_KEY']).toBeUndefined();
    });

    it('omits the variable entirely when no key is stored', async () => {
      // An empty value is worse than no value: opencode reads a present
      // variable as a configured credential and would fail authenticating
      // instead of falling back to its own.
      const getProviderKey = jest.fn<Promise<string | undefined>, [string]>(
        async () => '   ',
      );

      await runWith(getProviderKey);

      expect(spawnEnv()).not.toHaveProperty('OPENROUTER_API_KEY');
    });

    it('spawns with no provider key when no secret reader is supplied', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;

      expect(spawnEnv()).not.toHaveProperty('OPENROUTER_API_KEY');
    });
  });

  describe('runSdk() — launch check', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };

    it('spawns no child when the grant starts during setup', async () => {
      const grant = { active: false };
      const refusal = new Error('desktop grant active');
      const checkLaunch = jest.fn(() => {
        if (grant.active) throw refusal;
      });
      // The stored key read is one of the setup awaits before the spawn.
      const getProviderKey = jest.fn<Promise<string | undefined>, [string]>(
        async () => {
          grant.active = true;
          return undefined;
        },
      );
      const withSecrets = new OpencodeCliAdapter(
        undefined,
        undefined,
        undefined,
        { getProviderKey },
      );

      await expect(
        withSecrets.runSdk({ ...baseOptions, checkLaunch }),
      ).rejects.toBe(refusal);
      expect(getProviderKey).toHaveBeenCalled();
      expect(checkLaunch).toHaveBeenCalledTimes(1);
      expect(mockSpawnCli).not.toHaveBeenCalled();
    });

    it('spawns the first turn when no grant is active at launch', async () => {
      const checkLaunch = jest.fn();
      const handle = await adapter.runSdk({ ...baseOptions, checkLaunch });
      collect(handle);
      expect(checkLaunch).toHaveBeenCalledTimes(1);
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      currentChild?.emitClose(0);
      await handle.done;
    });
  });

  describe('runSdk() — argument construction', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };

    it('spawns run --format json without implicit approval and with the prompt LAST', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;

      const [binaryArg, argsArg] = mockSpawnCli.mock.calls[0] as [
        string,
        string[],
      ];
      expect(binaryArg).toBe('opencode');
      expect(argsArg.slice(0, 3)).toEqual(['run', '--format', 'json']);
      expect(argsArg).not.toContain('--auto');
      expect(argsArg[argsArg.length - 1]).toContain('Do the thing');
      expect(
        argsArg[argsArg.length - 1].match(
          /Lane policy id: ptah-lane-policy-v2/g,
        ),
      ).toHaveLength(1);
    });

    /**
     * `opencode run` has no working-directory flag. Passing `--dir` made
     * opencode 2.0.11 exit 1 with `Unrecognized flag: --dir in command
     * opencode run` before producing a single line of output, so every lane
     * failed at spawn. The directory travels as the spawn's `cwd` instead,
     * which `run` honours.
     */
    it('passes the working directory as cwd and never as a --dir flag', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;

      const [, argsArg, spawnOptions] = mockSpawnCli.mock.calls[0] as [
        string,
        string[],
        { cwd?: string },
      ];
      expect(argsArg).not.toContain('--dir');
      expect(spawnOptions.cwd).toBe('/proj');
    });

    it('adds --model when a model is provided', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        model: 'anthropic/claude-sonnet-4-5',
      });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;

      const [, argsArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(argsArg[argsArg.indexOf('--model') + 1]).toBe(
        'anthropic/claude-sonnet-4-5',
      );
    });

    it('adds --session when resuming a session', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        resumeSessionId: 'ses_abc123',
      });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;

      const [, argsArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(argsArg[argsArg.indexOf('--session') + 1]).toBe('ses_abc123');
    });

    it('omits --auto when autoApprove is false', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        autoApprove: false,
      });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;

      const [, argsArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(argsArg).not.toContain('--auto');
    });

    it('spawns the built-in default (yolo with network) with --auto', async () => {
      const resolved = resolveCliLanePolicy({
        cli: 'opencode',
        manifest: adapter.capabilities(),
        saved: {},
        request: {},
      });
      expect(resolved).toMatchObject({
        permission: 'yolo',
        network: 'allow',
        permissionSource: 'built-in',
      });
      const handle = await adapter.runSdk({ ...baseOptions, ...resolved });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;
      expect(mockSpawnCli.mock.calls[0][1]).toContain('--auto');
    });

    it('uses --auto and merges permission allow with the existing MCP config for yolo', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        permission: 'yolo',
        network: 'allow',
        mcpPort: 51820,
        mcpToken: 'test-token',
      });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;
      const [, args, spawnOptions] = mockSpawnCli.mock.calls[0] as [
        string,
        string[],
        { env?: NodeJS.ProcessEnv },
      ];
      expect(args).toContain('--auto');
      expect(args).toContain('--standalone');
      const config = JSON.parse(
        spawnOptions.env?.['OPENCODE_CONFIG_CONTENT'] ?? '{}',
      ) as {
        permission?: string;
        mcp?: { ptah?: { enabled?: boolean } };
      };
      expect(config.permission).toBe('allow');
      expect(config.mcp?.ptah?.enabled).toBe(true);
    });

    it('merges inherited inline config when yolo has no Ptah MCP token', async () => {
      const previous = process.env['OPENCODE_CONFIG_CONTENT'];
      process.env['OPENCODE_CONFIG_CONTENT'] = JSON.stringify({
        model: 'keep',
        mcp: { peer: { enabled: true } },
      });
      try {
        const handle = await adapter.runSdk({
          ...baseOptions,
          permission: 'yolo',
          network: 'allow',
        });
        collect(handle);
        currentChild?.emitClose(0);
        await handle.done;
        const env = mockSpawnCli.mock.calls[0][2].env as NodeJS.ProcessEnv;
        expect(JSON.parse(env['OPENCODE_CONFIG_CONTENT'] ?? '{}')).toEqual({
          model: 'keep',
          mcp: { peer: { enabled: true } },
          permission: 'allow',
        });
      } finally {
        if (previous === undefined)
          delete process.env['OPENCODE_CONFIG_CONTENT'];
        else process.env['OPENCODE_CONFIG_CONTENT'] = previous;
      }
    });

    it('reports malformed inherited config and refuses yolo before spawning', async () => {
      const previous = process.env['OPENCODE_CONFIG_CONTENT'];
      const secret = 'SENTINEL42';
      process.env['OPENCODE_CONFIG_CONTENT'] = secret;
      const logger = { error: jest.fn() };
      try {
        adapter = new OpencodeCliAdapter(undefined, logger);
        await expect(
          adapter.runSdk({
            ...baseOptions,
            permission: 'yolo',
            network: 'allow',
          }),
        ).rejects.toThrow('valid OPENCODE_CONFIG_CONTENT');
        expect(logger.error).toHaveBeenCalledWith(
          expect.any(String),
          expect.any(Error),
        );
        const logged = JSON.stringify(
          logger.error.mock.calls,
          (_key, value: unknown) =>
            value instanceof Error
              ? { message: value.message, stack: value.stack }
              : value,
        );
        expect(logged).not.toContain(secret);
        expect(mockSpawnCli).not.toHaveBeenCalled();
      } finally {
        if (previous === undefined)
          delete process.env['OPENCODE_CONFIG_CONTENT'];
        else process.env['OPENCODE_CONFIG_CONTENT'] = previous;
      }
    });

    it('refuses malformed inherited config for a no-MCP plan run', async () => {
      const previous = process.env['OPENCODE_CONFIG_CONTENT'];
      process.env['OPENCODE_CONFIG_CONTENT'] = '{bad';
      const logger = { error: jest.fn() };
      try {
        adapter = new OpencodeCliAdapter(undefined, logger);
        await expect(
          adapter.runSdk({
            ...baseOptions,
            permission: 'plan',
            network: 'allow',
          }),
        ).rejects.toThrow('valid OPENCODE_CONFIG_CONTENT');
        expect(logger.error).toHaveBeenCalledWith(
          expect.any(String),
          expect.any(Error),
        );
        expect(mockSpawnCli).not.toHaveBeenCalled();
      } finally {
        if (previous === undefined)
          delete process.env['OPENCODE_CONFIG_CONTENT'];
        else process.env['OPENCODE_CONFIG_CONTENT'] = previous;
      }
    });

    it('leaves valid inherited config untouched for a no-MCP plan run', async () => {
      const previous = process.env['OPENCODE_CONFIG_CONTENT'];
      const inherited = JSON.stringify({
        model: 'keep',
        mcp: { peer: { enabled: true } },
      });
      process.env['OPENCODE_CONFIG_CONTENT'] = inherited;
      try {
        const handle = await adapter.runSdk({
          ...baseOptions,
          permission: 'plan',
          network: 'allow',
        });
        collect(handle);
        const env = mockSpawnCli.mock.calls[0][2].env as NodeJS.ProcessEnv;
        expect(env['OPENCODE_CONFIG_CONTENT']).toBeUndefined();
        expect(process.env['OPENCODE_CONFIG_CONTENT']).toBe(inherited);
        currentChild?.emitClose(0);
        await handle.done;
      } finally {
        if (previous === undefined)
          delete process.env['OPENCODE_CONFIG_CONTENT'];
        else process.env['OPENCODE_CONFIG_CONTENT'] = previous;
      }
    });

    it('keeps plan off --auto', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        permission: 'plan',
        network: 'allow',
      });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;
      const args = mockSpawnCli.mock.calls[0][1] as string[];
      expect(args).toEqual(
        expect.arrayContaining(['--agent', 'plan', '--standalone']),
      );
      expect(args).not.toContain('--auto');
    });

    it('passes binaryPath through to spawnCli when provided', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        binaryPath: 'C:/opencode/bin/opencode.exe',
      });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;

      const [binaryArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(binaryArg).toBe('C:/opencode/bin/opencode.exe');
    });
  });

  /**
   * opencode 2.x `run` attaches to a shared background service unless it gets
   * `--standalone`, and that service never sees OPENCODE_CONFIG_CONTENT — the
   * lane then has no Ptah MCP tools. 1.x has no such flag, and 2.x exits 1 on
   * an unknown flag, so the flag follows what `run --help` lists.
   */
  describe('runSdk() — --standalone', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };

    async function runArgs(
      options: CliCommandOptions = baseOptions,
    ): Promise<string[]> {
      const handle = await adapter.runSdk(options);
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;
      const calls = mockSpawnCli.mock.calls;
      return calls[calls.length - 1][1] as string[];
    }

    it('passes --standalone before the prompt when run --help lists it', async () => {
      const args = await runArgs({ ...baseOptions, mcpPort: 51820 });
      expect(mockSpawnCli.mock.calls.at(-1)?.[2]).toEqual(
        expect.objectContaining({ windowsJobPolicy: 'job' }),
      );

      expect(mockHelpProbe).toHaveBeenCalledWith(
        'opencode',
        ['run', '--help'],
        {
          spawner: undefined,
          detached: true,
        },
      );
      expect(args).toContain('--standalone');
      expect(args.indexOf('--standalone')).toBeLessThan(args.length - 1);
      expect(args[args.length - 1]).toContain('Do the thing');
    });

    it('omits --standalone when run --help does not list it (opencode 1.x)', async () => {
      mockHelpProbe.mockImplementation(() =>
        helpProbeChild('  --print-logs  Print logs to stderr\n'),
      );

      expect(await runArgs()).not.toContain('--standalone');
    });

    it('uses legacy --auto for a built-in yolo default on older binaries', async () => {
      mockHelpProbe.mockImplementation(() =>
        helpProbeChild('  --print-logs  Print logs\n'),
      );
      const handle = await adapter.runSdk({
        ...baseOptions,
        permission: 'yolo',
        network: 'allow',
        permissionSource: 'built-in',
      });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;
      expect(mockSpawnCli.mock.calls[0][1]).toContain('--auto');
      expect(handle.effectivePolicy?.permission).toBeUndefined();
    });

    /**
     * Regression (opencode lanes failing at spawn): a yolo built-in default
     * on an older binary took BOTH the legacy fallback push in `runSdk` AND
     * the `opencodeArgv` policy translation applied in `startTurn`, so the
     * spawned argv carried `--auto` twice. opencode rejects that with
     * `Invalid value for flag --auto: "2 occurrences". Expected: at most 1
     * value`. `toContain` alone would not catch a duplicate, so this counts.
     */
    it('spawns --auto exactly once for a legacy built-in yolo default', async () => {
      mockHelpProbe.mockImplementation(() =>
        helpProbeChild('  --print-logs  Print logs\n'),
      );
      const handle = await adapter.runSdk({
        ...baseOptions,
        permission: 'yolo',
        network: 'allow',
        permissionSource: 'built-in',
      });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;
      const args = mockSpawnCli.mock.calls[0][1] as string[];
      expect(args.filter((arg) => arg === '--auto')).toHaveLength(1);
    });

    it('uses legacy --auto when the built-in policy help probe fails', async () => {
      mockHelpProbe.mockImplementationOnce(() =>
        helpProbeChild(V2_RUN_HELP, 1),
      );
      const handle = await adapter.runSdk({
        ...baseOptions,
        permission: 'yolo',
        network: 'allow',
        permissionSource: 'built-in',
      });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;
      expect(mockSpawnCli.mock.calls[0][1]).toContain('--auto');
      expect(handle.effectivePolicy?.nativeDescription).toContain('legacy');
    });

    it('refuses saved yolo and plan without standalone', async () => {
      mockHelpProbe.mockImplementation(() =>
        helpProbeChild('  --print-logs  Print logs\n'),
      );
      await expect(
        adapter.runSdk({
          ...baseOptions,
          permission: 'yolo',
          network: 'allow',
          permissionSource: 'saved',
        }),
      ).rejects.toThrow('saved yolo lane policy requires');
      await expect(
        adapter.runSdk({
          ...baseOptions,
          permission: 'plan',
          network: 'allow',
          permissionSource: 'parent-plan',
        }),
      ).rejects.toThrow('parent-plan plan lane policy requires');
    });

    it('omits --standalone and says so when the help probe exits non-zero', async () => {
      mockHelpProbe.mockImplementationOnce(() =>
        helpProbeChild(V2_RUN_HELP, 1),
      );

      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.emitClose(0);
      await handle.done;

      expect(mockSpawnCli.mock.calls[0][1]).not.toContain('--standalone');
      expect(
        segments.some(
          (s) => s.type === 'info' && s.content.includes('--standalone'),
        ),
      ).toBe(true);
      // A non-zero exit is not an answer, so the next run probes again.
      expect(await runArgs()).toContain('--standalone');
      expect(mockHelpProbe).toHaveBeenCalledTimes(2);
    });

    it('probes once per binary across runs, including concurrent ones', async () => {
      const [first, second] = await Promise.all([
        adapter.runSdk(baseOptions),
        adapter.runSdk(baseOptions),
      ]);
      collect(first);
      collect(second);
      await runArgs();

      expect(mockHelpProbe).toHaveBeenCalledTimes(1);
      for (const call of mockSpawnCli.mock.calls) {
        expect(call[1]).toContain('--standalone');
      }
    });

    it('probes again after a failed probe spawn', async () => {
      mockHelpProbe.mockImplementationOnce(() => {
        const fake = createFakeChild();
        setImmediate(() => fake.emitError(new Error('ENOENT')));
        return fake.child;
      });

      expect(await runArgs()).not.toContain('--standalone');
      expect(await runArgs()).toContain('--standalone');
      expect(mockHelpProbe).toHaveBeenCalledTimes(2);
    });

    it('probes again when the probe spawn throws', async () => {
      mockHelpProbe.mockImplementationOnce(() => {
        throw new Error('spawn EPERM');
      });

      expect(await runArgs()).not.toContain('--standalone');
      expect(await runArgs()).toContain('--standalone');
    });

    it('does not reuse a cached answer after detect() (CLI upgrade)', async () => {
      mockHelpProbe.mockImplementationOnce(() =>
        helpProbeChild('  --print-logs  Print logs to stderr\n'),
      );
      expect(await runArgs()).not.toContain('--standalone');

      mockResolveCliPath.mockResolvedValue('/usr/local/bin/opencode');
      mockProbeCliVersion.mockResolvedValue('2.0.12');
      await adapter.detect();

      expect(await runArgs()).toContain('--standalone');
      expect(mockHelpProbe).toHaveBeenCalledTimes(2);
    });
  });

  describe('runSdk() — role delivery (task-prompt)', () => {
    const role: AgentRoleDefinition = {
      name: 'reviewer',
      body: 'Review the diff before approving.',
      sourcePath: '/proj/.claude/agents/reviewer.md',
      bytes: 33,
    };
    const baseOptions = {
      task: 'Do the thing',
      workingDirectory: '/proj',
      projectGuidance: 'HARNESS CONTEXT',
      model: 'anthropic/claude-sonnet-4-5',
      mcpPort: 51820,
      mcpToken: 'lane-token',
    };

    async function spawnOnce(options: CliCommandOptions): Promise<void> {
      const handle = await adapter.runSdk(options);
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;
    }

    it('declares the task-prompt channel', () => {
      expect(adapter.roleChannel).toBe('task-prompt');
    });

    it('puts the role block in the trailing positional prompt', async () => {
      await spawnOnce({ ...baseOptions, role });

      const [, argsArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      const prompt = argsArg[argsArg.length - 1];
      expect(prompt).toBe(
        buildTaskPrompt({ ...baseOptions, role }, 'opencode'),
      );
      expect(prompt).toContain(renderRoleBlock(role, 'opencode'));
    });

    it('keeps OPENCODE_CONFIG_CONTENT and every other argument unchanged', async () => {
      await spawnOnce(baseOptions);
      await spawnOnce({ ...baseOptions, role });

      const [, roleless, rolelessOpts] = mockSpawnCli.mock.calls[0] as [
        string,
        string[],
        { env?: NodeJS.ProcessEnv },
      ];
      const [, withRole, withRoleOpts] = mockSpawnCli.mock.calls[1] as [
        string,
        string[],
        { env?: NodeJS.ProcessEnv },
      ];
      expect(withRole.slice(0, -1)).toEqual(roleless.slice(0, -1));
      expect(withRoleOpts.env).toEqual(rolelessOpts.env);
    });
  });

  describe('runSdk() — JSONL → segment mapping', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };

    it('maps text events to text segments and captures sessionID', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { output, segments } = collect(handle);

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'step_start',
          sessionID: 'ses_xyz',
          part: { type: 'step-start' },
        }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'text',
          sessionID: 'ses_xyz',
          part: { id: 'prt_1', type: 'text', text: 'Hello' },
        }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;

      expect(handle.getSessionId?.()).toBe('ses_xyz');
      const text = segments.filter((s) => s.type === 'text');
      expect(text).toHaveLength(1);
      expect(text[0].content).toBe('Hello');
      expect(output.join('')).toContain('Hello');
    });

    it('ignores interleaved events from another session', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_own' }) + '\n',
      );
      for (const [sessionID, text] of [
        ['ses_own', 'mine'],
        ['ses_other', 'foreign'],
        ['ses_own', ' again'],
      ])
        currentChild?.stdout.write(
          JSON.stringify({
            type: 'text',
            sessionID,
            part: { id: `part_${sessionID}`, text },
          }) + '\n',
        );
      currentChild?.emitClose(0);
      await handle.done;
      expect(handle.getSessionId?.()).toBe('ses_own');
      expect(
        segments.filter((s) => s.type === 'text').map((s) => s.content),
      ).toEqual(['mine', ' again']);
    });

    it('does not bind a first-turn lane to a foreign event before its step start', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'text',
          sessionID: 'ses_foreign',
          part: { id: 'foreign', text: 'foreign' },
        }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_own' }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'text',
          sessionID: 'ses_own',
          part: { id: 'own', text: 'mine' },
        }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;
      expect(handle.getSessionId?.()).toBe('ses_own');
      expect(
        segments.filter((s) => s.type === 'text').map((s) => s.content),
      ).toEqual(['mine']);
    });

    it('drops stream events with no session id', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_own' }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'text',
          part: { id: 'missing', text: 'leak' },
        }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;
      expect(segments.some((s) => s.type === 'text')).toBe(false);
    });

    it('fails a resume whose first event names another session', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        resumeSessionId: 'ses_expected',
      });
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'text',
          sessionID: 'ses_foreign',
          part: { id: 'part_1', text: 'foreign' },
        }) + '\n',
      );
      await Promise.resolve();
      currentChild?.emitClose(0);
      expect(await handle.done).toBe(1);
      await Promise.resolve();
      expect(mockKillProcessTree).toHaveBeenCalledTimes(1);
      expect(mockKillProcessTree).toHaveBeenCalledWith(
        FAKE_PID,
        'SIGTERM',
        undefined,
        { groupOnly: process.platform !== 'win32' },
      );
      expect(currentChild?.kill).not.toHaveBeenCalled();
      expect(
        segments.some(
          (s) => s.type === 'error' && s.content.includes('session-mismatch'),
        ),
      ).toBe(true);
      expect(segments.some((s) => s.type === 'text')).toBe(false);
    });

    it('does not terminate a closed child for a trailing session mismatch', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        resumeSessionId: 'ses_expected',
      });
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_foreign' }),
      );
      currentChild?.emitClose(0);
      expect(await handle.done).toBe(1);
      await Promise.resolve();
      expect(mockKillProcessTree).not.toHaveBeenCalled();
    });

    it('emits only the appended delta for repeated text on the same part id', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_1' }) + '\n',
      );

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'text',
          sessionID: 'ses_1',
          part: { id: 'prt_1', type: 'text', text: 'Hel' },
        }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'text',
          sessionID: 'ses_1',
          part: { id: 'prt_1', type: 'text', text: 'Hello' },
        }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;

      const text = segments.filter((s) => s.type === 'text');
      expect(text.map((s) => s.content)).toEqual(['Hel', 'lo']);
    });

    it('maps a bash tool_use to a command segment with exit code', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_1' }) + '\n',
      );

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'tool_use',
          sessionID: 'ses_1',
          part: {
            id: 'prt_2',
            type: 'tool',
            callID: 'call_1',
            tool: 'bash',
            state: {
              status: 'completed',
              input: { command: 'echo hello' },
              output: 'hello\n',
              metadata: { exit: 0, output: 'hello\n' },
            },
          },
        }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;

      const command = segments.filter((s) => s.type === 'command');
      expect(command).toHaveLength(1);
      expect(command[0].toolName).toBe('echo hello');
      expect(command[0].exitCode).toBe(0);
      expect(command[0].content).toBe('hello\n');
      expect(command[0].toolCallId).toBe('call_1');
    });

    it('maps a non-bash tool_use to tool-call + tool-result segments', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_1' }) + '\n',
      );

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'tool_use',
          sessionID: 'ses_1',
          part: {
            id: 'prt_3',
            type: 'tool',
            callID: 'call_2',
            tool: 'read',
            state: {
              status: 'completed',
              input: { filePath: '/proj/a.ts' },
              output: 'file contents',
            },
          },
        }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;

      const call = segments.find((s) => s.type === 'tool-call');
      const resultSeg = segments.find((s) => s.type === 'tool-result');
      expect(call?.toolName).toBe('read');
      expect(call?.toolCallId).toBe('call_2');
      expect(call?.toolArgs).toBe(JSON.stringify({ filePath: '/proj/a.ts' }));
      expect(resultSeg?.content).toBe('file contents');
      expect(resultSeg?.toolCallId).toBe('call_2');
    });

    it('emits an info usage segment on step_finish with reason stop', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        model: 'provider/model',
      });
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_1' }) + '\n',
      );

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'step_finish',
          sessionID: 'ses_1',
          providerID: 'billed-provider',
          modelID: 'billed-model',
          part: {
            type: 'step-finish',
            reason: 'stop',
            tokens: { input: 671, output: 8 },
          },
        }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;

      const info = segments.filter((s) => s.type === 'info');
      expect(info).toHaveLength(2);
      expect(info[0].content).toContain('671 input');
      expect(info[0].content).toContain('8 output');
      // Each step's usage goes out live as a `message` increment (B9).
      expect(info[0]).toMatchObject({
        usageScope: 'message',
        usage: { inputTokens: 671, outputTokens: 8 },
      });
      expect(info[1]).toMatchObject({
        usageScope: 'turn',
        usage: { inputTokens: 671, outputTokens: 8 },
      });
      expect(info[1].turnTelemetry).toEqual(
        expect.objectContaining({
          status: 'reported',
          usage: expect.objectContaining({
            inputTokens: 671,
            outputTokens: 8,
            modelId: 'billed-provider/billed-model',
          }),
        }),
      );
      expect(handle.reportedSession?.()).toEqual({
        model: 'billed-provider/billed-model',
        effort: null,
        efforts: { provenance: 'unknown' },
      });
    });

    it('reports only complete model/provider pairs from the active session', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        model: 'requested/model',
      });
      const writeEvent = (event: object) =>
        currentChild?.stdout.write(JSON.stringify(event) + '\n');
      const unknown = {
        model: null,
        effort: null,
        efforts: { provenance: 'unknown' },
      };
      expect(handle.reportedSession?.()).toEqual(unknown);
      writeEvent({
        type: 'step_start',
        sessionID: 'ses_1',
        providerID: 'provider',
        part: { modelID: 'model' },
      });
      writeEvent({
        type: 'step_start',
        sessionID: 'other',
        providerID: 'other',
        modelID: 'model',
      });
      writeEvent({ type: 'step_start', sessionID: 'ses_1', modelID: 'model' });
      expect(handle.reportedSession?.()).toEqual(unknown);
      writeEvent({
        type: 'step_start',
        sessionID: 'ses_1',
        part: { providerID: 'native', modelID: 'model' },
      });
      currentChild?.emitClose(0);
      await handle.done;
      expect(handle.reportedSession?.()).toEqual({
        ...unknown,
        model: 'native/model',
      });

      const continuation = await handle.continue?.('next turn');
      writeEvent({ type: 'step_start', sessionID: 'ses_1' });
      currentChild?.emitClose(0);
      await continuation?.done;
      expect(handle.reportedSession?.()).toEqual(unknown);
    });

    it('charges every step of a multi-step turn', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        model: 'provider/model',
      });
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_1' }) + '\n',
      );
      for (const [reason, input, output] of [
        ['tool-calls', 100, 20],
        ['stop', 50, 10],
      ] as const) {
        currentChild?.stdout.write(
          JSON.stringify({
            type: 'step_finish',
            sessionID: 'ses_1',
            providerID: 'billed-provider',
            modelID: 'billed-model',
            part: {
              type: 'step-finish',
              reason,
              tokens: { input, output },
              cost: 0.1,
            },
          }) + '\n',
        );
      }
      currentChild?.emitClose(0);
      await handle.done;
      const telemetry = [...segments]
        .reverse()
        .find((segment) => segment.turnTelemetry)?.turnTelemetry;
      expect(telemetry).toMatchObject({
        status: 'reported',
        usage: {
          inputTokens: 150,
          outputTokens: 30,
          providerCostUsd: { status: 'reported', value: 0.2 },
        },
      });
    });

    it('keeps token totals when stream model IDs are absent', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_1' }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'step_finish',
          sessionID: 'ses_1',
          part: {
            type: 'step-finish',
            reason: 'stop',
            tokens: { input: 12, output: 3 },
          },
        }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;
      expect(
        segments.find((item) => item.turnTelemetry)?.turnTelemetry,
      ).toMatchObject({
        status: 'reported',
        usage: {
          inputTokens: 12,
          outputTokens: 3,
          modelId: 'opencode/unknown',
        },
      });
    });

    it('records one unavailable turn when a successful run has no final usage', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        model: 'requested/alias',
      });
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_1' }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;
      const records = segments.filter((segment) => segment.turnTelemetry);
      expect(records).toHaveLength(1);
      expect(records[0]?.turnTelemetry).toMatchObject({
        status: 'unavailable',
        reason: 'no-usage-event',
        modelId: 'requested/alias',
      });
    });

    it('maps a top-level error event to an error segment', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'error',
          sessionID: 'ses_1',
          error: { name: 'APIError', data: { message: 'Rate limit exceeded' } },
        }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;

      const errors = segments.filter((s) => s.type === 'error');
      expect(errors.some((e) => e.content === 'Rate limit exceeded')).toBe(
        true,
      );
    });

    it('surfaces a startup error without a session id', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'error',
          error: {
            name: 'APIError',
            data: { message: 'HTTP 429 usage limit reached' },
          },
        }) + '\n',
      );
      currentChild?.emitClose(1);
      await handle.done;
      expect(segments).toContainEqual(
        expect.objectContaining({
          type: 'error',
          content: 'HTTP 429 usage limit reached',
        }),
      );
    });

    it('ignores a foreign-session error after binding', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_own' }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'error',
          sessionID: 'ses_other',
          error: {
            name: 'APIError',
            data: { message: 'foreign token' },
          },
        }) + '\n',
      );
      currentChild?.emitClose(1);
      await handle.done;
      expect(
        segments.some(
          (segment) =>
            segment.type === 'error' &&
            segment.content.includes('foreign token'),
        ),
      ).toBe(false);
    });

    it('skips non-JSON lines defensively', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);

      currentChild?.stdout.write('not json at all\n');
      currentChild?.emitClose(0);
      await handle.done;

      expect(segments.filter((segment) => segment.turnTelemetry)).toHaveLength(
        1,
      );
      expect(
        segments.find((segment) => segment.turnTelemetry)?.turnTelemetry,
      ).toMatchObject({ status: 'unavailable' });
    });

    it('resolves done with the child exit code and reports a non-zero exit', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      currentChild?.emitClose(2);
      const code = await handle.done;

      expect(code).toBe(2);
      expect(
        segments.some(
          (s) => s.type === 'error' && s.content.includes('exited with code 2'),
        ),
      ).toBe(true);
    });

    it('tree-kills the child process group and resolves 1 on abort', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);

      handle.abort.abort();
      currentChild?.emitClose(null, 'SIGTERM');
      const code = await handle.done;

      expect(mockKillProcessTree).toHaveBeenCalledWith(FAKE_PID);
      expect(code).toBe(1);
    });
  });

  /**
   * opencode 2.x `run --format json` forwards the session error object as is
   * (`{ type, message, ... }`, no `data`), and sets `process.exitCode = 1` on
   * every failed step without clearing it after a retry succeeds — read from
   * the 2.0.12 bundle. Lanes whose session ended `succeeded` were reported as
   * "opencode CLI exited with code 1" with no message.
   */
  describe('runSdk() — opencode 2.x errors and exit code', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };
    const V2_ERROR = {
      type: 'error',
      timestamp: 1,
      sessionID: 'ses_2x',
      error: {
        type: 'provider.invalid-output',
        message: 'OpenAI Chat stream ended without finish_reason',
        status: 200,
      },
    };
    const FINAL_STOP = {
      type: 'step_finish',
      sessionID: 'ses_2x',
      part: { type: 'step-finish', reason: 'stop' },
    };
    const write = (event: object): void => {
      currentChild?.stdout.write(JSON.stringify(event) + '\n');
    };

    it('surfaces the 2.x error message as an error segment', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      write({ type: 'step_start', sessionID: 'ses_2x' });

      write(V2_ERROR);
      currentChild?.emitClose(1);
      await handle.done;

      expect(segments).toContainEqual({
        type: 'error',
        content: 'OpenAI Chat stream ended without finish_reason',
      });
    });

    it('reports a recovered error followed by a final stop as success with a notice', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      write({ type: 'step_start', sessionID: 'ses_2x' });

      write(V2_ERROR);
      write({ type: 'step_start', sessionID: 'ses_2x' });
      write({
        type: 'text',
        sessionID: 'ses_2x',
        part: { id: 'prt_1', type: 'text', text: 'done' },
      });
      write(FINAL_STOP);
      currentChild?.emitClose(1);
      const code = await handle.done;

      expect(code).toBe(0);
      expect(
        segments.some(
          (s) => s.content.includes('exited with code 1') && s.type === 'error',
        ),
      ).toBe(false);
      const notice = segments.find(
        (s) => s.type === 'info' && s.content.includes('recovered'),
      );
      expect(notice?.content).toContain(
        'OpenAI Chat stream ended without finish_reason',
      );
    });

    it('keeps a recovered error as a failure when error stderr arrives after the final stop', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      write({ type: 'step_start', sessionID: 'ses_2x' });

      write(V2_ERROR);
      write(FINAL_STOP);
      currentChild?.stderr.write('fatal: provider connection closed');
      currentChild?.emitClose(1);

      expect(await handle.done).toBe(1);
      expect(segments).toContainEqual({
        type: 'error',
        content:
          'opencode CLI exited with code 1 after error: OpenAI Chat stream ended without finish_reason; fatal: provider connection closed',
      });
    });

    it('still recovers when only info stderr arrives after the final stop', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      write({ type: 'step_start', sessionID: 'ses_2x' });

      write(V2_ERROR);
      write(FINAL_STOP);
      currentChild?.stderr.write('warning: retry budget reset');
      currentChild?.stderr.write('server logs available');
      currentChild?.emitClose(1);

      expect(await handle.done).toBe(0);
      expect(
        segments.some(
          (s) => s.content.includes('exited with code 1') && s.type === 'error',
        ),
      ).toBe(false);
    });

    it('keeps an unrecovered error with exit 1 a failure, naming the error', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      write({ type: 'step_start', sessionID: 'ses_2x' });

      write(FINAL_STOP);
      write(V2_ERROR);
      currentChild?.emitClose(1);
      const code = await handle.done;

      expect(code).toBe(1);
      expect(segments).toContainEqual({
        type: 'error',
        content:
          'opencode CLI exited with code 1 after error: OpenAI Chat stream ended without finish_reason',
      });
    });

    it('keeps a non-zero exit with a final stop but no error a failure', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      write({ type: 'step_start', sessionID: 'ses_2x' });

      write(FINAL_STOP);
      currentChild?.emitClose(1);

      expect(await handle.done).toBe(1);
      expect(segments).toContainEqual({
        type: 'error',
        content: 'opencode CLI exited with code 1',
      });
    });

    it('reads a top-level message when the error object carries none', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);
      write({ type: 'step_start', sessionID: 'ses_2x' });

      write({
        type: 'error',
        sessionID: 'ses_2x',
        message: 'Top-level failure',
      });
      currentChild?.emitClose(1);
      await handle.done;

      expect(segments).toContainEqual({
        type: 'error',
        content: 'Top-level failure',
      });
    });
  });

  describe('continue() — queue-next-turn on the same session', () => {
    const options: CliCommandOptions = {
      task: 'Do the thing',
      workingDirectory: '/proj',
      model: 'opencode-go/glm-5.3',
      mcpPort: 51820,
      mcpToken: 'lane-token',
    };

    /** Run the first turn to completion, reporting `sessionId` if given. */
    async function finishedFirstTurn(
      sessionId: string | undefined,
      overrides: Partial<CliCommandOptions> = {},
    ): Promise<{ handle: SdkHandle; segments: CliOutputSegment[] }> {
      const handle = await adapter.runSdk({ ...options, ...overrides });
      const { segments } = collect(handle);
      if (sessionId) {
        currentChild?.stdout.write(
          JSON.stringify({ type: 'step_start', sessionID: sessionId }) + '\n',
        );
      }
      currentChild?.emitClose(0);
      await handle.done;
      return { handle, segments };
    }

    function spawnCall(index: number): {
      args: string[];
      spawnOptions: {
        cwd?: string;
        env?: NodeJS.ProcessEnv;
        detached?: boolean;
      };
    } {
      const [, args, spawnOptions] = mockSpawnCli.mock.calls[index] as [
        string,
        string[],
        { cwd?: string; env?: NodeJS.ProcessEnv; detached?: boolean },
      ];
      return { args, spawnOptions };
    }

    it('spawns no later turn when a grant is active at the continuation', async () => {
      const grant = { active: false };
      const refusal = new Error('desktop grant active');
      const checkLaunch = jest.fn(() => {
        if (grant.active) throw refusal;
      });
      const { handle } = await finishedFirstTurn('ses_abc', { checkLaunch });
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);

      grant.active = true;
      await expect(
        Promise.resolve().then(() => handle.continue?.('Also fix the tests')),
      ).rejects.toBe(refusal);
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      expect(checkLaunch).toHaveBeenCalledTimes(2);
    });

    it('spawns run --session <captured id> with the same flags, env and cwd', async () => {
      const { handle } = await finishedFirstTurn('ses_abc');
      expect(handle.supportsContinuation?.()).toBe(true);

      const outcome = await handle.continue?.('Also fix the tests');
      currentChild?.emitClose(0);
      expect(await outcome?.done).toBe(0);

      expect(mockSpawnCli).toHaveBeenCalledTimes(2);
      const first = spawnCall(0);
      const second = spawnCall(1);
      expect(second.args).toEqual([
        ...first.args.slice(0, -1),
        '--session',
        'ses_abc',
        'Also fix the tests',
      ]);
      expect(second.args).toEqual(
        expect.arrayContaining(['--standalone', '--model']),
      );
      expect(second.spawnOptions.cwd).toBe('/proj');
      expect(second.spawnOptions.detached).toBe(true);
      expect(second.spawnOptions.env?.['OPENCODE_CONFIG_CONTENT']).toBe(
        first.spawnOptions.env?.['OPENCODE_CONFIG_CONTENT'],
      );
      expect(second.spawnOptions.env?.['OPENCODE_CONFIG_CONTENT']).toBeTruthy();
    });

    it('streams the continued turn into the same emitters', async () => {
      const { handle, segments } = await finishedFirstTurn('ses_abc');

      const outcome = await handle.continue?.('Next');
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'text',
          sessionID: 'ses_abc',
          part: { id: 'prt_9', type: 'text', text: 'second turn' },
        }) + '\n',
      );
      currentChild?.emitClose(0);
      await outcome?.done;

      expect(segments).toContainEqual({ type: 'text', content: 'second turn' });
      expect(handle.getSessionId?.()).toBe('ses_abc');
    });

    it('continues the resumed session when the first turn reported no id', async () => {
      const { handle } = await finishedFirstTurn(undefined, {
        resumeSessionId: 'ses_resumed',
      });

      const outcome = await handle.continue?.('Next');
      currentChild?.emitClose(0);
      await outcome?.done;

      const { args } = spawnCall(1);
      expect(args.slice(-3)).toEqual(['--session', 'ses_resumed', 'Next']);
    });

    it('refuses with a reason and spawns nothing when no session id is known', async () => {
      const { handle } = await finishedFirstTurn(undefined);

      expect(handle.supportsContinuation?.()).toBe(false);
      await expect(handle.continue?.('Next')).rejects.toThrow(
        /no session to continue/,
      );
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
    });

    it('tree-kills a continued turn on abort and resolves 1', async () => {
      const { handle } = await finishedFirstTurn('ses_abc');
      const outcome = await handle.continue?.('Next');
      const continuedChild = currentChild;

      handle.abort.abort();
      continuedChild?.emitClose(null, 'SIGTERM');

      expect(await outcome?.done).toBe(1);
      expect(mockKillProcessTree).toHaveBeenCalledWith(FAKE_PID);
    });

    /**
     * The manager tree-kills whatever `getPid()` returns on stop/release. An
     * exited child's PID can belong to an unrelated process by then.
     */
    it('exposes a PID only while a turn child is live', async () => {
      const handle = await adapter.runSdk(options);
      collect(handle);
      expect(handle.getPid?.()).toBe(FAKE_PID);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'step_start', sessionID: 'ses_abc' }) + '\n',
      );
      currentChild?.emitClose(0);
      await handle.done;
      expect(handle.getPid?.()).toBeUndefined();

      const outcome = await handle.continue?.('Next');
      const continuedChild = currentChild;
      if (continuedChild) {
        continuedChild.child.pid = 5151;
      }
      expect(handle.getPid?.()).toBe(5151);

      continuedChild?.emitClose(0);
      await outcome?.done;
      expect(handle.getPid?.()).toBeUndefined();
    });

    it('clears the PID when the turn child fails to start', async () => {
      const handle = await adapter.runSdk(options);
      collect(handle);
      currentChild?.emitError(new Error('spawn ENOENT'));

      expect(await handle.done).toBe(1);
      expect(handle.getPid?.()).toBeUndefined();
    });

    /**
     * Without this the manager stores no `cliSessionId` for a resumed lane
     * whose stream carries no `sessionID`, and release reports `<unknown>`.
     */
    it('reports the resumed session id before any output and after a silent turn', async () => {
      const handle = await adapter.runSdk({
        ...options,
        resumeSessionId: 'ses_resumed',
      });
      collect(handle);
      expect(handle.getSessionId?.()).toBe('ses_resumed');

      currentChild?.emitClose(0);
      await handle.done;
      expect(handle.getSessionId?.()).toBe('ses_resumed');
    });

    it('spawns nothing for a continue after the handle was aborted', async () => {
      const { handle } = await finishedFirstTurn('ses_abc');
      handle.abort.abort();

      const outcome = await handle.continue?.('Next');

      expect(await outcome?.done).toBe(1);
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
    });
  });

  describe('runSdk() — MCP config', () => {
    /** Read the env passed to spawnCli's options (3rd positional arg). */
    function spawnEnv(): NodeJS.ProcessEnv | undefined {
      const call = mockSpawnCli.mock.calls[0] as [
        string,
        string[],
        { env?: NodeJS.ProcessEnv },
      ];
      return call?.[2]?.env;
    }

    it('keeps inherited config and MCP peers during a plan run', async () => {
      const previous = process.env['OPENCODE_CONFIG_CONTENT'];
      process.env['OPENCODE_CONFIG_CONTENT'] = JSON.stringify({
        model: 'keep',
        plugin: ['one'],
        mcp: { peer: { enabled: true } },
      });
      try {
        const handle = await adapter.runSdk({
          task: 'X',
          workingDirectory: '/proj',
          mcpPort: 51820,
          mcpToken: 'lane-token',
          permission: 'plan',
          network: 'allow',
        });
        collect(handle);
        const config = JSON.parse(
          spawnEnv()?.['OPENCODE_CONFIG_CONTENT'] ?? '{}',
        );
        expect(config).toMatchObject({
          model: 'keep',
          plugin: ['one'],
          mcp: { peer: { enabled: true }, ptah: { enabled: true } },
        });
        expect(config.permission).toBeUndefined();
        currentChild?.emitClose(0);
        await handle.done;
      } finally {
        if (previous === undefined)
          delete process.env['OPENCODE_CONFIG_CONTENT'];
        else process.env['OPENCODE_CONFIG_CONTENT'] = previous;
      }
    });

    it('refuses malformed inherited config before spawning with MCP', async () => {
      const previous = process.env['OPENCODE_CONFIG_CONTENT'];
      process.env['OPENCODE_CONFIG_CONTENT'] = '{bad';
      const logger = { error: jest.fn() };
      try {
        adapter = new OpencodeCliAdapter(undefined, logger);
        await expect(
          adapter.runSdk({
            task: 'X',
            workingDirectory: '/proj',
            mcpPort: 51820,
            mcpToken: 'lane-token',
          }),
        ).rejects.toThrow('valid OPENCODE_CONFIG_CONTENT');
        expect(logger.error).toHaveBeenCalledWith(
          expect.any(String),
          expect.any(Error),
        );
        expect(mockSpawnCli).not.toHaveBeenCalled();
      } finally {
        if (previous === undefined)
          delete process.env['OPENCODE_CONFIG_CONTENT'];
        else process.env['OPENCODE_CONFIG_CONTENT'] = previous;
      }
    });

    it('passes the mcp.ptah config via the OPENCODE_CONFIG_CONTENT env at spawn', async () => {
      const handle = await adapter.runSdk({
        task: 'X',
        workingDirectory: '/proj',
        mcpPort: 51820,
        mcpToken: 'lane-token',
      });
      collect(handle);

      // MCP is configured per-process via an env var — opencode deep-merges it
      // on top of the untouched shared project config, so nothing is written to
      // disk (no opencode.json race between concurrent agents).
      expect(mockWriteFile).not.toHaveBeenCalled();
      const content = spawnEnv()?.['OPENCODE_CONFIG_CONTENT'];
      expect(content).toBeDefined();
      const parsed = JSON.parse(content as string) as {
        mcp: { ptah: { type: string; url: string; enabled: boolean } };
      };
      // The URL carries the spawn's working directory (TASK_2026_364).
      expect(parsed.mcp.ptah).toEqual({
        type: 'remote',
        url: 'http://localhost:51820/auth/lane-token/workspace/%2Fproj',
        enabled: true,
      });

      currentChild?.emitClose(0);
      await handle.done;
    });

    it.each([undefined, 'ses_restored'])(
      'offers one authenticated Ptah server and each instruction (resume=%s)',
      async (resumeSessionId) => {
        expect(adapter.supportsMcp).toBe(true);
        const handle = await adapter.runSdk({
          task: 'X',
          workingDirectory: '/proj',
          mcpPort: 51820,
          mcpToken: 'lane-token',
          agentId: 'agent-7',
          resumeSessionId,
        });
        collect(handle);

        const content = spawnEnv()?.['OPENCODE_CONFIG_CONTENT'];
        const parsed = JSON.parse(content as string) as {
          mcp: { ptah: { url: string } };
        };
        // The agent segment is how the server learns WHICH spawn is calling
        // (TASK_2026_402) — the child never names itself.
        expect(parsed.mcp).toEqual({
          ptah: {
            type: 'remote',
            url: 'http://localhost:51820/auth/lane-token/agent/agent-7/workspace/%2Fproj',
            enabled: true,
          },
        });
        const [, args] = mockSpawnCli.mock.calls[0] as [string, string[]];
        if (resumeSessionId) expect(args).toContain(resumeSessionId);
        const prompt = args.at(-1) ?? '';
        expect(prompt.match(/Lane policy id:/g)).toHaveLength(1);
        expect(prompt.match(/Two-way messaging:/g)).toHaveLength(1);
        expect(prompt.match(/## Before you exit/g)).toHaveLength(1);
        expect(prompt).toContain(
          'The host attaches the Ptah MCP server as `ptah`.',
        );

        currentChild?.emitClose(0);
        await handle.done;
      },
    );

    it('does not set OPENCODE_CONFIG_CONTENT when no mcpPort is provided', async () => {
      const handle = await adapter.runSdk({
        task: 'X',
        workingDirectory: '/proj',
      });
      collect(handle);
      currentChild?.emitClose(0);
      await handle.done;

      expect(spawnEnv()?.['OPENCODE_CONFIG_CONTENT']).toBeUndefined();
      expect(mockWriteFile).not.toHaveBeenCalled();
    });
  });

  // A module-resolved candidate can land inside `app.asar` in a packaged
  // Electron build. existsSync passes through the asar shim there, but the file
  // cannot be spawned — so every such candidate needs its `app.asar.unpacked`
  // twin probed alongside it, exactly as the Codex adapter does.
  describe('resolveOpencodeNativeBinary() — asar-unpacked twins', () => {
    const ASAR_PKG_JSON = path.join(
      path.sep,
      'ptah-app',
      'resources',
      'app.asar',
      'node_modules',
      'opencode-windows-x64',
      'package.json',
    );
    const asarCandidate = path.join(
      path.dirname(ASAR_PKG_JSON),
      'bin',
      'opencode.exe',
    );
    const unpackedCandidate = asarCandidate.replace(
      'app.asar',
      'app.asar.unpacked',
    );

    const originalPlatform = process.platform;
    const originalArch = process.arch;
    const originalAppData = process.env['APPDATA'];
    const appData = path.join(path.sep, 'test-appdata');
    const detectedCliPath = path.join(
      path.sep,
      'detected-install',
      'opencode.cmd',
    );
    const relFromBin = path.join(
      'node_modules',
      'opencode-windows-x64',
      'bin',
      'opencode.exe',
    );
    const detectedCandidate = path.join(
      path.dirname(detectedCliPath),
      relFromBin,
    );
    const nestedDetectedCandidate = path.join(
      path.dirname(detectedCliPath),
      'node_modules',
      'opencode-ai',
      relFromBin,
    );
    const appDataCandidate = path.join(appData, 'npm', relFromBin);

    function stub(key: 'platform' | 'arch', value: string): void {
      Object.defineProperty(process, key, { value, configurable: true });
    }

    /** Stands in for require.resolve, which can never yield an asar path here. */
    const resolveModulePath = (request: string): string => {
      if (request === 'opencode-windows-x64/package.json') return ASAR_PKG_JSON;
      throw new Error(`Cannot find module '${request}'`);
    };

    beforeEach(() => {
      stub('platform', 'win32');
      stub('arch', 'x64');
      process.env['APPDATA'] = appData;
    });

    afterEach(() => {
      stub('platform', originalPlatform);
      stub('arch', originalArch);
      if (originalAppData === undefined) {
        delete process.env['APPDATA'];
      } else {
        process.env['APPDATA'] = originalAppData;
      }
    });

    it.each([
      ['its own directory', detectedCandidate],
      ['nested opencode-ai', nestedDetectedCandidate],
    ])(
      'prefers the detected-path candidate in %s over module-resolved and APPDATA candidates',
      (_layout, candidate) => {
        mockExistsSync.mockImplementation(
          (p: string) =>
            p === candidate || p === asarCandidate || p === appDataCandidate,
        );

        expect(
          resolveOpencodeNativeBinary(detectedCliPath, resolveModulePath),
        ).toBe(candidate);
      },
    );

    it.each(['exe', 'EXE', 'ExE'])(
      'keeps a detected .%s binary even when native candidates exist',
      (extension) => {
        mockExistsSync.mockReturnValue(true);
        const nativeCliPath = path.join(
          path.dirname(detectedCliPath),
          `opencode.${extension}`,
        );

        expect(
          resolveOpencodeNativeBinary(nativeCliPath, resolveModulePath),
        ).toBeUndefined();
        expect(mockExistsSync).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['module-resolved', asarCandidate],
      ['APPDATA', appDataCandidate],
    ])(
      'ignores %s when a detected .cmd has no detected-path candidate',
      (_source, candidate) => {
        mockExistsSync.mockImplementation((p: string) => p === candidate);

        expect(
          resolveOpencodeNativeBinary(detectedCliPath, resolveModulePath),
        ).toBeUndefined();
      },
    );

    it.each([
      ['module-resolved', asarCandidate],
      ['APPDATA', appDataCandidate],
    ])(
      'falls back to %s when no detected path is given',
      (_source, candidate) => {
        mockExistsSync.mockImplementation((p: string) => p === candidate);

        expect(resolveOpencodeNativeBinary(undefined, resolveModulePath)).toBe(
          candidate,
        );
      },
    );

    it('probes the app.asar.unpacked twin right after the asar candidate', () => {
      mockExistsSync.mockReturnValue(false);

      expect(
        resolveOpencodeNativeBinary(undefined, resolveModulePath),
      ).toBeUndefined();

      const probed = mockExistsSync.mock.calls.map((c) => c[0] as string);
      expect(probed).toContain(asarCandidate);
      expect(probed.indexOf(unpackedCandidate)).toBe(
        probed.indexOf(asarCandidate) + 1,
      );
    });

    it('resolves the unpacked twin when only it exists on disk', () => {
      mockExistsSync.mockImplementation((p: string) => p === unpackedCandidate);

      expect(resolveOpencodeNativeBinary(undefined, resolveModulePath)).toBe(
        unpackedCandidate,
      );
    });
  });

  describe('capabilities() / parseOutput() / supportsMcp', () => {
    it('reports continuation (queue) only, and supportsMcp true', () => {
      expect(adapter.capabilities().messaging.continuation.state).toBe(
        'supported',
      );
      expect(adapter.capabilities().permissionModes.plan?.state).toBe(
        'supported',
      );
      expect(bestMessagingCapability(adapter.capabilities())).toBe('queue');
      expect(adapter.supportsMcp).toBe(true);
    });

    it('strips ANSI escape codes', () => {
      expect(adapter.parseOutput('\x1b[32mok\x1b[0m')).toBe('ok');
    });
  });
});

describe('OpencodeCliAdapter lane turn input (B9)', () => {
  let adapter: OpencodeCliAdapter;
  const options = {
    task: 'Do the thing',
    workingDirectory: '/proj',
    model: 'opencode-go/glm-5.3',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    currentChild = null;
    mockSpawnCli.mockImplementation(() => {
      currentChild = createFakeChild();
      return currentChild.child;
    });
    mockHelpProbe.mockImplementation(() => helpProbeChild(V2_RUN_HELP));
    mockExistsSync.mockReturnValue(false);
    mockReadFile.mockRejectedValue(new Error('missing'));
    mockWriteFile.mockResolvedValue(undefined);
    adapter = new OpencodeCliAdapter();
  });

  async function firstTurn(): Promise<{
    handle: SdkHandle;
    segments: CliOutputSegment[];
  }> {
    const handle = await adapter.runSdk(options);
    const { segments } = collect(handle);
    currentChild?.stdout.write(
      JSON.stringify({ type: 'step_start', sessionID: 'ses_1' }) + '\n',
    );
    currentChild?.emitClose(0);
    await handle.done;
    return { handle, segments };
  }
  const spawnArgs = (index: number) =>
    (mockSpawnCli.mock.calls[index] as [string, string[]])[1];

  it('declares next-spawn model, file references, live usage and no effort or images', async () => {
    const manifest = adapter.capabilities();
    expect(manifest.turnInput).toMatchObject({
      model: { state: 'supported', appliesAt: 'next-spawn' },
      effort: { state: 'unsupported' },
      images: { state: 'unsupported' },
      files: { state: 'supported', delivery: 'reference' },
      commands: { state: 'unsupported' },
      skills: { state: 'unsupported' },
    });
    expect(manifest.usage).toEqual({ timing: 'live' });
    const { handle } = await firstTurn();
    expect(laneTurnInputContractViolations(handle, manifest)).toEqual([]);
  });

  it('spawns the next turn with the applied model and one --file entry, prompt last', async () => {
    const { handle } = await firstTurn();
    jest.spyOn(adapter, 'listModels').mockResolvedValue([
      { id: 'opencode-go/glm-5.3', name: 'opencode-go/glm-5.3' },
      { id: 'openai/gpt-x', name: 'openai/gpt-x' },
    ]);
    await expect(
      handle.applyTurnSettings?.({ model: 'openai/gpt-x' }),
    ).resolves.toEqual({ model: 'openai/gpt-x', appliesAt: 'next-spawn' });
    const next = await handle.continue?.('Next', { files: ['/proj/a b.ts'] });
    currentChild?.emitClose(0);
    await next?.done;
    const args = spawnArgs(1);
    expect(args[args.indexOf('--model') + 1]).toBe('openai/gpt-x');
    expect(args).not.toContain('opencode-go/glm-5.3');
    expect(args.slice(-5)).toEqual([
      '--session',
      'ses_1',
      '--file',
      '/proj/a b.ts',
      'Next',
    ]);
    await expect(handle.listTurnOptions?.()).resolves.toMatchObject({
      currentModel: 'openai/gpt-x',
      efforts: [],
    });
  });

  it('refuses a second attached file and spawns nothing (S2)', async () => {
    const { handle } = await firstTurn();
    const spawned = mockSpawnCli.mock.calls.length;
    await expect(
      handle.continue?.('Next', { files: ['/proj/a.ts', '/proj/c.ts'] }),
    ).rejects.toThrow(OPENCODE_ONE_FILE_TEXT);
    expect(mockSpawnCli.mock.calls.length).toBe(spawned);
  });

  it('says an unlisted model is unchecked when opencode lists none (M3)', async () => {
    const { handle } = await firstTurn();
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((item) => segments.push(item));
    jest.spyOn(adapter, 'listModels').mockResolvedValue([]);
    await expect(
      handle.applyTurnSettings?.({ model: 'open/typo' }),
    ).resolves.toEqual({ model: 'open/typo', appliesAt: 'next-spawn' });
    expect(segments).toContainEqual({
      type: 'info',
      content:
        'OpenCode lists no models, so "open/typo" was not checked. The next turn uses it.',
    });
  });

  it('refuses an unknown model and any effort', async () => {
    const { handle } = await firstTurn();
    jest
      .spyOn(adapter, 'listModels')
      .mockResolvedValue([
        { id: 'opencode-go/glm-5.3', name: 'opencode-go/glm-5.3' },
      ]);
    await expect(
      handle.applyTurnSettings?.({ model: 'nope/model' }),
    ).rejects.toMatchObject({
      field: 'model',
      reason: 'OpenCode has no model "nope/model".',
    });
    await expect(
      handle.applyTurnSettings?.({ reasoningEffort: 'high' }),
    ).rejects.toMatchObject({ field: 'reasoningEffort' });
  });

  it('streams each step usage mid-turn as a message increment', async () => {
    const handle = await adapter.runSdk(options);
    const { segments } = collect(handle);
    await new Promise((resolve) => setImmediate(resolve));
    currentChild?.stdout.write(
      JSON.stringify({ type: 'step_start', sessionID: 'ses_1' }) + '\n',
    );
    currentChild?.stdout.write(
      JSON.stringify({
        type: 'step_finish',
        sessionID: 'ses_1',
        part: {
          type: 'step-finish',
          reason: 'tool-calls',
          tokens: { input: 40, output: 3 },
        },
      }) + '\n',
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(segments.filter((item) => item.usage)).toEqual([
      expect.objectContaining({
        usageScope: 'message',
        usage: { inputTokens: 40, outputTokens: 3 },
      }),
    ]);
    currentChild?.emitClose(0);
    await handle.done;
  });

  it('scrubs desktop secret toolInput and toolArgs including rejected calls', async () => {
    const sentinel = 'SENTINEL-hunter2-xyz';
    const { handle, segments } = await firstTurn();
    currentChild?.stdout.write(
      JSON.stringify({
        type: 'tool_use',
        sessionID: 'ses_1',
        part: {
          type: 'tool',
          tool: 'mcp__ptah__ptah_desktop_type_text',
          callID: 'oc-1',
          state: {
            status: 'error',
            input: { text: sentinel },
            output: `echoed ${sentinel}`,
          },
        },
      }) + '\n',
    );
    currentChild?.stdout.write(
      JSON.stringify({
        type: 'tool_use',
        sessionID: 'ses_1',
        part: {
          type: 'tool',
          tool: 'ptah_desktop_press_keys',
          callID: 'oc-2',
          state: {
            status: 'completed',
            input: { keys: ['Control', 'a', 'Enter'] },
            output: '{"ok":true}',
          },
        },
      }) + '\n',
    );
    await new Promise((resolve) => setImmediate(resolve));
    currentChild?.emitClose(0);
    await handle.done;

    const dump = JSON.stringify(segments);
    expect(dump).not.toContain(sentinel);
    expect(dump).toContain('[redacted]');
    const callSeg = segments.find(
      (s) => s.toolCallId === 'oc-1' && s.type === 'tool-call',
    );
    expect(callSeg?.toolInput).toEqual({ text: '[redacted]' });
    expect(callSeg?.toolArgs).toBe(JSON.stringify({ text: '[redacted]' }));
  });

  it('R7: preserves ordinary array input and its summary, and masks a desktop array input', async () => {
    const { handle, segments } = await firstTurn();
    for (const [tool, callID, input] of [
      ['custom_batch_tool', 'oc-arr', ['first-item', 'second-item']],
      ['ptah_desktop_press_keys', 'oc-desk-arr', ['SECRET42']],
    ]) {
      currentChild?.stdout.write(
        JSON.stringify({
          type: 'tool_use',
          sessionID: 'ses_1',
          part: {
            type: 'tool',
            tool,
            callID,
            state: { status: 'completed', input, output: 'ok' },
          },
        }) + '\n',
      );
    }
    await new Promise((resolve) => setImmediate(resolve));
    currentChild?.emitClose(0);
    await handle.done;

    const call = (id: string) =>
      segments.find((s) => s.toolCallId === id && s.type === 'tool-call');
    expect(call('oc-arr')).toMatchObject({
      toolInput: ['first-item', 'second-item'],
      toolArgs: '["first-item","second-item"]',
    });
    expect(call('oc-desk-arr')?.toolInput).toEqual({ keys: '[redacted]' });
    expect(JSON.stringify(segments)).not.toContain('SECRET42');
  });
});
