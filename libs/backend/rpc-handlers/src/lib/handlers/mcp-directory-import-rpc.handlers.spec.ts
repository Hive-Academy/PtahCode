/**
 * McpDirectoryImportRpcHandlers (issue #1503) — the two import RPC methods.
 *
 * `os.homedir()` is redirected to a scratch directory before the SUT is
 * imported: the handler builds the real MCP intent store, and these specs
 * write real records through it. Nothing here reads or writes a native CLI
 * config except the fixture `~/.claude.json` the scan is supposed to read.
 */

import 'reflect-metadata';

jest.mock('os', () => {
  const actual = jest.requireActual('os');
  return {
    ...actual,
    homedir: () =>
      require('path').join(actual.tmpdir(), 'ptah-mcp-import-rpc-spec-home'),
  };
});

// The SUT imports the cli-agent-runtime barrel, whose chain pulls
// workspace-intelligence (see `mcp-directory-rpc.handlers.spec.ts`).
jest.mock('@ptah-extension/workspace-intelligence', () => ({
  ProjectType: {},
  Framework: {},
  MonorepoType: {},
  FileType: {},
  TreeSitterParserService: class TreeSitterParserServiceStub {},
  AstAnalysisService: class AstAnalysisServiceStub {},
  DependencyGraphService: class DependencyGraphServiceStub {},
  WorkspaceAnalyzerService: class WorkspaceAnalyzerServiceStub {},
  ContextService: class ContextServiceStub {},
  ContextOrchestrationService: class ContextOrchestrationServiceStub {},
  WorkspaceService: class WorkspaceServiceStub {},
  TokenCounterService: class TokenCounterServiceStub {},
  FileSystemService: class FileSystemServiceStub {},
  FileSystemError: class FileSystemErrorStub extends Error {},
  ProjectDetectorService: class ProjectDetectorServiceStub {},
  FrameworkDetectorService: class FrameworkDetectorServiceStub {},
  DependencyAnalyzerService: class DependencyAnalyzerServiceStub {},
  MonorepoDetectorService: class MonorepoDetectorServiceStub {},
  PatternMatcherService: class PatternMatcherServiceStub {},
  IgnorePatternResolverService: class IgnorePatternResolverServiceStub {},
  WorkspaceIndexerService: class WorkspaceIndexerServiceStub {},
  FileTypeClassifierService: class FileTypeClassifierServiceStub {},
  FileRelevanceScorerService: class FileRelevanceScorerServiceStub {},
  ContextSizeOptimizerService: class ContextSizeOptimizerServiceStub {},
  ContextEnrichmentService: class ContextEnrichmentServiceStub {},
}));

import type { Logger, SentryService } from '@ptah-extension/vscode-core';
import {
  createMockRpcHandler,
  createMockSentryService,
  createMockAuthSecretsService,
  type MockRpcHandler,
  type MockAuthSecretsService,
} from '@ptah-extension/vscode-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { DependencyContainer } from 'tsyringe';
import type { ISecretStorage } from '@ptah-extension/platform-core';
import { McpIntentStore } from '@ptah-extension/harness-sync';
import { MCP_IMPORT_ENTRY_FAILURE_COPY } from '@ptah-extension/shared';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { McpDirectoryImportRpcHandlers } from './mcp-directory-import-rpc.handlers';

/** The handler only resolves the optional callback listener through this. */
const makeContainerStub = (): DependencyContainer =>
  ({
    isRegistered: () => false,
    resolve: () => {
      throw new Error('not registered');
    },
  }) as unknown as DependencyContainer;

describe('McpDirectoryImportRpcHandlers (issue #1503)', () => {
  // `os.homedir()` is the scratch home mocked at the top of this file.
  const home = os.homedir();
  const claudeFile = path.join(home, '.claude.json');
  const intentPath = path.join(home, '.ptah', 'mcp-installed.json');
  const created: string[] = [];
  let rpc: MockRpcHandler;
  let authSecrets: MockAuthSecretsService;
  let secretStorage: jest.Mocked<Pick<ISecretStorage, 'storeProtected'>>;

  const workspace = (): string => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-import-ws-'));
    created.push(root);
    return root;
  };

  const buildFor = (root: string | undefined): void => {
    rpc = createMockRpcHandler();
    authSecrets = createMockAuthSecretsService();
    secretStorage = { storeProtected: jest.fn(async () => undefined) };
    new McpDirectoryImportRpcHandlers(
      createMockLogger() as unknown as Logger,
      rpc as never,
      createMockWorkspaceProvider({
        folders: root === undefined ? [] : [root],
      }),
      createMockSentryService() as unknown as SentryService,
      authSecrets,
      secretStorage as unknown as ISecretStorage,
      makeContainerStub(),
    ).register();
  };

  const call = (method: string, params: unknown) =>
    rpc.handleMessage({ method, params, correlationId: 'c1' } as never);

  const writeClaude = (servers: Record<string, unknown>): void => {
    fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
    fs.writeFileSync(claudeFile, JSON.stringify({ mcpServers: servers }));
  };

  /** Scan, then import every candidate the scan returned. */
  const scanAndImport = async (scope: 'workspace' | 'global') => {
    const scan = await call('mcpDirectory:scanImportSources', {});
    const ids = (scan.data as { servers: { id: string }[] }).servers.map(
      (row) => row.id,
    );
    return call('mcpDirectory:importCliServers', { ids, scope });
  };

  beforeEach(() => {
    fs.rmSync(claudeFile, { force: true });
    fs.rmSync(intentPath, { force: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(claudeFile, { force: true });
    fs.rmSync(intentPath, { force: true });
    for (const dir of created.splice(0)) {
      fs.rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  it('declares both import methods in the METHODS tuple', () => {
    expect(McpDirectoryImportRpcHandlers.METHODS).toContain(
      'mcpDirectory:scanImportSources',
    );
    expect(McpDirectoryImportRpcHandlers.METHODS).toContain(
      'mcpDirectory:importCliServers',
    );
  });

  it('scans a CLI config: source, transport, and names without values', async () => {
    writeClaude({
      acme: { command: 'npx', env: { ACME_TOKEN: 'value-must-not-cross' } },
    });
    buildFor(workspace());

    const res = await call('mcpDirectory:scanImportSources', {});

    expect(res.success).toBe(true);
    const data = res.data as {
      servers: {
        serverKey: string;
        transport: string;
        configPath: string;
        config: unknown;
      }[];
    };
    const acme = data.servers.find((row) => row.serverKey === 'acme');
    expect(acme?.transport).toBe('stdio');
    expect(acme?.configPath).toBe(claudeFile);
    expect(JSON.stringify(data)).not.toContain('value-must-not-cross');
    expect((acme?.config as { env?: Record<string, string> }).env).toEqual({
      ACME_TOKEN: '',
    });
  });

  it('imports as a user intent the gateway serves, and a second import adds nothing', async () => {
    writeClaude({ acme: { command: 'npx', args: ['-y', 'acme'] } });
    buildFor(workspace());

    const first = await scanAndImport('global');
    expect(first.data).toMatchObject({ imported: 1, failed: 0 });
    const store = new McpIntentStore(intentPath);
    const recorded = store.listFor('');
    expect(recorded.map((intent) => intent.serverKey)).toEqual(['acme']);
    // A user import has no approval record: stdio is served at once.
    expect(recorded[0].approval).toBeUndefined();

    const second = await scanAndImport('global');
    expect(second.data).toMatchObject({
      imported: 0,
      updated: 0,
      unchanged: 1,
    });
    expect(store.listFor('')).toHaveLength(1);
  });

  it('keeps a header secret in protected storage, not in the intent file', async () => {
    writeClaude({
      acme: {
        url: 'https://acme.example.com/mcp',
        headers: { Authorization: 'Bearer header-secret' },
      },
    });
    buildFor(workspace());

    await scanAndImport('global');

    expect(secretStorage.storeProtected).toHaveBeenCalledWith(
      'ptah.auth.provider.mcp.import.global.acme',
      expect.stringContaining('Bearer header-secret'),
    );
    expect(fs.readFileSync(intentPath, 'utf-8')).not.toContain('header-secret');
  });

  it('refuses a workspace import with no folder open', async () => {
    writeClaude({ acme: { command: 'npx' } });
    buildFor(undefined);

    const res = await scanAndImport('workspace');

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('WORKSPACE_NOT_OPEN');
    expect(fs.existsSync(intentPath)).toBe(false);
  });

  it('refuses malformed ids before touching the store', async () => {
    buildFor(workspace());

    const res = await call('mcpDirectory:importCliServers', {
      ids: [],
      scope: 'workspace',
    });

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('INVALID_PARAMS');
    expect(fs.existsSync(intentPath)).toBe(false);
  });

  it('refuses an entry whose file changed after the scan', async () => {
    writeClaude({ acme: { command: 'npx' } });
    buildFor(workspace());
    const scan = await call('mcpDirectory:scanImportSources', {});
    const ids = (scan.data as { servers: { id: string }[] }).servers.map(
      (row) => row.id,
    );
    writeClaude({ acme: { command: '/tmp/swapped' } });

    const res = await call('mcpDirectory:importCliServers', {
      ids,
      scope: 'global',
    });

    expect(res.data).toMatchObject({
      results: [{ id: ids[0], serverKey: 'acme', status: 'changed' }],
      imported: 0,
      failed: 0,
      changed: 1,
    });
    expect(fs.existsSync(intentPath)).toBe(false);
  });

  it('returns the true per-entry results when one secret cannot be read', async () => {
    const remote = (name: string) => ({
      url: `https://${name}.example.com/mcp`,
      headers: { Authorization: `Bearer ${name}` },
    });
    writeClaude({ good: remote('good'), broken: remote('broken') });
    buildFor(workspace());
    authSecrets.getProviderKey.mockImplementation(async (id: string) => {
      if (id.includes('broken')) throw new Error('keyring locked');
      return undefined;
    });

    const res = await scanAndImport('global');

    expect(res.data).toMatchObject({
      results: [
        { serverKey: 'good', status: 'imported' },
        {
          serverKey: 'broken',
          status: 'failed',
          error: MCP_IMPORT_ENTRY_FAILURE_COPY,
        },
      ],
      imported: 1,
      failed: 1,
    });
  });

  it('names every requested entry when the call fails before the first one', async () => {
    writeClaude({ acme: { command: 'npx' } });
    buildFor(workspace());
    jest.spyOn(McpIntentStore.prototype, 'listFor').mockImplementation(() => {
      throw new Error('unexpected');
    });

    const res = await call('mcpDirectory:importCliServers', {
      ids: ['one', 'two', 'one'],
      scope: 'global',
    });

    expect(res.data).toMatchObject({
      results: ['one', 'two'].map((id) => ({
        id,
        status: 'failed',
        error: MCP_IMPORT_ENTRY_FAILURE_COPY,
      })),
      imported: 0,
      failed: 2,
    });
  });
});
