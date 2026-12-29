/**
 * Smoke test of the Spaces sample app server alone (issue 2016, batch B1).
 * It does not start Electron. It starts the server as a child process, the same
 * way the later specs and unit tests use it.
 */
import { expect, test } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  startSpaceSampleApp,
  type SpaceSampleApp,
  type SpaceSampleFault,
} from '../../support/spaces-sample-app/start';

const UI_URI = 'ui://ptah-sample/dashboard';
let app: SpaceSampleApp;

test.beforeAll(async () => {
  app = await startSpaceSampleApp();
});

test.afterAll(async () => {
  await app.stop();
});

test.beforeEach(async () => {
  await app.control.reset();
});

async function connect(key: string): Promise<Client> {
  const client = new Client({ name: 'smoke', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(app.mcpUrl), {
      requestInit: {
        headers: { Authorization: `Bearer ${key}` },
        redirect: 'error',
      },
      reconnectionOptions: {
        maxRetries: 0,
        initialReconnectionDelay: 1000,
        maxReconnectionDelay: 1000,
        reconnectionDelayGrowFactor: 1,
      },
    }),
  );
  return client;
}

const updateRecord = {
  name: 'update_record',
  arguments: { id: 'r1', status: 'done' },
};

test('the app key sees the launch tool, the manifest and the app tools', async () => {
  const client = await connect(app.appKey);
  const { tools } = await client.listTools();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  expect(byName.get('open_dashboard')?._meta).toEqual({
    ui: { resourceUri: UI_URI, visibility: ['app'] },
    'ptah.live/space': { version: 1, manifestTool: 'dashboard_manifest' },
  });
  expect(byName.has('update_record')).toBe(true);

  const manifest = await client.callTool({ name: 'dashboard_manifest' });
  expect(manifest.structuredContent).toMatchObject({
    version: 1,
    home: '/overview',
    title: { en: expect.any(String), ar: expect.any(String) },
    menu: [{ items: [{ path: '/overview' }, { path: '/records' }] }],
  });

  const launch = await client.callTool({
    name: 'open_dashboard',
    arguments: { path: '/records' },
  });
  expect(launch.structuredContent).toMatchObject({ path: '/records' });
  await client.close();
});

test('the agent key sees no app-only tool and cannot call one', async () => {
  const client = await connect(app.agentKey);
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    'agent_note',
    'record_summary',
  ]);

  const refused = await client.callTool(updateRecord);
  expect(refused.isError).toBe(true);
  expect((await app.control.state()).records[0].status).toBe('waiting');
  await client.close();
});

test('the UI resource has two pages and its CSP names the asset server', async () => {
  const client = await connect(app.appKey);
  const { contents } = await client.readResource({ uri: UI_URI });
  const [document] = contents;

  expect(document.mimeType).toBe('text/html;profile=mcp-app');
  expect(document._meta).toEqual({
    ui: { csp: { resourceDomains: [app.assetOrigin], connectDomains: [] } },
  });
  const html = 'text' in document ? String(document.text) : '';
  expect(html).toContain('data-page="/overview"');
  expect(html).toContain('data-page="/records"');
  expect(html).toContain(
    `<script type="module" src="${app.assetOrigin}/app.js"></script>`,
  );
  await client.close();
});

test('the asset server allows any origin for the module, the style and the font', async () => {
  for (const [path, type] of [
    ['/app.js', 'text/javascript'],
    ['/app.css', 'text/css'],
    ['/font.woff2', 'font/woff2'],
  ]) {
    const response = await fetch(`${app.assetOrigin}${path}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('content-type')).toContain(type);
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  }
});

test('counts each call and records the extensions of initialize', async () => {
  const client = await connect(app.appKey);
  await client.callTool(updateRecord);
  const state = await app.control.state();

  expect(state.calls['update_record']).toBe(1);
  expect(state.initializes).toHaveLength(1);
  expect(state.records[0].status).toBe('done');
  expect(JSON.stringify(state)).not.toContain(app.appKey);
  await client.close();
});

test('a wrong key and the unauthorized fault give HTTP 401', async () => {
  await expect(connect('wrong')).rejects.toMatchObject({ code: 401 });

  const client = await connect(app.appKey);
  await app.control.fault({ kind: 'unauthorized' });
  await expect(client.callTool(updateRecord)).rejects.toMatchObject({
    code: 401,
  });
  await client.close();
});

test('the delay fault holds one call past a timeout', async () => {
  const client = await connect(app.appKey);
  await app.control.fault({ kind: 'delay', delayMs: 2_000 });
  await expect(
    client.callTool(updateRecord, undefined, { timeout: 200 }),
  ).rejects.toThrow(/timed out/i);
  expect((await app.control.state()).calls['update_record']).toBe(1);
  await client.close();
});

test('the drop fault cuts the connection of one call', async () => {
  const client = await connect(app.appKey);
  await app.control.fault({ kind: 'drop' });
  await expect(
    client.callTool(updateRecord, undefined, { timeout: 2_000 }),
  ).rejects.toThrow();
  expect((await app.control.state()).calls['update_record']).toBe(1);
  await client.close();
});

test('the expire-session fault gives HTTP 404', async () => {
  const client = await connect(app.appKey);
  await app.control.fault({ kind: 'expire-session' });
  await expect(client.callTool(updateRecord)).rejects.toMatchObject({
    code: 404,
  });
  await client.close();
});

for (const status of [307, 308] as const) {
  test(`the redirect fault answers one POST with ${status}`, async () => {
    const client = await connect(app.appKey);
    await app.control.fault({ kind: 'redirect', status });
    await expect(client.callTool(updateRecord)).rejects.toThrow();

    const state = await app.control.state();
    expect(state.calls['update_record']).toBe(1);
    expect(state.redirectTargetRequests).toEqual([]);
    await client.close();
  });
}

test('the redirect target records whether a key arrived', async () => {
  await app.control.fault({ kind: 'redirect', status: 307, method: 'GET' });
  const response = await fetch(app.mcpUrl, {
    headers: { Authorization: `Bearer ${app.appKey}` },
  });
  await response.arrayBuffer();

  const { redirectTargetRequests } = await app.control.state();
  expect(redirectTargetRequests).toHaveLength(1);
  // The redirect goes to another origin, so `fetch` drops the header.
  expect(redirectTargetRequests[0].hasAuthorization).toBe(false);
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a fault waits for its target and other calls pass', async () => {
  const client = await connect(app.appKey);
  await app.control.fault({ kind: 'unauthorized' });
  await client.callTool({ name: 'list_records' });
  await client.readResource({ uri: UI_URI });
  await expect(client.callTool(updateRecord)).rejects.toMatchObject({
    code: 401,
  });

  await app.control.fault({ kind: 'unauthorized', target: 'resources/read' });
  await client.callTool(updateRecord);
  await expect(client.readResource({ uri: UI_URI })).rejects.toMatchObject({
    code: 401,
  });
  await client.close();
});

test('reset discards a held call, so that it cannot write later', async () => {
  const client = await connect(app.appKey);
  await app.control.fault({ kind: 'delay', delayMs: 500 });
  await expect(
    client.callTool(updateRecord, undefined, { timeout: 100 }),
  ).rejects.toThrow(/timed out/i);
  await app.control.reset();
  await wait(700);
  expect((await app.control.state()).records[0].status).toBe('waiting');
  await client.close();
});

test('reset closes the sessions', async () => {
  const client = await connect(app.appKey);
  await app.control.reset();
  await expect(client.callTool(updateRecord)).rejects.toMatchObject({
    code: 404,
  });
  await client.close();
});

test('the drop fault does not write for an unknown session', async () => {
  await app.control.fault({ kind: 'drop' });
  const response = await fetch(app.mcpUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${app.appKey}`,
      'content-type': 'application/json',
      'mcp-session-id': 'gone',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: updateRecord,
    }),
  });
  expect(response.status).toBe(404);
  await response.arrayBuffer();
  expect((await app.control.state()).records[0].status).toBe('waiting');
});

test('the control endpoint refuses a delay with no duration', async () => {
  await expect(
    app.control.fault({ kind: 'delay' } as SpaceSampleFault),
  ).rejects.toThrow(/400/);
});
