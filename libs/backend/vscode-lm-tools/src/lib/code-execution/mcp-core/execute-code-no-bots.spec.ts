import 'reflect-metadata';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  IFileSystemProvider,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';

function readNamespaceBuilderExportNames(): string[] {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'namespace-builders', 'index.ts'),
    'utf8',
  );
  const names: string[] = [];
  const blockPattern = /export\s*{([^}]*)}\s*from/g;
  let block: RegExpExecArray | null;
  while ((block = blockPattern.exec(source))) {
    for (const rawItem of block[1].split(',')) {
      const item = rawItem.trim();
      if (!item || item.startsWith('type ')) continue;
      const parts = item.split(/\s+as\s+/);
      names.push(parts[parts.length - 1].trim());
    }
  }
  return names;
}

const NAMESPACE_BUILDER_EXPORT_NAMES = readNamespaceBuilderExportNames();

jest.mock('../namespace-builders', () => {
  const mocked: Record<string, jest.Mock> = {};
  for (const name of NAMESPACE_BUILDER_EXPORT_NAMES) {
    mocked[name] = jest.fn(() => ({}));
  }
  return mocked;
});

jest.mock('@ptah-extension/vscode-core', () => ({
  TOKENS: new Proxy(
    {},
    { get: (_target, prop) => Symbol.for(`vscode-core:${String(prop)}`) },
  ),
  Logger: class LoggerStub {},
  FileSystemManager: class FileSystemManagerStub {},
}));

jest.mock('@ptah-extension/workspace-intelligence', () => ({
  WorkspaceAnalyzerService: class WorkspaceAnalyzerServiceStub {},
  ContextOrchestrationService: class ContextOrchestrationServiceStub {},
  ContextSizeOptimizerService: class ContextSizeOptimizerServiceStub {},
  MonorepoDetectorService: class MonorepoDetectorServiceStub {},
  DependencyAnalyzerService: class DependencyAnalyzerServiceStub {},
  FileRelevanceScorerService: class FileRelevanceScorerServiceStub {},
  TokenCounterService: class TokenCounterServiceStub {},
  WorkspaceIndexerService: class WorkspaceIndexerServiceStub {},
  ProjectDetectorService: class ProjectDetectorServiceStub {},
  TreeSitterParserService: class TreeSitterParserServiceStub {},
  AstAnalysisService: class AstAnalysisServiceStub {},
  ContextEnrichmentService: class ContextEnrichmentServiceStub {},
  DependencyGraphService: class DependencyGraphServiceStub {},
  CODE_SYMBOL_INDEXER: Symbol.for('workspace-intelligence:CODE_SYMBOL_INDEXER'),
  supportedLanguagesFor: (): readonly string[] => [],
}));

jest.mock('@ptah-extension/task-specs', () => ({
  TASK_SPECS_TOKENS: new Proxy(
    {},
    { get: (_target, prop) => Symbol.for(`task-specs:${String(prop)}`) },
  ),
}));

jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  AgentProcessManager: class AgentProcessManagerStub {},
  CliDetectionService: class CliDetectionServiceStub {},
  McpRegistryProvider: class McpRegistryProviderStub {},
  McpInstallService: class McpInstallServiceStub {},
  SkillsShApiClient: class SkillsShApiClientStub {},
  parentLanePermission: jest.fn(),
  CLI_AGENT_RUNTIME_TOKENS: {
    AGENT_REPORT_ROUTER: Symbol.for('AgentReportRouter'),
    AGENT_ROLE_RESOLVER: Symbol.for('AgentRoleResolver'),
    SESSION_SPAWNER: Symbol.for('SessionSpawner'),
  },
}));

import { HELP_DOCS } from '../namespace-builders/system-namespace.builders';
import { PtahAPIBuilder } from '../ptah-api-builder.service';
import type { PtahAPI } from '../types';
import { describeApi, executeCode } from './code-execution.engine';
import type { DiagnosticsCacheInvalidator } from '../../diagnostics/diagnostics-cache-invalidator.service';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function buildTestApi(): PtahAPI {
  const workspaceProvider = {
    getWorkspaceRoot: () => '/fixture/workspace',
    getWorkspaceFolders: () => ['/fixture/workspace'],
    getConfiguration: () => undefined,
  } as unknown as IWorkspaceProvider;
  const fileSystemManager = {} as IFileSystemProvider;
  const logger = makeLogger();
  const builder = new (
    PtahAPIBuilder as unknown as new (...args: unknown[]) => PtahAPIBuilder
  )(
    {}, // workspaceAnalyzer
    {}, // contextOrchestration
    logger,
    {}, // fileSystemManager
    {}, // contextOptimizer
    {}, // monorepoDetector
    {}, // dependencyAnalyzer
    {}, // relevanceScorer
    {}, // tokenCounter
    {}, // workspaceIndexer
    {}, // projectDetector
    {}, // contextEnrichment
    {}, // dependencyGraph
    {}, // treeSitterParser
    {}, // astAnalysis
    {}, // agentProcessManager
    {}, // cliDetectionService
    workspaceProvider,
    fileSystemManager,
    {}, // diagnosticsProvider
    {}, // secretStorage
    undefined, // sdkSessionLifecycleManager
    undefined, // enhancedPromptsService
    undefined, // pluginLoader
    undefined, // harnessReconciler
    undefined, // ptahCliRegistry
    undefined, // memorySearch
    undefined, // memoryUsageRecorder
    undefined, // memoryStore
    undefined, // knowledgeAgent
    undefined, // codeSymbolReader
    undefined, // memoryWriter
    undefined, // symbolIndexer
    undefined, // webviewManager
    undefined, // ideCapabilities
    undefined, // browserCapabilities
    undefined, // skillsShApiClient
    undefined, // taskWriter
    undefined, // taskIndex
    undefined, // agentReportRouter
    undefined, // agentRoleResolver
    { start: () => undefined } as unknown as DiagnosticsCacheInvalidator,
  );
  return builder.build();
}

describe('execute_code ptah.* namespace excludes bots', () => {
  it('has no bots key and no function name containing "bot" in PtahAPIBuilder.build() or describeApi()', () => {
    const api = buildTestApi();
    const topKeys = Object.keys(api);
    expect(topKeys.some((key) => /bot/i.test(key))).toBe(false);
    expect((api as unknown as Record<string, unknown>)['bots']).toBeUndefined();

    const { scope, shapeJson } = describeApi(api);
    const shape = JSON.parse(shapeJson) as Record<string, unknown>;
    expect(Object.keys(shape).some((key) => /bot/i.test(key))).toBe(false);

    const botPaths = [...scope].filter((entry) => /bot/i.test(entry));
    expect(botPaths).toEqual([]);
  });

  it('exposes no bots key or bot function inside executeCode sandbox and HELP_DOCS', async () => {
    const api = buildTestApi();
    const logger = makeLogger();

    const keys = (await executeCode('return Object.keys(ptah);', 20_000, {
      ptahAPI: api,
      logger,
    })) as string[];
    expect(keys.some((key) => /bot/i.test(key))).toBe(false);
    expect(keys).not.toContain('bots');

    await expect(
      executeCode('return typeof ptah.bots;', 20_000, {
        ptahAPI: api,
        logger,
      }),
    ).rejects.toThrow(/namespace does not exist/i);
    await expect(
      executeCode('return typeof ptah.bot;', 20_000, {
        ptahAPI: api,
        logger,
      }),
    ).rejects.toThrow(/namespace does not exist/i);

    const helpText = JSON.stringify(HELP_DOCS);
    expect(helpText).not.toMatch(/\bptah\.bots?\b/i);
  });
});
