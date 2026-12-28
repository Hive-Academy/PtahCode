import 'reflect-metadata';
import { Logger } from '@ptah-extension/vscode-core';
import type { IMcpGateway, McpGatewayTool } from '@ptah-extension/platform-core';
import type { PtahAPI, MCPRequest, MCPToolDefinition } from '../types';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from './protocol-dispatcher';
import { compactToolsForAntigravity } from './antigravity-tool-compaction';

const CACHE_BUDGET = 1400;
const MISSING_FROM_LIVE_INVENTORY = [
  'ptah_agent_message',
  'ptah_task_list',
  'ptah_get_symbol_index',
  'ptah_context_enrich_file',
  'ptah_grep',
  'ptah_outcome_report',
  'ptah_task_create',
  'ptah_task_update',
  'ptah_route_decide',
  'ptah_agent_spawn',
  'ptah_session_start',
];

const deps: ProtocolHandlerDependencies = {
  ptahAPI: {} as PtahAPI,
  permissionPromptService:
    {} as ProtocolHandlerDependencies['permissionPromptService'],
  logger: Object.assign(Object.create(Logger.prototype) as Logger, {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
  hasIDECapabilities: true,
};

const laneRequest: MCPRequest = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/list',
  _callerBinding: {
    kind: 'agent',
    agentId: 'lane-1',
    capability: 'privileged',
  },
  _callerAgentId: 'lane-1',
  _callerCapability: 'privileged',
};

function cachedSize(tool: {
  name: string;
  description: string;
  inputSchema?: unknown;
}): number {
  return Buffer.byteLength(
    JSON.stringify({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    }).replace(/[<>&\u2028\u2029]/g, (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0')),
    'utf8',
  );
}

async function toolsFor(callerCli?: string, gateway?: IMcpGateway): Promise<MCPToolDefinition[]> {
  const response = await handleMCPRequest(
    { ...laneRequest, _callerCli: callerCli },
    { ...deps, gateway },
  );
  return (response.result as { tools: MCPToolDefinition[] }).tools;
}

describe('Antigravity tool-size compaction', () => {
  it('keeps every host tool in order and within the 1,400-byte cache budget', async () => {
    const tools = await toolsFor('antigravity');
    const names = tools.map(({ name }) => name);
    expect(names).toEqual((await toolsFor('codex')).map(({ name }) => name));
    expect(names).toEqual(expect.arrayContaining(MISSING_FROM_LIVE_INVENTORY));
    const oversized = tools
      .map((tool) => ({ name: tool.name, bytes: cachedSize(tool) }))
      .filter(({ bytes }) => bytes > CACHE_BUDGET);
    expect(oversized).toEqual([]);
  });

  it.each([false, true])('advertises items on every host and gateway array (collapse=%s)', async (collapse) => {
    const name = 'fixture__arrays';
    const properties = {
      tuple: {
        type: 'array',
        items: [{ type: 'string', minLength: 1 }, { type: 'integer' }],
        minItems: 2,
        maxItems: 2,
        ...(collapse && { enum: [['long-value'.repeat(CACHE_BUDGET)]] }),
      },
      prefixTuple: { type: 'array', prefixItems: [{ type: 'integer' }], items: false },
      untyped: { type: 'array' },
      nullable: { type: ['array', 'null'], items: { type: 'boolean' } },
      nullableUntyped: { type: ['array', 'null'] },
      booleanSchema: { type: 'array', items: false },
    };
    const fixture: McpGatewayTool = {
      name, description: 'Read arrays.', inputSchema: { type: 'object', properties },
    };
    const gateway = {
      registerHostToolNames: jest.fn(),
      listTools: jest.fn(async () => [fixture]),
    } as unknown as IMcpGateway;
    const arraysWithoutItems: string[] = [];
    function visit(value: unknown, path: string): void {
      if (typeof value !== 'object' || value === null) return;
      const type = 'type' in value ? value.type : undefined;
      if ((type === 'array' || (Array.isArray(type) && type.includes('array'))) && !('items' in value)) {
        arraysWithoutItems.push(path);
      }
      for (const [key, child] of Object.entries(value)) {
        visit(child, `${path}.${key}`);
      }
    }
    const tools = await toolsFor('antigravity', gateway);
    for (const tool of tools) {
      visit(tool.inputSchema, tool.name);
    }
    expect(arraysWithoutItems).toEqual([]);
    expect(tools.find((tool) => tool.name === name)?.inputSchema.properties).toEqual({
      tuple: {
        type: 'array',
        items: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'integer' }] },
        minItems: 2,
        maxItems: 2,
      },
      prefixTuple: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 1 },
      untyped: { type: 'array', items: { type: 'object' } },
      nullable: properties.nullable,
      nullableUntyped: { type: ['array', 'null'], items: { type: 'object' } },
      booleanSchema: properties.booleanSchema,
    });
  });

  it('marks only the frequent read tools for up-front loading, and only for agy', async () => {
    const eager = (tools: MCPToolDefinition[]) =>
      tools
        .filter((tool) => tool._meta?.['antigravity/alwaysLoad'] === true)
        .map((tool) => tool.name)
        .sort();
    const agyTools = await toolsFor('antigravity');
    const eagerBytes = agyTools
      .filter((tool) => tool._meta?.['antigravity/alwaysLoad'] === true)
      .reduce((total, tool) => total + cachedSize(tool), 0);
    // Every prompt of an agy lane carries these declarations.
    expect(eagerBytes).toBeLessThanOrEqual(4_000);
    expect(eager(agyTools)).toEqual([
      'ptah_grep',
      'ptah_inspect',
      'ptah_read_symbol',
      'ptah_search_files',
    ]);
    expect(eager(await toolsFor('codex'))).toEqual([]);
  });

  it('projects the parity echo pair and keeps homogeneous tuples on a single item type', async () => {
    const fixture: McpGatewayTool = {
      name: 'parity_echo__big_schema',
      description: 'Exercise a wide input schema with nested objects and arrays, then return big-ok.',
      inputSchema: {
        type: 'object',
        properties: {
          pair: {
            type: 'array',
            prefixItems: [{ type: 'string' }, { type: 'integer' }],
            minItems: 2,
            maxItems: 2,
          },
          homogeneous: {
            type: 'array',
            items: [{ type: 'string' }, { type: 'string', minLength: 1 }],
            additionalItems: false,
            minItems: 1,
          },
          repeated: {
            type: 'array',
            items: [
              { type: 'integer', minimum: 0 },
              { type: 'string' },
              { minimum: 0, type: 'integer' },
            ],
            additionalItems: false,
          },
          padding: { type: 'string', description: 'x'.repeat(CACHE_BUDGET) },
        },
        required: ['pair'],
      },
    };
    const gateway = {
      registerHostToolNames: jest.fn(),
      listTools: jest.fn(async () => [fixture]),
    } as unknown as IMcpGateway;

    const compacted = (await toolsFor('antigravity', gateway)).find(({ name }) => name === fixture.name);
    expect(compacted?.inputSchema.properties).toEqual({
      pair: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'integer' }] }, minItems: 2, maxItems: 2 },
      homogeneous: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2 },
      repeated: {
        type: 'array',
        items: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'string' }] },
        minItems: 3,
        maxItems: 3,
      },
      padding: { type: 'string' },
    });
    expect(compacted && cachedSize(compacted)).toBeLessThanOrEqual(CACHE_BUDGET);
    expect((await toolsFor('codex', gateway)).find(({ name }) => name === fixture.name)?.inputSchema)
      .toEqual(fixture.inputSchema);
  });

  it('preserves the byte-for-byte non-Antigravity list across an Antigravity request', async () => {
    const before = await toolsFor();
    const plainList = JSON.stringify(before);
    const compacted = await toolsFor('antigravity');
    expect(JSON.stringify(await toolsFor('codex'))).toBe(plainList);
    expect(JSON.stringify(await toolsFor())).toBe(plainList);
    // The agy list keeps every key and adds only its own up-front marker.
    expect(
      compacted.map(({ _meta }) =>
        _meta && Object.fromEntries(
          Object.entries(_meta).filter(([key]) => key !== 'antigravity/alwaysLoad'),
        ),
      ),
    ).toEqual(before.map(({ _meta }) => _meta));

    const canonical = before.find(({ name }) => name === 'ptah_route_decide');
    const projected = compacted.find(({ name }) => name === 'ptah_route_decide');
    expect(canonical?.inputSchema.properties['phases']).toHaveProperty('items.properties');
    expect(projected?.inputSchema.properties['phases']).toEqual({
      type: 'array', items: { type: 'object' }, minItems: 1, maxItems: 100,
    });
    expect(projected?.inputSchema.required).toEqual(canonical?.inputSchema.required);
    expect(projected?.description).toMatch(
      /Nested fields are validated by the host\. If validation fails, read the error and retry\.$/,
    );
  });

  it('validates complete nested arguments using the canonical schema after listing', async () => {
    const listed = await toolsFor('antigravity');
    const name = 'ptah_route_decide';
    const routeTool = listed.find((tool) => tool.name === name);
    expect(routeTool?.inputSchema.properties['phases']).toEqual({
      type: 'array', items: { type: 'object' }, minItems: 1, maxItems: 100,
    });
    const decide = jest.fn().mockResolvedValue({ stage: 'gate-0.1', roster: [] });
    const callDeps = {
      ...deps,
      ptahAPI: { route: { decide } } as unknown as PtahAPI,
    };
    const args = {
      stage: 'gate-0.1',
      request: 'Fix tool declarations',
      taskType: 'BUGFIX',
      depth: 'Partial',
      phases: [{ id: 'fix', kind: 'implement', weight: 100 }],
    };
    const call = (argumentsValue: unknown) =>
      handleMCPRequest(
        {
          ...laneRequest,
          _callerCli: 'antigravity',
          method: 'tools/call',
          params: { name, arguments: argumentsValue },
        },
        callDeps,
      );

    const valid = await call(args);
    expect(valid.result).toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('"gate-0.1"') }],
    });
    expect(decide).toHaveBeenCalledWith(
      args,
      expect.objectContaining({ deadlineAtMs: expect.any(Number) }),
    );

    const invalid = await call({
      ...args,
      phases: [{ ...args.phases[0], weight: -1 }],
    });
    expect(invalid.result).toMatchObject({
      isError: true,
      content: [
        { type: 'text', text: expect.stringMatching(/phases\.0\.weight: .+/) },
      ],
    });
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('strips schema annotations while retaining property names and validation keywords', () => {
    const tool = {
      name: 'test_schema',
      description: 'Validate notes. More details.',
      inputSchema: {
        type: 'object',
        required: ['description'],
        additionalProperties: false,
        properties: {
          description: {
            type: 'array',
            maxItems: 2,
            description: 'x'.repeat(CACHE_BUDGET),
            items: {
              oneOf: [
                { type: 'string', minLength: 1, title: 'Title', default: 'hello' },
                {
                  type: 'object',
                  required: ['title'],
                  properties: {
                    title: { enum: [{ description: 'literal value' }], examples: [] },
                  },
                  $comment: 'Omit this comment',
                },
              ],
            },
          },
        },
      },
    };
    const [compacted] = compactToolsForAntigravity([tool]);
    expect(compacted.inputSchema).toEqual({
      type: 'object',
      required: ['description'],
      additionalProperties: false,
      properties: {
        description: {
          type: 'array',
          maxItems: 2,
          items: {
            oneOf: [
              { type: 'string', minLength: 1 },
              {
                type: 'object',
                required: ['title'],
                properties: { title: { enum: [{ description: 'literal value' }] } },
              },
            ],
          },
        },
      },
    });
    expect(compacted.description).toBe('Validate notes.');
  });

  it('counts escaped characters and truncates only at whole character boundaries', () => {
    const base = { name: '', description: '', inputSchema: {} };
    const tool = {
      ...base,
      name: 'x'.repeat(CACHE_BUDGET - cachedSize(base) - 5),
      description: '"😀 continues well beyond the available bytes.',
    };
    const [compacted] = compactToolsForAntigravity([tool]);
    expect(compacted.description).toBe('"…');
    expect(cachedSize(compacted)).toBe(CACHE_BUDGET);
  });

  it('counts Go-style escapes in descriptions and schema values', () => {
    const tool = {
      name: 'test_escape',
      description: '<>&\u2028\u2029'.repeat(250),
      inputSchema: { type: 'object', properties: { value: { enum: ['<>&\u2028\u2029'] } } },
    };
    const [compacted] = compactToolsForAntigravity([tool]);
    expect(compacted.description).toMatch(/…$/);
    expect(cachedSize(compacted)).toBeLessThanOrEqual(CACHE_BUDGET);
    expect(compacted.inputSchema).toEqual(tool.inputSchema);
  });

  it('preserves the scalar item type when collapsing an array', () => {
    const [compacted] = compactToolsForAntigravity([{
      name: 'test_scalar_array',
      description: 'Select entries.',
      inputSchema: {
        type: 'object',
        properties: {
          entries: { type: 'array', items: { type: 'integer', enum: Array.from({ length: 400 }, (_, index) => index) } },
        },
      },
    }], undefined, { hostValidated: true });
    expect(compacted.inputSchema).toMatchObject({
      properties: { entries: { type: 'array', items: { type: 'integer' } } },
    });
    expect(cachedSize(compacted)).toBeLessThanOrEqual(CACHE_BUDGET);
  });

  it('supplies items to a preexisting bare array even when it fits the budget', () => {
    const tool = {
      name: 'upstream__bare_array',
      description: 'Read entries.',
      inputSchema: { type: 'object', properties: { entries: { type: 'array' } } },
    };
    const [compacted] = compactToolsForAntigravity([tool]);
    expect(compacted.inputSchema).toMatchObject({
      properties: { entries: { type: 'array', items: { type: 'object' } } },
    });
    expect(tool.inputSchema.properties.entries).toEqual({ type: 'array' });
  });

  it('keeps an irreducibly oversized tool and reports only its name and size', () => {
    const field = 'x'.repeat(CACHE_BUDGET);
    const tool = {
      name: 'upstream__wide',
      description: 'An input with a long required field.',
      inputSchema: {
        type: 'object',
        properties: { [field]: { type: 'string' } },
        required: [field],
      },
    };
    const warn = jest.fn();
    expect(compactToolsForAntigravity([tool], warn)).toEqual([tool]);
    expect(warn.mock.calls).toEqual([[tool.name, cachedSize(tool)]]);
  });
});
