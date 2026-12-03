import { createInterface } from 'node:readline';

const describedProperties = Object.fromEntries(
  Array.from({ length: 32 }, (_, index) => [
    `note${index + 1}`,
    {
      type: 'string',
      description: `Optional annotation ${index + 1} for the schema parity fixture. The gateway should retain the property name and type when it compacts this description for a CLI lane.`,
    },
  ]),
);

const tools = [
  {
    name: 'echo',
    description: 'Return the supplied text with a parity-echo prefix.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'big_schema',
    description: 'Exercise a wide input schema with nested objects and arrays, then return big-ok.',
    inputSchema: {
      type: 'object',
      properties: {
        ...describedProperties,
        metadata: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'Optional source label.' },
          },
        },
        records: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'integer' } },
            required: ['id'],
          },
        },
        pair: {
          type: 'array',
          prefixItems: [{ type: 'string' }, { type: 'integer' }],
          minItems: 2,
          maxItems: 2,
        },
        nullableTags: {
          type: ['array', 'null'],
          items: { type: 'string' },
        },
      },
      required: ['metadata', 'records', 'pair', 'nullableTags'],
      additionalProperties: false,
    },
  },
];

function content(text, isError = false) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError } : {}) };
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function callTool(params) {
  const args = params?.arguments;
  if (params?.name === 'echo') {
    if (!isObject(args) || typeof args.text !== 'string' || Object.keys(args).length !== 1) {
      return content('echo expects {text: string}', true);
    }
    return content(`parity-echo:${args.text}`);
  }
  if (params?.name === 'big_schema') {
    if (
      !isObject(args) ||
      !isObject(args.metadata) ||
      (args.metadata.source !== undefined && typeof args.metadata.source !== 'string') ||
      !Array.isArray(args.records) ||
      !args.records.every((record) => isObject(record) && Number.isInteger(record.id)) ||
      !Array.isArray(args.pair) ||
      args.pair.length !== 2 ||
      typeof args.pair[0] !== 'string' ||
      !Number.isInteger(args.pair[1]) ||
      !(args.nullableTags === null ||
        (Array.isArray(args.nullableTags) && args.nullableTags.every((tag) => typeof tag === 'string'))) ||
      !Object.entries(args).every(([key, value]) =>
        ['metadata', 'records', 'pair', 'nullableTags'].includes(key) ||
        (Object.hasOwn(describedProperties, key) && typeof value === 'string'))
    ) {
      return content('big_schema arguments do not match the advertised schema', true);
    }
    return content('big-ok');
  }
  return content('Unknown tool', true);
}

function send(id, payload) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...payload })}\n`);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    send(null, { error: { code: -32700, message: 'Parse error' } });
    continue;
  }
  if (!isObject(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    send(null, { error: { code: -32600, message: 'Invalid request' } });
    continue;
  }

  // Includes notifications/initialized. JSON-RPC notifications have no reply.
  if (request.id === undefined) continue;
  switch (request.method) {
    case 'initialize': {
      const supported = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
      const requested = request.params?.protocolVersion;
      send(request.id, { result: {
        protocolVersion: supported.includes(requested) ? requested : supported.at(-1),
        capabilities: { tools: {} },
        serverInfo: { name: 'parity-echo', version: '1.0.0' },
      } });
      break;
    }
    case 'ping':
      send(request.id, { result: {} });
      break;
    case 'tools/list':
      send(request.id, { result: { tools } });
      break;
    case 'tools/call':
      send(request.id, { result: callTool(request.params) });
      break;
    default:
      send(request.id, { error: { code: -32601, message: 'Method not found' } });
  }
}
