import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  hostLaunchRows,
  runMetadata,
  startHost,
  type HostRecord,
} from './bench-hosts';
import {
  launchElectronHost,
  type ElectronHost,
} from './transport/electron-host';
import {
  HostLaunchError,
  type HostExit,
  type LaunchedHost,
} from './transport/host-launcher';
import { McpHttpClient, workspaceBaseUrl } from './transport/mcp-client';
import { BenchHeldRealStateError } from './transport/real-state-guard';

jest.mock('@ptah-extension/platform-core', () => ({
  killProcessTree: jest.fn(),
}));

jest.mock('./transport/electron-host', () => ({
  ...jest.requireActual('./transport/electron-host'),
  launchElectronHost: jest.fn(),
  attachElectronHost: jest.fn(),
}));

const CRASH: HostExit = {
  kind: 'exited-early',
  exitCode: 3221226505,
  signal: null,
  detail: 'the host ended before stop() (exit code 0xC0000409 (3221226505))',
};
const CLEAN: HostExit = { kind: 'clean', exitCode: 0, signal: null };
const target = { host: 'cli-headless', electronMode: 'launch' } as const;

function fakeLaunched(): LaunchedHost {
  const client = new McpHttpClient({
    baseUrl: 'http://localhost:1/workspace/x',
  });
  jest
    .spyOn(client, 'listTools')
    .mockResolvedValue([{ name: 'ptah_search_files' }]);
  return {
    baseUrl: 'http://localhost:1/workspace/x',
    port: 1,
    pid: 42,
    ready: {
      port: 1,
      workspaceRoot: '/x',
      mcpToken: 'b'.repeat(43),
      mcpTokens: {},
      homedir: '/h',
      userDataPath: '/h/.ptah',
      dbPath: '/h/.ptah/state/ptah.sqlite',
    },
    tempHome: '/h',
    coldStartMs: 10,
    client,
    guardMode: 'hash',
    exitedEarly: () => undefined,
    stop: async () => ({
      exit: CLEAN,
      isolatedDbCreated: true,
      tempLeft: null,
      guard: { mode: 'hash', before: [], after: [] } as never,
    }),
  };
}

const crash = (): HostLaunchError =>
  new HostLaunchError(
    'bench host exited (code 3221226505) before ready; stderr: ',
    CRASH,
  );

describe('startHost', () => {
  it('retries a host that dies before ready once, logs each attempt and records the failure', async () => {
    const records: HostRecord[] = [];
    const lines: string[] = [];
    const launch = jest
      .fn()
      .mockRejectedValueOnce(crash())
      .mockResolvedValueOnce(fakeLaunched());

    const host = await startHost(
      target,
      '/corpus/attrs',
      'polyglot python-attrs',
      records,
      null,
      (line) => lines.push(line),
      launch,
    );
    await host.stop();

    expect(launch).toHaveBeenCalledTimes(2);
    expect(lines[0]).toBe(
      '[host] polyglot python-attrs starting on /corpus/attrs',
    );
    expect(
      lines.some((line) =>
        line.includes(
          'failed before ready (attempt 1): exited-early, exit 3221226505',
        ),
      ),
    ).toBe(true);
    expect(lines.some((line) => line.endsWith('(retry 1)'))).toBe(true);
    expect(records[0]).toMatchObject({ started: true, exit: CLEAN });
    expect(records[0].launchFailures).toHaveLength(1);
    const rows = hostLaunchRows(records);
    expect(rows).toEqual([
      expect.objectContaining({
        scenario: 'host-launch:polyglot python-attrs',
        tool: 'bench-host',
        pass: true,
      }),
    ]);
    expect(rows[0].detail).toContain('started after a retry');
    expect(runMetadata(records).hostExit.detail).toContain(
      'polyglot python-attrs launch attempt 1: exited-early, exit 3221226505',
    );
  });

  it('rethrows after the retry also dies, and the record says it never started', async () => {
    const records: HostRecord[] = [];
    const launch = jest.fn().mockRejectedValue(crash());

    await expect(
      startHost(
        target,
        '/corpus',
        'lifecycle',
        records,
        null,
        () => undefined,
        launch,
      ),
    ).rejects.toBeInstanceOf(HostLaunchError);

    expect(launch).toHaveBeenCalledTimes(2);
    expect(records[0]).toMatchObject({ started: false, exit: CRASH });
    expect(hostLaunchRows(records)[0]).toMatchObject({ pass: false });
    expect(hostLaunchRows(records)[0].detail).toContain('never started');
  });

  it('does not retry an error that is not a launch failure', async () => {
    const launch = jest.fn().mockRejectedValue(new Error('guard tripped'));
    await expect(
      startHost(target, '/corpus', 'main', [], null, () => undefined, launch),
    ).rejects.toThrow('guard tripped');
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('stops a host whose tools/list fails after launch, records it and retries once', async () => {
    const records: HostRecord[] = [];
    const broken = fakeLaunched();
    jest
      .spyOn(broken.client, 'listTools')
      .mockRejectedValue(new Error('tools/list transport error TIMEOUT'));
    const stopBroken = jest.spyOn(broken, 'stop');
    const launch = jest
      .fn()
      .mockResolvedValueOnce(broken)
      .mockResolvedValueOnce(fakeLaunched());

    const host = await startHost(
      target,
      '/corpus',
      'main',
      records,
      null,
      () => undefined,
      launch,
    );
    await host.stop();

    expect(stopBroken).toHaveBeenCalledTimes(1);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(records[0].launchFailures[0].message).toContain(
      'tools/list failed after the host was ready: tools/list transport error TIMEOUT',
    );
    expect(records[0].started).toBe(true);
  });

  it('lets a guard error from that cleanup stop win, with no retry', async () => {
    const guard = new BenchHeldRealStateError([
      { pid: 9, name: 'node.exe', path: 'C:/Users/u/.ptah/state/ptah.sqlite' },
    ]);
    const broken = fakeLaunched();
    jest
      .spyOn(broken.client, 'listTools')
      .mockRejectedValue(new Error('bad body'));
    jest.spyOn(broken, 'stop').mockRejectedValue(guard);
    const launch = jest.fn().mockResolvedValue(broken);

    await expect(
      startHost(target, '/corpus', 'main', [], null, () => undefined, launch),
    ).rejects.toBe(guard);
    expect(guard.cause).toEqual(new Error('bad body'));
    expect(launch).toHaveBeenCalledTimes(1);
  });
});

describe('startHost callerFor on the Electron host', () => {
  // Each root the bench serves needs its own credential: a binding carries one
  // root, so a client for a second root must send that root's token or the
  // gate answers HTTP 401.
  const CORPUS = '/corpus';
  const EXTRA_ROOT = '/corpus/scenario9';
  const OWN_TOKEN = 'o'.repeat(43);
  const EXTRA_TOKEN = 'e'.repeat(43);
  const electronTarget = { host: 'electron', electronMode: 'launch' } as const;

  let server: http.Server;
  let port: number;
  let seen: {
    path: string;
    authorization: string | undefined;
    host: string | undefined;
  }[];

  beforeEach(async () => {
    seen = [];
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        seen.push({
          path: req.url ?? '',
          authorization: req.headers.authorization,
          host: req.headers.host,
        });
        const { id } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          id: number;
        };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: 'ok' }] },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, () => resolve());
    });
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    jest.mocked(launchElectronHost).mockReset();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  function fakeElectron(): ElectronHost {
    // An explicit loopback address, as attach mode produces: a client for a
    // second root must keep it and not fall back to `localhost`.
    const client = new McpHttpClient({
      baseUrl: workspaceBaseUrl(port, CORPUS, '127.0.0.1'),
      token: OWN_TOKEN,
    });
    jest
      .spyOn(client, 'listTools')
      .mockResolvedValue([{ name: 'ptah_search_files' }]);
    return {
      host: 'electron',
      mode: 'launch',
      baseUrl: workspaceBaseUrl(port, CORPUS, '127.0.0.1'),
      port,
      portSource: 'log-file',
      pid: 7,
      coldStartMs: 11,
      dbPath: '/h/.ptah/state/ptah.sqlite',
      client,
      mcpTokens: { [CORPUS]: OWN_TOKEN, [EXTRA_ROOT]: EXTRA_TOKEN },
      guardMode: 'hash',
      suiteNaReason: () => null,
      stop: async () => ({
        mode: 'launch',
        exit: CLEAN,
        isolatedDbCreated: true,
        tempLeft: null,
        guard: { mode: 'hash', before: [], after: [] } as never,
      }),
    };
  }

  it('sends the extra root its own token from electron.mcpTokens', async () => {
    jest.mocked(launchElectronHost).mockResolvedValue(fakeElectron());

    const host = await startHost(
      electronTarget,
      CORPUS,
      'main',
      [],
      null,
      () => undefined,
      undefined,
      [EXTRA_ROOT],
    );
    const outcome = await host.callerFor(EXTRA_ROOT).callTool('ptah_grep', {
      pattern: 'x',
    });
    await host.stop();

    expect(outcome).toMatchObject({ kind: 'result', text: 'ok' });
    expect(seen).toHaveLength(1);
    expect(seen[0].path).toBe(`/workspace/${encodeURIComponent(EXTRA_ROOT)}`);
    expect(seen[0].authorization).toBe(`Bearer ${EXTRA_TOKEN}`);
    // The address of the host, not `localhost`: no credential may reach
    // another loopback listener on the same port.
    expect(seen[0].host).toBe(`127.0.0.1:${port}`);
    expect(jest.mocked(launchElectronHost).mock.calls[0][0]).toMatchObject({
      extraWorkspaceRoots: [EXTRA_ROOT],
    });
  });

  it('reuses the keep-alive client for the host own root', async () => {
    const electron = fakeElectron();
    jest.mocked(launchElectronHost).mockResolvedValue(electron);

    const host = await startHost(
      electronTarget,
      CORPUS,
      'main',
      [],
      null,
      () => undefined,
      undefined,
      [EXTRA_ROOT],
    );
    const caller = host.callerFor(CORPUS);
    await host.stop();

    expect(caller).toBe(electron.client);
  });

  it('sends no credential for a root the app minted none for', async () => {
    jest.mocked(launchElectronHost).mockResolvedValue(fakeElectron());

    const host = await startHost(
      electronTarget,
      CORPUS,
      'main',
      [],
      null,
      () => undefined,
      undefined,
      [EXTRA_ROOT],
    );
    await host.callerFor('/corpus/unknown').callTool('ptah_grep', {
      pattern: 'x',
    });
    await host.stop();

    expect(seen[0].authorization).toBeUndefined();
  });
});

describe('runMetadata temp folders', () => {
  it('records a temp folder that could not be removed in the host exit detail, and the run continues', () => {
    const record = {
      label: 'main',
      workspaceRoot: '/w',
      exit: { kind: 'killed' as const, exitCode: 1, signal: null },
      guard: null,
      guardMode: 'hash' as const,
      launchFailures: [],
      started: true,
      tempLeft: 'temp folder left: /tmp/home: EBUSY',
    };
    const meta = runMetadata([record]);
    expect(meta.hostExit.kind).toBe('killed');
    expect(meta.hostExit.detail).toContain(
      'main: temp folder left: /tmp/home: EBUSY',
    );
  });
});
