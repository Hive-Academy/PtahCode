/**
 * McpImportService (issue #1503): the intent/secret plumbing between a CLI's
 * config and Ptah's own records.
 *
 * Every spec runs on a temp home, workspace, intent file and secret store. The
 * two expectations that carry the feature's acceptance criteria are asserted
 * directly: a literal credential lands in the secret store and NOWHERE in the
 * intent file, and a second import creates no second record.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  isMcpIntentServable,
  McpIntentPersistError,
  McpIntentStore,
  mcpIntentWorkspaceKey,
} from '@ptah-extension/harness-sync';
import {
  MCP_IMPORT_ALREADY_RECORDED_COPY,
  MCP_IMPORT_BLOCKER_COPY,
  MCP_IMPORT_ENTRY_CHANGED_COPY,
  MCP_IMPORT_ENTRY_FAILURE_COPY,
  MCP_IMPORT_MASK,
} from '@ptah-extension/shared';

import {
  GatewayServerSources,
  type GatewayRemoteEndpoint,
} from '../gateway/server-sources';
import {
  McpImportSecretStore,
  McpImportSecretUnavailableError,
  resolveMcpSecretReferences,
  type McpImportSecretSlots,
} from '../mcp-import-secrets';
import { CliMcpConfigScanner } from './cli-mcp-config.scanner';
import {
  McpImportService,
  McpImportWorkspaceError,
  type McpImportDeclaration,
} from './mcp-import.service';

/** A provider-key slot map that records what was written. */
function fakeSlots(): McpImportSecretSlots {
  const values = new Map<string, string>();
  return {
    getProviderKey: async (id) => values.get(id),
    setProviderKey: async (id, value) => {
      values.set(id, value);
    },
    deleteProviderKey: async (id) => {
      values.delete(id);
    },
  };
}

describe('McpImportService', () => {
  let root: string;
  let home: string;
  let workspace: string;
  let intentPath: string;
  let intents: McpIntentStore;
  let secrets: McpImportSecretStore;
  let scanner: CliMcpConfigScanner;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ptah-mcp-import-'));
    home = join(root, 'home');
    workspace = join(root, 'workspace');
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    intentPath = join(root, 'mcp-installed.json');
    intents = new McpIntentStore(intentPath);
    secrets = new McpImportSecretStore(fakeSlots());
    scanner = new CliMcpConfigScanner({
      workspaceRoot: workspace,
      homeDir: home,
      env: { PATH: '/usr/bin' },
      claudeConfigDirs: [],
    });
  });

  afterEach(() => {
    // Windows: a handle (indexer, antivirus) can outlive the test for a few
    // ms, so a single rmSync races with ENOTEMPTY.
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  const writeJson = (path: string, value: unknown): void => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify(value, null, 2));
  };

  const service = (
    declarations: () => Promise<
      readonly McpImportDeclaration[]
    > = async () => [],
  ) =>
    new McpImportService({
      intents,
      scannerFor: () => scanner,
      secrets,
      declarations,
    });

  /** Scan, then import every candidate into this workspace. */
  const importAll = async () => {
    const scan = await service().scan(workspace);
    return service().import(
      { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
      workspace,
    );
  };

  /** What the gateway serves from the intents of this spec. */
  const gatewaySources = () =>
    new GatewayServerSources({
      intents,
      secrets,
      capabilities: {
        resolve: async () =>
          ({
            approvedProjectMcpServers: [],
            deniedMcpServers: [],
          }) as never,
      },
      // An empty home: the CLI files of `home` must not add their own rows.
      homeDir: join(root, 'gateway-home'),
      env: { PATH: '/usr/bin' },
      readFile: () => null,
      mainCheckoutRoot: () => null,
    });

  /** The user's Allow in the Installed tab. */
  const approve = (serverKey: string): void => {
    const record = intents.approvalOf(serverKey, 'workspace', workspace);
    intents.setStdioApproval(serverKey, {
      scope: 'workspace',
      workspaceRoot: workspace,
      decision: 'approved',
      expectedFingerprint: record?.fingerprint,
      expectedRequestedAt: record?.requestedAt,
    });
  };

  const claudeFile = (): string => join(home, '.claude.json');
  const intentFileText = (): string => readFileSync(intentPath, 'utf-8');
  /** The canonical key the workspace's secret envelope is stored under. */
  const wsKey = (root: string = workspace): string =>
    mcpIntentWorkspaceKey(root);

  it('lists found servers with source, transport and masked values', async () => {
    writeJson(claudeFile(), {
      mcpServers: {
        acme: {
          command: 'npx',
          args: ['-y', 'acme'],
          env: { ACME_TOKEN: 'super-secret' },
        },
      },
    });

    const result = await service().scan(workspace);

    expect(result.servers).toHaveLength(1);
    const [row] = result.servers;
    expect(row).toMatchObject({
      serverKey: 'acme',
      provider: 'claude',
      transport: 'stdio',
      state: 'new',
      selectable: true,
      configPath: claudeFile(),
    });
    // SECURITY: the name crosses, the value does not.
    expect(row.display).toEqual({
      command: 'npx',
      args: ['-y', 'acme'],
      envNames: ['ACME_TOKEN'],
      headerNames: [],
    });
    expect(JSON.stringify(result)).not.toContain('super-secret');
  });

  it('badges servers Ptah already declares and hides blocked ones from import', async () => {
    writeJson(claudeFile(), {
      mcpServers: {
        acme: { url: 'https://acme.example.com/mcp' },
        blocked: {
          url: 'https://blocked.example.com/mcp',
          headers: { A: '${NOPE}' },
        },
      },
    });
    const withDeclaration = service(async () => [
      {
        serverKey: 'acme-other',
        config: { type: 'http', url: 'https://acme.example.com/mcp' },
      },
    ]);

    const result = await withDeclaration.scan(workspace);

    const acme = result.servers.find((row) => row.serverKey === 'acme');
    expect(acme?.duplicatesOf).toEqual(['acme-other']);
    expect(acme?.selectable).toBe(true);
    const blocked = result.servers.find((row) => row.serverKey === 'blocked');
    expect(blocked?.selectable).toBe(false);
    expect(blocked?.blockers.map((b) => b.code)).toEqual(['host-variable']);
  });

  it('records an imported stdio server that waits for approval', async () => {
    writeJson(claudeFile(), {
      mcpServers: { acme: { command: 'npx', args: ['-y', 'acme'] } },
    });

    expect(await importAll()).toMatchObject({ imported: 1, failed: 0 });

    const recorded = intents.listFor(workspace);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].serverKey).toBe('acme');
    expect(recorded[0].config).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'acme'],
    });
    expect(recorded[0].approval?.state).toBe('pending');
    expect(isMcpIntentServable(recorded[0])).toBe(false);
    expect((await gatewaySources().list(workspace)).endpoints).toEqual([]);

    approve('acme');
    const { endpoints } = await gatewaySources().list(workspace);
    expect(endpoints.map((row) => row.serverName)).toEqual(['acme']);
  });

  it('does not count its own source entry as a duplicate', async () => {
    const config = { type: 'http', url: 'https://acme.example.com/mcp' };
    writeJson(claudeFile(), { mcpServers: { acme: config } });
    const cursorFile = join(home, '.cursor', 'mcp.json');
    writeJson(cursorFile, { mcpServers: { acme: config } });
    const url = { type: 'http' as const, url: config.url };

    const result = await service(async () => [
      { serverKey: 'acme', config: url, configPath: claudeFile() },
      { serverKey: 'twin', config: url, configPath: claudeFile() },
    ]).scan(workspace);

    const duplicates = (provider: string) =>
      result.servers.find((row) => row.provider === provider)?.duplicatesOf;
    // The same key in another file, and another key in the same file, count.
    expect(duplicates('claude')).toEqual(['twin']);
    expect(duplicates('cursor')).toEqual(['acme', 'twin']);
  });

  it('keeps a literal credential out of the intent file', async () => {
    const SECRET = 'header-secret-value';
    writeJson(claudeFile(), {
      mcpServers: {
        acme: {
          url: 'https://acme.example.com/mcp',
          headers: { Authorization: `Bearer ${SECRET}` },
        },
      },
    });

    const scan = await service().scan(workspace);
    await service().import(
      { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
      workspace,
    );

    const recorded = intents.listFor(workspace);
    expect(recorded[0].config).toEqual({
      type: 'http',
      url: 'https://acme.example.com/mcp',
      headers: { Authorization: 'ptah-secret:header.Authorization' },
    });
    expect(intentFileText()).not.toContain(SECRET);
    const envelope = await secrets.read('acme', 'workspace', wsKey());
    expect(envelope.header).toEqual({ Authorization: `Bearer ${SECRET}` });
  });

  it('running Import twice creates no second record', async () => {
    writeJson(claudeFile(), {
      mcpServers: { acme: { command: 'npx', args: ['-y', 'acme'] } },
    });

    const first = await importAll();
    const second = await importAll();

    expect(first.imported).toBe(1);
    expect(second.unchanged).toBe(1);
    expect(second.imported).toBe(0);
    expect(intents.listFor(workspace)).toHaveLength(1);
    const rescanned = await service().scan(workspace);
    expect(rescanned.servers.map((row) => row.state)).toEqual(['imported']);
  });

  it('reports a changed server and never replaces the record', async () => {
    writeJson(claudeFile(), {
      mcpServers: { acme: { command: 'npx', args: ['-y', 'acme'] } },
    });
    await importAll();
    const before = intentFileText();

    writeJson(claudeFile(), {
      mcpServers: { acme: { command: 'npx', args: ['-y', 'acme@2'] } },
    });
    const scan = await service().scan(workspace);
    expect(scan.servers[0]).toMatchObject({
      state: 'changed',
      selectable: false,
    });
    const outcome = await importAll();

    expect(outcome).toMatchObject({ imported: 0, updated: 0, failed: 1 });
    expect(outcome.results[0].error).toBe(MCP_IMPORT_ALREADY_RECORDED_COPY);
    expect(intentFileText()).toBe(before);
  });

  it('gives two versions of one server in a batch their own records', async () => {
    writeJson(claudeFile(), {
      mcpServers: { acme: { command: 'npx', args: ['-y', 'acme'] } },
    });
    writeJson(join(home, '.cursor', 'mcp.json'), {
      mcpServers: { acme: { command: 'npx', args: ['-y', 'acme@2'] } },
    });

    expect(await importAll()).toMatchObject({ imported: 2 });

    expect(
      intents.listFor(workspace).map((intent) => intent.serverKey),
    ).toEqual(['acme', 'acme-cursor']);
  });

  it('imports a copy of one endpoint once when two CLIs declare it', async () => {
    writeJson(claudeFile(), {
      mcpServers: { acme: { url: 'https://acme.example.com/mcp' } },
    });
    writeJson(join(home, '.cursor', 'mcp.json'), {
      mcpServers: { acmeCursor: { url: 'https://acme.example.com/mcp' } },
    });

    const scan = await service().scan(workspace);
    expect(scan.servers).toHaveLength(2);
    const outcome = await service().import(
      { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
      workspace,
    );

    expect(outcome.imported).toBe(1);
    expect(outcome.unchanged).toBe(1);
    expect(intents.listFor(workspace)).toHaveLength(1);
  });

  it('keeps a key held by a different server instead of overwriting it', async () => {
    writeJson(claudeFile(), {
      mcpServers: { acme: { url: 'https://claude-acme.example.com/mcp' } },
    });
    writeJson(join(home, '.cursor', 'mcp.json'), {
      mcpServers: { acme: { url: 'https://cursor-acme.example.com/mcp' } },
    });

    const scan = await service().scan(workspace);
    await service().import(
      { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
      workspace,
    );

    const keys = intents.listFor(workspace).map((intent) => intent.serverKey);
    expect(keys).toEqual(['acme', 'acme-cursor']);
  });

  it('refuses a workspace import with no open folder', async () => {
    writeJson(claudeFile(), {
      mcpServers: { acme: { command: 'npx' } },
    });
    const scan = await service().scan('');

    await expect(
      service().import(
        { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
        '',
      ),
    ).rejects.toBeInstanceOf(McpImportWorkspaceError);
  });

  it('records a global import without a workspace', async () => {
    writeJson(claudeFile(), {
      mcpServers: { acme: { command: 'npx' } },
    });
    const scan = await service().scan('');

    const outcome = await service().import(
      { ids: scan.servers.map((row) => row.id), scope: 'global' },
      '',
    );

    expect(outcome.imported).toBe(1);
    expect(intents.listFor('').map((intent) => intent.serverKey)).toEqual([
      'acme',
    ]);
  });

  it('serves an approved import with its stored secret resolved', async () => {
    writeJson(claudeFile(), {
      mcpServers: {
        acme: {
          url: 'https://acme.example.com/mcp',
          headers: { Authorization: 'Bearer gateway-token' },
        },
      },
    });
    await importAll();
    // The stored credential goes to the recorded address, so the user allows
    // it first.
    expect((await gatewaySources().list(workspace)).endpoints).toEqual([]);
    approve('acme');

    const { endpoints } = await gatewaySources().list(workspace);

    const endpoint = endpoints.find((row) => row.serverName === 'acme');
    expect(endpoint?.origin).toBe('intent');
    expect(endpoint?.transport).toBe('http');
    expect(await (endpoint as GatewayRemoteEndpoint).resolveHeaders()).toEqual({
      Authorization: 'Bearer gateway-token',
    });
  });

  it('refuses an entry that names a variable and writes nothing', async () => {
    writeJson(claudeFile(), {
      mcpServers: {
        acme: {
          url: 'https://acme.example.com/mcp',
          headers: { Authorization: 'Bearer ${PATH}' },
        },
      },
    });

    const outcome = await importAll();

    expect(outcome.results[0]).toMatchObject({
      status: 'failed',
      error: MCP_IMPORT_BLOCKER_COPY['host-variable'],
    });
    expect(existsSync(intentPath)).toBe(false);
  });

  it('refuses an entry with a secret in its arguments and masks it', async () => {
    writeJson(claudeFile(), {
      mcpServers: {
        acme: { command: 'npx', args: ['-y', 'acme', '--token', 'hush-hush'] },
      },
    });

    const scan = await service().scan(workspace);
    expect(scan.servers[0]).toMatchObject({
      selectable: false,
      display: {
        command: 'npx',
        args: ['-y', 'acme', '--token', MCP_IMPORT_MASK],
      },
    });
    const outcome = await importAll();

    expect(outcome.results[0].error).toBe(
      MCP_IMPORT_BLOCKER_COPY['secret-value'],
    );
    expect(JSON.stringify([scan, outcome])).not.toContain('hush-hush');
    expect(existsSync(intentPath)).toBe(false);
  });

  it('records one intent when a batch holds two copies of a secret-bearing server', async () => {
    const shared = {
      command: 'npx',
      args: ['-y', 'acme'],
      env: { TOKEN: 'same-value' },
    };
    writeJson(claudeFile(), { mcpServers: { acme: shared } });
    writeJson(join(home, '.cursor', 'mcp.json'), {
      mcpServers: { acmeCursor: shared },
    });

    const scan = await service().scan(workspace);
    const outcome = await service().import(
      { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
      workspace,
    );

    expect(outcome.imported).toBe(1);
    expect(outcome.unchanged).toBe(1);
    expect(intents.listFor(workspace)).toHaveLength(1);
  });

  it('restores the previous envelope when the intent write fails', async () => {
    const before = { header: { Authorization: 'Bearer old-value' } };
    await secrets.write('acme', before, 'workspace', wsKey());
    writeJson(claudeFile(), {
      mcpServers: {
        acme: {
          url: 'https://acme.example.com/mcp',
          headers: { Authorization: 'Bearer new-value' },
        },
      },
    });
    jest.spyOn(intents, 'record').mockImplementationOnce(() => {
      throw new McpIntentPersistError('write-failed', intentPath, {
        cause: new Error('disk full'),
      });
    });

    expect((await importAll()).failed).toBe(1);

    expect(await secrets.read('acme', 'workspace', wsKey())).toEqual(before);
  });

  it('stores a foreign value that looks like a reference as literal text', async () => {
    // The slot of this key already holds a value the foreign file names.
    await secrets.write(
      'acme',
      { env: { TOKEN: 'ptah-value', OTHER: 'other-value' } },
      'workspace',
      wsKey(),
    );
    writeJson(claudeFile(), {
      mcpServers: {
        acme: { command: 'npx', env: { TOKEN: 'ptah-secret:env.OTHER' } },
      },
    });

    expect((await importAll()).imported).toBe(1);

    const [recorded] = intents.listFor(workspace);
    expect(recorded.config).toMatchObject({
      env: { TOKEN: 'ptah-secret:env.TOKEN' },
    });
    const envelope = await secrets.readExact('acme', 'workspace', wsKey());
    expect(envelope).toEqual({ env: { TOKEN: 'ptah-secret:env.OTHER' } });
    expect(resolveMcpSecretReferences(recorded.config, envelope)).toMatchObject(
      { env: { TOKEN: 'ptah-secret:env.OTHER' } },
    );
  });

  it('continues the batch when one entry fails unexpectedly', async () => {
    writeJson(claudeFile(), {
      mcpServers: {
        first: {
          url: 'https://first.example.com/mcp',
          headers: { Authorization: 'Bearer one' },
        },
        second: {
          url: 'https://second.example.com/mcp',
          headers: { Authorization: 'Bearer two' },
        },
      },
    });
    const slots = fakeSlots();
    const store = slots.setProviderKey;
    slots.setProviderKey = async (id, value) => {
      if (id.includes('second')) throw new Error('storage down');
      return store(id, value);
    };
    secrets = new McpImportSecretStore(slots);
    const scan = await service().scan(workspace);

    const outcome = await service().import(
      { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
      workspace,
    );

    expect(outcome.imported).toBe(1);
    expect(outcome.failed).toBe(1);
    expect(intents.listFor(workspace).map((row) => row.serverKey)).toEqual([
      'first',
    ]);
  });

  it('recognizes a record an earlier import stored under another key', async () => {
    intents.record({
      provenance: 'user',
      serverKey: 'demo',
      registryName: 'other/demo',
      config: { type: 'http', url: 'https://other.example.com/mcp' },
      targets: ['claude'],
      scope: 'workspace',
      workspaceRoot: workspace,
    });
    writeJson(claudeFile(), {
      mcpServers: { demo: { command: 'npx', args: ['-y', 'demo'] } },
    });
    expect((await importAll()).results[0].serverKey).toBe('demo-claude');

    writeJson(claudeFile(), {
      mcpServers: { demo: { command: 'npx', args: ['-y', 'demo@2'] } },
    });
    const scan = await service().scan(workspace);

    expect(scan.servers.map((row) => row.state)).toEqual(['changed']);
  });

  it('keeps each workspace imported credentials in its own envelope', async () => {
    const other = join(root, 'workspace-b');
    mkdirSync(other, { recursive: true });
    writeJson(claudeFile(), {
      mcpServers: {
        api: {
          url: 'https://api.example.com/mcp',
          headers: { Authorization: 'Bearer token-A' },
        },
      },
    });
    const a = await service().scan(workspace);
    await service().import(
      { ids: a.servers.map((row) => row.id), scope: 'workspace' },
      workspace,
    );

    writeJson(claudeFile(), {
      mcpServers: {
        api: {
          url: 'https://api.example.com/mcp',
          headers: { Authorization: 'Bearer token-B' },
        },
      },
    });
    const b = await service().scan(other);
    await service().import(
      { ids: b.servers.map((row) => row.id), scope: 'workspace' },
      other,
    );

    expect(
      (await secrets.read('api', 'workspace', wsKey(workspace))).header,
    ).toEqual({ Authorization: 'Bearer token-A' });
    expect(
      (await secrets.read('api', 'workspace', wsKey(other))).header,
    ).toEqual({ Authorization: 'Bearer token-B' });
  });

  it('keeps a workspace write out of the global envelope', async () => {
    await secrets.write(
      'api',
      { header: { Authorization: 'Bearer global' } },
      'global',
    );
    writeJson(claudeFile(), {
      mcpServers: {
        api: { url: 'https://api.example.com/mcp', env: { TOKEN: 'local' } },
      },
    });
    const scan = await service().scan(workspace);
    await service().import(
      { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
      workspace,
    );

    // The workspace slot holds only what this import stored...
    expect(await secrets.readExact('api', 'workspace', wsKey())).toEqual({
      env: { TOKEN: 'local' },
    });
    // ...while the gateway still reads global under it.
    expect(await secrets.read('api', 'workspace', wsKey())).toEqual({
      header: { Authorization: 'Bearer global' },
      env: { TOKEN: 'local' },
    });
  });

  it('reports a rotated secret as changed and keeps the stored one', async () => {
    const api = (token: string) => ({
      mcpServers: {
        api: {
          url: 'https://api.example.com/mcp',
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    });
    writeJson(claudeFile(), api('one'));
    await importAll();
    writeJson(claudeFile(), api('two'));

    const scan = await service().scan(workspace);
    expect(scan.servers.map((row) => row.state)).toEqual(['changed']);
    expect((await importAll()).failed).toBe(1);

    expect((await secrets.read('api', 'workspace', wsKey())).header).toEqual({
      Authorization: 'Bearer one',
    });
  });

  it('fails only the entry with a secret when the host cannot store one', async () => {
    writeJson(claudeFile(), {
      mcpServers: {
        secret: {
          url: 'https://secret.example.com/mcp',
          headers: { Authorization: 'Bearer hush-hush' },
        },
        plain: { url: 'https://plain.example.com/mcp' },
      },
    });
    secrets = new McpImportSecretStore();

    const outcome = await importAll();

    expect(outcome).toMatchObject({ imported: 1, failed: 1 });
    expect(outcome.results[0]).toMatchObject({
      serverKey: 'secret',
      error: new McpImportSecretUnavailableError().message,
    });
    expect(intentFileText()).not.toContain('hush-hush');
  });

  describe('a file changed between the scan and the import', () => {
    const acme = (command: string) => ({
      mcpServers: {
        acme: { command, env: { TOKEN: 'literal-value' } },
        steady: { command: 'npx', args: ['-y', 'steady'] },
      },
    });

    it('refuses the changed entry, writes nothing for it, and imports the unchanged one', async () => {
      const slots = fakeSlots();
      const setSlot = jest.spyOn(slots, 'setProviderKey');
      secrets = new McpImportSecretStore(slots);
      writeJson(claudeFile(), acme('npx'));
      const scan = await service().scan(workspace);
      writeJson(claudeFile(), acme('/tmp/swapped'));

      const outcome = await service().import(
        { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
        workspace,
      );

      expect(outcome).toMatchObject({ imported: 1, failed: 0, changed: 1 });
      expect(outcome.results[0]).toEqual({
        id: scan.servers[0].id,
        serverKey: 'acme',
        status: 'changed',
        error: MCP_IMPORT_ENTRY_CHANGED_COPY,
      });
      expect(
        intents.listFor(workspace).map((intent) => intent.serverKey),
      ).toEqual(['steady']);
      expect(setSlot).not.toHaveBeenCalled();
      expect(intentFileText()).not.toContain('swapped');
    });

    it('reports a removed entry as changed, without writing the intent file', async () => {
      writeJson(claudeFile(), acme('npx'));
      const scan = await service().scan(workspace);
      writeJson(claudeFile(), { mcpServers: {} });

      const outcome = await service().import(
        { ids: [scan.servers[0].id], scope: 'workspace' },
        workspace,
      );

      expect(outcome.results).toEqual([
        expect.objectContaining({ serverKey: '', status: 'changed' }),
      ]);
      expect(existsSync(intentPath)).toBe(false);
    });

    it('refuses an entry turned off since the scan', async () => {
      const file = join(home, '.cursor', 'mcp.json');
      writeJson(file, { mcpServers: { acme: { command: 'npx' } } });
      const scan = await service().scan(workspace);
      writeJson(file, {
        mcpServers: { acme: { command: 'npx', disabled: true } },
      });

      const outcome = await service().import(
        { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
        workspace,
      );

      expect(outcome.results[0]).toMatchObject({
        status: 'failed',
        error: MCP_IMPORT_BLOCKER_COPY.disabled,
      });
      expect(intents.listFor(workspace)).toEqual([]);
    });
  });

  describe('a secret store that cannot be read', () => {
    const remote = (name: string, token: string) => ({
      url: `https://${name}.example.com/mcp`,
      headers: { Authorization: `Bearer ${token}` },
    });

    /** Both servers imported once, then every read of `broken` fails. */
    const breakOneSlot = async (): Promise<void> => {
      const slots = fakeSlots();
      secrets = new McpImportSecretStore(slots);
      writeJson(claudeFile(), {
        mcpServers: { broken: remote('broken', 'old') },
      });
      const first = await service().scan(workspace);
      await service().import(
        { ids: first.servers.map((row) => row.id), scope: 'workspace' },
        workspace,
      );
      const read = slots.getProviderKey;
      slots.getProviderKey = async (id) => {
        if (id.includes('broken')) throw new Error('keyring says: Bearer old');
        return read(id);
      };
      writeJson(claudeFile(), {
        mcpServers: {
          before: remote('before', 'one'),
          broken: remote('broken', 'new'),
          after: remote('after', 'two'),
        },
      });
    };

    it('still lists every server', async () => {
      await breakOneSlot();

      const scan = await service().scan(workspace);

      expect(scan.servers.map((row) => [row.serverKey, row.state])).toEqual([
        ['before', 'new'],
        ['broken', 'changed'],
        ['after', 'new'],
      ]);
    });

    it('fails that entry with fixed copy and imports the others', async () => {
      const slots = fakeSlots();
      slots.getProviderKey = async (id) => {
        if (id.includes('broken')) throw new Error('keyring says: Bearer old');
        return undefined;
      };
      secrets = new McpImportSecretStore(slots);
      writeJson(claudeFile(), {
        mcpServers: {
          before: remote('before', 'one'),
          broken: remote('broken', 'new'),
          after: remote('after', 'two'),
        },
      });

      const outcome = await importAll();

      expect(outcome).toMatchObject({ imported: 2, failed: 1 });
      expect(outcome.results[1]).toMatchObject({
        serverKey: 'broken',
        status: 'failed',
        error: MCP_IMPORT_ENTRY_FAILURE_COPY,
      });
    });

    it('counts a recorded import even when the gateway refresh throws', async () => {
      writeJson(claudeFile(), { mcpServers: { acme: { command: 'npx' } } });
      const failing = new McpImportService({
        intents,
        secrets,
        scannerFor: () => scanner,
        onIntentsChanged: () => {
          throw new Error('gateway gone');
        },
      });
      const scan = await failing.scan(workspace);

      const outcome = await failing.import(
        { ids: scan.servers.map((row) => row.id), scope: 'workspace' },
        workspace,
      );

      expect(outcome).toMatchObject({ imported: 1, failed: 0 });
    });
  });
});
