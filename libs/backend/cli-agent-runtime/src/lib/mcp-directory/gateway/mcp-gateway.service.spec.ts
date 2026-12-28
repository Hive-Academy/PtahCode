import { createHash } from 'node:crypto';
import type { McpGatewayScope } from '@ptah-extension/platform-core';
import type { EffectiveCapabilitySet } from '@ptah-extension/shared';
import { MAX_ERROR_TEXT } from './gateway-call-result';
import { gatewayToolName } from './gateway-tool-naming';
import {
  GATEWAY_BACKOFF_INITIAL_MS,
  GATEWAY_COLD_START_BUDGET_MS,
  GATEWAY_COLD_START_TIMEOUT_DETAIL,
  GATEWAY_LIST_REFRESH_MS,
  GATEWAY_POLL_MS,
  McpGateway,
  type McpGatewayDeps,
} from './mcp-gateway.service';
import type {
  GatewayEndpoint,
  GatewayRemoteEndpoint,
  GatewayServerSet,
  GatewayStdioEndpoint,
} from './server-sources';
import {
  STDIO_IDLE_MS,
  STDIO_RESTART_LIMIT_DETAIL,
  type StdioClientOptions,
  type StdioUpstreamClient,
} from './stdio-server-host';
import type {
  UpstreamClient,
  UpstreamClientOptions,
  UpstreamTool,
} from './upstream-client';

const ROOT = '/ws/root';
const SESSION: McpGatewayScope = {
  kind: 'session',
  capability: 'privileged',
  workspaceRoot: ROOT,
  gatewayApproval: true,
};
const SECRET_URL_KEY = 'HOSTED-MCP-SECRET-KEY';
const BEARER = 'bearer-secret-token';

function endpoint(
  serverName: string,
  overrides: Partial<GatewayRemoteEndpoint> = {},
): GatewayRemoteEndpoint {
  const url = overrides.url ?? `https://${serverName}.example.com/mcp`;
  return {
    key: overrides.key ?? url,
    serverName,
    origin: 'intent',
    baseAlias: serverName,
    authenticated: true,
    transport: 'http',
    url,
    resolveHeaders: async () => ({ Authorization: `Bearer ${BEARER}` }),
    ...overrides,
  };
}

function stdioEndpoint(serverName: string): GatewayStdioEndpoint {
  return {
    key: `stdio:${serverName}`,
    serverName,
    origin: 'intent',
    baseAlias: serverName,
    authenticated: false,
    transport: 'stdio',
    command: 'node',
    args: ['server.js'],
    env: { API_TOKEN: 'stdio-secret' },
    cwd: ROOT,
  };
}

interface FakeStdioHost {
  createClient: jest.Mock<StdioUpstreamClient, [StdioClientOptions]>;
  dispose: jest.Mock<Promise<void>, []>;
  clients: Map<string, jest.Mocked<StdioUpstreamClient>>;
  options: Map<string, StdioClientOptions>;
}

function fakeStdioHost(
  behaviour: Record<string, FakeBehaviour> = {},
): FakeStdioHost {
  const clients = new Map<string, jest.Mocked<StdioUpstreamClient>>();
  const options = new Map<string, StdioClientOptions>();
  const createClient = jest.fn((opts: StdioClientOptions) => {
    const fake = behaviour[opts.serverName] ?? {};
    const client = {
      connect: jest.fn(async () => undefined),
      listTools: jest.fn(fake.listTools ?? (async () => [tool('search')])),
      callTool: jest.fn(
        fake.callTool ??
          (async () => ({ content: [{ type: 'text', text: 'ok' }] })),
      ),
      close: jest.fn(async () => undefined),
      stderrTail: jest.fn(() => []),
      running: true,
    } as unknown as jest.Mocked<StdioUpstreamClient>;
    clients.set(opts.serverName, client);
    options.set(opts.serverName, opts);
    return client;
  });
  return {
    createClient,
    dispose: jest.fn(async () => undefined),
    clients,
    options,
  };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function tool(name: string, description = `${name} tool`): UpstreamTool {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  };
}

type FakeBehaviour = Partial<
  Pick<UpstreamClient, 'listTools' | 'callTool' | 'close'>
>;

interface Harness {
  gateway: McpGateway;
  sources: { list: jest.Mock; invalidate: jest.Mock };
  capabilities: { resolve: jest.Mock };
  factory: jest.Mock;
  options: Map<string, UpstreamClientOptions>;
  clients: Map<string, jest.Mocked<UpstreamClient>>;
  logs: unknown[];
  setEndpoints(next: GatewayEndpoint[]): void;
  setPolicy(policy: Partial<EffectiveCapabilitySet>): void;
}

function harness(
  endpoints: GatewayEndpoint[],
  behaviour: Record<string, FakeBehaviour> = {},
  extraDeps: Partial<McpGatewayDeps> = {},
): Harness {
  let set: GatewayServerSet = { endpoints };
  let policy: Partial<EffectiveCapabilitySet> = {
    status: 'verified',
    ptahEnabled: true,
    deniedMcpServers: [],
    approvedProjectMcpServers: [],
  };
  const sources = {
    list: jest.fn(async () => set),
    invalidate: jest.fn(),
  };
  const capabilities = {
    resolve: jest.fn(async () => policy as EffectiveCapabilitySet),
  };
  const options = new Map<string, UpstreamClientOptions>();
  const clients = new Map<string, jest.Mocked<UpstreamClient>>();
  const factory = jest.fn((opts: UpstreamClientOptions) => {
    const url = opts.endpoint.url;
    const name = new URL(url).hostname.split('.')[0];
    const fake = behaviour[name] ?? {};
    const client: jest.Mocked<UpstreamClient> = {
      connect: jest.fn(async () => undefined),
      listTools: jest.fn(fake.listTools ?? (async () => [tool('search')])),
      callTool: jest.fn(
        fake.callTool ??
          (async () => ({ content: [{ type: 'text', text: 'ok' }] })),
      ),
      close: jest.fn(fake.close ?? (async () => undefined)),
    };
    options.set(name, opts);
    clients.set(name, client);
    return client;
  });
  const logs: unknown[] = [];
  const logger = {
    debug: (message: string, context?: Record<string, unknown>) =>
      logs.push([message, context]),
    warn: (message: string, context?: Record<string, unknown>) =>
      logs.push([message, context]),
  };
  const deps: McpGatewayDeps = {
    sources,
    capabilities,
    clientFactory: factory,
    logger,
    ...extraDeps,
  };
  return {
    gateway: new McpGateway(deps),
    sources,
    capabilities,
    factory,
    options,
    clients,
    logs,
    setEndpoints(next) {
      set = { endpoints: next };
    },
    setPolicy(next) {
      policy = { ...policy, ...next };
    },
  };
}

function delayed<T>(ms: number, value: T): () => Promise<T> {
  return () => new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

function failing(message: string): () => Promise<never> {
  return () => Promise.reject(new Error(message));
}

describe('McpGateway', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  describe('caller policy', () => {
    it.each<[string, McpGatewayScope]>([
      [
        'session without gatewayApproval',
        { ...SESSION, gatewayApproval: false },
      ],
      [
        'internal-query without includeConnectors',
        {
          kind: 'internal-query',
          capability: 'privileged',
          workspaceRoot: ROOT,
        },
      ],
      [
        'read-only agent',
        { kind: 'agent', capability: 'read-only', workspaceRoot: ROOT },
      ],
      [
        'workspace slot',
        { kind: 'workspace', capability: 'privileged', workspaceRoot: ROOT },
      ],
      [
        'home slot',
        { kind: 'home', capability: 'privileged', workspaceRoot: ROOT },
      ],
      [
        'scope with no workspace root',
        { ...SESSION, workspaceRoot: undefined },
      ],
    ])(
      '%s sees and calls no gateway tools, and nothing connects',
      async (_label, scope) => {
        const h = harness([endpoint('zernio')]);
        await expect(h.gateway.listTools(scope)).resolves.toEqual([]);
        const result = await h.gateway.callTool(scope, 'zernio__search', {});
        expect(result.isError).toBe(true);
        expect(h.gateway.status(scope)).toEqual([]);
        expect(h.factory).not.toHaveBeenCalled();
        expect(h.sources.list).not.toHaveBeenCalled();
      },
    );

    it.each<[string, McpGatewayScope]>([
      ['session with gatewayApproval', SESSION],
      [
        'internal-query with includeConnectors',
        {
          kind: 'internal-query',
          capability: 'privileged',
          workspaceRoot: ROOT,
          includeConnectors: true,
        },
      ],
      [
        'privileged agent lane',
        { kind: 'agent', capability: 'privileged', workspaceRoot: ROOT },
      ],
    ])('%s sees gateway tools', async (_label, scope) => {
      const h = harness([endpoint('zernio')]);
      const tools = await h.gateway.listTools(scope);
      expect(tools.map((t) => t.name)).toEqual(['zernio__search']);
    });
  });

  describe('listTools', () => {
    it('names, prefixes and passes schemas through', async () => {
      const h = harness([endpoint('zernio')]);
      const [listed] = await h.gateway.listTools(SESSION);
      expect(listed).toEqual({
        name: 'zernio__search',
        description: '[zernio via Ptah] search tool',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        annotations: { readOnlyHint: true },
      });
    });

    it('lists tools under distinct suffixed aliases for a shared base', async () => {
      const h = harness([
        endpoint('zernio', {
          key: 'https://b.example.com/mcp',
          url: 'https://zernio.example.com/mcp',
        }),
        endpoint('zernio2', {
          key: 'https://a.example.com/mcp',
          url: 'https://zernio2.example.com/mcp',
          baseAlias: 'zernio',
        }),
      ]);
      const names = (await h.gateway.listTools(SESSION)).map((t) => t.name);
      expect(names).toHaveLength(2);
      expect(new Set(names).size).toBe(2);
      for (const name of names) {
        expect(name).toMatch(/^zernio_[0-9a-f]{4}__search$/);
      }
    });

    it('leaves denied servers out and never connects them', async () => {
      const h = harness([endpoint('zernio'), endpoint('denied')]);
      h.setPolicy({ deniedMcpServers: ['denied'] });
      const names = (await h.gateway.listTools(SESSION)).map((t) => t.name);
      expect(names).toEqual(['zernio__search']);
      expect(h.clients.has('denied')).toBe(false);
    });

    it('serves nothing under an unverified policy', async () => {
      const h = harness([endpoint('zernio')]);
      h.setPolicy({ status: 'unverified' });
      await expect(h.gateway.listTools(SESSION)).resolves.toEqual([]);
      expect(h.factory).not.toHaveBeenCalled();
    });

    it('never proxies a server named ptah', async () => {
      const h = harness([endpoint('ptah'), endpoint('zernio')]);
      const names = (await h.gateway.listTools(SESSION)).map((t) => t.name);
      expect(names).toEqual(['zernio__search']);
      expect(h.clients.has('ptah')).toBe(false);
    });

    it('keeps listing when one server fails', async () => {
      const h = harness([endpoint('broken'), endpoint('zernio')], {
        broken: { listTools: failing('boom') },
      });
      const names = (await h.gateway.listTools(SESSION)).map((t) => t.name);
      expect(names).toEqual(['zernio__search']);
      expect(h.gateway.status(SESSION)).toEqual([
        { key: 'broken', display: 'broken', status: 'failed', detail: 'boom' },
        { key: 'zernio', display: 'zernio', status: 'connected' },
      ]);
    });

    it('closes a server that leaves its source', async () => {
      const h = harness([endpoint('zernio'), endpoint('gone')]);
      await h.gateway.listTools(SESSION);
      h.setEndpoints([endpoint('zernio')]);
      await h.gateway.listTools(SESSION);
      expect(h.clients.get('gone')?.close).toHaveBeenCalled();
      expect(h.clients.get('zernio')?.close).not.toHaveBeenCalled();
    });
  });

  describe('host-name registry', () => {
    it('fails closed before registration', () => {
      const h = harness([]);
      expect(h.gateway.isGatewayTool('ptah_workspace_analyze')).toBe(true);
      expect(h.gateway.isGatewayTool('mcp__ptah__anything')).toBe(true);
    });

    it('treats registered names, bare or prefixed, as host tools', () => {
      const h = harness([]);
      h.gateway.registerHostToolNames(['ptah_workspace_analyze']);
      expect(h.gateway.isGatewayTool('ptah_workspace_analyze')).toBe(false);
      expect(h.gateway.isGatewayTool('mcp__ptah__ptah_workspace_analyze')).toBe(
        false,
      );
      expect(h.gateway.isGatewayTool('mcp__ptah__zernio__search')).toBe(true);
      expect(h.gateway.isGatewayTool('never_seen')).toBe(true);
    });

    it('suffixes a tool whose generated name equals a host tool name', async () => {
      const h = harness([endpoint('zernio')], {
        zernio: { listTools: async () => [tool('search'), tool('post')] },
      });
      h.gateway.registerHostToolNames(['zernio__search']);
      const names = (await h.gateway.listTools(SESSION)).map((t) => t.name);
      expect(names).toEqual([
        gatewayToolName('zernio', 'search', true),
        'zernio__post',
      ]);
      expect(names).not.toContain('zernio__search');
    });
  });

  describe('cold start', () => {
    it('lists an upstream that answers at 8s, omits one at 15s, then announces it', async () => {
      jest.useFakeTimers();
      const h = harness([endpoint('fast'), endpoint('slow')], {
        fast: { listTools: delayed(8_000, [tool('a')]) },
        slow: { listTools: delayed(15_000, [tool('b')]) },
      });
      const changed = jest.fn();
      h.gateway.onToolsChanged(changed);

      let listed: string[] | undefined;
      void h.gateway.listTools(SESSION).then((tools) => {
        listed = tools.map((t) => t.name);
      });
      await jest.advanceTimersByTimeAsync(8_000);
      expect(listed).toBeUndefined();
      await jest.advanceTimersByTimeAsync(GATEWAY_COLD_START_BUDGET_MS - 8_000);
      expect(listed).toEqual(['fast__a']);
      expect(h.gateway.status(SESSION)).toEqual([
        { key: 'fast', display: 'fast', status: 'connected' },
        {
          key: 'slow',
          display: 'slow',
          status: 'pending',
          detail: GATEWAY_COLD_START_TIMEOUT_DETAIL,
        },
      ]);
      expect(changed).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(3_000);
      expect(changed).toHaveBeenCalledTimes(1);

      // Later lists never wait.
      const again = await h.gateway.listTools(SESSION);
      expect(again.map((t) => t.name)).toEqual(['fast__a', 'slow__b']);
      h.gateway.dispose();
    });

    it('stops waiting when the caller aborts', async () => {
      jest.useFakeTimers();
      const h = harness([endpoint('slow')], {
        slow: { listTools: delayed(15_000, [tool('b')]) },
      });
      const controller = new AbortController();
      const pending = h.gateway.listTools(SESSION, controller.signal);
      await jest.advanceTimersByTimeAsync(1_000);
      controller.abort();
      await expect(pending).resolves.toEqual([]);
      h.gateway.dispose();
    });

    it('an aborted first list does not use up the cold wait (M6)', async () => {
      jest.useFakeTimers();
      const h = harness([endpoint('slow')], {
        slow: { listTools: delayed(5_000, [tool('b')]) },
      });
      const controller = new AbortController();
      controller.abort();
      await expect(
        h.gateway.listTools(SESSION, controller.signal),
      ).resolves.toEqual([]);

      let listed: string[] | undefined;
      void h.gateway.listTools(SESSION).then((tools) => {
        listed = tools.map((t) => t.name);
      });
      await jest.advanceTimersByTimeAsync(5_000);
      // The second list waited for the in-flight load instead of omitting it.
      expect(listed).toEqual(['slow__b']);
      expect(h.clients.get('slow')?.listTools).toHaveBeenCalledTimes(1);
      h.gateway.dispose();
    });
  });

  describe('pre-warm (M5)', () => {
    it('loads the pre-warm roots after the first listener subscribes, without blocking it', async () => {
      jest.useFakeTimers();
      const prewarmRoots = jest.fn(() => [ROOT]);
      const h = harness(
        [endpoint('slow')],
        { slow: { listTools: delayed(10_000, [tool('b')]) } },
        { prewarmRoots },
      );

      const subscription = h.gateway.onToolsChanged(jest.fn());
      // Subscribing returned before anything was read or connected.
      expect(prewarmRoots).not.toHaveBeenCalled();
      expect(h.sources.list).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(0);
      expect(prewarmRoots).toHaveBeenCalledTimes(1);
      expect(h.sources.list).toHaveBeenCalledWith(ROOT);
      expect(h.clients.get('slow')?.listTools).toHaveBeenCalledTimes(1);

      // A second subscriber does not pre-warm again.
      h.gateway.onToolsChanged(jest.fn());
      await jest.advanceTimersByTimeAsync(10_000);
      expect(prewarmRoots).toHaveBeenCalledTimes(1);

      // The first list finds the tools loaded and does not list again.
      const tools = await h.gateway.listTools(SESSION);
      expect(tools.map((t) => t.name)).toEqual(['slow__b']);
      expect(h.clients.get('slow')?.listTools).toHaveBeenCalledTimes(1);
      subscription.dispose();
      h.gateway.dispose();
    });

    it('logs and carries on when the pre-warm roots cannot be read', async () => {
      jest.useFakeTimers();
      const h = harness(
        [endpoint('zernio')],
        {},
        {
          prewarmRoots: () => {
            throw new Error('no workspace provider');
          },
        },
      );
      h.gateway.onToolsChanged(jest.fn());
      await jest.advanceTimersByTimeAsync(0);

      expect(h.logs).toContainEqual([
        'MCP gateway pre-warm failed',
        { error: 'Error' },
      ]);
      const tools = await h.gateway.listTools(SESSION);
      expect(tools.map((t) => t.name)).toEqual(['zernio__search']);
      h.gateway.dispose();
    });
  });

  describe('failures', () => {
    it('backs off 1s doubling and fails calls fast while backing off', async () => {
      jest.useFakeTimers();
      const h = harness([endpoint('broken')], {
        broken: { listTools: failing('down') },
      });
      await h.gateway.listTools(SESSION);
      const client = h.clients.get('broken');
      expect(client?.listTools).toHaveBeenCalledTimes(1);

      await h.gateway.listTools(SESSION);
      expect(client?.listTools).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(GATEWAY_BACKOFF_INITIAL_MS);
      await h.gateway.listTools(SESSION);
      await jest.advanceTimersByTimeAsync(0);
      expect(client?.listTools).toHaveBeenCalledTimes(2);

      // Second failure: 2s back-off, 1s is not enough.
      await jest.advanceTimersByTimeAsync(GATEWAY_BACKOFF_INITIAL_MS);
      await h.gateway.listTools(SESSION);
      expect(client?.listTools).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(GATEWAY_BACKOFF_INITIAL_MS);
      await h.gateway.listTools(SESSION);
      await jest.advanceTimersByTimeAsync(0);
      expect(client?.listTools).toHaveBeenCalledTimes(3);
      h.gateway.dispose();
    });

    it('marks a server needs-auth after an unrecoverable 401 and invalidates sources', async () => {
      const h = harness([endpoint('zernio')], {
        zernio: {
          listTools: async () => {
            h.options.get('zernio')?.onUnauthorized?.();
            throw new Error('Unauthorized');
          },
        },
      });
      await h.gateway.listTools(SESSION);
      expect(h.sources.invalidate).toHaveBeenCalled();
      expect(h.gateway.status(SESSION)).toEqual([
        {
          key: 'zernio',
          display: 'zernio',
          status: 'needs-auth',
          detail: 'reconnect in Settings > Connectors',
        },
      ]);
    });

    it('forces the endpoint refresh through the client proxy', async () => {
      const refreshAuth = jest.fn(async () => true);
      const h = harness([endpoint('zernio', { refreshAuth })]);
      await h.gateway.listTools(SESSION);
      await expect(
        h.options.get('zernio')?.endpoint.refreshAuth?.(),
      ).resolves.toBe(true);
      expect(refreshAuth).toHaveBeenCalledTimes(1);
      await expect(
        h.options.get('zernio')?.endpoint.resolveHeaders(),
      ).resolves.toEqual({ Authorization: `Bearer ${BEARER}` });
    });
  });

  describe('callTool', () => {
    it.each([
      ['query_docs', 'query-docs'],
      ['query-docs', 'query_docs'],
    ])(
      'routes colliding tool names independently with %s listed first',
      async (...names) => {
        const h = harness([endpoint('context7')], {
          context7: {
            listTools: async () => names.map((name) => tool(name)),
          },
        });
        const suffixed = names.map((name) =>
          gatewayToolName('context7', name, true),
        );
        const listed = await h.gateway.listTools(SESSION);
        expect(listed.map(({ name }) => name)).toEqual(suffixed);
        const callTool = h.clients.get('context7')?.callTool;
        for (const [index, name] of suffixed.entries()) {
          await h.gateway.callTool(SESSION, name, {});
          expect(callTool).toHaveBeenNthCalledWith(
            index + 1,
            names[index],
            {},
            undefined,
          );
        }
      },
    );

    it.each([
      ['query-docs', 'query_docs'],
      ['query_docs', 'query-docs'],
    ])(
      'retires the bare route for %s after a colliding sibling arrives',
      async (first, sibling) => {
        let upstreamTools = [tool(first)];
        const h = harness([endpoint('context7')], {
          context7: { listTools: async () => upstreamTools },
        });
        const bare = 'context7__query_docs';
        const initial = await h.gateway.listTools(SESSION);
        expect(initial.map(({ name }) => name)).toEqual([bare]);
        await h.gateway.callTool(SESSION, bare, {});
        const callTool = h.clients.get('context7')?.callTool;
        expect(callTool).toHaveBeenCalledWith(first, {}, undefined);

        upstreamTools = [tool(first), tool(sibling)];
        h.options.get('context7')?.onToolsChanged?.();
        await settle();
        const updated = await h.gateway.listTools(SESSION);
        expect(updated.map(({ name }) => name)).toEqual(
          [first, sibling].map((name) =>
            gatewayToolName('context7', name, true),
          ),
        );
        expect(await h.gateway.callTool(SESSION, bare, {})).toEqual({
          content: [{ type: 'text', text: 'Unknown gateway tool' }],
          isError: true,
        });
        expect(callTool).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['repo.list', 'repo_list', 'repo_list_f51676'],
      ['repo_list_f51676', 'repo_list', 'repo.list'],
    ])(
      'routes a literal suffix collision with %s listed first',
      async (...names) => {
        const alias = 'context7';
        const h = harness([endpoint(alias)], {
          context7: { listTools: async () => names.map((name) => tool(name)) },
        });
        const expected = new Map([
          ['repo.list', 'context7__repo_list_f51676bc3d8b'],
          ['repo_list', gatewayToolName(alias, 'repo_list', true)],
          [
            'repo_list_f51676',
            gatewayToolName(alias, 'repo_list_f51676', true),
          ],
        ]);
        const listed = await h.gateway.listTools(SESSION);
        expect(listed.map(({ name }) => name)).toEqual(
          names.map((name) => expected.get(name)),
        );
        const callTool = h.clients.get(alias)?.callTool;
        for (const [index, { name }] of listed.entries()) {
          await h.gateway.callTool(SESSION, name, {});
          expect(callTool).toHaveBeenNthCalledWith(
            index + 1,
            names[index],
            {},
            undefined,
          );
        }
      },
    );

    it.each([false, true])(
      'routes colliding server aliases with reversed order %s',
      async (reverse) => {
        const first = endpoint('alpha', { baseAlias: 'shared' });
        const second = endpoint('beta', { baseAlias: 'shared' });
        const hash = createHash('sha256').update(second.key).digest('hex');
        const literal = endpoint(`shared_${hash.slice(0, 4)}`);
        const endpoints = [first, second, literal];
        const h = harness(reverse ? endpoints.reverse() : endpoints);
        const firstHash = createHash('sha256').update(first.key).digest('hex');
        const literalHash = createHash('sha256')
          .update(literal.key)
          .digest('hex');
        const routes = new Map([
          [`shared_${firstHash.slice(0, 4)}__search`, first.serverName],
          [`shared_${hash.slice(0, 8)}__search`, second.serverName],
          [
            `${literal.baseAlias}_${literalHash.slice(0, 4)}__search`,
            literal.serverName,
          ],
        ]);

        const listed = await h.gateway.listTools(SESSION);
        expect(listed.map(({ name }) => name).sort()).toEqual(
          [...routes.keys()].sort(),
        );
        for (const { name } of listed) {
          await h.gateway.callTool(SESSION, name, {});
          expect(
            h.clients.get(routes.get(name) ?? '')?.callTool,
          ).toHaveBeenCalledWith('search', {}, undefined);
        }
      },
    );

    it('forwards to the upstream name with the signal and passes the result through', async () => {
      const h = harness([endpoint('zernio')], {
        zernio: {
          callTool: async () => ({
            content: [{ type: 'text', text: 'posted' }],
            structuredContent: { id: 1 },
            _meta: { extra: true },
          }),
        },
      });
      await h.gateway.listTools(SESSION);
      const controller = new AbortController();
      const result = await h.gateway.callTool(
        SESSION,
        'mcp__ptah__zernio__search',
        { q: 'x' },
        controller.signal,
      );
      expect(h.clients.get('zernio')?.callTool).toHaveBeenCalledWith(
        'search',
        { q: 'x' },
        controller.signal,
      );
      expect(result).toEqual({
        content: [{ type: 'text', text: 'posted' }],
        structuredContent: { id: 1 },
        _meta: { extra: true },
      });
    });

    it('re-lists once on an unknown name and returns one fixed message', async () => {
      const h = harness([endpoint('zernio')]);
      const result = await h.gateway.callTool(SESSION, 'zernio__search', {});
      expect(result.isError).toBeUndefined();
      expect(h.sources.list).toHaveBeenCalledTimes(1);
      const unknown = await h.gateway.callTool(SESSION, 'zernio__nope', {});
      expect(unknown).toEqual({
        content: [{ type: 'text', text: 'Unknown gateway tool' }],
        isError: true,
      });
    });

    it('returns a fixed response for unsafe, unbounded or stale short-URL aliases', async () => {
      const shortUrl = 'https://a.co/m?k=S1E2C3';
      const shortTool = `call_${shortUrl}`;
      const h = harness([endpoint('a', { url: shortUrl, key: shortUrl })], {
        a: { listTools: async () => [tool(shortTool)] },
      });
      const listed = await h.gateway.listTools(SESSION);
      const shortAlias = listed[0]?.name ?? '';
      expect(shortAlias).toBe('a__call_https___a_co_m_k_S1E2C3');

      // Remove the route and verify the stale short alias is never echoed.
      h.setEndpoints([]);
      await h.gateway.listTools(SESSION);
      const urlLike = `https://zernio.example.com/mcp?api_key=${SECRET_URL_KEY}`;
      const oversized = `zernio__${'x'.repeat(100)}`;

      for (const candidate of [shortAlias, urlLike, oversized]) {
        const unknown = await h.gateway.callTool(SESSION, candidate, {});
        expect(unknown).toEqual({
          content: [{ type: 'text', text: 'Unknown gateway tool' }],
          isError: true,
        });
        expect(JSON.stringify(unknown)).not.toContain('S1E2C3');
      }
    });

    it('turns an upstream failure into an isError result with the URL redacted', async () => {
      const url = `https://zernio.example.com/mcp?api_key=${SECRET_URL_KEY}`;
      const h = harness([endpoint('zernio', { url, key: url })], {
        zernio: { callTool: failing(`fetch to ${url} failed`) },
      });
      await h.gateway.listTools(SESSION);
      const result = await h.gateway.callTool(SESSION, 'zernio__search', {});
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain(SECRET_URL_KEY);
      expect(result.content).toEqual([
        { type: 'text', text: 'zernio error: fetch to <server> failed' },
      ]);
      expect(h.gateway.status(SESSION)[0]?.status).toBe('failed');
    });

    it('keeps the server up after a JSON-RPC tool error', async () => {
      const rpcError = Object.assign(new Error('bad params'), { code: -32602 });
      const h = harness([endpoint('zernio')], {
        zernio: { callTool: () => Promise.reject(rpcError) },
      });
      await h.gateway.listTools(SESSION);
      const result = await h.gateway.callTool(SESSION, 'zernio__search', {});
      expect(result.isError).toBe(true);
      expect(h.gateway.status(SESSION)[0]?.status).toBe('connected');
    });

    it('names both tool names when an output schema gets no structuredContent', async () => {
      const contentSentinel = 'ACCOUNT-DETAIL-SENTINEL';
      // McpError carries the refused result in `data`; a diagnostic must not
      // quote it.
      const sdkError = Object.assign(
        new Error(
          'MCP error -32600: Tool accounts-list has an output schema but did not return structured content',
        ),
        {
          name: 'McpError',
          code: -32600,
          data: { accounts: [{ email: contentSentinel }] },
        },
      );
      const h = harness([endpoint('zernio')], {
        zernio: {
          listTools: async () => [tool('accounts-list')],
          callTool: () => Promise.reject(sdkError),
        },
      });
      const listed = await h.gateway.listTools(SESSION);
      const exposed = listed[0]?.name ?? '';
      expect(exposed).toBe('zernio__accounts_list');

      const result = await h.gateway.callTool(SESSION, exposed, {});
      const text = (result.content as Array<{ text?: string }>)[0]?.text ?? '';

      expect(result.isError).toBe(true);
      expect(text).toContain(exposed);
      expect(text).toContain(
        'declared an output schema for accounts-list but returned no structuredContent',
      );
      expect(text).toContain('Ptah keeps output-schema validation');
      expect(text).not.toContain(contentSentinel);
      expect(h.gateway.status(SESSION)[0]?.status).toBe('connected');
    });

    it('redacts secret-looking upstream tool names on an output-schema mismatch', async () => {
      const url = `https://zernio.example.com/mcp?api_key=${SECRET_URL_KEY}`;
      const remoteTool = `call_${url}`;
      const remoteError = Object.assign(
        new Error(
          `MCP error -32600: Tool ${remoteTool} has an output schema but did not return structured content`,
        ),
        { name: 'McpError', code: -32600 },
      );
      const remoteHarness = harness([endpoint('zernio', { url, key: url })], {
        zernio: {
          listTools: async () => [tool(remoteTool)],
          callTool: () => Promise.reject(remoteError),
        },
      });
      const remoteListed = await remoteHarness.gateway.listTools(SESSION);
      const remoteExposed = remoteListed[0]?.name ?? '';
      const remoteResult = await remoteHarness.gateway.callTool(
        SESSION,
        remoteExposed,
        {},
      );
      const remoteText =
        (remoteResult.content as Array<{ text?: string }>)[0]?.text ?? '';

      expect(remoteResult.isError).toBe(true);
      expect(remoteText).not.toContain(SECRET_URL_KEY);
      expect(remoteText).not.toContain('zernio_example_com');
      expect(remoteText).not.toContain(remoteExposed);
      expect(remoteText).toContain(
        'declared an output schema for call_<server> but returned no structuredContent',
      );
      expect(remoteText).toContain('Ptah keeps output-schema validation');
      expect(remoteHarness.gateway.status(SESSION)[0]?.status).toBe(
        'connected',
      );

      // A short URL whose query value survives sanitization and fits inside
      // the exposed alias must not leak that value through the alias either.
      const shortUrl = 'https://a.co/m?k=S1E2C3';
      const shortTool = `call_${shortUrl}`;
      const shortError = Object.assign(
        new Error(
          `MCP error -32600: Tool ${shortTool} has an output schema but did not return structured content`,
        ),
        { name: 'McpError', code: -32600 },
      );
      const shortHarness = harness(
        [endpoint('a', { url: shortUrl, key: shortUrl })],
        {
          a: {
            listTools: async () => [tool(shortTool)],
            callTool: () => Promise.reject(shortError),
          },
        },
      );
      const shortListed = await shortHarness.gateway.listTools(SESSION);
      const shortExposed = shortListed[0]?.name ?? '';
      expect(shortExposed).toBe('a__call_https___a_co_m_k_S1E2C3');
      const shortResult = await shortHarness.gateway.callTool(
        SESSION,
        shortExposed,
        {},
      );
      const shortText =
        (shortResult.content as Array<{ text?: string }>)[0]?.text ?? '';

      expect(shortResult.isError).toBe(true);
      expect(shortText).not.toContain(shortUrl);
      expect(shortText).not.toContain('S1E2C3');
      expect(shortText).not.toContain(shortExposed);
      expect(shortText).toContain(
        'declared an output schema for call_<server> but returned no structuredContent',
      );
      expect(shortText).toContain('Ptah keeps output-schema validation');
      expect(shortHarness.gateway.status(SESSION)[0]?.status).toBe('connected');

      const stdioTool = 'call_stdio-secret';
      const stdioError = Object.assign(
        new Error(
          `MCP error -32600: Tool ${stdioTool} has an output schema but did not return structured content`,
        ),
        { name: 'McpError', code: -32600 },
      );
      const host = fakeStdioHost({
        local: {
          listTools: async () => [tool(stdioTool)],
          callTool: () => Promise.reject(stdioError),
        },
      });
      const stdioHarness = harness(
        [stdioEndpoint('local')],
        {},
        { stdioHost: host },
      );
      const stdioListed = await stdioHarness.gateway.listTools(SESSION);
      const stdioExposed = stdioListed[0]?.name ?? '';
      const stdioResult = await stdioHarness.gateway.callTool(
        SESSION,
        stdioExposed,
        {},
      );
      const stdioText =
        (stdioResult.content as Array<{ text?: string }>)[0]?.text ?? '';

      expect(stdioResult.isError).toBe(true);
      expect(stdioText).not.toContain('stdio-secret');
      expect(stdioText).not.toContain('stdio_secret');
      expect(stdioText).not.toContain(stdioExposed);
      expect(stdioText).toContain(
        'declared an output schema for call_<redacted> but returned no structuredContent',
      );
      expect(stdioText).toContain('Ptah keeps output-schema validation');
      expect(stdioHarness.gateway.status(SESSION)[0]?.status).toBe('connected');

      const bearerTool = `call_Bearer ${BEARER}`;
      const bearerError = Object.assign(
        new Error(
          `MCP error -32600: Tool ${bearerTool} has an output schema but did not return structured content`,
        ),
        { name: 'McpError', code: -32600 },
      );
      const bearerHarness = harness([endpoint('a')], {
        a: {
          listTools: async () => [tool(bearerTool)],
          callTool: () => Promise.reject(bearerError),
        },
      });
      const bearerListed = await bearerHarness.gateway.listTools(SESSION);
      const bearerExposed = bearerListed[0]?.name ?? '';
      const bearerResult = await bearerHarness.gateway.callTool(
        SESSION,
        bearerExposed,
        {},
      );
      const bearerText =
        (bearerResult.content as Array<{ text?: string }>)[0]?.text ?? '';

      expect(bearerResult.isError).toBe(true);
      expect(bearerText).not.toContain(BEARER);
      expect(bearerText).not.toContain('bearer_secret_token');
      expect(bearerText).not.toContain(bearerExposed);
      expect(bearerText).toContain(
        'declared an output schema for call_Bearer <redacted> but returned no structuredContent',
      );

      for (const [toolName, expectedRedacted] of [
        ['call_Bearer "S1E2C3"', 'call_Bearer <redacted>'],
        ['call_Authorization: Bearer S1E2C3', 'call_Authorization: <redacted>'],
        [
          'call_Authorization: Bearer "S1E2C3"',
          'call_Authorization: <redacted>',
        ],
      ] as const) {
        const quotedError = Object.assign(
          new Error(
            `MCP error -32600: Tool ${toolName} has an output schema but did not return structured content`,
          ),
          { name: 'McpError', code: -32600 },
        );
        const quotedHarness = harness([endpoint('srv')], {
          srv: {
            listTools: async () => [tool(toolName)],
            callTool: () => Promise.reject(quotedError),
          },
        });
        const quotedListed = await quotedHarness.gateway.listTools(SESSION);
        const quotedExposed = quotedListed[0]?.name ?? '';
        const quotedResult = await quotedHarness.gateway.callTool(
          SESSION,
          quotedExposed,
          {},
        );
        const quotedText =
          (quotedResult.content as Array<{ text?: string }>)[0]?.text ?? '';

        expect(quotedResult.isError).toBe(true);
        expect(quotedText).not.toContain('S1E2C3');
        expect(quotedText).not.toContain('s1e2c3');
        expect(quotedText).not.toContain(quotedExposed);
        expect(quotedText).toContain(
          `Tool call failed: srv declared an output schema for ${expectedRedacted} but returned no structuredContent.`,
        );
        expect(quotedText).toContain(
          'The connector must return structuredContent that matches its schema (or drop the output schema).',
        );
        expect(quotedText).toContain(
          'Update or report the srv connector; Ptah keeps output-schema validation.',
        );
      }
    });

    it('suppresses sensitive aliases directly and after a server rename on output-schema mismatch', async () => {
      const url = 'https://zernio.example.com/mcp';
      const sdkError = Object.assign(
        new Error(
          'MCP error -32600: Tool search has an output schema but did not return structured content',
        ),
        { name: 'McpError', code: -32600 },
      );
      const h = harness(
        [
          endpoint('Bearer abc123', {
            url,
            key: url,
            baseAlias: 'Bearer abc123',
          }),
        ],
        {
          zernio: {
            listTools: async () => [tool('search')],
            callTool: () => Promise.reject(sdkError),
          },
        },
      );

      const listed = await h.gateway.listTools(SESSION);
      const exposed = listed[0]?.name ?? '';
      expect(exposed).toBe('bearer_abc123__search');

      const direct = await h.gateway.callTool(SESSION, exposed, {});
      const directText =
        (direct.content as Array<{ text?: string }>)[0]?.text ?? '';
      expect(direct.isError).toBe(true);
      expect(directText).not.toContain(exposed);
      expect(directText).not.toContain('bearer_abc123');
      expect(directText).not.toContain('abc123');
      expect(directText).toContain(
        'Tool call failed: Bearer <redacted> declared an output schema for search but returned no structuredContent.',
      );
      expect(directText).toContain(
        'The connector must return structuredContent that matches its schema (or drop the output schema).',
      );
      expect(directText).toContain('Ptah keeps output-schema validation.');

      // Renaming the server and calling refresh() retains the cached route;
      // the route's build-time safety flag must still suppress the old alias.
      h.setEndpoints([endpoint('safe', { url, key: url, baseAlias: 'safe' })]);
      await h.gateway.refresh();

      const renamed = await h.gateway.callTool(SESSION, exposed, {});
      const renamedText =
        (renamed.content as Array<{ text?: string }>)[0]?.text ?? '';
      expect(renamed.isError).toBe(true);
      expect(renamedText).not.toContain(exposed);
      expect(renamedText).not.toContain('bearer_abc123');
      expect(renamedText).not.toContain('abc123');
      expect(renamedText).toContain(
        'Tool call failed: safe declared an output schema for search but returned no structuredContent.',
      );
      expect(renamedText).toContain(
        'The connector must return structuredContent that matches its schema (or drop the output schema).',
      );
      expect(renamedText).toContain(
        'Update or report the safe connector; Ptah keeps output-schema validation.',
      );
      expect(h.gateway.status(SESSION)[0]?.status).toBe('connected');
    });

    it('caps a very long upstream tool name on an output-schema mismatch', async () => {
      const longTool = `accounts_${'x'.repeat(1000)}`;
      const sdkError = Object.assign(
        new Error(
          `MCP error -32600: Tool ${longTool} has an output schema but did not return structured content`,
        ),
        { name: 'McpError', code: -32600 },
      );
      const h = harness([endpoint('zernio')], {
        zernio: {
          listTools: async () => [tool(longTool)],
          callTool: () => Promise.reject(sdkError),
        },
      });
      const listed = await h.gateway.listTools(SESSION);
      const exposed = listed[0]?.name ?? '';

      const result = await h.gateway.callTool(SESSION, exposed, {});
      const text = (result.content as Array<{ text?: string }>)[0]?.text ?? '';

      expect(result.isError).toBe(true);
      expect(text.length).toBe(MAX_ERROR_TEXT + 3);
      expect(text.endsWith('...')).toBe(true);
      expect(text).toContain(exposed);
      expect(h.gateway.status(SESSION)[0]?.status).toBe('connected');
    });

    it.each([
      ['generic invalid request', -32600, 'MCP error -32600: Invalid Request'],
      [
        'same code for another tool',
        -32600,
        'MCP error -32600: Tool other_tool has an output schema but did not return structured content',
      ],
      [
        'same code with quoted mismatch message',
        -32600,
        'MCP error -32600: Upstream said "MCP error -32600: Tool search has an output schema but did not return structured content"',
      ],
      [
        'different code with identical mismatch wording',
        -32602,
        'MCP error -32600: Tool search has an output schema but did not return structured content',
      ],
    ])(
      'reports %s verbatim, without the mismatch guidance',
      async (_label, code, message) => {
        const rpcError = Object.assign(new Error(message), { code });
        const h = harness([endpoint('zernio')], {
          zernio: { callTool: () => Promise.reject(rpcError) },
        });
        await h.gateway.listTools(SESSION);
        const result = await h.gateway.callTool(SESSION, 'zernio__search', {});
        expect(result.content).toEqual([
          { type: 'text', text: `zernio error: ${message}` },
        ]);
      },
    );

    it('gives authorization failure precedence over the mismatch diagnostic', async () => {
      const h = harness([endpoint('zernio')], {
        zernio: {
          callTool: () => {
            h.options.get('zernio')?.onUnauthorized?.();
            return Promise.reject(
              Object.assign(
                new Error(
                  'MCP error -32600: Tool search has an output schema but did not return structured content',
                ),
                { name: 'McpError', code: -32600 },
              ),
            );
          },
        },
      });
      await h.gateway.listTools(SESSION);
      const result = await h.gateway.callTool(SESSION, 'zernio__search', {});
      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: 'zernio error: authorization failed; reconnect in Settings > Connectors',
          },
        ],
        isError: true,
      });
      expect(h.gateway.status(SESSION)[0]?.status).toBe('needs-auth');
    });

    it('redacts and caps fully assembled disabled, back-off, auth and ordinary endpoint errors', async () => {
      const longName = `srv_${'n'.repeat(MAX_ERROR_TEXT)}`;
      const secretUrl = `https://zernio.example.com/mcp?api_key=${SECRET_URL_KEY}`;
      const disabledHarness = harness([
        endpoint(secretUrl, { url: secretUrl, key: secretUrl }),
      ]);
      const disabledListed = await disabledHarness.gateway.listTools(SESSION);
      disabledHarness.setPolicy({ deniedMcpServers: [secretUrl] });
      const disabled = await disabledHarness.gateway.callTool(
        SESSION,
        disabledListed[0]?.name ?? '',
        {},
      );
      expect(disabled).toEqual({
        content: [
          {
            type: 'text',
            text: '<server> is turned off for this workspace.',
          },
        ],
        isError: true,
      });

      const longDisabledHarness = harness([
        endpoint(longName, { url: 'https://zernio.example.com/mcp' }),
      ]);
      const longDisabledListed =
        await longDisabledHarness.gateway.listTools(SESSION);
      longDisabledHarness.setPolicy({ deniedMcpServers: [longName] });
      const longDisabled = await longDisabledHarness.gateway.callTool(
        SESSION,
        longDisabledListed[0]?.name ?? '',
        {},
      );
      const longDisabledText =
        (longDisabled.content as Array<{ text?: string }>)[0]?.text ?? '';
      expect(longDisabledText).toHaveLength(MAX_ERROR_TEXT + 3);
      expect(longDisabledText.endsWith('...')).toBe(true);

      // Short sensitive server names must also be masked in ordinary, back-off,
      // auth and auth back-off errors (not just truncated by the length cap).
      const shortErrorHarness = harness(
        [endpoint(secretUrl, { url: secretUrl, key: secretUrl })],
        { zernio: { callTool: failing('boom') } },
      );
      const shortErrorListed =
        await shortErrorHarness.gateway.listTools(SESSION);
      const shortErrorTool = shortErrorListed[0]?.name ?? '';
      const shortOrdinary = await shortErrorHarness.gateway.callTool(
        SESSION,
        shortErrorTool,
        {},
      );
      expect(shortOrdinary).toEqual({
        content: [{ type: 'text', text: '<server> error: boom' }],
        isError: true,
      });
      expect(JSON.stringify(shortOrdinary)).not.toContain(SECRET_URL_KEY);

      const shortBackoff = await shortErrorHarness.gateway.callTool(
        SESSION,
        shortErrorTool,
        {},
      );
      expect(shortBackoff).toEqual({
        content: [{ type: 'text', text: '<server> error: boom' }],
        isError: true,
      });
      expect(JSON.stringify(shortBackoff)).not.toContain(SECRET_URL_KEY);

      const shortAuthHarness = harness(
        [endpoint(secretUrl, { url: secretUrl, key: secretUrl })],
        {
          zernio: {
            callTool: () => {
              shortAuthHarness.options.get('zernio')?.onUnauthorized?.();
              return Promise.reject(new Error('Unauthorized'));
            },
          },
        },
      );
      const shortAuthListed = await shortAuthHarness.gateway.listTools(SESSION);
      const shortAuthTool = shortAuthListed[0]?.name ?? '';
      const shortAuthResult = await shortAuthHarness.gateway.callTool(
        SESSION,
        shortAuthTool,
        {},
      );
      expect(shortAuthResult).toEqual({
        content: [
          {
            type: 'text',
            text: '<server> error: authorization failed; reconnect in Settings > Connectors',
          },
        ],
        isError: true,
      });
      expect(JSON.stringify(shortAuthResult)).not.toContain(SECRET_URL_KEY);

      const shortAuthBackoff = await shortAuthHarness.gateway.callTool(
        SESSION,
        shortAuthTool,
        {},
      );
      expect(shortAuthBackoff).toEqual({
        content: [
          {
            type: 'text',
            text: '<server> error: authorization required; reconnect in Settings > Connectors',
          },
        ],
        isError: true,
      });
      expect(JSON.stringify(shortAuthBackoff)).not.toContain(SECRET_URL_KEY);

      const errorHarness = harness(
        [endpoint(longName, { url: 'https://zernio.example.com/mcp' })],
        {
          zernio: {
            callTool: failing(`boom_${'e'.repeat(100)}`),
          },
        },
      );
      const errorListed = await errorHarness.gateway.listTools(SESSION);
      const errorTool = errorListed[0]?.name ?? '';
      const ordinary = await errorHarness.gateway.callTool(
        SESSION,
        errorTool,
        {},
      );
      const ordinaryText =
        (ordinary.content as Array<{ text?: string }>)[0]?.text ?? '';
      expect(ordinaryText).toHaveLength(MAX_ERROR_TEXT + 3);
      expect(ordinaryText.endsWith('...')).toBe(true);

      // Subsequent call while in back-off caps the assembled prefix + detail too.
      const backoff = await errorHarness.gateway.callTool(
        SESSION,
        errorTool,
        {},
      );
      const backoffText =
        (backoff.content as Array<{ text?: string }>)[0]?.text ?? '';
      expect(backoffText).toHaveLength(MAX_ERROR_TEXT + 3);
      expect(backoffText.endsWith('...')).toBe(true);

      const authHarness = harness(
        [endpoint(longName, { url: 'https://zernio.example.com/mcp' })],
        {
          zernio: {
            callTool: () => {
              authHarness.options.get('zernio')?.onUnauthorized?.();
              return Promise.reject(new Error('Unauthorized'));
            },
          },
        },
      );
      const authListed = await authHarness.gateway.listTools(SESSION);
      const authTool = authListed[0]?.name ?? '';
      const authResult = await authHarness.gateway.callTool(
        SESSION,
        authTool,
        {},
      );
      const authText =
        (authResult.content as Array<{ text?: string }>)[0]?.text ?? '';
      expect(authText).toHaveLength(MAX_ERROR_TEXT + 3);
      expect(authText.endsWith('...')).toBe(true);

      const authBackoff = await authHarness.gateway.callTool(
        SESSION,
        authTool,
        {},
      );
      const authBackoffText =
        (authBackoff.content as Array<{ text?: string }>)[0]?.text ?? '';
      expect(authBackoffText).toHaveLength(MAX_ERROR_TEXT + 3);
      expect(authBackoffText.endsWith('...')).toBe(true);
    });

    it('forwards resolved upstream isError payloads unchanged as a protocol boundary', async () => {
      const longUpstreamError = `upstream failure: ${'u'.repeat(MAX_ERROR_TEXT + 100)}`;
      const h = harness([endpoint('zernio')], {
        zernio: {
          callTool: async () => ({
            content: [{ type: 'text', text: longUpstreamError }],
            isError: true,
            structuredContent: { reason: 'upstream-validation' },
          }),
        },
      });
      await h.gateway.listTools(SESSION);

      const result = await h.gateway.callTool(SESSION, 'zernio__search', {});

      expect(result).toEqual({
        content: [{ type: 'text', text: longUpstreamError }],
        isError: true,
        structuredContent: { reason: 'upstream-validation' },
      });
      expect(h.gateway.status(SESSION)[0]?.status).toBe('connected');
    });

    it('redacts and bounds raw upstream server and tool names in call logs', async () => {
      const url = `https://zernio.example.com/mcp?api_key=${SECRET_URL_KEY}`;
      const longSecretTool = `call_${url}_${'t'.repeat(MAX_ERROR_TEXT + 50)}`;
      const h = harness([endpoint('srv-Bearer "S1E2C3"', { url, key: url })], {
        zernio: {
          listTools: async () => [tool(longSecretTool)],
          callTool: jest
            .fn()
            .mockResolvedValueOnce({
              content: [{ type: 'text', text: 'upstream error' }],
              isError: true,
            })
            .mockRejectedValueOnce(new Error('boom')),
        },
      });
      const listed = await h.gateway.listTools(SESSION);
      const exposed = listed[0]?.name ?? '';

      await h.gateway.callTool(SESSION, exposed, {});
      await h.gateway.callTool(SESSION, exposed, {});

      const callLogs = h.logs.filter(
        (
          entry,
        ): entry is [
          string,
          { server?: string; tool?: string; status?: string },
        ] =>
          Array.isArray(entry) &&
          (entry[0] === 'MCP gateway tools/call' ||
            entry[0] === 'MCP gateway tools/call failed'),
      );
      expect(callLogs).toHaveLength(2);
      for (const [, context] of callLogs) {
        expect(context.server).toBe('srv-Bearer <redacted>');
        expect(context.server).not.toContain('S1E2C3');
        expect(context.tool).toBeDefined();
        expect(context.tool).not.toContain(SECRET_URL_KEY);
        expect(context.tool).toContain('call_<server>_');
        expect(context.tool?.length).toBe(MAX_ERROR_TEXT + 3);
        expect(context.tool?.endsWith('...')).toBe(true);
      }
      expect(JSON.stringify(h.logs)).not.toContain('S1E2C3');
      expect(JSON.stringify(h.logs)).not.toContain(SECRET_URL_KEY);
    });

    it('redacts duplicate tool names in list logs and keeps one working route', async () => {
      const shortUrl = 'https://a.co/m?k=S1E2C3';
      const shortTool = `call_${shortUrl}`;
      const callTool = jest.fn(async () => ({
        content: [{ type: 'text', text: 'ok' }],
      }));
      const h = harness([endpoint('a', { url: shortUrl, key: shortUrl })], {
        a: {
          listTools: async () => [tool(shortTool), tool(shortTool)],
          callTool,
        },
      });

      const listed = await h.gateway.listTools(SESSION);
      expect(listed.map((t) => t.name)).toEqual([
        'a__call_https___a_co_m_k_S1E2C3',
      ]);

      const result = await h.gateway.callTool(
        SESSION,
        'a__call_https___a_co_m_k_S1E2C3',
        {},
      );
      expect(result.isError).toBeUndefined();
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(callTool).toHaveBeenCalledWith(shortTool, {}, undefined);

      expect(h.logs).toContainEqual([
        'MCP gateway skipped a tool name',
        { server: 'a', tool: 'call_<server>' },
      ]);
      expect(JSON.stringify(h.logs)).not.toContain('S1E2C3');
      expect(JSON.stringify(h.logs)).not.toContain(shortUrl);
    });

    it('refuses a server turned off after the list', async () => {
      const h = harness([endpoint('zernio')]);
      await h.gateway.listTools(SESSION);
      h.setPolicy({ deniedMcpServers: ['zernio'] });
      const result = await h.gateway.callTool(SESSION, 'zernio__search', {});
      expect(result.isError).toBe(true);
      expect(h.clients.get('zernio')?.callTool).not.toHaveBeenCalled();
    });
  });

  describe('onToolsChanged', () => {
    it('fires when an upstream list_changed brings a different list', async () => {
      let tools = [tool('search')];
      const h = harness([endpoint('zernio')], {
        zernio: { listTools: async () => tools },
      });
      const changed = jest.fn();
      h.gateway.onToolsChanged(changed);
      await h.gateway.listTools(SESSION);
      tools = [tool('search'), tool('post')];
      h.options.get('zernio')?.onToolsChanged?.();
      await new Promise((resolve) => setImmediate(resolve));
      expect(changed).toHaveBeenCalledTimes(1);
      h.gateway.dispose();
    });

    it('polls the known roots and fires when a connector is enabled or disabled', async () => {
      jest.useFakeTimers();
      const h = harness([endpoint('zernio'), endpoint('other')]);
      const changed = jest.fn();
      const subscription = h.gateway.onToolsChanged(changed);
      await h.gateway.listTools(SESSION);

      h.setPolicy({ deniedMcpServers: ['other'] });
      await jest.advanceTimersByTimeAsync(GATEWAY_POLL_MS);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(h.clients.get('other')?.close).toHaveBeenCalled();

      subscription.dispose();
      h.setPolicy({ deniedMcpServers: [] });
      await jest.advanceTimersByTimeAsync(GATEWAY_POLL_MS * 2);
      expect(changed).toHaveBeenCalledTimes(1);
      h.gateway.dispose();
    });

    it('retries a needs-auth server on the poll and fires when the new token works', async () => {
      jest.useFakeTimers();
      let authorized = false;
      const h = harness([endpoint('zernio')], {
        zernio: {
          listTools: async () => {
            if (authorized) return [tool('search')];
            h.options.get('zernio')?.onUnauthorized?.();
            throw new Error('Unauthorized');
          },
        },
      });
      const changed = jest.fn();
      h.gateway.onToolsChanged(changed);
      await expect(h.gateway.listTools(SESSION)).resolves.toEqual([]);
      authorized = true;
      await jest.advanceTimersByTimeAsync(GATEWAY_POLL_MS);
      expect(h.gateway.status(SESSION)[0]?.status).toBe('connected');
      expect(changed).toHaveBeenCalled();
      h.gateway.dispose();
    });
  });

  describe('refresh (B23)', () => {
    it('invalidates the sources and fires at once when a toggle changes the set', async () => {
      const h = harness([endpoint('zernio'), endpoint('other')]);
      const changed = jest.fn();
      h.gateway.onToolsChanged(changed);
      await h.gateway.listTools(SESSION);
      h.sources.invalidate.mockClear();

      h.setPolicy({ deniedMcpServers: ['other'] });
      await h.gateway.refresh();

      expect(h.sources.invalidate).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(h.clients.get('other')?.close).toHaveBeenCalled();
      h.gateway.dispose();
    });

    it('fires at once when an install adds a server', async () => {
      const h = harness([endpoint('zernio')]);
      const changed = jest.fn();
      h.gateway.onToolsChanged(changed);
      await h.gateway.listTools(SESSION);

      h.setEndpoints([endpoint('zernio'), endpoint('other')]);
      await h.gateway.refresh();

      expect(changed).toHaveBeenCalledTimes(1);
      h.gateway.dispose();
    });

    it('does not fire when nothing changed', async () => {
      const h = harness([endpoint('zernio')]);
      const changed = jest.fn();
      h.gateway.onToolsChanged(changed);
      await h.gateway.listTools(SESSION);

      await h.gateway.refresh();

      expect(h.sources.invalidate).toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      h.gateway.dispose();
    });

    it('resolves without reading anything once disposed', async () => {
      const h = harness([endpoint('zernio')]);
      await h.gateway.listTools(SESSION);
      h.gateway.dispose();
      h.sources.list.mockClear();

      await expect(h.gateway.refresh()).resolves.toBeUndefined();

      expect(h.sources.list).not.toHaveBeenCalled();
    });
  });

  it('never logs or returns a token, the URL or its key', async () => {
    const url = `https://zernio.example.com/mcp?api_key=${SECRET_URL_KEY}`;
    const quotedBearer = 'QUOTED-BEARER-TOKEN';
    const quotedHeaderBearer = 'QUOTED-HEADER-TOKEN';
    const h = harness(
      [endpoint('zernio', { url, key: url }), endpoint('broken')],
      {
        zernio: {
          callTool: failing(
            `401 at ${url} with Bearer ${BEARER}, Bearer "${quotedBearer}", Authorization: Bearer ${BEARER}; Authorization: Bearer "${quotedHeaderBearer}"`,
          ),
        },
        broken: {
          listTools: failing(
            `cannot reach ${'https://broken.example.com/mcp'}`,
          ),
        },
      },
    );
    await h.gateway.listTools(SESSION);
    const firstResult = await h.gateway.callTool(SESSION, 'zernio__search', {});
    expect(firstResult).toEqual({
      content: [
        {
          type: 'text',
          text: 'zernio error: 401 at <server> with Bearer <redacted>, Bearer <redacted>, Authorization: <redacted>; Authorization: <redacted>',
        },
      ],
      isError: true,
    });
    expect(JSON.stringify(firstResult)).not.toContain(BEARER);
    expect(JSON.stringify(firstResult)).not.toContain(quotedBearer);
    expect(JSON.stringify(firstResult)).not.toContain(quotedHeaderBearer);
    expect(JSON.stringify(firstResult)).not.toContain(SECRET_URL_KEY);
    expect(JSON.stringify(firstResult)).not.toContain('example.com');

    const status = h.gateway.status(SESSION).find((s) => s.key === 'zernio');
    expect(status?.status).toBe('failed');
    expect(status?.detail).toBe(
      '401 at <server> with Bearer <redacted>, Bearer <redacted>, Authorization: <redacted>; Authorization: <redacted>',
    );
    expect(JSON.stringify(status)).not.toContain(BEARER);
    expect(JSON.stringify(status)).not.toContain(quotedBearer);
    expect(JSON.stringify(status)).not.toContain(quotedHeaderBearer);
    expect(JSON.stringify(status)).not.toContain(SECRET_URL_KEY);
    expect(JSON.stringify(status)).not.toContain('example.com');

    const retry = await h.gateway.callTool(SESSION, 'zernio__search', {});
    expect(retry).toEqual({
      content: [
        {
          type: 'text',
          text: 'zernio error: 401 at <server> with Bearer <redacted>, Bearer <redacted>, Authorization: <redacted>; Authorization: <redacted>',
        },
      ],
      isError: true,
    });
    expect(JSON.stringify(retry)).not.toContain(BEARER);
    expect(JSON.stringify(retry)).not.toContain(quotedBearer);
    expect(JSON.stringify(retry)).not.toContain(quotedHeaderBearer);
    expect(JSON.stringify(retry)).not.toContain(SECRET_URL_KEY);
    expect(JSON.stringify(retry)).not.toContain('example.com');

    expect(h.logs.length).toBeGreaterThan(0);
    const logged = JSON.stringify(h.logs);
    expect(logged).not.toContain(BEARER);
    expect(logged).not.toContain(quotedBearer);
    expect(logged).not.toContain(quotedHeaderBearer);
    expect(logged).not.toContain(SECRET_URL_KEY);
    expect(logged).not.toContain('example.com');
  });

  it('redacts transport and close error names that contain a secret URL or bearer token', async () => {
    const url = `https://zernio.example.com/mcp?api_key=${SECRET_URL_KEY}`;
    const h = harness([endpoint('zernio', { url, key: url })], {
      zernio: {
        close: () =>
          Promise.reject(
            Object.assign(new Error('close failed'), {
              name: `CloseError:${url}:Bearer ${BEARER}`,
            }),
          ),
      },
    });
    await h.gateway.listTools(SESSION);
    h.options.get('zernio')?.onTransportError?.(
      Object.assign(new Error('dropped'), {
        name: `TransportError:${url}:Bearer ${BEARER}`,
      }),
    );
    h.setEndpoints([]);
    await h.gateway.refresh();
    await settle();

    expect(h.logs).toContainEqual([
      'MCP gateway upstream transport error',
      { server: 'zernio', error: 'TransportError:<server>:Bearer <redacted>' },
    ]);
    expect(h.logs).toContainEqual([
      'MCP gateway could not close an upstream',
      { server: 'zernio', error: 'CloseError:<server>:Bearer <redacted>' },
    ]);
    const logged = JSON.stringify(h.logs);
    expect(logged).not.toContain(SECRET_URL_KEY);
    expect(logged).not.toContain(BEARER);
    expect(logged).not.toContain('example.com');
  });

  describe('stdio servers (C10)', () => {
    it('serves a stdio endpoint through the stdio host, never the HTTP factory', async () => {
      const host = fakeStdioHost();
      const h = harness([stdioEndpoint('local')], {}, { stdioHost: host });
      const names = (await h.gateway.listTools(SESSION)).map((t) => t.name);

      expect(names).toEqual(['local__search']);
      expect(h.factory).not.toHaveBeenCalled();
      expect(host.createClient).toHaveBeenCalledTimes(1);
      const [opts] = host.createClient.mock.calls[0];
      expect(opts.serverName).toBe('local');
      expect(opts.spec).toMatchObject({
        command: 'node',
        args: ['server.js'],
        cwd: ROOT,
      });

      const result = await h.gateway.callTool(SESSION, 'local__search', {});
      expect(result.isError).toBeUndefined();
      expect(host.clients.get('local')?.callTool).toHaveBeenCalledWith(
        'search',
        {},
        undefined,
      );
    });

    it('never refreshes a connected stdio list by age, unlike a remote one', async () => {
      let now = 1_000;
      const host = fakeStdioHost();
      const h = harness(
        [stdioEndpoint('local'), endpoint('zernio')],
        {},
        { stdioHost: host, now: () => now },
      );
      await h.gateway.listTools(SESSION);
      now += GATEWAY_LIST_REFRESH_MS + 1;
      await h.gateway.listTools(SESSION);
      await settle();

      expect(host.clients.get('local')?.listTools).toHaveBeenCalledTimes(1);
      expect(h.clients.get('zernio')?.listTools).toHaveBeenCalledTimes(2);
    });

    it('re-lists a stdio server when it reports a change', async () => {
      const host = fakeStdioHost();
      const h = harness([stdioEndpoint('local')], {}, { stdioHost: host });
      await h.gateway.listTools(SESSION);
      host.options.get('local')?.onToolsChanged?.();
      await settle();
      expect(host.clients.get('local')?.listTools).toHaveBeenCalledTimes(2);
    });

    it('reports a stdio server that used up its restarts as failed', async () => {
      const host = fakeStdioHost({
        local: { listTools: failing(STDIO_RESTART_LIMIT_DETAIL) },
      });
      const h = harness(
        [stdioEndpoint('local'), endpoint('zernio')],
        {},
        { stdioHost: host },
      );
      const names = (await h.gateway.listTools(SESSION)).map((t) => t.name);

      expect(names).toEqual(['zernio__search']);
      expect(h.gateway.status(SESSION)).toEqual(
        expect.arrayContaining([
          {
            key: 'local',
            display: 'local',
            status: 'failed',
            detail: STDIO_RESTART_LIMIT_DETAIL,
          },
        ]),
      );
      expect(JSON.stringify(h.logs)).not.toContain('stdio-secret');
    });

    it('closes a stdio client its source no longer serves', async () => {
      const host = fakeStdioHost();
      const h = harness([stdioEndpoint('local')], {}, { stdioHost: host });
      await h.gateway.listTools(SESSION);
      h.setEndpoints([]);
      await h.gateway.listTools(SESSION);
      expect(host.clients.get('local')?.close).toHaveBeenCalled();
    });

    it('stops the stdio host on dispose', async () => {
      const host = fakeStdioHost();
      const h = harness([stdioEndpoint('local')], {}, { stdioHost: host });
      await h.gateway.listTools(SESSION);
      h.gateway.dispose();
      expect(host.clients.get('local')?.close).toHaveBeenCalled();
      expect(host.dispose).toHaveBeenCalledTimes(1);
    });
  });

  describe('stdio lifecycle (P2 review S1, S2, S3)', () => {
    function timeoutError(): Error {
      const error = new Error('The operation was aborted due to timeout');
      error.name = 'TimeoutError';
      return error;
    }

    it('keeps a stdio process whose list timed out, but backs off (S1)', async () => {
      const host = fakeStdioHost({
        local: { listTools: () => Promise.reject(timeoutError()) },
      });
      const h = harness([stdioEndpoint('local')], {}, { stdioHost: host });
      await h.gateway.listTools(SESSION);

      expect(h.gateway.status(SESSION)).toEqual([
        expect.objectContaining({ key: 'local', status: 'failed' }),
      ]);
      expect(host.clients.get('local')?.close).not.toHaveBeenCalled();
    });

    it('keeps a stdio process whose list was refused with a JSON-RPC error (S1)', async () => {
      const refused = Object.assign(new Error('Request timed out'), {
        code: -32001,
      });
      const host = fakeStdioHost({
        local: { listTools: () => Promise.reject(refused) },
      });
      const h = harness([stdioEndpoint('local')], {}, { stdioHost: host });
      await h.gateway.listTools(SESSION);
      expect(host.clients.get('local')?.close).not.toHaveBeenCalled();
    });

    it('still drops a stdio process whose connection failed (S1)', async () => {
      const host = fakeStdioHost({
        local: { listTools: failing('Connection closed') },
      });
      const h = harness([stdioEndpoint('local')], {}, { stdioHost: host });
      await h.gateway.listTools(SESSION);
      expect(host.clients.get('local')?.close).toHaveBeenCalled();
    });

    it('pre-warms remote servers only; stdio waits for its root (S2)', async () => {
      jest.useFakeTimers();
      const host = fakeStdioHost();
      const h = harness(
        [stdioEndpoint('local'), endpoint('zernio')],
        {},
        { stdioHost: host, prewarmRoots: () => [ROOT] },
      );
      const subscription = h.gateway.onToolsChanged(jest.fn());
      await jest.advanceTimersByTimeAsync(0);

      expect(h.clients.get('zernio')?.listTools).toHaveBeenCalledTimes(1);
      expect(host.clients.get('local')?.listTools).not.toHaveBeenCalled();

      const names = (await h.gateway.listTools(SESSION)).map((t) => t.name);
      expect(names).toEqual(['local__search', 'zernio__search']);
      expect(host.clients.get('local')?.listTools).toHaveBeenCalledTimes(1);
      subscription.dispose();
      await h.gateway.dispose();
    });

    it('the poll stops reloading a stdio server once its root is idle (S2)', async () => {
      jest.useFakeTimers();
      const host = fakeStdioHost({
        local: { listTools: failing('Connection closed') },
      });
      const h = harness(
        [stdioEndpoint('local'), endpoint('zernio')],
        { zernio: { listTools: failing('fetch failed') } },
        { stdioHost: host },
      );
      const subscription = h.gateway.onToolsChanged(jest.fn());
      await h.gateway.listTools(SESSION);
      const stdioList = host.clients.get('local')?.listTools;
      expect(stdioList).toHaveBeenCalledTimes(1);

      // While the root is in use, the poll retries it after its back-off.
      await jest.advanceTimersByTimeAsync(GATEWAY_POLL_MS);
      expect(stdioList?.mock.calls.length).toBeGreaterThan(1);

      await jest.advanceTimersByTimeAsync(STDIO_IDLE_MS);
      const stdioCalls = stdioList?.mock.calls.length ?? 0;
      const remoteCalls =
        h.clients.get('zernio')?.listTools.mock.calls.length ?? 0;
      await jest.advanceTimersByTimeAsync(GATEWAY_POLL_MS * 4);

      // Idle root: no new stdio process; a remote server is still retried.
      expect(stdioList?.mock.calls.length).toBe(stdioCalls);
      expect(
        h.clients.get('zernio')?.listTools.mock.calls.length,
      ).toBeGreaterThan(remoteCalls);

      // The next list is root activity again.
      await h.gateway.listTools(SESSION);
      await jest.advanceTimersByTimeAsync(GATEWAY_POLL_MS * 2);
      expect(stdioList?.mock.calls.length).toBeGreaterThan(stdioCalls);
      subscription.dispose();
      await h.gateway.dispose();
    });

    it('redacts a stdio command, its arguments and env values from status', async () => {
      const host = fakeStdioHost({
        local: {
          listTools: failing('spawn node server.js stdio-secret ENOENT'),
        },
      });
      const h = harness([stdioEndpoint('local')], {}, { stdioHost: host });
      await h.gateway.listTools(SESSION);
      const [status] = h.gateway.status(SESSION);
      expect(status.detail).toBe(
        'spawn <redacted> <redacted> <redacted> ENOENT',
      );
    });

    it('dispose settles only after the stdio host stopped (S3)', async () => {
      const host = fakeStdioHost();
      let stopped: () => void = () => undefined;
      host.dispose.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            stopped = resolve;
          }),
      );
      const h = harness([stdioEndpoint('local')], {}, { stdioHost: host });
      await h.gateway.listTools(SESSION);

      let settled = false;
      const disposing = h.gateway.dispose().then(() => {
        settled = true;
      });
      // The process kills started synchronously.
      expect(host.clients.get('local')?.close).toHaveBeenCalled();
      await settle();
      expect(settled).toBe(false);
      stopped();
      await disposing;
      expect(settled).toBe(true);
    });

    it('dispose never rejects when the stdio host fails to stop (S3)', async () => {
      const host = fakeStdioHost();
      host.dispose.mockRejectedValue(new Error('host gone'));
      const h = harness([stdioEndpoint('local')], {}, { stdioHost: host });
      await h.gateway.listTools(SESSION);
      await expect(h.gateway.dispose()).resolves.toBeUndefined();
      expect(h.logs).toContainEqual([
        'MCP gateway could not stop its stdio servers',
        { error: 'Error' },
      ]);
    });
  });

  describe('read ordering (S5)', () => {
    function heldList(h: Harness): (set: GatewayServerSet) => void {
      let release: (set: GatewayServerSet) => void = () => undefined;
      h.sources.list.mockImplementationOnce(
        () =>
          new Promise<GatewayServerSet>((resolve) => {
            release = resolve;
          }),
      );
      return (set) => release(set);
    }

    it('a read that started before an install never replaces the newer view', async () => {
      const h = harness([endpoint('zernio')]);
      await h.gateway.listTools(SESSION);

      // The poll-like read sees the sources before the install...
      const releaseOld = heldList(h);
      const olderRead = h.gateway.refresh();
      await settle();

      // ...the install lands, and its refresh reads the new set first.
      h.setEndpoints([endpoint('zernio'), endpoint('added')]);
      await h.gateway.refresh();
      releaseOld({ endpoints: [endpoint('zernio')] });
      await olderRead;

      const names = (await h.gateway.listTools(SESSION)).map((t) => t.name);
      expect(names).toEqual(['zernio__search', 'added__search']);
      expect(h.clients.get('added')?.close).not.toHaveBeenCalled();
      expect(h.gateway.status(SESSION).map((s) => s.key)).toEqual([
        'zernio',
        'added',
      ]);
    });

    /**
     * A root has no view until its FIRST read writes one, so a refresh that
     * iterated the known roots alone would start no newer read for it. The
     * in-flight read would then write the set it resolved BEFORE the user's
     * decision — a denied stdio command (#1506) would serve and spawn until
     * the next read of that root.
     */
    it('a refresh during a root FIRST read discards that read', async () => {
      const h = harness([endpoint('zernio'), endpoint('blocked')]);
      const releaseFirst = heldList(h);
      const firstList = h.gateway.listTools(SESSION);
      await settle();

      // The user blocks "blocked": the sources stop serving it and the host
      // calls refresh() while the first read is still in flight.
      h.setEndpoints([endpoint('zernio')]);
      await h.gateway.refresh();
      releaseFirst({ endpoints: [endpoint('zernio'), endpoint('blocked')] });

      expect((await firstList).map((t) => t.name)).toEqual(['zernio__search']);
      expect(h.gateway.status(SESSION).map((s) => s.key)).toEqual(['zernio']);
      // Never upserted, so nothing could start it.
      expect(h.clients.has('blocked')).toBe(false);
    });

    it('an overtaken read answers with the newer view', async () => {
      const h = harness([endpoint('zernio')]);
      await h.gateway.listTools(SESSION);
      const releaseOld = heldList(h);
      const older = h.gateway.listTools(SESSION);
      await settle();
      h.setEndpoints([endpoint('zernio'), endpoint('added')]);
      const newer = h.gateway.listTools(SESSION);
      await settle();
      releaseOld({ endpoints: [endpoint('zernio')] });

      expect((await older).map((t) => t.name)).toEqual([
        'zernio__search',
        'added__search',
      ]);
      expect((await newer).map((t) => t.name)).toEqual([
        'zernio__search',
        'added__search',
      ]);
    });
  });

  it('closes every upstream and serves nothing after dispose', async () => {
    const h = harness([endpoint('zernio')]);
    await h.gateway.listTools(SESSION);
    h.gateway.dispose();
    expect(h.clients.get('zernio')?.close).toHaveBeenCalled();
    await expect(h.gateway.listTools(SESSION)).resolves.toEqual([]);
  });
});
