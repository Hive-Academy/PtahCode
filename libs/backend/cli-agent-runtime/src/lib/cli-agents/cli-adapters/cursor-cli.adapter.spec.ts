/**
 * CursorCliAdapter Unit Tests
 *
 * The adapter runs in-process via @cursor/sdk (Agent.create → send →
 * run.stream()). Tests mock the SDK module and drive a fake run stream.
 * Covers: key resolution order (CURSOR_API_KEY env → injected resolver),
 * detect()/ensureTokensFresh() gated on API key, runSdk() streaming
 * of SDKMessage events, tool-call dedup, AbortSignal → run.cancel(), resume
 * via Agent.resume, and the missing-key error path.
 */

// ---- Mocks declared before importing the adapter ----

interface FakeRunControls {
  push: (message: unknown) => void;
  end: () => void;
  cancel: jest.Mock;
  run: {
    id: string;
    agentId: string;
    stream: () => AsyncGenerator<unknown, void>;
    wait: jest.Mock;
    cancel: jest.Mock;
  };
}

/**
 * Build a fake Run whose stream() yields messages pushed via push() and
 * completes after end() is called. Backed by a simple async queue.
 */
function createFakeRun(agentId: string): FakeRunControls {
  const queue: unknown[] = [];
  let ended = false;
  let notify: (() => void) | null = null;

  const wake = (): void => {
    if (notify) {
      const n = notify;
      notify = null;
      n();
    }
  };

  async function* stream(): AsyncGenerator<unknown, void> {
    for (;;) {
      if (queue.length > 0) {
        yield queue.shift();
        continue;
      }
      if (ended) return;
      await new Promise<void>((resolve) => {
        notify = resolve;
      });
    }
  }

  const cancel = jest.fn(async () => {
    ended = true;
    wake();
  });

  return {
    push: (message: unknown) => {
      queue.push(message);
      wake();
    },
    end: () => {
      ended = true;
      wake();
    },
    cancel,
    run: {
      id: 'run-1',
      agentId,
      stream,
      cancel,
      wait: jest.fn(async () => ({ id: 'run-1', status: 'completed' })),
    },
  };
}

const mockSend = jest.fn();
const mockClose = jest.fn();
const mockCreate = jest.fn();
const mockResume = jest.fn();
const mockModelsList = jest.fn();

jest.mock('@cursor/sdk', () => ({
  Agent: {
    create: (...args: unknown[]) => mockCreate(...args),
    resume: (...args: unknown[]) => mockResume(...args),
  },
  Cursor: {
    models: { list: (...args: unknown[]) => mockModelsList(...args) },
  },
}));

// The adapter must source its key from env + the injected resolver, never
// from a settings file on disk (TASK_2026_538).
jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return { ...actual, readFileSync: jest.fn() };
});

import * as fs from 'fs';
import { CursorCliAdapter } from './cursor-cli.adapter';
import { laneTurnInputContractViolations } from '../testing/lane-turn-input-contract';
import type { CliOutputSegment } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SdkHandle } from './cli-adapter.interface';
import type { AgentRoleDefinition } from '@ptah-extension/shared';
import { buildTaskPrompt, renderRoleBlock } from './cli-adapter.utils';

const ORIGINAL_ENV = process.env;

describe('CursorCliAdapter', () => {
  let adapter: CursorCliAdapter;
  let resolveKey: jest.Mock<Promise<string | undefined>, []>;
  let currentRun: FakeRunControls | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, CURSOR_API_KEY: 'test-key' };
    currentRun = null;
    resolveKey = jest.fn(async () => undefined);

    mockCreate.mockImplementation(async () => {
      currentRun = createFakeRun('agent-abc');
      return {
        agentId: 'agent-abc',
        send: (...args: unknown[]) => {
          mockSend(...args);
          return Promise.resolve(currentRun!.run);
        },
        close: mockClose,
      };
    });

    adapter = new CursorCliAdapter(undefined, resolveKey);
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it('advertises an empty effort list for routing', () => {
    expect(adapter.laneEfforts()).toEqual([]);
  });

  describe('API key resolution (env → injected resolver)', () => {
    it('prefers CURSOR_API_KEY over the resolver value', async () => {
      resolveKey.mockResolvedValue('secret-key');

      const result = await adapter.detect();
      expect(result.installed).toBe(true);
      expect(resolveKey).not.toHaveBeenCalled();
    });

    it('uses the resolver value (trimmed) when CURSOR_API_KEY is unset', async () => {
      delete process.env['CURSOR_API_KEY'];
      resolveKey.mockResolvedValue('  secret-key  ');

      const result = await adapter.detect();
      expect(result.installed).toBe(true);
      expect(await adapter.ensureTokensFresh()).toBe(true);
      expect(resolveKey).toHaveBeenCalledTimes(2);
    });

    it('reports no key when both env and resolver values are blank', async () => {
      process.env['CURSOR_API_KEY'] = '   ';
      resolveKey.mockResolvedValue('  ');

      const result = await adapter.detect();
      expect(result.installed).toBe(false);
      expect(await adapter.ensureTokensFresh()).toBe(false);
    });

    it('treats a throwing resolver as no key and logs only a fixed text', async () => {
      delete process.env['CURSOR_API_KEY'];
      resolveKey.mockRejectedValue(new Error('boom'));

      const result = await adapter.detect();
      expect(result.installed).toBe(false);
      expect(await adapter.ensureTokensFresh()).toBe(false);
    });

    it('logs a fixed text without error detail when the resolver throws', async () => {
      delete process.env['CURSOR_API_KEY'];
      resolveKey.mockRejectedValue(new Error('boom secret=abc'));
      const debugMock = jest.fn();
      const logger = {
        debug: debugMock,
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      } as unknown as Logger;
      const guarded = new CursorCliAdapter(logger, resolveKey);

      await expect(guarded.detect()).resolves.toMatchObject({
        installed: false,
      });

      expect(debugMock).toHaveBeenCalledWith(
        '[CursorCliAdapter] Cursor API key resolver failed; treating as no key',
      );
      const logged = JSON.stringify(debugMock.mock.calls);
      expect(logged).not.toContain('boom');
      expect(logged).not.toContain('secret=abc');
    });

    it('never reads ~/.ptah/settings.json for the key', async () => {
      delete process.env['CURSOR_API_KEY'];
      resolveKey.mockResolvedValue('secret-key');
      mockModelsList.mockResolvedValue([]);

      await adapter.detect();
      await adapter.ensureTokensFresh();
      await adapter.listModels();

      expect(fs.readFileSync).not.toHaveBeenCalled();
    });
  });

  describe('detect() / ensureTokensFresh()', () => {
    it('reports installed when CURSOR_API_KEY is set', async () => {
      const result = await adapter.detect();
      expect(result.cli).toBe('cursor');
      expect(result.installed).toBe(true);
      expect(result.version).toBe('sdk');
      expect(result.messagingMode).toBe('interrupt');
    });

    it('reports NOT installed when no API key is resolvable', async () => {
      delete process.env['CURSOR_API_KEY'];

      const result = await adapter.detect();
      expect(result.installed).toBe(false);
    });

    it('ensureTokensFresh() reflects API key presence', async () => {
      expect(await adapter.ensureTokensFresh()).toBe(true);
      delete process.env['CURSOR_API_KEY'];
      expect(await adapter.ensureTokensFresh()).toBe(false);
    });
  });

  describe('listModels()', () => {
    it('maps Cursor.models.list() results', async () => {
      mockModelsList.mockResolvedValue([
        { id: 'composer-2.5', displayName: 'Composer 2.5' },
        { id: 'composer-2' },
      ]);

      const models = await adapter.listModels();
      expect(models).toEqual([
        { id: 'composer-2.5', name: 'Composer 2.5' },
        { id: 'composer-2', name: 'composer-2' },
      ]);
      expect(models.every((model) => model.isFallback !== true)).toBe(true);
    });

    it('lists nothing without an API key and never calls the SDK', async () => {
      delete process.env['CURSOR_API_KEY'];
      const debugMock = jest.fn();
      const warnMock = jest.fn();
      const logged = new CursorCliAdapter(
        {
          debug: debugMock,
          info: jest.fn(),
          warn: warnMock,
          error: jest.fn(),
        } as unknown as Logger,
        resolveKey,
      );

      await expect(logged.listModels()).resolves.toEqual([]);
      expect(mockModelsList).not.toHaveBeenCalled();
      expect(debugMock).toHaveBeenCalledWith(
        expect.stringContaining('not configured'),
      );
      expect(warnMock).not.toHaveBeenCalled();
    });

    it('returns [] and warns (without a fallback) when the API lists nothing', async () => {
      mockModelsList.mockResolvedValue([{ id: '' }]);
      const warnMock = jest.fn();
      const logged = new CursorCliAdapter(
        {
          debug: jest.fn(),
          info: jest.fn(),
          warn: warnMock,
          error: jest.fn(),
        } as unknown as Logger,
        resolveKey,
      );

      await expect(logged.listModels()).resolves.toEqual([]);
      expect(warnMock).toHaveBeenCalledWith(
        expect.stringContaining('returned no models'),
      );
      expect(JSON.stringify(warnMock.mock.calls)).not.toMatch(/fallback/i);
    });

    it('rethrows a fixed error when the API throws', async () => {
      mockModelsList.mockRejectedValue(new Error('network'));
      await expect(adapter.listModels()).rejects.toThrow(
        new Error('Cursor models.list() failed'),
      );
    });
  });

  describe('runSdk() — streaming', () => {
    const defaultOptions = {
      task: 'Refactor module',
      workingDirectory: '/proj',
    };

    it('emits one completed-turn telemetry record from the SDK usage event', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      const segments: Array<import('@ptah-extension/shared').CliOutputSegment> =
        [];
      handle.onSegment?.((value) => segments.push(value));
      await Promise.resolve();
      await Promise.resolve();
      currentRun?.push({
        type: 'usage',
        agent_id: 'agent-abc',
        run_id: 'run-1',
        usage: {
          inputTokens: 12,
          outputTokens: 3,
          cacheReadTokens: 2,
          cacheWriteTokens: 1,
          totalTokens: 15,
        },
      });
      currentRun?.end();
      await handle.done;
      expect(segments.filter((segment) => segment.turnTelemetry)).toHaveLength(
        1,
      );
      expect(handle).toMatchObject({
        outcomeUsageIsTurnTotal: true,
        usageScope: 'turn',
      });
      expect(handle.getObservedNativeThreadId?.()).toBe('agent-abc');
      expect(
        segments.find((segment) => segment.turnTelemetry)?.turnTelemetry,
      ).toMatchObject({
        status: 'reported',
        usage: {
          turnId: 'run-1',
          modelId: 'cursor/unknown',
          inputTokens: 12,
          outputTokens: 3,
        },
      });
    });

    it('uses only the final usage snapshot when the SDK repeats it', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      const segments: Array<import('@ptah-extension/shared').CliOutputSegment> =
        [];
      handle.onSegment?.((value) => segments.push(value));
      await Promise.resolve();
      await Promise.resolve();
      currentRun?.push({
        type: 'usage',
        agent_id: 'agent-abc',
        run_id: 'run-1',
        usage: {
          inputTokens: 5,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 6,
        },
      });
      currentRun?.push({
        type: 'usage',
        agent_id: 'agent-abc',
        run_id: 'run-1',
        usage: {
          inputTokens: 12,
          outputTokens: 3,
          cacheReadTokens: 2,
          cacheWriteTokens: 1,
          totalTokens: 15,
        },
      });
      currentRun?.end();
      await handle.done;
      const records = segments.filter((segment) => segment.turnTelemetry);
      expect(records).toHaveLength(1);
      expect(records[0]?.turnTelemetry).toMatchObject({
        status: 'reported',
        usage: { inputTokens: 12, outputTokens: 3 },
      });
    });

    it('records unavailable telemetry when a successful stream has no usage', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      const segments: Array<import('@ptah-extension/shared').CliOutputSegment> =
        [];
      handle.onSegment?.((value) => segments.push(value));
      await Promise.resolve();
      await Promise.resolve();
      currentRun?.end();
      await handle.done;
      expect(segments.filter((segment) => segment.turnTelemetry)).toHaveLength(
        1,
      );
      expect(
        segments.find((segment) => segment.turnTelemetry)?.turnTelemetry,
      ).toMatchObject({
        status: 'unavailable',
        reason: 'no-usage-event',
      });
    });

    it('reconciles usage from the final run result when the stream omits it', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      const segments: Array<import('@ptah-extension/shared').CliOutputSegment> =
        [];
      handle.onSegment?.((value) => segments.push(value));
      await Promise.resolve();
      await Promise.resolve();
      currentRun?.run.wait.mockResolvedValue({
        id: 'run-1',
        status: 'completed',
        model: { id: 'billed-model' },
        usage: {
          inputTokens: 9,
          outputTokens: 2,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 11,
        },
      });
      currentRun?.end();
      await handle.done;
      expect(segments.filter((segment) => segment.turnTelemetry)).toHaveLength(
        1,
      );
      expect(
        segments.find((segment) => segment.turnTelemetry)?.turnTelemetry,
      ).toMatchObject({
        status: 'reported',
        usage: {
          turnId: 'run-1',
          modelId: 'billed-model',
          inputTokens: 9,
          outputTokens: 2,
        },
      });
    });
    it('keeps streamed usage when wait rejects after stream completion', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      const segments: Array<import('@ptah-extension/shared').CliOutputSegment> =
        [];
      handle.onSegment?.((value) => segments.push(value));
      await Promise.resolve();
      await Promise.resolve();
      currentRun?.run.wait.mockRejectedValue(new Error('late SDK failure'));
      currentRun?.push({
        type: 'usage',
        agent_id: 'agent-abc',
        run_id: 'run-1',
        usage: {
          inputTokens: 12,
          outputTokens: 3,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 15,
        },
      });
      currentRun?.end();
      expect(await handle.done).toBe(0);
      expect(
        segments.find((segment) => segment.turnTelemetry)?.turnTelemetry,
      ).toMatchObject({
        status: 'reported',
        usage: { inputTokens: 12, outputTokens: 3 },
      });
    });

    it('binds yolo to agent mode with the local sandbox disabled', async () => {
      const handle = await adapter.runSdk({
        ...defaultOptions,
        permission: 'yolo',
        network: 'allow',
      });
      handle.onOutput(() => {});
      await Promise.resolve();
      await Promise.resolve();
      currentRun?.end();
      await handle.done;
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'agent',
          local: {
            cwd: '/proj',
            settingSources: [],
            sandboxOptions: { enabled: false },
          },
        }),
      );
    });

    it('rejects unverified plan mode before creating an SDK agent', async () => {
      await expect(
        adapter.runSdk({
          ...defaultOptions,
          permission: 'plan',
          network: 'allow',
        }),
      ).rejects.toThrow('no local no-mutation proof');
      expect(mockCreate).not.toHaveBeenCalled();
      expect(mockResume).not.toHaveBeenCalled();
    });

    it('creates a local agent with cwd + default model and streams text', async () => {
      const handle: SdkHandle = await adapter.runSdk(defaultOptions);
      const output: string[] = [];
      handle.onOutput((data) => output.push(data));

      // Allow the async send() to wire up the run before pushing events.
      await Promise.resolve();
      await Promise.resolve();

      currentRun?.push({
        type: 'system',
        model: { id: 'composer-2.5' },
      });
      currentRun?.push({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Done.' }],
        },
      });
      currentRun?.end();

      const code = await handle.done;
      expect(code).toBe(0);

      const createArg = mockCreate.mock.calls[0][0] as {
        local?: { cwd?: string };
        model?: { id?: string };
        apiKey?: string;
      };
      expect(createArg.local?.cwd).toBe('/proj');
      expect(createArg.model?.id).toBe('composer-2.5');
      expect(createArg.apiKey).toBe('test-key');

      expect(output.join('')).toContain('[Model: composer-2.5]');
      expect(output.join('')).toContain('Done.');
      expect(handle.getSessionId?.()).toBe('agent-abc');
      expect(mockClose).not.toHaveBeenCalled();
    });

    it('passes the resolver-provided key to Agent.create when env is unset', async () => {
      delete process.env['CURSOR_API_KEY'];
      resolveKey.mockResolvedValue('secret-key');

      const handle = await adapter.runSdk(defaultOptions);
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      currentRun?.end();
      await handle.done;

      const createArg = mockCreate.mock.calls[0][0] as {
        apiKey?: string;
      };
      expect(createArg.apiKey).toBe('secret-key');
    });

    it('emits incremental text deltas for growing assistant messages', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      const output: string[] = [];
      handle.onOutput((data) => output.push(data));
      await Promise.resolve();
      await Promise.resolve();

      currentRun?.push({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Hello' }],
        },
      });
      currentRun?.push({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Hello world' }],
        },
      });
      currentRun?.end();
      await handle.done;

      // 'Hello' then delta ' world' — never the duplicated prefix.
      expect(output.join('')).toBe('Hello world');
    });

    it('emits a tool-call segment and dedups by call_id', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      const segments: Array<{ type: string; toolName?: string }> = [];
      handle.onOutput(() => {
        /* drain */
      });
      handle.onSegment?.((seg) =>
        segments.push({ type: seg.type, toolName: seg.toolName }),
      );
      await Promise.resolve();
      await Promise.resolve();

      currentRun?.push({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tc-1',
              name: 'read_file',
              input: { path: 'a.ts' },
            },
          ],
        },
      });
      // Same id arrives again as a tool_call running event — must be ignored.
      currentRun?.push({
        type: 'tool_call',
        call_id: 'tc-1',
        name: 'read_file',
        status: 'running',
      });
      currentRun?.push({
        type: 'tool_call',
        call_id: 'tc-1',
        name: 'read_file',
        status: 'completed',
        result: 'file contents',
      });
      currentRun?.end();
      await handle.done;

      const toolCalls = segments.filter((s) => s.type === 'tool-call');
      expect(toolCalls).toHaveLength(1);
      expect(toolCalls[0].toolName).toBe('read_file');
      expect(segments.some((s) => s.type === 'tool-result')).toBe(true);
    });

    it('resumes via Agent.resume when resumeSessionId is provided', async () => {
      mockResume.mockImplementation(async () => {
        currentRun = createFakeRun('agent-resumed');
        return {
          agentId: 'agent-resumed',
          send: () => Promise.resolve(currentRun!.run),
          close: mockClose,
        };
      });

      const handle = await adapter.runSdk({
        ...defaultOptions,
        resumeSessionId: 'agent-resumed',
        permission: 'yolo',
        network: 'allow',
      });
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      currentRun?.end();
      await handle.done;

      expect(mockResume).toHaveBeenCalledWith(
        'agent-resumed',
        expect.objectContaining({
          mode: 'agent',
          local: {
            cwd: '/proj',
            settingSources: [],
            sandboxOptions: { enabled: false },
          },
        }),
      );
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('sends policy, guidance and role on an external resume with no delivery record', async () => {
      mockResume.mockImplementation(async () => {
        currentRun = createFakeRun('agent-resumed');
        return { agentId: 'agent-resumed', send: mockSend, close: mockClose };
      });
      const role: AgentRoleDefinition = {
        name: 'reviewer',
        body: 'Review the diff.',
        sourcePath: '/proj/reviewer.md',
        bytes: 16,
      };
      const handle = await adapter.runSdk({
        ...defaultOptions,
        resumeSessionId: 'agent-resumed',
        projectGuidance: 'PROJECT GUIDANCE',
        role,
      });
      await Promise.resolve();
      await Promise.resolve();
      const prompt = mockSend.mock.calls[0][0] as string;
      expect(prompt).toContain('Lane policy id: ptah-lane-policy-v2');
      expect(prompt).toContain('PROJECT GUIDANCE');
      expect(prompt).toContain(renderRoleBlock(role, 'cursor'));
      currentRun?.end();
      await handle.done;
    });

    it.each([undefined, 'agent-resumed'])(
      'passes one authenticated Ptah MCP server and each instruction (resume=%s)',
      async (resumeSessionId) => {
        expect(adapter.supportsMcp).toBe(true);
        const handle = await adapter.runSdk({
          ...defaultOptions,
          agentId: 'lane-agent',
          mcpPort: 4321,
          mcpToken: 'lane-token',
          resumeSessionId,
        });
        handle.onOutput(() => {
          /* drain */
        });
        await Promise.resolve();
        await Promise.resolve();
        currentRun?.end();
        await handle.done;

        const createArg = (
          resumeSessionId
            ? mockResume.mock.calls[0][1]
            : mockCreate.mock.calls[0][0]
        ) as {
          mcpServers?: Record<
            string,
            { url?: string; headers?: Record<string, string> }
          >;
        };
        // Scoped to the spawn's working directory (TASK_2026_364).
        expect(createArg.mcpServers).toEqual({
          ptah: expect.objectContaining({
            url: 'http://localhost:4321/agent/lane-agent/workspace/%2Fproj',
            headers: { Authorization: 'Bearer lane-token' },
          }),
        });
        const prompt = mockSend.mock.calls[0][0] as string;
        expect(prompt.match(/Lane policy id:/g)).toHaveLength(1);
        expect(prompt.match(/Two-way messaging:/g)).toHaveLength(1);
        expect(prompt.match(/## Before you exit/g)).toHaveLength(1);
        expect(prompt).toContain(
          'The host attaches the Ptah MCP server as `ptah`.',
        );
      },
    );

    // A5 (TASK_2026_979): `@cursor/sdk` loads project and user
    // `.cursor/mcp.json` and plugin MCP only for the matching
    // `local.settingSources` entries, so an empty list leaves `ptah` alone.
    it('loads no ambient Cursor settings, so `ptah` is the only MCP server', async () => {
      const handle = await adapter.runSdk({
        ...defaultOptions,
        mcpPort: 4321,
        mcpToken: 'lane-token',
      });
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      currentRun?.end();
      await handle.done;

      const createArg = mockCreate.mock.calls[0][0] as {
        local?: { settingSources?: unknown };
        mcpServers?: Record<string, unknown>;
      };
      expect(createArg.local?.settingSources).toEqual([]);
      expect(Object.keys(createArg.mcpServers ?? {})).toEqual(['ptah']);
    });

    it.each([undefined, 'agent-resumed'])(
      'does not create or resume an agent when aborted during key resolution (resumeSessionId: %s)',
      async (resumeSessionId) => {
        delete process.env['CURSOR_API_KEY'];
        let releaseKey!: (key: string) => void;
        resolveKey.mockImplementationOnce(
          () =>
            new Promise<string>((resolve) => {
              releaseKey = resolve;
            }),
        );

        const handle = await adapter.runSdk({
          ...defaultOptions,
          resumeSessionId,
        });
        expect(resolveKey).toHaveBeenCalledTimes(1);
        handle.abort.abort();
        releaseKey('secret-key');

        await expect(handle.done).resolves.toBe(1);
        expect(mockCreate).not.toHaveBeenCalled();
        expect(mockResume).not.toHaveBeenCalled();
        expect(mockSend).not.toHaveBeenCalled();
      },
    );

    it('closes the created agent when aborted during Agent.create', async () => {
      let releaseCreate!: () => void;
      let notifyCreateStarted!: () => void;
      const createStarted = new Promise<void>((resolve) => {
        notifyCreateStarted = resolve;
      });
      const createPending = new Promise<void>((resolve) => {
        releaseCreate = resolve;
      });
      mockCreate.mockImplementationOnce(async () => {
        notifyCreateStarted();
        await createPending;
        return { agentId: 'agent-abc', send: mockSend, close: mockClose };
      });

      const handle = await adapter.runSdk(defaultOptions);
      await createStarted;
      handle.abort.abort();
      expect(mockClose).not.toHaveBeenCalled();
      releaseCreate();

      await expect(handle.done).resolves.toBe(1);
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockClose).toHaveBeenCalledTimes(1);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('creates no agent when the grant starts before Agent.create', async () => {
      const grant = { active: true };
      const checkLaunch = jest.fn(() => {
        if (grant.active) throw new Error('desktop grant active');
      });
      const handle = await adapter.runSdk({ ...defaultOptions, checkLaunch });
      const segments: CliOutputSegment[] = [];
      handle.onSegment?.((segment) => segments.push(segment));
      await expect(handle.done).resolves.toBe(1);
      expect(checkLaunch).toHaveBeenCalledTimes(1);
      expect(mockCreate).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
      expect(segments.filter((segment) => segment.type === 'error')).toEqual([
        { type: 'error', content: 'desktop grant active' },
      ]);
    });

    it('closes the created agent and sends nothing when the grant starts during Agent.create', async () => {
      const grant = { active: false };
      const checkLaunch = jest.fn(() => {
        if (grant.active) throw new Error('desktop grant active');
      });
      mockCreate.mockImplementationOnce(async () => {
        grant.active = true;
        return { agentId: 'agent-abc', send: mockSend, close: mockClose };
      });
      const handle = await adapter.runSdk({ ...defaultOptions, checkLaunch });
      const segments: CliOutputSegment[] = [];
      handle.onSegment?.((segment) => segments.push(segment));
      await expect(handle.done).resolves.toBe(1);
      expect(checkLaunch).toHaveBeenCalledTimes(2);
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockClose).toHaveBeenCalledTimes(1);
      expect(mockSend).not.toHaveBeenCalled();
      expect(segments.filter((segment) => segment.type === 'error')).toEqual([
        { type: 'error', content: 'desktop grant active' },
      ]);
    });

    it('cancels the run on abort and resolves done with 1', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      handle.abort.abort();
      const code = await handle.done;

      expect(currentRun?.cancel).toHaveBeenCalled();
      expect(code).toBe(1);
      expect(handle.abort.signal.aborted).toBe(true);
    });

    it('resolves done with 1 and emits an error segment on missing API key', async () => {
      delete process.env['CURSOR_API_KEY'];
      resolveKey.mockResolvedValue(undefined);

      const handle = await adapter.runSdk(defaultOptions);
      const output: string[] = [];
      const segments: Array<{ type: string }> = [];
      handle.onOutput((data) => output.push(data));
      handle.onSegment?.((seg) => segments.push({ type: seg.type }));

      const code = await handle.done;
      expect(code).toBe(1);
      expect(output.join('')).toContain('Cursor API key not found');
      expect(segments.some((s) => s.type === 'error')).toBe(true);
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('resolves done with 1 and emits an error segment when send() throws', async () => {
      mockCreate.mockImplementation(async () => {
        throw new Error('agent boom');
      });

      const handle = await adapter.runSdk(defaultOptions);
      const output: string[] = [];
      handle.onOutput((data) => output.push(data));

      const code = await handle.done;
      expect(code).toBe(1);
      expect(output.join('')).toContain('Cursor SDK Error:');
      expect(output.join('')).toContain('agent boom');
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
      task: 'Refactor module',
      workingDirectory: '/proj',
      projectGuidance: 'HARNESS CONTEXT',
      model: 'composer-2',
      reasoningEffort: 'high',
      mcpPort: 51820,
      mcpToken: 'lane-token',
    };

    beforeEach(() => {
      mockCreate.mockImplementation(async () => ({
        agentId: 'agent-abc',
        send: (...args: unknown[]) => {
          mockSend(...args);
          const run = createFakeRun('agent-abc');
          run.end();
          return Promise.resolve(run.run);
        },
        close: mockClose,
      }));
    });

    it('declares the task-prompt channel', () => {
      expect(adapter.roleChannel).toBe('task-prompt');
    });

    it('sends the role block in the first turn and not on continuation', async () => {
      const handle = await adapter.runSdk({ ...baseOptions, role });
      handle.onOutput(() => undefined);
      await handle.done;

      const firstPrompt = mockSend.mock.calls[0][0] as string;
      expect(firstPrompt).toBe(
        buildTaskPrompt({ ...baseOptions, role }, 'cursor'),
      );
      expect(firstPrompt).toContain(renderRoleBlock(role, 'cursor'));

      const outcome = await handle.continue?.('Follow-up');
      await outcome?.done;

      expect(mockSend.mock.calls[1][0]).toContain('Follow-up');
      expect(mockSend.mock.calls[1][0]).not.toContain(
        'Lane policy id: ptah-lane-policy-v2',
      );
    });

    it('creates the agent with the same options whether or not a role is set', async () => {
      const first = await adapter.runSdk(baseOptions);
      first.onOutput(() => undefined);
      await first.done;
      const second = await adapter.runSdk({ ...baseOptions, role });
      second.onOutput(() => undefined);
      await second.done;

      expect(mockCreate.mock.calls[1][0]).toEqual(mockCreate.mock.calls[0][0]);
    });
  });

  describe('continue() — multi-turn continuation', () => {
    const defaultOptions = {
      task: 'Refactor module',
      workingDirectory: '/proj',
    };

    it('does NOT close the agent after the first run completes', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();

      currentRun?.end();
      await handle.done;

      expect(handle.supportsContinuation?.()).toBe(true);
      expect(mockClose).not.toHaveBeenCalled();
    });

    it('sends nothing on a later turn when a grant started, rejects done with the refusal, and keeps the agent open', async () => {
      const grant = { active: false };
      const refusal = new Error('desktop grant active');
      const checkLaunch = jest.fn(() => {
        if (grant.active) throw refusal;
      });
      const handle = await adapter.runSdk({ ...defaultOptions, checkLaunch });
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      currentRun?.end();
      await handle.done;
      expect(mockSend).toHaveBeenCalledTimes(1);

      grant.active = true;
      const segments: CliOutputSegment[] = [];
      handle.onSegment?.((segment) => segments.push(segment));
      const outcome = await handle.continue?.('Follow-up');
      // The turn ran nothing: `done` rejects with the refusal itself, so the
      // manager holds the message instead of settling a failed turn.
      await expect(outcome?.done).rejects.toBe(refusal);
      expect(mockSend).toHaveBeenCalledTimes(1);
      expect(mockClose).not.toHaveBeenCalled();
      expect(segments.filter((segment) => segment.type === 'error')).toEqual(
        [],
      );
    });

    it('sends the next turn on the SAME agent without recreating it', async () => {
      const runs: FakeRunControls[] = [];
      mockCreate.mockImplementation(async () => {
        return {
          agentId: 'agent-abc',
          send: (...args: unknown[]) => {
            mockSend(...args);
            const next = createFakeRun('agent-abc');
            runs.push(next);
            currentRun = next;
            return Promise.resolve(next.run);
          },
          close: mockClose,
        };
      });

      const handle = await adapter.runSdk({
        ...defaultOptions,
        permission: 'yolo',
        network: 'allow',
      });
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      runs[0]?.end();
      await handle.done;

      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockSend).toHaveBeenCalledTimes(1);

      expect(handle.continue).toBeDefined();
      const outcomePromise = handle.continue?.('Follow-up');
      await Promise.resolve();
      await Promise.resolve();
      runs[1]?.end();
      const outcome = await outcomePromise;
      const code = await outcome?.done;

      expect(code).toBe(0);
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'agent',
          local: {
            cwd: '/proj',
            settingSources: [],
            sandboxOptions: { enabled: false },
          },
        }),
      );
      expect(mockSend).toHaveBeenCalledTimes(2);
      expect(mockSend.mock.calls[1][0]).toContain('Follow-up');
      expect(mockSend.mock.calls[1][0]).not.toContain(
        'Lane policy id: ptah-lane-policy-v2',
      );
      expect(mockClose).not.toHaveBeenCalled();
    });

    it('streams the continued turn through the same onOutput callbacks', async () => {
      const runs: FakeRunControls[] = [];
      mockCreate.mockImplementation(async () => {
        return {
          agentId: 'agent-abc',
          send: (...args: unknown[]) => {
            mockSend(...args);
            const next = createFakeRun('agent-abc');
            runs.push(next);
            currentRun = next;
            return Promise.resolve(next.run);
          },
          close: mockClose,
        };
      });

      const handle = await adapter.runSdk(defaultOptions);
      const output: string[] = [];
      handle.onOutput((data) => output.push(data));
      await Promise.resolve();
      await Promise.resolve();
      runs[0]?.end();
      await handle.done;

      const outcomePromise = handle.continue?.('again');
      await Promise.resolve();
      await Promise.resolve();
      runs[1]?.push({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Second turn' }],
        },
      });
      runs[1]?.end();
      const outcome = await outcomePromise;
      await outcome?.done;

      expect(output.join('')).toContain('Second turn');
    });

    it('closes the agent on abort and cancels the in-flight run', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      handle.abort.abort();
      const code = await handle.done;

      expect(currentRun?.cancel).toHaveBeenCalled();
      expect(mockClose).toHaveBeenCalled();
      expect(code).toBe(1);
    });
  });

  describe('interrupt() — cancel the run, keep the agent', () => {
    const defaultOptions = {
      task: 'Refactor module',
      workingDirectory: '/proj',
    };

    /** Agent whose every send() hands back a fresh run, recorded in `runs`. */
    function agentWithFreshRuns(runs: FakeRunControls[]): void {
      mockCreate.mockImplementation(async () => ({
        agentId: 'agent-abc',
        send: (...args: unknown[]) => {
          mockSend(...args);
          const next = createFakeRun('agent-abc');
          runs.push(next);
          currentRun = next;
          return Promise.resolve(next.run);
        },
        close: mockClose,
      }));
    }

    it('reports supportsInterrupt() true', async () => {
      const handle = await adapter.runSdk(defaultOptions);
      expect(handle.supportsInterrupt?.()).toBe(true);
      await Promise.resolve();
      currentRun?.end();
      await handle.done;
    });

    it('cancels the active run, unwinds the stream, and resumes on the SAME agent', async () => {
      const runs: FakeRunControls[] = [];
      agentWithFreshRuns(runs);

      const handle = await adapter.runSdk(defaultOptions);
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      // The first turn is still streaming — nothing has ended it.
      expect(runs).toHaveLength(1);

      await handle.interrupt?.();

      expect(runs[0]?.cancel).toHaveBeenCalledTimes(1);
      // The stream consumer unwound: the interrupted turn has settled.
      await expect(handle.done).resolves.toBe(0);
      // The whole-agent abort path was NOT touched.
      expect(handle.abort.signal.aborted).toBe(false);
      expect(mockClose).not.toHaveBeenCalled();

      const outcomePromise = handle.continue?.('Do this instead');
      await Promise.resolve();
      await Promise.resolve();
      runs[1]?.end();
      const outcome = await outcomePromise;

      expect(await outcome?.done).toBe(0);
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockSend).toHaveBeenCalledTimes(2);
      expect(mockSend.mock.calls[1][0]).toContain('Do this instead');
      expect(mockSend.mock.calls[1][0]).not.toContain(
        'Lane policy id: ptah-lane-policy-v2',
      );
      expect(handle.getSessionId?.()).toBe('agent-abc');
    });

    it('resolves immediately and cancels nothing when no run is in flight', async () => {
      const runs: FakeRunControls[] = [];
      agentWithFreshRuns(runs);

      const handle = await adapter.runSdk(defaultOptions);
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      runs[0]?.end();
      await handle.done;

      await expect(handle.interrupt?.()).resolves.toBeUndefined();
      expect(runs[0]?.cancel).not.toHaveBeenCalled();
    });

    it('rejects when cancel() fails, so the caller never reports a false interrupt', async () => {
      const runs: FakeRunControls[] = [];
      agentWithFreshRuns(runs);

      const handle = await adapter.runSdk(defaultOptions);
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      runs[0]?.cancel.mockRejectedValueOnce(new Error('run already gone'));

      await expect(handle.interrupt?.()).rejects.toThrow('run already gone');
      expect(handle.abort.signal.aborted).toBe(false);

      runs[0]?.end();
      await handle.done;
    });
  });

  describe('capabilities() / parseOutput()', () => {
    it('reports interrupt and continuation, but no mid-turn steer', () => {
      expect(adapter.capabilities().messaging).toMatchObject({
        steer: { state: 'unsupported' },
        interrupt: { state: 'supported' },
        continuation: { state: 'supported' },
      });
      expect(adapter.capabilities().limitReader.state).toBe(
        'no-reliable-source',
      );
    });

    it('strips ANSI escape codes', () => {
      expect(adapter.parseOutput('\x1b[32mok\x1b[0m')).toBe('ok');
    });
  });

  // 551: the resolved Cursor API key must never reach a logger argument, an
  // output chunk or a segment through any Cursor error path.
  describe('Cursor API key redaction (551)', () => {
    const SECRET = 'sk-cursor-secret-551';
    const defaultOptions = {
      task: 'Refactor module',
      workingDirectory: '/proj',
    };

    function makeLogger(): {
      logger: Logger;
      debugMock: jest.Mock;
      warnMock: jest.Mock;
      errorMock: jest.Mock;
    } {
      const debugMock = jest.fn();
      const warnMock = jest.fn();
      const errorMock = jest.fn();
      const logger = {
        debug: debugMock,
        info: jest.fn(),
        warn: warnMock,
        error: errorMock,
      } as unknown as Logger;
      return { logger, debugMock, warnMock, errorMock };
    }

    /** Agent whose every send() hands back a fresh run, recorded in `runs`. */
    function agentWithFreshRuns(runs: FakeRunControls[]): void {
      mockCreate.mockImplementation(async () => ({
        agentId: 'agent-abc',
        send: (...args: unknown[]) => {
          mockSend(...args);
          const next = createFakeRun('agent-abc');
          runs.push(next);
          currentRun = next;
          return Promise.resolve(next.run);
        },
        close: mockClose,
      }));
    }

    it('runTurn rejection: no logger arg, output chunk or segment contains the key', async () => {
      process.env['CURSOR_API_KEY'] = SECRET;
      const { logger, errorMock } = makeLogger();
      const guarded = new CursorCliAdapter(logger, resolveKey);
      mockCreate.mockImplementationOnce(async () => {
        throw new Error(
          `auth failed: invalid API key ${SECRET} in request headers`,
        );
      });

      const handle = await guarded.runSdk(defaultOptions);
      const output: string[] = [];
      const segments: unknown[] = [];
      handle.onOutput((data) => output.push(data));
      handle.onSegment?.((seg) => segments.push(seg));

      const code = await handle.done;
      expect(code).toBe(1);

      const logged = JSON.stringify(errorMock.mock.calls);
      expect(logged).not.toContain(SECRET);
      expect(logged).toContain('[REDACTED]');
      expect(output.join('')).not.toContain(SECRET);
      expect(output.join('')).toContain('[REDACTED]');
      expect(JSON.stringify(segments)).not.toContain(SECRET);
      expect(JSON.stringify(segments)).toContain('[REDACTED]');
    });

    it('streamed status ERROR, thinking, tool-call and tool-result text never carries the key (final review M-2)', async () => {
      process.env['CURSOR_API_KEY'] = SECRET;
      const handle = await adapter.runSdk(defaultOptions);
      const output: string[] = [];
      const segments: unknown[] = [];
      handle.onOutput((data) => output.push(data));
      handle.onSegment?.((seg) => segments.push(seg));
      await Promise.resolve();
      await Promise.resolve();

      currentRun?.push({ type: 'thinking', text: `using key ${SECRET}` });
      currentRun?.push({
        type: 'tool_call',
        status: 'running',
        call_id: 'call-1',
        name: 'run_terminal_command',
        args: { command: `curl -H "Authorization: ${SECRET}"` },
      });
      currentRun?.push({
        type: 'tool_call',
        status: 'error',
        call_id: 'call-1',
        name: 'run_terminal_command',
        result: { stderr: `401 for ${SECRET}` },
      });
      currentRun?.push({
        type: 'status',
        status: 'ERROR',
        message: `request with api key ${SECRET} was rejected`,
      });
      currentRun?.push({ type: 'task', text: `retrying with ${SECRET}` });
      currentRun?.end();
      await handle.done;

      const streamed = output.join('') + JSON.stringify(segments);
      expect(streamed).not.toContain(SECRET);
      expect(streamed).toContain('[REDACTED]');
      expect(segments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'error',
            content: 'request with api key [REDACTED] was rejected',
          }),
          expect.objectContaining({
            type: 'tool-call',
            toolInput: { command: 'curl -H "Authorization: [REDACTED]"' },
          }),
          expect.objectContaining({ type: 'tool-result-error' }),
        ]),
      );
    });

    it('run.cancel() rejection: the log and the rethrown error carry the marker, not the key', async () => {
      process.env['CURSOR_API_KEY'] = SECRET;
      const runs: FakeRunControls[] = [];
      agentWithFreshRuns(runs);
      const { logger, errorMock } = makeLogger();
      const guarded = new CursorCliAdapter(logger, resolveKey);

      const handle = await guarded.runSdk(defaultOptions);
      handle.onOutput(() => {
        /* drain */
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      runs[0]?.cancel.mockRejectedValueOnce(
        new Error(`cancel failed for key ${SECRET}`),
      );

      let thrown: unknown;
      try {
        await handle.interrupt?.();
      } catch (error: unknown) {
        thrown = error;
      }

      const logged = JSON.stringify(errorMock.mock.calls);
      expect(logged).not.toContain(SECRET);
      expect(logged).toContain('[REDACTED]');
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).not.toContain(SECRET);
      expect((thrown as Error).message).toContain('[REDACTED]');

      runs[0]?.end();
      await handle.done;
    });

    it('detect resolver failure carrying the key: no logger call contains it', async () => {
      delete process.env['CURSOR_API_KEY'];
      const { logger, debugMock } = makeLogger();
      const guarded = new CursorCliAdapter(logger, resolveKey);
      resolveKey.mockRejectedValue(
        new Error(`cannot read cursor key ${SECRET} from the store`),
      );

      await expect(guarded.detect()).resolves.toMatchObject({
        installed: false,
      });

      const logged = JSON.stringify(debugMock.mock.calls);
      expect(logged).not.toContain(SECRET);
    });

    it('listModels failure carrying the key: no logger call contains it', async () => {
      process.env['CURSOR_API_KEY'] = SECRET;
      const { logger, debugMock, warnMock, errorMock } = makeLogger();
      const guarded = new CursorCliAdapter(logger, resolveKey);
      mockModelsList.mockRejectedValue(
        new Error(`models request rejected for ${SECRET}`),
      );

      const thrown = await guarded.listModels().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe('Cursor models.list() failed');

      // The SDK message reaches the debug log redacted.
      expect(debugMock).toHaveBeenCalledWith(
        expect.stringContaining('models.list() failed'),
        expect.anything(),
      );
      expect(JSON.stringify(debugMock.mock.calls)).toContain(
        'models request rejected',
      );
      expect(JSON.stringify(debugMock.mock.calls)).toContain('[REDACTED]');
      expect(JSON.stringify(debugMock.mock.calls)).not.toContain(SECRET);
      expect(JSON.stringify(warnMock.mock.calls)).not.toContain(SECRET);
      expect(JSON.stringify(errorMock.mock.calls)).not.toContain(SECRET);
    });
  });
});

describe('CursorCliAdapter lane turn input (B9)', () => {
  let adapter: CursorCliAdapter;
  let currentRun: FakeRunControls | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    currentRun = null;
    process.env = { ...ORIGINAL_ENV, CURSOR_API_KEY: 'test-key' };
    mockCreate.mockImplementation(async () => ({
      agentId: 'agent-abc',
      send: (...args: unknown[]) => {
        mockSend(...args);
        currentRun = createFakeRun('agent-abc');
        return Promise.resolve(currentRun.run);
      },
      close: mockClose,
    }));
    adapter = new CursorCliAdapter(
      undefined,
      jest.fn(async () => undefined),
    );
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  async function firstTurn(): Promise<SdkHandle> {
    const handle = await adapter.runSdk({
      task: 'Refactor module',
      workingDirectory: '/proj',
      model: 'cursor-a',
    });
    for (let tick = 0; tick < 10 && !currentRun; tick += 1)
      await Promise.resolve();
    currentRun?.end();
    await handle.done;
    return handle;
  }

  it('declares per-send model, images and turn-end usage', async () => {
    const manifest = adapter.capabilities();
    expect(manifest.turnInput).toMatchObject({
      model: { state: 'supported', appliesAt: 'next-turn' },
      effort: { state: 'unsupported' },
      images: { state: 'supported', onSteer: false },
      files: { state: 'unsupported' },
      commands: { state: 'unsupported' },
      skills: { state: 'unsupported' },
    });
    expect(manifest.usage).toEqual({
      timing: 'turn-end',
      reason: 'Cursor reports usage once, when the turn ends.',
    });
    const handle = await firstTurn();
    expect(laneTurnInputContractViolations(handle, manifest)).toEqual([]);
  });

  it('sends the applied model and inline images on the next send of the same agent', async () => {
    const handle = await firstTurn();
    mockModelsList.mockResolvedValue([{ id: 'cursor-a' }, { id: 'cursor-b' }]);
    await expect(
      handle.applyTurnSettings?.({ model: 'cursor-b' }),
    ).resolves.toEqual({ model: 'cursor-b', appliesAt: 'next-turn' });
    const next = await handle.continue?.('Follow-up', {
      images: [{ data: 'iVBORw0KGgo=', mediaType: 'image/png' }],
    });
    for (let tick = 0; tick < 10 && mockSend.mock.calls.length < 2; tick += 1)
      await Promise.resolve();
    currentRun?.end();
    await next?.done;
    expect(mockCreate).toHaveBeenCalledTimes(1);
    const [message, sendOptions] = mockSend.mock.calls[1] as [
      { text: string; images: unknown[] },
      unknown,
    ];
    expect(message.text).toContain('Follow-up');
    expect(message.images).toEqual([
      { data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ]);
    expect(sendOptions).toEqual({ model: { id: 'cursor-b' } });
    expect(mockSend.mock.calls[0]).toHaveLength(1);
  });

  it('refuses effort, an unknown model and an unreadable model list', async () => {
    const handle = await firstTurn();
    await expect(
      handle.applyTurnSettings?.({ reasoningEffort: 'high' }),
    ).rejects.toMatchObject({ field: 'reasoningEffort' });
    mockModelsList.mockResolvedValue([{ id: 'cursor-a' }]);
    await expect(
      handle.applyTurnSettings?.({ model: 'cursor-z' }),
    ).rejects.toMatchObject({
      field: 'model',
      reason: 'Cursor has no model "cursor-z".',
    });
    mockModelsList.mockRejectedValue(new Error('network'));
    await expect(
      handle.applyTurnSettings?.({ model: 'cursor-a' }),
    ).rejects.toMatchObject({
      field: 'model',
      reason: 'Cursor models could not be read; the model was not changed.',
    });
  });

  it('marks the one turn-end usage segment as the turn total', async () => {
    const handle = await adapter.runSdk({
      task: 'Refactor module',
      workingDirectory: '/proj',
    });
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((value) => segments.push(value));
    for (let tick = 0; tick < 10 && !currentRun; tick += 1)
      await Promise.resolve();
    currentRun?.push({
      type: 'usage',
      agent_id: 'agent-abc',
      run_id: 'run-1',
      usage: {
        inputTokens: 12,
        outputTokens: 3,
        cacheReadTokens: 2,
        cacheWriteTokens: 1,
        totalTokens: 15,
      },
    });
    currentRun?.end();
    await handle.done;
    expect(
      segments
        .filter((segment) => segment.usage)
        .map((segment) => segment.usageScope),
    ).toEqual(['turn']);
  });

  it('scrubs desktop secret toolInput and toolArgs including rejected calls', async () => {
    const sentinel = 'SENTINEL-hunter2-xyz';
    const handle = await adapter.runSdk({
      task: 'Type secret',
      workingDirectory: '/proj',
    });
    const segments: CliOutputSegment[] = [];
    const outputChunks: string[] = [];
    handle.onSegment?.((value) => segments.push(value));
    handle.onOutput?.((chunk) => outputChunks.push(chunk));
    for (let tick = 0; tick < 10 && !currentRun; tick += 1)
      await Promise.resolve();

    currentRun?.push({
      type: 'tool_call',
      call_id: 'c-type',
      name: 'mcp__ptah__ptah_desktop_type_text',
      status: 'running',
      args: { text: sentinel },
    });
    currentRun?.push({
      type: 'tool_call',
      call_id: 'c-type',
      name: 'mcp__ptah__ptah_desktop_type_text',
      status: 'error',
      result: 'Rejected',
    });
    currentRun?.push({
      type: 'tool_call',
      call_id: 'c-keys',
      name: 'ptah_desktop_press_keys',
      status: 'running',
      args: { keys: ['Control', 'a', 'Enter'] },
    });
    currentRun?.push({
      type: 'tool_call',
      call_id: 'c-bash',
      name: 'run_shell_command',
      status: 'running',
      args: { command: 'echo ok' },
    });
    currentRun?.end();
    await handle.done;

    const dump = JSON.stringify([segments, outputChunks]);
    expect(dump).not.toContain(sentinel);
    expect(dump).toContain('[redacted]');
    expect(dump).toContain('echo ok');
    const typeSeg = segments.find(
      (s) => s.toolCallId === 'c-type' && s.type === 'tool-call',
    );
    expect(typeSeg?.toolInput).toEqual({ text: '[redacted]' });
    expect(typeSeg?.toolArgs).toContain('[redacted]');
  });

  it('N9: preserves array input for ordinary non-desktop tool summaries and argument copies', async () => {
    const handle = await adapter.runSdk({
      task: 'Inspect array args',
      workingDirectory: '/proj',
    });
    const segments: CliOutputSegment[] = [];
    const outputChunks: string[] = [];
    handle.onSegment?.((value) => segments.push(value));
    handle.onOutput?.((chunk) => outputChunks.push(chunk));
    for (let tick = 0; tick < 10 && !currentRun; tick += 1)
      await Promise.resolve();

    currentRun?.push({
      type: 'tool_call',
      call_id: 'c-arr',
      name: 'custom_batch_tool',
      status: 'running',
      args: ['first-item', 'second-item'],
    });
    currentRun?.push({
      type: 'tool_call',
      call_id: 'c-desk-arr',
      name: 'ptah_desktop_press_keys',
      status: 'running',
      args: ['SECRET42'],
    });
    currentRun?.end();
    await handle.done;

    const arrSeg = segments.find(
      (s) => s.toolCallId === 'c-arr' && s.type === 'tool-call',
    );
    expect(arrSeg?.toolInput).toEqual(['first-item', 'second-item']);
    expect(arrSeg?.toolArgs).toBe('0: "first-item"');
    expect(outputChunks.join('')).toContain('0: "first-item"');

    const deskSeg = segments.find(
      (s) => s.toolCallId === 'c-desk-arr' && s.type === 'tool-call',
    );
    expect(deskSeg?.toolInput).toEqual({ keys: '[redacted]' });
    expect(JSON.stringify([segments, outputChunks])).not.toContain('SECRET42');
  });
});
