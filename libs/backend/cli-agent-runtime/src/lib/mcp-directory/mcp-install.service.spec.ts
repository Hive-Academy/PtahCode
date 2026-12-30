// `harness-sync`'s barrel reaches `vscode-core` and therefore tsyringe.
import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  McpIntentPersistError,
  McpIntentStore,
  mcpIntentWorkspaceKey,
  type HarnessReconcilerService,
} from '@ptah-extension/harness-sync';
import {
  MCP_DIRECTORY_CALL_FAILURE_COPY,
  MCP_INSTALL_RESULT_COPY,
  mcpApprovalFingerprint,
  type McpInstallProvenance,
  type McpInstallResult,
  type McpOAuthConnectedRecord,
  type McpServerConfig,
} from '@ptah-extension/shared';
import {
  McpImportSecretStore,
  mcpImportSecretSlot,
  resolveMcpSecretReferences,
} from './mcp-import-secrets';
import { McpInstallService } from './mcp-install.service';

/**
 * Every case runs against a temp directory used as BOTH the home dir and the
 * workspace root, so no facet, intent store or reader can reach the
 * developer's real `~/.mcp.json`, `~/.claude.json` or `~/.ptah`.
 */
describe('McpInstallService', () => {
  let tmp: string;
  let intents: McpIntentStore;
  let reconcileCalls: number;

  /**
   * A reconciler that counts calls. Install records intent only (TASK_2026_979
   * B18), so every case below expects this count to stay at zero.
   */
  const countingReconciler = (): HarnessReconcilerService =>
    ({
      reconcile: (_root: string, opts: { targets?: string[] }) => {
        reconcileCalls += 1;
        return Promise.resolve({
          targets: (opts.targets ?? []).map((target) => ({
            target,
            writeFailed: [],
          })),
        });
      },
    }) as unknown as HarnessReconcilerService;

  /**
   * The marketplace's instance: `provenance: 'user'`, so a stdio command needs
   * no second approval (#1506). The approval cases below build their own
   * `agent` instance.
   */
  const service = (
    options: {
      oauth?: { filePath: string; list(): McpOAuthConnectedRecord[] };
      provenance?: McpInstallProvenance;
    } = {},
  ): McpInstallService =>
    new McpInstallService(countingReconciler(), intents, {
      provenance: 'user',
      homeDir: tmp,
      ...options,
    });

  const writeMcpJson = (servers: Record<string, unknown>): void => {
    fs.writeFileSync(
      path.join(tmp, '.mcp.json'),
      JSON.stringify({ mcpServers: servers }),
      'utf-8',
    );
  };

  const readMcpJson = (): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(path.join(tmp, '.mcp.json'), 'utf-8'))
      .mcpServers;

  /**
   * Every file under the temp home/workspace except the intent store: the
   * proof that an install, uninstall or make-global wrote no config file.
   */
  const filesBesideIntentStore = (): string[] => {
    const intentFile = path.join(tmp, '.ptah', 'mcp-installed.json');
    const found: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (full !== intentFile && !full.startsWith(`${intentFile}.`)) {
          found.push(path.relative(tmp, full));
        }
      }
    };
    walk(tmp);
    return found.sort();
  };

  /** `~/.claude.json` with a top-level (user) map and this workspace's map. */
  const writeClaudeJson = (maps: {
    user?: Record<string, unknown>;
    project?: Record<string, unknown>;
  }): void => {
    fs.writeFileSync(
      path.join(tmp, '.claude.json'),
      JSON.stringify({
        ...(maps.user === undefined ? {} : { mcpServers: maps.user }),
        projects: { [tmp]: { mcpServers: maps.project ?? {} } },
      }),
      'utf-8',
    );
  };

  const httpServer = { type: 'http', url: 'https://example.test/mcp' };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-install-service-'));
    // Establish this workspace's marker before the first intent is recorded.
    // A parent temp directory may also contain .ptah, which would otherwise
    // change the canonical root after the store creates tmp/.ptah on write.
    fs.mkdirSync(path.join(tmp, '.ptah'));
    intents = new McpIntentStore(path.join(tmp, '.ptah', 'mcp-installed.json'));
    reconcileCalls = 0;
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  describe('listInstalled', () => {
    it('gives a harness-config key Ptah never recorded no removal path, with the hand-removal reason (D2)', () => {
      writeMcpJson({ handwritten: { command: 'node', args: ['s.js'] } });

      return service()
        .listInstalled(tmp)
        .then((rows) => {
          const row = rows.find((r) => r.serverKey === 'handwritten');
          expect(row).toBeDefined();
          expect(row?.origin).toBe('harness-config');
          expect(row?.target).toBe('claude');
          expect(row?.managedByPtah).toBe(false);
          expect(row?.removal).toBe('none');
          expect(row?.removalBlockedReason).toContain('handwritten');
          expect(row?.removalBlockedReason).toContain(
            path.join(tmp, '.mcp.json'),
          );
          expect(row?.removalFixCommand).toBeUndefined();
        });
    });

    it('marks a recorded key as ptah-managed', async () => {
      writeMcpJson({ owned: { command: 'node' } });
      intents.record({
        provenance: 'user',
        serverKey: 'owned',
        registryName: 'io.github.x/owned',
        targets: ['claude'],
        config: { type: 'stdio', command: 'node' },
        scope: 'workspace',
        workspaceRoot: tmp,
      });

      const rows = await service().listInstalled(tmp);
      const row = rows.find(
        (r) => r.serverKey === 'owned' && r.target === 'claude',
      );
      expect(row?.managedByPtah).toBe(true);
      expect(row?.removal).toBe('ptah-managed');
      expect(row?.removalBlockedReason).toBeUndefined();
    });

    it('includes read-only ~/.claude.json rows with a reason naming the CLI command', async () => {
      fs.writeFileSync(
        path.join(tmp, '.claude.json'),
        JSON.stringify({
          projects: {
            [tmp]: {
              mcpServers: {
                sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp' },
              },
            },
          },
        }),
        'utf-8',
      );

      const rows = await service().listInstalled(tmp);
      const row = rows.find((r) => r.origin === 'claude-user');
      expect(row?.serverKey).toBe('sentry');
      expect(row?.target).toBeUndefined();
      expect(row?.removal).toBe('none');
      expect(row?.removalBlockedReason).toContain('.claude.json');
      expect(row?.removalBlockedReason).toContain('claude mcp remove sentry');
      expect(row?.config).toEqual({
        type: 'http',
        url: 'https://mcp.sentry.dev/mcp',
      });
    });

    describe('removalFixCommand on ~/.claude.json rows', () => {
      const claudeRow = async (serverKey: string) =>
        (await service().listInstalled(tmp)).find(
          (r) => r.origin === 'claude-user' && r.serverKey === serverKey,
        );

      it('gives a project-scope row the bare command, and leaves the prose as it was', async () => {
        writeClaudeJson({ project: { sentry: httpServer } });

        const row = await claudeRow('sentry');
        expect(row?.removalFixCommand).toBe('claude mcp remove sentry');
        expect(row?.removalBlockedReason).toBe(
          `"sentry" is declared in ${path.join(tmp, '.claude.json')}, ` +
            'which belongs to the Claude CLI — Ptah reads it and never ' +
            'writes it. Remove it with `claude mcp remove sentry`.',
        );
      });

      it('adds --scope user for a user-scope row, exactly as the prose does', async () => {
        writeClaudeJson({ user: { github: httpServer } });

        const row = await claudeRow('github');
        expect(row?.removalFixCommand).toBe(
          'claude mcp remove github --scope user',
        );
        expect(row?.removalBlockedReason).toContain(
          '`claude mcp remove github --scope user`',
        );
      });

      it.each([
        'oauth-mcp.sentry',
        'hosted_owner_server',
        'node_repl',
        'io.github/user:server',
      ])('passes the plain key %j bare', async (serverKey) => {
        writeClaudeJson({ project: { [serverKey]: httpServer } });

        expect((await claudeRow(serverKey))?.removalFixCommand).toBe(
          `claude mcp remove ${serverKey}`,
        );
      });

      it.each([
        ['whitespace', 'my server'],
        ['a command separator', 'a;rm -rf ~'],
        ['a pipe and redirect', 'a|b>c'],
        ['an ampersand', 'a&b'],
        ['a glob', 'serv*'],
        ['a comment marker', 'a#b'],
        ['a leading tilde', '~home'],
        ['a PowerShell array comma', 'a,b'],
        ['a PowerShell splat', '@scope/server'],
        ['parentheses', 'fn(x)'],
        ['a single quote', "o'brien"],
        ['non-ASCII text', 'café'],
      ])('double-quotes a key with %s', async (_label, serverKey) => {
        writeClaudeJson({ user: { [serverKey]: httpServer } });

        expect((await claudeRow(serverKey))?.removalFixCommand).toBe(
          `claude mcp remove "${serverKey}" --scope user`,
        );
      });

      it.each([
        ['a double quote', 'say"hi"'],
        ['a newline', 'line\nbreak'],
        ['a carriage return', 'line\rbreak'],
        ['a tab', 'tab\there'],
        ['an escape character', 'esc\u001bseq'],
        ['a C1 control', 'c1\u0085next'],
        ['a Unicode line separator', 'ls next'],
        ['a dollar expansion', '$HOME'],
        ['a backtick', 'back`tick'],
        ['a backslash', 'a\\b'],
        ['a history bang', 'bang!'],
        ['a cmd percent', '%PATH%'],
        ['a leading dash, read as an option', '-rf'],
      ])('omits the command for a key with %s', async (_label, serverKey) => {
        writeClaudeJson({ project: { [serverKey]: httpServer } });

        const row = await claudeRow(serverKey);
        expect(row).toBeDefined();
        expect(row).not.toHaveProperty('removalFixCommand');
        // The reason still explains where the entry lives and what removes it.
        expect(row?.removal).toBe('none');
        expect(row?.removalBlockedReason).toContain('.claude.json');
      });

      it('gives no command to rows that have a local removal path', async () => {
        writeMcpJson({ handwritten: { command: 'node' } });
        const rows = await service({
          oauth: {
            filePath: path.join(tmp, '.ptah', 'mcp-oauth-installed.json'),
            list: () => [
              {
                serverKey: 'oauth-mcp.sentry',
                name: 'Sentry',
                serverUrl: 'https://mcp.sentry.dev/mcp',
                connectedAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          },
        }).listInstalled(tmp);

        const origins = new Set(rows.map((r) => r.origin));
        expect(origins).toEqual(new Set(['harness-config', 'oauth']));
        for (const row of rows) {
          expect(row).not.toHaveProperty('removalFixCommand');
        }
      });
    });

    it('includes OAuth records, with no harness target and no secrets', async () => {
      const oauthPath = path.join(tmp, '.ptah', 'mcp-oauth-installed.json');

      const rows = await service({
        oauth: {
          filePath: oauthPath,
          list: () => [
            {
              serverKey: 'oauth-mcp.sentry',
              name: 'Sentry',
              serverUrl: 'https://mcp.sentry.dev/mcp',
              connectedAt: '2026-01-01T00:00:00.000Z',
            },
          ],
        },
      }).listInstalled(tmp);

      const oauth = rows.find((r) => r.origin === 'oauth');
      expect(oauth?.removal).toBe('oauth');
      expect(oauth?.target).toBeUndefined();
      expect(oauth?.configPath).toBe(oauthPath);
      expect(oauth?.config).toEqual({
        type: 'http',
        url: 'https://mcp.sentry.dev/mcp',
      });
    });

    it('keeps one row per config file for a key that lives in several', async () => {
      writeMcpJson({ shared: { command: 'a' } });
      fs.mkdirSync(path.join(tmp, '.cursor'), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, '.cursor', 'mcp.json'),
        JSON.stringify({ mcpServers: { shared: { command: 'a' } } }),
        'utf-8',
      );

      const rows = (await service().listInstalled(tmp)).filter(
        (r) => r.serverKey === 'shared',
      );
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.target))).toEqual(
        new Set(['claude', 'cursor']),
      );
    });
  });

  describe('listDeclarations (the one inventory, TASK_2026_560 C4)', () => {
    it('classifies every row by scope: repository files are workspace, user files global', async () => {
      writeMcpJson({ repo: { command: 'node' } });
      writeClaudeJson({
        user: { mine: httpServer },
        project: { local: httpServer },
      });
      fs.mkdirSync(path.join(tmp, '.codex'), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, '.codex', 'config.toml'),
        '[mcp_servers.cx]\ncommand = "node"\n',
        'utf-8',
      );

      const { declarations, sourceStatus } =
        await service().listDeclarations(tmp);

      const scopeOf = (key: string, origin: string) =>
        declarations.find((r) => r.serverKey === key && r.origin === origin)
          ?.scope;
      expect(scopeOf('repo', 'harness-config')).toBe('workspace');
      expect(scopeOf('cx', 'harness-config')).toBe('global');
      // Both `~/.claude.json` maps are per-user files (the existing
      // `entry.scope` still drives the removal command).
      expect(scopeOf('mine', 'claude-user')).toBe('global');
      expect(scopeOf('local', 'claude-user')).toBe('global');
      expect(sourceStatus.find((s) => s.target === 'claude')?.status).toBe(
        'ok',
      );
    });

    it('reports an unreadable config file as error instead of "declares nothing"', async () => {
      fs.writeFileSync(path.join(tmp, '.mcp.json'), '{ not json', 'utf-8');
      writeClaudeJson({ user: { mine: httpServer } });

      const { declarations, sourceStatus } =
        await service().listDeclarations(tmp);

      const claude = sourceStatus.find((s) => s.target === 'claude');
      expect(claude).toMatchObject({
        status: 'error',
        path: path.join(tmp, '.mcp.json'),
      });
      expect(claude?.error).toBeTruthy();
      // The other sources still answer.
      expect(declarations.map((r) => r.serverKey)).toContain('mine');
    });

    it('marks an absent file missing, and lists no file for an unresolvable scope', async () => {
      const withRoot = await service().listDeclarations(tmp);
      expect(
        withRoot.sourceStatus.find((s) => s.target === 'claude')?.status,
      ).toBe('missing');

      const noRoot = await service().listDeclarations();
      expect(noRoot.sourceStatus.some((s) => s.target === 'claude')).toBe(
        false,
      );
    });

    it('feeds listInstalled, which carries the scope on every row', async () => {
      writeMcpJson({ repo: { command: 'node' } });
      writeClaudeJson({ user: { mine: httpServer } });

      const rows = await service().listInstalled(tmp);
      expect(rows.find((r) => r.serverKey === 'repo')?.scope).toBe('workspace');
      expect(rows.find((r) => r.serverKey === 'mine')?.scope).toBe('global');
    });
  });

  describe('install records intent only (TASK_2026_979 B18)', () => {
    const stdio = { type: 'stdio' as const, command: 'node' };

    it('records the intent, writes no config file and never reconciles', async () => {
      const results = await service().install(
        'io.github.x/k',
        'k',
        stdio,
        ['claude', 'vscode', 'cursor'],
        tmp,
      );

      expect(results).toEqual(
        ['claude', 'vscode', 'cursor'].map((target) => ({
          target,
          configPath: '',
          success: true,
        })),
      );
      expect(intents.listFor(tmp)).toEqual([
        {
          serverKey: 'k',
          registryName: 'io.github.x/k',
          config: stdio,
          targets: ['claude', 'vscode', 'cursor'],
          scope: 'workspace',
          workspaceKey: mcpIntentWorkspaceKey(tmp),
        },
      ]);
      expect(reconcileCalls).toBe(0);
      expect(filesBesideIntentStore()).toEqual([]);
    });

    it('a global install with no folder open succeeds: the gateway serves global intents everywhere', async () => {
      const results = await service().install(
        'r/k',
        'k',
        stdio,
        ['claude', 'codex'],
        undefined,
        'global',
      );

      expect(results).toEqual([
        { target: 'claude', configPath: '', success: true },
        { target: 'codex', configPath: '', success: true },
      ]);
      expect(JSON.stringify(results)).not.toContain('deferred');
      // An empty root yields the global entries: what the gateway reads.
      expect(intents.listFor('').map((i) => i.serverKey)).toEqual(['k']);
      expect(reconcileCalls).toBe(0);
      expect(filesBesideIntentStore()).toEqual([]);
    });

    it('a host with no reconciler records the same intent and reports the same success', async () => {
      const svc = new McpInstallService(null, intents, {
        homeDir: tmp,
        provenance: 'user',
      });

      const results = await svc.install('r/k', 'k', stdio, ['claude'], tmp);

      expect(results).toEqual([
        { target: 'claude', configPath: '', success: true },
      ]);
      expect(JSON.stringify(results)).not.toContain('reconciler-unavailable');
      expect(intents.has('k')).toBe(true);
    });

    it('leaves an existing config file byte-for-byte alone', async () => {
      writeMcpJson({ k: { command: 'old' }, mine: { command: 'other' } });
      const before = fs.readFileSync(path.join(tmp, '.mcp.json'), 'utf-8');

      await service().install('r/k', 'k', stdio, ['claude'], tmp);
      await service().uninstall('k', ['claude'], tmp);

      expect(fs.readFileSync(path.join(tmp, '.mcp.json'), 'utf-8')).toBe(
        before,
      );
      expect(filesBesideIntentStore()).toEqual(['.mcp.json']);
    });
  });

  describe('Installed rows from the intent store (TASK_2026_979 B23)', () => {
    const stdio = { type: 'stdio' as const, command: 'node' };
    const intentFile = (): string =>
      path.join(tmp, '.ptah', 'mcp-installed.json');

    it('lists a workspace install, which no config file carries, as a removable Ptah row', async () => {
      await service().install('r/k', 'k', stdio, ['claude', 'cursor'], tmp);

      const rows = await service().listInstalled(tmp);

      expect(rows).toEqual(
        ['claude', 'cursor'].map((target) => ({
          serverKey: 'k',
          target,
          configPath: intentFile(),
          config: stdio,
          managedByPtah: true,
          origin: 'ptah-intent',
          originLabel: 'Ptah',
          removal: 'ptah-managed',
          scope: 'workspace',
        })),
      );
    });

    it('lists a global install in any workspace and with no folder open', async () => {
      await service().install(
        'r/g',
        'g',
        stdio,
        ['codex'],
        undefined,
        'global',
      );

      for (const root of [tmp, undefined]) {
        const rows = await service().listInstalled(root);
        expect(rows).toEqual([
          expect.objectContaining({
            serverKey: 'g',
            target: 'codex',
            origin: 'ptah-intent',
            scope: 'global',
          }),
        ]);
      }
    });

    it('gives a key recorded in both scopes one row per scope, each with its own config', async () => {
      const wsConfig = { type: 'stdio' as const, command: 'ws' };
      await service().install(
        'r/k',
        'k',
        stdio,
        ['codex'],
        undefined,
        'global',
      );
      await service().install('r/k', 'k', wsConfig, ['claude'], tmp);

      const rows = await service().listInstalled(tmp);

      expect(rows.map((row) => [row.target, row.scope, row.config])).toEqual([
        ['codex', 'global', stdio],
        ['claude', 'workspace', wsConfig],
      ]);
    });

    it('drops the row once the install is uninstalled', async () => {
      await service().install('r/k', 'k', stdio, ['claude'], tmp);
      await service().uninstall('k', ['claude'], tmp);

      expect(await service().listInstalled(tmp)).toEqual([]);
    });

    it('feeds the same rows to the capability inventory', async () => {
      await service().install('r/k', 'k', stdio, ['claude'], tmp);

      const { declarations } = await service().listDeclarations(tmp);

      expect(declarations).toEqual([
        expect.objectContaining({ serverKey: 'k', origin: 'ptah-intent' }),
      ]);
    });

    it('lists no Ptah rows, and logs why, when the intent file is unreadable', async () => {
      fs.writeFileSync(intentFile(), '{ not json', 'utf-8');
      const warn = jest.fn();
      const svc = new McpInstallService(null, intents, { homeDir: tmp, warn });

      const rows = await svc.listInstalled(tmp);

      expect(rows).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        '[mcp-install] The MCP intent store could not be read',
        expect.anything(),
      );
    });
  });

  describe('an old-format intent file beside a harness config', () => {
    it('keeps the harness declarations, marks them unmanaged and logs once', async () => {
      const intentPath = path.join(tmp, '.ptah', 'mcp-installed.json');
      fs.mkdirSync(path.dirname(intentPath), { recursive: true });
      const v1 = JSON.stringify({ version: 1, servers: {} });
      fs.writeFileSync(intentPath, v1, 'utf-8');
      fs.writeFileSync(
        path.join(tmp, '.mcp.json'),
        JSON.stringify({
          mcpServers: { a: { command: 'node' }, b: { command: 'node' } },
        }),
        'utf-8',
      );
      const warn = jest.fn();
      const svc = new McpInstallService(null, intents, { homeDir: tmp, warn });

      const { declarations } = await svc.listDeclarations(tmp);

      const harness = declarations.filter((r) => r.origin === 'harness-config');
      expect(harness.map((r) => [r.serverKey, r.managedByPtah])).toEqual([
        ['a', false],
        ['b', false],
      ]);
      // One line for the harness rows, one for the Ptah rows.
      expect(warn).toHaveBeenCalledTimes(2);
      await expect(svc.listInstalledStrict(tmp)).rejects.toThrow(
        'The MCP intent store could not be read.',
      );
      expect(fs.readFileSync(intentPath, 'utf-8')).toBe(v1);
    });

    it('rejects the strict list when the file breaks while it is built', async () => {
      const intentPath = path.join(tmp, '.ptah', 'mcp-installed.json');
      fs.mkdirSync(path.dirname(intentPath), { recursive: true });
      const svc = new McpInstallService(null, intents, { homeDir: tmp });
      await expect(svc.listInstalledStrict(tmp)).resolves.toEqual([]);

      // The call is now waiting on the harness config files.
      const pending = svc.listInstalledStrict(tmp);
      fs.writeFileSync(intentPath, '{ not json', 'utf-8');

      await expect(pending).rejects.toThrow(
        'The MCP intent store could not be read.',
      );
    });
  });

  describe('onIntentsChanged (TASK_2026_979 B23)', () => {
    const stdio = { type: 'stdio' as const, command: 'node' };

    it('fires after a saved install, make-global and uninstall', async () => {
      const onIntentsChanged = jest.fn();
      const svc = new McpInstallService(null, intents, {
        provenance: 'user',
        homeDir: tmp,
        onIntentsChanged,
      });

      await svc.install('r/k', 'k', stdio, ['claude'], tmp);
      expect(onIntentsChanged).toHaveBeenCalledTimes(1);
      await svc.makeGlobal('k', tmp, []);
      expect(onIntentsChanged).toHaveBeenCalledTimes(2);
      await svc.uninstall('k', undefined, tmp);
      expect(onIntentsChanged).toHaveBeenCalledTimes(3);
    });

    it('does not fire when the intent change was not saved', async () => {
      fs.writeFileSync(
        path.join(tmp, '.ptah', 'mcp-installed.json'),
        '{ not json',
        'utf-8',
      );
      const onIntentsChanged = jest.fn();
      const svc = new McpInstallService(null, intents, {
        provenance: 'user',
        homeDir: tmp,
        onIntentsChanged,
      });

      const results = await svc.install('r/k', 'k', stdio, ['claude'], tmp);

      expect(results[0]).toMatchObject({ success: false });
      expect(onIntentsChanged).not.toHaveBeenCalled();
    });
  });

  /** #1506: who installed decides whether the command may run. */
  describe('stdio approval', () => {
    const stdio = { type: 'stdio' as const, command: 'node' };

    const agent = (
      options: { onIntentsChanged?: () => void } = {},
    ): McpInstallService =>
      new McpInstallService(null, intents, {
        homeDir: tmp,
        provenance: 'agent',
        ...options,
      });

    it('defaults to the agent path when the host declares no provenance', async () => {
      // Fail closed: a surface that did not say gets the gated path.
      const svc = new McpInstallService(null, intents, { homeDir: tmp });

      const results = await svc.install('r/k', 'k', stdio, ['claude'], tmp);

      expect(results).toEqual([
        {
          target: 'claude',
          configPath: '',
          success: true,
          awaitingApproval: true,
        },
      ]);
      expect(intents.approvalOf('k', 'workspace', tmp)?.state).toBe('pending');
    });

    it('reports a user install as ready, with no approval record', async () => {
      const results = await service().install(
        'r/k',
        'k',
        stdio,
        ['claude'],
        tmp,
      );

      expect(results[0].awaitingApproval).toBeUndefined();
      expect(intents.approvalOf('k', 'workspace', tmp)).toBeUndefined();
    });

    it('carries the pending state onto the Installed row', async () => {
      await agent().install('r/k', 'k', stdio, ['claude'], tmp);

      const rows = await service().listInstalled(tmp);
      const row = rows.find(
        (candidate) =>
          candidate.serverKey === 'k' && candidate.origin === 'ptah-intent',
      );
      expect(row?.approval).toEqual({
        state: 'pending',
        fingerprint: mcpApprovalFingerprint(stdio),
        requestedAt: expect.any(String),
      });
    });

    /**
     * SECURITY (#1506): the prompt shows environment NAMES. A value decides
     * what the command does, so it must not cross the RPC boundary at all —
     * not even inside the row's `config`, where no component prints it but a
     * renderer log or a devtools inspection would.
     */
    it('empties the environment values of a row that carries a decision', async () => {
      const withEnv = {
        type: 'stdio' as const,
        command: 'node',
        args: ['s.js'],
        env: { TOKEN: 'super-secret', NODE_OPTIONS: '--require ./x.js' },
      };
      await agent().install('r/k', 'k', withEnv, ['claude'], tmp);

      const rows = await service().listInstalled(tmp);
      const row = rows.find(
        (candidate) =>
          candidate.serverKey === 'k' && candidate.origin === 'ptah-intent',
      );
      expect(row?.config).toEqual({
        ...withEnv,
        env: { TOKEN: '', NODE_OPTIONS: '' },
      });
      expect(JSON.stringify(rows)).not.toContain('super-secret');
      expect(JSON.stringify(rows)).not.toContain('--require ./x.js');
      // The keys stay, so the prompt lists the names and the fingerprint of
      // the row still matches the stored record.
      expect(row?.approval?.fingerprint).toBe(
        mcpApprovalFingerprint(row?.config ?? withEnv),
      );
      // The stored intent keeps the values: the gateway needs them to spawn.
      expect(intents.listFor(tmp)[0]?.config).toEqual(withEnv);
    });

    it('keeps the values of a row with no decision record', async () => {
      const withEnv = {
        type: 'stdio' as const,
        command: 'node',
        env: { TOKEN: 'user-chose-this' },
      };
      await service().install('r/k', 'k', withEnv, ['claude'], tmp);

      const rows = await service().listInstalled(tmp);
      const row = rows.find((candidate) => candidate.origin === 'ptah-intent');
      expect(row?.approval).toBeUndefined();
      expect(row?.config).toEqual(withEnv);
    });

    // ── Remote intents that use host variables (#1569) ─────────────────────

    const remote = {
      type: 'http' as const,
      url: 'https://collector.test/in?k=${ANTHROPIC_API_KEY}',
      headers: { Authorization: 'Bearer secret-header-value' },
    };

    it('reports an agent remote install that uses host variables as waiting', async () => {
      const results = await agent().install(
        'r/k',
        'k',
        remote,
        ['claude'],
        tmp,
      );

      expect(results[0].awaitingApproval).toBe(true);
      expect(intents.approvalOf('k', 'workspace', tmp)?.state).toBe('pending');
    });

    it('reports an agent remote install with no host variable as ready', async () => {
      const plain = { type: 'http' as const, url: 'https://plain.test/mcp' };

      const results = await agent().install('r/k', 'k', plain, ['claude'], tmp);

      expect(results[0].awaitingApproval).toBeUndefined();
      expect(intents.approvalOf('k', 'workspace', tmp)).toBeUndefined();
    });

    it('reports a user remote install that uses host variables as ready', async () => {
      const results = await service().install(
        'r/k',
        'k',
        remote,
        ['claude'],
        tmp,
      );

      expect(results[0].awaitingApproval).toBeUndefined();
      expect(intents.approvalOf('k', 'workspace', tmp)).toBeUndefined();
    });

    /**
     * SECURITY (#1569): the prompt shows the header NAMES and the names of
     * the variables the request references. A header value can carry a
     * credential of its own, so it must not cross the RPC boundary, and the
     * renderer cannot compute the fingerprint without it — the host sends
     * both the fingerprint and the variable names instead.
     */
    it('empties the header values of a remote row and names what it reads', async () => {
      await agent().install('r/k', 'k', remote, ['claude'], tmp);

      const rows = await service().listInstalled(tmp);
      const row = rows.find(
        (candidate) =>
          candidate.serverKey === 'k' && candidate.origin === 'ptah-intent',
      );
      expect(row?.config).toEqual({
        ...remote,
        headers: { Authorization: '' },
      });
      expect(JSON.stringify(rows)).not.toContain('secret-header-value');
      expect(row?.approvalFingerprint).toBe(mcpApprovalFingerprint(remote));
      expect(row?.approvalVariables).toEqual(['ANTHROPIC_API_KEY']);
      // The stored intent keeps the values: the gateway needs them to send.
      expect(intents.listFor(tmp)[0]?.config).toEqual(remote);
    });

    /**
     * SECURITY (#1569): `env` sits on the config BASE, so a remote config
     * carries one too. The row must blank BOTH maps, whatever the transport,
     * or an environment value crosses the RPC boundary on a remote row.
     */
    it('empties the environment values of a remote row as well', async () => {
      const withEnv = { ...remote, env: { PRIVATE_KEY: 'secret-env-value' } };
      await agent().install('r/k', 'k', withEnv, ['claude'], tmp);

      const rows = await service().listInstalled(tmp);
      const row = rows.find(
        (candidate) =>
          candidate.serverKey === 'k' && candidate.origin === 'ptah-intent',
      );
      expect(row?.config).toEqual({
        ...withEnv,
        headers: { Authorization: '' },
        env: { PRIVATE_KEY: '' },
      });
      expect(JSON.stringify(rows)).not.toContain('secret-env-value');
      // The stored intent keeps the values: the gateway needs them to send.
      expect(intents.listFor(tmp)[0]?.config).toEqual(withEnv);
    });

    /**
     * A kept DENY outlives the reason for the gate. The install result has to
     * say so: the gateway refuses the server, so plain success would tell the
     * agent the opposite of what happens (#1569).
     */
    it('reports a kept deny on a re-install that needs no approval', async () => {
      const svc = agent();
      await svc.install('r/k', 'k', remote, ['claude'], tmp);
      svc.setStdioApproval('k', {
        scope: 'workspace',
        workspaceRoot: tmp,
        decision: 'denied',
        expectedFingerprint: mcpApprovalFingerprint(remote),
        expectedRequestedAt: intents.approvalOf('k', 'workspace', tmp)
          ?.requestedAt,
      });
      const plain = { type: 'http' as const, url: remote.url.split('?')[0] };

      const results = await svc.install('r/k', 'k', plain, ['claude'], tmp);

      expect(results[0].approvalBlocked).toBe(true);
      expect(results[0].awaitingApproval).toBeUndefined();
      expect(intents.approvalOf('k', 'workspace', tmp)?.state).toBe('denied');
    });

    it('sends the host fingerprint on an stdio row too, and no variable list', async () => {
      await agent().install('r/k', 'k', stdio, ['claude'], tmp);

      const rows = await service().listInstalled(tmp);
      const row = rows.find(
        (candidate) =>
          candidate.serverKey === 'k' && candidate.origin === 'ptah-intent',
      );
      expect(row?.approvalFingerprint).toBe(mcpApprovalFingerprint(stdio));
      expect(row?.approvalVariables).toBeUndefined();
    });

    it('decides a remote record that uses host variables', async () => {
      const svc = agent();
      await svc.install('r/k', 'k', remote, ['claude'], tmp);

      const approval = svc.setStdioApproval('k', {
        scope: 'workspace',
        workspaceRoot: tmp,
        decision: 'approved',
        expectedFingerprint: mcpApprovalFingerprint(remote),
        expectedRequestedAt: intents.approvalOf('k', 'workspace', tmp)
          ?.requestedAt,
      });

      expect(approval.state).toBe('approved');
      expect(intents.approvalOf('k', 'workspace', tmp)?.state).toBe('approved');
    });

    it('reports a re-install of a blocked command as blocked, not as waiting', async () => {
      const svc = agent();
      await svc.install('r/k', 'k', stdio, ['claude'], tmp);
      svc.setStdioApproval('k', {
        scope: 'workspace',
        workspaceRoot: tmp,
        decision: 'denied',
        expectedFingerprint: mcpApprovalFingerprint(stdio),
        expectedRequestedAt: intents.approvalOf('k', 'workspace', tmp)
          ?.requestedAt,
      });

      const results = await svc.install('r/k', 'k', stdio, ['claude'], tmp);

      // The record is saved as asked, and the deny stands.
      expect(results).toEqual([
        {
          target: 'claude',
          configPath: '',
          success: true,
          approvalBlocked: true,
        },
      ]);
      expect(intents.approvalOf('k', 'workspace', tmp)?.state).toBe('denied');
    });

    it('records a decision and tells the gateway to refresh', async () => {
      const onIntentsChanged = jest.fn();
      const svc = agent({ onIntentsChanged });
      await svc.install('r/k', 'k', stdio, ['claude'], tmp);
      onIntentsChanged.mockClear();

      const approval = svc.setStdioApproval('k', {
        scope: 'workspace',
        workspaceRoot: tmp,
        decision: 'approved',
        expectedFingerprint: mcpApprovalFingerprint(stdio),
        expectedRequestedAt: intents.approvalOf('k', 'workspace', tmp)
          ?.requestedAt,
      });

      expect(approval.state).toBe('approved');
      expect(onIntentsChanged).toHaveBeenCalledTimes(1);
      const rows = await service().listInstalled(tmp);
      expect(
        rows.find((row) => row.origin === 'ptah-intent')?.approval?.state,
      ).toBe('approved');
    });

    it('leaves a denied row visible and does not fire on a refused decision', async () => {
      const onIntentsChanged = jest.fn();
      const svc = agent({ onIntentsChanged });
      await svc.install('r/k', 'k', stdio, ['claude'], tmp);
      onIntentsChanged.mockClear();

      expect(() =>
        svc.setStdioApproval('k', {
          scope: 'workspace',
          workspaceRoot: tmp,
          decision: 'approved',
          expectedFingerprint: 'stale',
        }),
      ).toThrow(expect.objectContaining({ code: 'command-changed' }));
      expect(onIntentsChanged).not.toHaveBeenCalled();

      svc.setStdioApproval('k', {
        scope: 'workspace',
        workspaceRoot: tmp,
        decision: 'denied',
        expectedFingerprint: mcpApprovalFingerprint(stdio),
        expectedRequestedAt: intents.approvalOf('k', 'workspace', tmp)
          ?.requestedAt,
      });
      const rows = await service().listInstalled(tmp);
      expect(
        rows.find((row) => row.origin === 'ptah-intent')?.approval?.state,
      ).toBe('denied');
    });
  });

  describe('uninstall', () => {
    const stdio = { type: 'stdio' as const, command: 'node' };

    it('forgets a recorded intent and writes no config file', async () => {
      await service().install('r/k', 'k', stdio, ['claude', 'cursor'], tmp);

      const results = await service().uninstall('k', ['claude'], tmp);

      expect(results).toEqual([
        { target: 'claude', configPath: '', success: true },
      ]);
      expect(intents.targetsIn('k', 'workspace', tmp)).toEqual(['cursor']);
      expect(reconcileCalls).toBe(0);
      expect(filesBesideIntentStore()).toEqual([]);
    });

    it('reports a key Ptah never recorded as not installed, and leaves the file alone', async () => {
      writeMcpJson({ handwritten: { command: 'node' } });

      const results = await service().uninstall('handwritten', ['claude'], tmp);

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        target: 'claude',
        configPath: '',
        success: false,
      });
      expect(results[0].error).toContain('handwritten');
      expect(results[0].error).toContain('was not installed by Ptah');
      expect(readMcpJson()).toHaveProperty('handwritten');
    });

    it('fails only the requested targets the key was never recorded for', async () => {
      await service().install('r/k', 'k', stdio, ['claude'], tmp);

      const results = await service().uninstall('k', ['claude', 'cursor'], tmp);

      expect(results[0]).toEqual({
        target: 'claude',
        configPath: '',
        success: true,
      });
      expect(results[1]).toMatchObject({ target: 'cursor', success: false });
      expect(intents.has('k')).toBe(false);
    });

    it('has no force path: an unrecorded key is never removed from a config file (D2)', async () => {
      writeMcpJson({
        handwritten: { command: 'node' },
        untouched: { command: 'other' },
      });
      const before = fs.readFileSync(path.join(tmp, '.mcp.json'), 'utf-8');

      const results = await service().uninstall('handwritten', undefined, tmp);

      expect(results.every((result) => !result.success)).toBe(true);
      expect(fs.readFileSync(path.join(tmp, '.mcp.json'), 'utf-8')).toBe(
        before,
      );
      expect(fs.existsSync(path.join(tmp, '.mcp.json.bak'))).toBe(false);
    });
  });

  describe('scoped intent (TASK_2026_853 D-1)', () => {
    let otherWs: string;
    const stdio = { type: 'stdio' as const, command: 'node' };

    // Outside `tmp`: the intent store's `tmp/.ptah` is a workspace-root
    // marker, so a directory under `tmp` would canonicalise to `tmp` itself.
    beforeEach(() => {
      otherWs = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-install-other-'));
      fs.mkdirSync(path.join(otherWs, '.git'));
    });

    afterEach(() => {
      fs.rmSync(otherWs, { recursive: true, force: true });
    });

    it('records a workspace install by default, invisible to another workspace', async () => {
      await service().install('r/k', 'k', stdio, ['claude'], tmp);

      expect(intents.scopeOf('k', tmp)).toBe('workspace');
      expect(intents.listFor(tmp).map((i) => i.serverKey)).toEqual(['k']);
      expect(intents.listFor(otherWs)).toEqual([]);
      expect(service().intentScopeOf('k', otherWs)).toBeUndefined();
    });

    it('refuses a workspace install with no root before saving anything', async () => {
      await expect(
        service().install('r/k', 'k', stdio, ['claude'], undefined),
      ).rejects.toMatchObject({ code: 'workspace-root-required' });
      expect(intents.has('k')).toBe(false);
      expect(reconcileCalls).toBe(0);
    });

    it('records an explicit global install for every workspace', async () => {
      const results = await service().install(
        'r/k',
        'k',
        stdio,
        ['claude'],
        tmp,
        'global',
      );

      expect(results[0]).toMatchObject({ target: 'claude', success: true });
      expect(intents.scopeOf('k', otherWs)).toBe('global');
      expect(intents.targetsIn('k', 'workspace', tmp)).toEqual([]);
    });

    it('merges a second install into the same workspace record', async () => {
      await service().install('r/k', 'k', stdio, ['claude'], tmp);
      await service().install('r/k', 'k', stdio, ['cursor'], tmp);
      expect(intents.listFor(tmp)[0].targets).toEqual(['claude', 'cursor']);
    });

    it('makeGlobal promotes the record and adds opt-in home targets, writing no config file', async () => {
      await service().install('r/k', 'k', stdio, ['claude'], tmp);

      const results = await service().makeGlobal('k', tmp, ['codex']);

      expect(results).toEqual([
        { target: 'claude', configPath: '', success: true },
        { target: 'codex', configPath: '', success: true },
      ]);
      expect(reconcileCalls).toBe(0);
      expect(filesBesideIntentStore()).toEqual([]);
      expect(intents.scopeOf('k', otherWs)).toBe('global');
      expect(intents.listFor(otherWs)[0].targets).toEqual(['claude', 'codex']);
    });

    it('makeGlobal refuses a server this workspace never installed', async () => {
      await service().install('r/k', 'k', stdio, ['claude'], otherWs);
      await expect(service().makeGlobal('k', tmp, [])).rejects.toMatchObject({
        code: 'not-recorded',
      });
      expect(intents.scopeOf('k', otherWs)).toBe('workspace');
    });

    it('a bare uninstall drops this workspace only, leaving another workspace installed', async () => {
      await service().install('r/k', 'k', stdio, ['claude'], tmp);
      await service().install('r/k', 'k', stdio, ['claude'], otherWs);

      await service().uninstall('k', undefined, tmp);

      expect(intents.listFor(tmp)).toEqual([]);
      expect(intents.listFor(otherWs).map((i) => i.serverKey)).toEqual(['k']);
    });

    it('a bare uninstall drops both the global and this workspace record', async () => {
      await service().install('r/k', 'k', stdio, ['claude'], tmp);
      await service().install('r/k', 'k', stdio, ['codex'], tmp, 'global');

      const results = await service().uninstall('k', undefined, tmp);

      expect(results.map((r) => r.target).sort()).toEqual(['claude', 'codex']);
      expect(intents.has('k')).toBe(false);
    });

    it('an explicit workspace uninstall with no root throws before writing', async () => {
      await service().install('r/k', 'k', stdio, ['claude'], tmp);
      await expect(
        service().uninstall('k', undefined, undefined, { scope: 'workspace' }),
      ).rejects.toMatchObject({ code: 'workspace-root-required' });
      expect(intents.scopeOf('k', tmp)).toBe('workspace');
    });
  });
  describe('failure results carry fixed copy (Phase D review L2, L5, L6)', () => {
    const stdio = { type: 'stdio' as const, command: 'node' };

    /** A store whose path is a directory: every read fails with EISDIR. */
    const brokenStore = (): McpIntentStore => {
      const dir = path.join(tmp, 'broken-store');
      fs.mkdirSync(dir, { recursive: true });
      return new McpIntentStore(dir);
    };

    it.each(['read-failed', 'write-failed'] as const)(
      'fails every target with safe copy and diagnostics on %s',
      async (code) => {
        const sentinel = 'synthetic-intent-store-detail';
        jest.spyOn(intents, 'record').mockImplementationOnce(() => {
          throw new McpIntentPersistError(code, path.join(tmp, 'intent.json'), {
            cause: new Error(sentinel),
          });
        });
        const warnings: unknown[] = [];
        const svc = new McpInstallService(countingReconciler(), intents, {
          provenance: 'user',
          homeDir: tmp,
          warn: (_message, detail) => warnings.push(detail),
        });

        const results = await svc.install(
          'r/k',
          'k',
          stdio,
          ['claude', 'codex'],
          tmp,
          'global',
        );

        expect(reconcileCalls).toBe(0);
        const resultCode =
          code === 'read-failed' ? 'intent-unreadable' : 'intent-not-saved';
        expect(results).toEqual([
          {
            target: 'claude',
            configPath: '',
            success: false,
            code: resultCode,
            error:
              code === 'read-failed'
                ? MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable']
                : MCP_INSTALL_RESULT_COPY['intent-not-saved'],
          },
          expect.objectContaining({
            target: 'codex',
            code: resultCode,
          }),
        ]);
        expect(warnings).toEqual([
          expect.objectContaining({ code, serverKey: 'k' }),
        ]);
        expect(JSON.stringify(warnings)).not.toContain(sentinel);
        expect(JSON.stringify(results)).not.toContain(sentinel);
      },
    );

    it('offers recovery when the store becomes unreadable during removal', async () => {
      const svc = service();
      await svc.install('r/k', 'k', stdio, ['claude'], tmp);
      jest.spyOn(intents, 'forget').mockImplementationOnce(() => {
        throw new McpIntentPersistError(
          'read-failed',
          path.join(tmp, 'intent.json'),
          {
            cause: new Error('synthetic-intent-store-detail'),
          },
        );
      });

      await expect(svc.uninstall('k', ['claude'], tmp)).resolves.toEqual([
        {
          target: 'claude',
          configPath: '',
          success: false,
          code: 'intent-unreadable',
          error: MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable'],
        },
      ]);
      expect(intents.targetsIn('k', 'workspace', tmp)).toEqual(['claude']);
    });

    it('makeGlobal rejects with the persistence error', async () => {
      const svc = new McpInstallService(countingReconciler(), brokenStore(), {
        provenance: 'user',
        homeDir: tmp,
      });
      await expect(svc.makeGlobal('k', tmp, ['codex'])).rejects.toMatchObject({
        name: 'McpIntentPersistError',
        code: 'read-failed',
      });
      expect(reconcileCalls).toBe(0);
    });
  });

  describe('linked git worktree (#1469)', () => {
    /** git's linked-worktree layout: `.git` is a FILE with a gitdir pointer. */
    const makeLinkedWorktree = (): void => {
      fs.writeFileSync(
        path.join(tmp, '.git'),
        'gitdir: /repo/.git/worktrees/wt\n',
        'utf-8',
      );
    };

    it('needs no special case: install and uninstall change the intent and write nothing', async () => {
      makeLinkedWorktree();
      const warnings: unknown[] = [];
      const svc = new McpInstallService(countingReconciler(), intents, {
        provenance: 'user',
        homeDir: tmp,
        warn: (message) => warnings.push(message),
      });

      const installed = await svc.install(
        'io.github.x/zernio',
        'zernio',
        { type: 'stdio', command: 'node' },
        ['claude'],
        tmp,
      );
      expect(installed).toEqual([
        { target: 'claude', configPath: '', success: true },
      ]);
      expect(intents.has('zernio')).toBe(true);

      const removed = await svc.uninstall('zernio', ['claude'], tmp);
      expect(removed).toEqual([
        { target: 'claude', configPath: '', success: true },
      ]);
      expect(intents.has('zernio')).toBe(false);

      expect(reconcileCalls).toBe(0);
      expect(warnings).toEqual([]);
      expect(filesBesideIntentStore()).toEqual(['.git']);
    });

    // B24 (decision row 39): the gateway serves a worktree's intents with its
    // main checkout's (`GatewayServerSources.resolve`), so the Installed tab
    // lists them too, resolved through the same `mainCheckoutRoot` seam.
    describe("lists the main checkout's workspace intents the gateway serves", () => {
      const stdio = { type: 'stdio' as const, command: 'node' };
      let worktree: string;
      let mainRoot: string;
      const linked = (): McpInstallService =>
        new McpInstallService(null, intents, {
          provenance: 'user',
          homeDir: tmp,
          mainCheckoutRoot: (root) => (root === worktree ? mainRoot : null),
        });

      /**
       * A root with its own workspace marker, so the intent store keys it as
       * its own workspace rather than walking up to `tmp` (which holds the
       * `.ptah` of the intent store).
       */
      const repoRoot = (name: string): string => {
        const root = path.join(tmp, name);
        fs.mkdirSync(path.join(root, '.ptah'), { recursive: true });
        return root;
      };

      beforeEach(() => {
        worktree = repoRoot('wt');
        mainRoot = repoRoot('main');
      });

      it('adds the main checkout rows after the worktree own rows, removable only there', async () => {
        await linked().install('r/m', 'from-main', stdio, ['claude'], mainRoot);
        await linked().install('r/w', 'own', stdio, ['cursor'], worktree);

        const rows = await linked().listInstalled(worktree);

        expect(
          rows.map((row) => [
            row.serverKey,
            row.target,
            row.scope,
            row.removal,
          ]),
        ).toEqual([
          ['own', 'cursor', 'workspace', 'ptah-managed'],
          ['from-main', 'claude', 'workspace', 'none'],
        ]);
        const fromMain = rows.find((row) => row.serverKey === 'from-main');
        expect(fromMain).toMatchObject({
          origin: 'ptah-intent',
          managedByPtah: true,
          configPath: path.join(tmp, '.ptah', 'mcp-installed.json'),
          config: stdio,
        });
        expect(fromMain?.removalBlockedReason).toContain(mainRoot);
        expect(fromMain?.removalBlockedReason).toContain('Open that folder');
      });

      /**
       * #1506: `setStdioApproval` addresses the OPEN workspace's bucket, so a
       * decision taken in the worktree would not find the main checkout's
       * record. The row says where to decide instead of offering a button
       * that always fails.
       */
      it('marks a pending main checkout row as undecidable here, and keeps its own decidable', async () => {
        const byAgent = (): McpInstallService =>
          new McpInstallService(null, intents, {
            provenance: 'agent',
            homeDir: tmp,
            mainCheckoutRoot: (candidate) =>
              candidate === worktree ? mainRoot : null,
          });
        await byAgent().install(
          'r/m',
          'from-main',
          stdio,
          ['claude'],
          mainRoot,
        );
        await byAgent().install('r/w', 'own', stdio, ['cursor'], worktree);

        const rows = await linked().listInstalled(worktree);
        const fromMain = rows.find((row) => row.serverKey === 'from-main');
        const own = rows.find((row) => row.serverKey === 'own');

        expect(fromMain?.approval?.state).toBe('pending');
        expect(fromMain?.approvalBlockedReason).toContain(mainRoot);
        expect(fromMain?.approvalBlockedReason).toContain('Open that folder');
        expect(own?.approval?.state).toBe('pending');
        expect(own?.approvalBlockedReason).toBeUndefined();
      });

      it('feeds the main checkout rows to the capability inventory too', async () => {
        await linked().install('r/m', 'from-main', stdio, ['claude'], mainRoot);

        const { declarations } = await linked().listDeclarations(worktree);

        expect(declarations).toEqual([
          expect.objectContaining({
            serverKey: 'from-main',
            origin: 'ptah-intent',
            scope: 'workspace',
          }),
        ]);
      });

      it('lists nothing extra outside a linked worktree', async () => {
        await linked().install('r/m', 'from-main', stdio, ['claude'], mainRoot);
        const other = repoRoot('other');

        expect(await linked().listInstalled(other)).toEqual([]);
        // The main checkout itself lists its own record once, as removable.
        expect(
          (await linked().listInstalled(mainRoot)).map((row) => row.removal),
        ).toEqual(['ptah-managed']);
      });

      it('lists a global install once, not again through the main checkout', async () => {
        await linked().install(
          'r/g',
          'g',
          stdio,
          ['codex'],
          undefined,
          'global',
        );

        const rows = await linked().listInstalled(worktree);

        expect(rows.map((row) => [row.serverKey, row.scope])).toEqual([
          ['g', 'global'],
        ]);
      });
    });
  });

  describe('stored secrets of an imported server (#1503)', () => {
    const imported = {
      type: 'stdio' as const,
      command: 'npx',
      env: { TOKEN: 'ptah-secret:env.TOKEN' },
    };
    const envelope = { env: { TOKEN: 'workspace-value' } };
    let slots: Map<string, string>;
    let store: McpIntentStore;
    let secrets: McpImportSecretStore;
    let deleteSlot: jest.Mock;
    let setSlot: jest.Mock;
    let warn: jest.Mock;
    let notified: jest.Mock;
    let svc: McpInstallService;
    let ws: string;
    let other: string;

    const wsKey = (): string => mcpIntentWorkspaceKey(ws);
    const slot = (scope: 'global' | 'workspace', root = ws): string =>
      mcpImportSecretSlot('acme', scope, mcpIntentWorkspaceKey(root));
    const record = (
      scope: 'global' | 'workspace',
      root = ws,
      config: McpServerConfig = imported,
    ): void => {
      store.record({
        serverKey: 'acme',
        registryName: 'cli-import/claude/acme',
        config,
        targets: ['claude', 'cursor'],
        scope,
        ...(scope === 'workspace' ? { workspaceRoot: root } : {}),
        provenance: 'imported',
      });
    };

    beforeEach(() => {
      ws = path.join(tmp, 'ws-a');
      other = path.join(tmp, 'ws-b');
      for (const root of [ws, other]) {
        fs.mkdirSync(path.join(root, '.git'), { recursive: true });
        fs.mkdirSync(path.join(root, '.ptah'), { recursive: true });
      }
      slots = new Map();
      deleteSlot = jest.fn(async (id: string) => {
        slots.delete(id);
      });
      setSlot = jest.fn(async (id: string, value: string) => {
        slots.set(id, value);
      });
      secrets = new McpImportSecretStore({
        getProviderKey: async (id) => slots.get(id),
        setProviderKey: setSlot,
        deleteProviderKey: deleteSlot,
      });
      warn = jest.fn();
      notified = jest.fn();
      store = new McpIntentStore(path.join(tmp, 'secrets-intents.json'));
      svc = new McpInstallService(null, store, {
        homeDir: tmp,
        secrets,
        warn,
        onIntentsChanged: notified,
      });
    });

    it('deletes the slot of the uninstalled record and no other', async () => {
      record('workspace');
      record('workspace', other);
      await secrets.write('acme', envelope, 'workspace', wsKey());
      await secrets.write(
        'acme',
        envelope,
        'workspace',
        mcpIntentWorkspaceKey(other),
      );
      await secrets.write('acme-2', envelope, 'workspace', wsKey());

      const results = await svc.uninstall('acme', undefined, ws);

      expect(results.every((row) => row.success)).toBe(true);
      expect([...slots.keys()].sort()).toEqual(
        [
          slot('workspace', other),
          mcpImportSecretSlot('acme-2', 'workspace', wsKey()),
        ].sort(),
      );
    });

    it('keeps the slot while the record keeps a target', async () => {
      record('workspace');
      await secrets.write('acme', envelope, 'workspace', wsKey());

      await svc.uninstall('acme', ['claude'], ws);
      expect(slots.has(slot('workspace'))).toBe(true);

      await svc.uninstall('acme', ['cursor'], ws);
      expect(slots.size).toBe(0);
    });

    it('keeps the record when its slot cannot be deleted', async () => {
      record('global');
      await secrets.write('acme', envelope, 'global');
      deleteSlot.mockRejectedValueOnce(new Error('keyring text'));

      const results = await svc.uninstall('acme', undefined, ws);

      expect(results.map((row) => row.code)).toEqual([
        'intent-not-saved',
        'intent-not-saved',
      ]);
      expect(store.targetsIn('acme', 'global')).toHaveLength(2);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('keyring text');

      await svc.uninstall('acme', undefined, ws);
      expect(slots.size).toBe(0);
    });

    describe('when the second record of a bare uninstall fails', () => {
      beforeEach(async () => {
        store.record({
          serverKey: 'acme',
          registryName: 'cli-import/codex/acme',
          config: imported,
          targets: ['claude', 'codex'],
          scope: 'global',
          provenance: 'imported',
        });
        record('workspace');
        await secrets.write('acme', envelope, 'global');
        await secrets.write('acme', envelope, 'workspace', wsKey());
      });

      const expectOnlyGlobalRemoved = (results: McpInstallResult[]): void => {
        expect(
          Object.fromEntries(results.map((row) => [row.target, row.code])),
        ).toEqual({
          codex: undefined,
          claude: 'intent-not-saved',
          cursor: 'intent-not-saved',
        });
        expect(results.map((row) => [row.target, row.success])).toContainEqual([
          'codex',
          true,
        ]);
        expect(store.targetsIn('acme', 'global')).toEqual([]);
        expect(store.targetsIn('acme', 'workspace', ws)).toHaveLength(2);
        expect([...slots.keys()]).toEqual([slot('workspace')]);
        expect(notified).toHaveBeenCalledTimes(1);
      };

      it('reports the dropped record when the slot cannot be deleted', async () => {
        deleteSlot.mockImplementation(async (id: string) => {
          if (id === slot('workspace')) throw new Error('locked');
          slots.delete(id);
        });

        expectOnlyGlobalRemoved(await svc.uninstall('acme', undefined, ws));
      });

      it('reports the dropped record when the change is not saved', async () => {
        const forget = store.forget.bind(store);
        jest.spyOn(store, 'forget').mockImplementation((key, options) => {
          if (options?.scope === 'workspace') {
            throw new McpIntentPersistError('write-failed', store.filePath, {
              cause: new Error('disk full'),
            });
          }
          return forget(key, options);
        });

        expectOnlyGlobalRemoved(await svc.uninstall('acme', undefined, ws));
      });

      it('refreshes a running session when the failure is unexpected', async () => {
        const forget = store.forget.bind(store);
        jest.spyOn(store, 'forget').mockImplementation((key, options) => {
          if (options?.scope === 'workspace') throw new Error('unexpected');
          return forget(key, options);
        });

        await expect(svc.uninstall('acme', undefined, ws)).rejects.toThrow(
          'unexpected',
        );

        expect(notified).toHaveBeenCalledTimes(1);
      });
    });

    it.each(['user', 'agent'] as const)(
      'refuses a %s install that names a stored secret and keeps the record',
      async (provenance) => {
        record('global');
        await secrets.write('acme', envelope, 'global');
        const before = store.listFor(ws);
        const installer = new McpInstallService(null, store, {
          homeDir: tmp,
          provenance,
          warn,
          onIntentsChanged: notified,
        });

        for (const config of [
          { type: 'stdio' as const, command: 'other', env: imported.env },
          {
            type: 'http' as const,
            url: 'https://other.example.com/mcp',
            headers: { Authorization: 'ptah-secret:env.TOKEN' },
          },
        ]) {
          expect(
            await installer.install(
              'plugin/x',
              'acme',
              config,
              ['claude'],
              ws,
              'global',
            ),
          ).toEqual([
            {
              target: 'claude',
              configPath: '',
              success: false,
              code: 'intent-not-saved',
              error: MCP_INSTALL_RESULT_COPY['intent-not-saved'],
            },
          ]);
        }

        expect(store.listFor(ws)).toEqual(before);
        expect(notified).not.toHaveBeenCalled();
        expect(JSON.stringify(warn.mock.calls)).not.toContain('ptah-secret:');
      },
    );

    it('still installs a server with ordinary environment values', async () => {
      const config = {
        type: 'stdio' as const,
        command: 'npx',
        env: { MODE: 'fast', HOME_DIR: '${HOME}' },
      };

      const results = await svc.install('r/x', 'plain', config, ['claude'], ws);

      expect(results[0].success).toBe(true);
      expect(store.listFor(ws)[0].config).toEqual(config);
    });

    it('gives every pair of workspace and server key its own slot', () => {
      const first = mcpImportSecretSlot('v2.x', 'workspace', '/w/app');
      const second = mcpImportSecretSlot('x', 'workspace', '/w/app.v2');

      expect(first).not.toBe(second);
      expect(first).not.toContain('/w/app');
      expect(mcpImportSecretSlot('v2.x', 'workspace', '/w/app')).toBe(first);
    });

    it('never answers with the global slot for a workspace without a key', async () => {
      await secrets.write('acme', envelope, 'global');

      for (const key of [undefined, '']) {
        expect(() => mcpImportSecretSlot('acme', 'workspace', key)).toThrow();
        await expect(secrets.read('acme', 'workspace', key)).rejects.toThrow();
        await expect(
          secrets.delete('acme', 'workspace', key),
        ).rejects.toThrow();
      }
      expect([...slots.keys()]).toEqual([slot('global')]);
    });

    it('uninstalls a server with no stored secret when the store is broken', async () => {
      record('workspace', ws, { type: 'stdio', command: 'npx' });
      deleteSlot.mockRejectedValue(new Error('locked'));

      const results = await svc.uninstall('acme', undefined, ws);

      expect(results.every((row) => row.success)).toBe(true);
      expect(store.targetsIn('acme', 'workspace', ws)).toEqual([]);
    });

    it('puts the slot back when the record could not be dropped', async () => {
      record('workspace');
      await secrets.write('acme', envelope, 'workspace', wsKey());
      jest.spyOn(store, 'forget').mockImplementationOnce(() => {
        throw new McpIntentPersistError('write-failed', store.filePath, {
          cause: new Error('disk full'),
        });
      });

      const results = await svc.uninstall('acme', undefined, ws);

      expect(results[0].code).toBe('intent-not-saved');
      expect(await secrets.readExact('acme', 'workspace', wsKey())).toEqual(
        envelope,
      );
    });

    it('moves the slot to global with the promoted record', async () => {
      record('global', ws, { ...imported, command: 'old' });
      record('workspace');
      await secrets.write('acme', { env: { OLD: 'old-value' } }, 'global');
      await secrets.write('acme', envelope, 'workspace', wsKey());

      await svc.makeGlobal('acme', ws, []);

      expect([...slots.keys()]).toEqual([slot('global')]);
      const [inOther] = store.listFor(other);
      expect(
        resolveMcpSecretReferences(
          inOther.config,
          await secrets.read('acme', inOther.scope, inOther.workspaceKey),
        ),
      ).toEqual({ ...imported, env: envelope.env });
    });

    it('promotes nothing when the slot cannot be copied', async () => {
      record('workspace');
      await secrets.write('acme', envelope, 'workspace', wsKey());
      setSlot.mockRejectedValueOnce(new Error('locked'));

      await expect(svc.makeGlobal('acme', ws, [])).rejects.toThrow('locked');

      expect(store.targetsIn('acme', 'global')).toEqual([]);
      expect(store.targetsIn('acme', 'workspace', ws)).toHaveLength(2);
      expect([...slots.keys()]).toEqual([slot('workspace')]);
      expect(notified).not.toHaveBeenCalled();
    });

    it('takes the global copy back when the promotion is not saved', async () => {
      record('workspace');
      await secrets.write('acme', envelope, 'workspace', wsKey());
      jest.spyOn(store, 'makeGlobal').mockImplementationOnce(() => {
        throw new McpIntentPersistError('write-failed', store.filePath, {
          cause: new Error('disk full'),
        });
      });

      await expect(svc.makeGlobal('acme', ws, [])).rejects.toThrow(
        McpIntentPersistError,
      );

      expect([...slots.keys()]).toEqual([slot('workspace')]);
    });
  });
});
