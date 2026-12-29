#!/usr/bin/env node
/**
 * Spaces sample app (issue 2016, batch B1). A small MCP App server for tests:
 * two pages, one write tool, an app key and an agent key, an asset server on a
 * second origin, and a control endpoint that injects faults.
 *
 * Run `node server.mjs`. It prints one JSON line with the URLs and the keys and
 * stops when stdin closes. It listens on the loopback address only and holds
 * test data only. Set PTAH_SAMPLE_APP_KEY or PTAH_SAMPLE_AGENT_KEY to use a
 * fixed key.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FONT = join(
  HERE,
  '../../../../ptah-extension-webview/src/fonts/gstatic/s/inter/v20',
  'UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2',
);
const UI_URI = 'ui://ptah-sample/dashboard';
const UI_MIME = 'text/html;profile=mcp-app';
const MAX_BODY_BYTES = 1024 * 1024;

const appKey = process.env.PTAH_SAMPLE_APP_KEY || `app-${randomUUID()}`;
const agentKey = process.env.PTAH_SAMPLE_AGENT_KEY || `agent-${randomUUID()}`;

const initialRecords = () => [
  { id: 'r1', name: 'Amal', status: 'waiting' },
  { id: 'r2', name: 'Basim', status: 'waiting' },
  { id: 'r3', name: 'Carol', status: 'done' },
];

let records;
let calls;
let initializes;
let redirectTargetRequests;
let fault;
const sessions = new Map();
const held = new Set();

/** Drops each held call and each session, so that none can write later. */
async function resetState() {
  for (const discard of [...held]) discard();
  const open = [...sessions.values()];
  sessions.clear();
  await Promise.all(open.map(({ transport }) => transport.close()));
  records = initialRecords();
  calls = {};
  initializes = [];
  redirectTargetRequests = [];
  fault = null;
}

const waitingCount = () =>
  records.filter((record) => record.status === 'waiting').length;

function manifest() {
  return {
    version: 1,
    title: { en: 'Sample dashboard', ar: 'لوحة نموذجية' },
    home: '/overview',
    menu: [
      {
        id: 'main',
        label: { en: 'Main', ar: 'الرئيسية' },
        items: [
          {
            id: 'overview',
            path: '/overview',
            label: { en: 'Overview', ar: 'نظرة عامة' },
            icon: 'layout-dashboard',
          },
          {
            id: 'records',
            path: '/records',
            label: { en: 'Records', ar: 'السجلات' },
            icon: 'list',
            count: waitingCount(),
          },
        ],
      },
    ],
  };
}

const noArguments = { type: 'object', properties: {} };
const tool = (name, description, visibility, extra = {}) => ({
  name,
  description,
  inputSchema: noArguments,
  ...(visibility ? { _meta: { ui: { visibility } } } : {}),
  ...extra,
});

const TOOLS = [
  tool('open_dashboard', 'Opens the dashboard.', undefined, {
    inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    _meta: {
      ui: { resourceUri: UI_URI, visibility: ['app'] },
      'ptah.live/space': { version: 1, manifestTool: 'dashboard_manifest' },
    },
  }),
  tool('dashboard_manifest', 'Returns the menu.', ['app']),
  tool('list_records', 'Lists the records.', ['app']),
  tool('update_record', 'Changes the status of one record.', ['app'], {
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, status: { type: 'string' } },
      required: ['id', 'status'],
    },
  }),
  // No visibility: the model and the app can both call it.
  tool('record_summary', 'Counts the records.'),
  tool('agent_note', 'A tool that the app must not call.', ['model']),
];

const visibleTo = (kind, entry) =>
  (entry._meta?.ui?.visibility ?? ['model', 'app']).includes(
    kind === 'app' ? 'app' : 'model',
  );

/** The app key lists each tool. The agent key lists model tools only. */
const listedFor = (kind) =>
  kind === 'app' ? TOOLS : TOOLS.filter((entry) => visibleTo(kind, entry));

const toolResult = (structuredContent) => ({
  content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
  structuredContent,
});
const toolError = (text) => ({
  content: [{ type: 'text', text }],
  isError: true,
});

function runTool(kind, name, args = {}) {
  const entry = TOOLS.find((candidate) => candidate.name === name);
  // The server checks which key made the call. The host is not the only barrier.
  if (!entry || !visibleTo(kind, entry)) return toolError('Unknown tool');
  switch (name) {
    case 'open_dashboard':
      return toolResult({
        path: typeof args.path === 'string' ? args.path : '/overview',
        sample: { openedBy: 'spaces-sample-app' },
      });
    case 'dashboard_manifest':
      return toolResult(manifest());
    case 'list_records':
      return toolResult({ records });
    case 'update_record': {
      const record = records.find((candidate) => candidate.id === args.id);
      if (!record || !['waiting', 'done'].includes(args.status)) {
        return toolError('Unknown record or status');
      }
      record.status = args.status;
      return toolResult({ record });
    }
    case 'record_summary':
      return toolResult({ total: records.length, waiting: waitingCount() });
    default:
      return toolResult({ note: 'noted' });
  }
}

const resourceMeta = (assetOrigin) => ({
  ui: { csp: { resourceDomains: [assetOrigin], connectDomains: [] } },
});

function mcpServer(kind, assetOrigin, template) {
  const server = new Server(
    { name: 'spaces-sample-app', version: '1.0.0' },
    { capabilities: { tools: {}, resources: {} } },
  );
  const resource = {
    uri: UI_URI,
    name: 'Sample dashboard',
    mimeType: UI_MIME,
    _meta: resourceMeta(assetOrigin),
  };
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: listedFor(kind),
  }));
  server.setRequestHandler(CallToolRequestSchema, ({ params }) =>
    runTool(kind, params.name, params.arguments),
  );
  server.setRequestHandler(ListResourcesRequestSchema, () => ({
    resources: kind === 'app' ? [resource] : [],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
    if (kind !== 'app' || params.uri !== UI_URI) {
      throw new Error('Unknown resource');
    }
    return {
      contents: [
        {
          uri: UI_URI,
          mimeType: UI_MIME,
          text: template.replaceAll('{{ASSETS}}', assetOrigin),
          _meta: resourceMeta(assetOrigin),
        },
      ],
    };
  });
  return server;
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : undefined;
}

function send(response, status, body, headers = {}) {
  response.writeHead(status, {
    'content-type': 'application/json',
    ...headers,
  });
  response.end(body === undefined ? undefined : JSON.stringify(body));
}

function keyKind(request) {
  const header = request.headers.authorization;
  if (header === `Bearer ${appKey}`) return 'app';
  if (header === `Bearer ${agentKey}`) return 'agent';
  return null;
}

/**
 * Takes the armed fault when this request is one that it applies to. A POST
 * fault has a target: a tool name, or a method such as `resources/read`.
 */
function takeFault(method, messages) {
  if (!fault || fault.method !== method) return null;
  const isTarget = messages.some(
    (message) =>
      (message?.method === 'tools/call'
        ? message.params?.name
        : message?.method) === fault.target,
  );
  if (method === 'POST' && !isTarget) return null;
  const taken = fault;
  fault = null;
  return taken;
}

/** Holds a call. Resolves false when a reset discards it. */
function hold(response, delayMs) {
  return new Promise((resolve) => {
    const discard = () => {
      clearTimeout(timer);
      held.delete(discard);
      response.destroy();
      resolve(false);
    };
    const timer = setTimeout(() => {
      held.delete(discard);
      resolve(true);
    }, delayMs);
    timer.unref();
    held.add(discard);
  });
}

async function handleMcp(request, response, assetOrigin, template) {
  const body = request.method === 'POST' ? await readJson(request) : undefined;
  const messages = body === undefined ? [] : [body].flat();
  for (const message of messages) {
    if (message?.method === 'tools/call') {
      const name = String(message.params?.name);
      calls[name] = (calls[name] ?? 0) + 1;
    }
    if (message?.method === 'initialize') {
      initializes.push(message.params?.capabilities ?? {});
    }
  }

  const armed = takeFault(request.method, messages);
  const kind = keyKind(request);
  const sessionId = request.headers['mcp-session-id'];

  if (armed?.kind === 'unauthorized' || !kind) {
    return send(response, 401, { error: 'unauthorized' });
  }
  if (armed?.kind === 'redirect') {
    response.writeHead(armed.status, {
      location: `${assetOrigin}/redirect-target`,
    });
    return response.end();
  }
  if (armed?.kind === 'expire-session') {
    await sessions.get(sessionId)?.transport.close();
    sessions.delete(sessionId);
    return send(response, 404, { error: 'session not found' });
  }
  if (armed?.kind === 'delay' && !(await hold(response, armed.delayMs))) {
    return;
  }

  const session = sessions.get(sessionId);
  if (sessionId && !session) {
    return send(response, 404, { error: 'session not found' });
  }
  if (session) {
    if (session.kind !== kind) return send(response, 401, { error: 'key' });
    if (armed?.kind === 'drop') {
      // The write happens, then the response stream stops before the result.
      for (const message of messages) {
        if (message?.method === 'tools/call') {
          runTool(kind, message.params?.name, message.params?.arguments);
        }
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.flushHeaders();
      setTimeout(() => response.destroy(), 20).unref();
      return;
    }
    return session.transport.handleRequest(request, response, body);
  }
  if (!messages.some((message) => message?.method === 'initialize')) {
    return send(response, 400, { error: 'initialize first' });
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => sessions.set(id, { kind, transport }),
    onsessionclosed: (id) => sessions.delete(id),
  });
  await mcpServer(kind, assetOrigin, template).connect(transport);
  return transport.handleRequest(request, response, body);
}

const FAULT_KINDS = [
  'unauthorized',
  'redirect',
  'expire-session',
  'drop',
  'delay',
];

async function handleControl(request, response, path) {
  if (request.method === 'GET' && path === '/control/state') {
    return send(response, 200, {
      records,
      calls,
      initializes,
      redirectTargetRequests,
    });
  }
  if (request.method === 'POST' && path === '/control/reset') {
    await resetState();
    return send(response, 200, {});
  }
  if (request.method === 'POST' && path === '/control/fault') {
    const next = await readJson(request);
    const armed = {
      method: 'POST',
      target: 'update_record',
      status: 307,
      ...next,
    };
    const valid =
      FAULT_KINDS.includes(armed.kind) &&
      [307, 308].includes(armed.status) &&
      (armed.kind !== 'delay' ||
        (Number.isInteger(armed.delayMs) && armed.delayMs > 0));
    if (!valid) return send(response, 400, { error: 'invalid fault' });
    fault = armed;
    return send(response, 200, {});
  }
  return send(response, 404, { error: 'not found' });
}

async function handleAsset(request, response, assets) {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  if (path === '/redirect-target') {
    redirectTargetRequests.push({
      method: request.method,
      hasAuthorization: request.headers.authorization !== undefined,
    });
    return send(response, 200, {});
  }
  const asset = assets[path];
  if (!asset) return send(response, 404, { error: 'not found' });
  response.writeHead(200, {
    'content-type': asset.type,
    // The frame has its own origin, and a module script needs CORS.
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  });
  response.end(asset.body);
}

async function listen(handler) {
  const server = createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch((error) => {
      process.stderr.write(`spaces-sample-app: ${error.message}\n`);
      if (response.headersSent) response.destroy();
      else send(response, 500, { error: 'internal' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function main() {
  const web = (name) => readFile(join(HERE, 'web', name));
  const assets = {
    '/app.js': {
      type: 'text/javascript; charset=utf-8',
      body: await web('app.js'),
    },
    '/app.css': { type: 'text/css; charset=utf-8', body: await web('app.css') },
    '/font.woff2': { type: 'font/woff2', body: await readFile(FONT) },
  };
  const template = (await web('index.html')).toString('utf8');
  await resetState();

  const asset = await listen((request, response) =>
    handleAsset(request, response, assets),
  );
  const app = await listen((request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname;
    if (path === '/mcp') {
      return handleMcp(request, response, asset.origin, template);
    }
    return handleControl(request, response, path);
  });

  process.stdout.write(
    `${JSON.stringify({
      mcpUrl: `${app.origin}/mcp`,
      controlUrl: `${app.origin}/control`,
      assetOrigin: asset.origin,
      appKey,
      agentKey,
    })}\n`,
  );

  const stop = () => {
    for (const { server } of [app, asset]) {
      server.closeAllConnections();
      server.close();
    }
    process.exit(0);
  };
  process.stdin.on('end', stop).on('error', stop).resume();
  process.on('SIGINT', stop).on('SIGTERM', stop);
}

await main();
