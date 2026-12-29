/**
 * HarnessRpcHandlers — thin facade specs. Locks these invariants:
 *   1. `register()` wires exactly the `METHODS` entries, in order.
 *   2. Each method delegates to the expected service on the happy path.
 *   3. `runRpc` funnels thrown errors into Sentry + re-throws (via design-agents).
 *   4. `harness:start-new-project` enables the SaaS plugin, focuses chat,
 *      broadcasts the workflow-open message, and is best-effort on soft fails.
 *   5. `harness:workflow-prompt` delegates to HarnessWorkflowPromptService.
 * Service-level behaviour (LLM, streams, fs I/O) lives in per-service specs.
 */

import 'reflect-metadata';

// The `vscode-lm-tools` barrel pulls a module cycle that does not load under
// Jest (the same reason `web-search-rpc.handlers.spec.ts` stubs it). The
// project-state IO module has no such cycle, so the REAL read, seed and
// archive code runs here against the in-memory file system mock.
jest.mock('@ptah-extension/vscode-lm-tools', () => {
  const actualSkillDrafts = jest.requireActual(
    '../../../../vscode-lm-tools/src/lib/code-execution/namespace-builders/skill-drafts',
  ) as typeof import('@ptah-extension/vscode-lm-tools');
  return {
    ...jest.requireActual(
      '../../../../vscode-lm-tools/src/lib/project-state/project-state-io',
    ),
    ...actualSkillDrafts,
    writeHarnessSkillSource: jest.fn(actualSkillDrafts.writeHarnessSkillSource),
  };
});
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';

/**
 * `probeStackToolchain` lives behind the `workspace-intelligence` barrel, and
 * that barrel also re-exports the tree-sitter loader, which reads
 * `import.meta.url` — legal in the bundled hosts, unparseable under Jest's CJS
 * transform. Mocking the module keeps this spec loadable AND makes the probe
 * observable, which is what the two "who gets probed" cases below need.
 */
jest.mock('@ptah-extension/workspace-intelligence', () => ({
  probeStackToolchain: jest.fn(),
}));

import { writeHarnessSkillSource } from '@ptah-extension/vscode-lm-tools';
import { probeStackToolchain } from '@ptah-extension/workspace-intelligence';
import type {
  HarnessStartNewProjectResult,
  ToolchainProbeResult,
} from '@ptah-extension/shared';

import {
  RpcUserError,
  type Logger,
  type RpcHandler,
  type SentryService,
} from '@ptah-extension/vscode-core';
import {
  createMockRpcHandler,
  createMockSentryService,
  type MockRpcHandler,
} from '@ptah-extension/vscode-core/testing';
import type { PluginLoaderService } from '@ptah-extension/agent-sdk';
import type {
  HarnessPropagationService,
  SkillSyncGate,
} from '@ptah-extension/harness-sync';
import type { HarnessHealth, SkillSummary } from '@ptah-extension/shared';
import { summarizeHarnessHealth } from '@ptah-extension/shared';
import { runWithRpcSource } from '../remote-access';
import {
  FileType,
  PlatformType,
  type IPlatformInfo,
} from '@ptah-extension/platform-core';
import type {
  IWorkspaceProvider,
  IPlatformCommands,
} from '@ptah-extension/platform-core';
import {
  createMockWorkspaceProvider,
  createMockPlatformCommands,
  createMockFileSystemProvider,
  type MockFileSystemProvider,
  type MockPlatformCommands,
} from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { DependencyContainer } from 'tsyringe';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { HarnessRpcHandlers } from './harness-rpc.handlers';
import { HarnessProposalStore } from '../harness/config/harness-proposal-store.service';
import type { HarnessHealthRpcService } from '../harness/health/harness-health-rpc.service';
import type { HarnessSkillSelectionRpcService } from '../harness/selection/harness-skill-selection-rpc.service';
import type { HarnessWorkspaceContextService } from '../harness/workspace/harness-workspace-context.service';
import type { HarnessSuggestionService } from '../harness/ai/harness-suggestion.service';
import type { HarnessSubagentDesignService } from '../harness/ai/harness-subagent-design.service';
import type { HarnessSkillGenerationService } from '../harness/ai/harness-skill-generation.service';
import type { HarnessDocumentGenerationService } from '../harness/ai/harness-document-generation.service';
import type { HarnessPromptBuilderService } from '../harness/config/harness-prompt-builder.service';
import type { HarnessConfigStore } from '../harness/config/harness-config-store.service';
import type { HarnessAgentFileWriterService } from '../harness/config/harness-agent-file-writer.service';
import type { HarnessWorkflowPromptService } from '../harness/ai/harness-workflow-prompt.service';
import type { HarnessFsService } from '../harness/io/harness-fs.service';
import type { HarnessMcpInstallService } from '../harness/io/harness-mcp-install.service';
import type { HarnessSkillInstallService } from '../harness/io/harness-skill-install.service';

type Mocked<T> = jest.Mocked<T>;

/** `discoverAvailableSkills()` output for skills that are present and enabled. */
function installedSkills(...ids: string[]): SkillSummary[] {
  return ids.map((id) => ({
    id,
    descriptorId: `ptah-nx-saas:${id}`,
    invocationName: id,
    name: id,
    description: id,
    source: 'plugin' as const,
    provenance: 'bundled' as const,
    sourceId: 'ptah-nx-saas',
    invocability: 'invocable' as const,
    isActive: true,
  }));
}

/** What discovery reports once `ptah-nx-saas` is enabled — the Node/TS default. */
const NODE_TS_SKILLS = [
  'saas-workspace-initializer',
  'nx-workspace-architect',
  'ddd-architecture',
];

/**
 * Every slot of the Node/TS profile's skill set, in the order
 * `collectProfileSkillSlugs` emits them.
 *
 * Longer than {@link NODE_TS_SKILLS} on purpose: the allowlist is written from
 * the profile, so it also carries the two `ptah-core` skills that the guided
 * flow's design stage and page publishing need (TASK_2026_2576). Discovery
 * still reports only what the mocked plugin ships.
 */
const NODE_TS_PROFILE_SKILLS = [
  ...NODE_TS_SKILLS,
  'ui-ux-designer',
  'ptah-surface-authoring',
];

interface MockContainer extends jest.Mocked<
  Pick<DependencyContainer, 'resolve'>
> {
  __register(token: symbol | string, service: unknown): void;
}

function createMockContainer(): MockContainer {
  const services = new Map<symbol | string, unknown>();
  const mock = {
    resolve: jest.fn((token: symbol | string): unknown => {
      if (services.has(token)) {
        return services.get(token);
      }
      throw new Error(
        `MockContainer: no service registered for token ${String(token)}`,
      );
    }),
    __register(token: symbol | string, service: unknown): void {
      services.set(token, service);
    },
  } as unknown as MockContainer;
  return mock;
}

interface Suite {
  handlers: HarnessRpcHandlers;
  rpc: MockRpcHandler;
  sentry: ReturnType<typeof createMockSentryService>;
  logger: ReturnType<typeof createMockLogger>;
  pluginLoader: jest.Mocked<
    Pick<
      PluginLoaderService,
      | 'getWorkspacePluginConfig'
      | 'getWorkspacePluginConfigForWrite'
      | 'getEffectivePluginConfig'
      | 'discoverSkillsForPlugins'
      | 'resolvePluginPaths'
      | 'saveWorkspacePluginConfig'
    >
  >;
  harnessPropagation: jest.Mocked<
    Pick<HarnessPropagationService, 'propagate' | 'propagateWithReport'>
  >;
  platformCommands: MockPlatformCommands;
  workspaceProvider: ReturnType<typeof createMockWorkspaceProvider>;
  container: MockContainer;
  workspaceContext: Mocked<HarnessWorkspaceContextService>;
  suggestion: Mocked<HarnessSuggestionService>;
  subagentDesign: Mocked<HarnessSubagentDesignService>;
  skillGeneration: Mocked<HarnessSkillGenerationService>;
  documentGeneration: Mocked<HarnessDocumentGenerationService>;
  promptBuilder: Mocked<HarnessPromptBuilderService>;
  configStore: Mocked<HarnessConfigStore>;
  agentFileWriter: Mocked<HarnessAgentFileWriterService>;
  workflowPrompt: Mocked<HarnessWorkflowPromptService>;
  fsService: Mocked<HarnessFsService>;
  mcpInstall: Mocked<HarnessMcpInstallService>;
  skillInstall: Mocked<HarnessSkillInstallService>;
  skillSyncGate: jest.Mocked<Pick<SkillSyncGate, 'keepSelected' | 'resolve'>>;
  fileSystem: MockFileSystemProvider;
  newProjectFacts: { extract: jest.Mock };
}

/**
 * What a reconcile of an untouched fixture workspace reports. The facade only
 * reads `targets` (to log counts) and treats any resolved value as success, so
 * an empty-but-well-formed health payload is the honest default here.
 */
function cleanHealth(): HarnessHealth {
  return {
    workspaceRoot: '/ws',
    generatedAt: '2026-01-01T00:00:00.000Z',
    mode: 'full',
    reason: 'test',
    sources: 'ok',
    targets: [],
    collisions: [],
  };
}

function buildSuite(
  folders: string[] = ['/ws'],
  hostType: PlatformType = PlatformType.Electron,
): Suite {
  const logger = createMockLogger();
  const rpc = createMockRpcHandler();
  const sentry = createMockSentryService();

  const pluginLoader = {
    getWorkspacePluginConfig: jest.fn().mockReturnValue({
      enabledPluginIds: [],
      disabledSkillIds: [],
    }),
    getEffectivePluginConfig: jest.fn(),
    getWorkspacePluginConfigForWrite: jest.fn(async () =>
      pluginLoader.getWorkspacePluginConfig(),
    ),
    discoverSkillsForPlugins: jest.fn(),
    resolvePluginPaths: jest.fn().mockReturnValue([]),
    saveWorkspacePluginConfig: jest.fn().mockResolvedValue(undefined),
  } as unknown as Suite['pluginLoader'];
  const harnessPropagation = {
    propagate: jest.fn().mockResolvedValue(cleanHealth()),
    propagateWithReport: jest.fn().mockResolvedValue({
      health: cleanHealth(),
      userLayer: 'refreshed',
    }),
  } as unknown as Suite['harnessPropagation'];
  const workspaceProvider = createMockWorkspaceProvider({ folders });
  const platformCommands = createMockPlatformCommands();
  const container = createMockContainer();

  const workspaceContext = {
    requireWorkspaceRoot: jest.fn().mockReturnValue('/ws'),
    resolveWorkspaceContext: jest.fn().mockResolvedValue({
      projectName: 'demo',
      projectType: 'node',
      frameworks: [],
      languages: ['TypeScript'],
    }),
    getAvailableAgents: jest.fn().mockReturnValue([]),
    discoverAvailableSkills: jest.fn().mockReturnValue([]),
    isWorkspaceEffectivelyEmpty: jest.fn().mockResolvedValue(false),
  } as unknown as Mocked<HarnessWorkspaceContextService>;
  pluginLoader.getEffectivePluginConfig.mockImplementation(async () => ({
    config: pluginLoader.getWorkspacePluginConfig(),
    fingerprint: 'test',
    overlayPluginPaths: ['/plugins'],
  }));
  pluginLoader.discoverSkillsForPlugins.mockImplementation(
    (_paths: string[], root?: string) =>
      workspaceContext.discoverAvailableSkills(root).map((skill) => ({
        skillId: skill.id,
        descriptorId: skill.descriptorId,
        invocationName: skill.invocationName,
        displayName: skill.name,
        description: skill.description,
        pluginId: skill.sourceId,
        sourceId: skill.sourceId,
        source: skill.provenance,
        invocability: skill.invocability,
      })),
  );

  const suggestion = {
    buildSuggestionFromPersona: jest.fn().mockResolvedValue({
      suggestedAgents: {},
      suggestedSkills: [],
      suggestedMcpServers: [],
      generatedPrompt: '',
      reasoning: '',
    }),
    analyzeIntent: jest.fn().mockResolvedValue({
      persona: { label: '', description: '', goals: [] },
      suggestedAgents: {},
      suggestedSubagents: [],
      suggestedSkillIds: [],
      suggestedSkillSpecs: [],
      generatedPrompt: '',
      suggestedMcpServers: [],
      summary: '',
      reasoning: '',
    }),
  } as unknown as Mocked<HarnessSuggestionService>;

  const subagentDesign = {
    designSubagentFleet: jest
      .fn()
      .mockResolvedValue({ subagents: [], reasoning: '' }),
  } as unknown as Mocked<HarnessSubagentDesignService>;
  const skillGeneration = {
    generateSkillSpecs: jest
      .fn()
      .mockResolvedValue({ skills: [], reasoning: '' }),
  } as unknown as Mocked<HarnessSkillGenerationService>;
  const documentGeneration = {
    generateComprehensiveDocument: jest
      .fn()
      .mockResolvedValue({ document: '# doc', sections: {} }),
  } as unknown as Mocked<HarnessDocumentGenerationService>;

  const promptBuilder = {
    buildPromptSections: jest.fn().mockReturnValue({ persona: 'P' }),
    buildClaudeMdContent: jest.fn().mockReturnValue('# CLAUDE'),
  } as unknown as Mocked<HarnessPromptBuilderService>;

  const configStore = Object.assign(
    {
      writeClaudeMdToWorkspace: jest
        .fn()
        .mockResolvedValue({ claudeMdPath: '/ws/.claude/CLAUDE.md' }),
      updatePtahSettings: jest.fn().mockResolvedValue(undefined),
      normalizeHarnessConfig: jest.fn().mockImplementation((c) => c),
      writePresetToDisk: jest.fn().mockResolvedValue('/ptah/presets/p.json'),
      loadPresetsFromDisk: jest.fn().mockResolvedValue([]),
      sanitizeFileName: jest.fn().mockImplementation((s) => s),
    },
    { settingsPath: '/ptah/settings.json' },
  ) as unknown as Mocked<HarnessConfigStore>;

  const agentFileWriter = {
    writeSubagentFiles: jest
      .fn()
      .mockResolvedValue({ writtenPaths: [], warnings: [] }),
  } as unknown as Mocked<HarnessAgentFileWriterService>;

  const workflowPrompt = {
    composePrompt: jest.fn().mockResolvedValue({ prompt: 'WORKFLOW PROMPT' }),
  } as unknown as Mocked<HarnessWorkflowPromptService>;

  const mcpInstall = {
    installServers: jest
      .fn()
      .mockResolvedValue({ recordedServers: [], warnings: [] }),
  } as unknown as Mocked<HarnessMcpInstallService>;

  const skillInstall = {
    installSkills: jest
      .fn()
      .mockResolvedValue({ installedPaths: [], warnings: [] }),
  } as unknown as Mocked<HarnessSkillInstallService>;

  const fsService = {
    createSkillPlugin: jest.fn().mockResolvedValue({
      skillId: 'demo-skill',
      skillPath:
        '/home/user/.ptah/plugins/ptah-harness-demo-skill/skills/demo-skill/SKILL.md',
    }),
    discoverMcpServers: jest.fn().mockResolvedValue({
      servers: [
        {
          name: 'ptah-mcp',
          url: 'http://localhost:0',
          description: 'Built-in Ptah MCP server',
          enabled: true,
        },
      ],
    }),
  } as unknown as Mocked<HarnessFsService>;

  // The reconciler surface is a collaborator with its own spec; here it only
  // has to exist so the facade's three delegates are registered and callable.
  const healthService = {
    health: jest.fn().mockResolvedValue({
      health: null,
      summary: summarizeHarnessHealth(null),
      cached: false,
    }),
    reconcile: jest.fn().mockResolvedValue({
      health: null,
      summary: summarizeHarnessHealth(null),
    }),
    remove: jest.fn().mockResolvedValue({
      health: null,
      summary: summarizeHarnessHealth(null),
      removed: 0,
    }),
  } as unknown as HarnessHealthRpcService;

  // Same deal for the selection surface (TASK_2026_316): its own spec covers
  // the read-only rule and the propagation flag; the facade only has to hand
  // its two delegates a collaborator that answers.
  const skillSelection = {
    getSelection: jest.fn().mockReturnValue({
      mode: 'all',
      slugs: [],
      available: [],
      derived: false,
    }),
    setSelection: jest.fn().mockResolvedValue({
      saved: true,
      mode: 'all',
      slugs: [],
      health: null,
      summary: summarizeHarnessHealth(null),
    }),
  } as unknown as HarnessSkillSelectionRpcService;

  const allowedSlugs = new Set<string>();
  const skillSyncGate = {
    keepSelected: jest.fn((_cwd: string, slugs: readonly string[]) => {
      for (const slug of slugs) {
        allowedSlugs.add(slug);
      }
      return true;
    }),
    resolve: jest.fn(() => ({
      mode: 'selected' as const,
      slugs: Array.from(allowedSlugs),
      derived: false,
    })),
  } as unknown as Suite['skillSyncGate'];

  const fileSystem = createMockFileSystemProvider();
  const newProjectFacts = { extract: jest.fn() };

  const handlers = new HarnessRpcHandlers(
    logger as unknown as Logger,
    rpc as unknown as RpcHandler,
    sentry as unknown as SentryService,
    pluginLoader as unknown as PluginLoaderService,
    harnessPropagation as unknown as HarnessPropagationService,
    workspaceProvider,
    platformCommands as unknown as IPlatformCommands,
    container as unknown as DependencyContainer,
    workspaceContext,
    suggestion,
    subagentDesign,
    skillGeneration,
    documentGeneration,
    promptBuilder,
    configStore,
    agentFileWriter,
    workflowPrompt,
    fsService,
    mcpInstall,
    skillInstall,
    healthService,
    skillSelection,
    skillSyncGate as unknown as SkillSyncGate,
    newProjectFacts as never,
    fileSystem,
    { type: hostType } as IPlatformInfo,
  );

  return {
    handlers,
    rpc,
    sentry,
    logger,
    pluginLoader,
    harnessPropagation,
    platformCommands,
    workspaceProvider,
    container,
    workspaceContext,
    suggestion,
    subagentDesign,
    skillGeneration,
    documentGeneration,
    promptBuilder,
    configStore,
    agentFileWriter,
    workflowPrompt,
    fsService,
    mcpInstall,
    skillInstall,
    skillSyncGate,
    fileSystem,
    newProjectFacts,
  };
}

function projectedSkillSuite(): { suite: Suite; cleanup: () => void } {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'ptah-authored-skill-'));
  const skillId = 'demo-skill';
  const content = '---\nname: demo-skill\n---\nbody\n';
  const skillPath = join(workspaceRoot, 'source', skillId, 'SKILL.md');
  const cloneDir = join(workspaceRoot, 'user', 'skills', skillId);
  const relPath = `.claude/skills/${skillId}`;
  const projectedPath = join(workspaceRoot, relPath, 'SKILL.md');
  const manifestPath = join(
    workspaceRoot,
    '.ptah',
    'harness',
    'claude.manifest.json',
  );
  for (const file of [skillPath, join(cloneDir, 'SKILL.md'), projectedPath]) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(
    manifestPath,
    JSON.stringify({ entries: { [relPath]: { source: cloneDir } } }),
  );

  const suite = buildSuite([workspaceRoot]);
  suite.fsService.createSkillPlugin.mockResolvedValue({ skillId, skillPath });
  const health: HarnessHealth = {
    ...cleanHealth(),
    workspaceRoot,
    targets: [
      {
        target: 'claude',
        detected: true,
        facets: {
          skills: 'supported',
          commands: 'supported',
          agents: 'supported',
          mcp: 'supported',
        },
        expected: 1,
        found: 1,
        missing: [],
        foreign: [],
        writeFailed: [],
        keptLocalEdit: [],
        removed: [],
        durationMs: 1,
      },
    ],
  };
  suite.harnessPropagation.propagateWithReport.mockResolvedValue({
    health,
    userLayer: 'refreshed',
  });
  return {
    suite,
    cleanup: () => rmSync(workspaceRoot, { recursive: true, force: true }),
  };
}

async function addCodexProjection(
  suite: Suite,
  projectedBody = 'body',
  projectedName = 'demo-skill',
): Promise<void> {
  const report = await suite.harnessPropagation.propagateWithReport(
    'fixture',
    'fixture',
  );
  const health = report.health;
  if (health === null) throw new Error('Fixture health is absent');
  const claude = health.targets[0];
  if (!claude) throw new Error('Fixture Claude target is absent');
  const workspaceRoot = health.workspaceRoot;
  const skillId = 'demo-skill';
  const sourceContent = '---\nname: "demo-skill"\n---\nbody\n';
  const codexContent = `---\nname: ${projectedName}\n---\n${projectedBody}\n`;
  const cloneDir = join(workspaceRoot, 'user', 'skills', skillId);
  for (const file of [
    join(workspaceRoot, 'source', skillId, 'SKILL.md'),
    join(cloneDir, 'SKILL.md'),
    join(workspaceRoot, '.claude', 'skills', skillId, 'SKILL.md'),
  ]) {
    writeFileSync(file, sourceContent);
  }
  const relPath = `.agents/skills/${skillId}`;
  const codexPath = join(workspaceRoot, relPath, 'SKILL.md');
  mkdirSync(dirname(codexPath), { recursive: true });
  writeFileSync(codexPath, codexContent);
  writeFileSync(
    join(workspaceRoot, '.ptah', 'harness', 'codex.manifest.json'),
    JSON.stringify({ entries: { [relPath]: { source: cloneDir } } }),
  );
  suite.harnessPropagation.propagateWithReport.mockResolvedValue({
    health: {
      ...health,
      targets: [...health.targets, { ...claude, target: 'codex' }],
    },
    userLayer: 'refreshed',
  });
}

function getHandler(
  rpc: MockRpcHandler,
  method: string,
): (p: unknown) => Promise<unknown> {
  const calls = (rpc.registerMethod as jest.Mock).mock.calls as Array<
    [string, (p: unknown) => Promise<unknown>]
  >;
  const match = calls.find(([name]) => name === method);
  if (!match) throw new Error(`Method ${method} not registered`);
  return match[1];
}

const persona = { label: 'L', description: 'D', goals: [] };
const config = { name: 'x' } as unknown as Record<string, unknown>;

describe('HarnessRpcHandlers (thin facade)', () => {
  it('register() wires exactly the METHODS tuple entries, in order', () => {
    const { handlers, rpc } = buildSuite();
    handlers.register();
    const registered = (rpc.registerMethod as jest.Mock).mock.calls.map(
      ([name]) => name,
    );
    expect(registered).toEqual([...HarnessRpcHandlers.METHODS]);
  });

  it.each([...HarnessRpcHandlers.METHODS])(
    'registers %s with a function handler',
    (method) => {
      const { handlers, rpc } = buildSuite();
      handlers.register();
      const calls = (rpc.registerMethod as jest.Mock).mock.calls as Array<
        [string, unknown]
      >;
      const match = calls.find(([name]) => name === method);
      expect(match).toBeDefined();
      expect(typeof match?.[1]).toBe('function');
    },
  );

  describe('delegation — happy paths', () => {
    interface Case {
      method: string;
      params: Record<string, unknown>;
      assert: (s: Suite) => void;
    }
    const cases: Case[] = [
      {
        method: 'harness:suggest-config',
        params: { personaDescription: 'backend dev', goals: ['ship'] },
        assert: (s) =>
          expect(s.suggestion.buildSuggestionFromPersona).toHaveBeenCalledWith(
            'backend dev',
            ['ship'],
            [],
            [],
          ),
      },
      {
        method: 'harness:generate-prompt',
        params: { persona, enabledAgents: ['codex'], selectedSkills: ['s1'] },
        assert: (s) =>
          expect(s.promptBuilder.buildPromptSections).toHaveBeenCalledWith(
            persona,
            ['codex'],
            ['s1'],
          ),
      },
      {
        method: 'harness:generate-claude-md',
        params: { config },
        assert: (s) =>
          expect(s.promptBuilder.buildClaudeMdContent).toHaveBeenCalledWith(
            config,
          ),
      },
      {
        method: 'harness:design-agents',
        params: { persona, existingAgents: ['codex'] },
        assert: (s) =>
          expect(s.subagentDesign.designSubagentFleet).toHaveBeenCalledWith(
            persona,
            ['codex'],
            undefined,
          ),
      },
      {
        method: 'harness:generate-skills',
        params: { persona, existingSkills: [] },
        assert: (s) =>
          expect(s.skillGeneration.generateSkillSpecs).toHaveBeenCalledWith(
            persona,
            [],
            undefined,
          ),
      },
      {
        method: 'harness:generate-document',
        params: { config },
        assert: (s) =>
          expect(
            s.documentGeneration.generateComprehensiveDocument,
          ).toHaveBeenCalledWith(config, undefined),
      },
      {
        method: 'harness:save-preset',
        params: { name: 'cfg', config, description: 'd' },
        assert: (s) => {
          expect(s.configStore.writePresetToDisk).toHaveBeenCalledWith(
            'cfg',
            config,
            'd',
          );
          expect(s.configStore.sanitizeFileName).toHaveBeenCalledWith('cfg');
        },
      },
      {
        method: 'harness:load-presets',
        params: {},
        assert: (s) =>
          expect(s.configStore.loadPresetsFromDisk).toHaveBeenCalled(),
      },
      {
        method: 'harness:workflow-prompt',
        params: { mode: 'configure-harness', intent: 'build a CRM harness' },
        assert: (s) =>
          expect(s.workflowPrompt.composePrompt).toHaveBeenCalledWith({
            mode: 'configure-harness',
            intent: 'build a CRM harness',
          }),
      },
      {
        method: 'harness:analyze-intent',
        params: { input: 'build me a real estate harness' },
        assert: (s) =>
          expect(s.suggestion.analyzeIntent).toHaveBeenCalledWith({
            input: 'build me a real estate harness',
            availableSkills: [],
            availableAgents: [],
            workspaceContext: undefined,
          }),
      },
      {
        method: 'harness:discover-mcp',
        params: {},
        assert: (s) =>
          expect(s.fsService.discoverMcpServers).toHaveBeenCalled(),
      },
    ];

    it.each(cases)(
      '$method delegates to the expected service',
      async ({ method, params, assert }) => {
        const suite = buildSuite();
        suite.handlers.register();
        await getHandler(suite.rpc, method)(params);
        assert(suite);
      },
    );

    // TASK_2026_278 Batch 3. `createSkillPlugin` writes the skill into
    // `~/.ptah/plugins/ptah-harness-*` and mirrors that ONE directory into the
    // user layer, then stopped. Nothing carried it the last step into
    // `{ws}/.claude/skills`, so a skill the user (or the model, through
    // `ptah_harness_create_skill`) had just authored did not exist for any tool
    // until the next host activation — which for `ptah tui` or the gateway
    // could be never.
    it('harness:create-skill propagates the new skill to every target', async () => {
      const { suite, cleanup } = projectedSkillSuite();
      try {
        suite.handlers.register();
        const params = {
          name: 'Demo Skill',
          description: 'demo',
          content: 'body',
        };
        await expect(
          getHandler(suite.rpc, 'harness:create-skill')(params),
        ).resolves.toMatchObject({
          skillId: 'demo-skill',
        });
        expect(suite.fsService.createSkillPlugin).toHaveBeenCalledWith(params);
        expect(
          suite.harnessPropagation.propagateWithReport,
        ).toHaveBeenCalledWith(expect.any(String), 'harness:create-skill');
      } finally {
        cleanup();
      }
    });

    it('harness:create-skill accepts Codex normalized name with the authored body intact', async () => {
      const { suite, cleanup } = projectedSkillSuite();
      try {
        await addCodexProjection(suite);
        suite.handlers.register();
        await expect(
          getHandler(
            suite.rpc,
            'harness:create-skill',
          )({
            name: 'Demo Skill',
            description: 'demo',
            content: 'body',
          }),
        ).resolves.toMatchObject({ skillId: 'demo-skill' });
      } finally {
        cleanup();
      }
    });

    it('harness:create-skill rejects a Codex copy with a stale body', async () => {
      const { suite, cleanup } = projectedSkillSuite();
      try {
        await addCodexProjection(suite, 'stale body');
        suite.handlers.register();
        await expect(
          getHandler(
            suite.rpc,
            'harness:create-skill',
          )({
            name: 'Demo Skill',
            description: 'demo',
            content: 'body',
          }),
        ).rejects.toThrow(/native projection failed: codex did not receive/);
      } finally {
        cleanup();
      }
    });

    it('harness:create-skill rejects a Codex copy with the wrong native name', async () => {
      const { suite, cleanup } = projectedSkillSuite();
      try {
        await addCodexProjection(suite, 'body', 'another-skill');
        suite.handlers.register();
        await expect(
          getHandler(
            suite.rpc,
            'harness:create-skill',
          )({
            name: 'Demo Skill',
            description: 'demo',
            content: 'body',
          }),
        ).rejects.toThrow(/native projection failed: codex did not receive/);
      } finally {
        cleanup();
      }
    });

    it('harness:create-skill writes the skill BEFORE it propagates', async () => {
      // The reconciler copies OUT of the user layer, so a SKILL.md that landed
      // after the pass would be invisible to it.
      const { suite, cleanup } = projectedSkillSuite();
      try {
        suite.handlers.register();
        await getHandler(
          suite.rpc,
          'harness:create-skill',
        )({
          name: 'Demo Skill',
          description: 'demo',
          content: 'body',
        });
        expect(
          suite.fsService.createSkillPlugin.mock.invocationCallOrder[0],
        ).toBeLessThan(
          suite.harnessPropagation.propagateWithReport.mock
            .invocationCallOrder[0],
        );
      } finally {
        cleanup();
      }
    });

    it('harness:create-skill reports a source-only result when the user layer refresh fails', async () => {
      const { suite, cleanup } = projectedSkillSuite();
      try {
        suite.harnessPropagation.propagateWithReport.mockResolvedValueOnce({
          health: cleanHealth(),
          userLayer: 'failed',
        });
        suite.handlers.register();
        await expect(
          getHandler(
            suite.rpc,
            'harness:create-skill',
          )({
            name: 'Demo Skill',
            description: 'demo',
            content: 'body',
          }),
        ).rejects.toThrow(
          /Skill source was created .* native projection failed: user-layer refresh failed/,
        );
      } finally {
        cleanup();
      }
    });

    it('harness:create-skill reports a source-only result when a target write fails', async () => {
      const { suite, cleanup } = projectedSkillSuite();
      try {
        const report = await suite.harnessPropagation.propagateWithReport(
          'unused',
          'unused',
        );
        const health = report.health;
        if (health === null) throw new Error('Fixture health is absent');
        suite.harnessPropagation.propagateWithReport.mockResolvedValueOnce({
          health: {
            ...health,
            targets: health.targets.map((target) => ({
              ...target,
              writeFailed: [
                { relPath: '.claude/skills/demo-skill', reason: 'EACCES' },
              ],
            })),
          },
          userLayer: 'refreshed',
        });
        suite.handlers.register();
        await expect(
          getHandler(
            suite.rpc,
            'harness:create-skill',
          )({
            name: 'Demo Skill',
            description: 'demo',
            content: 'body',
          }),
        ).rejects.toThrow(
          /Skill source was created .* native projection failed: claude did not reconcile/,
        );
      } finally {
        cleanup();
      }
    });

    it.each([
      ['an unrelated retirement', '.claude/skills/retired-skill', false],
      ['a legacy migration', '.claude/legacy-agents.md', false],
      ['the ownership manifest', '.ptah/harness/claude.manifest.json', true],
      ['the whole target', '(target)', true],
    ])(
      'harness:create-skill scopes a write failure on %s to the authored skill',
      async (_label, relPath, rejects) => {
        const { suite, cleanup } = projectedSkillSuite();
        try {
          const report = await suite.harnessPropagation.propagateWithReport(
            'unused',
            'unused',
          );
          const health = report.health;
          if (health === null) throw new Error('Fixture health is absent');
          suite.harnessPropagation.propagateWithReport.mockResolvedValueOnce({
            health: {
              ...health,
              targets: health.targets.map((target) => ({
                ...target,
                writeFailed: [{ relPath, reason: 'EACCES' }],
              })),
            },
            userLayer: 'refreshed',
          });
          suite.handlers.register();
          const call = getHandler(
            suite.rpc,
            'harness:create-skill',
          )({
            name: 'Demo Skill',
            description: 'demo',
            content: 'body',
          });
          if (rejects) {
            await expect(call).rejects.toThrow(
              /native projection failed: claude did not reconcile/,
            );
          } else {
            await expect(call).resolves.toBeDefined();
          }
        } finally {
          cleanup();
        }
      },
    );

    it('harness:create-skill rejects a retained local edit of the native copy', async () => {
      const { suite, cleanup } = projectedSkillSuite();
      try {
        const report = await suite.harnessPropagation.propagateWithReport(
          'unused',
          'unused',
        );
        const health = report.health;
        if (health === null) throw new Error('Fixture health is absent');
        suite.harnessPropagation.propagateWithReport.mockResolvedValueOnce({
          health: {
            ...health,
            targets: health.targets.map((target) => ({
              ...target,
              keptLocalEdit: ['.claude/skills/demo-skill'],
            })),
          },
          userLayer: 'refreshed',
        });
        suite.handlers.register();
        await expect(
          getHandler(
            suite.rpc,
            'harness:create-skill',
          )({
            name: 'Demo Skill',
            description: 'demo',
            content: 'body',
          }),
        ).rejects.toThrow(/claude did not reconcile/);
      } finally {
        cleanup();
      }
    });

    it('harness:create-skill rejects a clean report that omitted the authored skill', async () => {
      const { suite, cleanup } = projectedSkillSuite();
      try {
        const report = await suite.harnessPropagation.propagateWithReport(
          'unused',
          'unused',
        );
        const health = report.health;
        if (health === null) throw new Error('Fixture health is absent');
        rmSync(join(health.workspaceRoot, '.claude', 'skills', 'demo-skill'), {
          recursive: true,
          force: true,
        });
        suite.harnessPropagation.propagateWithReport.mockResolvedValueOnce({
          health: {
            ...health,
            targets: health.targets.map((target) => ({
              ...target,
              expected: 0,
              found: 0,
            })),
          },
          userLayer: 'refreshed',
        });
        suite.handlers.register();
        await expect(
          getHandler(
            suite.rpc,
            'harness:create-skill',
          )({
            name: 'Demo Skill',
            description: 'demo',
            content: 'body',
          }),
        ).rejects.toThrow(/native projection failed/);
      } finally {
        cleanup();
      }
    });

    it('harness:initialize fans out to workspaceContext + configStore', async () => {
      const suite = buildSuite();
      suite.handlers.register();
      const result = await getHandler(suite.rpc, 'harness:initialize')({});
      expect(
        suite.workspaceContext.resolveWorkspaceContext,
      ).toHaveBeenCalledWith('/ws');
      expect(suite.configStore.loadPresetsFromDisk).toHaveBeenCalled();
      expect(result).toMatchObject({
        workspaceContext: { projectName: 'demo' },
        existingPresets: [],
        workspaceRoot: '/ws',
        workspaceEffectivelyEmpty: false,
      });
      expect(
        suite.workspaceContext.isWorkspaceEffectivelyEmpty,
      ).toHaveBeenCalledWith('/ws');
    });

    it('harness:initialize reports non-empty if the emptiness hint fails', async () => {
      const suite = buildSuite();
      suite.workspaceContext.isWorkspaceEffectivelyEmpty.mockRejectedValue(
        new Error('cannot read workspace'),
      );
      suite.handlers.register();

      const result = await getHandler(suite.rpc, 'harness:initialize')({});

      expect(result).toMatchObject({ workspaceEffectivelyEmpty: false });
    });

    it('harness:initialize rejects a pinned root outside the open folders', async () => {
      const suite = buildSuite();
      suite.handlers.register();
      await expect(
        getHandler(
          suite.rpc,
          'harness:initialize',
        )({ workspaceRoot: '/other' }),
      ).rejects.toThrow('not an open workspace folder');
      expect(
        suite.workspaceContext.resolveWorkspaceContext,
      ).not.toHaveBeenCalled();
    });

    it('harness:initialize accepts a differently cased Windows folder with a trailing separator', async () => {
      const platform = process.platform;
      Object.defineProperty(process, 'platform', {
        value: 'win32',
        configurable: true,
      });
      try {
        const folder = 'C:\\Users\\Ann\\MyApp';
        const suite = buildSuite([folder]);
        suite.handlers.register();
        const response = await getHandler(
          suite.rpc,
          'harness:initialize',
        )({
          workspaceRoot: 'c:\\users\\ann\\myapp\\',
        });
        expect(
          suite.workspaceContext.resolveWorkspaceContext,
        ).toHaveBeenCalledWith(folder);
        expect(response).toMatchObject({ workspaceRoot: folder });
      } finally {
        Object.defineProperty(process, 'platform', {
          value: platform,
          configurable: true,
        });
      }
    });

    it('harness:initialize reads one folder when the active folder changes during the call', async () => {
      const activeRoot = join(tmpdir(), 'harness-active');
      const otherRoot = join(tmpdir(), 'harness-other');
      const suite = buildSuite([activeRoot, otherRoot]);
      suite.workspaceProvider.getWorkspaceRoot
        .mockReturnValueOnce(activeRoot)
        .mockReturnValue(otherRoot);
      suite.handlers.register();

      const result = await getHandler(suite.rpc, 'harness:initialize')({});

      expect(result).toMatchObject({ workspaceRoot: activeRoot });
      expect(
        suite.workspaceContext.resolveWorkspaceContext,
      ).toHaveBeenCalledWith(activeRoot);
      expect(
        suite.workspaceContext.discoverAvailableSkills,
      ).toHaveBeenCalledWith(activeRoot);
      expect(
        suite.workspaceContext.isWorkspaceEffectivelyEmpty,
      ).toHaveBeenCalledWith(activeRoot);
    });

    it('harness:initialize resolves a pinned open folder while another folder is active', async () => {
      const activeRoot = join(tmpdir(), 'harness-active');
      const pinnedRoot = join(tmpdir(), 'harness-pinned');
      const suite = buildSuite([activeRoot, pinnedRoot]);
      const pinnedContext = {
        projectName: 'other',
        projectType: 'python',
        frameworks: [],
        languages: ['Python'],
      };
      suite.workspaceContext.resolveWorkspaceContext.mockResolvedValueOnce(
        pinnedContext,
      );
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:initialize',
      )({
        workspaceRoot: pinnedRoot,
      });

      expect(
        suite.workspaceContext.resolveWorkspaceContext,
      ).toHaveBeenCalledWith(pinnedRoot);
      expect(
        suite.workspaceContext.isWorkspaceEffectivelyEmpty,
      ).toHaveBeenCalledWith(pinnedRoot);
      expect(result).toMatchObject({
        workspaceRoot: pinnedRoot,
        workspaceContext: pinnedContext,
        existingPresets: [],
      });
    });

    it('harness:analyze-intent rejects inputs shorter than 10 chars', async () => {
      const suite = buildSuite();
      suite.handlers.register();
      await expect(
        getHandler(suite.rpc, 'harness:analyze-intent')({ input: 'short' }),
      ).rejects.toThrow('at least 10 characters');
      expect(suite.suggestion.analyzeIntent).not.toHaveBeenCalled();
    });
  });

  it('runRpc captures thrown errors in Sentry with the errorSource tag and re-throws', async () => {
    const suite = buildSuite();
    const boom = new Error('design failed');
    suite.subagentDesign.designSubagentFleet.mockRejectedValueOnce(boom);
    suite.handlers.register();

    await expect(
      getHandler(
        suite.rpc,
        'harness:design-agents',
      )({ persona, existingAgents: [] }),
    ).rejects.toBe(boom);

    expect(suite.sentry.captureException).toHaveBeenCalledWith(boom, {
      errorSource: 'HarnessRpcHandlers.registerDesignAgents',
    });
    expect(suite.logger.error).toHaveBeenCalledWith(
      'RPC: harness:design-agents failed',
      boom,
    );
  });

  interface MissingAiCase {
    method: string;
    params: Record<string, unknown>;
    stub: (suite: Suite) => void;
  }

  it.each<MissingAiCase>([
    {
      method: 'harness:design-agents',
      params: { persona, existingAgents: [] },
      stub: (suite) =>
        suite.subagentDesign.designSubagentFleet.mockResolvedValueOnce(
          undefined as never,
        ),
    },
    {
      method: 'harness:generate-skills',
      params: { persona, existingSkills: [], harnessSubagents: [] },
      stub: (suite) =>
        suite.skillGeneration.generateSkillSpecs.mockResolvedValueOnce(
          undefined as never,
        ),
    },
    {
      method: 'harness:generate-document',
      params: { config, workspaceContext: {} },
      stub: (suite) =>
        suite.documentGeneration.generateComprehensiveDocument.mockResolvedValueOnce(
          undefined as never,
        ),
    },
    {
      method: 'harness:analyze-intent',
      params: { input: 'a sufficiently detailed harness request' },
      stub: (suite) =>
        suite.suggestion.analyzeIntent.mockResolvedValueOnce(
          undefined as never,
        ),
    },
  ])(
    '$method returns a failed RPC envelope for a missing AI response',
    async ({ method, params, stub }) => {
      const suite = buildSuite();
      stub(suite);
      suite.handlers.register();

      const response = await suite.rpc.handleMessage({
        method,
        params,
        correlationId: `missing-${method}`,
      });

      expect(response).toMatchObject({
        success: false,
        error: 'The AI request did not complete successfully',
      });
      expect(suite.logger.debug).not.toHaveBeenCalledWith(
        `RPC: ${method} success`,
      );
    },
  );

  describe('harness:start-new-project', () => {
    const VALID_INTAKE = {
      what: 'A booking tool for physiotherapy clinics',
      audience: 'b2b',
      constraints: 'Must run on-premise',
      platform: 'node-ts',
      stack: 'recommend',
    };
    const WEBVIEW_MANAGER = Symbol.for('WebviewManager');
    const WIZARD_WEBVIEW_LIFECYCLE = Symbol.for(
      'WizardWebviewLifecycleService',
    );

    it('returns the handoff after enabling plugins, reconciliation, focus and disposal', async () => {
      const suite = buildSuite();
      const broadcastMessage = jest.fn().mockResolvedValue(undefined);
      const disposeWebview = jest.fn();
      suite.container.__register(WEBVIEW_MANAGER, { broadcastMessage });
      suite.container.__register(WIZARD_WEBVIEW_LIFECYCLE, { disposeWebview });
      // Enabling `ptah-nx-saas` above is what makes these discoverable, and the
      // prompt names a Stage A skill only once discovery has seen it.
      suite.workspaceContext.discoverAvailableSkills.mockReturnValue(
        installedSkills(...NODE_TS_SKILLS),
      );
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      expect(result).toEqual(
        expect.objectContaining({
          success: true,
          intake: VALID_INTAKE,
          seedPrompt: expect.stringContaining('saas-workspace-initializer'),
          plugins: {
            enabledBundled: ['ptah-nx-saas'],
            missingExternal: [],
            availableSkillIds: NODE_TS_SKILLS,
          },
        }),
      );
      expect(suite.pluginLoader.saveWorkspacePluginConfig).toHaveBeenCalledWith(
        {
          enabledPluginIds: ['ptah-nx-saas', 'ptah-core'],
          disabledSkillIds: [],
        },
        '/ws',
      );
      expect(suite.skillSyncGate.keepSelected).toHaveBeenCalledWith(
        '/ws',
        NODE_TS_PROFILE_SKILLS,
      );
      // Enabling a plugin changes the desired state, so the copies in
      // {ws}/.claude have to be rebuilt before the agent's first turn. The
      // reconciler resolves the sources itself — including the harness-authored
      // `ptah-harness-*` dirs — so this handler passes it nothing but the root.
      expect(suite.harnessPropagation.propagate).toHaveBeenCalledWith(
        '/ws',
        'harness:start-new-project',
      );
      expect(
        suite.skillSyncGate.keepSelected.mock.invocationCallOrder[0],
      ).toBeLessThan(
        suite.harnessPropagation.propagate.mock.invocationCallOrder[0],
      );
      expect(suite.platformCommands.focusChat).toHaveBeenCalled();
      expect(broadcastMessage).not.toHaveBeenCalled();
      expect(disposeWebview).toHaveBeenCalledWith('ptah.setupWizard');
      expect(
        suite.platformCommands.focusChat.mock.invocationCallOrder[0],
      ).toBeLessThan(disposeWebview.mock.invocationCallOrder[0]);
    });

    it('honors globally disabled plugins when enabling the project profile', async () => {
      const suite = buildSuite();
      suite.pluginLoader.getEffectivePluginConfig.mockResolvedValue({
        config: {
          enabledPluginIds: [],
          disabledPluginIds: ['ptah-core', 'ptah-nx-saas'],
          disabledSkillIds: [],
        },
        fingerprint: 'global-disable',
        overlayPluginPaths: [],
      });
      suite.pluginLoader.discoverSkillsForPlugins.mockReturnValue([]);
      suite.workspaceContext.discoverAvailableSkills.mockReturnValue(
        installedSkills(...NODE_TS_SKILLS),
      );
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({
        intake: VALID_INTAKE,
      });
      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(
        suite.pluginLoader.saveWorkspacePluginConfig,
      ).not.toHaveBeenCalled();
      expect(payload.plugins.enabledBundled).toEqual([]);
      expect(payload.plugins.availableSkillIds).toEqual([]);
      expect(payload.seedPrompt).not.toContain('saas-workspace-initializer');
    });

    it('excludes globally disabled skills from the seed prompt', async () => {
      const suite = buildSuite();
      suite.pluginLoader.getEffectivePluginConfig.mockResolvedValue({
        config: {
          enabledPluginIds: ['ptah-nx-saas'],
          disabledSkillIds: ['saas-workspace-initializer'],
        },
        fingerprint: 'global-skill-disable',
        overlayPluginPaths: ['/plugins'],
      });
      suite.workspaceContext.discoverAvailableSkills.mockReturnValue(
        installedSkills(...NODE_TS_SKILLS),
      );
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({
        intake: VALID_INTAKE,
      });
      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(payload.plugins.availableSkillIds).not.toContain(
        'saas-workspace-initializer',
      );
      expect(payload.seedPrompt).not.toContain('`saas-workspace-initializer`');
      expect(payload.plugins.availableSkillIds).toContain(
        'nx-workspace-architect',
      );
    });

    it('resolves the skill gate at the normalized workspace root', async () => {
      const root = mkdtempSync(join(tmpdir(), 'ptah-harness-rpc-'));
      const child = join(root, 'nested');
      mkdirSync(join(root, '.ptah'));
      mkdirSync(child);
      try {
        const suite = buildSuite([child]);
        suite.workspaceContext.discoverAvailableSkills.mockReturnValue(
          installedSkills(...NODE_TS_SKILLS),
        );
        suite.handlers.register();
        await getHandler(
          suite.rpc,
          'harness:start-new-project',
        )({ intake: VALID_INTAKE });
        expect(suite.skillSyncGate.resolve).toHaveBeenCalledWith(root);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it('skips plugin enablement when ptah-nx-saas and ptah-core are already enabled, while still allowlisting skills and reconciling', async () => {
      const suite = buildSuite();
      suite.pluginLoader.getWorkspacePluginConfig.mockReturnValue({
        enabledPluginIds: ['ptah-nx-saas', 'ptah-core'],
        disabledSkillIds: [],
      });
      suite.container.__register(WEBVIEW_MANAGER, {
        broadcastMessage: jest.fn().mockResolvedValue(undefined),
      });
      suite.container.__register(WIZARD_WEBVIEW_LIFECYCLE, {
        disposeWebview: jest.fn(),
      });
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      expect(result).toEqual(expect.objectContaining({ success: true }));
      expect(
        suite.pluginLoader.saveWorkspacePluginConfig,
      ).not.toHaveBeenCalled();
      expect(suite.skillSyncGate.keepSelected).toHaveBeenCalledWith(
        '/ws',
        NODE_TS_PROFILE_SKILLS,
      );
      expect(suite.harnessPropagation.propagate).toHaveBeenCalledWith(
        '/ws',
        'harness:start-new-project',
      );
    });

    it('returns success when the wizard disposal service is missing', async () => {
      const suite = buildSuite();
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      expect(result).toEqual(expect.objectContaining({ success: true }));
      expect(suite.pluginLoader.saveWorkspacePluginConfig).toHaveBeenCalled();
    });

    it('returns a structured error + captures Sentry when plugin save throws', async () => {
      const suite = buildSuite();
      const boom = new Error('save failed');
      suite.pluginLoader.saveWorkspacePluginConfig.mockRejectedValueOnce(boom);
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      expect(result).toEqual({ success: false, error: 'save failed' });
      expect(suite.sentry.captureException).toHaveBeenCalledWith(boom, {
        errorSource: 'HarnessRpcHandlers.registerStartNewProject',
      });
    });

    it('returns the intake alongside a seed prompt built from it', async () => {
      const suite = buildSuite();
      const broadcastMessage = jest.fn().mockResolvedValue(undefined);
      suite.container.__register(WEBVIEW_MANAGER, { broadcastMessage });
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({
        intake: {
          what: 'A booking tool for physiotherapy clinics',
          audience: 'b2b',
          stack: 'other',
          stackOther: 'Remix + Go',
        },
      });

      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(broadcastMessage).not.toHaveBeenCalled();
      // The user's own words must survive into the agent's first turn …
      expect(payload.seedPrompt).toContain(
        'A booking tool for physiotherapy clinics',
      );
      expect(payload.seedPrompt).toContain('Remix + Go');
      // … and the raw answers ride along so the surface can render them
      // instead of the instruction block.
      expect(payload.intake).toEqual({
        what: 'A booking tool for physiotherapy clinics',
        audience: 'b2b',
        stack: 'other',
        stackOther: 'Remix + Go',
      });
    });

    // ---- platform routing (TASK_2026_270 Batch 4) --------------------------

    // The probe mock is module-level, so its call log survives `buildSuite()`.
    beforeEach(() => {
      (probeStackToolchain as jest.Mock).mockReset();
    });

    const DOTNET_INTAKE = {
      what: 'A claims processing service',
      audience: 'b2b',
      platform: 'dotnet',
      stack: 'aspnetcore-api',
    };

    const DOTNET_NOT_INSTALLED: ToolchainProbeResult = {
      profileId: 'dotnet',
      command: 'dotnet --version',
      installed: false,
      satisfiesMin: false,
      minVersion: '8.0.0',
      installHint: 'Install the .NET SDK 8.0 or newer.',
    };

    /** Register the two optional services and return the broadcast spy. */
    function withBroadcast(suite: Suite): jest.Mock {
      const broadcastMessage = jest.fn().mockResolvedValue(undefined);
      suite.container.__register(WEBVIEW_MANAGER, { broadcastMessage });
      suite.container.__register(WIZARD_WEBVIEW_LIFECYCLE, {
        disposeWebview: jest.fn(),
      });
      return broadcastMessage;
    }

    it('enables the profile’s BUNDLED plugin and ptah-core, not the hardcoded SaaS one', async () => {
      const suite = buildSuite();
      withBroadcast(suite);
      suite.handlers.register();

      await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: DOTNET_INTAKE });

      expect(suite.pluginLoader.saveWorkspacePluginConfig).toHaveBeenCalledWith(
        {
          enabledPluginIds: ['ptah-dotnet', 'ptah-core'],
          disabledSkillIds: [],
        },
        '/ws',
      );
    });

    it('never enables or installs an external plugin — it reports it missing', async () => {
      const suite = buildSuite();
      const broadcastMessage = withBroadcast(suite);
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: DOTNET_INTAKE });

      // The consent record is unreachable here (no marketplace store in the
      // container), so both external refs count as missing — fail closed.
      const [saved] =
        suite.pluginLoader.saveWorkspacePluginConfig.mock.calls[0];
      expect(saved.enabledPluginIds).not.toContain('dotnet');
      expect(saved.enabledPluginIds).not.toContain(
        'external:dotnet/skills/dotnet',
      );

      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(broadcastMessage).not.toHaveBeenCalled();
      expect(payload.plugins.enabledBundled).toEqual(['ptah-dotnet']);
      expect(payload.plugins.missingExternal).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ plugin: 'dotnet-template-engine' }),
        ]),
      );
      expect(payload.seedPrompt).toContain('`dotnet-template-engine`');
      expect(payload.seedPrompt).toContain('do not try to install or invoke');
    });

    it('treats an external plugin with a consent record as present', async () => {
      const suite = buildSuite();
      const broadcastMessage = withBroadcast(suite);
      suite.container.__register(Symbol.for('PluginMarketplaceStateStore'), {
        isInstalled: (id: string) =>
          id === 'external:dotnet/skills/dotnet' ||
          id === 'external:dotnet/skills/dotnet-template-engine',
      });
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: DOTNET_INTAKE });

      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(broadcastMessage).not.toHaveBeenCalled();
      expect(payload.seedPrompt).not.toContain('are NOT installed');
    });

    it('carries a missing toolchain and its hint into the seed prompt', async () => {
      const suite = buildSuite();
      const broadcastMessage = withBroadcast(suite);
      (probeStackToolchain as jest.Mock).mockResolvedValueOnce(
        DOTNET_NOT_INSTALLED,
      );
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: DOTNET_INTAKE });

      expect(probeStackToolchain).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'dotnet' }),
      );
      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(broadcastMessage).not.toHaveBeenCalled();
      expect(payload.seedPrompt).toContain('is NOT installed');
      expect(payload.seedPrompt).toContain(
        'Install the .NET SDK 8.0 or newer.',
      );
      expect(payload.toolchain).toEqual(DOTNET_NOT_INSTALLED);
    });

    it('does NOT probe for Node/TypeScript, whose runtime is already running', async () => {
      const suite = buildSuite();
      withBroadcast(suite);
      suite.handlers.register();

      await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      // Probing PATH for `node` would print a false "not installed" on every
      // Electron machine without a system Node.
      expect(probeStackToolchain).not.toHaveBeenCalled();
    });

    it('rejects a platform that is not in the registry', async () => {
      const suite = buildSuite();
      suite.handlers.register();

      const result = (await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({
        intake: { ...VALID_INTAKE, platform: 'rust' },
      })) as { success: boolean };

      expect(result.success).toBe(false);
      expect(
        suite.pluginLoader.saveWorkspacePluginConfig,
      ).not.toHaveBeenCalled();
    });

    it('enables nothing when the platform has no profile behind it', async () => {
      const suite = buildSuite();
      const broadcastMessage = withBroadcast(suite);
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({
        intake: {
          ...VALID_INTAKE,
          platform: 'other',
          stack: 'other',
          stackOther: 'Elixir + Phoenix',
        },
      });

      expect(
        suite.pluginLoader.saveWorkspacePluginConfig,
      ).not.toHaveBeenCalled();
      expect(probeStackToolchain).not.toHaveBeenCalled();
      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(broadcastMessage).not.toHaveBeenCalled();
      expect(payload.seedPrompt).toContain('Elixir + Phoenix');
    });

    it('enables nothing, probes nothing and tells the agent to ask when no platform was given', async () => {
      const suite = buildSuite();
      const broadcastMessage = withBroadcast(suite);
      suite.handlers.register();
      const { platform: _platform, ...withoutPlatform } = VALID_INTAKE;

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: withoutPlatform });

      expect(
        suite.pluginLoader.saveWorkspacePluginConfig,
      ).not.toHaveBeenCalled();
      expect(probeStackToolchain).not.toHaveBeenCalled();
      expect(broadcastMessage).not.toHaveBeenCalled();
      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(payload.seedPrompt).toContain('I have not said which platform');
      expect(payload.seedPrompt).not.toContain('**Platform:**');
    });

    // ---- Stage A skills the machine does not have (TASK_2026_283) ----------

    it('reads the skill set AFTER the profile plugin is enabled and reconciled', async () => {
      // Order matters: a plugin turned on by this very call has to count as
      // present, or the first project on a fresh machine always falls back.
      const suite = buildSuite();
      withBroadcast(suite);
      suite.handlers.register();

      await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      const discoveredAt =
        suite.workspaceContext.discoverAvailableSkills.mock
          .invocationCallOrder[0];
      const savedAt =
        suite.pluginLoader.saveWorkspacePluginConfig.mock
          .invocationCallOrder[0];
      const propagatedAt =
        suite.harnessPropagation.propagate.mock.invocationCallOrder[0];
      expect(discoveredAt).toBeGreaterThan(savedAt);
      expect(discoveredAt).toBeGreaterThan(propagatedAt);
    });

    it('falls back to the generic contract when the profile skill is absent', async () => {
      const suite = buildSuite();
      const broadcastMessage = withBroadcast(suite);
      suite.workspaceContext.discoverAvailableSkills.mockReturnValue(
        installedSkills('some-unrelated-skill'),
      );
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(broadcastMessage).not.toHaveBeenCalled();
      expect(payload.seedPrompt).not.toContain('saas-workspace-initializer');
      expect(payload.seedPrompt).toContain(
        'No preset Stage A skill is installed',
      );
    });

    it('counts a disabled skill as absent — it never reaches the harness dirs', async () => {
      const suite = buildSuite();
      const broadcastMessage = withBroadcast(suite);
      suite.workspaceContext.discoverAvailableSkills.mockReturnValue(
        installedSkills(...NODE_TS_SKILLS).map((skill) =>
          skill.id === 'saas-workspace-initializer'
            ? { ...skill, isActive: false }
            : skill,
        ),
      );
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(broadcastMessage).not.toHaveBeenCalled();
      expect(payload.seedPrompt).not.toContain('saas-workspace-initializer');
      // The architect is still enabled, so it is still named — the two skills
      // are gated independently.
      expect(payload.seedPrompt).toContain('`nx-workspace-architect`');
    });

    it('still produces a prompt when skill discovery throws', async () => {
      const suite = buildSuite();
      const broadcastMessage = withBroadcast(suite);
      suite.workspaceContext.discoverAvailableSkills.mockImplementation(() => {
        throw new Error('plugin dir unreadable');
      });
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      expect(result).toEqual(expect.objectContaining({ success: true }));
      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(broadcastMessage).not.toHaveBeenCalled();
      expect(payload.seedPrompt).toContain(
        'No preset Stage A skill is installed',
      );
      expect(payload.seedPrompt).not.toContain('saas-workspace-initializer');
    });

    it('logs a warning and omits Stage A and domain skills when keepSelected fails', async () => {
      const suite = buildSuite();
      const broadcastMessage = withBroadcast(suite);
      suite.workspaceContext.discoverAvailableSkills.mockReturnValue(
        installedSkills(...NODE_TS_SKILLS),
      );
      suite.skillSyncGate.keepSelected.mockReturnValue(false);
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(broadcastMessage).not.toHaveBeenCalled();
      expect(suite.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Skill allowlist write failed'),
        expect.objectContaining({
          workspaceRoot: '/ws',
          slugs: NODE_TS_PROFILE_SKILLS,
        }),
      );
      expect(payload.plugins.availableSkillIds).toEqual([]);
      expect(payload.seedPrompt).not.toContain('saas-workspace-initializer');
      expect(payload.seedPrompt).not.toContain('nx-workspace-architect');
      expect(payload.seedPrompt).not.toContain('ddd-architecture');
      expect(payload.seedPrompt).toContain(
        'name the bounded contexts directly from the domain model',
      );
    });

    it('filters discovered skills against the SkillSyncGate allowlist in selected mode', async () => {
      const suite = buildSuite();
      withBroadcast(suite);
      suite.workspaceContext.discoverAvailableSkills.mockReturnValue(
        installedSkills(...NODE_TS_SKILLS, 'unrelated-extra-skill'),
      );
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(payload.plugins.availableSkillIds).toEqual(NODE_TS_SKILLS);
      expect(payload.plugins.availableSkillIds).not.toContain(
        'unrelated-extra-skill',
      );
    });

    it('carries the ptah-core design and surface skills all the way into the prompt', async () => {
      // The gap the review found: every other test discovered only the three
      // Stage A slugs, so nothing proved the two skills added by TASK_2026_2576
      // survive discovery, pass the allowlist, and reach the seed prompt. That
      // is the whole point of the change — without it a new workspace has no
      // designer and the UI/UX stage silently does not happen.
      const suite = buildSuite();
      withBroadcast(suite);
      suite.workspaceContext.discoverAvailableSkills.mockReturnValue(
        installedSkills(...NODE_TS_PROFILE_SKILLS),
      );
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(payload.plugins.availableSkillIds).toEqual(NODE_TS_PROFILE_SKILLS);
      expect(payload.seedPrompt).toContain('ui-ux-designer');
      expect(payload.seedPrompt).toContain('one visual direction');
    });

    it('omits the design step when the allowlist write fails', async () => {
      // The mirror of the test above: keepSelected failing must take the design
      // step down with the rest, never leave the prompt naming a skill the
      // workspace was not allowed to keep.
      const suite = buildSuite();
      withBroadcast(suite);
      suite.workspaceContext.discoverAvailableSkills.mockReturnValue(
        installedSkills(...NODE_TS_PROFILE_SKILLS),
      );
      suite.skillSyncGate.keepSelected.mockReturnValue(false);
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE });

      const payload = result as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;
      expect(payload.plugins.availableSkillIds).toEqual([]);
      expect(payload.seedPrompt).not.toContain('ui-ux-designer');
      expect(payload.seedPrompt).not.toContain('ptah-surface-authoring');
      // Review finding: asserting the skill names alone would still pass if the
      // step survived with the name stripped out. The instruction itself must
      // be gone, so no stage asks for a visual direction nobody can produce.
      expect(payload.seedPrompt).not.toMatch(/one visual direction/);
    });

    it('reads and saves the plugin config of the pinned folder, not the active one', async () => {
      const activeRoot = join(tmpdir(), 'harness-active');
      const pinnedRoot = join(tmpdir(), 'harness-pinned');
      const suite = buildSuite([activeRoot, pinnedRoot]);
      suite.handlers.register();

      await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE, workspaceRoot: pinnedRoot });

      expect(
        suite.pluginLoader.getWorkspacePluginConfigForWrite,
      ).toHaveBeenCalledWith(pinnedRoot);
      expect(suite.pluginLoader.saveWorkspacePluginConfig).toHaveBeenCalledWith(
        expect.objectContaining({ enabledPluginIds: expect.any(Array) }),
        pinnedRoot,
      );
    });

    describe('two open folders', () => {
      // Real folders with a `.ptah` marker: the handler resolves a root to its
      // nearest marker folder, so a bare path under a shared temp folder would
      // resolve to that parent instead.
      const sandbox = mkdtempSync(join(tmpdir(), 'harness-two-folders-'));
      const [activeRoot, pinnedRoot, otherRoot] = [
        'active',
        'pinned',
        'other',
      ].map((name) => {
        const root = join(sandbox, name);
        mkdirSync(join(root, '.ptah'), { recursive: true });
        return root;
      });
      afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

      /** The active folder has no plugin skills; the pinned folder has the profile skills. */
      function twoFolderSuite(): ReturnType<typeof buildSuite> {
        const suite = buildSuite([activeRoot, pinnedRoot, otherRoot]);
        withBroadcast(suite);
        suite.workspaceContext.discoverAvailableSkills.mockImplementation(
          (root?: string) =>
            root === pinnedRoot
              ? installedSkills(...NODE_TS_PROFILE_SKILLS)
              : [],
        );
        suite.handlers.register();
        return suite;
      }

      it('reconciles the pinned folder, not the active one', async () => {
        const suite = twoFolderSuite();

        await getHandler(
          suite.rpc,
          'harness:start-new-project',
        )({ intake: VALID_INTAKE, workspaceRoot: pinnedRoot });

        expect(suite.harnessPropagation.propagate).toHaveBeenCalledWith(
          pinnedRoot,
          'harness:start-new-project',
        );
        expect(suite.harnessPropagation.propagate).not.toHaveBeenCalledWith(
          activeRoot,
          expect.anything(),
        );
      });

      it('builds the seed prompt from the skills of the pinned folder', async () => {
        const suite = twoFolderSuite();

        const result = (await getHandler(
          suite.rpc,
          'harness:start-new-project',
        )({ intake: VALID_INTAKE, workspaceRoot: pinnedRoot })) as Extract<
          HarnessStartNewProjectResult,
          { success: true }
        >;

        expect(
          suite.workspaceContext.discoverAvailableSkills,
        ).toHaveBeenCalledWith(pinnedRoot);
        expect(result.plugins.availableSkillIds).toEqual(
          expect.arrayContaining(NODE_TS_SKILLS),
        );
      });

      it('keeps the pinned folder when the active folder changes during the flow', async () => {
        const suite = twoFolderSuite();
        suite.pluginLoader.saveWorkspacePluginConfig.mockImplementation(
          async () => {
            suite.workspaceProvider.getWorkspaceRoot.mockReturnValue(otherRoot);
          },
        );

        const result = (await getHandler(
          suite.rpc,
          'harness:start-new-project',
        )({ intake: VALID_INTAKE, workspaceRoot: pinnedRoot })) as Extract<
          HarnessStartNewProjectResult,
          { success: true }
        >;

        expect(suite.harnessPropagation.propagate).toHaveBeenCalledWith(
          pinnedRoot,
          'harness:start-new-project',
        );
        expect(
          suite.workspaceContext.discoverAvailableSkills,
        ).not.toHaveBeenCalledWith(otherRoot);
        expect(result.plugins.availableSkillIds).toEqual(
          expect.arrayContaining(NODE_TS_SKILLS),
        );
      });

      it('harness:initialize lists the skills of the pinned folder', async () => {
        const suite = twoFolderSuite();

        const result = (await getHandler(
          suite.rpc,
          'harness:initialize',
        )({ workspaceRoot: pinnedRoot })) as {
          availableSkills: SkillSummary[];
        };

        expect(
          suite.workspaceContext.discoverAvailableSkills,
        ).toHaveBeenCalledWith(pinnedRoot);
        expect(result.availableSkills.map((skill) => skill.id)).toEqual(
          NODE_TS_PROFILE_SKILLS,
        );
      });
    });

    it.each([
      [PlatformType.Electron, true],
      [PlatformType.VSCode, false],
      [PlatformType.CLI, false],
    ])('on host %s the seed prompt uses the page: %s', async (host, page) => {
      const suite = buildSuite(['/ws'], host);
      suite.handlers.register();

      const result = (await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: VALID_INTAKE })) as Extract<
        HarnessStartNewProjectResult,
        { success: true }
      >;

      expect(result.seedPrompt.includes('Never use AskUserQuestion here')).toBe(
        page,
      );
    });

    it('rejects an intake with no brief without touching plugin config', async () => {
      const suite = buildSuite();
      suite.handlers.register();

      const result = (await getHandler(
        suite.rpc,
        'harness:start-new-project',
      )({ intake: { what: '  ', audience: 'b2b', stack: 'recommend' } })) as {
        success: boolean;
      };

      expect(result.success).toBe(false);
      expect(
        suite.pluginLoader.saveWorkspacePluginConfig,
      ).not.toHaveBeenCalled();
      expect(suite.platformCommands.focusChat).not.toHaveBeenCalled();
    });
  });

  describe('harness:get-proposal', () => {
    it('accepts the open Windows folder spelling and rejects another root before store access', async () => {
      const platform = process.platform;
      Object.defineProperty(process, 'platform', {
        value: 'win32',
        configurable: true,
      });
      try {
        const folder = 'C:\\Users\\Ann\\MyApp';
        const suite = buildSuite([folder]);
        const get = jest.fn().mockResolvedValue(null);
        suite.container.__register(Symbol.for('PlatformHarnessProposalStore'), {
          get,
        });
        suite.handlers.register();
        await getHandler(
          suite.rpc,
          'harness:get-proposal',
        )({
          sessionId: 'session',
          workspaceRoot: 'c:\\users\\ann\\myapp\\',
        });
        expect(get).toHaveBeenCalledWith('session', folder);
        await expect(
          getHandler(
            suite.rpc,
            'harness:get-proposal',
          )({
            sessionId: 'session',
            workspaceRoot: 'C:\\Other',
          }),
        ).rejects.toThrow('not an open workspace folder');
        expect(get).toHaveBeenCalledTimes(1);
      } finally {
        Object.defineProperty(process, 'platform', {
          value: platform,
          configurable: true,
        });
      }
    });
    it.each([
      {},
      { sessionId: '' },
      { sessionId: '   ' },
      { sessionId: 'x'.repeat(257) },
      { sessionId: 'valid', workspaceRoot: 'relative/other' },
    ])('rejects invalid params before resolving the store', async (params) => {
      const suite = buildSuite();
      suite.handlers.register();
      await expect(
        getHandler(suite.rpc, 'harness:get-proposal')(params),
      ).rejects.toThrow();
      expect(suite.container.resolve).not.toHaveBeenCalledWith(
        Symbol.for('PlatformHarnessProposalStore'),
      );
    });

    it('reads the proposal from the same workspace root used for the write', async () => {
      const root = await mkdtemp(join(tmpdir(), 'ptah-proposal-rpc-'));
      try {
        const suite = buildSuite([root]);
        const provider = createMockWorkspaceProvider({ folders: [root] });
        const store = new HarnessProposalStore(
          suite.logger as unknown as Logger,
          provider as unknown as IWorkspaceProvider,
        );
        const written = await store.save(
          'sdk-session',
          {},
          false,
          undefined,
          root,
        );
        suite.container.__register(
          Symbol.for('PlatformHarnessProposalStore'),
          store,
        );
        suite.handlers.register();

        await expect(
          getHandler(
            suite.rpc,
            'harness:get-proposal',
          )({
            sessionId: ' sdk-session ',
          }),
        ).resolves.toEqual({ proposal: written });
        provider.__state.setFolders([root, join(root, 'other')]);
        await expect(
          getHandler(
            suite.rpc,
            'harness:get-proposal',
          )({
            sessionId: 'sdk-session',
            workspaceRoot: root,
          }),
        ).resolves.toEqual({ proposal: written });
        await expect(
          getHandler(
            suite.rpc,
            'harness:get-proposal',
          )({
            sessionId: 'absent',
          }),
        ).resolves.toEqual({ proposal: null });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });

  describe('harness:apply', () => {
    function normalizedConfig(
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        name: 'demo-harness',
        persona: { label: '', description: '', goals: [] },
        agents: { enabledAgents: {}, harnessSubagents: [] },
        skills: { selectedSkills: [], createdSkills: [] },
        prompt: { systemPrompt: '', enhancedSections: {} },
        mcp: { servers: [], enabledTools: {} },
        claudeMd: {
          generateProjectClaudeMd: true,
          customSections: {},
          previewContent: '',
        },
        createdAt: 'now',
        updatedAt: 'now',
        ...overrides,
      };
    }

    function applyWith(
      suite: Suite,
      config: Record<string, unknown>,
    ): Promise<unknown> {
      suite.configStore.normalizeHarnessConfig.mockReturnValue(config as never);
      suite.handlers.register();
      return getHandler(
        suite.rpc,
        'harness:apply',
      )({ config, outputFormat: 'json' });
    }

    it('materializes subagent files and includes written paths in appliedPaths', async () => {
      const suite = buildSuite();
      suite.agentFileWriter.writeSubagentFiles.mockResolvedValue({
        writtenPaths: ['/ws/.claude/agents/sentiment-watchdog.md'],
        warnings: [],
      });
      const subagents = [
        {
          id: 'sentiment-watchdog',
          name: 'Sentiment Watchdog',
          description: 'watches sentiment',
          role: 'monitor',
          tools: ['Read'],
          executionMode: 'background',
          instructions: 'do the thing',
        },
      ];
      const config = normalizedConfig({
        agents: { enabledAgents: {}, harnessSubagents: subagents },
      });

      const result = (await applyWith(suite, config)) as {
        appliedPaths: string[];
        warnings: string[];
      };

      expect(suite.agentFileWriter.writeSubagentFiles).toHaveBeenCalledWith(
        '/ws',
        subagents,
      );
      expect(result.appliedPaths).toContain(
        '/ws/.claude/agents/sentiment-watchdog.md',
      );
      expect(result.warnings).toEqual([]);
    });

    it('surfaces per-agent failures as warnings', async () => {
      const suite = buildSuite();
      suite.agentFileWriter.writeSubagentFiles.mockResolvedValue({
        writtenPaths: [],
        warnings: ['Failed to write agent broken.md: disk full'],
      });
      const config = normalizedConfig({
        agents: {
          enabledAgents: {},
          harnessSubagents: [
            {
              id: 'broken',
              name: 'Broken',
              description: 'd',
              role: 'r',
              tools: [],
              executionMode: 'on-demand',
              instructions: 'i',
            },
          ],
        },
      });

      const result = (await applyWith(suite, config)) as {
        warnings: string[];
      };

      expect(result.warnings).toContain(
        'Failed to write agent broken.md: disk full',
      );
    });

    it('skips subagent materialization with a warning when no workspace is open', async () => {
      const suite = buildSuite();
      (
        suite.handlers as unknown as {
          workspaceProvider: { getWorkspaceRoot: jest.Mock };
        }
      ).workspaceProvider = {
        getWorkspaceRoot: jest.fn().mockReturnValue(undefined),
      };
      const config = normalizedConfig({
        claudeMd: {
          generateProjectClaudeMd: false,
          customSections: {},
          previewContent: '',
        },
        agents: {
          enabledAgents: {},
          harnessSubagents: [
            {
              id: 'a',
              name: 'A',
              description: 'd',
              role: 'r',
              tools: [],
              executionMode: 'on-demand',
              instructions: 'i',
            },
          ],
        },
      });

      const result = (await applyWith(suite, config)) as {
        warnings: string[];
      };

      expect(suite.agentFileWriter.writeSubagentFiles).not.toHaveBeenCalled();
      expect(result.warnings).toContain(
        'No workspace folder open. Subagent files were not generated.',
      );
    });

    it('explicit pinned workspaceRoot wins over the active workspace', async () => {
      const suite = buildSuite(['/ws', '/pinned/workspace']);
      const subagents = [
        {
          id: 'sentiment-watchdog',
          name: 'Sentiment Watchdog',
          description: 'watches sentiment',
          role: 'monitor',
          tools: ['Read'],
          executionMode: 'background',
          instructions: 'do the thing',
        },
      ];
      const config = normalizedConfig({
        agents: { enabledAgents: {}, harnessSubagents: subagents },
      });
      suite.configStore.normalizeHarnessConfig.mockReturnValue(config as never);
      suite.handlers.register();

      await getHandler(
        suite.rpc,
        'harness:apply',
      )({ config, outputFormat: 'json', workspaceRoot: '/pinned/workspace' });

      // Both file-writing paths must target the pinned root, NOT the active
      // workspace ('/ws' from the mock provider).
      expect(suite.configStore.writeClaudeMdToWorkspace).toHaveBeenCalledWith(
        '/pinned/workspace',
        config,
      );
      expect(suite.agentFileWriter.writeSubagentFiles).toHaveBeenCalledWith(
        '/pinned/workspace',
        subagents,
      );
    });

    it('reconciles the pinned folder, not the active one', async () => {
      const activeRoot = join(tmpdir(), 'harness-active');
      const pinnedRoot = join(tmpdir(), 'harness-pinned');
      const suite = buildSuite([activeRoot, pinnedRoot]);
      const config = normalizedConfig();
      suite.configStore.normalizeHarnessConfig.mockReturnValue(config as never);
      suite.handlers.register();

      await getHandler(
        suite.rpc,
        'harness:apply',
      )({ config, outputFormat: 'json', workspaceRoot: pinnedRoot });

      expect(suite.harnessPropagation.propagate).toHaveBeenCalledWith(
        pinnedRoot,
        'harness:apply',
      );
      expect(suite.harnessPropagation.propagate).not.toHaveBeenCalledWith(
        activeRoot,
        expect.anything(),
      );
    });

    it('rejects an empty-string workspaceRoot at the boundary', async () => {
      const suite = buildSuite();
      const config = normalizedConfig();
      suite.configStore.normalizeHarnessConfig.mockReturnValue(config as never);
      suite.handlers.register();

      await expect(
        getHandler(
          suite.rpc,
          'harness:apply',
        )({ config, outputFormat: 'json', workspaceRoot: '' }),
      ).rejects.toThrow();
    });

    it('rejects a relative workspaceRoot at the boundary', async () => {
      const suite = buildSuite();
      const config = normalizedConfig();
      suite.configStore.normalizeHarnessConfig.mockReturnValue(config as never);
      suite.handlers.register();

      await expect(
        getHandler(
          suite.rpc,
          'harness:apply',
        )({ config, outputFormat: 'json', workspaceRoot: 'relative/dir' }),
      ).rejects.toThrow(/absolute/i);
      // Parse fails before any file-write path is touched.
      expect(suite.configStore.writeClaudeMdToWorkspace).not.toHaveBeenCalled();
    });

    it("rejects a workspaceRoot containing '..' traversal segments", async () => {
      const suite = buildSuite();
      const config = normalizedConfig();
      suite.configStore.normalizeHarnessConfig.mockReturnValue(config as never);
      suite.handlers.register();

      await expect(
        getHandler(
          suite.rpc,
          'harness:apply',
        )({ config, outputFormat: 'json', workspaceRoot: '/ws/../etc' }),
      ).rejects.toThrow(/\.\./);
      expect(suite.configStore.writeClaudeMdToWorkspace).not.toHaveBeenCalled();
    });

    it('accepts a clean absolute workspaceRoot', async () => {
      const suite = buildSuite(['/ws', '/pinned/workspace']);
      const config = normalizedConfig();
      suite.configStore.normalizeHarnessConfig.mockReturnValue(config as never);
      suite.handlers.register();

      await expect(
        getHandler(
          suite.rpc,
          'harness:apply',
        )({
          config,
          outputFormat: 'json',
          workspaceRoot: '/pinned/workspace',
        }),
      ).resolves.toBeDefined();
      expect(suite.configStore.writeClaudeMdToWorkspace).toHaveBeenCalledWith(
        '/pinned/workspace',
        config,
      );
    });

    it('reconciles the harness when created skills exist', async () => {
      const suite = buildSuite();
      const config = normalizedConfig({
        skills: {
          selectedSkills: [],
          createdSkills: [
            { name: 'demo-skill', description: 'd', content: 'c' },
          ],
        },
      });

      await applyWith(suite, config);

      expect(suite.harnessPropagation.propagate).toHaveBeenCalledWith(
        '/ws',
        'harness:apply',
      );
      // The reconciler owns source resolution — its PluginConfigSourceResolver
      // already appends the `ptah-harness-*` dirs the skills above were written
      // into. A path list computed here could only ever be narrower, which is
      // how harness-authored artifacts used to get pruned as stale.
      expect(suite.pluginLoader.resolvePluginPaths).not.toHaveBeenCalled();
    });

    // Was "does NOT reconcile when nothing was selected or created".
    // TASK_2026_278 Batch 3 made the pass unconditional: the old gate meant an
    // apply that wrote only subagents (or only CLAUDE.md, or only MCP entries)
    // left `{ws}/.claude/agents` mirrored into the user layer with nothing
    // fanning it out to Codex, Copilot or Cursor. Reconcile is idempotent, so
    // the gate bought a directory walk and cost a whole artifact family.
    it('propagates even when no skills were selected or created', async () => {
      const suite = buildSuite();

      await applyWith(suite, normalizedConfig());

      expect(suite.harnessPropagation.propagate).toHaveBeenCalledWith(
        '/ws',
        'harness:apply',
      );
    });

    it('surfaces a failed reconcile as a warning instead of failing the apply', async () => {
      const suite = buildSuite();
      suite.harnessPropagation.propagate.mockRejectedValueOnce(
        new Error('EBUSY'),
      );
      const config = normalizedConfig({
        skills: {
          selectedSkills: [],
          createdSkills: [{ name: 'alpha', description: 'a', content: 'c' }],
        },
      });

      const result = (await applyWith(suite, config)) as { warnings: string[] };

      expect(result.warnings).toContain('Failed to sync harness skills: EBUSY');
    });

    it('records MCP servers and reports no config path, because none is written', async () => {
      const suite = buildSuite();
      const servers = [
        {
          name: 'github',
          url: '',
          enabled: true,
          config: { type: 'stdio', command: 'npx', args: ['-y', 'srv'] },
        },
      ];
      suite.mcpInstall.installServers.mockResolvedValue({
        recordedServers: ['github'],
        warnings: [],
      });
      const config = normalizedConfig({
        mcp: { servers, enabledTools: {} },
      });

      const result = (await applyWith(suite, config)) as {
        appliedPaths: string[];
        warnings: string[];
      };

      expect(suite.mcpInstall.installServers).toHaveBeenCalledWith(
        servers,
        '/ws',
      );
      expect(result.appliedPaths).not.toContain('/ws/.mcp.json');
      expect(result.appliedPaths).not.toContain('/ws/.vscode/mcp.json');
      expect(result.appliedPaths).not.toContain('github');
      expect(result.warnings).toEqual([]);
    });

    it('propagates MCP install warnings into the apply response', async () => {
      const suite = buildSuite();
      suite.mcpInstall.installServers.mockResolvedValue({
        recordedServers: [],
        warnings: [
          'MCP server "legacy" has no transport config and was not installed. Add it to the workspace manually.',
        ],
      });
      const config = normalizedConfig({
        mcp: {
          servers: [{ name: 'legacy', url: 'https://x', enabled: true }],
          enabledTools: {},
        },
      });

      const result = (await applyWith(suite, config)) as {
        warnings: string[];
      };

      expect(result.warnings).toContain(
        'MCP server "legacy" has no transport config and was not installed. Add it to the workspace manually.',
      );
    });

    it('installs recorded skills.sh skills and reports the written paths', async () => {
      const suite = buildSuite();
      const selectedSkillRefs = [
        {
          skillId: 'frontend-design',
          source: 'skills.sh' as const,
          installSource: 'anthropics/skills',
        },
      ];
      suite.skillInstall.installSkills.mockResolvedValue({
        installedPaths: ['/ws/.claude/skills/frontend-design'],
        warnings: [],
      });
      const config = normalizedConfig({
        skills: {
          selectedSkills: ['frontend-design'],
          selectedSkillRefs,
          createdSkills: [],
        },
      });

      const result = (await applyWith(suite, config)) as {
        appliedPaths: string[];
        warnings: string[];
      };

      expect(suite.skillInstall.installSkills).toHaveBeenCalledWith(
        selectedSkillRefs,
        '/ws',
      );
      expect(result.appliedPaths).toContain(
        '/ws/.claude/skills/frontend-design',
      );
      expect(result.warnings).toEqual([]);
    });

    it('propagates skill install warnings into the apply response', async () => {
      const suite = buildSuite();
      suite.skillInstall.installSkills.mockResolvedValue({
        installedPaths: [],
        warnings: ['Skill "orphan" came from skills.sh but no installSource'],
      });
      const config = normalizedConfig({
        skills: { selectedSkills: ['orphan'], createdSkills: [] },
      });

      const result = (await applyWith(suite, config)) as { warnings: string[] };

      expect(result.warnings).toContain(
        'Skill "orphan" came from skills.sh but no installSource',
      );
    });

    it('materializes createdSkills to disk and reports their SKILL.md paths', async () => {
      const suite = buildSuite();
      suite.fsService.createSkillPlugin
        .mockResolvedValueOnce({
          skillId: 'alpha',
          skillPath:
            '/home/user/.ptah/plugins/ptah-harness-alpha/skills/alpha/SKILL.md',
        })
        .mockResolvedValueOnce({
          skillId: 'beta',
          skillPath:
            '/home/user/.ptah/plugins/ptah-harness-beta/skills/beta/SKILL.md',
        });
      const config = normalizedConfig({
        skills: {
          selectedSkills: [],
          createdSkills: [
            { name: 'alpha', description: 'a', content: 'ca' },
            { name: 'beta', description: 'b', content: 'cb' },
          ],
        },
      });

      const result = (await applyWith(suite, config)) as {
        appliedPaths: string[];
        warnings: string[];
      };

      expect(suite.fsService.createSkillPlugin).toHaveBeenCalledTimes(2);
      expect(suite.fsService.createSkillPlugin).toHaveBeenNthCalledWith(1, {
        name: 'alpha',
        description: 'a',
        content: 'ca',
      });
      expect(result.appliedPaths).toEqual(
        expect.arrayContaining([
          '/home/user/.ptah/plugins/ptah-harness-alpha/skills/alpha/SKILL.md',
          '/home/user/.ptah/plugins/ptah-harness-beta/skills/beta/SKILL.md',
        ]),
      );
      expect(result.warnings).toEqual([]);
    });

    it('writes created skills before the harness is reconciled', async () => {
      // The reconciler copies OUT of the user layer, so a SKILL.md written
      // after the pass would not reach {ws}/.claude until the next activation.
      const suite = buildSuite();
      const config = normalizedConfig({
        skills: {
          selectedSkills: [],
          createdSkills: [{ name: 'alpha', description: 'a', content: 'c' }],
        },
      });

      await applyWith(suite, config);

      const wroteAt =
        suite.fsService.createSkillPlugin.mock.invocationCallOrder[0];
      const reconciledAt =
        suite.harnessPropagation.propagate.mock.invocationCallOrder[0];
      expect(wroteAt).toBeLessThan(reconciledAt);
    });

    it('surfaces a failed skill write as a warning without aborting apply', async () => {
      const suite = buildSuite();
      suite.fsService.createSkillPlugin.mockRejectedValueOnce(
        new Error('disk full'),
      );
      const config = normalizedConfig({
        skills: {
          selectedSkills: [],
          createdSkills: [{ name: 'alpha', description: 'a', content: 'c' }],
        },
      });

      const result = (await applyWith(suite, config)) as {
        warnings: string[];
      };

      expect(result.warnings).toContain(
        'Failed to create skill "alpha": disk full',
      );
      expect(suite.harnessPropagation.propagate).toHaveBeenCalled();
    });
  });

  describe('harness:workflow-prompt', () => {
    it('passes a context-only Configure request to the composer', async () => {
      const suite = buildSuite();
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:workflow-prompt',
      )({
        mode: 'configure-harness',
        contextOnly: true,
      });

      expect(result).toEqual({ prompt: 'WORKFLOW PROMPT' });
      expect(suite.workflowPrompt.composePrompt).toHaveBeenCalledWith({
        mode: 'configure-harness',
        contextOnly: true,
      });
    });

    it('returns the prompt composed by HarnessWorkflowPromptService', async () => {
      const suite = buildSuite();
      suite.workflowPrompt.composePrompt.mockResolvedValueOnce({
        prompt: 'Project: demo (node)\nproposeConfig\nbuild a CRM harness',
      });
      suite.handlers.register();

      const result = (await getHandler(
        suite.rpc,
        'harness:workflow-prompt',
      )({ mode: 'configure-harness', intent: 'build a CRM harness' })) as {
        prompt: string;
      };

      expect(result.prompt).toContain('proposeConfig');
      expect(result.prompt).toContain('build a CRM harness');
      expect(suite.workflowPrompt.composePrompt).toHaveBeenCalledWith({
        mode: 'configure-harness',
        intent: 'build a CRM harness',
      });
    });
  });
});

describe('HarnessRpcHandlers - project state (visual New Project flow)', () => {
  const INTAKE = {
    what: 'A paid community',
    facts: [
      {
        id: 'what',
        label: 'What you are building',
        value: 'A paid community',
        source: 'text' as const,
      },
    ],
  };
  const STATE_PATH = '/ws/.ptah/project-state.json';

  function readFileText(suite: Suite, path: string): string | undefined {
    const bytes = suite.fileSystem.__state.files.get(path);
    return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
  }

  async function start(suite: Suite, params: Record<string, unknown>) {
    suite.handlers.register();
    return (await getHandler(
      suite.rpc,
      'harness:start-new-project',
    )(params)) as HarnessStartNewProjectResult;
  }

  it('accepts an old payload with no workspaceRoot and seeds the active folder', async () => {
    const suite = buildSuite();
    const result = await start(suite, { intake: INTAKE });

    expect(result).toMatchObject({ success: true, stateSeeded: true });
    expect(readFileText(suite, STATE_PATH)).toContain('"stateId"');
  });

  it('builds the seed prompt in page mode', async () => {
    const suite = buildSuite();
    const result = await start(suite, { intake: INTAKE });

    expect(result.success && result.seedPrompt).toContain(
      'Never use AskUserQuestion here',
    );
  });

  it('seeds the pinned folder, not the active one', async () => {
    const suite = buildSuite(['/ws', '/other']);
    const result = await start(suite, {
      intake: INTAKE,
      workspaceRoot: '/other',
    });

    expect(result).toMatchObject({ success: true, stateSeeded: true });
    expect(
      readFileText(suite, '/other/.ptah/project-state.json'),
    ).toBeDefined();
    expect(readFileText(suite, STATE_PATH)).toBeUndefined();
    expect(result.success && result.seedPrompt).toContain(
      'The project folder is `/other`',
    );
  });

  it('refuses a workspaceRoot that is not an open folder before any side effect', async () => {
    const suite = buildSuite();
    const result = await start(suite, {
      intake: INTAKE,
      workspaceRoot: '/not/open',
    });

    expect(result).toMatchObject({ success: false });
    expect(suite.pluginLoader.saveWorkspacePluginConfig).not.toHaveBeenCalled();
    expect(suite.skillSyncGate.keepSelected).not.toHaveBeenCalled();
    expect(suite.platformCommands.focusChat).not.toHaveBeenCalled();
    expect(suite.fileSystem.__state.files.size).toBe(0);
  });

  it('writes the seed before the prompt is built', async () => {
    const suite = buildSuite();
    suite.fileSystem.rename.mockClear();
    const written: string[] = [];
    const original =
      suite.fileSystem.writeFileExclusive.getMockImplementation();
    suite.fileSystem.writeFileExclusive.mockImplementation(
      async (path, content) => {
        written.push(path);
        return original?.(path, content);
      },
    );
    const result = await start(suite, { intake: INTAKE });

    expect(written.some((path) => path.includes('project-state'))).toBe(true);
    // The prompt says the file exists, which is only true once it was written.
    expect(result.success && result.seedPrompt).toContain(
      'The file already exists',
    );
  });

  it('moves an existing state file to project-state.previous.json', async () => {
    const suite = buildSuite();
    await suite.fileSystem.writeFile(STATE_PATH, '{"old":true}');

    await start(suite, { intake: INTAKE });

    expect(readFileText(suite, '/ws/.ptah/project-state.previous.json')).toBe(
      '{"old":true}',
    );
    expect(readFileText(suite, STATE_PATH)).toContain('"stateId"');
  });

  it('appends the .gitignore rules once when the file exists and lacks them', async () => {
    const suite = buildSuite();
    await suite.fileSystem.writeFile('/ws/.gitignore', 'node_modules');

    const first = await start(suite, { intake: INTAKE });
    const afterFirst = readFileText(suite, '/ws/.gitignore');
    await start(suite, { intake: INTAKE });

    expect(afterFirst).toBe('node_modules\n.ptah/project-state*\n.ptah/tmp/\n');
    expect(readFileText(suite, '/ws/.gitignore')).toBe(afterFirst);
    expect(first.success && first.seedPrompt).toContain(
      'already ignores the state files',
    );
  });

  it('leaves a missing .gitignore alone and asks the agent to add the rules', async () => {
    const suite = buildSuite();
    const result = await start(suite, { intake: INTAKE });

    expect(readFileText(suite, '/ws/.gitignore')).toBeUndefined();
    expect(result.success && result.seedPrompt).toContain(
      '`.ptah/project-state*` and `.ptah/tmp/`',
    );
  });

  it('does not append to a .gitignore that is a link', async () => {
    const suite = buildSuite();
    await suite.fileSystem.writeFile('/ws/.gitignore', 'dist\n');
    const stat = suite.fileSystem.lstat.getMockImplementation();
    suite.fileSystem.lstat.mockImplementation(async (path) =>
      path.endsWith('.gitignore')
        ? { type: FileType.SymbolicLink, ctime: 0, mtime: 0, size: 0 }
        : (stat?.(path) as ReturnType<typeof suite.fileSystem.lstat>),
    );

    const result = await start(suite, { intake: INTAKE });

    expect(readFileText(suite, '/ws/.gitignore')).toBe('dist\n');
    expect(result).toMatchObject({ success: true });
    expect(suite.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('.gitignore is a link'),
    );
  });

  it('replaces the .gitignore entry if it becomes a link after inspection', async () => {
    const suite = buildSuite();
    const fs = suite.fileSystem;
    const file = '/ws/.gitignore';
    await fs.writeFileExclusive(file, 'dist', { mode: 0o640 });
    const read = fs.readFile.getMockImplementation();
    fs.readFile.mockImplementation(async (path) => {
      const content = await (read?.(path) as Promise<string>);
      if (path === file) {
        const stat = fs.lstat.getMockImplementation();
        fs.lstat.mockImplementation(async (entry) =>
          entry === file
            ? { type: FileType.SymbolicLink, ctime: 0, mtime: 0, size: 0 }
            : (stat?.(entry) as ReturnType<typeof fs.lstat>),
        );
      }
      return content;
    });

    await start(suite, { intake: INTAKE });

    expect(fs.writeFile).not.toHaveBeenCalledWith(file, expect.anything());
    expect(fs.rename).toHaveBeenCalledWith(
      expect.stringMatching(/^\/ws\/\.gitignore\..+\.tmp$/),
      file,
    );
    expect(readFileText(suite, file)).toContain('.ptah/project-state*');
    expect((await fs.stat(file)).mode).toBe(0o640);
  });

  it('logs and ignores a .gitignore write failure', async () => {
    const suite = buildSuite();
    await suite.fileSystem.writeFile('/ws/.gitignore', 'dist\n');
    const original = suite.fileSystem.rename.getMockImplementation();
    suite.fileSystem.rename.mockImplementation(async (source, destination) => {
      if (destination.endsWith('.gitignore')) throw new Error('read-only');
      return original?.(source, destination);
    });

    const result = await start(suite, { intake: INTAKE });

    expect(result).toMatchObject({ success: true, stateSeeded: true });
    expect(suite.fileSystem.delete).toHaveBeenCalledWith(
      expect.stringMatching(/\.gitignore\..+\.tmp$/),
    );
    expect(readFileText(suite, '/ws/.gitignore')).toBe('dist\n');
    expect(suite.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('.gitignore'),
      expect.objectContaining({ error: 'read-only' }),
    );
  });

  describe('blueprint start', () => {
    const BLUEPRINT = { id: 'paid-community', version: '1.0.0' };
    const BLUEPRINT_INPUT = {
      name: 'Club',
      featureChoices: { courses: true },
      gapAnswers: { pricing: 'monthly' },
      deadlineWeeks: 8,
    };

    function readState(suite: Suite): Record<string, unknown> {
      return JSON.parse(readFileText(suite, STATE_PATH) ?? '{}');
    }

    it('seeds the file from the blueprint and keeps its source and ref', async () => {
      const suite = buildSuite();
      const result = await start(suite, {
        intake: {
          ...INTAKE,
          blueprint: BLUEPRINT,
          blueprintInput: BLUEPRINT_INPUT,
        },
      });

      expect(result).toMatchObject({
        success: true,
        stateSeeded: true,
        blueprintSeeded: true,
      });
      const state = readState(suite) as {
        blueprint: { id: string; version: string };
        title: string;
        parts: { source: string }[];
        decisions: { source: string; status: string }[];
        deadline: { weeks: number; source: string };
      };
      expect(state.blueprint).toMatchObject(BLUEPRINT);
      expect(state.title).toBe('Club');
      expect(state.parts.length).toBeGreaterThan(0);
      expect(state.parts.every((part) => part.source === 'blueprint')).toBe(
        true,
      );
      expect(state.decisions.length).toBeGreaterThan(0);
      expect(
        state.decisions.every(
          (decision) =>
            decision.source === 'blueprint' && decision.status === 'open',
        ),
      ).toBe(true);
      expect(state.deadline).toMatchObject({ weeks: 8, source: 'user' });
    });

    it('returns the recovery prompt when writing a valid blueprint seed fails', async () => {
      const suite = buildSuite();
      const write = suite.fileSystem.writeFileExclusive.getMockImplementation();
      suite.fileSystem.writeFileExclusive.mockImplementation(
        async (path, content) => {
          if (path.includes('project-state')) throw new Error('disk full');
          return write?.(path, content);
        },
      );

      const result = await start(suite, {
        intake: {
          ...INTAKE,
          blueprint: BLUEPRINT,
          blueprintInput: BLUEPRINT_INPUT,
        },
      });

      expect(
        suite.fileSystem.writeFileExclusive.mock.calls.some(([path]) =>
          path.includes('project-state'),
        ),
      ).toBe(true);
      expect(result).toMatchObject({
        success: true,
        stateSeeded: false,
        blueprintSeeded: false,
      });
      expect(result.success && result.seedPrompt).toContain(
        '`baseRevision: 0`',
      );
      expect(result.success && result.seedPrompt).toContain(
        'Create it with your first call',
      );
      expect(result.success && result.seedPrompt).toContain(
        'Use `ptah_project_state_update` to add the blueprint answers listed in my message to the page. Mark them as my own answers.',
      );
      expect(result.success && result.seedPrompt).not.toContain(
        'holds what I told you',
      );
      expect(result.success && result.seedPrompt).not.toMatch(
        /from (the |a )?blueprint/i,
      );
    });

    it('records the deadline once, with the label the seed writes', async () => {
      const suite = buildSuite();
      await start(suite, {
        intake: {
          ...INTAKE,
          blueprint: BLUEPRINT,
          blueprintInput: BLUEPRINT_INPUT,
        },
      });

      const state = readState(suite) as { deadline: { label: string } };
      expect(state.deadline.label).toBe('Launch in about 8 weeks');
      expect(readFileText(suite, STATE_PATH)).not.toContain('Time I can give');
    });

    it('tells the agent the page holds the blueprint', async () => {
      const suite = buildSuite();
      const result = await start(suite, {
        intake: {
          ...INTAKE,
          blueprint: BLUEPRINT,
          blueprintInput: BLUEPRINT_INPUT,
        },
      });

      expect(result.success && result.seedPrompt).toContain(
        'The page already holds the blueprint',
      );
    });

    it('keeps the old file as project-state.previous.json', async () => {
      const suite = buildSuite();
      await suite.fileSystem.writeFile(STATE_PATH, '{"old":true}');
      await start(suite, {
        intake: {
          ...INTAKE,
          blueprint: BLUEPRINT,
          blueprintInput: BLUEPRINT_INPUT,
        },
      });

      expect(readFileText(suite, '/ws/.ptah/project-state.previous.json')).toBe(
        '{"old":true}',
      );
      expect(readState(suite)).toHaveProperty('blueprint');
    });

    it('merges the facts the text gave and never overwrites a blueprint value with an unknown', async () => {
      const suite = buildSuite();
      await start(suite, {
        intake: {
          ...INTAKE,
          blueprint: BLUEPRINT,
          blueprintInput: BLUEPRINT_INPUT,
          unknown: [
            { id: 'name', label: 'Name' },
            { id: 'when', label: 'When' },
          ],
        },
      });

      const state = readState(suite) as {
        facts: { id: string; value: string | null; source: string }[];
      };
      expect(state.facts.find((fact) => fact.id === 'what')?.value).toBe(
        'A paid community',
      );
      expect(state.facts.find((fact) => fact.id === 'name')).toMatchObject({
        value: 'Club',
        source: 'user',
      });
      expect(state.facts.find((fact) => fact.id === 'when')).toMatchObject({
        value: null,
        source: 'unknown',
      });
    });

    it.each([
      ['an unknown id', { id: 'no-such-blueprint', version: '1.0.0' }],
      ['a version mismatch', { id: 'paid-community', version: '0.0.1' }],
    ])('falls back to the text seed on %s', async (_label, blueprint) => {
      const suite = buildSuite();
      const result = await start(suite, {
        intake: { ...INTAKE, blueprint, blueprintInput: BLUEPRINT_INPUT },
      });

      expect(result.success && result.seedPrompt).toContain(
        'The file already exists and holds only my typed text.',
      );
      expect(result.success && result.seedPrompt).toContain(
        'Use `ptah_project_state_update` to add the blueprint answers listed in my message to the page. Mark them as my own answers.',
      );
      expect(result.success && result.seedPrompt).not.toContain(
        'holds what I told you',
      );
      // The file is written from the text, and the result says it is not the blueprint.
      expect(result).toMatchObject({
        success: true,
        stateSeeded: true,
        blueprintSeeded: false,
      });
      const state = readState(suite) as { parts: unknown[] };
      expect(state).not.toHaveProperty('blueprint');
      expect(state.parts).toEqual([]);
      expect(suite.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Blueprint not available'),
        expect.objectContaining({ blueprintId: blueprint.id }),
      );
      expect(result.success && result.seedPrompt).not.toContain(
        'The page already holds the blueprint',
      );
    });

    it('falls back to the text seed when the blueprint inputs are invalid', async () => {
      const suite = buildSuite();
      const result = await start(suite, {
        intake: {
          ...INTAKE,
          blueprint: BLUEPRINT,
          blueprintInput: { name: 'Club', gapAnswers: { nope: 'x' } },
        },
      });

      expect(result).toMatchObject({
        success: true,
        stateSeeded: true,
        blueprintSeeded: false,
      });
      expect(readState(suite)).not.toHaveProperty('blueprint');
      expect(suite.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Blueprint seed was invalid'),
        expect.objectContaining({ paths: ['gapAnswers.nope'] }),
      );
    });

    it('does not write a blueprint ref into the text seed when there are no blueprint inputs', async () => {
      const suite = buildSuite();
      const result = await start(suite, {
        intake: { ...INTAKE, blueprint: BLUEPRINT },
      });

      expect(result).toMatchObject({
        success: true,
        stateSeeded: true,
        blueprintSeeded: false,
      });
      expect(readState(suite)).not.toHaveProperty('blueprint');
      expect(result.success && result.seedPrompt).not.toContain(
        'The page already holds the blueprint',
      );
    });

    it('refuses an intake whose blueprint name is missing before any side effect', async () => {
      const suite = buildSuite();
      const result = await start(suite, {
        intake: {
          ...INTAKE,
          blueprint: BLUEPRINT,
          blueprintInput: { name: '  ' },
        },
      });

      expect(result.success).toBe(false);
      expect(readFileText(suite, STATE_PATH)).toBeUndefined();
    });

    it('leaves the free-text path unchanged without a blueprint', async () => {
      const suite = buildSuite();
      const result = await start(suite, { intake: INTAKE });

      expect(result).toMatchObject({
        success: true,
        stateSeeded: true,
        blueprintSeeded: false,
      });
      expect(readState(suite)).not.toHaveProperty('blueprint');
      expect(result.success && result.seedPrompt).not.toContain(
        'The page already holds the blueprint',
      );
    });
  });

  it('sets stateSeeded false and tells the agent to create the file when the seed fails', async () => {
    const suite = buildSuite();
    const original =
      suite.fileSystem.writeFileExclusive.getMockImplementation();
    suite.fileSystem.writeFileExclusive.mockImplementation(
      async (path, content) => {
        if (path.includes('project-state')) throw new Error('disk full');
        return original?.(path, content);
      },
    );

    const result = await start(suite, { intake: INTAKE });

    expect(result).toMatchObject({ success: true, stateSeeded: false });
    expect(result.success && result.seedPrompt).toContain('`baseRevision: 0`');
  });

  describe('harness:extract-facts', () => {
    it('delegates the validated text to the facts service', async () => {
      const suite = buildSuite();
      suite.newProjectFacts.extract.mockResolvedValue({
        success: true,
        facts: [],
        groups: [],
      });
      suite.handlers.register();

      const result = await getHandler(
        suite.rpc,
        'harness:extract-facts',
      )({
        text: '  A paid community  ',
      });

      expect(suite.newProjectFacts.extract).toHaveBeenCalledWith(
        'A paid community',
      );
      expect(result).toEqual({ success: true, facts: [], groups: [] });
    });

    it('refuses empty or oversized text', async () => {
      const suite = buildSuite();
      suite.handlers.register();
      const handler = getHandler(suite.rpc, 'harness:extract-facts');

      await expect(handler({ text: ' ' })).rejects.toThrow();
      await expect(handler({ text: 'a'.repeat(4001) })).rejects.toThrow();
      expect(suite.newProjectFacts.extract).not.toHaveBeenCalled();
    });
  });

  describe('harness:get-project-state', () => {
    it('reads the file of an open folder', async () => {
      const suite = buildSuite();
      await start(suite, { intake: INTAKE });

      const result = await getHandler(
        suite.rpc,
        'harness:get-project-state',
      )({ workspaceRoot: '/ws' });

      expect(result).toMatchObject({
        success: true,
        result: { kind: 'ok', state: { revision: 1 } },
      });
    });

    it('answers missing for an open folder with no file', async () => {
      const suite = buildSuite();
      suite.handlers.register();

      expect(
        await getHandler(
          suite.rpc,
          'harness:get-project-state',
        )({
          workspaceRoot: '/ws',
        }),
      ).toEqual({ success: true, result: { kind: 'missing' } });
    });

    it('refuses a root that is not an open folder', async () => {
      const suite = buildSuite();
      suite.handlers.register();

      expect(
        await getHandler(
          suite.rpc,
          'harness:get-project-state',
        )({
          workspaceRoot: '/not/open',
        }),
      ).toMatchObject({ success: false });
    });
  });

  describe('skill drafts (list / discard / accept)', () => {
    async function withTempPtahHome(
      prefix: string,
      run: (ctx: {
        rootDir: string;
        ptahHomeDir: string;
        wsDir: string;
        draftsDir: string;
        store: InstanceType<
          typeof import('@ptah-extension/vscode-lm-tools').SkillDraftStore
        >;
      }) => Promise<void>,
    ): Promise<void> {
      const { SkillDraftStore } = jest.requireActual(
        '../../../../vscode-lm-tools/src/lib/code-execution/namespace-builders/skill-drafts',
      ) as typeof import('@ptah-extension/vscode-lm-tools');
      const rootDir = mkdtempSync(join(tmpdir(), prefix));
      const ptahHomeDir = join(rootDir, 'ptah-home');
      const wsDir = join(rootDir, 'ws');
      const draftsDir = join(ptahHomeDir, 'skill-drafts');
      mkdirSync(ptahHomeDir, { recursive: true });
      mkdirSync(wsDir, { recursive: true });
      const prevSettingsDir = process.env['PTAH_SETTINGS_DIR'];
      process.env['PTAH_SETTINGS_DIR'] = ptahHomeDir;

      try {
        const store = new SkillDraftStore();
        await run({ rootDir, ptahHomeDir, wsDir, draftsDir, store });
      } finally {
        if (prevSettingsDir === undefined) {
          delete process.env['PTAH_SETTINGS_DIR'];
        } else {
          process.env['PTAH_SETTINGS_DIR'] = prevSettingsDir;
        }
        rmSync(rootDir, { recursive: true, force: true });
      }
    }

    it('harness:skill-drafts-list computes conflict, hiddenCharacters, and workspaceName', async () => {
      await withTempPtahHome('ptah-rpc-drafts-', async ({ rootDir, store }) => {
        const wsDir = join(rootDir, 'my-project');
        const otherWs = join(rootDir, 'other-project');
        mkdirSync(wsDir, { recursive: true });
        mkdirSync(otherWs, { recursive: true });

        const wsDest = join(
          wsDir,
          '.ptah',
          'plugins',
          'ptah-harness-alpha',
          'skills',
          'alpha',
          'SKILL.md',
        );
        const wsDraft = await store.save({
          skillId: 'alpha',
          name: 'Alpha',
          description: 'desc',
          allowedTools: ['Read'],
          scope: 'workspace',
          workspaceRoot: wsDir,
          destinationPath: wsDest,
          pluginId: 'ptah-harness-alpha',
          content: '---\nname: "Alpha"\n---\n\nHello\u200Bworld\n',
          sessionId: 'sess-1',
        });
        await store.save({
          skillId: 'other',
          name: 'Other',
          description: 'desc',
          allowedTools: [],
          scope: 'workspace',
          workspaceRoot: otherWs,
          destinationPath: join(
            otherWs,
            '.ptah',
            'plugins',
            'ptah-harness-other',
            'skills',
            'other',
            'SKILL.md',
          ),
          pluginId: 'ptah-harness-other',
          content: '# other',
          sessionId: 'sess-1',
        });

        const suite = buildSuite([wsDir]);
        suite.handlers.register();

        const res = await getHandler(
          suite.rpc,
          'harness:skill-drafts-list',
        )({});
        expect(res).toEqual({
          drafts: [
            expect.objectContaining({
              draftId: wsDraft.draftId,
              skillId: 'alpha',
              workspaceName: 'my-project',
              conflict: 'none',
              hiddenCharacters: [{ codePoint: 'U+200B', count: 1 }],
            }),
          ],
        });
      });
    });

    it('harness:skill-drafts-list logs a warning for an unreadable draft file', async () => {
      await withTempPtahHome(
        'ptah-rpc-malformed-',
        async ({ wsDir, draftsDir }) => {
          mkdirSync(draftsDir, { recursive: true });
          writeFileSync(join(draftsDir, 'broken.json'), '{ not json', 'utf8');

          const suite = buildSuite([wsDir]);
          suite.handlers.register();

          const res = await getHandler(
            suite.rpc,
            'harness:skill-drafts-list',
          )({});
          expect(res).toEqual({ drafts: [] });
          expect(suite.logger.warn).toHaveBeenCalledWith(
            '[SkillDraftStore] Skipping malformed JSON draft file broken.json',
            expect.objectContaining({ error: expect.any(String) }),
          );
        },
      );
    });

    it('harness:skill-draft-discard deletes the draft and broadcasts harness:skill-drafts-changed', async () => {
      await withTempPtahHome('ptah-rpc-discard-', async ({ wsDir, store }) => {
        const draft = await store.save({
          skillId: 'beta',
          name: 'Beta',
          description: 'desc',
          allowedTools: [],
          scope: 'workspace',
          workspaceRoot: wsDir,
          destinationPath: join(
            wsDir,
            '.ptah',
            'plugins',
            'ptah-harness-beta',
            'skills',
            'beta',
            'SKILL.md',
          ),
          pluginId: 'ptah-harness-beta',
          content: '# beta',
          sessionId: 'sess-1',
        });

        const suite = buildSuite([wsDir]);
        const broadcastMessage = jest.fn().mockResolvedValue(undefined);
        suite.container.__register(Symbol.for('WebviewManager'), {
          broadcastMessage,
        });
        suite.handlers.register();

        const res = await getHandler(
          suite.rpc,
          'harness:skill-draft-discard',
        )({
          draftId: draft.draftId,
        });
        expect(res).toEqual({ discarded: true });
        expect(await store.get(draft.draftId)).toBeNull();
        expect(broadcastMessage).toHaveBeenCalledWith(
          'harness:skill-drafts-changed',
          { draftId: draft.draftId },
        );

        const second = await getHandler(
          suite.rpc,
          'harness:skill-draft-discard',
        )({ draftId: draft.draftId });
        expect(second).toEqual({ discarded: false });
      });
    });

    it('harness:skill-draft-discard turns a failed delete into a fixed message without a path', async () => {
      await withTempPtahHome(
        'ptah-rpc-discard-fail-',
        async ({ wsDir, draftsDir, store }) => {
          const draft = await store.save({
            skillId: 'delta',
            name: 'Delta',
            description: 'desc',
            allowedTools: [],
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: join(
              wsDir,
              '.ptah',
              'plugins',
              'ptah-harness-delta',
              'skills',
              'delta',
              'SKILL.md',
            ),
            pluginId: 'ptah-harness-delta',
            content: '# delta',
            sessionId: 'sess-1',
          });
          // A folder in place of the file makes the delete fail with a path in the error.
          const draftFile = join(draftsDir, `${draft.draftId}.json`);
          rmSync(draftFile);
          mkdirSync(draftFile);

          const suite = buildSuite([wsDir]);
          suite.handlers.register();

          const error = await getHandler(
            suite.rpc,
            'harness:skill-draft-discard',
          )({ draftId: draft.draftId }).catch((e: unknown) => e);

          expect(error).toBeInstanceOf(RpcUserError);
          expect(error).toMatchObject({
            errorCode: 'SKILL_DRAFT_DISCARD_FAILED',
          });
          expect((error as Error).message).not.toContain(draftsDir);
          expect((error as Error).message).not.toContain(draft.draftId);
          expect(suite.logger.warn).toHaveBeenCalledWith(
            '[harness] Skill draft discard failed.',
            expect.objectContaining({ draftId: draft.draftId }),
          );
        },
      );
    });

    it('harness:skill-draft-accept and -discard report a busy drafts lock as a user message', async () => {
      await withTempPtahHome('ptah-rpc-busy-', async ({ wsDir, store }) => {
        const { SkillDraftsBusyError, SkillDraftStore: ActualStore } =
          jest.requireActual(
            '../../../../vscode-lm-tools/src/lib/code-execution/namespace-builders/skill-drafts',
          ) as typeof import('@ptah-extension/vscode-lm-tools');
        const draft = await store.save({
          skillId: 'busy',
          name: 'Busy',
          description: 'desc',
          allowedTools: [],
          scope: 'workspace',
          workspaceRoot: wsDir,
          destinationPath: join(
            wsDir,
            '.ptah',
            'plugins',
            'ptah-harness-busy',
            'skills',
            'busy',
            'SKILL.md',
          ),
          pluginId: 'ptah-harness-busy',
          content: '# busy',
          sessionId: 'sess-1',
        });
        const suite = buildSuite([wsDir]);
        suite.handlers.register();
        const acceptSpy = jest
          .spyOn(ActualStore.prototype, 'acceptExclusive')
          .mockRejectedValue(new SkillDraftsBusyError());
        const discardSpy = jest
          .spyOn(ActualStore.prototype, 'discard')
          .mockRejectedValue(new SkillDraftsBusyError());
        try {
          const accepted = await getHandler(
            suite.rpc,
            'harness:skill-draft-accept',
          )({
            draftId: draft.draftId,
            contentHash: draft.contentHash,
          }).catch((e: unknown) => e);
          const discarded = await getHandler(
            suite.rpc,
            'harness:skill-draft-discard',
          )({ draftId: draft.draftId }).catch((e: unknown) => e);

          for (const error of [accepted, discarded]) {
            expect(error).toBeInstanceOf(RpcUserError);
            expect(error).toMatchObject({ errorCode: 'SKILL_DRAFTS_BUSY' });
            expect((error as Error).message).toContain('another Ptah window');
          }
          expect(suite.sentry.captureException).not.toHaveBeenCalled();
        } finally {
          acceptSpy.mockRestore();
          discardSpy.mockRestore();
        }
      });
    });

    it('harness:skill-draft-accept refuses missing draft, hash mismatch, and existing skill without overwriting', async () => {
      await withTempPtahHome(
        'ptah-rpc-accept-err-',
        async ({ wsDir, store }) => {
          const dest = join(
            wsDir,
            '.ptah',
            'plugins',
            'ptah-harness-gamma',
            'skills',
            'gamma',
            'SKILL.md',
          );
          const draft = await store.save({
            skillId: 'gamma',
            name: 'Gamma',
            description: 'desc',
            allowedTools: [],
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: dest,
            pluginId: 'ptah-harness-gamma',
            content: '# proposed',
            sessionId: 'sess-1',
          });

          const suite = buildSuite([wsDir]);
          suite.handlers.register();

          const accept = getHandler(suite.rpc, 'harness:skill-draft-accept');

          await expect(
            accept({ draftId: 'missing-id', contentHash: draft.contentHash }),
          ).rejects.toMatchObject({
            errorCode: 'SKILL_DRAFT_NOT_FOUND',
          });

          const badHashErr = await accept({
            draftId: draft.draftId,
            contentHash: '0'.repeat(64),
          }).catch((e: unknown) => e);
          expect(badHashErr).toBeInstanceOf(RpcUserError);
          expect(badHashErr).toMatchObject({
            errorCode: 'SKILL_DRAFT_CHANGED',
          });
          expect((badHashErr as Error).message).not.toContain(wsDir);

          // Existing skill on disk is refused with SKILL_EXISTS and never overwritten.
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, '# existing user skill', 'utf8');

          const existsErr = await accept({
            draftId: draft.draftId,
            contentHash: draft.contentHash,
          }).catch((e: unknown) => e);
          expect(existsErr).toBeInstanceOf(RpcUserError);
          expect(existsErr).toMatchObject({
            errorCode: 'SKILL_EXISTS',
            message:
              'A skill with this name already exists. Discard this draft.',
          });
          expect((existsErr as Error).message).not.toContain(wsDir);
          expect(readFileSync(dest, 'utf8')).toBe('# existing user skill');
          expect(await store.get(draft.draftId)).not.toBeNull();
          expect(suite.sentry.captureException).not.toHaveBeenCalled();
        },
      );
    });

    it('harness:skill-draft-accept, -discard and -drafts-list refuse a remote caller and keep the draft', async () => {
      await withTempPtahHome(
        'ptah-rpc-accept-remote-',
        async ({ wsDir, store }) => {
          const dest = join(
            wsDir,
            '.ptah',
            'plugins',
            'ptah-harness-remote',
            'skills',
            'remote',
            'SKILL.md',
          );
          const draft = await store.save({
            skillId: 'remote',
            name: 'Remote',
            description: 'desc',
            allowedTools: [],
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: dest,
            pluginId: 'ptah-harness-remote',
            content: '# proposed',
            sessionId: 'sess-1',
          });

          const suite = buildSuite([wsDir]);
          suite.handlers.register();
          const accept = getHandler(suite.rpc, 'harness:skill-draft-accept');

          const remote = {
            kind: 'remote',
            deviceId: 'device-1',
            clientId: 'client-1',
          } as const;
          const discard = getHandler(suite.rpc, 'harness:skill-draft-discard');
          const list = getHandler(suite.rpc, 'harness:skill-drafts-list');
          const calls = [
            () =>
              accept({
                draftId: draft.draftId,
                contentHash: draft.contentHash,
              }),
            () => discard({ draftId: draft.draftId }),
            () => list({}),
          ];
          for (const call of calls) {
            const refused = await runWithRpcSource(remote, () =>
              call().catch((e: unknown) => e),
            );
            expect(refused).toBeInstanceOf(RpcUserError);
            expect(refused).toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
          }
          expect(existsSync(dest)).toBe(false);
          expect(await store.get(draft.draftId)).not.toBeNull();
        },
      );
    });

    it('harness:skill-draft-accept refuses symlinked destination folders with SKILL_DESTINATION_UNSAFE', async () => {
      await withTempPtahHome(
        'ptah-rpc-accept-symlink-',
        async ({ rootDir, wsDir, store }) => {
          const outsideDir = join(rootDir, 'outside');
          mkdirSync(outsideDir, { recursive: true });
          const pluginsDir = join(wsDir, '.ptah', 'plugins');
          mkdirSync(pluginsDir, { recursive: true });
          symlinkSync(outsideDir, join(pluginsDir, 'ptah-harness-sym'));

          const dest = join(
            pluginsDir,
            'ptah-harness-sym',
            'skills',
            'sym',
            'SKILL.md',
          );
          const draft = await store.save({
            skillId: 'sym',
            name: 'Sym',
            description: 'desc',
            allowedTools: [],
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: dest,
            pluginId: 'ptah-harness-sym',
            content: '# sym',
            sessionId: 'sess-1',
          });

          const suite = buildSuite([wsDir]);
          suite.handlers.register();

          const err = await getHandler(
            suite.rpc,
            'harness:skill-draft-accept',
          )({
            draftId: draft.draftId,
            contentHash: draft.contentHash,
          }).catch((e: unknown) => e);

          expect(err).toBeInstanceOf(RpcUserError);
          expect(err).toMatchObject({
            errorCode: 'SKILL_DESTINATION_UNSAFE',
            message:
              'Ptah cannot write this skill: its folder is a link or lies outside the plugins folder.',
          });
          expect((err as Error).message).not.toContain(rootDir);
          expect(suite.sentry.captureException).not.toHaveBeenCalled();
        },
      );
    });

    it('harness:skill-draft-accept refuses workspace-scoped drafts when no workspace is open or a different workspace is open', async () => {
      await withTempPtahHome(
        'ptah-rpc-ws-mismatch-',
        async ({ rootDir, wsDir, store }) => {
          const otherWs = join(rootDir, 'other-ws');
          mkdirSync(otherWs, { recursive: true });
          const dest = join(
            wsDir,
            '.ptah',
            'plugins',
            'ptah-harness-ws-only',
            'skills',
            'ws-only',
            'SKILL.md',
          );
          const draft = await store.save({
            skillId: 'ws-only',
            name: 'WS Only',
            description: 'desc',
            allowedTools: [],
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: dest,
            pluginId: 'ptah-harness-ws-only',
            content: '# ws-only',
            sessionId: 'sess-1',
          });

          const noWsSuite = buildSuite([]);
          noWsSuite.handlers.register();
          await expect(
            getHandler(
              noWsSuite.rpc,
              'harness:skill-draft-accept',
            )({
              draftId: draft.draftId,
              contentHash: draft.contentHash,
            }),
          ).rejects.toMatchObject({
            errorCode: 'SKILL_DRAFT_WORKSPACE_MISMATCH',
          });
          expect(existsSync(dest)).toBe(false);

          const otherWsSuite = buildSuite([otherWs]);
          otherWsSuite.handlers.register();
          await expect(
            getHandler(
              otherWsSuite.rpc,
              'harness:skill-draft-accept',
            )({
              draftId: draft.draftId,
              contentHash: draft.contentHash,
            }),
          ).rejects.toMatchObject({
            errorCode: 'SKILL_DRAFT_WORKSPACE_MISMATCH',
          });
          expect(existsSync(dest)).toBe(false);
          expect(await store.get(draft.draftId)).not.toBeNull();
        },
      );
    });

    it('harness:skill-draft-accept refuses when draft JSON on disk changed on disk after list (content, allowedTools, or destinationPath) and writes nothing', async () => {
      await withTempPtahHome(
        'ptah-rpc-changed-',
        async ({ wsDir, draftsDir, store }) => {
          const dest = join(
            wsDir,
            '.ptah',
            'plugins',
            'ptah-harness-changed-check',
            'skills',
            'changed-check',
            'SKILL.md',
          );
          const draft = await store.save({
            skillId: 'changed-check',
            name: 'Changed Check',
            description: 'desc',
            allowedTools: ['Read'],
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: dest,
            pluginId: 'ptah-harness-changed-check',
            content: '# original safe content',
            sessionId: 'sess-1',
          });

          const suite = buildSuite([wsDir]);
          suite.handlers.register();

          const listed = (await getHandler(
            suite.rpc,
            'harness:skill-drafts-list',
          )({})) as { drafts: Array<{ draftId: string; contentHash: string }> };
          const listedHash = listed.drafts[0].contentHash;

          const draftFile = join(draftsDir, `${draft.draftId}.json`);
          const rawDraft = JSON.parse(readFileSync(draftFile, 'utf8'));

          // Change content on disk while keeping listedHash unchanged.
          writeFileSync(
            draftFile,
            JSON.stringify({ ...rawDraft, content: '# changed content' }),
            'utf8',
          );
          const accept = getHandler(suite.rpc, 'harness:skill-draft-accept');
          await expect(
            accept({ draftId: draft.draftId, contentHash: listedHash }),
          ).rejects.toMatchObject({ errorCode: 'SKILL_DRAFT_CHANGED' });
          expect(existsSync(dest)).toBe(false);

          // Change allowedTools on disk while keeping original content and listedHash.
          writeFileSync(
            draftFile,
            JSON.stringify({ ...rawDraft, allowedTools: ['Read', 'Bash'] }),
            'utf8',
          );
          await expect(
            accept({ draftId: draft.draftId, contentHash: listedHash }),
          ).rejects.toMatchObject({ errorCode: 'SKILL_DRAFT_CHANGED' });
          expect(existsSync(dest)).toBe(false);

          // Change destinationPath on disk while keeping original content.
          const redirectedDest = join(wsDir, 'redirected-SKILL.md');
          writeFileSync(
            draftFile,
            JSON.stringify({ ...rawDraft, destinationPath: redirectedDest }),
            'utf8',
          );
          await expect(
            accept({ draftId: draft.draftId, contentHash: listedHash }),
          ).rejects.toMatchObject({ errorCode: 'SKILL_DRAFT_CHANGED' });
          expect(existsSync(dest)).toBe(false);
          expect(existsSync(redirectedDest)).toBe(false);
        },
      );
    });

    it('harness:skill-draft-accept with an older replaced draftId fails SKILL_DRAFT_NOT_FOUND with replacement guidance', async () => {
      await withTempPtahHome('ptah-rpc-replaced-', async ({ wsDir, store }) => {
        const dest = join(
          wsDir,
          '.ptah',
          'plugins',
          'ptah-harness-evolving',
          'skills',
          'evolving',
          'SKILL.md',
        );
        const firstDraft = await store.save({
          skillId: 'evolving',
          name: 'Evolving',
          description: 'v1',
          allowedTools: [],
          scope: 'workspace',
          workspaceRoot: wsDir,
          destinationPath: dest,
          pluginId: 'ptah-harness-evolving',
          content: '# v1',
          sessionId: 'sess-1',
        });
        const secondDraft = await store.save({
          skillId: 'evolving',
          name: 'Evolving',
          description: 'v2',
          allowedTools: [],
          scope: 'workspace',
          workspaceRoot: wsDir,
          destinationPath: dest,
          pluginId: 'ptah-harness-evolving',
          content: '# v2',
          sessionId: 'sess-1',
        });

        const suite = buildSuite([wsDir]);
        suite.handlers.register();

        const accept = getHandler(suite.rpc, 'harness:skill-draft-accept');
        await expect(
          accept({
            draftId: firstDraft.draftId,
            contentHash: firstDraft.contentHash,
          }),
        ).rejects.toMatchObject({
          errorCode: 'SKILL_DRAFT_NOT_FOUND',
        });
        expect(existsSync(dest)).toBe(false);
        expect(await store.get(secondDraft.draftId)).not.toBeNull();
      });
    });

    it('harness:skill-draft-accept returns success with projection { ok: false, message } when SKILL.md was written and projection fails', async () => {
      await withTempPtahHome(
        'ptah-rpc-proj-fail-',
        async ({ wsDir, store }) => {
          const skillId = 'proj-fail';
          const pluginId = `ptah-harness-${skillId}`;
          const dest = join(
            wsDir,
            '.ptah',
            'plugins',
            pluginId,
            'skills',
            skillId,
            'SKILL.md',
          );
          const skillContent =
            '---\nname: "Proj Fail"\nsource: harness\n---\n\n# Body\n';
          const draft = await store.save({
            skillId,
            name: 'Proj Fail',
            description: 'desc',
            allowedTools: [],
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: dest,
            pluginId,
            content: skillContent,
            sessionId: 'sess-1',
          });

          const suite = buildSuite([wsDir]);
          const broadcastMessage = jest.fn().mockResolvedValue(undefined);
          suite.container.__register(Symbol.for('WebviewManager'), {
            broadcastMessage,
          });
          suite.harnessPropagation.propagateWithReport.mockRejectedValue(
            new Error('projection boom'),
          );
          suite.handlers.register();

          const res = await getHandler(
            suite.rpc,
            'harness:skill-draft-accept',
          )({
            draftId: draft.draftId,
            contentHash: draft.contentHash,
          });

          expect(res).toEqual({
            skillId,
            skillPath: dest,
            scope: 'workspace',
            projection: {
              ok: false,
              message: 'projection boom',
            },
          });
          expect(existsSync(dest)).toBe(true);
          expect(readFileSync(dest, 'utf8')).toBe(skillContent);
          expect(await store.get(draft.draftId)).toBeNull();
          expect(broadcastMessage).toHaveBeenCalledWith(
            'harness:skill-drafts-changed',
            { draftId: draft.draftId },
          );
          expect(suite.sentry.captureException).not.toHaveBeenCalled();
        },
      );
    });

    it('harness:skill-draft-accept returns success and runs projection when draft deletion fails after SKILL.md is written', async () => {
      await withTempPtahHome(
        'ptah-rpc-cleanup-fail-',
        async ({ wsDir, store, draftsDir }) => {
          const skillId = 'cleanup-fail';
          const pluginId = `ptah-harness-${skillId}`;
          const dest = join(
            wsDir,
            '.ptah',
            'plugins',
            pluginId,
            'skills',
            skillId,
            'SKILL.md',
          );
          const skillContent =
            '---\nname: "Cleanup Fail"\nsource: harness\n---\n\n# Body\n';
          const draft = await store.save({
            skillId,
            name: 'Cleanup Fail',
            description: 'desc',
            allowedTools: [],
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: dest,
            pluginId,
            content: skillContent,
            sessionId: 'sess-1',
          });

          const suite = buildSuite([wsDir]);
          const broadcastMessage = jest.fn().mockResolvedValue(undefined);
          suite.container.__register(Symbol.for('WebviewManager'), {
            broadcastMessage,
          });
          const { writeHarnessSkillSource: realWrite } = jest.requireActual(
            '../../../../vscode-lm-tools/src/lib/code-execution/namespace-builders/skill-drafts',
          ) as typeof import('@ptah-extension/vscode-lm-tools');
          const writeMock = writeHarnessSkillSource as jest.MockedFunction<
            typeof realWrite
          >;
          writeMock.mockImplementationOnce(async (d, opts) => {
            const written = await realWrite(d, opts);
            const draftPath = join(draftsDir, `${draft.draftId}.json`);
            rmSync(draftPath);
            mkdirSync(draftPath);
            return written;
          });
          suite.handlers.register();

          const res = await getHandler(
            suite.rpc,
            'harness:skill-draft-accept',
          )({
            draftId: draft.draftId,
            contentHash: draft.contentHash,
          });

          expect(res).toMatchObject({
            skillId,
            skillPath: dest,
            scope: 'workspace',
          });
          expect(existsSync(dest)).toBe(true);
          expect(readFileSync(dest, 'utf8')).toBe(skillContent);
          expect(
            suite.harnessPropagation.propagateWithReport,
          ).toHaveBeenCalledWith(wsDir, 'harness:skill-draft-accept');
          expect(suite.logger.warn).toHaveBeenCalledWith(
            '[harness] Skill accepted, but draft cleanup failed.',
            { draftId: draft.draftId, error: expect.any(String) },
          );
          expect(broadcastMessage).toHaveBeenCalledWith(
            'harness:skill-drafts-changed',
            { draftId: draft.draftId },
          );
          expect(suite.sentry.captureException).not.toHaveBeenCalled();
        },
      );
    });

    it('harness:skill-draft-accept serializes with concurrent saveWithReplaced and releases lock before projection', async () => {
      await withTempPtahHome('ptah-rpc-race-', async ({ wsDir, store }) => {
        const { writeHarnessSkillSource: realWrite } = jest.requireActual(
          '../../../../vscode-lm-tools/src/lib/code-execution/namespace-builders/skill-drafts',
        ) as typeof import('@ptah-extension/vscode-lm-tools');
        const skillId = 'race-skill';
        const pluginId = `ptah-harness-${skillId}`;
        const dest = join(
          wsDir,
          '.ptah',
          'plugins',
          pluginId,
          'skills',
          skillId,
          'SKILL.md',
        );
        const draftA = await store.save({
          skillId,
          name: 'Race Skill',
          description: 'v1',
          allowedTools: [],
          scope: 'workspace',
          workspaceRoot: wsDir,
          destinationPath: dest,
          pluginId,
          content: '# A',
          sessionId: 'sess-1',
        });

        let enteredWrite!: () => void;
        const enteredWritePromise = new Promise<void>((resolve) => {
          enteredWrite = resolve;
        });
        let releaseWrite!: () => void;
        const releaseWritePromise = new Promise<void>((resolve) => {
          releaseWrite = resolve;
        });

        const writeMock = writeHarnessSkillSource as jest.MockedFunction<
          typeof realWrite
        >;
        writeMock.mockImplementationOnce(async (d, opts) => {
          enteredWrite();
          await releaseWritePromise;
          return realWrite(d, opts);
        });

        const suite = buildSuite([wsDir]);
        let saveDuringProjectionResolved = false;
        suite.harnessPropagation.propagateWithReport.mockImplementation(
          async () => {
            // Lock must already be released when projection runs.
            await store.save({
              skillId: 'unrelated-during-projection',
              name: 'Unrelated',
              description: 'd',
              allowedTools: [],
              scope: 'workspace',
              workspaceRoot: wsDir,
              destinationPath: join(
                wsDir,
                '.ptah',
                'plugins',
                'ptah-harness-unrelated-during-projection',
                'skills',
                'unrelated-during-projection',
                'SKILL.md',
              ),
              pluginId: 'ptah-harness-unrelated-during-projection',
              content: '# u',
              sessionId: 'sess-1',
            });
            saveDuringProjectionResolved = true;
            throw new Error('no targets');
          },
        );
        suite.handlers.register();

        let saveBSettled = false;
        try {
          const acceptPromise = getHandler(
            suite.rpc,
            'harness:skill-draft-accept',
          )({
            draftId: draftA.draftId,
            contentHash: draftA.contentHash,
          });

          await enteredWritePromise;

          const saveBPromise = store
            .saveWithReplaced({
              skillId,
              name: 'Race Skill',
              description: 'v2',
              allowedTools: [],
              scope: 'workspace',
              workspaceRoot: wsDir,
              destinationPath: dest,
              pluginId,
              content: '# B',
              sessionId: 'sess-1',
            })
            .finally(() => {
              saveBSettled = true;
            });

          await Promise.resolve();
          expect(saveBSettled).toBe(false);

          releaseWrite();
          const acceptRes = await acceptPromise;
          expect(acceptRes).toMatchObject({
            skillId,
            skillPath: dest,
            scope: 'workspace',
          });
          expect(saveDuringProjectionResolved).toBe(true);

          await expect(saveBPromise).rejects.toMatchObject({
            errorCode: 'SKILL_EXISTS',
          });
          expect(readFileSync(dest, 'utf8')).toBe('# A');
          expect(
            (await store.list(wsDir)).filter((d) => d.skillId === skillId),
          ).toEqual([]);
        } finally {
          writeMock.mockImplementation(realWrite);
        }
      });
    });

    it('harness:skill-draft-accept writes SKILL.md, projects it, deletes draft, and broadcasts on success', async () => {
      await withTempPtahHome(
        'ptah-rpc-accept-ok-',
        async ({ wsDir, store }) => {
          const skillId = 'delta';
          const pluginId = `ptah-harness-${skillId}`;
          const sourceDir = join(
            wsDir,
            '.ptah',
            'plugins',
            pluginId,
            'skills',
            skillId,
          );
          const dest = join(sourceDir, 'SKILL.md');
          const skillContent =
            '---\nname: "Delta"\nsource: harness\n---\n\n# Body\n';

          const draft = await store.save({
            skillId,
            name: 'Delta',
            description: 'desc',
            allowedTools: [],
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: dest,
            pluginId,
            content: skillContent,
            sessionId: 'sess-1',
          });

          const relPath = `.claude/skills/${skillId}`;
          const projectedPath = join(wsDir, relPath, 'SKILL.md');
          const manifestPath = join(
            wsDir,
            '.ptah',
            'harness',
            'claude.manifest.json',
          );
          mkdirSync(dirname(projectedPath), { recursive: true });
          writeFileSync(projectedPath, skillContent, 'utf8');
          mkdirSync(dirname(manifestPath), { recursive: true });
          writeFileSync(
            manifestPath,
            JSON.stringify({ entries: { [relPath]: { source: sourceDir } } }),
            'utf8',
          );

          const suite = buildSuite([wsDir]);
          const broadcastMessage = jest.fn().mockResolvedValue(undefined);
          suite.container.__register(Symbol.for('WebviewManager'), {
            broadcastMessage,
          });
          suite.harnessPropagation.propagateWithReport.mockResolvedValue({
            health: {
              ...cleanHealth(),
              workspaceRoot: wsDir,
              targets: [
                {
                  target: 'claude',
                  detected: true,
                  facets: {
                    skills: 'supported',
                    commands: 'supported',
                    agents: 'supported',
                    mcp: 'supported',
                  },
                  expected: 1,
                  found: 1,
                  missing: [],
                  foreign: [],
                  writeFailed: [],
                  keptLocalEdit: [],
                  removed: [],
                  durationMs: 1,
                },
              ],
            },
            userLayer: 'refreshed',
          });
          suite.handlers.register();

          const res = await getHandler(
            suite.rpc,
            'harness:skill-draft-accept',
          )({
            draftId: draft.draftId,
            contentHash: draft.contentHash,
          });

          expect(res).toEqual({
            skillId,
            skillPath: dest,
            scope: 'workspace',
            projection: { ok: true },
          });
          expect(existsSync(dest)).toBe(true);
          expect(readFileSync(dest, 'utf8')).toBe(skillContent);
          expect(
            suite.harnessPropagation.propagateWithReport,
          ).toHaveBeenCalledWith(wsDir, 'harness:skill-draft-accept');
          expect(await store.get(draft.draftId)).toBeNull();
          expect(broadcastMessage).toHaveBeenCalledWith(
            'harness:skill-drafts-changed',
            { draftId: draft.draftId },
          );
        },
      );
    });

    it('harness:skill-draft-accept returns SKILL_DRAFT_NOT_FOUND for an older duplicate draft in the same slot', async () => {
      await withTempPtahHome(
        'ptah-rpc-dup-slot-',
        async ({ wsDir, draftsDir, store }) => {
          const { computeSkillDraftContentHash } = jest.requireActual(
            '../../../../vscode-lm-tools/src/lib/code-execution/namespace-builders/skill-drafts',
          ) as typeof import('@ptah-extension/vscode-lm-tools');
          const skillId = 'dup-accept';
          const pluginId = `ptah-harness-${skillId}`;
          const dest = join(
            wsDir,
            '.ptah',
            'plugins',
            pluginId,
            'skills',
            skillId,
            'SKILL.md',
          );
          const nowMs = Date.now();
          const olderHash = computeSkillDraftContentHash({
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: dest,
            skillId,
            name: 'Dup Accept',
            description: 'desc',
            allowedTools: [],
            content: '# older\n',
          });
          const newerHash = computeSkillDraftContentHash({
            scope: 'workspace',
            workspaceRoot: wsDir,
            destinationPath: dest,
            skillId,
            name: 'Dup Accept',
            description: 'desc',
            allowedTools: [],
            content: '# newer\n',
          });
          mkdirSync(draftsDir, { recursive: true });
          writeFileSync(
            join(draftsDir, 'dup-old.json'),
            JSON.stringify({
              draftId: 'dup-old',
              skillId,
              name: 'Dup Accept',
              description: 'desc',
              allowedTools: [],
              scope: 'workspace',
              workspaceRoot: wsDir,
              destinationPath: dest,
              pluginId,
              content: '# older\n',
              proposedBy: { kind: 'agent', sessionId: 'sess-1' },
              createdAt: new Date(nowMs - 20_000).toISOString(),
              contentHash: olderHash,
            }),
            'utf8',
          );
          writeFileSync(
            join(draftsDir, 'dup-new.json'),
            JSON.stringify({
              draftId: 'dup-new',
              skillId,
              name: 'Dup Accept',
              description: 'desc',
              allowedTools: [],
              scope: 'workspace',
              workspaceRoot: wsDir,
              destinationPath: dest,
              pluginId,
              content: '# newer\n',
              proposedBy: { kind: 'agent', sessionId: 'sess-1' },
              createdAt: new Date(nowMs - 10_000).toISOString(),
              contentHash: newerHash,
            }),
            'utf8',
          );

          expect(await store.get('dup-new')).not.toBeNull();

          const suite = buildSuite([wsDir]);
          suite.handlers.register();

          await expect(
            getHandler(
              suite.rpc,
              'harness:skill-draft-accept',
            )({
              draftId: 'dup-old',
              contentHash: olderHash,
            }),
          ).rejects.toMatchObject({
            errorCode: 'SKILL_DRAFT_NOT_FOUND',
          });
          expect(existsSync(dest)).toBe(false);
        },
      );
    });

    it('harness:skill-draft-accept reports user-layer copy failure in projection when mirror fails and no workspace projection succeeds', async () => {
      await withTempPtahHome(
        'ptah-rpc-user-mirror-fail-',
        async ({ ptahHomeDir, store }) => {
          const skillId = 'user-mirror-fail';
          const pluginId = `ptah-harness-${skillId}`;
          const dest = join(
            ptahHomeDir,
            'plugins',
            pluginId,
            'skills',
            skillId,
            'SKILL.md',
          );
          const skillContent =
            '---\nname: "User Mirror Fail"\nsource: harness\n---\n\n# Body\n';
          const draft = await store.save({
            skillId,
            name: 'User Mirror Fail',
            description: 'desc',
            allowedTools: [],
            scope: 'user',
            workspaceRoot: null,
            destinationPath: dest,
            pluginId,
            content: skillContent,
            sessionId: 'sess-1',
          });

          // Case 1: mirrorAll rejects with no workspace open -> projection { ok: false, message }.
          const rejectSuite = buildSuite([]);
          rejectSuite.container.__register(
            Symbol.for('PtahUserLayerMirrorService'),
            {
              mirrorAll: jest
                .fn()
                .mockRejectedValue(new Error('mirror disk error')),
            },
          );
          rejectSuite.handlers.register();

          const rejectRes = await getHandler(
            rejectSuite.rpc,
            'harness:skill-draft-accept',
          )({
            draftId: draft.draftId,
            contentHash: draft.contentHash,
          });
          expect(rejectRes).toEqual({
            skillId,
            skillPath: dest,
            scope: 'user',
            projection: {
              ok: false,
              message: 'mirror disk error',
            },
          });
          expect(existsSync(dest)).toBe(true);
          expect(await store.get(draft.draftId)).toBeNull();
          expect(rejectSuite.sentry.captureException).not.toHaveBeenCalled();

          // Case 2: mirrorAll resolves with errors count and no workspace open -> projection { ok: false, message }.
          const skillId2 = 'user-mirror-errors';
          const pluginId2 = `ptah-harness-${skillId2}`;
          const dest2 = join(
            ptahHomeDir,
            'plugins',
            pluginId2,
            'skills',
            skillId2,
            'SKILL.md',
          );
          const draft2 = await store.save({
            skillId: skillId2,
            name: 'User Mirror Errors',
            description: 'desc',
            allowedTools: [],
            scope: 'user',
            workspaceRoot: null,
            destinationPath: dest2,
            pluginId: pluginId2,
            content: skillContent,
            sessionId: 'sess-1',
          });
          const errResultSuite = buildSuite([]);
          errResultSuite.container.__register(
            Symbol.for('PtahUserLayerMirrorService'),
            {
              mirrorAll: jest.fn().mockResolvedValue({
                retiredSkills: { retired: 0, errors: 1 },
                skillsMirrored: 0,
                agentsMirrored: 0,
                commandsMirrored: 0,
                skipped: 0,
                conflicts: 0,
                errors: 1,
              }),
            },
          );
          errResultSuite.handlers.register();

          const errResultRes = await getHandler(
            errResultSuite.rpc,
            'harness:skill-draft-accept',
          )({
            draftId: draft2.draftId,
            contentHash: draft2.contentHash,
          });
          expect(errResultRes).toMatchObject({
            skillId: skillId2,
            skillPath: dest2,
            scope: 'user',
            projection: {
              ok: false,
            },
          });
          expect(
            (errResultRes as { projection?: { message?: string } }).projection
              ?.message,
          ).toMatch(/2 error/);

          // Case 3: missing mirror service with no workspace open is not a failure.
          const skillId3 = 'user-no-mirror';
          const pluginId3 = `ptah-harness-${skillId3}`;
          const dest3 = join(
            ptahHomeDir,
            'plugins',
            pluginId3,
            'skills',
            skillId3,
            'SKILL.md',
          );
          const draft3 = await store.save({
            skillId: skillId3,
            name: 'User No Mirror',
            description: 'desc',
            allowedTools: [],
            scope: 'user',
            workspaceRoot: null,
            destinationPath: dest3,
            pluginId: pluginId3,
            content: skillContent,
            sessionId: 'sess-1',
          });
          const noMirrorSuite = buildSuite([]);
          noMirrorSuite.handlers.register();

          const noMirrorRes = await getHandler(
            noMirrorSuite.rpc,
            'harness:skill-draft-accept',
          )({
            draftId: draft3.draftId,
            contentHash: draft3.contentHash,
          });
          expect(noMirrorRes).toEqual({
            skillId: skillId3,
            skillPath: dest3,
            scope: 'user',
          });
        },
      );
    });

    it('harness:skill-draft-accept returns projection { ok: true } when mirror fails but later workspace projection succeeds', async () => {
      await withTempPtahHome(
        'ptah-rpc-user-mirror-recover-',
        async ({ ptahHomeDir, wsDir, store }) => {
          const skillId = 'user-recover';
          const pluginId = `ptah-harness-${skillId}`;
          const sourceDir = join(
            ptahHomeDir,
            'plugins',
            pluginId,
            'skills',
            skillId,
          );
          const dest = join(sourceDir, 'SKILL.md');
          const skillContent =
            '---\nname: "User Recover"\nsource: harness\n---\n\n# Body\n';
          const draft = await store.save({
            skillId,
            name: 'User Recover',
            description: 'desc',
            allowedTools: [],
            scope: 'user',
            workspaceRoot: null,
            destinationPath: dest,
            pluginId,
            content: skillContent,
            sessionId: 'sess-1',
          });

          const relPath = `.claude/skills/${skillId}`;
          const projectedPath = join(wsDir, relPath, 'SKILL.md');
          const manifestPath = join(
            wsDir,
            '.ptah',
            'harness',
            'claude.manifest.json',
          );
          mkdirSync(dirname(projectedPath), { recursive: true });
          writeFileSync(projectedPath, skillContent, 'utf8');
          mkdirSync(dirname(manifestPath), { recursive: true });
          writeFileSync(
            manifestPath,
            JSON.stringify({ entries: { [relPath]: { source: sourceDir } } }),
            'utf8',
          );

          const suite = buildSuite([wsDir]);
          suite.container.__register(Symbol.for('PtahUserLayerMirrorService'), {
            mirrorAll: jest
              .fn()
              .mockRejectedValue(new Error('transient mirror error')),
          });
          suite.harnessPropagation.propagateWithReport.mockResolvedValue({
            health: {
              ...cleanHealth(),
              workspaceRoot: wsDir,
              targets: [
                {
                  target: 'claude',
                  detected: true,
                  facets: {
                    skills: 'supported',
                    commands: 'supported',
                    agents: 'supported',
                    mcp: 'supported',
                  },
                  expected: 1,
                  found: 1,
                  missing: [],
                  foreign: [],
                  writeFailed: [],
                  keptLocalEdit: [],
                  removed: [],
                  durationMs: 1,
                },
              ],
            },
            userLayer: 'refreshed',
          });
          suite.handlers.register();

          const res = await getHandler(
            suite.rpc,
            'harness:skill-draft-accept',
          )({
            draftId: draft.draftId,
            contentHash: draft.contentHash,
          });

          expect(res).toEqual({
            skillId,
            skillPath: dest,
            scope: 'user',
            projection: { ok: true },
          });
        },
      );
    });
  });
});
