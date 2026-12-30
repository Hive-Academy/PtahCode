/**
 * AutocompleteRpcHandlers — unit specs.
 *
 * Surface under test: two RPC methods (`autocomplete:agents`,
 * `autocomplete:commands`) that proxy into AgentDiscoveryService and
 * CommandDiscoveryService.
 *
 * Behavioural contracts locked in here:
 *   - Registration: `register()` wires both methods into the mock RpcHandler
 *     and logs the method names for observability.
 *   - Query fallback: `autocomplete:agents` and `autocomplete:commands` both
 *     forward `params.query || ''` to the downstream service — a missing
 *     / empty query must reach the service as the empty string (so it can
 *     choose to return "top N results" rather than error).
 *   - maxResults pass-through: when provided, `maxResults` is forwarded
 *     verbatim to the downstream service without clamping.
 *   - Error wrapping: thrown service errors are captured to Sentry and
 *     re-thrown as a wrapped `Error("Failed to search agents: ...")` /
 *     `"Failed to search commands: ..."` so the RPC boundary sees a
 *     human-readable message rather than the raw service error.
 *
 * Mocking posture: direct constructor injection, narrow
 * `jest.Mocked<Pick<T,...>>` surfaces, no `as any` casts.
 *
 * Source-under-test:
 *   `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.handlers.ts`
 */

import 'reflect-metadata';
import fsPromises from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Logger, SentryService } from '@ptah-extension/vscode-core';
import {
  createMockRpcHandler,
  createMockSentryService,
  type MockRpcHandler,
  type MockSentryService,
} from '@ptah-extension/vscode-core/testing';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import type {
  AutocompleteCommandInfo,
  AutocompleteCommandsResult,
} from '@ptah-extension/shared';
import type {
  AntigravitySlashTemplateRef,
  ProviderAvailableCommand,
} from '@ptah-extension/provider-session-contracts';

import {
  AutocompleteRpcHandlers,
  type AntigravityCommandLookup,
} from './autocomplete-rpc.handlers';
import { runWithRpcSource } from '../remote-access/rpc-caller-context';

// ---------------------------------------------------------------------------
// Narrow mock surfaces — only what the handler touches.
// ---------------------------------------------------------------------------

interface AgentDiscoveryService {
  searchAgents(request: {
    query: string;
    maxResults?: number;
    /** TASK_2026_200 — explicit workspace scoping. */
    workspaceRoot?: string;
  }): Promise<{ agents?: { name: string; prompt?: string }[] }>;
}

interface CommandDiscoveryService {
  searchCommands(request: {
    query: string;
    maxResults?: number;
    /** TASK_2026_200 — explicit workspace scoping. */
    workspaceRoot?: string;
  }): Promise<{ commands?: { name: string; template?: string }[] }>;
}

type MockAgentDiscovery = jest.Mocked<AgentDiscoveryService>;
type MockCommandDiscovery = jest.Mocked<CommandDiscoveryService>;

function createMockAgentDiscovery(): MockAgentDiscovery {
  return {
    searchAgents: jest.fn().mockResolvedValue({ agents: [] }),
  };
}

function createMockCommandDiscovery(): MockCommandDiscovery {
  return {
    searchCommands: jest.fn().mockResolvedValue({ commands: [] }),
  };
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface Harness {
  handlers: AutocompleteRpcHandlers;
  logger: MockLogger;
  rpcHandler: MockRpcHandler;
  agentDiscovery: MockAgentDiscovery;
  commandDiscovery: MockCommandDiscovery;
  sentry: MockSentryService;
}

function makeHarness(
  codexRuntime?: { list: jest.Mock },
  workspaceProvider?: {
    getWorkspaceRoot: jest.Mock;
    getWorkspaceFolders?: jest.Mock;
  },
  antigravityLookup?: jest.Mocked<AntigravityCommandLookup>,
): Harness {
  const logger = createMockLogger();
  const rpcHandler = createMockRpcHandler();
  const agentDiscovery = createMockAgentDiscovery();
  const commandDiscovery = createMockCommandDiscovery();
  const sentry = createMockSentryService();

  const handlers = new AutocompleteRpcHandlers(
    logger as unknown as Logger,
    rpcHandler as unknown as import('@ptah-extension/vscode-core').RpcHandler,
    agentDiscovery,
    commandDiscovery,
    sentry as unknown as SentryService,
    codexRuntime,
    workspaceProvider,
    antigravityLookup,
  );

  return {
    handlers,
    logger,
    rpcHandler,
    agentDiscovery,
    commandDiscovery,
    sentry,
  };
}

/** Drive an RPC method by name through the MockRpcHandler wiring. */
async function call<TResult>(
  h: Harness,
  method: string,
  params: unknown = {},
): Promise<TResult> {
  const response = await h.rpcHandler.handleMessage({
    method,
    params: params as Record<string, unknown>,
    correlationId: `corr-${method}`,
  });
  if (!response.success) {
    throw new Error(`RPC ${method} failed: ${response.error}`);
  }
  return response.data as TResult;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AutocompleteRpcHandlers', () => {
  describe('register()', () => {
    it('registers both autocomplete RPC methods', () => {
      const h = makeHarness();
      h.handlers.register();

      expect(h.rpcHandler.getRegisteredMethods().sort()).toEqual(
        ['autocomplete:agents', 'autocomplete:commands'].sort(),
      );
    });
  });

  it.each([
    ['autocomplete:agents', 'agents', 'prompt'],
    ['autocomplete:commands', 'commands', 'template'],
  ] as const)(
    '%s sends no file body to a remote caller and leaves the shared entry unchanged',
    async (method, list, body) => {
      const h = makeHarness();
      const entry = {
        name: 'example',
        description: 'Example entry',
        scope: 'project',
        [body]: 'File body.',
      };
      const discovered =
        list === 'agents'
          ? { success: true, agents: [entry] }
          : { success: true, commands: [entry] };
      h.agentDiscovery.searchAgents.mockResolvedValue(discovered);
      h.commandDiscovery.searchCommands.mockResolvedValue(discovered);
      h.handlers.register();

      const remote = await runWithRpcSource(
        { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
        () => call(h, method),
      );
      expect(remote).toStrictEqual({
        success: true,
        [list]: [
          { name: 'example', description: 'Example entry', scope: 'project' },
        ],
      });

      const desktop = await runWithRpcSource({ kind: 'desktop' }, () =>
        call(h, method),
      );
      expect(desktop).toBe(discovered);
      expect(entry).toHaveProperty(body, 'File body.');
    },
  );

  describe('entries that come from a restricted file', () => {
    const remoteSource = {
      kind: 'remote',
      deviceId: 'device-a',
      clientId: 'client-a',
    } as const;
    let workspace: string;
    let home: string;

    beforeEach(async () => {
      const base = await fsPromises.realpath(
        await fsPromises.mkdtemp(join(tmpdir(), 'autocomplete-')),
      );
      workspace = join(base, 'workspace');
      home = join(base, 'home');
      await fsPromises.mkdir(workspace);
      await fsPromises.mkdir(home);
      jest.spyOn(os, 'homedir').mockReturnValue(home);
    });
    afterEach(async () => {
      jest.restoreAllMocks();
      await fsPromises.rm(join(workspace, '..'), {
        recursive: true,
        force: true,
      });
    });

    const write = async (file: string): Promise<string> => {
      await fsPromises.mkdir(join(file, '..'), { recursive: true });
      await fsPromises.writeFile(file, 'text');
      return file;
    };
    /** A file with a second name is refused by the shared policy. */
    const writeRestricted = async (file: string): Promise<string> => {
      await write(file);
      await fsPromises.link(file, `${file}.second-name`);
      return file;
    };
    /** The file as the template scan reports it. */
    const scanned = async (realPath: string) => {
      const { dev, ino } = await fsPromises.stat(realPath);
      return { realPath, dev, ino };
    };
    const makeRemoteHarness = (
      lookup?: jest.Mocked<AntigravityCommandLookup>,
    ) =>
      makeHarness(
        undefined,
        {
          getWorkspaceRoot: jest.fn().mockReturnValue(workspace),
          getWorkspaceFolders: jest.fn().mockReturnValue([workspace]),
        },
        lookup,
      );
    const remoteCall = <T>(h: Harness, method: string, params: unknown = {}) =>
      runWithRpcSource(remoteSource, () => call<T>(h, method, params));
    const command = (
      name: string,
      scope: string,
      source: string,
      filePath: string,
    ) => ({
      name,
      description: `${name} text`,
      scope,
      source,
      filePath,
      template: 'Body',
      argumentHint: `${name} hint`,
      allowedTools: [`${name} tool`],
      model: `${name} model`,
    });

    it('autocomplete:commands keeps only the name of a command, skill or user command from a restricted file', async () => {
      const commands = [
        {
          name: 'compact',
          description: 'Compact conversation',
          scope: 'builtin',
          source: 'builtin',
        },
        command(
          'plain',
          'project',
          'command',
          await write(join(workspace, '.claude/commands/plain.md')),
        ),
        command(
          'linked',
          'project',
          'command',
          await writeRestricted(join(workspace, '.claude/commands/linked.md')),
        ),
        command(
          'declared-name',
          'plugin',
          'skill',
          await writeRestricted(
            join(workspace, '.claude/skills/skill-folder/SKILL.md'),
          ),
        ),
        command(
          'user-plain',
          'user',
          'command',
          await write(join(home, '.claude/commands/user-plain.md')),
        ),
        command(
          'user-linked',
          'user',
          'command',
          await writeRestricted(join(home, '.claude/commands/user-linked.md')),
        ),
      ];
      const before = structuredClone(commands);
      const discovered = { success: true, commands };
      const h = makeRemoteHarness();
      h.commandDiscovery.searchCommands.mockResolvedValue(discovered);
      h.handlers.register();

      const result = await remoteCall<{ commands: unknown[] }>(
        h,
        'autocomplete:commands',
      );

      const withoutBody = (index: number) => {
        const { template: _template, ...rest } = commands[index] as ReturnType<
          typeof command
        >;
        return rest;
      };
      const nameOnly = (index: number, name: string) => ({
        name,
        description: '',
        scope: commands[index].scope,
        source: commands[index].source,
        filePath: (commands[index] as { filePath: string }).filePath,
      });
      expect(result.commands).toStrictEqual([
        commands[0],
        withoutBody(1),
        nameOnly(2, 'linked'),
        nameOnly(3, 'skill-folder'),
        withoutBody(4),
        nameOnly(5, 'user-linked'),
      ]);

      expect(commands).toStrictEqual(before);
      expect(
        await runWithRpcSource({ kind: 'desktop' }, () =>
          call(h, 'autocomplete:commands'),
        ),
      ).toBe(discovered);
    });

    it('autocomplete:agents keeps only the file name of an agent from a restricted file', async () => {
      const agent = (name: string, scope: string, filePath: string) => ({
        name,
        description: `${name} text`,
        scope,
        filePath,
        prompt: 'Body',
        tools: [`${name} tool`],
        model: `${name} model`,
        permissionMode: 'plan',
      });
      const agents = [
        agent('general', 'builtin', ''),
        agent(
          'plain',
          'project',
          await write(join(workspace, '.claude/agents/plain.md')),
        ),
        agent(
          'declared-name',
          'project',
          await writeRestricted(join(workspace, '.claude/agents/linked.md')),
        ),
        agent(
          'user-declared',
          'user',
          await writeRestricted(join(home, '.claude/agents/user-linked.md')),
        ),
      ];
      const h = makeRemoteHarness();
      h.agentDiscovery.searchAgents.mockResolvedValue({ agents });
      h.handlers.register();

      const result = await remoteCall<{ agents: unknown[] }>(
        h,
        'autocomplete:agents',
      );

      const withoutBody = (index: number) => {
        const { prompt: _prompt, ...rest } = agents[index];
        return rest;
      };
      expect(result.agents).toStrictEqual([
        withoutBody(0),
        withoutBody(1),
        {
          name: 'linked',
          description: '',
          scope: 'project',
          filePath: agents[2].filePath,
        },
        {
          name: 'user-linked',
          description: '',
          scope: 'user',
          filePath: agents[3].filePath,
        },
      ]);
    });

    it.each([
      ['autocomplete:commands', 'commands'],
      ['autocomplete:agents', 'agents'],
    ] as const)(
      '%s matches the query after the filter and still fills maxResults',
      async (method, list) => {
        const folder = join(workspace, '.claude', list);
        const entries = [
          command(
            'first',
            'project',
            'command',
            await writeRestricted(join(folder, 'first.md')),
          ),
          command(
            'second',
            'project',
            'command',
            await write(join(folder, 'second.md')),
          ),
          command(
            'third',
            'project',
            'command',
            await write(join(folder, 'third.md')),
          ),
        ];
        const h = makeRemoteHarness();
        // The discovery services filter and cut the list like this.
        const search = (request: { query: string; maxResults?: number }) =>
          entries
            .filter((entry) => entry.description.includes(request.query))
            .slice(0, request.maxResults ?? 20);
        h.commandDiscovery.searchCommands.mockImplementation(
          async (request) => ({ commands: search(request) }),
        );
        h.agentDiscovery.searchAgents.mockImplementation(async (request) => ({
          agents: search(request),
        }));
        h.handlers.register();
        const names = async (params: unknown) => {
          const result = await remoteCall<
            Record<string, { name: string }[] | undefined>
          >(h, method, params);
          return result[list]?.map((entry) => entry.name);
        };

        expect(await names({ query: 'first text' })).toEqual([]);
        expect(await names({ query: 'TEXT', maxResults: 2 })).toEqual([
          'second',
          'third',
        ]);
        expect(await names({ query: 'first' })).toEqual(['first']);
        expect(await names({ maxResults: 1 })).toEqual(['first']);
      },
    );

    it('checks provider templates when the open folder is a link', async () => {
      const file = await write(join(workspace, '.claude/commands/plain.md'));
      const alias = join(home, 'alias');
      await fsPromises.symlink(workspace, alias, 'junction');
      const lookup: jest.Mocked<AntigravityCommandLookup> = {
        peekAvailableCommands: jest.fn().mockReturnValue([]),
        listTemplates: jest.fn().mockResolvedValue([
          {
            name: 'plain',
            folded: 'plain',
            scope: 'project',
            description: 'plain text',
            file: await scanned(file),
          },
        ]),
      };
      const h = makeHarness(
        undefined,
        {
          getWorkspaceRoot: jest.fn().mockReturnValue(alias),
          getWorkspaceFolders: jest.fn().mockReturnValue([alias]),
        },
        lookup,
      );
      h.handlers.register();
      const result = await remoteCall<AutocompleteCommandsResult>(
        h,
        'autocomplete:commands',
        { providerId: 'antigravity-cli' },
      );
      expect(result.commands).toContainEqual(
        expect.objectContaining({ name: 'plain', description: 'plain text' }),
      );
    });

    it('hides the description of a provider template that was replaced after the scan', async () => {
      const file = await writeRestricted(
        join(workspace, '.claude/commands/plain.md'),
      );
      const lookup: jest.Mocked<AntigravityCommandLookup> = {
        peekAvailableCommands: jest.fn().mockReturnValue([]),
        listTemplates: jest.fn().mockImplementation(async () => {
          const listed = {
            name: 'plain',
            folded: 'plain',
            scope: 'project',
            description: 'restricted text',
            file: await scanned(file),
          };
          // The new file passes the check, but the text is of the old one.
          await fsPromises.unlink(file);
          await write(file);
          return [listed];
        }),
      };
      const h = makeRemoteHarness(lookup);
      h.handlers.register();
      const result = await remoteCall<AutocompleteCommandsResult>(
        h,
        'autocomplete:commands',
        { providerId: 'antigravity-cli' },
      );
      expect(result.commands).toContainEqual(
        expect.objectContaining({ name: 'plain', description: '' }),
      );
      expect(JSON.stringify(result)).not.toContain('restricted text');
    });

    it('hides the description of a provider template from a restricted file', async () => {
      const project = join(workspace, '.claude/commands');
      const user = join(home, '.claude/commands');
      const plain = await write(join(project, 'plain.md'));
      const linked = await writeRestricted(join(project, 'linked.md'));
      const nested = await write(join(project, 'folder/nested.md'));
      // The folder has the name of a template file.
      const inner = await writeRestricted(join(project, 'inner.md/inner.md'));
      const userPlain = await write(join(user, 'folder/user-plain.md'));
      const userLinked = await writeRestricted(join(user, 'user-linked.md'));
      await write(join(project, 'unknown.md'));
      const template = async (
        name: string,
        scope: 'project' | 'user',
        file?: string,
      ) => ({
        name,
        folded: name,
        scope,
        description: `${name} text`,
        ...(file ? { file: await scanned(file) } : {}),
      });
      const lookup: jest.Mocked<AntigravityCommandLookup> = {
        peekAvailableCommands: jest.fn().mockReturnValue([]),
        listTemplates: jest.fn().mockResolvedValue([
          await template('plain', 'project', plain),
          await template('linked', 'project', linked),
          await template('nested', 'project', nested),
          await template('inner', 'project', inner),
          await template('user-plain', 'user', userPlain),
          await template('user-linked', 'user', userLinked),
          // Without a path there is nothing to check.
          await template('unknown', 'project'),
        ]),
      };
      const h = makeRemoteHarness(lookup);
      h.handlers.register();
      const params = { providerId: 'antigravity-cli' };
      const described = (result: AutocompleteCommandsResult) =>
        (result.commands ?? [])
          .filter((entry) => entry.source === 'command')
          .map((entry) => [entry.name, entry.description]);

      const remote = await remoteCall<AutocompleteCommandsResult>(
        h,
        'autocomplete:commands',
        params,
      );
      expect(described(remote)).toEqual([
        ['plain', 'plain text'],
        ['linked', ''],
        ['nested', 'nested text'],
        ['inner', ''],
        ['user-plain', 'user-plain text'],
        ['user-linked', ''],
        ['unknown', ''],
      ]);
      expect(JSON.stringify(remote)).not.toContain('.claude');
      expect(
        described(
          await remoteCall(h, 'autocomplete:commands', {
            ...params,
            query: 'linked text',
          }),
        ),
      ).toEqual([]);
      expect(
        described(await call(h, 'autocomplete:commands', params)),
      ).toContainEqual(['linked', 'linked text']);
    });
  });

  // -------------------------------------------------------------------------
  // autocomplete:agents
  // -------------------------------------------------------------------------

  describe('autocomplete:agents', () => {
    it('forwards a populated query and maxResults to AgentDiscoveryService', async () => {
      const h = makeHarness();
      const agents = [{ name: 'debugger', description: 'debug stuff' }];
      h.agentDiscovery.searchAgents.mockResolvedValue({ agents });
      h.handlers.register();

      const result = await call<{ agents: Array<{ name: string }> }>(
        h,
        'autocomplete:agents',
        { query: 'debug', maxResults: 5 },
      );

      expect(result.agents).toEqual(agents);
      expect(h.agentDiscovery.searchAgents).toHaveBeenCalledWith({
        query: 'debug',
        maxResults: 5,
      });
    });

    it('coerces a missing query to the empty string for the downstream service', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'autocomplete:agents', {});

      expect(h.agentDiscovery.searchAgents).toHaveBeenCalledWith({
        query: '',
        maxResults: undefined,
      });
    });

    it('coerces an empty-string query to the empty string (no undefined leak)', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'autocomplete:agents', { query: '' });

      expect(h.agentDiscovery.searchAgents).toHaveBeenCalledWith({
        query: '',
        maxResults: undefined,
      });
    });

    it('wraps downstream errors with a human-readable prefix and captures to Sentry', async () => {
      const h = makeHarness();
      h.agentDiscovery.searchAgents.mockRejectedValue(
        new Error('index corrupt'),
      );
      h.handlers.register();

      const response = await h.rpcHandler.handleMessage({
        method: 'autocomplete:agents',
        params: { query: 'x' },
        correlationId: 'corr',
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/failed to search agents/i);
      expect(response.error).toMatch(/index corrupt/);
      expect(h.sentry.captureException).toHaveBeenCalled();
    });

    it('handles non-Error throws (string / object) without crashing the wrapper', async () => {
      const h = makeHarness();
      h.agentDiscovery.searchAgents.mockRejectedValue('boom-as-string');
      h.handlers.register();

      const response = await h.rpcHandler.handleMessage({
        method: 'autocomplete:agents',
        params: { query: 'x' },
        correlationId: 'corr',
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/failed to search agents/i);
      // String(error) surfacing is the handler contract — the UI maps that to
      // a toast; a crash at this layer would black-hole the failure.
      expect(response.error).toMatch(/boom-as-string/);
      expect(h.sentry.captureException).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // autocomplete:commands
  // -------------------------------------------------------------------------

  describe('autocomplete:commands', () => {
    it('returns only enabled native Codex skills from the active workspace context', async () => {
      const codexRuntime = {
        list: jest.fn().mockResolvedValue(['find-skills', 'other']),
      };
      const workspaceProvider = {
        getWorkspaceRoot: jest.fn().mockReturnValue('/active'),
      };
      const h = makeHarness(codexRuntime, workspaceProvider);
      h.handlers.register();
      const result = await call<{ commands: Array<{ name: string }> }>(
        h,
        'autocomplete:commands',
        {
          providerId: 'openai-codex',
          workspaceRoot: '/work',
          query: 'find',
        },
      );
      expect(result.commands.map((command) => command.name)).toEqual([
        'find-skills',
      ]);
      expect(codexRuntime.list).toHaveBeenCalledWith('/work');
      expect(workspaceProvider.getWorkspaceRoot).not.toHaveBeenCalled();
      expect(h.commandDiscovery.searchCommands).not.toHaveBeenCalled();
    });

    it('uses the active workspace for Codex when the request omits its root', async () => {
      const codexRuntime = {
        list: jest.fn().mockResolvedValue(['find-skills']),
      };
      const workspaceProvider = {
        getWorkspaceRoot: jest.fn().mockReturnValue('/active'),
      };
      const h = makeHarness(codexRuntime, workspaceProvider);
      h.handlers.register();
      const result = await call<{ commands: Array<{ name: string }> }>(
        h,
        'autocomplete:commands',
        {
          providerId: 'openai-codex',
          query: 'find',
        },
      );
      expect(result.commands.map((command) => command.name)).toEqual([
        'find-skills',
      ]);
      expect(workspaceProvider.getWorkspaceRoot).toHaveBeenCalledTimes(1);
      expect(codexRuntime.list).toHaveBeenCalledWith('/active');
    });

    it('does not borrow Claude commands for an unsupported provider', async () => {
      const h = makeHarness();
      h.handlers.register();
      const result = await call<{ commands: unknown[] }>(
        h,
        'autocomplete:commands',
        {
          providerId: 'ptah-cli',
          workspaceRoot: '/work',
        },
      );
      expect(result.commands).toEqual([]);
      expect(h.commandDiscovery.searchCommands).not.toHaveBeenCalled();
    });

    it('uses Claude discovery for an Anthropic-compatible provider', async () => {
      const h = makeHarness();
      h.handlers.register();
      await call(h, 'autocomplete:commands', {
        providerId: 'openrouter',
        workspaceRoot: '/work',
      });
      expect(h.commandDiscovery.searchCommands).toHaveBeenCalledWith({
        query: '',
        maxResults: undefined,
        workspaceRoot: '/work',
      });
    });
    it('forwards a populated query and maxResults to CommandDiscoveryService', async () => {
      const h = makeHarness();
      const commands = [{ name: '/help', description: 'show help' }];
      h.commandDiscovery.searchCommands.mockResolvedValue({ commands });
      h.handlers.register();

      const result = await call<{ commands: Array<{ name: string }> }>(
        h,
        'autocomplete:commands',
        { query: 'hel', maxResults: 10 },
      );

      expect(result.commands).toEqual(commands);
      expect(h.commandDiscovery.searchCommands).toHaveBeenCalledWith({
        query: 'hel',
        maxResults: 10,
      });
    });

    it('carries the source discriminator through for builtin, command, and skill entries', async () => {
      const h = makeHarness();
      const commands: AutocompleteCommandInfo[] = [
        {
          name: 'deep-research',
          description: 'Deep multi-source research workflow',
          scope: 'builtin',
          source: 'builtin',
        },
        {
          name: 'test-runner',
          description: 'Run project tests',
          scope: 'project',
          source: 'command',
        },
        {
          name: 'scene-crafter',
          description: '3D scene crafter',
          scope: 'plugin',
          source: 'skill',
        },
      ];
      h.commandDiscovery.searchCommands.mockResolvedValue({ commands });
      h.handlers.register();

      const result = await call<AutocompleteCommandsResult>(
        h,
        'autocomplete:commands',
        { query: '' },
      );

      expect(result.commands).toEqual(commands);
      expect(result.commands?.map((c) => c.source)).toEqual([
        'builtin',
        'command',
        'skill',
      ]);
    });

    it('coerces a missing query to the empty string for the downstream service', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'autocomplete:commands', {});

      expect(h.commandDiscovery.searchCommands).toHaveBeenCalledWith({
        query: '',
        maxResults: undefined,
      });
    });

    it('wraps downstream errors with a human-readable prefix and captures to Sentry', async () => {
      const h = makeHarness();
      h.commandDiscovery.searchCommands.mockRejectedValue(
        new Error('registry offline'),
      );
      h.handlers.register();

      const response = await h.rpcHandler.handleMessage({
        method: 'autocomplete:commands',
        params: {},
        correlationId: 'corr',
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/failed to search commands/i);
      expect(response.error).toMatch(/registry offline/);
      expect(h.sentry.captureException).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // TASK_2026_200 — explicit workspace scoping (criterion 10) + Zod boundary
  // -------------------------------------------------------------------------

  describe('workspaceRoot scoping', () => {
    it('forwards workspaceRoot to AgentDiscoveryService', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'autocomplete:agents', {
        query: 'debug',
        maxResults: 5,
        workspaceRoot: 'D:\\proj-b',
      });

      expect(h.agentDiscovery.searchAgents).toHaveBeenCalledWith({
        query: 'debug',
        maxResults: 5,
        workspaceRoot: 'D:\\proj-b',
      });
    });

    it('forwards workspaceRoot to CommandDiscoveryService', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'autocomplete:commands', {
        query: 'hel',
        workspaceRoot: '/proj-b',
      });

      expect(h.commandDiscovery.searchCommands).toHaveBeenCalledWith({
        query: 'hel',
        maxResults: undefined,
        workspaceRoot: '/proj-b',
      });
    });

    it('omitting workspaceRoot sends undefined, so the service falls back to the provider', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'autocomplete:agents', { query: 'x' });

      const [payload] = h.agentDiscovery.searchAgents.mock.calls[0];
      expect(payload.workspaceRoot).toBeUndefined();
    });
  });

  describe('Zod boundary rejection', () => {
    it.each([
      ['autocomplete:agents', /invalid autocomplete:agents/i],
      ['autocomplete:commands', /invalid autocomplete:commands/i],
    ])(
      'rejects an empty-string workspaceRoot on %s',
      async (method, pattern) => {
        const h = makeHarness();
        h.handlers.register();

        const response = await h.rpcHandler.handleMessage({
          method,
          params: { query: 'x', workspaceRoot: '' },
          correlationId: 'corr',
        });

        expect(response.success).toBe(false);
        expect(response.error).toMatch(pattern);
        expect(h.agentDiscovery.searchAgents).not.toHaveBeenCalled();
        expect(h.commandDiscovery.searchCommands).not.toHaveBeenCalled();
      },
    );

    it('rejects a non-string workspaceRoot without reaching the discovery service', async () => {
      const h = makeHarness();
      h.handlers.register();

      const response = await h.rpcHandler.handleMessage({
        method: 'autocomplete:agents',
        params: { workspaceRoot: 42 },
        correlationId: 'corr',
      });

      expect(response.success).toBe(false);
      expect(h.agentDiscovery.searchAgents).not.toHaveBeenCalled();
      // A caller-side validation failure is not a backend fault.
      expect(h.sentry.captureException).not.toHaveBeenCalled();
    });
  });

  describe('Antigravity commands (antigravity-cli and gemini-api)', () => {
    function createMockAntigravityLookup(
      snapshot: readonly ProviderAvailableCommand[] | undefined = undefined,
      templates: readonly AntigravitySlashTemplateRef[] = [],
    ): jest.Mocked<AntigravityCommandLookup> {
      return {
        peekAvailableCommands: jest.fn().mockReturnValue(snapshot),
        listTemplates: jest.fn().mockResolvedValue(templates),
      };
    }

    // The fixtures below use folders that do not exist on the disk.
    beforeEach(() => {
      jest
        .spyOn(fsPromises, 'realpath')
        .mockImplementation(async (target) => String(target));
    });
    afterEach(() => jest.restoreAllMocks());

    it('refuses a link inside an open folder that leads outside every open folder', async () => {
      jest.restoreAllMocks();
      const root = await fsPromises.mkdtemp(
        join(tmpdir(), 'ptah-autocomplete-'),
      );
      try {
        const open = join(root, 'open');
        const inside = join(open, 'inside');
        const outside = join(root, 'outside');
        const openLink = join(root, 'open-link');
        await fsPromises.mkdir(inside, { recursive: true });
        await fsPromises.mkdir(outside);
        await fsPromises.symlink(outside, join(open, 'escape'), 'junction');
        await fsPromises.symlink(open, openLink, 'junction');
        const lookup = createMockAntigravityLookup();
        const request = async (folder: string, workspaceRoot: string) => {
          const h = makeHarness(
            undefined,
            {
              getWorkspaceRoot: jest.fn().mockReturnValue(folder),
              getWorkspaceFolders: jest.fn().mockReturnValue([folder]),
            },
            lookup,
          );
          h.handlers.register();
          return h.rpcHandler.handleMessage({
            method: 'autocomplete:commands',
            params: { providerId: 'antigravity-cli', workspaceRoot },
            correlationId: 'corr-link',
          });
        };

        for (const refused of ['escape', 'missing']) {
          const response = await request(open, join(open, refused));
          expect(response.success).toBe(false);
          expect(response.errorCode).toBe('UNAUTHORIZED_WORKSPACE');
        }
        expect(lookup.listTemplates).not.toHaveBeenCalled();

        expect((await request(open, inside)).success).toBe(true);
        // The user opened this link, so its target is the open folder.
        expect((await request(openLink, openLink)).success).toBe(true);
      } finally {
        await fsPromises.rm(root, { recursive: true, force: true });
      }
    });

    it('returns [] cleanly when no Antigravity lookup is bound (other hosts)', async () => {
      const workspaceProvider = {
        getWorkspaceRoot: jest.fn().mockReturnValue('/ws'),
        getWorkspaceFolders: jest.fn().mockReturnValue(['/ws']),
      };
      const h = makeHarness(undefined, workspaceProvider);
      h.handlers.register();

      const result = await call<AutocompleteCommandsResult>(
        h,
        'autocomplete:commands',
        { providerId: 'antigravity-cli', workspaceRoot: '/ws' },
      );
      expect(result.commands).toEqual([]);
    });

    it('rejects an unauthorized workspaceRoot before scanning templates', async () => {
      const lookup = createMockAntigravityLookup();
      const workspaceProvider = {
        getWorkspaceRoot: jest.fn().mockReturnValue('/ws-open'),
        getWorkspaceFolders: jest.fn().mockReturnValue(['/ws-open']),
      };
      const h = makeHarness(undefined, workspaceProvider, lookup);
      h.handlers.register();

      const response = await h.rpcHandler.handleMessage({
        method: 'autocomplete:commands',
        params: {
          providerId: 'antigravity-cli',
          workspaceRoot: '/outside-ws',
          sessionId: 'sess-1',
        },
        correlationId: 'corr-unauth',
      });

      expect(response.success).toBe(false);
      expect(response.errorCode).toBe('UNAUTHORIZED_WORKSPACE');
      expect(lookup.peekAvailableCommands).not.toHaveBeenCalled();
      expect(lookup.listTemplates).not.toHaveBeenCalled();
      expect(h.sentry.captureException).not.toHaveBeenCalled();
    });

    it.each(['antigravity-cli', 'gemini-api'])(
      'lists clear, cold-start seeds, and unshadowed templates without paths for %s',
      async (providerId) => {
        const lookup = createMockAntigravityLookup(undefined, [
          {
            name: 'clear',
            folded: 'clear',
            scope: 'project',
            description: 'Shadowed clear',
          },
          {
            name: 'compact',
            folded: 'compact',
            scope: 'project',
            description: 'Shadowed compact',
          },
          {
            name: 'review.v2',
            folded: 'review.v2',
            scope: 'project',
            description: 'Project review',
          },
          {
            name: 'helper',
            folded: 'helper',
            scope: 'user',
            description: 'User helper',
          },
        ]);
        const workspaceProvider = {
          getWorkspaceRoot: jest.fn().mockReturnValue('/ws'),
          getWorkspaceFolders: jest.fn().mockReturnValue(['/ws']),
        };
        const h = makeHarness(undefined, workspaceProvider, lookup);
        h.handlers.register();

        const result = await call<AutocompleteCommandsResult>(
          h,
          'autocomplete:commands',
          { providerId, workspaceRoot: '/ws', sessionId: 'sess-1' },
        );

        expect(lookup.peekAvailableCommands).toHaveBeenCalledWith({
          sessionId: 'sess-1',
          providerId,
          workspaceRoot: '/ws',
        });
        expect(lookup.listTemplates).toHaveBeenCalledWith({
          sessionId: 'sess-1',
          providerId,
          workspaceRoot: '/ws',
        });
        const commands = result.commands ?? [];
        expect(commands[0]).toMatchObject({
          name: 'clear',
          scope: 'builtin',
          source: 'builtin',
        });
        expect(
          commands.some((c) => c.name === 'compact' && c.scope === 'builtin'),
        ).toBe(true);
        expect(
          commands.some((c) => c.name === 'usage' && c.scope === 'builtin'),
        ).toBe(true);
        expect(commands).toContainEqual({
          name: 'review.v2',
          description: 'Project review',
          scope: 'project',
          source: 'command',
        });
        expect(commands).toContainEqual({
          name: 'helper',
          description: 'User helper',
          scope: 'user',
          source: 'command',
        });
        // Shadowed clear/compact templates must not appear twice.
        expect(commands.filter((c) => c.name === 'clear')).toHaveLength(1);
        expect(commands.filter((c) => c.name === 'compact')).toHaveLength(1);
        for (const cmd of commands) {
          expect('filePath' in cmd).toBe(false);
          expect('path' in cmd).toBe(false);
        }
      },
    );

    it('lets project compact.md appear when live snapshot is authoritative empty [] and applies query/maxResults', async () => {
      const lookup = createMockAntigravityLookup(
        [],
        [
          {
            name: 'compact',
            folded: 'compact',
            scope: 'project',
            description: 'Project compact override',
          },
          {
            name: 'custom-one',
            folded: 'custom-one',
            scope: 'user',
            description: 'Custom command',
          },
        ],
      );
      const workspaceProvider = {
        getWorkspaceRoot: jest.fn().mockReturnValue('/ws'),
        getWorkspaceFolders: jest.fn().mockReturnValue(['/ws']),
      };
      const h = makeHarness(undefined, workspaceProvider, lookup);
      h.handlers.register();

      const all = await call<AutocompleteCommandsResult>(
        h,
        'autocomplete:commands',
        {
          providerId: 'antigravity-cli',
          workspaceRoot: '/ws',
          sessionId: 's1',
        },
      );
      expect(all.commands).toEqual([
        {
          name: 'clear',
          description: expect.any(String),
          scope: 'builtin',
          source: 'builtin',
        },
        {
          name: 'compact',
          description: 'Project compact override',
          scope: 'project',
          source: 'command',
        },
        {
          name: 'custom-one',
          description: 'Custom command',
          scope: 'user',
          source: 'command',
        },
      ]);

      const filtered = await call<AutocompleteCommandsResult>(
        h,
        'autocomplete:commands',
        {
          providerId: 'antigravity-cli',
          workspaceRoot: '/ws',
          sessionId: 's1',
          query: 'c',
          maxResults: 2,
        },
      );
      expect(filtered.commands?.map((c) => c.name)).toEqual([
        'clear',
        'compact',
      ]);
    });

    it('passes the exact providerId when listing draft menus without sessionId', async () => {
      const lookup = createMockAntigravityLookup(undefined, []);
      const workspaceProvider = {
        getWorkspaceRoot: jest.fn().mockReturnValue('/ws'),
        getWorkspaceFolders: jest.fn().mockReturnValue(['/ws']),
      };
      const h = makeHarness(undefined, workspaceProvider, lookup);
      h.handlers.register();

      await call<AutocompleteCommandsResult>(h, 'autocomplete:commands', {
        providerId: 'gemini-api',
        workspaceRoot: '/ws',
      });

      expect(lookup.listTemplates).toHaveBeenCalledWith({
        sessionId: undefined,
        providerId: 'gemini-api',
        workspaceRoot: '/ws',
      });
    });
  });
});
