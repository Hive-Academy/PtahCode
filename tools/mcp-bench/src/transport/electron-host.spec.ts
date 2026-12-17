import * as http from 'node:http';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ATTACH_MODE_NA_REASON,
  attachElectronHost,
  BENCH_TEMP_HOME_PREFIX,
  ELECTRON_TOKEN_ENV,
  ELECTRON_URL_ENV,
  launchElectronHost,
  parseAttachUrl,
  parseBenchCredentials,
  readAppOutput,
  redactBenchCredentials,
  REDACTED_CREDENTIALS,
  suiteNaReason,
  waitForBenchCredentials,
  type ElectronHost,
} from './electron-host';

// Every launch runs the guard's open-handle probe (about 1 s on win32).
jest.setTimeout(60_000);

/**
 * A stand-in for the built Electron main entry, run under node as the
 * "Electron binary": it takes the same argv (`main.mjs --user-data-dir=… <ws>`),
 * reads `ptah.mcpPort` from `<userData>/config.json` as the app does, and logs
 * the server's start line where the production app does (a log file), or on
 * stdout, or not at all.
 */
const FIXTURE_APP = String.raw`
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mode = process.env.FIXTURE_MODE || 'log-file';
if (mode === 'single-instance') process.exit(0);
const userData = process.argv.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
const workspace = process.argv[process.argv.length - 1];
const config = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
const line = (port) => '[INFO] CodeExecutionMCP server started on http://localhost:' + port + '\n';
// What issueBenchMcpCredentials logs: one privileged token per requested root.
const roots = JSON.parse(process.env.PTAH_BENCH_MCP_ROOTS || '[]');
const tokens = {};
roots.forEach((root, i) => { tokens[root] = 'tok-' + i + '-' + Buffer.from(root).toString('hex').slice(-12); });
const credLine = mode === 'no-credentials'
  ? ''
  : mode === 'bad-credentials'
    ? '[INFO] CodeExecutionMCP bench credentials: {"/a":"tok-deadbeef","/b":7}\n'
    : mode === 'cred-failed'
      ? '[WARN] CodeExecutionMCP bench credentials failed: MCP_CALLER_CREDENTIALS is not registered\n'
      : '[INFO] CodeExecutionMCP bench credentials: ' + JSON.stringify(tokens) + '\n';
if (mode === 'desktop-port') {
  fs.mkdirSync(path.join(userData, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(userData, 'logs', 'Ptah Electron-2026-10-06.log'), line(51820));
  setInterval(() => {}, 1000);
} else {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const msg = JSON.parse(body);
      let result;
      if (msg.method === 'tools/list') result = { tools: [{ name: 'fx_env' }] };
      else result = { content: [{ type: 'text', text: JSON.stringify({
        argv: process.argv.slice(2), home: os.homedir(), nodeEnv: process.env.NODE_ENV,
        dbPath: process.env.PTAH_DB_PATH, configuredPort: config.ptah.mcpPort, userData, workspace,
        authorization: req.headers['authorization'] || null,
        benchRoots: process.env.PTAH_BENCH_MCP_ROOTS || null }) }] };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
  });
  server.listen(config.ptah.mcpPort, 'localhost', () => {
    fs.mkdirSync(path.dirname(process.env.PTAH_DB_PATH), { recursive: true });
    fs.writeFileSync(process.env.PTAH_DB_PATH, '');
    const port = server.address().port;
    if (mode === 'stdout' || mode === 'bad-credentials' || mode === 'cred-failed') process.stdout.write('boot noise\n' + line(port) + credLine);
    else setTimeout(() => {
      fs.mkdirSync(path.join(userData, 'logs'), { recursive: true });
      fs.appendFileSync(path.join(userData, 'logs', 'Ptah Electron-2026-10-06.log'), '[x] other\n' + line(port) + credLine);
    }, 200);
  });
}
`;

describe('suiteNaReason', () => {
  it('refuses the state-writing suites in attach mode only', () => {
    expect(suiteNaReason('attach', 'memory')).toBe(ATTACH_MODE_NA_REASON);
    expect(suiteNaReason('attach', 'lifecycle')).toBe(ATTACH_MODE_NA_REASON);
    expect(suiteNaReason('attach', 'retrieval')).toBeNull();
    expect(suiteNaReason('launch', 'memory')).toBeNull();
    expect(suiteNaReason('launch', 'lifecycle')).toBeNull();
    expect(ATTACH_MODE_NA_REASON).toBe('attach mode never writes to a user DB');
  });
});

describe('parseAttachUrl', () => {
  it('accepts a loopback http URL with a port and keeps its address', () => {
    expect(parseAttachUrl('http://localhost:51820')).toEqual({
      host: 'localhost',
      port: 51820,
    });
    expect(parseAttachUrl('http://127.0.0.1:6000/')).toEqual({
      host: '127.0.0.1',
      port: 6000,
    });
    expect(parseAttachUrl('http://[::1]:6001')).toEqual({
      host: '[::1]',
      port: 6001,
    });
  });

  it.each([
    ['https://localhost:51820', /loopback http URL/],
    ['http://example.com:51820', /loopback http URL/],
    ['http://localhost', /carries no port/],
    ['not a url', /is not a URL/],
  ])('rejects %s', (raw, message) => {
    expect(() => parseAttachUrl(raw)).toThrow(message);
  });
});

describe('attachElectronHost', () => {
  let server: http.Server;
  let port: number;
  let listCalls: number;
  let seenAuth: string | undefined;

  beforeEach(async () => {
    listCalls = 0;
    seenAuth = undefined;
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        const msg = JSON.parse(body) as { id: number; method: string };
        if (msg.method === 'tools/list') listCalls += 1;
        seenAuth = req.headers['authorization'];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } }),
        );
      });
    });
    await new Promise<void>((done) => server.listen(0, 'localhost', done));
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    delete process.env[ELECTRON_URL_ENV];
    delete process.env[ELECTRON_TOKEN_ENV];
    await new Promise<void>((done) => server.close(() => done()));
  });

  it('targets PTAH_BENCH_ELECTRON_URL, applies no guard and refuses state-writing suites', async () => {
    process.env[ELECTRON_URL_ENV] = `http://localhost:${port}`;
    process.env[ELECTRON_TOKEN_ENV] = 'attach-token';
    const host = await attachElectronHost({ workspaceRoot: 'D:\\corpus' });

    expect(seenAuth).toBe('Bearer attach-token');
    expect(host.mcpTokens).toEqual({ 'D:\\corpus': 'attach-token' });
    expect(host.mode).toBe('attach');
    expect(host.portSource).toBe('attach-url');
    expect(host.host).toBe('electron');
    expect(host.baseUrl).toBe(
      `http://localhost:${port}/workspace/${encodeURIComponent('D:\\corpus')}`,
    );
    expect(host.guardMode).toBe('not-applied');
    expect(host.pid).toBeNull();
    expect(host.coldStartMs).toBeNull();
    expect(host.suiteNaReason('memory')).toBe(ATTACH_MODE_NA_REASON);
    expect(host.suiteNaReason('lifecycle')).toBe(ATTACH_MODE_NA_REASON);
    expect(host.suiteNaReason('retrieval')).toBeNull();
    expect(listCalls).toBe(1);

    expect(await host.stop()).toEqual({ mode: 'attach' });
    // The user's app is left running.
    expect(server.listening).toBe(true);
  });

  it('keeps the address of the URL, so the credential reaches that listener', async () => {
    // `localhost` can resolve to another loopback listener on the same port,
    // and the first probe already carries the credential (TASK_2026_2498).
    const explicit = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        const msg = JSON.parse(body) as { id: number };
        seenAuth = req.headers['authorization'];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } }),
        );
      });
    });
    await new Promise<void>((done) => explicit.listen(0, '127.0.0.1', done));
    const explicitPort = (explicit.address() as { port: number }).port;

    try {
      const host = await attachElectronHost({
        workspaceRoot: '/w',
        url: `http://127.0.0.1:${explicitPort}`,
        token: 'attach-token',
      });
      expect(host.baseUrl).toBe(
        `http://127.0.0.1:${explicitPort}/workspace/${encodeURIComponent('/w')}`,
      );
      expect(seenAuth).toBe('Bearer attach-token');
      await host.stop();
    } finally {
      await new Promise<void>((done) => explicit.close(() => done()));
    }
  });

  it('requires the URL', async () => {
    await expect(attachElectronHost({ workspaceRoot: '/w' })).rejects.toThrow(
      ELECTRON_URL_ENV,
    );
  });

  it('requires a caller credential and never asks the app to log one', async () => {
    const attach = attachElectronHost({
      workspaceRoot: '/w',
      url: `http://localhost:${port}`,
    });

    await expect(attach).rejects.toThrow(ELECTRON_TOKEN_ENV);
    await expect(attach).rejects.toThrow(/HTTP 401/);
    await expect(attach).rejects.toThrow(/never prints a credential/);
    expect(listCalls).toBe(0);
  });

  it('fails when nothing answers there', async () => {
    const dead = port;
    await new Promise<void>((done) => server.close(() => done()));
    server = http.createServer();
    await new Promise<void>((done) => server.listen(0, 'localhost', done));

    await expect(
      attachElectronHost({
        workspaceRoot: '/w',
        url: `http://localhost:${dead}`,
        token: 'attach-token',
      }),
    ).rejects.toThrow(/no Ptah MCP answers/);
  });
});

describe('launchElectronHost', () => {
  let root: string;
  let realHome: string;
  let workspace: string;
  let appEntry: string;
  const launched: ElectronHost[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'mcp-bench-electron-spec-'));
    realHome = join(root, 'real-home');
    workspace = join(root, 'workspace');
    appEntry = join(root, 'fixture-main.cjs');
    await mkdir(join(realHome, '.ptah', 'state'), { recursive: true });
    await mkdir(workspace, { recursive: true });
    await writeFile(join(realHome, '.ptah', 'state', 'ptah.sqlite'), 'real-db');
    await writeFile(appEntry, FIXTURE_APP);
  });

  afterEach(async () => {
    delete process.env['FIXTURE_MODE'];
    for (const host of launched.splice(0)) {
      await host.stop().catch(() => undefined);
    }
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  });

  const launch = async (
    extra: {
      readonly extraWorkspaceRoots?: readonly string[];
      readonly bootTimeoutMs?: number;
    } = {},
  ): Promise<ElectronHost> => {
    const host = await launchElectronHost({
      workspaceRoot: workspace,
      appEntry,
      electronBinary: process.execPath,
      realHome,
      bootTimeoutMs: extra.bootTimeoutMs ?? 20_000,
      stopTimeoutMs: 2_000,
      guard: { ci: false, preSampleMs: 50 },
      ...(extra.extraWorkspaceRoots === undefined
        ? {}
        : { extraWorkspaceRoots: extra.extraWorkspaceRoots }),
    });
    launched.push(host);
    return host;
  };

  const seen = async (
    host: ElectronHost,
  ): Promise<{
    argv: string[];
    home: string;
    nodeEnv: string;
    dbPath: string;
    configuredPort: number;
    userData: string;
    workspace: string;
    authorization: string | null;
    benchRoots: string | null;
  }> => {
    const outcome = await host.client.callTool('fx_env', {});
    if (outcome.kind !== 'result')
      throw new Error(`unexpected ${outcome.kind}`);
    return JSON.parse(outcome.text);
  };

  it('launches isolated on an OS-assigned port read from the log file', async () => {
    const host = await launch();
    const app = await seen(host);

    expect(host.mode).toBe('launch');
    expect(host.portSource).toBe('log-file');
    expect(host.guardMode).toBe('hash');
    expect(host.coldStartMs).toBeGreaterThan(0);
    expect([51820, 51821, 51822]).not.toContain(host.port);
    expect(app.configuredPort).toBe(0);
    expect(app.nodeEnv).toBe('production');
    expect(app.workspace).toBe(workspace);
    expect(app.argv).toEqual([`--user-data-dir=${app.userData}`, workspace]);
    expect(app.userData.startsWith(tmpdir())).toBe(true);
    expect(app.home.startsWith(tmpdir())).toBe(true);
    expect(app.userData.startsWith(app.home)).toBe(true);
    expect(app.dbPath.startsWith(app.home)).toBe(true);
    expect(app.home.startsWith(realHome)).toBe(false);
    expect(host.suiteNaReason('memory')).toBeNull();

    const report = await host.stop();
    if (report.mode !== 'launch') throw new Error('expected launch');
    expect(report.isolatedDbCreated).toBe(true);
    expect(report.guard.mode).toBe('hash');
    await expect(stat(app.home)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reads the start line from stdout when the app echoes to the console', async () => {
    process.env['FIXTURE_MODE'] = 'stdout';
    const host = await launch();

    expect(host.portSource).toBe('output');
    expect((await seen(host)).configuredPort).toBe(0);
    await host.stop();
  });

  it('refuses a launch the single-instance lock ended', async () => {
    process.env['FIXTURE_MODE'] = 'single-instance';

    await expect(launch()).rejects.toThrow(
      /exited \(code 0\) before its MCP came up.*single-instance lock/,
    );
  });

  it('refuses a launch that landed on the desktop MCP port', async () => {
    process.env['FIXTURE_MODE'] = 'desktop-port';

    await expect(launch()).rejects.toThrow(/bound the desktop MCP port 51820/);
  });

  it('names the build step when the app entry is missing', async () => {
    await expect(
      launchElectronHost({
        workspaceRoot: workspace,
        appEntry: join(root, 'absent.mjs'),
        electronBinary: process.execPath,
      }),
    ).rejects.toThrow(/nx build-dev ptah-electron/);
  });

  it('asks the app for a token per root and sends its own on every call', async () => {
    const second = join(root, 'second-root');
    const host = await launch({ extraWorkspaceRoots: [second] });
    const app = await seen(host);

    // The app was told both roots, through PTAH_BENCH_MCP_ROOTS.
    expect(JSON.parse(app.benchRoots ?? '[]')).toEqual([workspace, second]);
    expect(Object.keys(host.mcpTokens)).toEqual([workspace, second]);
    expect(host.mcpTokens[workspace]).toMatch(/^tok-/);
    expect(host.mcpTokens[second]).toMatch(/^tok-/);
    expect(host.mcpTokens[second]).not.toBe(host.mcpTokens[workspace]);
    // The keep-alive client carries the token for the host's own root.
    expect(app.authorization).toBe(`Bearer ${host.mcpTokens[workspace]}`);
  });

  it('names the own root once when it is also passed as an extra', async () => {
    const host = await launch({ extraWorkspaceRoots: [workspace] });

    expect(JSON.parse((await seen(host)).benchRoots ?? '[]')).toEqual([
      workspace,
    ]);
    expect(Object.keys(host.mcpTokens)).toEqual([workspace]);
  });

  it('refuses a launch whose app printed no credentials, without quoting one', async () => {
    process.env['FIXTURE_MODE'] = 'no-credentials';

    await expect(launch({ bootTimeoutMs: 5_000 })).rejects.toThrow(
      /printed no bench credentials within 5000 ms.*HTTP 401/s,
    );
  });

  it('keeps a token out of the boot diagnostic it quotes', async () => {
    // An unusable line, printed on stdout with a real-looking token: the wait
    // times out and the message quotes the output tail the line went through.
    process.env['FIXTURE_MODE'] = 'bad-credentials';

    const error = await launch({ bootTimeoutMs: 5_000 }).then(
      () => new Error('expected the launch to be refused'),
      (reason: unknown) => reason as Error,
    );

    expect(error.message).toMatch(/printed no bench credentials/);
    expect(error.message).toContain('boot noise');
    expect(error.message).not.toContain('tok-deadbeef');
  });

  it('refuses at once when the app reports why it issued nothing', async () => {
    process.env['FIXTURE_MODE'] = 'cred-failed';
    const started = Date.now();

    await expect(launch({ bootTimeoutMs: 30_000 })).rejects.toThrow(
      /issued no bench credentials: MCP_CALLER_CREDENTIALS is not registered/,
    );
    // The reason arrives with the port line, long before the 30 s deadline.
    expect(Date.now() - started).toBeLessThan(25_000);
  });
});

describe('parseBenchCredentials', () => {
  const line = (json: string): string =>
    `[INFO] CodeExecutionMCP bench credentials: ${json}\nnext line\n`;

  it('reads the token map out of a log line', () => {
    expect(parseBenchCredentials(line('{"/a":"t1","/b":"t2"}'))).toEqual({
      '/a': 't1',
      '/b': 't2',
    });
  });

  it.each([
    ['no line at all', 'nothing here'],
    ['an empty map', line('{}')],
    ['an empty token', line('{"/a":""}')],
    ['a token that is not a string', line('{"/a":5}')],
    ['an array', line('[]')],
    ['broken JSON', line('{"/a":')],
  ])('treats %s as absent', (_name, text) => {
    expect(parseBenchCredentials(text)).toBeNull();
  });
});

describe('BENCH_TEMP_HOME_PREFIX', () => {
  it('matches the literal the app guards on', () => {
    // `isBenchTempHome` in
    // apps/ptah-electron/src/activation/bench-mcp-credentials.ts refuses to
    // mint unless the home carries this prefix. A library boundary stops the
    // app from importing this constant, so its spec pins the same literal.
    expect(BENCH_TEMP_HOME_PREFIX).toBe('ptah-mcp-bench-electron-');
  });
});

describe('readAppOutput', () => {
  const CRED = 'CodeExecutionMCP bench credentials: ';

  it('keeps a complete credential line out of the tail and parses it', () => {
    const output = readAppOutput();

    output.push('boot noise\n');
    output.push(`[INFO] ${CRED}{"/a":"secret-one"}\n`);
    output.push(
      '[INFO] CodeExecutionMCP server started on http://localhost:7001\n',
    );

    expect(output.credentials()).toEqual({ '/a': 'secret-one' });
    expect(output.port()).toBe(7001);
    expect(output.safeTail()).not.toContain('secret-one');
    expect(output.safeTail()).toContain('boot noise');
  });

  it('holds back a token that arrives split over two chunks', () => {
    const output = readAppOutput();

    output.push(`[INFO] ${CRED}{"/a":"secr`);
    // The deadline could pass here, with half the line still pending.
    expect(output.credentials()).toBeNull();
    expect(output.safeTail()).not.toContain('secr');
    expect(output.safeTail()).toContain(`${CRED}${REDACTED_CREDENTIALS}`);

    output.push('et-one"}\n');
    expect(output.credentials()).toEqual({ '/a': 'secret-one' });
    expect(output.safeTail()).not.toContain('secret-one');
  });

  it('drops a credential line the tail limit would cut', () => {
    const output = readAppOutput(40);

    output.push(`[INFO] ${CRED}{"/a":"secret-one"}\n`);
    output.push('a line that pushes the tail past its limit\n');

    // Without line buffering the slice would leave `…ret-one"}` behind.
    expect(output.safeTail()).not.toContain('ret-one');
    expect(output.credentials()).toEqual({ '/a': 'secret-one' });
  });

  it('drops a malformed credential line instead of keeping its token', () => {
    const output = readAppOutput();

    output.push(`[INFO] ${CRED}{"/a":"secret-one","/b":7}\n`);

    expect(output.credentials()).toBeNull();
    expect(output.safeTail()).not.toContain('secret-one');
  });

  it('reads the failure line the app logs when it issues nothing', () => {
    const output = readAppOutput();

    output.push(
      '[WARN] CodeExecutionMCP bench credentials failed: MCP_CALLER_CREDENTIALS is not registered\n',
    );

    expect(output.credentialsFailure()).toBe(
      'MCP_CALLER_CREDENTIALS is not registered',
    );
    expect(output.credentials()).toBeNull();
  });

  it('keeps a launcher note and the ordinary output', () => {
    const output = readAppOutput();

    output.push('first\n');
    output.note('\nchild error: ENOENT\n');

    expect(output.safeTail()).toContain('first');
    expect(output.safeTail()).toContain('child error: ENOENT');
  });
});

describe('waitForBenchCredentials', () => {
  const never = (): null => null;

  const wait = (
    over: Partial<Parameters<typeof waitForBenchCredentials>[0]>,
  ): Promise<Readonly<Record<string, string>>> =>
    waitForBenchCredentials({
      tempHome: join(tmpdir(), 'mcp-bench-absent-home'),
      timeoutMs: 200,
      roots: ['/a'],
      fromOutput: never,
      failureFromOutput: never,
      outputTail: () => 'tail',
      exitCode: () => undefined,
      ...over,
    });

  it('returns the map when it covers every requested root', async () => {
    await expect(
      wait({
        roots: ['/a', '/b'],
        fromOutput: () => ({ '/a': 't1', '/b': 't2' }),
      }),
    ).resolves.toEqual({ '/a': 't1', '/b': 't2' });
  });

  it('names the roots a short map misses, and no token', async () => {
    const failed = await wait({
      roots: ['/a', '/b', '/c'],
      fromOutput: () => ({ '/a': 'secret-one' }),
    }).catch((reason: unknown) => reason as Error);

    expect(failed.message).toMatch(
      /no bench credential for 2 of 3 roots: \/b, \/c/,
    );
    expect(failed.message).not.toContain('secret-one');
  });

  it('fails at once on the failure line, well before the deadline', async () => {
    const started = Date.now();

    await expect(
      wait({
        timeoutMs: 30_000,
        failureFromOutput: () => 'PTAH_BENCH_MCP_ROOTS is not JSON',
      }),
    ).rejects.toThrow(
      /issued no bench credentials: PTAH_BENCH_MCP_ROOTS is not JSON/,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('reports an app that exited during the wait', async () => {
    await expect(wait({ exitCode: () => 1 })).rejects.toThrow(
      /exited \(code 1\) before it printed its bench credentials/,
    );
  });
});

describe('redactBenchCredentials', () => {
  it('removes every token map and keeps the rest of the text', () => {
    const text = [
      'boot noise',
      'CodeExecutionMCP bench credentials: {"/a":"secret-one"}',
      'CodeExecutionMCP server started on http://localhost:1234',
      'CodeExecutionMCP bench credentials: {"/b":"secret-two"}',
    ].join('\n');

    const safe = redactBenchCredentials(text);

    expect(safe).not.toContain('secret-one');
    expect(safe).not.toContain('secret-two');
    expect(safe).toContain('boot noise');
    expect(safe).toContain('http://localhost:1234');
    expect(
      safe.match(/CodeExecutionMCP bench credentials: \{<redacted>\}/g),
    ).toHaveLength(2);
  });

  it('leaves text with no credential line unchanged', () => {
    expect(redactBenchCredentials('plain output')).toBe('plain output');
  });
});
