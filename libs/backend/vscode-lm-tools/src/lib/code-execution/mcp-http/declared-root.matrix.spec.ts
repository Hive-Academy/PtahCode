/**
 * Which workspace root a caller can declare in its MCP URL, per credential
 * kind. Everything on the path is real: the HTTP server, the credential
 * registry, the dispatcher, the namespaces and a git worktree on disk.
 */
import 'reflect-metadata';

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import type * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IFileSystemProvider,
  IStateStorage,
  IWorkspaceProvider,
  McpCallerBinding,
} from '@ptah-extension/platform-core';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from '../mcp-core/protocol-dispatcher';
import {
  getCallerSessionId,
  getCallerWorkspaceRoot,
} from '../mcp-core/mcp-request-context';
import { buildSearchNamespace } from '../namespace-builders/core-namespace.builders';
import { buildJsonNamespace } from '../namespace-builders/json-namespace.builder';
import { buildMemoryNamespace } from '../namespace-builders/memory-namespace.builder';
import { buildFilesNamespace } from '../namespace-builders/system-namespace.builders';
import { buildSessionAwareWorkspaceProvider } from '../session-aware-workspace-provider';
import { resolveSessionWorkspaceRoot } from '../workspace-root-resolver';
import { startHttpServer, stopHttpServer } from './http-server.handler';
import { McpCallerTokenRegistry } from './mcp-caller-token-registry';

type RootName = 'open' | 'second' | 'worktree' | 'foreign' | 'filesystem root';

describe('declared workspace root per credential kind', () => {
  let base: string;
  let roots: Record<RootName, string>;
  let server: http.Server;
  let port: number;
  let registry: McpCallerTokenRegistry;
  const recorded: Record<string, string> = {};
  const memorySearch = jest.fn();
  const dispatched = jest.fn();
  const logger = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
  const state = {
    get: jest.fn(),
    update: jest.fn(async () => undefined),
    keys: jest.fn(() => []),
  } as unknown as IStateStorage;

  beforeAll(async () => {
    base = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-declared-root-')),
    );
    roots = {
      open: path.join(base, 'open'),
      second: path.join(base, 'second'),
      worktree: path.join(base, 'worktree'),
      foreign: path.join(base, 'foreign'),
      'filesystem root': path.parse(base).root,
    };
    fs.mkdirSync(roots.open);
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', roots.open, ...args], { stdio: 'pipe' });
    git('init', '-q');
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'init',
    );
    git('worktree', 'add', '-q', '-b', 'side', roots.worktree);
    for (const name of ['open', 'second', 'worktree', 'foreign'] as const) {
      fs.mkdirSync(roots[name], { recursive: true });
      fs.writeFileSync(
        path.join(roots[name], 'probe.json'),
        `{ "tree": "${name}" }`,
      );
    }

    const host = {
      getWorkspaceRoot: () => roots.open,
      getWorkspaceFolders: () => [roots.open, roots.second],
      getConfiguration: (_s: string, _k: string, fallback: unknown) => fallback,
    } as unknown as IWorkspaceProvider;
    const resolveRoot = () =>
      resolveSessionWorkspaceRoot({
        getCallerWorkspaceRoot,
        getCallerSessionId,
        getSessionWorkspace: (id) => recorded[id],
        getProviderRoot: () => host.getWorkspaceRoot(),
      });
    const workspaceProvider = buildSessionAwareWorkspaceProvider(
      host,
      resolveRoot,
    );
    const fileSystemProvider = {
      exists: async (file: string) => fs.existsSync(file),
      readFile: async (file: string) => fs.promises.readFile(file, 'utf8'),
      writeFile: async (file: string, text: string) =>
        fs.promises.writeFile(file, text),
      findFiles: async (
        _pattern: string,
        _excludes: readonly string[],
        _limit: number,
        cwd: string,
      ) => [path.join(cwd, 'probe.json')],
    } as unknown as IFileSystemProvider;
    const ptahAPI = {
      workspace: { getInfo: async () => ({ path: resolveRoot() }) },
      context: { countTokens: async (text: string) => text.length },
      files: buildFilesNamespace({
        fileSystemManager: {},
        workspaceProvider,
        fileSystemProvider,
      } as unknown as Parameters<typeof buildFilesNamespace>[0]),
      json: buildJsonNamespace({ workspaceProvider, fileSystemProvider }),
      search: buildSearchNamespace({
        workspaceProvider,
        fileSystemProvider,
      } as unknown as Parameters<typeof buildSearchNamespace>[0]),
      memory: buildMemoryNamespace({
        getMemorySearch: () => ({ search: memorySearch }),
        getWorkspaceRoot: () => resolveRoot() ?? '',
        logger,
      } as unknown as Parameters<typeof buildMemoryNamespace>[0]),
    } as unknown as ProtocolHandlerDependencies['ptahAPI'];
    const deps: ProtocolHandlerDependencies = {
      ptahAPI,
      logger,
      permissionPromptService:
        {} as ProtocolHandlerDependencies['permissionPromptService'],
      workspaceProvider: host,
      getSessionWorkspace: (id) => recorded[id],
    };
    registry = new McpCallerTokenRegistry({ logger });
    const started = await startHttpServer({
      port: 0,
      logger,
      workspaceState: state,
      authenticate: (input) => registry.authorize(input),
      onMCPRequest: async (request) => {
        dispatched();
        const reply = await handleMCPRequest(request, deps);
        if (!reply) throw new Error('expected a reply');
        return reply;
      },
    });
    server = started.server;
    port = started.port;
  }, 60_000);

  afterAll(async () => {
    if (server) await stopHttpServer(server, state, logger);
    if (base) fs.rmSync(base, { recursive: true, force: true });
  });

  beforeEach(() => {
    for (const id of Object.keys(recorded)) delete recorded[id];
    dispatched.mockClear();
    memorySearch.mockReset();
    memorySearch.mockResolvedValue({ hits: [], bm25Only: true });
  });

  const identity: Record<string, string> = {
    session: '/session/caller-1',
    agent: '/agent/caller-1',
  };

  function issue(kind: McpCallerBinding['kind'], bound?: string): string {
    return registry.issue(
      {
        kind,
        capability: 'privileged',
        ...(kind === 'session' ? { sessionId: 'caller-1' } : {}),
        ...(kind === 'agent' ? { agentId: 'caller-1' } : {}),
        ...(bound === undefined ? {} : { workspaceRoot: bound }),
      },
      'caller-1',
      60_000,
    );
  }

  const TOOLS = {
    ptah_count_tokens: { file: 'probe.json' },
    ptah_json_validate: { file: 'probe.json' },
    ptah_search_files: { pattern: 'probe.json' },
    ptah_grep: { pattern: 'tree' },
    ptah_memory_search: { query: 'probe' },
  } as const;

  async function call(
    token: string | undefined,
    kind: McpCallerBinding['kind'],
    declared: string | undefined,
    tool: keyof typeof TOOLS,
  ): Promise<{ status: number; isError: boolean; text: string }> {
    const url =
      (identity[kind] ?? '') +
      (declared === undefined
        ? ''
        : `/workspace/${encodeURIComponent(declared)}`);
    const response = await fetch(`http://localhost:${port}${url || '/'}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: tool, arguments: TOOLS[tool] },
      }),
    });
    const body = (await response.json()) as {
      result?: { isError?: boolean; content?: Array<{ text: string }> };
    };
    return {
      status: response.status,
      isError: body.result?.isError === true,
      text: body.result?.content?.[0]?.text ?? '',
    };
  }

  const TOOL_NAMES = Object.keys(TOOLS) as Array<keyof typeof TOOLS>;
  const ROOT_NAMES: readonly RootName[] = [
    'open',
    'second',
    'worktree',
    'foreign',
    'filesystem root',
  ];
  /** Label, credential kind, bound root, whether the host recorded a session. */
  const BOUND: ReadonlyArray<
    [string, McpCallerBinding['kind'], RootName, boolean]
  > = [
    ['a chat session', 'session', 'open', true],
    ['a session in a second open folder', 'session', 'second', true],
    ['a child session in a registered worktree', 'session', 'worktree', true],
    ['a lane in an open folder', 'agent', 'open', false],
    ['a lane in a registered worktree', 'agent', 'worktree', false],
    ['a config file', 'workspace', 'open', false],
    ['an internal query', 'internal-query', 'open', false],
  ];

  it.each(BOUND)(
    'the credential of %s reads its own root and is refused on every other one',
    async (_label, kind, bound, isRecorded) => {
      if (isRecorded) recorded['caller-1'] = roots[bound];
      const token = issue(kind, roots[bound]);

      for (const tool of TOOL_NAMES) {
        const own = await call(token, kind, roots[bound], tool);
        expect({ tool, status: own.status, isError: own.isError }).toEqual({
          tool,
          status: 200,
          isError: false,
        });
        // The answer comes from the tree the credential was issued for.
        if (tool === 'ptah_grep') {
          expect(own.text).toContain(`"tree": "${bound}"`);
        }
      }
      // A linked worktree reads the key of its main checkout, plus its own
      // folder for memories stored before worktrees shared that key.
      expect(memorySearch).toHaveBeenCalledWith(
        'probe',
        10,
        bound === 'worktree'
          ? { kind: 'workspace', root: roots.open, legacyRoot: roots.worktree }
          : { kind: 'workspace', root: roots[bound] },
      );

      dispatched.mockClear();
      for (const declared of ROOT_NAMES.filter((name) => name !== bound)) {
        for (const tool of TOOL_NAMES) {
          const other = await call(token, kind, roots[declared], tool);
          expect({ declared, tool, status: other.status }).toEqual({
            declared,
            tool,
            status: 403,
          });
        }
      }
      // Refused by the credential check, so no tool of any kind can run.
      expect(dispatched).not.toHaveBeenCalled();
    },
  );

  it.each(['session', 'agent', 'home'] as const)(
    'a %s credential without a bound root is refused on every declared one',
    async (kind) => {
      const token = issue(kind);
      // A blank root is declared too: it must not pass as an absent one.
      for (const declared of [...ROOT_NAMES, '  ' as const]) {
        for (const tool of TOOL_NAMES) {
          const reply = await call(
            token,
            kind,
            declared === '  ' ? declared : roots[declared],
            tool,
          );
          expect({ declared, tool, status: reply.status }).toEqual({
            declared,
            tool,
            status: 403,
          });
        }
      }
      expect(dispatched).not.toHaveBeenCalled();

      // Without a declared root it reads the active folder of the host.
      await call(token, kind, undefined, 'ptah_memory_search');
      expect(memorySearch).toHaveBeenCalledWith('probe', 10, {
        kind: 'workspace',
        root: roots.open,
      });
    },
  );

  it('a caller without a credential is refused on every declared root', async () => {
    for (const declared of ROOT_NAMES) {
      const reply = await call(
        undefined,
        'workspace',
        roots[declared],
        'ptah_count_tokens',
      );
      expect(reply.status).toBe(401);
    }
    expect(dispatched).not.toHaveBeenCalled();
  });
});
