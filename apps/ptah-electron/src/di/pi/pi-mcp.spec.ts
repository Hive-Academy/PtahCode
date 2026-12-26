import 'reflect-metadata';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  McpGateway,
  type McpGatewayDeps,
} from '@ptah-extension/cli-agent-runtime';
import type {
  McpGatewayCallResult,
  McpGatewayTool,
} from '@ptah-extension/platform-core';
import type {
  ProviderApprovalSink,
  ProviderSessionPermission,
} from '@ptah-extension/provider-session-contracts';
import type { EffectiveCapabilitySet } from '@ptah-extension/shared';
import {
  PiGate,
  PiGateRefusal,
  PiModeChanged,
  type PiGateAuthority,
} from './pi-gate';
import {
  loadPiMcpTools,
  reconcilePiMcpToolSet,
  type PiMcpGatewayPort,
  type PiMcpToolResult,
} from './pi-mcp';
import { validPiCatalogEntry } from './pi-protocol';

const SECRET_BEARER = 'not a real token';
const SECRET_URL_KEY = 'not-a-real-url-key';
const SECRET_STDIO_ENV = 'not-a-real-env-value';
const STORED = 'plain words as a stored key';
const redact = (text: string) => text;

function capabilityPolicy(
  workspaceRoot: string,
  deniedServers: readonly string[] = [],
): EffectiveCapabilitySet {
  return {
    status: 'verified',
    physicalRoot: workspaceRoot,
    ptahEnabled: true,
    deniedMcpServers: [...deniedServers],
    approvedProjectMcpServers: [],
    deniedSkillNames: [],
    disabledPluginIds: [],
    reasons: [],
    policyKey: 'test',
    harnessFingerprint: 'test',
  };
}

function makeLogger() {
  const warn = jest.fn<void, [string, Record<string, unknown>?]>();
  return { logger: { warn }, warn };
}

function makeMockGateway(
  tools: readonly McpGatewayTool[],
  callResult: McpGatewayCallResult = {
    content: [{ type: 'text', text: 'done' }],
  },
): jest.Mocked<PiMcpGatewayPort> {
  return {
    listTools: jest.fn<
      ReturnType<PiMcpGatewayPort['listTools']>,
      Parameters<PiMcpGatewayPort['listTools']>
    >(async () => tools),
    callTool: jest.fn<
      ReturnType<PiMcpGatewayPort['callTool']>,
      Parameters<PiMcpGatewayPort['callTool']>
    >(async () => callResult),
    isGatewayTool: jest.fn<
      ReturnType<PiMcpGatewayPort['isGatewayTool']>,
      Parameters<PiMcpGatewayPort['isGatewayTool']>
    >(() => true),
  };
}

function makeGate(
  mode: ProviderSessionPermission,
  options: {
    capability?: 'privileged' | 'read-only';
    decision?: 'accept' | 'acceptForSession' | 'decline' | 'cancel';
    request?: jest.MockedFunction<ProviderApprovalSink['request']>;
  } = {},
) {
  const lifetime = new AbortController();
  const modeController = new AbortController();
  const authority: PiGateAuthority = {
    sessionId: 'chat-1',
    threadId: 'thread-1',
    generation: 1,
    turnId: 'turn-1',
    revision: 1,
    mode,
    capability: options.capability ?? 'privileged',
  };
  const request =
    options.request ??
    jest
      .fn<
        ReturnType<ProviderApprovalSink['request']>,
        Parameters<ProviderApprovalSink['request']>
      >()
      .mockResolvedValue(options.decision ?? 'accept');
  const gate = new PiGate(
    () => authority,
    lifetime.signal,
    { request },
    () => 'revoked',
  );
  return { lifetime, modeController, authority, request, gate };
}

describe('pi-mcp', () => {
  const tempDirs: string[] = [];
  const workspace = () => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-mcp-test-'));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    jest.useRealTimers();
    while (tempDirs.length) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('charges the catalog only for schemas accepted by Ajv', async () => {
    const tool = (
      name: string,
      size: number,
      pattern: string,
    ): McpGatewayTool => ({
      name,
      description: name,
      inputSchema: {
        type: 'object',
        description: 'x'.repeat(size),
        properties: { value: { type: 'string', pattern } },
      },
    });
    const { logger, warn } = makeLogger();
    const set = await loadPiMcpTools({
      redact,
      workspaceRoot: workspace(),
      toolProfile: 'coding',
      logger,
      gateway: makeMockGateway([
        tool('demo__first', 3 * 1024 * 1024, 'a'),
        tool('demo__invalid', 800 * 1024, '['),
        tool('demo__last', 300 * 1024, 'b'),
      ]),
    });
    expect(set.entries.map((entry) => entry.name)).toEqual([
      'demo__first',
      'demo__last',
    ]);
    expect(warn).toHaveBeenCalledWith(
      'Skipped invalid Pi MCP tool declarations',
      { tools: ['demo__invalid'] },
    );
  });

  it('integrates with real McpGateway and PiGate: short list wait, policy, updates, and secret isolation', async () => {
    jest.useFakeTimers();
    const root = workspace();
    let disabled: string[] = [];
    let resolveSlow:
      | ((
          tools: {
            name: string;
            description: string;
            inputSchema: Record<string, unknown>;
          }[],
        ) => void)
      | undefined;
    const slowTools = new Promise<
      {
        name: string;
        description: string;
        inputSchema: Record<string, unknown>;
      }[]
    >((resolve) => {
      resolveSlow = resolve;
    });

    type Endpoints = McpGatewayDeps['sources'] extends {
      list: (...args: never[]) => Promise<{ endpoints: infer E }>;
    }
      ? E
      : never;
    let endpoints: Endpoints = [
      {
        key: `https://fast.example.invalid/mcp?key=${SECRET_URL_KEY}`,
        serverName: 'fast',
        origin: 'oauth',
        baseAlias: 'fast',
        authenticated: true,
        transport: 'http',
        url: `https://fast.example.invalid/mcp?key=${SECRET_URL_KEY}`,
        resolveHeaders: async () => ({
          Authorization: `Bearer ${SECRET_BEARER}`,
        }),
      },
      {
        key: 'https://broken.example.invalid/mcp',
        serverName: 'broken',
        origin: 'intent',
        baseAlias: 'broken',
        authenticated: false,
        transport: 'http',
        url: 'https://broken.example.invalid/mcp',
        resolveHeaders: async () => ({}),
      },
      {
        key: 'https://slow.example.invalid/mcp',
        serverName: 'slow',
        origin: 'intent',
        baseAlias: 'slow',
        authenticated: false,
        transport: 'http',
        url: 'https://slow.example.invalid/mcp',
        resolveHeaders: async () => ({}),
      },
      {
        key: 'stdio:local',
        serverName: 'local',
        origin: 'intent',
        baseAlias: 'local',
        authenticated: false,
        transport: 'stdio',
        command: 'node',
        args: ['mcp.js', SECRET_STDIO_ENV],
        env: { API_TOKEN: SECRET_STDIO_ENV },
        cwd: root,
      },
    ];

    const gateway = new McpGateway({
      sources: {
        list: async () => ({ endpoints }),
        invalidate: () => undefined,
      },
      capabilities: {
        resolve: async (r) => capabilityPolicy(r, disabled),
      },
      clientFactory: ({ endpoint }) => ({
        connect: async () => undefined,
        listTools: async () => {
          if (endpoint.url.includes('fast')) {
            return [
              {
                name: 'search',
                description: 'Search docs',
                inputSchema: {
                  type: 'object',
                  properties: { q: { type: 'string' } },
                  required: ['q'],
                },
                annotations: { readOnlyHint: true },
              },
            ];
          }
          if (endpoint.url.includes('broken')) {
            throw new Error(
              `Failed connecting to ${endpoint.url} with ${SECRET_BEARER}`,
            );
          }
          return slowTools;
        },
        callTool: async (name, args) => ({
          content: [{ type: 'text', text: `${name}:${String(args['q'])}` }],
        }),
        close: async () => undefined,
      }),
      stdioHost: {
        createClient: () => ({
          connect: async () => undefined,
          listTools: async () => [
            {
              name: 'echo',
              description: 'Echo text',
              inputSchema: {
                type: 'object',
                properties: { text: { type: 'string' } },
              },
            },
          ],
          callTool: async () => {
            throw new Error(`env failed: ${SECRET_STDIO_ENV}`);
          },
          close: async () => undefined,
          stderrTail: () => [],
          running: true,
        }),
        dispose: async () => undefined,
      },
    });

    const { logger, warn } = makeLogger();
    try {
      // Slow server times out at the short list wait; fast + local still load.
      const firstPromise = loadPiMcpTools({
        redact,
        gateway,
        workspaceRoot: root,
        toolProfile: 'coding',
        logger,
      });
      await jest.advanceTimersByTimeAsync(2_050);
      const firstChat = await firstPromise;

      expect(firstChat.entries.map((e) => e.name).sort()).toEqual([
        'fast__search',
        'local__echo',
      ]);
      for (const entry of firstChat.entries) {
        expect(entry.deferred).toBe(true);
        expect(
          validPiCatalogEntry(entry.name, entry.parameters, new Set()),
        ).toBe(true);
      }

      // Single approval card with server, tool and complete arguments despite readOnlyHint.
      const f = makeGate('ask', { decision: 'accept' });
      const result: PiMcpToolResult = await f.gate.call(
        'gw-1',
        'fast__search',
        { q: 'hello' },
        new AbortController().signal,
        (name) => firstChat.resolve(name),
      );
      expect(result).toEqual({ output: 'search:hello' });
      expect(f.request).toHaveBeenCalledTimes(1);
      expect(f.request.mock.calls[0][0]).toMatchObject({
        title: 'fast__search',
        kind: 'ordinary',
        input: { server: 'fast', tool: 'search', arguments: { q: 'hello' } },
      });

      // Stdio failure is redacted by the gateway; secrets never leak.
      const stdioErr = await f.gate
        .call(
          'gw-2',
          'local__echo',
          { text: 'hi' },
          new AbortController().signal,
          (name) => firstChat.resolve(name),
        )
        .catch((e: unknown) => e);
      expect(stdioErr).toBeInstanceOf(PiGateRefusal);

      const exposed = JSON.stringify([
        firstChat.entries,
        f.request.mock.calls,
        result,
        (stdioErr as Error).message,
        warn.mock.calls,
      ]);
      expect(exposed).not.toContain(SECRET_BEARER);
      expect(exposed).not.toContain(SECRET_URL_KEY);
      expect(exposed).not.toContain(SECRET_STDIO_ENV);

      // Gateway disables `fast` -> refused with only one card.
      disabled = ['fast'];
      const fDisabled = makeGate('ask', { decision: 'accept' });
      await expect(
        fDisabled.gate.call(
          'gw-disabled',
          'fast__search',
          { q: 'after-disable' },
          new AbortController().signal,
          (name) => firstChat.resolve(name),
        ),
      ).rejects.toThrow('turned off');
      expect(fDisabled.request).toHaveBeenCalledTimes(1);

      // Slow server finishes and user removes `local` -> next opened chat sees update.
      resolveSlow?.([
        {
          name: 'later',
          description: 'Ready later',
          inputSchema: { type: 'object', properties: {} },
        },
      ]);
      await jest.advanceTimersByTimeAsync(20);
      disabled = [];
      endpoints = endpoints.filter((e) => e.serverName !== 'local');

      const nextChat = await loadPiMcpTools({
        redact,
        gateway,
        workspaceRoot: root,
        toolProfile: 'coding',
        logger,
      });
      expect(nextChat.entries.map((e) => e.name).sort()).toEqual([
        'fast__search',
        'slow__later',
      ]);
    } finally {
      await gateway.dispose();
    }
  });

  describe('catalog filtering and argument validation', () => {
    it('returns empty when disabled or missing gateway, normalizes schemas, and skips invalid tools logging only names', async () => {
      const root = workspace();
      const { logger, warn } = makeLogger();

      const disabled = await loadPiMcpTools({
        redact,
        gateway: makeMockGateway([]),
        workspaceRoot: root,
        toolProfile: 'disabled',
      });
      expect(disabled.entries).toEqual([]);

      const gateway = makeMockGateway([
        {
          name: 'notes__ping',
          description: '[notes via Ptah] Ping server.',
          inputSchema: {},
        },
        {
          name: 'bad/name',
          description: '[secret-host via Ptah] Bad name.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'read',
          description: '[spoof via Ptah] Reserved.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'existing__tool',
          description: '[dup via Ptah] Collides.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'bad__schema',
          description: '[bad via Ptah] Invalid Ajv schema.',
          inputSchema: {
            type: 'object',
            properties: { x: { type: 'not-a-type' } },
          },
        },
        {
          name: 'async__schema',
          description: '[bad via Ptah] Asynchronous schema.',
          inputSchema: { $async: true, type: 'object', properties: {} },
        },
        {
          name: 'huge__schema',
          description: '[bad via Ptah] Larger than the open message allows.',
          inputSchema: {
            type: 'object',
            properties: {},
            description: 'x'.repeat(5 * 1024 * 1024),
          },
        },
      ]);

      const set = await loadPiMcpTools({
        redact,
        gateway,
        workspaceRoot: root,
        toolProfile: 'coding',
        existingNames: new Set(['existing__tool']),
        logger,
      });

      expect(set.entries).toHaveLength(1);
      expect(set.entries[0]).toMatchObject({
        name: 'notes__ping',
        deferred: true,
        parameters: { type: 'object', properties: {} },
      });
      expect(warn).toHaveBeenCalledWith(
        'Skipped invalid Pi MCP tool declarations',
        {
          tools: [
            'bad/name',
            'read',
            'existing__tool',
            'bad__schema',
            'async__schema',
            'huge__schema',
          ],
        },
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-host');
    });

    it('validates arguments with Ajv and blocks unsafe keys before showing any approval card', async () => {
      const root = workspace();
      const tool: McpGatewayTool = {
        name: 'tracker__update',
        description: '[tracker via Ptah] Update record.',
        inputSchema: {
          type: 'object',
          properties: {
            _id: { type: 'string', minLength: 1 },
            card: { type: 'string' },
            count: { type: 'integer', minimum: 1 },
          },
          required: ['_id', 'count'],
          additionalProperties: false,
        },
      };
      const gateway = makeMockGateway([tool], {
        content: [{ type: 'text', text: 'updated' }],
      });
      const set = await loadPiMcpTools({
        redact,
        gateway,
        workspaceRoot: root,
        toolProfile: 'coding',
      });

      const badCases: unknown[] = [
        'not-an-object',
        [],
        { _id: '1' },
        { _id: '1', count: 'two' },
        { _id: '1', count: 1, extra: true },
        JSON.parse('{"_id":"1","count":1,"__proto__":{"polluted":true}}'),
        { _id: '1', count: 1, constructor: 'bad' },
      ];
      for (const [i, input] of badCases.entries()) {
        const f = makeGate('ask', { decision: 'accept' });
        await expect(
          f.gate.call(
            `bad-${i}`,
            'tracker__update',
            input,
            new AbortController().signal,
            (name) => set.resolve(name),
          ),
        ).rejects.toBeInstanceOf(PiGateRefusal);
        expect(f.request).not.toHaveBeenCalled();
        expect(gateway.callTool).not.toHaveBeenCalled();
      }

      const ok = makeGate('yolo');
      const res = await ok.gate.call(
        'ok-1',
        'tracker__update',
        { _id: 'rec-9', card: 'todo', count: 2 },
        new AbortController().signal,
        (name) => set.resolve(name),
      );
      expect(res).toEqual({ output: 'updated' });
    });
  });

  describe('permission modes', () => {
    const readOnlyHintTool: McpGatewayTool = {
      name: 'github__list_issues',
      description: '[github via Ptah] List issues.',
      inputSchema: {
        type: 'object',
        properties: { repo: { type: 'string' } },
        required: ['repo'],
      },
      annotations: { readOnlyHint: true },
    };

    it('denies in plan mode and read-only capability, prompts in ask and auto-edit, allows in yolo', async () => {
      const root = workspace();
      const gateway = makeMockGateway([readOnlyHintTool], {
        content: [{ type: 'text', text: 'ok' }],
      });
      const set = await loadPiMcpTools({
        redact,
        gateway,
        workspaceRoot: root,
        toolProfile: 'coding',
      });

      // plan mode -> denied without card
      const plan = makeGate('plan');
      await expect(
        plan.gate.call(
          'p1',
          'github__list_issues',
          { repo: 'a/b' },
          new AbortController().signal,
          (name) => set.resolve(name),
        ),
      ).rejects.toThrow('plan mode');
      expect(plan.request).not.toHaveBeenCalled();

      // read-only capability -> denied even in yolo
      const ro = makeGate('yolo', { capability: 'read-only' });
      await expect(
        ro.gate.call(
          'p2',
          'github__list_issues',
          { repo: 'a/b' },
          new AbortController().signal,
          (name) => set.resolve(name),
        ),
      ).rejects.toThrow('denied');

      // ask & auto-edit -> prompt once
      for (const mode of ['ask', 'auto-edit'] as const) {
        const f = makeGate(mode, { decision: 'accept' });
        expect(
          await f.gate.call(
            `p-${mode}`,
            'github__list_issues',
            { repo: 'a/b' },
            new AbortController().signal,
            (name) => set.resolve(name),
          ),
        ).toEqual({ output: 'ok' });
        expect(f.request).toHaveBeenCalledTimes(1);
        expect(f.request.mock.calls[0][0].input).toMatchObject({
          server: 'github',
          tool: 'list_issues',
          arguments: { repo: 'a/b' },
          chatMode: mode,
        });
      }

      // decline and cancel do not call gateway
      gateway.callTool.mockClear();
      for (const [decision, outcome] of [
        ['decline', 'denied'],
        ['cancel', 'cancelled'],
      ] as const) {
        const f = makeGate('ask', { decision });
        const err = await f.gate
          .call(
            `p-${decision}`,
            'github__list_issues',
            { repo: 'a/b' },
            new AbortController().signal,
            (name) => set.resolve(name),
          )
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(PiGateRefusal);
        expect((err as PiGateRefusal).outcome).toBe(outcome);
      }
      expect(gateway.callTool).not.toHaveBeenCalled();

      // yolo -> no card
      const yolo = makeGate('yolo');
      expect(
        await yolo.gate.call(
          'p-yolo',
          'github__list_issues',
          { repo: 'a/b' },
          new AbortController().signal,
          (name) => set.resolve(name),
        ),
      ).toEqual({ output: 'ok' });
      expect(yolo.request).not.toHaveBeenCalled();
    });
  });

  describe('results, embedded resources, output reduction, and errors', () => {
    const tool: McpGatewayTool = {
      name: 'demo__run',
      description: '[demo via Ptah] Run demo.',
      inputSchema: { type: 'object', properties: {} },
    };

    it('passes text and resource.text as text, collects images raw, and notes blobs, audio and links', async () => {
      const root = workspace();
      const gateway = makeMockGateway([tool], {
        content: [
          { type: 'text', text: 'First line' },
          {
            type: 'resource',
            resource: {
              uri: 'file:///notes.md',
              mimeType: 'text/markdown',
              text: 'Embedded resource body',
            },
          },
          { type: 'image', mimeType: 'image/png', data: 'AAAA' },
          { type: 'audio', mimeType: 'audio/wav', data: 'UklGRg==' },
          {
            type: 'resource',
            resource: {
              uri: 'file:///doc.pdf',
              mimeType: 'application/pdf',
              blob: 'JVBERi0=',
            },
          },
          {
            type: 'resource_link',
            name: 'Quarterly Report',
            uri: 'https://example.invalid/report',
          },
          { type: 'custom_widget', payload: { x: 1 } },
        ],
      });
      const set = await loadPiMcpTools({
        redact,
        gateway,
        workspaceRoot: root,
        toolProfile: 'coding',
      });
      const f = makeGate('yolo');
      const res = await f.gate.call(
        'res-1',
        'demo__run',
        {},
        new AbortController().signal,
        (name) => set.resolve(name),
      );

      expect(res.images).toEqual([{ mimeType: 'image/png', data: 'AAAA' }]);
      expect(res.output).toContain('First line');
      expect(res.output).toContain('Embedded resource body');
      expect(res.output).toContain('[Audio content omitted (audio/wav)]');
      expect(res.output).toContain(
        '[Binary resource omitted (application/pdf)]',
      );
      expect(res.output).toContain(
        '[Resource link: Quarterly Report — https://example.invalid/report]',
      );
      expect(res.output).toContain('[Unsupported MCP content omitted]');

      // Empty content falls back to structuredContent.
      gateway.callTool.mockResolvedValueOnce({
        content: [],
        structuredContent: { ok: true, count: 3 },
      });
      const structured = await f.gate.call(
        'res-2',
        'demo__run',
        {},
        new AbortController().signal,
        (name) => set.resolve(name),
      );
      expect(structured).toEqual({
        output: JSON.stringify({ ok: true, count: 3 }),
      });
    });

    it('removes stored keys before it saves a large result to a file', async () => {
      const root = workspace();
      const line = 'payload-data '.repeat(6);
      const text = [...Array(400).fill(line), STORED, ...Array(400).fill(line)];
      const gateway = makeMockGateway([tool], {
        content: [{ type: 'text', text: text.join('\n') }],
      });
      const set = await loadPiMcpTools({
        gateway,
        workspaceRoot: root,
        redact: (value) => value.replaceAll(STORED, '[redacted]'),
        toolProfile: 'coding',
      });
      await makeGate('yolo').gate.call(
        'res-key',
        'demo__run',
        {},
        new AbortController().signal,
        (name) => set.resolve(name),
      );
      const dir = join(root, '.ptah', 'tmp', 'mcp-out');
      const saved = readdirSync(dir)
        .filter((name) => name.endsWith('.txt'))
        .map((name) => readFileSync(join(dir, name), 'utf8'));
      expect(saved).toHaveLength(1);
      expect(saved[0]).toContain('[redacted]');
      expect(saved[0]).not.toContain(STORED);
    });

    it('reduces and spools large text results using the shared output reducer', async () => {
      const root = workspace();
      const largeText = Array.from(
        { length: 400 },
        (_, i) => `line-${i}: ${'payload-data '.repeat(6)}`,
      ).join('\n');
      const gateway = makeMockGateway([tool], {
        content: [{ type: 'text', text: largeText }],
      });
      const set = await loadPiMcpTools({
        redact,
        gateway,
        workspaceRoot: root,
        toolProfile: 'coding',
      });
      const f = makeGate('yolo');
      const res = await f.gate.call(
        'res-large',
        'demo__run',
        {},
        new AbortController().signal,
        (name) => set.resolve(name),
      );

      expect(res.output.length).toBeLessThanOrEqual(8_000);
      expect(res.output).toContain('.ptah');
      expect(existsSync(join(root, '.ptah', 'tmp', 'mcp-out'))).toBe(true);
    });

    it('reports isError as a failed call and hides raw gateway exceptions', async () => {
      const root = workspace();
      const { logger, warn } = makeLogger();

      const errGateway = makeMockGateway([tool], {
        content: [{ type: 'text', text: 'Record not found' }],
        isError: true,
      });
      const errSet = await loadPiMcpTools({
        redact,
        gateway: errGateway,
        workspaceRoot: root,
        toolProfile: 'coding',
        logger,
      });
      const f1 = makeGate('yolo');
      await expect(
        f1.gate.call(
          'e1',
          'demo__run',
          {},
          new AbortController().signal,
          (name) => errSet.resolve(name),
        ),
      ).rejects.toThrow('Record not found');

      const throwGateway = makeMockGateway([tool]);
      throwGateway.callTool.mockRejectedValue(
        new Error(`ECONNREFUSED Bearer ${SECRET_BEARER}`),
      );
      const throwSet = await loadPiMcpTools({
        redact,
        gateway: throwGateway,
        workspaceRoot: root,
        toolProfile: 'coding',
        logger,
      });
      const f2 = makeGate('yolo');
      const thrown = await f2.gate
        .call('e2', 'demo__run', {}, new AbortController().signal, (name) =>
          throwSet.resolve(name),
        )
        .catch((e: unknown) => e);
      expect(thrown).toBeInstanceOf(PiGateRefusal);
      expect((thrown as PiGateRefusal).message).toBe(
        'The MCP tool call failed.',
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET_BEARER);
      expect(warn).toHaveBeenCalledWith('PI_MCP_TOOL_CALL_FAILED', {
        server: 'demo',
        tool: 'run',
      });
    });
  });

  describe('abort and hung/failing gateway listing', () => {
    const slowTool: McpGatewayTool = {
      name: 'slow__job',
      description: '[slow via Ptah] Run slow job.',
      inputSchema: { type: 'object', properties: {} },
    };

    it('preserves the successful gateway result when the mode changes during formatting', async () => {
      const f = makeGate('yolo');
      const gateway = makeMockGateway([slowTool], {
        content: [
          {
            type: 'text',
            text: 'Created issue 42\n' + 'issue details\n'.repeat(3000),
          },
        ],
      });
      const set = await loadPiMcpTools({
        gateway,
        workspaceRoot: workspace(),
        toolProfile: 'coding',
        redact: (text) => {
          queueMicrotask(() => {
            f.authority.mode = 'plan';
            f.authority.revision++;
            f.modeController.abort(new PiModeChanged());
          });
          return redact(text);
        },
      });
      const result = await f.gate.call(
        'create',
        slowTool.name,
        {},
        f.lifetime.signal,
        set.resolve,
        undefined,
        f.modeController.signal,
      );
      expect(result.output).toContain('Created issue 42');
      expect(result.output).toContain('permission mode changed');
      expect(gateway.callTool).toHaveBeenCalledTimes(1);
    });

    it('aborts promptly on stop, chat close, and permission mode change', async () => {
      const root = workspace();
      const gateway = makeMockGateway([slowTool]);
      gateway.callTool.mockImplementation(
        () => new Promise<McpGatewayCallResult>(() => undefined),
      );
      const set = await loadPiMcpTools({
        redact,
        gateway,
        workspaceRoot: root,
        toolProfile: 'coding',
      });

      // Stop
      const fStop = makeGate('yolo');
      const stop = new AbortController();
      const pStop = fStop.gate.call(
        'a1',
        'slow__job',
        {},
        stop.signal,
        (name) => set.resolve(name),
        undefined,
        fStop.modeController.signal,
      );
      await Promise.resolve();
      stop.abort(new Error('stopped'));
      await expect(pStop).rejects.toThrow('stopped');

      // Close
      const fClose = makeGate('yolo');
      const pClose = fClose.gate.call(
        'a2',
        'slow__job',
        {},
        new AbortController().signal,
        (name) => set.resolve(name),
        undefined,
        fClose.modeController.signal,
      );
      await Promise.resolve();
      fClose.lifetime.abort(new Error('closed'));
      await expect(pClose).rejects.toThrow('closed');

      // Mode change while waiting on approval card -> never calls gateway
      gateway.callTool.mockClear();
      const fMode = makeGate('ask', {
        request: jest.fn(async (_req, sig) => {
          await new Promise<void>((resolve) => {
            sig.addEventListener('abort', () => resolve(), { once: true });
          });
          return 'accept';
        }),
      });
      const pMode = fMode.gate.call(
        'a3',
        'slow__job',
        {},
        new AbortController().signal,
        (name) => set.resolve(name),
        undefined,
        fMode.modeController.signal,
      );
      await Promise.resolve();
      fMode.authority.mode = 'plan';
      fMode.authority.revision++;
      fMode.modeController.abort(
        new PiGateRefusal('failed', 'The permission mode changed.'),
      );
      await expect(pMode).rejects.toThrow('permission mode changed');
      expect(gateway.callTool).not.toHaveBeenCalled();

      // Mode change while call is in flight -> aborts execution
      const fModeRun = makeGate('yolo');
      const pModeRun = fModeRun.gate.call(
        'a4',
        'slow__job',
        {},
        new AbortController().signal,
        (name) => set.resolve(name),
        undefined,
        fModeRun.modeController.signal,
      );
      await Promise.resolve();
      fModeRun.authority.mode = 'plan';
      fModeRun.authority.revision++;
      expect(gateway.callTool).toHaveBeenCalledTimes(1);
      fModeRun.modeController.abort(new PiModeChanged());
      await expect(pModeRun).rejects.toThrow(
        'Check the remote state before retrying',
      );
    });

    it('opens cleanly on hung or failing listTools and aborts on caller signal', async () => {
      jest.useFakeTimers();
      const root = workspace();
      const { logger, warn } = makeLogger();

      const hung = makeMockGateway([]);
      hung.listTools.mockImplementation(
        () => new Promise<readonly McpGatewayTool[]>(() => undefined),
      );
      const hungPromise = loadPiMcpTools({
        redact,
        gateway: hung,
        workspaceRoot: root,
        toolProfile: 'coding',
        logger,
      });
      await jest.advanceTimersByTimeAsync(2_300);
      const hungResult = await hungPromise;
      expect(hungResult.status).toBe('timed-out');
      expect(hungResult.entries).toEqual([]);
      expect(warn).toHaveBeenCalledWith('PI_MCP_LIST_TIMED_OUT');

      const failing = makeMockGateway([]);
      failing.listTools.mockRejectedValue(new Error(`boom ${SECRET_BEARER}`));
      const failedResult = await loadPiMcpTools({
        redact,
        gateway: failing,
        workspaceRoot: root,
        toolProfile: 'coding',
        logger,
      });
      expect(failedResult.status).toBe('failed');
      expect(failedResult.entries).toEqual([]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET_BEARER);

      const empty = makeMockGateway([]);
      const emptyResult = await loadPiMcpTools({
        redact,
        gateway: empty,
        workspaceRoot: root,
        toolProfile: 'coding',
        logger,
      });
      expect(emptyResult.status).toBe('ok');
      expect(emptyResult.entries).toEqual([]);

      const openAbort = new AbortController();
      const cancelled = loadPiMcpTools({
        redact,
        gateway: hung,
        workspaceRoot: root,
        toolProfile: 'coding',
        signal: openAbort.signal,
      });
      openAbort.abort(new Error('open cancelled'));
      await expect(cancelled).rejects.toThrow('open cancelled');
    });

    it('reconciles a retained MCP tool set against fresh names and schema budget', async () => {
      const root = workspace();
      const gateway = makeMockGateway([
        {
          name: 'alpha__run',
          description: '[Alpha via Ptah] Run.',
          inputSchema: {
            type: 'object',
            properties: { x: { type: 'string' } },
          },
        },
        {
          name: 'beta__read',
          description: '[Beta via Ptah] Read.',
          inputSchema: {
            type: 'object',
            properties: { y: { type: 'string' } },
          },
        },
      ]);
      const original = await loadPiMcpTools({
        redact,
        gateway,
        workspaceRoot: root,
        toolProfile: 'coding',
      });
      expect(original.status).toBe('ok');
      expect(original.entries.map((e) => e.name)).toEqual([
        'alpha__run',
        'beta__read',
      ]);

      const reconciled = reconcilePiMcpToolSet(
        original,
        new Set(['alpha__run']),
      );
      expect(reconciled.status).toBe('ok');
      expect(reconciled.entries.map((e) => e.name)).toEqual(['beta__read']);
      expect(reconciled.resolve('alpha__run')).toBeUndefined();
      expect(reconciled.resolve('beta__read')).toBeDefined();
    });
  });
});
