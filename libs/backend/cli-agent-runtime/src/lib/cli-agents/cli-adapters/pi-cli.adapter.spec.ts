/**
 * PiCliAdapter Unit Tests — RPC mode
 *
 * The adapter spawns the `pi` binary in `--mode rpc` and drives it over a
 * persistent-during-run stdin channel: it writes the initial `prompt` + a
 * `get_state` request, parses JSONL events/responses from stdout, resolves the
 * turn on the RPC-only `agent_settled` event, then kills the child so no
 * persistent process leaks. Tests mock cli-adapter.utils (spawnCli /
 * resolveCliPath / probeCliVersion / probeCliVersionDetailed) so no real
 * process access happens. ensureTokensFresh() is driven through mocked
 * `pi auth check --provider <id>` exit codes (0 ready, 1 not-ready, anything
 * else unknown). Covers: detect() (installed/not, capabilities
 * true), listModels() parsing, runSdk() arg construction (--mode rpc / -a /
 * --model / --thinking, NO positional prompt), initial prompt + get_state written
 * to stdin, session id capture (session header + get_state response),
 * event→segment mapping (text_delta, thinking_delta, tool_execution_start/end),
 * agent_settled → resolve + kill, steer() envelope, continue() re-spawn with
 * --session, and abort → abort envelope + kill.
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
  stdinWrite: jest.Mock;
  pid: number;
  child: EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    stdin: {
      end: jest.Mock;
      write: jest.Mock;
      writable: boolean;
      on: jest.Mock;
    };
    kill: jest.Mock;
    killed: boolean;
    pid: number;
    whenSpawned: Promise<number | null>;
  };
}

/** Incrementing fake PIDs so each spawned child has a distinct tree-kill target. */
let nextFakePid = 4242;

function createFakeChild(): FakeChildControls {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.setEncoding('utf8');
  stderr.setEncoding('utf8');

  const pid = nextFakePid++;
  const stdinWrite = jest.fn().mockReturnValue(true);
  const emitter = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    stdin: {
      end: jest.Mock;
      write: jest.Mock;
      writable: boolean;
      on: jest.Mock;
    };
    kill: jest.Mock;
    killed: boolean;
    pid: number;
    whenSpawned: Promise<number | null>;
  };
  emitter.stdout = stdout;
  emitter.stderr = stderr;
  emitter.pid = pid;
  emitter.whenSpawned = Promise.resolve(pid);
  // RPC mode keeps stdin open and writable for the whole run.
  emitter.stdin = {
    end: jest.fn(),
    write: stdinWrite,
    writable: true,
    on: jest.fn(),
  };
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
    stdinWrite,
    pid,
    child: emitter,
  };
}

let currentChild: FakeChildControls | null = null;
let spawnedChildren: FakeChildControls[] = [];

const mockSpawnCli = jest.fn();
const mockResolveCliPath = jest.fn();
const mockProbeCliVersion = jest.fn();
const mockProbeCliVersionDetailed = jest.fn();
const mockKillProcessTree = jest.fn();

jest.mock('./cli-adapter.utils', () => {
  const actual = jest.requireActual<typeof import('./cli-adapter.utils')>(
    './cli-adapter.utils',
  );
  return {
    ...actual,
    spawnCli: (...args: unknown[]) => mockSpawnCli(...args),
    resolveCliPath: (...args: unknown[]) => mockResolveCliPath(...args),
    probeCliVersion: (...args: unknown[]) => mockProbeCliVersion(...args),
    probeCliVersionDetailed: (...args: unknown[]) =>
      mockProbeCliVersionDetailed(...args),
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

import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { laneTurnInputContractViolations } from '../testing/lane-turn-input-contract';
import { PiCliAdapter } from './pi-cli.adapter';
import type { SdkHandle } from './cli-adapter.interface';
import type {
  AgentRoleDefinition,
  CliOutputSegment,
} from '@ptah-extension/shared';
import { buildTaskPrompt, renderRoleBlock } from './cli-adapter.utils';
import { resolveCliLanePolicy } from '../cli-lane-policy-resolver';
import { LaneInstructionFileStore } from '../lane-instruction-file-store';
import type { IFileSystemProvider } from '@ptah-extension/platform-core';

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

/** Parse the JSONL requests written to a child's stdin. */
function writtenRequests(
  child: FakeChildControls,
): Array<Record<string, unknown>> {
  return child.stdinWrite.mock.calls
    .map(([raw]) => String(raw).trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const flush = () => Promise.resolve();

describe('PiCliAdapter (RPC mode)', () => {
  let adapter: PiCliAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
    currentChild = null;
    spawnedChildren = [];
    mockSpawnCli.mockImplementation(() => {
      currentChild = createFakeChild();
      spawnedChildren.push(currentChild);
      return currentChild.child;
    });
    mockProbeCliVersionDetailed.mockResolvedValue({
      version: undefined,
      exitCode: null,
    });
    adapter = new PiCliAdapter();
  });

  // ---------------------------------------------------------------------------
  // The stored OpenRouter key travels in this lane's own spawn env.
  //
  // GitHub issue #1715, decision O-6: `llm:setApiKey` used to write the key
  // into the host's `process.env`, so this lane got it only because every
  // child inherits the host env — and so did every unrelated lane. The global
  // write is gone, so the delivery has to be explicit here.
  // ---------------------------------------------------------------------------

  describe('runSdk() — stored provider key delivery', () => {
    const spawnEnv = (): NodeJS.ProcessEnv =>
      mockSpawnCli.mock.calls[0][2].env as NodeJS.ProcessEnv;

    async function runWith(
      getProviderKey: jest.Mock<Promise<string | undefined>, [string]>,
    ): Promise<void> {
      const withSecrets = new PiCliAdapter(undefined, undefined, undefined, {
        getProviderKey,
      });
      const handle = await withSecrets.runSdk({
        task: 'Do the thing',
        workingDirectory: '/proj',
      });
      collect(handle);
      currentChild?.stdout.write('{"type":"agent_settled"}\n');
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
      // is the removal Gate 2 kept out.
      const getProviderKey = jest.fn<Promise<string | undefined>, [string]>(
        async (id) => (id === 'openrouter' ? 'sk-or-stored' : 'sk-ant-stored'),
      );

      await runWith(getProviderKey);

      expect(getProviderKey).toHaveBeenCalledTimes(1);
      expect(getProviderKey).not.toHaveBeenCalledWith('anthropic');
      expect(spawnEnv()['ANTHROPIC_API_KEY']).toBeUndefined();
    });

    it('omits the variable entirely when no key is stored', async () => {
      // An empty value is worse than no value: `pi auth check` reads a present
      // variable as a configured credential.
      const getProviderKey = jest.fn<Promise<string | undefined>, [string]>(
        async () => '   ',
      );

      await runWith(getProviderKey);

      expect(spawnEnv()).not.toHaveProperty('OPENROUTER_API_KEY');
    });
  });

  it('emits one summed turn telemetry record at settle without counting turn_end twice', async () => {
    const handle = await adapter.runSdk({
      task: 'Count',
      workingDirectory: '/proj',
      model: 'provider/model',
    });
    const { segments } = collect(handle);
    const write = (value: unknown) =>
      currentChild?.stdout.write(`${JSON.stringify(value)}\n`);
    write({
      type: 'message_end',
      message: {
        role: 'assistant',
        model: 'provider/model',
        usage: {
          input: 10,
          output: 2,
          cacheRead: 3,
          cacheWrite: 1,
          cost: { total: 0.1 },
        },
      },
    });
    write({
      type: 'message_end',
      message: {
        role: 'assistant',
        model: 'provider/model',
        usage: {
          input: 5,
          output: 4,
          cacheRead: 0,
          cacheWrite: 0,
          cost: { total: 0.2 },
        },
      },
    });
    write({
      type: 'turn_end',
      message: {
        role: 'assistant',
        model: 'provider/model',
        usage: { input: 5, output: 4 },
      },
    });
    expect(segments.filter((segment) => segment.turnTelemetry)).toHaveLength(0);
    write({ type: 'agent_settled' });
    await handle.done;
    const telemetry = segments.filter((segment) => segment.turnTelemetry);
    expect(telemetry).toHaveLength(1);
    expect(telemetry[0].turnTelemetry).toMatchObject({
      status: 'reported',
      usage: { inputTokens: 15, outputTokens: 6, modelId: 'provider/model' },
    });
    expect(telemetry[0].usage).toMatchObject({
      inputTokens: 15,
      outputTokens: 6,
    });
    expect(handle).toMatchObject({
      outcomeUsageIsTurnTotal: true,
      usageScope: 'turn',
    });
  });

  it('uses turn_end as fallback and marks a turn with no usage event unavailable', async () => {
    const handle = await adapter.runSdk({
      task: 'Count',
      workingDirectory: '/proj',
      model: 'provider/model',
    });
    const { segments } = collect(handle);
    currentChild?.stdout.write(
      `${JSON.stringify({ type: 'turn_end', message: { role: 'assistant', model: 'provider/model', usage: { input: 7, output: 3 } } })}\n`,
    );
    currentChild?.stdout.write('{"type":"agent_settled"}\n');
    await handle.done;
    expect(
      segments.filter((segment) => segment.turnTelemetry)[0].turnTelemetry,
    ).toMatchObject({
      status: 'reported',
      usage: { inputTokens: 7, outputTokens: 3 },
    });
    const next = await handle.continue?.('Again');
    spawnedChildren[1].stdout.write('{"type":"agent_settled"}\n');
    await next?.done;
    expect(
      segments
        .filter((segment) => segment.turnTelemetry)
        .map((segment) => segment.turnTelemetry?.status),
    ).toEqual(['reported', 'unavailable']);
  });

  it('does not report a complete turn from a valid subset of assistant messages', async () => {
    const handle = await adapter.runSdk({
      task: 'Count',
      workingDirectory: '/proj',
      model: 'provider/model',
    });
    const { segments } = collect(handle);
    const write = (value: unknown) =>
      currentChild?.stdout.write(`${JSON.stringify(value)}\n`);
    write({
      type: 'message_end',
      message: { role: 'assistant', usage: { input: 7, output: 3 } },
    });
    write({
      type: 'message_end',
      message: { role: 'assistant', usage: { output: 2 } },
    });
    write({ type: 'agent_settled' });
    await handle.done;
    const terminal = segments.filter((segment) => segment.turnTelemetry)[0];
    expect(terminal.usage).toBeUndefined();
    expect(terminal.turnTelemetry).toMatchObject({ status: 'unavailable' });
  });

  describe('detect()', () => {
    it('reports installed and a steer messagingMode when the binary is found', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/pi');
      mockProbeCliVersion.mockResolvedValue('pi 0.80.10');

      const result = await adapter.detect();
      expect(result.cli).toBe('pi');
      expect(result.installed).toBe(true);
      expect(result.path).toBe('/usr/local/bin/pi');
      expect(result.version).toBe('pi 0.80.10');
      expect(result.messagingMode).toBe('steer');
    });

    it('reports NOT installed when resolveCliPath returns null', async () => {
      mockResolveCliPath.mockResolvedValue(null);
      const result = await adapter.detect();
      expect(result.installed).toBe(false);
      expect(result.messagingMode).toBe('steer');
    });
  });

  describe('listModels()', () => {
    it('parses `pi --list-models` stdout into id/name pairs', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/pi');
      const models = adapter.listModels();

      await flush();
      currentChild?.stdout.write('openai/gpt-4o\nanthropic/sonnet\n\n');
      currentChild?.emitClose(0);

      expect(await models).toEqual([
        { id: 'openai/gpt-4o', name: 'openai/gpt-4o' },
        { id: 'anthropic/sonnet', name: 'anthropic/sonnet' },
      ]);
      const [, argsArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(argsArg).toEqual(['--list-models']);
    });

    it('turns the Pi 0.80 table into provider/model ids and skips the header', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/pi');
      const models = adapter.listModels();

      await flush();
      currentChild?.stdout.write(
        [
          'provider      model                   context  max-out  thinking  images',
          'ollama-cloud  deepseek-v3.1:671b      163.8K   32.8K    yes       no    ',
          'ollama-cloud  deepseek-v3.2           163.8K   32.8K    yes       no    ',
          'openai        gpt-6-sol               272K     128K     yes       yes   ',
          '',
        ].join('\n'),
      );
      currentChild?.emitClose(0);

      expect(await models).toEqual([
        {
          id: 'ollama-cloud/deepseek-v3.1:671b',
          name: 'ollama-cloud/deepseek-v3.1:671b',
        },
        {
          id: 'ollama-cloud/deepseek-v3.2',
          name: 'ollama-cloud/deepseek-v3.2',
        },
        { id: 'openai/gpt-6-sol', name: 'openai/gpt-6-sol' },
      ]);
    });

    it('returns an empty list when the probe produces no output', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/pi');
      const models = adapter.listModels();
      await flush();
      currentChild?.emitClose(0);
      expect(await models).toEqual([]);
    });
  });

  describe('runSdk() — launch check', () => {
    it('spawns no child when the launch check throws', async () => {
      const refusal = new Error('launch refused');
      await expect(
        adapter.runSdk({
          task: 'Do the thing',
          workingDirectory: '/proj',
          checkLaunch: () => {
            throw refusal;
          },
        }),
      ).rejects.toBe(refusal);
      expect(mockSpawnCli).not.toHaveBeenCalled();
    });

    it('checks the launch once and spawns when it passes', async () => {
      const checkLaunch = jest.fn();
      const handle = await adapter.runSdk({
        task: 'Do the thing',
        workingDirectory: '/proj',
        checkLaunch,
      });
      collect(handle);
      expect(checkLaunch).toHaveBeenCalledTimes(1);
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      currentChild?.stdout.write('{"type":"agent_settled"}\n');
      await handle.done;
    });
  });

  describe('runSdk() — argument construction', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };

    it('spawns --mode rpc with -a and NO positional prompt', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const [binaryArg, argsArg] = mockSpawnCli.mock.calls[0] as [
        string,
        string[],
      ];
      expect(binaryArg).toBe('pi');
      expect(argsArg.slice(0, 3)).toEqual(['--mode', 'rpc', '-a']);
      // Prompt travels over stdin now, not as a positional argument.
      expect(argsArg).not.toContain('Do the thing');
    });

    it('adds --model and --thinking when provided', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        model: 'openai/gpt-4o',
        reasoningEffort: 'high',
      });
      collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const [, argsArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(argsArg[argsArg.indexOf('--model') + 1]).toBe('openai/gpt-4o');
      expect(argsArg[argsArg.indexOf('--thinking') + 1]).toBe('high');
    });

    it('adds --session when resuming a session', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        resumeSessionId: 'sess-uuid',
      });
      collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const [, argsArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(argsArg[argsArg.indexOf('--session') + 1]).toBe('sess-uuid');
    });

    it('still passes -a and adds no approval flag when autoApprove is false', async () => {
      // Pi has no tool-approval gate — autoApprove:false is a documented no-op.
      const handle = await adapter.runSdk({
        ...baseOptions,
        autoApprove: false,
      });
      collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const [, argsArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(argsArg).toContain('-a');
      expect(argsArg).not.toContain('--no-approve');
    });

    it.each([undefined, 'sess-uuid'])(
      'offers no Ptah attachment and requires a final-message report (resume=%s)',
      async (resumeSessionId) => {
        // Pi has no MCP transport. Transport support is tracked separately.
        expect(adapter.supportsMcp).toBe(false);
        const handle = await adapter.runSdk({
          ...baseOptions,
          agentId: 'pi-lane',
          mcpPort: 51820,
          mcpToken: 'fixture-token',
          resumeSessionId,
        });
        collect(handle);
        if (!currentChild) throw new Error('Pi did not spawn');
        const prompt = String(writtenRequests(currentChild)[0]?.['message']);
        expect(prompt).not.toContain('Two-way messaging:');
        expect(prompt.match(/## Before you exit/g)).toHaveLength(1);
        expect(prompt).toContain(
          'the absolute path of each file, and anything you could not do',
        );
        currentChild?.stdout.write(
          JSON.stringify({ type: 'agent_settled' }) + '\n',
        );
        await handle.done;

        const [, argsArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
        expect(argsArg.join(' ')).not.toContain('51820');
        expect(argsArg.join(' ')).not.toContain('fixture-token');
      },
    );

    it('passes binaryPath through to spawnCli when provided', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        binaryPath: 'C:/pi/bin/pi.exe',
      });
      collect(handle);
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      expect(mockSpawnCli.mock.calls[0][2]).toEqual(
        expect.objectContaining({ windowsJobPolicy: 'job' }),
      );
      const [binaryArg] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(binaryArg).toBe('C:/pi/bin/pi.exe');
    });
  });

  describe('runSdk() — stdin channel', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };

    it('writes the initial prompt then a get_state request, keeping stdin open', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);

      const requests = writtenRequests(currentChild!);
      expect(requests[0]).toEqual({
        type: 'prompt',
        message: expect.stringContaining('Do the thing'),
        id: 'p1',
      });
      expect(requests[1]).toEqual({ type: 'get_state', id: 's0' });
      // Persistent channel — stdin.end() must NOT be called.
      expect(currentChild?.child.stdin.end).not.toHaveBeenCalled();

      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;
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
      model: 'openai/gpt-4o',
      reasoningEffort: 'high',
    };

    it('declares the additive system prompt channel', () => {
      expect(adapter.roleChannel).toBe('system-prompt');
    });

    it('writes the policy once to a process instruction file and leaves it out of RPC task text', async () => {
      const store = new LaneInstructionFileStore({} as IFileSystemProvider);
      const path = '/proj/.ptah/lanes/pi-lane/pi-append-system.md';
      const write = jest.spyOn(store, 'write').mockResolvedValue(path);
      const handle = await adapter.runSdk({
        ...baseOptions,
        role,
        agentId: 'pi-lane',
        instructionFileStore: store,
      });
      const [, args] = mockSpawnCli.mock.calls[0] as [string, string[]];
      expect(args[args.indexOf('--append-system-prompt') + 1]).toBe(path);
      expect(handle.getLanePolicyDelivery?.()).toBe('system-prompt');
      expect(write).toHaveBeenCalledWith(
        '/proj',
        'pi-lane',
        'pi-append-system.md',
        expect.stringContaining('Lane policy id: ptah-lane-policy-v2'),
      );
      const content = write.mock.calls[0][3];
      expect(
        content.match(/Lane policy id: ptah-lane-policy-v2/g),
      ).toHaveLength(1);
      expect(content).toContain('HARNESS CONTEXT');
      expect(content).toContain(renderRoleBlock(role, 'pi'));
      const [firstPrompt] = writtenRequests(spawnedChildren[0]);
      expect(String(firstPrompt['message'])).not.toContain('Lane policy id:');
      expect(String(firstPrompt['message'])).not.toContain('HARNESS CONTEXT');
      currentChild?.emitClose(0);
      await handle.done;
    });

    it('rewrites the policy file before each follow-up process and falls back to RPC text on write failure', async () => {
      const store = new LaneInstructionFileStore({} as IFileSystemProvider);
      const path = '/proj/.ptah/lanes/pi-lane/pi-append-system.md';
      const write = jest.spyOn(store, 'write').mockResolvedValue(path);
      const handle = await adapter.runSdk({
        ...baseOptions,
        role,
        agentId: 'pi-lane',
        instructionFileStore: store,
      });
      spawnedChildren[0].stdout.write(
        JSON.stringify({ type: 'session', version: 3, id: 'sess-file' }) + '\n',
      );
      spawnedChildren[0].stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const followUp = await handle.continue?.('second turn');
      expect(write).toHaveBeenCalledTimes(2);
      const [, args] = mockSpawnCli.mock.calls[1] as [string, string[]];
      expect(args[args.indexOf('--append-system-prompt') + 1]).toBe(path);
      spawnedChildren[1].stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await followUp?.done;

      write.mockRejectedValueOnce(new Error('locked'));
      const fallback = await handle.continue?.('third turn');
      const [, fallbackArgs] = mockSpawnCli.mock.calls[2] as [string, string[]];
      expect(fallbackArgs).not.toContain('--append-system-prompt');
      expect(
        String(writtenRequests(spawnedChildren[2])[0]['message']),
      ).toContain('Lane policy id: ptah-lane-policy-v2');
      spawnedChildren[2].stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await fallback?.done;
    });

    it('spawns no follow-up child when a grant starts during the instruction write', async () => {
      const store = new LaneInstructionFileStore({} as IFileSystemProvider);
      const path = '/proj/.ptah/lanes/pi-lane/pi-append-system.md';
      const grant = { active: false };
      const refusal = new Error('desktop grant active');
      const checkLaunch = jest.fn(() => {
        if (grant.active) throw refusal;
      });
      jest
        .spyOn(store, 'write')
        .mockResolvedValueOnce(path)
        .mockImplementationOnce(async () => {
          grant.active = true;
          return path;
        });
      const handle = await adapter.runSdk({
        ...baseOptions,
        role,
        agentId: 'pi-lane',
        instructionFileStore: store,
        checkLaunch,
      });
      spawnedChildren[0].stdout.write(
        JSON.stringify({ type: 'session', version: 3, id: 'sess-file' }) + '\n',
      );
      spawnedChildren[0].stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      await expect(handle.continue?.('second turn')).rejects.toBe(refusal);
      expect(mockSpawnCli).toHaveBeenCalledTimes(1);
      expect(checkLaunch).toHaveBeenCalledTimes(2);
    });

    it('keeps the policy in follow-up RPC text when neither instruction write succeeds', async () => {
      const store = new LaneInstructionFileStore({} as IFileSystemProvider);
      jest.spyOn(store, 'write').mockRejectedValue(new Error('locked'));
      const handle = await adapter.runSdk({
        ...baseOptions,
        role,
        agentId: 'pi-lane',
        instructionFileStore: store,
      });
      spawnedChildren[0].stdout.write(
        JSON.stringify({ type: 'session', version: 3, id: 'sess-file' }) + '\n',
      );
      spawnedChildren[0].stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const followUp = await handle.continue?.('second turn');
      const [, args] = mockSpawnCli.mock.calls[1] as [string, string[]];
      expect(args).not.toContain('--append-system-prompt');
      expect(
        String(writtenRequests(spawnedChildren[1])[0]['message']),
      ).toContain('Lane policy id: ptah-lane-policy-v2');
      spawnedChildren[1].stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await followUp?.done;
    });

    it('includes the policy in a new resumed process when no instruction file proves delivery', async () => {
      const handle = await adapter.runSdk({
        ...baseOptions,
        resumeSessionId: 'external-session',
      });
      expect(
        String(writtenRequests(spawnedChildren[0])[0]['message']),
      ).toContain('Lane policy id: ptah-lane-policy-v2');
      currentChild?.emitClose(0);
      await handle.done;
    });

    it('sends the role block in the first stdin prompt and not on continuation', async () => {
      const handle = await adapter.runSdk({ ...baseOptions, role });
      collect(handle);

      const [firstPrompt] = writtenRequests(spawnedChildren[0]);
      expect(firstPrompt).toEqual({
        type: 'prompt',
        message: buildTaskPrompt({ ...baseOptions, role }, 'pi'),
        id: 'p1',
      });
      expect(String(firstPrompt['message'])).toContain(
        renderRoleBlock(role, 'pi'),
      );

      spawnedChildren[0].stdout.write(
        JSON.stringify({ type: 'session', version: 3, id: 'sess-role' }) + '\n',
      );
      spawnedChildren[0].stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const outcome = await handle.continue?.('now add tests');
      const [continuedPrompt] = writtenRequests(spawnedChildren[1]);
      expect(continuedPrompt).toEqual({
        type: 'prompt',
        message: 'now add tests',
        id: 'p1',
      });

      spawnedChildren[1].stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await outcome?.done;
    });

    it('spawns with identical arguments whether or not a role is set', async () => {
      for (const options of [baseOptions, { ...baseOptions, role }]) {
        const handle = await adapter.runSdk(options);
        collect(handle);
        currentChild?.stdout.write(
          JSON.stringify({ type: 'agent_settled' }) + '\n',
        );
        await handle.done;
      }

      const [, roleless] = mockSpawnCli.mock.calls[0] as [string, string[]];
      const [, withRole] = mockSpawnCli.mock.calls[1] as [string, string[]];
      expect(withRole).toEqual(roleless);
    });
  });

  describe('runSdk() — session id capture', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };

    it('captures the session id from the session header line', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'session',
          version: 3,
          id: 'uuid-123',
          cwd: '/proj',
        }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      expect(handle.getSessionId?.()).toBe('uuid-123');
      // Session header produces no segment.
      expect(segments.filter((segment) => !segment.turnTelemetry)).toHaveLength(
        0,
      );
    });

    it.each([
      {
        label: 'native',
        fields: {
          model: { provider: 'anthropic', id: 'claude-sonnet', name: 'Sonnet' },
          thinkingLevel: 'high',
        },
        model: 'anthropic/claude-sonnet',
        effort: 'high',
      },
      { label: 'unknown', fields: {}, model: null, effort: null },
      {
        label: 'effort only',
        fields: { model: { id: 'invalid' }, thinkingLevel: 'off' },
        model: null,
        effort: 'off',
      },
    ])(
      'captures session identity and $label settings from get_state',
      async ({ fields, model, effort }) => {
        const handle = await adapter.runSdk({
          ...baseOptions,
          model: 'requested-model',
          reasoningEffort: 'medium',
        });
        collect(handle);

        currentChild?.stdout.write(
          JSON.stringify({
            type: 'response',
            command: 'get_state',
            success: true,
            id: 's0',
            data: {
              sessionId: 'uuid-gs',
              sessionFile: '/sessions/uuid-gs.json',
              ...fields,
            },
          }) + '\n',
        );
        currentChild?.stdout.write(
          JSON.stringify({ type: 'agent_settled' }) + '\n',
        );
        await handle.done;

        expect(handle.getSessionId?.()).toBe('uuid-gs');
        expect(handle.supportsContinuation?.()).toBe(true);
        expect(handle.reportedSession?.()).toEqual({
          model,
          effort,
          efforts: { provenance: 'unknown' },
        });
      },
    );
  });

  describe('runSdk() — JSONL → segment mapping', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };

    it('maps text_delta message_update events to text segments', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { output, segments } = collect(handle);

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'message_update',
          message: {},
          assistantMessageEvent: {
            type: 'text_delta',
            contentIndex: 0,
            delta: 'Hello',
          },
        }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const text = segments.filter((s) => s.type === 'text');
      expect(text).toHaveLength(1);
      expect(text[0].content).toBe('Hello');
      expect(output.join('')).toContain('Hello');
    });

    it('maps thinking_delta message_update events to thinking segments', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'message_update',
          assistantMessageEvent: {
            type: 'thinking_delta',
            contentIndex: 0,
            delta: 'Let me think',
          },
        }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const thinking = segments.filter((s) => s.type === 'thinking');
      expect(thinking).toHaveLength(1);
      expect(thinking[0].content).toBe('Let me think');
    });

    it('maps tool_execution_start to a tool-call segment', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'tool_execution_start',
          toolCallId: 'tc-1',
          toolName: 'read_file',
          args: { path: '/proj/a.ts' },
        }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const call = segments.find((s) => s.type === 'tool-call');
      expect(call?.toolName).toBe('read_file');
      expect(call?.toolCallId).toBe('tc-1');
      expect(call?.toolArgs).toBe(JSON.stringify({ path: '/proj/a.ts' }));
    });

    it('maps a successful tool_execution_end to a tool-result segment', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'tool_execution_end',
          toolCallId: 'tc-1',
          toolName: 'read_file',
          result: 'file contents',
          isError: false,
        }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const resultSeg = segments.find((s) => s.type === 'tool-result');
      expect(resultSeg?.content).toBe('file contents');
      expect(resultSeg?.toolCallId).toBe('tc-1');
    });

    it('maps a failed tool_execution_end to a tool-result-error segment', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);

      currentChild?.stdout.write(
        JSON.stringify({
          type: 'tool_execution_end',
          toolCallId: 'tc-2',
          toolName: 'run',
          result: { message: 'boom' },
          isError: true,
        }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const errSeg = segments.find((s) => s.type === 'tool-result-error');
      expect(errSeg?.content).toBe(JSON.stringify({ message: 'boom' }));
      expect(errSeg?.toolCallId).toBe('tc-2');
    });

    it('does NOT settle on agent_end with willRetry (waits for agent_settled)', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);

      let resolved = false;
      handle.done.then(() => {
        resolved = true;
      });

      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_end', willRetry: true }) + '\n',
      );
      await flush();
      expect(resolved).toBe(false);
      expect(currentChild?.killed).toBe(false);

      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;
      expect(resolved).toBe(true);
    });

    it('skips non-JSON lines defensively', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);

      currentChild?.stdout.write('welcome banner text\n');
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      expect(segments.filter((segment) => !segment.turnTelemetry)).toHaveLength(
        0,
      );
    });

    it('emits an error segment for stderr and a non-zero exit', async () => {
      const handle = await adapter.runSdk(baseOptions);
      const { segments } = collect(handle);

      currentChild?.stderr.write('fatal: authentication failed\n');
      currentChild?.emitClose(1);
      await handle.done;

      const errors = segments.filter((s) => s.type === 'error');
      expect(
        errors.some((e) => e.content.includes('authentication failed')),
      ).toBe(true);
      expect(errors.some((e) => e.content.includes('exited with code 1'))).toBe(
        true,
      );
    });
  });

  describe('runSdk() — settle / steer / continue / abort lifecycle', () => {
    const baseOptions = { task: 'Do the thing', workingDirectory: '/proj' };

    it('resolves done and kills the child on agent_settled', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);

      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      const code = await handle.done;

      expect(code).toBe(0);
      expect(mockKillProcessTree).toHaveBeenCalledWith(currentChild?.pid);
      // Teardown writes a best-effort abort envelope before killing.
      const requests = writtenRequests(currentChild!);
      expect(requests.some((r) => r['type'] === 'abort')).toBe(true);
    });

    it('steer() writes a steer envelope to the live child stdin', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);

      handle.steer?.('also handle errors');
      const requests = writtenRequests(currentChild!);
      expect(requests).toContainEqual({
        type: 'steer',
        message: 'also handle errors',
      });

      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;
    });

    it('continue() re-spawns with --session and re-points steering to the new child', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);

      // First turn: capture a session id, then settle.
      currentChild?.stdout.write(
        JSON.stringify({ type: 'session', version: 3, id: 'sess-1' }) + '\n',
      );
      currentChild?.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await handle.done;

      const firstChild = spawnedChildren[0];
      expect(mockKillProcessTree).toHaveBeenCalledWith(firstChild.pid);

      // Continue: re-spawns with --session <captured id>.
      const outcome = await handle.continue!('now add tests');
      const secondChild = spawnedChildren[1];
      expect(secondChild).toBeDefined();

      const [, secondArgs] = mockSpawnCli.mock.calls[1] as [string, string[]];
      expect(secondArgs[secondArgs.indexOf('--session') + 1]).toBe('sess-1');

      const secondRequests = writtenRequests(secondChild);
      expect(secondRequests[0]).toEqual({
        type: 'prompt',
        message: 'now add tests',
        id: 'p1',
      });

      // Steering now targets the NEW child.
      handle.steer?.('and lint');
      expect(
        writtenRequests(secondChild).some(
          (r) => r['type'] === 'steer' && r['message'] === 'and lint',
        ),
      ).toBe(true);

      secondChild.stdout.write(
        JSON.stringify({ type: 'agent_settled' }) + '\n',
      );
      await outcome.done;
      expect(mockKillProcessTree).toHaveBeenCalledWith(secondChild.pid);
    });

    it('writes an abort envelope and kills the child on abort', async () => {
      const handle = await adapter.runSdk(baseOptions);
      collect(handle);

      handle.abort.abort();
      currentChild?.emitClose(null, 'SIGTERM');
      const code = await handle.done;

      expect(mockKillProcessTree).toHaveBeenCalledWith(currentChild?.pid);
      const requests = writtenRequests(currentChild!);
      expect(requests.some((r) => r['type'] === 'abort')).toBe(true);
      expect(code).toBe(1);
    });
  });

  describe('ensureTokensFresh()', () => {
    const ENV_KEYS = [
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'DEEPSEEK_API_KEY',
      'GEMINI_API_KEY',
      'MISTRAL_API_KEY',
      'GROQ_API_KEY',
      'XAI_API_KEY',
      'OPENROUTER_API_KEY',
    ];
    const PROVIDERS = [
      'anthropic',
      'openai',
      'deepseek',
      'google',
      'mistral',
      'groq',
      'xai',
      'openrouter',
    ];
    const savedEnv: Record<string, string | undefined> = {};

    /** Resolve `pi auth check --provider <id>` with a per-provider exit code. */
    function authCheckExits(exits: Record<string, number | null>): void {
      mockProbeCliVersionDetailed.mockImplementation(
        async (_bin: string, args: string[]) => {
          const provider = args[args.indexOf('--provider') + 1];
          return { version: undefined, exitCode: exits[provider] ?? null };
        },
      );
    }

    beforeEach(() => {
      mockResolveCliPath.mockResolvedValue('/usr/bin/pi');
      for (const k of ENV_KEYS) {
        savedEnv[k] = process.env[k];
        delete process.env[k];
      }
    });

    afterEach(() => {
      for (const k of ENV_KEYS) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
      }
    });

    it('runs `pi auth check --provider <id>` for every candidate provider', async () => {
      await adapter.ensureTokensFresh();
      expect(mockProbeCliVersionDetailed).toHaveBeenCalledTimes(
        PROVIDERS.length,
      );
      for (const provider of PROVIDERS) {
        expect(mockProbeCliVersionDetailed).toHaveBeenCalledWith(
          '/usr/bin/pi',
          ['auth', 'check', '--provider', provider],
          expect.any(Number),
          undefined,
        );
      }
    });

    it('returns true when any provider check exits 0 (ready)', async () => {
      authCheckExits({ anthropic: 0, openai: 1 });
      expect(await adapter.ensureTokensFresh()).toBe(true);
    });

    it('keeps auth unknown when every shortlisted provider is not-ready', async () => {
      authCheckExits(
        Object.fromEntries(PROVIDERS.map((provider) => [provider, 1])),
      );
      expect(await adapter.ensureTokensFresh()).toBe(true);
    });

    it('returns true from an env var when checks are not-ready', async () => {
      authCheckExits(
        Object.fromEntries(PROVIDERS.map((provider) => [provider, 1])),
      );
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-env';
      expect(await adapter.ensureTokensFresh()).toBe(true);
    });

    it('keeps a mix of definite negatives and timeouts unknown', async () => {
      authCheckExits({ anthropic: 1, openai: null });
      expect(await adapter.ensureTokensFresh()).toBe(true);
    });

    it('keeps a synchronous spawner throw unknown and settles the other probes', async () => {
      const { probeCliVersionDetailed } = jest.requireActual<
        typeof import('./cli-adapter.utils')
      >('./cli-adapter.utils');
      const spawner = {
        spawnProcess: jest.fn(() => {
          throw new Error('synthetic spawn failure');
        }),
      };
      mockProbeCliVersionDetailed
        .mockResolvedValue({ version: undefined, exitCode: 1 })
        .mockImplementationOnce(probeCliVersionDetailed);

      await expect(new PiCliAdapter(spawner).ensureTokensFresh()).resolves.toBe(
        true,
      );
      expect(spawner.spawnProcess).toHaveBeenCalledTimes(1);
      expect(mockProbeCliVersionDetailed).toHaveBeenCalledTimes(
        PROVIDERS.length,
      );
    });

    it('returns true from an env var when every check is unknown', async () => {
      process.env['OPENAI_API_KEY'] = 'sk-env';
      expect(await adapter.ensureTokensFresh()).toBe(true);
    });

    it('treats exit 2, other exit codes and timeouts (null) as unknown', async () => {
      authCheckExits({ anthropic: 2, openai: 127, google: null });
      // Every provider unknown (no exit 1 anywhere) -> optimistic true.
      expect(await adapter.ensureTokensFresh()).toBe(true);
    });

    it('stays optimistic (true) and logs when every check is unknown (older Pi)', async () => {
      const logger = createMockLogger();
      const loggedAdapter = new PiCliAdapter(
        undefined,
        undefined,
        logger as unknown as Logger,
      );
      expect(await loggedAdapter.ensureTokensFresh()).toBe(true);
      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining(
          'auth status unknown after checking common providers',
        ),
      );
    });

    it('uses the bare `pi` command when the binary path cannot be resolved', async () => {
      mockResolveCliPath.mockResolvedValue(null);
      await adapter.ensureTokensFresh();
      expect(mockProbeCliVersionDetailed).toHaveBeenCalledWith(
        'pi',
        expect.arrayContaining(['auth', 'check']),
        expect.any(Number),
        undefined,
      );
    });
  });

  describe('capabilities() / parseOutput() / supportsMcp', () => {
    it('reports a steering capability and supportsMcp false', () => {
      expect(adapter.capabilities().messaging.steer.state).toBe('supported');
      expect(adapter.capabilities().limitReader.state).toBe(
        'no-reliable-source',
      );
      expect(adapter.supportsMcp).toBe(false);
    });

    it('has no built-in lane policy because no permission mode is verified', () => {
      expect(() =>
        resolveCliLanePolicy({
          cli: 'pi',
          manifest: adapter.capabilities(),
          saved: {},
          request: {},
        }),
      ).toThrow('supports no verified permission mode');
    });

    it('strips ANSI escape codes', () => {
      expect(adapter.parseOutput('\x1b[32mok\x1b[0m')).toBe('ok');
    });
  });
});

describe('PiCliAdapter lane turn input (B9)', () => {
  let adapter: PiCliAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
    currentChild = null;
    spawnedChildren = [];
    mockSpawnCli.mockImplementation(() => {
      currentChild = createFakeChild();
      spawnedChildren.push(currentChild);
      return currentChild.child;
    });
    mockProbeCliVersionDetailed.mockResolvedValue({
      version: undefined,
      exitCode: null,
    });
    adapter = new PiCliAdapter();
  });

  async function firstTurn(): Promise<{
    handle: SdkHandle;
    segments: CliOutputSegment[];
  }> {
    const handle = await adapter.runSdk({
      task: 'Count',
      workingDirectory: '/proj',
      model: 'provider/model',
    });
    const { segments } = collect(handle);
    currentChild?.stdout.write(
      `${JSON.stringify({ type: 'session', id: 'pi-session-1' })}\n`,
    );
    currentChild?.stdout.write('{"type":"agent_settled"}\n');
    await handle.done;
    return { handle, segments };
  }

  it('declares next-spawn settings, live usage and images unsupported per A7', async () => {
    const manifest = adapter.capabilities();
    expect(manifest.turnInput).toMatchObject({
      model: { state: 'supported', appliesAt: 'next-spawn' },
      effort: { state: 'supported', appliesAt: 'next-spawn' },
      images: {
        state: 'unsupported',
        reason: 'Pi image input over RPC is not confirmed.',
      },
      files: { state: 'unsupported' },
      commands: { state: 'unsupported' },
      skills: { state: 'unsupported' },
    });
    expect(manifest.usage).toEqual({ timing: 'live' });
    const { handle } = await firstTurn();
    expect(laneTurnInputContractViolations(handle, manifest)).toEqual([]);
  });

  it('spawns the next turn with the applied model and thinking level', async () => {
    const { handle } = await firstTurn();
    jest.spyOn(adapter, 'listModels').mockResolvedValue([
      { id: 'provider/model', name: 'provider/model' },
      { id: 'provider/other', name: 'provider/other' },
    ]);
    await expect(
      handle.applyTurnSettings?.({
        model: 'provider/other',
        reasoningEffort: 'high',
      }),
    ).resolves.toEqual({
      model: 'provider/other',
      reasoningEffort: 'high',
      appliesAt: 'next-spawn',
    });
    const next = await handle.continue?.('Again');
    spawnedChildren[1].stdout.write('{"type":"agent_settled"}\n');
    await next?.done;
    const args = (mockSpawnCli.mock.calls[1] as [string, string[]])[1];
    expect(args[args.indexOf('--model') + 1]).toBe('provider/other');
    expect(args[args.indexOf('--thinking') + 1]).toBe('high');
    await expect(handle.listTurnOptions?.()).resolves.toMatchObject({
      currentModel: 'provider/other',
      currentEffort: 'high',
      efforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    });
  });

  it('refuses an unknown model and thinking level', async () => {
    const { handle } = await firstTurn();
    jest
      .spyOn(adapter, 'listModels')
      .mockResolvedValue([{ id: 'provider/model', name: 'provider/model' }]);
    await expect(
      handle.applyTurnSettings?.({ model: 'nope/x' }),
    ).rejects.toMatchObject({
      field: 'model',
      reason: 'Pi has no model "nope/x".',
    });
    await expect(
      handle.applyTurnSettings?.({ reasoningEffort: 'inherit' }),
    ).rejects.toMatchObject({
      field: 'reasoningEffort',
      reason: 'Pi has no thinking level "inherit".',
    });
  });

  it('streams each message_end usage before the turn settles', async () => {
    const handle = await adapter.runSdk({
      task: 'Count',
      workingDirectory: '/proj',
      model: 'provider/model',
    });
    const { segments } = collect(handle);
    currentChild?.stdout.write(
      `${JSON.stringify({ type: 'message_end', message: { role: 'assistant', model: 'provider/model', usage: { input: 10, output: 2, cacheRead: 3 } } })}\n`,
    );
    expect(segments.filter((segment) => segment.usage)).toEqual([
      {
        type: 'info',
        content: 'Pi message usage.',
        usageScope: 'message',
        usage: {
          model: 'provider/model',
          inputTokens: 10,
          outputTokens: 2,
          cacheReadTokens: 3,
        },
      },
    ]);
    currentChild?.stdout.write('{"type":"agent_settled"}\n');
    await handle.done;
    expect(
      segments
        .filter((segment) => segment.usage)
        .map((segment) => segment.usageScope),
    ).toEqual(['message', 'turn']);
  });
});
