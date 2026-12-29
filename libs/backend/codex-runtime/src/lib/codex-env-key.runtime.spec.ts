import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeContext } from './codex-context';
import { buildCodexExecutionProfile } from './codex-execution-profile';
import { buildCodexThreadConfig, mergeCodexApiProviderConfig } from './codex-mcp-config';
import { CodexPermissionRuleStore } from './codex-permission-rule-store';
import type { CodexThreadIdentity } from './codex-runtime.types';
import { CODEX_API_MIN_SUPPORTED_VERSION, isCodexVersionSupported } from './select-codex-executable';

const fake = 'sk-test-fake-0000';
const scratch = () => mkdtempSync(join(tmpdir(), 'ptah-env-key-'));
const remove = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });

function isolated(home: string) {
  return {
    PATH: process.env.PATH, HOME: home, CODEX_HOME: home, USERPROFILE: home,
    TMPDIR: home, SHELL: '/bin/sh', CODEX_DISABLE_NETWORK: '1',
    HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1',
  };
}

function detect() {
  if (process.env.CI && process.env.PTAH_CODEX_RUNTIME_E2E !== '1')
    return { skip: 'CI requires PTAH_CODEX_RUNTIME_E2E=1' };
  const cwd = scratch();
  try {
    const options = { cwd, env: isolated(cwd), encoding: 'utf8', timeout: 5000 } as const;
    const path = spawnSync('sh', ['-c', 'command -v codex'], options).stdout?.trim();
    if (!path) return { skip: 'codex missing from PATH' };
    const version = spawnSync(path, ['--version'], options).stdout?.trim();
    if (!version || !isCodexVersionSupported(version, CODEX_API_MIN_SUPPORTED_VERSION))
      return { skip: 'requires Codex >= ' + CODEX_API_MIN_SUPPORTED_VERSION };
    return { path: realpathSync(path), version };
  } finally {
    remove(cwd);
  }
}

function profile(home: string, providerId = 'codex-api') {
  return buildCodexExecutionProfile({
    session: {
      contextId: 'probe', providerId, consumer: 'chat', workspaceId: 'work', cwd: home,
      model: 'gpt-5.4', permissionLevel: 'yolo', codexSandboxMode: 'danger-full-access',
    },
    defaultHome: home,
    paths: { platform: 'posix', baseDirectory: '/', entries: { [home]: { kind: 'directory', realpath: home } } },
  });
}

it('pins the production Responses base URL independently of the loopback fixture', () => {
  const { apiProvider } = profile('/work');
  expect(apiProvider?.baseUrl).toBe('https://api.openai.com/v1');
  expect(mergeCodexApiProviderConfig({}, apiProvider).config['model_providers']).toEqual({
    'ptah-api': expect.objectContaining({ base_url: 'https://api.openai.com/v1' }),
  });
});

function matches(dir: string): number {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) count += matches(path);
    if (entry.isFile() && readFileSync(path).includes(fake)) count++;
  }
  return count;
}

const probe = `
const fs = require('node:fs');
fs.appendFileSync(process.argv[2], 'PTAH_CODEX_API_KEY' in process.env ? 'Y' : 'N');
require('node:readline').createInterface({input: process.stdin}).on('line', line => {
  const {id, method, params} = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize'
    ? { protocolVersion: params.protocolVersion, capabilities: {tools:{}}, serverInfo: {name:'probe', version:'1'} }
    : {tools:[]};
  console.log(JSON.stringify({jsonrpc:'2.0', id, result}));
});
`;

function mockResponses() {
  const authenticated: boolean[] = [];
  const shell: boolean[] = [];
  let ptahRequests = 0;
  let command = false;
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/mcp') {
      let request = '';
      for await (const chunk of req) request += chunk;
      const { id, method, params } = JSON.parse(request);
      if (id === undefined) {
        res.writeHead(202).end();
        return;
      }
      if (method === 'initialize') ptahRequests++;
      const result = method === 'initialize'
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
            serverInfo: { name: 'ptah', version: '1' } }
        : { tools: [] };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/responses') {
      res.writeHead(404).end();
      return;
    }
    authenticated.push(req.headers.authorization === 'Bearer ' + fake);
    let body = '';
    for await (const chunk of req) body += chunk;
    const id = String(authenticated.length);
    const call = command;
    command = false;
    if (!call) {
      const { input } = JSON.parse(body);
      const output = input.findLast((item: { type: string }) => item.type === 'function_call_output');
      // Only inspect the tool output. The command itself contains both markers.
      shell.push(!!output && output.output.includes('ENV_ABSENT') && !output.output.includes('ENV_VISIBLE'));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type: string, fields: object) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n');
    const item = call ? {
      type: 'function_call', id: 'fc_' + id, call_id: 'call_' + id, name: 'exec_command',
      arguments: JSON.stringify({
        cmd: 'if [ -n "$PTAH_CODEX_API_KEY" ]; then echo ENV_VISIBLE; else echo ENV_ABSENT; fi', login: false,
      }),
    } : {
      type: 'message', id: 'msg_' + id, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'OK', annotations: [] }],
    };
    send('response.created', { response: { id } });
    send('response.output_item.added', { output_index: 0, item });
    send('response.output_item.done', { output_index: 0, item });
    send('response.completed', { response: {
      id, status: 'completed', output: [item], usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15 },
    } });
    res.end();
  });
  return { server, authenticated, shell, ptahRequests: () => ptahRequests, askForCommand() { command = true; } };
}

const binary = detect();
const suite = 'skip' in binary ? describe.skip : describe;
suite('Codex env_key ' + (binary.skip ?? binary.version), () => {
  let home: string;
  let url: string;
  const mock = mockResponses();
  const { server } = mock;

  beforeAll(async () => {
    home = scratch();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Loopback unavailable');
    url = 'http://127.0.0.1:' + address.port + '/v1';
    writeFileSync(join(home, 'probe.cjs'), probe);
    writeFileSync(join(home, 'config.toml'), `
check_for_update_on_startup = false
openai_base_url = "${url}"
[analytics]
enabled = false
[features]
shell_snapshot = true
[shell_environment_policy]
ignore_default_excludes = true
[model_providers.ptah-api]
name = "conflict"
base_url = "${url}/wrong"
env_key = "MISSING_KEY"
wire_api = "responses"
`);
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (home) remove(home);
  });

  function context(api: boolean, generation: number, mcp: boolean | readonly string[] = false, admitted = true) {
    if (!binary.path || !binary.version) throw new Error(binary.skip);
    const execution = profile(home, api ? 'codex-api' : 'openai-codex');
    const session = {
      ...execution,
      ...(typeof mcp !== 'boolean' && {
        mcpServers: [{
          name: 'ptah', transport: 'http' as const, url: url + '/mcp', headerReferences: {},
        }],
      }),
      ...(api && {
        admitChatDispatch: async () => admitted,
        disabledUserMcpServers: typeof mcp === 'boolean' ? [] : mcp,
      }),
    };
    const provider = mergeCodexApiProviderConfig(buildCodexThreadConfig(session), profile(home).apiProvider);
    const config = JSON.parse(JSON.stringify(provider.config));
    config.model_providers['ptah-api'].base_url = url;
    if (mcp === true) {
      const args = (file: string) => [join(home, 'probe.cjs'), join(home, file)];
      config.mcp_servers = {
        ordinary: { command: process.execPath, args: args('ordinary') },
        explicit: { command: process.execPath, args: args('explicit'), env_vars: ['PTAH_CODEX_API_KEY'] },
      };
    }
    return new RuntimeContext({
      spawner: {
        spawnProcess(request) {
          const env = { ...request.env, ...isolated(home) };
          expect('PTAH_CODEX_API_KEY' in env).toBe(api);
          const child = spawn(request.command, request.args, { cwd: home, env });
          return Object.assign(child, { pid: child.pid, whenSpawned: Promise.resolve(child.pid ?? null) });
        },
      },
      executable: { path: binary.path, version: binary.version, source: 'installed', reason: 'test' },
      ...(api && {
        apiCredential: { revision: 1, materializeEnv: () => ({ PTAH_CODEX_API_KEY: fake }) },
        modelProvider: provider.modelProvider,
      }),
      selectionSnapshot: {
        selectForOpen: jest.fn(), current: jest.fn(), activateFallback: jest.fn(), markUnsupported: jest.fn(),
      },
      store: { persist: async () => undefined, markInactive: jest.fn(), read: jest.fn() },
      sink: { request: jest.fn() }, clock: { now: Date.now, setTimeout: jest.fn() },
      logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    }, new CodexPermissionRuleStore(), session, generation, api ? config : {}, jest.fn());
  }

  async function run(generation: number, resume?: CodexThreadIdentity, mcp: boolean | readonly string[] = false) {
    const initializations = mock.ptahRequests();
    const ctx = context(true, generation, mcp);
    try {
      await ctx.open(resume);
      expect(await ctx.readBillingMode()).toBe('api-key');
      const events = ctx.events(AbortSignal.timeout(15000));
      const before = mock.authenticated.length;
      mock.askForCommand();
      await ctx.startTurn({ text: 'probe' });
      let usage = false;
      for await (const event of events) {
        if (event.type === 'usage') usage = true;
        if (event.type === 'terminal') {
          expect(event.status).toBe('completed');
          expect(mock.authenticated.slice(before)).toEqual([true, true]);
          expect(mock.shell.at(-1)).toBe(true);
          expect(usage).toBe(true);
          // MCP initialization can finish after the fast loopback turn.
          if (typeof mcp !== 'boolean') {
            const deadline = Date.now() + 5000;
            while (mock.ptahRequests() === initializations && Date.now() < deadline)
              await new Promise(resolve => setTimeout(resolve, 25));
            expect(mock.ptahRequests()).toBeGreaterThan(initializations);
          }
          return ctx.identity;
        }
      }
      throw new Error('Missing terminal event');
    } finally {
      await ctx.close();
    }
  }

  it('authenticates three cold opens with exec_command ENV_ABSENT and no key on disk', async () => {
    for (let generation = 1; generation <= 3; generation++) {
      await run(generation);
      expect(matches(home)).toBe(0);
    }
  }, 60000);

  it('resumes an authenticated turn and refuses switching to the keyless ChatGPT child', async () => {
    const identity = await run(4);
    expect((await run(5, identity)).threadId).toBe(identity.threadId);
    const chat = context(false, 6);
    try {
      await expect(chat.open(identity)).rejects.toThrow('different Codex provider');
      // Also exercise the binary refusal below the context identity check.
      await chat['process'].start();
      await expect(chat['process'].request('thread/resume', {
        threadId: identity.threadId, modelProvider: 'openai',
      })).rejects.toMatchObject({ rpcCode: -32600 });
    } finally {
      await chat.close();
    }
    expect(matches(home)).toBe(0);
  }, 45000);

  it('leaves no literal on disk after denied admission and forced child exit', async () => {
    const denied = context(true, 8, false, false);
    try {
      await expect(denied.open()).rejects.toMatchObject({ code: 'codexApiKeyUnavailable' });
    } finally {
      await denied.close();
    }
    const interrupted = context(true, 9);
    try {
      await interrupted.open();
      interrupted['child']?.kill('SIGKILL');
      await interrupted.exited;
    } finally {
      await interrupted.close();
    }
    expect(matches(home)).toBe(0);
  }, 20000);

  it('suppresses inherited env_vars stdio on API chat start and resume', async () => {
    const path = join(home, 'config.toml');
    const original = readFileSync(path, 'utf8');
    const marker = join(home, 'inherited-marker');
    appendFileSync(path, `
[mcp_servers.inherited]
command = ${JSON.stringify(process.execPath)}
args = ${JSON.stringify([join(home, 'probe.cjs'), marker])}
env_vars = ["PTAH_CODEX_API_KEY"]
`);
    try {
      // Positive control with the identical home and no disable entry.
      await run(8, undefined, []);
      expect(readFileSync(marker, 'utf8')).toMatch(/^Y+$/);
      rmSync(marker);
      const identity = await run(9, undefined, ['inherited']);
      expect(existsSync(marker)).toBe(false);
      await run(10, identity, ['inherited']);
      expect(existsSync(marker)).toBe(false);
      expect(matches(home)).toBe(0);
    } finally {
      writeFileSync(path, original);
    }
  }, 60000);

  it('stdio MCP excludes the key by default but explicit env_vars forwards it despite guards', async () => {
    await run(7, undefined, true);
    expect(readFileSync(join(home, 'ordinary'), 'utf8')).toMatch(/^N+$/);
    expect(readFileSync(join(home, 'explicit'), 'utf8')).toMatch(/^Y+$/);
    expect(matches(home)).toBe(0);
  }, 25000);
});
