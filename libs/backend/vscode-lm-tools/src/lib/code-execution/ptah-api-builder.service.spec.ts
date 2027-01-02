/**
 * TASK_2026_200 Batch 5, task 5.1 — structural guard for criterion 6.
 *
 * Criterion 6: `PtahAPIBuilder.build()` passes a session-aware provider to
 * every namespace dependency bag, so a future namespace cannot be added
 * without one.
 *
 * The Batch 3 review rejected the naive version of this test: asserting
 * "every bag holds the session-aware instance" (identity) flags `webSearch`
 * as a false positive, because `WebSearchService` legitimately holds the RAW
 * provider — it only ever reads `getConfiguration()`, never
 * `getWorkspaceRoot()`. The `memory` namespace is the other documented raw
 * look-alike, but it is NOT actually an exception: it resolves its root via
 * the `getWorkspaceRoot()` closure, which itself calls the private
 * `resolveSessionWorkspaceRoot()` — session-aware by a different channel.
 *
 * So this test asserts on root RESOLUTION, not provider identity: for every
 * dependency bag `build()` constructs, if that bag exposes a capability that
 * can produce a workspace root (`workspaceProvider.getWorkspaceRoot()`, a
 * `getWorkspaceRoot()` callback, or a `workspaceRoot` getter), invoking that
 * capability must yield the CALLING SESSION'S root, never the raw
 * process-global provider's root.
 *
 * Generic by construction, but with one environmental concession. The ideal
 * mechanism would be `jest.requireActual('./namespace-builders')` plus
 * `Object.keys()` — genuinely dynamic, no name list anywhere. That was tried
 * first and does not work in THIS lib's jest environment: the real barrel
 * transitively loads `ast-namespace.builder.ts` → the real
 * `@ptah-extension/workspace-intelligence` barrel → `tree-sitter-parser.service.ts`
 * → `wasm-bundle-dir.ts`, which uses `import.meta.url` for WASM asset
 * resolution — a syntax ts-jest's CommonJS transform in this project cannot
 * parse (confirmed by running it: `SyntaxError: Cannot use 'import.meta'
 * outside a module`, independent of and in addition to the more familiar
 * `vscode` ambient-module wall). No existing spec in this lib imports that
 * barrel for exactly this reason.
 *
 * So the export-NAME list below is read from the barrel's SOURCE TEXT via
 * `fs.readFileSync` + a regex over its `export { ... } from '...'` blocks —
 * not from the loaded module, and not hand-maintained. A 22nd namespace
 * builder added to `namespace-builders/index.ts` is picked up the next time
 * this spec runs with no edit here; only a builder that is exported under a
 * default export or a bare `export function` at the barrel's own top level
 * (neither pattern used anywhere in this barrel today) would be missed. This
 * is the acknowledged concession the task brief invites documenting rather
 * than silently enumerating: true dynamic discovery is blocked by the WASM
 * loader's `import.meta.url`, not by anything in `PtahAPIBuilder` itself. The
 * minimal production-side seam that would remove even this concession is
 * moving `EXTENSION_LANGUAGE_MAP` off the `workspace-intelligence` barrel's
 * eager import graph (e.g. a `/constants` subpath), so `ast-namespace.builder.ts`
 * no longer drags in the tree-sitter/WASM chain just to read a lookup table —
 * out of scope for a spec-only batch.
 *
 * `harness` is excluded from the per-bag assertion below: it requires
 * `SDK_PLUGIN_LOADER` (optional; left undefined here so real
 * `cli-agent-runtime` collaborators are never constructed), and
 * `buildNamespaceSafe` proxies its failure away rather than calling
 * `buildHarnessNamespace` at all. Its `getWorkspaceRoot()` capability is the
 * identical convention this test already verifies for
 * agent/git/memory/corpus/code/tasks and is exercised directly in
 * `harness-namespace.builder.spec.ts`.
 */

import 'reflect-metadata';
import type {
  LiveChatSession,
  LiveChatSessionResolver,
} from '@ptah-extension/platform-core';
import * as fs from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import * as os from 'os';

/**
 * Extract the runtime (non-`type`) identifiers `namespace-builders/index.ts`
 * re-exports, by reading its SOURCE TEXT rather than loading it — see the
 * file header for why loading it is not viable in this lib's jest env.
 */
function readNamespaceBuilderExportNames(): string[] {
  const source = fs.readFileSync(
    path.join(__dirname, 'namespace-builders', 'index.ts'),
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

jest.mock('./namespace-builders', () => {
  const mocked: Record<string, jest.Mock> = {};
  for (const name of NAMESPACE_BUILDER_EXPORT_NAMES) {
    mocked[name] = jest.fn(() => ({}));
  }
  return mocked;
});

// A pass-through spy: the real route namespace still builds, and the child
// session eligibility check it receives can be called directly.
jest.mock('./namespace-builders/route-namespace.builder', () => {
  const actual = jest.requireActual<
    typeof import('./namespace-builders/route-namespace.builder')
  >('./namespace-builders/route-namespace.builder');
  return {
    ...actual,
    buildRouteNamespace: jest.fn(actual.buildRouteNamespace),
  };
});

jest.mock('./namespace-builders/cron-namespace.builder', () => {
  const actual = jest.requireActual<
    typeof import('./namespace-builders/cron-namespace.builder')
  >('./namespace-builders/cron-namespace.builder');
  return { ...actual, buildCronNamespace: jest.fn(actual.buildCronNamespace) };
});

jest.mock('./services/web-search.service', () => ({
  WebSearchService: jest.fn().mockImplementation((deps: unknown) => ({
    __deps: deps,
  })),
}));

/**
 * `@ptah-extension/vscode-core`'s `error-handler.ts` unconditionally
 * `import * as vscode from 'vscode'` — a package with no runtime
 * implementation outside the extension host — so importing
 * `ptah-api-builder.service.ts` for real (it imports `TOKENS`/`Logger`/
 * `FileSystemManager` from this package as VALUES, needed by tsyringe's
 * `emitDecoratorMetadata`) explodes the same way `di/register.spec.ts` and
 * `mcp-http/http-mcp-server.service.spec.ts` already had to work around. A
 * `Proxy` stands in for `TOKENS` so every `TOKENS.X` access used by ANY
 * `@inject()` decorator below resolves to a stable Symbol without this file
 * enumerating token names.
 */
jest.mock('@ptah-extension/vscode-core', () => ({
  TOKENS: new Proxy(
    {},
    { get: (_target, prop) => Symbol.for(`vscode-core:${String(prop)}`) },
  ),
  Logger: class LoggerStub {},
  FileSystemManager: class FileSystemManagerStub {},
  // Used only by the REAL git namespace the worktree-capture suite below
  // loads with `jest.requireActual`: git itself never runs.
  execGit: jest.fn(),
  assertSafeRef: jest.fn(),
  addManagedWorktree: jest.fn(),
  resolveWorktreePath: (_root: string, _branch: string, requested?: string) =>
    requested ?? 'D:\\worktrees\\default',
  WORKTREE_GIT_TIMEOUT_MS: 300_000,
}));

/**
 * `@ptah-extension/workspace-intelligence`'s barrel transitively loads
 * `tree-sitter-parser.service.ts` → `wasm-bundle-dir.ts`, which uses
 * `import.meta.url` for WASM asset resolution — syntax this lib's ts-jest
 * CommonJS transform cannot parse. `ptah-api-builder.service.ts` imports 13
 * service classes from this barrel purely for `@injectable()` constructor
 * parameter metadata (never invoked directly in `build()`) plus the real
 * `CODE_SYMBOL_INDEXER` Symbol used as a decorator token — stub classes and a
 * Proxy-backed Symbol source cover both without loading the real barrel.
 */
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
  // The route namespace builder loads the MCP tool descriptions, which read
  // the language registry at module load.
  supportedLanguagesFor: (): readonly string[] => [],
}));

/**
 * `@ptah-extension/task-specs` depends on `persistence-sqlite` →
 * `better-sqlite3` (native binary) — `ptah-api-builder.service.ts` only needs
 * `TASK_SPECS_TOKENS`'s two Symbol values as optional-injection tokens.
 */
jest.mock('@ptah-extension/task-specs', () => ({
  TASK_SPECS_TOKENS: new Proxy(
    {},
    { get: (_target, prop) => Symbol.for(`task-specs:${String(prop)}`) },
  ),
}));

/**
 * `@ptah-extension/cli-agent-runtime`'s barrel transitively loads
 * `auth-providers` → `vscode-copilot-auth.service.ts` → the same real
 * `vscode` ambient import. `pluginLoader` is left `undefined` in every test
 * below, so `harness`'s closure that would actually `new McpRegistryProvider`
 * etc. never runs (`buildNamespaceSafe` throws first) — only the
 * `@injectable()` constructor-metadata reference needs these names to exist.
 */
jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  AgentProcessManager: class AgentProcessManagerStub {},
  CliDetectionService: class CliDetectionServiceStub {},
  McpRegistryProvider: class McpRegistryProviderStub {},
  McpInstallService: class McpInstallServiceStub {},
  SkillsShApiClient: class SkillsShApiClientStub {},
  // The resolver rules are covered by parent-lane-permission.spec.ts.
  parentLanePermission: jest.fn(
    (
      callerId: string,
      _lifecycle: unknown,
      codex: NativePermissionReader | undefined,
    ) => codex?.getPermissionLevel(callerId),
  ),
  // A VALUE, not a type: the constructor's `@inject` decorator dereferences
  // `CLI_AGENT_RUNTIME_TOKENS.AGENT_REPORT_ROUTER` at class-definition time,
  // so the mocked barrel has to carry it (TASK_2026_402).
  CLI_AGENT_RUNTIME_TOKENS: {
    AGENT_REPORT_ROUTER: Symbol.for('AgentReportRouter'),
    AGENT_ROLE_RESOLVER: Symbol.for('AgentRoleResolver'),
    SESSION_SPAWNER: Symbol.for('SessionSpawner'),
  },
}));

import * as namespaceBuilders from './namespace-builders';
import { buildCodeNamespace } from './namespace-builders/code-namespace.builder';
import { buildCorpusNamespace } from './namespace-builders/corpus-namespace.builder';
import { buildMemoryNamespace } from './namespace-builders/memory-namespace.builder';
import { buildCronNamespace } from './namespace-builders/cron-namespace.builder';
import { HELP_DOCS } from './namespace-builders/system-namespace.builders';
import { buildRouteNamespace } from './namespace-builders/route-namespace.builder';
import {
  LANE_ROUTING_TOKENS,
  UserLanePinRegistry,
  userLaneInventory,
} from '@ptah-extension/lane-routing';
import {
  PLATFORM_TOKENS,
  normalizeWorkspaceRoot,
} from '@ptah-extension/platform-core';
import { WebSearchService } from './services/web-search.service';
import {
  DESKTOP_CAPABILITIES_TOKEN,
  PtahAPIBuilder,
} from './ptah-api-builder.service';
import { buildDesktopNamespace } from './namespace-builders';
import { describeApi, executeCode } from './mcp-core/code-execution.engine';
import { runWithMcpRequestContext } from './mcp-core/mcp-request-context';
import {
  resolveContainedReadPath,
  type WorkspaceReadGuardProvider,
} from './namespace-builders/workspace-read-guard';
import type { DiagnosticsCacheInvalidator } from '../diagnostics/diagnostics-cache-invalidator.service';
import type { SurfaceStateService } from '../surface';
import type {
  Logger,
  FileSystemManager,
  WebviewManager,
} from '@ptah-extension/vscode-core';
import type {
  IWorkspaceProvider,
  IFileSystemProvider,
  IDiagnosticsProvider,
  ISecretStorage,
  ISessionOrganizationRecorder,
} from '@ptah-extension/platform-core';
import type { IMemoryUsageRecorder } from '@ptah-extension/memory-contracts';
import type {
  WorkspaceAnalyzerService,
  ContextOrchestrationService,
  ContextSizeOptimizerService,
  MonorepoDetectorService,
  DependencyAnalyzerService,
  FileRelevanceScorerService,
  TokenCounterService,
  WorkspaceIndexerService,
  ProjectDetectorService,
  ContextEnrichmentService,
  DependencyGraphService,
  TreeSitterParserService,
  AstAnalysisService,
} from '@ptah-extension/workspace-intelligence';
import {
  parentLanePermission as resolveParentLanePermission,
  type AgentProcessManager,
  type AgentRoleResolver,
  type CliDetectionService,
} from '@ptah-extension/cli-agent-runtime';
import type { AgentNamespaceDependencies } from './namespace-builders/agent-namespace.builder';

const PLATFORM_ROOT = 'D:\\platform-root';
const SESSION_ROOT = 'D:\\session-root';
const DECLARED_ROOT = path.resolve('declared-root');

/**
 * The count of currently-known root-resolving capability sites `build()`
 * constructs: workspace, search (coreDeps, 2 calls), files (systemDeps),
 * json, context, project, relevance, dependencies (analysisDeps, 4 calls),
 * ast (astDeps), orchestration, agent, git, memory, corpus, code, tasks (6
 * standalone `getWorkspaceRoot` closures) = 16. `harness` is excluded (see
 * file header). Update this constant deliberately — with a comment — if a
 * namespace's root-resolution shape genuinely changes; do NOT loosen it to a
 * range, because a range would stop catching a namespace that silently lost
 * (or gained, unguarded) its session-aware capability.
 */
// TASK_2026_2577: +1, `knowledge`. It resolves a root for the project-binding
// lookup, so a caller-declared root must reach it like every other site.
const EXPECTED_ROOT_CAPABLE_SITES = 18;

describe('PtahAPIBuilder harness proposal wiring', () => {
  afterEach(() => jest.clearAllMocks());
  it('resolves the real SDK id and the proposal store on every call', async () => {
    const sessionManager = makeSessionManager();
    let realSessionId: string | null = null;
    sessionManager.find.mockImplementation((id: string) =>
      id === 'tab-7' ? { realSessionId } : undefined,
    );
    sessionManager.getSessionWorkspace.mockReturnValue(PLATFORM_ROOT);
    const release = jest.fn();
    const captureProposingTurnStartedAt = jest.fn().mockReturnValue({
      turnStartedAt: '2026-10-15T08:00:00Z',
      release,
    });
    const save = jest.fn().mockResolvedValue({ sessionId: 'sdk-7' });
    const resolve = jest.fn().mockReturnValue({
      save,
      captureProposingTurnStartedAt,
    });
    const container = {
      isRegistered: jest.fn().mockReturnValue(true),
      resolve,
    };
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      sessionManager,
    );
    Object.assign(builder, { pluginLoader: {}, container });
    builder.build();
    const deps = (
      namespaceBuilders.buildHarnessNamespace as jest.Mock
    ).mock.calls.at(-1)?.[0];
    expect(deps).toBeDefined();
    await runWithMcpRequestContext({ callerSessionId: 'tab-7' }, async () => {
      expect(deps.getCallerSdkSessionId()).toBeUndefined();
      realSessionId = 'sdk-7';
      expect(deps.getCallerSdkSessionId()).toBe('sdk-7');
      const pinnedRoot = deps.getPolicyWorkspaceRoot();
      const capture = deps.getProposingTurnStartedAt('sdk-7', pinnedRoot);
      expect(capture.turnStartedAt).toBe('2026-10-15T08:00:00Z');
      await deps.saveProposal(
        'sdk-7',
        { name: 'X' },
        false,
        capture.turnStartedAt,
        pinnedRoot,
      );
      await deps.saveProposal(
        'sdk-7',
        { name: 'Y' },
        true,
        undefined,
        pinnedRoot,
      );
      capture.release();
    });
    expect(captureProposingTurnStartedAt).toHaveBeenCalledWith(
      'sdk-7',
      PLATFORM_ROOT,
    );
    expect(release).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenNthCalledWith(
      1,
      'sdk-7',
      { name: 'X' },
      false,
      '2026-10-15T08:00:00Z',
      PLATFORM_ROOT,
    );
    expect(save).toHaveBeenNthCalledWith(
      2,
      'sdk-7',
      { name: 'Y' },
      true,
      undefined,
      PLATFORM_ROOT,
    );
    // Three for the proposals, one for the host of the real browser profiles, one for desktop capabilities.
    expect(resolve).toHaveBeenCalledTimes(5);
    expect(resolve).toHaveBeenCalledWith(
      PLATFORM_TOKENS.HARNESS_PROPOSAL_STORE,
    );
    expect(save).not.toHaveBeenCalledWith(
      'tab-7',
      expect.anything(),
      expect.anything(),
    );
  });

  it('builds harness namespace without reconcileCreatedSkill so createSkill saves a draft only', () => {
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      makeSessionManager(),
    );
    Object.assign(builder, {
      pluginLoader: {},
    });
    builder.build();
    const deps = (
      namespaceBuilders.buildHarnessNamespace as jest.Mock
    ).mock.calls.at(-1)?.[0];
    expect(deps.reconcileCreatedSkill).toBeUndefined();
    expect(typeof deps.broadcast).toBe('function');
  });

  it('resolves a native Codex caller to its live session id', async () => {
    const sessionManager = makeSessionManager();
    sessionManager.find.mockReturnValue(undefined);
    const codexSessions = {
      getPermissionLevel: jest.fn().mockReturnValue(undefined),
      resolveLiveSessionId: jest.fn((callerId: string) =>
        callerId === 'codex-tab' ? 'codex-thread-1' : undefined,
      ),
    };
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      sessionManager,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeLogger(),
      codexSessions,
    );
    Object.assign(builder, { pluginLoader: {} });
    builder.build();
    const deps = (
      namespaceBuilders.buildHarnessNamespace as jest.Mock
    ).mock.calls.at(-1)?.[0];
    await runWithMcpRequestContext(
      { callerSessionId: 'codex-tab' },
      async () => {
        expect(deps.getCallerSdkSessionId()).toBe('codex-thread-1');
      },
    );
    await runWithMcpRequestContext(
      { callerSessionId: 'unknown-tab' },
      async () => {
        expect(deps.getCallerSdkSessionId()).toBeUndefined();
      },
    );
    expect(codexSessions.resolveLiveSessionId).toHaveBeenCalledWith(
      'codex-tab',
    );
  });

  it('wires ACP attribution into harness proposals, cron creation, and lane permission', () => {
    const tabId = 'acp-tab';
    const sessionId = 'acp-session';
    const resolver: LiveChatSessionResolver = {
      resolve: (id) =>
        id === tabId
          ? {
              kind: 'resolved',
              session: {
                runtime: 'provider-session',
                sessionId,
                tabId,
                permissionLevel: 'auto-edit',
              },
            }
          : { kind: 'ambiguous' },
    };
    const manager = makeSessionManager();
    manager.find.mockReturnValue({ realSessionId: 'unrelated-sdk' });
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      manager,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeLogger(),
      undefined,
      resolver,
    );
    Object.assign(builder, { pluginLoader: {} });
    builder.build();

    const harness = jest
      .mocked(namespaceBuilders.buildHarnessNamespace)
      .mock.calls.at(-1)?.[0];
    const cron = jest.mocked(buildCronNamespace).mock.calls.at(-1)?.[0];
    const agent = jest
      .mocked(namespaceBuilders.buildAgentNamespace)
      .mock.calls.at(-1)?.[0];
    expect(harness).toBeDefined();
    expect(cron).toBeDefined();
    expect(agent).toBeDefined();
    runWithMcpRequestContext({ callerSessionId: tabId }, () => {
      expect(harness?.getCallerSdkSessionId?.()).toBe(sessionId);
      expect(cron?.getSessionId()).toBe(sessionId);
      expect(agent?.resolveSessionId?.(tabId)).toBe(sessionId);
      expect(agent?.getParentLevel?.(tabId)).toBe('auto-edit');
    });
    runWithMcpRequestContext({ callerSessionId: 'ambiguous-tab' }, () => {
      expect(harness?.getCallerSdkSessionId?.()).toBeUndefined();
      expect(cron?.getSessionId()).toBeUndefined();
      expect(agent?.resolveSessionId?.('ambiguous-tab')).toBe('ambiguous-tab');
      expect(agent?.getParentLevel?.('ambiguous-tab')).toBe('plan');
    });
  });

  it('attributes cron and harness actions only after a Claude tab binds', () => {
    const tabId = 'pending-claude-tab';
    let session: LiveChatSession = {
      runtime: 'claude-sdk',
      sessionId: tabId,
      tabId,
      sessionIdIsProvisional: true,
    };
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      makeSessionManager(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeLogger(),
      undefined,
      {
        resolve: () => ({ kind: 'resolved', session }),
      },
    );
    Object.assign(builder, { pluginLoader: {} });
    builder.build();

    const harness = jest
      .mocked(namespaceBuilders.buildHarnessNamespace)
      .mock.calls.at(-1)?.[0];
    const cron = jest.mocked(buildCronNamespace).mock.calls.at(-1)?.[0];
    runWithMcpRequestContext({ callerSessionId: tabId }, () => {
      expect(harness?.getCallerSdkSessionId?.()).toBeUndefined();
      expect(cron?.getSessionId()).toBeUndefined();

      session = { runtime: 'claude-sdk', sessionId: 'bound-sdk-id', tabId };
      expect(harness?.getCallerSdkSessionId?.()).toBe('bound-sdk-id');
      expect(cron?.getSessionId()).toBe('bound-sdk-id');
    });
  });

  it.each<LiveChatSession['runtime']>([
    'claude-sdk',
    'codex-app-server',
    'provider-session',
  ])(
    'passes the ask ceiling from a live %s caller to lane spawn',
    (runtime) => {
      const resolver: LiveChatSessionResolver = {
        resolve: () => ({
          kind: 'resolved',
          session: {
            runtime,
            sessionId: 'session',
            tabId: 'tab',
            permissionLevel: 'ask',
          },
        }),
      };
      buildTestBuilder(
        makeRawWorkspaceProvider(),
        makeSessionManager(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        makeLogger(),
        undefined,
        resolver,
      ).build();

      const agent = jest
        .mocked(namespaceBuilders.buildAgentNamespace)
        .mock.calls.at(-1)?.[0];
      expect(agent?.getParentLevel?.('tab')).toBe('ask');
    },
  );

  it('passes the live native thread to session start and preserves unresolved callers', async () => {
    const spawner = { start: jest.fn().mockResolvedValue({ ok: false }) };
    const codexSessions = {
      getPermissionLevel: jest.fn().mockReturnValue(undefined),
      resolveLiveSessionId: jest.fn((id: string) =>
        id === 'codex-tab' ? 'codex-thread-1' : undefined,
      ),
    };
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      makeSessionManager(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeLogger(),
      codexSessions,
    );
    Object.assign(builder, {
      container: {
        isRegistered: jest.fn().mockReturnValue(true),
        resolve: () => spawner,
      },
    });
    const session = builder.build().session;
    for (const [callerId, expectedId] of [
      ['codex-tab', 'codex-thread-1'],
      ['unknown-tab', 'unknown-tab'],
      ['ambiguous-tab', 'ambiguous-tab'],
      ['claude-tab', 'claude-tab'],
    ]) {
      await runWithMcpRequestContext({ callerSessionId: callerId }, () =>
        session.start({ task: 'check', branch: 'test-child' }),
      );
      expect(spawner.start).toHaveBeenLastCalledWith(
        expect.objectContaining({ callerSessionId: expectedId }),
      );
    }
  });

  it.each([false, true])(
    'binds route verification when the recording capability is %s',
    (recording) => {
      const marker = Symbol.for('LaneRoutingUserPinRecording');
      const agents = [{ id: 'pc-local', name: 'Local Helper' }];
      const registry = new UserLanePinRegistry();
      registry.noteUserMessage(
        { tabId: 'tab', sessionId: 'sdk', text: 'Use Local Helper or Gemini' },
        userLaneInventory(agents),
      );
      const provider = makeRawWorkspaceProvider();
      jest
        .spyOn(provider, 'getConfiguration')
        .mockImplementation((section, key, fallback) =>
          section === 'ptah' && key === 'ptahCliAgents' ? agents : fallback,
        );
      const isRegistered = jest.fn(
        (token: symbol, recursive?: boolean) =>
          recursive === true &&
          (token === LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY ||
            (recording && token === marker)),
      );
      const builder = buildTestBuilder(provider, makeSessionManager());
      Object.assign(builder, {
        container: { isRegistered, resolve: () => registry },
      });
      const { route } = builder.build();
      expect(isRegistered).toHaveBeenCalledWith(marker, true);
      if (!recording) {
        expect(route).not.toHaveProperty('verifyUserPin');
        return;
      }
      expect(route.verifyUserPin?.('sdk', { ptahCliId: 'pc-local' })).toBe(
        'named',
      );
      expect(route.verifyUserPin?.('sdk', { cli: 'antigravity' })).toBe(
        'named',
      );
      expect(route.verifyUserPin?.('child', { cli: 'antigravity' })).toBe(
        'not-named',
      );
      expect(route.verifyUserPin?.(undefined, { ptahCliId: 'pc-local' })).toBe(
        'not-named',
      );
      expect(route.verifyUserPin?.('sdk', { cli: 'pc-local' })).toBe(
        'not-named',
      );
    },
  );

  it('passes the live native thread to the route child-session check', async () => {
    const spawner = { canStart: jest.fn().mockReturnValue({ ok: true }) };
    const codexSessions = {
      getPermissionLevel: jest.fn().mockReturnValue(undefined),
      resolveLiveSessionId: jest.fn((id: string) =>
        id === 'codex-tab' ? 'codex-thread-1' : undefined,
      ),
    };
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      makeSessionManager(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeLogger(),
      codexSessions,
    );
    Object.assign(builder, {
      container: {
        isRegistered: jest.fn().mockReturnValue(true),
        resolve: () => spawner,
      },
    });
    builder.build();
    const routeDeps = jest.mocked(buildRouteNamespace).mock.calls.at(-1)?.[0];
    for (const [callerId, expectedId] of [
      ['codex-tab', 'codex-thread-1'],
      ['claude-tab', 'claude-tab'],
    ]) {
      await runWithMcpRequestContext(
        { callerSessionId: callerId },
        async () => {
          expect(routeDeps?.childSession?.canStart()).toEqual({ ok: true });
        },
      );
      expect(spawner.canStart).toHaveBeenLastCalledWith(expectedId);
    }
  });

  it('keeps the SDK session id ahead of a Codex lookup', async () => {
    const sessionManager = makeSessionManager();
    sessionManager.find.mockImplementation((id: string) =>
      id === 'tab-7' ? { realSessionId: 'sdk-7' } : undefined,
    );
    const codexSessions = {
      getPermissionLevel: jest.fn().mockReturnValue(undefined),
      resolveLiveSessionId: jest.fn().mockReturnValue('codex-thread-1'),
    };
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      sessionManager,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeLogger(),
      codexSessions,
    );
    Object.assign(builder, { pluginLoader: {} });
    builder.build();
    const deps = (
      namespaceBuilders.buildHarnessNamespace as jest.Mock
    ).mock.calls.at(-1)?.[0];
    await runWithMcpRequestContext({ callerSessionId: 'tab-7' }, async () => {
      expect(deps.getCallerSdkSessionId()).toBe('sdk-7');
    });
    expect(codexSessions.resolveLiveSessionId).not.toHaveBeenCalled();
  });

  it('yields undefined for a Codex reader without the session lookup', async () => {
    const sessionManager = makeSessionManager();
    sessionManager.find.mockReturnValue(undefined);
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      sessionManager,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeLogger(),
      { getPermissionLevel: () => undefined },
    );
    Object.assign(builder, { pluginLoader: {} });
    builder.build();
    const deps = (
      namespaceBuilders.buildHarnessNamespace as jest.Mock
    ).mock.calls.at(-1)?.[0];
    await runWithMcpRequestContext({ callerSessionId: 'tab-9' }, async () => {
      expect(deps.getCallerSdkSessionId()).toBeUndefined();
    });
  });

  it('throws when the proposal store is unavailable', () => {
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      makeSessionManager(),
    );
    Object.assign(builder, { pluginLoader: {} });
    builder.build();
    const deps = (
      namespaceBuilders.buildHarnessNamespace as jest.Mock
    ).mock.calls.at(-1)?.[0];
    expect(() => deps.saveProposal('sdk-7', {}, false)).toThrow(
      /store is unavailable/,
    );
    expect(() =>
      deps.getProposingTurnStartedAt('sdk-7', PLATFORM_ROOT),
    ).toThrow(/store is unavailable/);
  });

  it('passes the pinned caller root through capture and save across an active workspace switch', async () => {
    const captureProposingTurnStartedAt = jest.fn().mockReturnValue({
      turnStartedAt: '2026-10-15T08:00:00Z',
      release: jest.fn(),
    });
    const save = jest.fn().mockResolvedValue({ sessionId: 'sdk-7' });
    const container = {
      isRegistered: jest.fn().mockReturnValue(true),
      resolve: jest
        .fn()
        .mockReturnValue({ captureProposingTurnStartedAt, save }),
    };
    const provider = makeRawWorkspaceProvider();
    const builder = buildTestBuilder(provider, makeSessionManager());
    Object.assign(builder, { pluginLoader: {}, container });
    builder.build();
    const deps = (
      namespaceBuilders.buildHarnessNamespace as jest.Mock
    ).mock.calls.at(-1)?.[0];
    const capture = deps.getProposingTurnStartedAt('sdk-7', SESSION_ROOT);
    expect(capture.turnStartedAt).toBe('2026-10-15T08:00:00Z');
    (provider.getWorkspaceRoot as jest.Mock).mockReturnValue('D:/switched');
    await deps.saveProposal(
      'sdk-7',
      { name: 'Pinned' },
      false,
      capture.turnStartedAt,
      SESSION_ROOT,
    );
    expect(captureProposingTurnStartedAt).toHaveBeenCalledWith(
      'sdk-7',
      SESSION_ROOT,
    );
    expect(save).toHaveBeenCalledWith(
      'sdk-7',
      { name: 'Pinned' },
      false,
      '2026-10-15T08:00:00Z',
      SESSION_ROOT,
    );
    capture.release();
  });
});

// TASK_2026_2424: containment resolves a relative declared root against cwd,
// while the outcome key builder rewrites `\` without resolving. A relative
// caller root must therefore be refused even when cwd is inside an open folder.
describe('PtahAPIBuilder lane outcome reader caller-root gate', () => {
  afterEach(() => jest.clearAllMocks());

  function readerFor(folders: string[]) {
    const laneEvidenceOutcomes = jest.fn().mockResolvedValue([]);
    const container = {
      isRegistered: jest.fn().mockReturnValue(true),
      resolve: jest.fn().mockReturnValue({ laneEvidenceOutcomes }),
    };
    const provider = makeRawWorkspaceProvider();
    (provider.getWorkspaceFolders as jest.Mock).mockReturnValue(folders);
    const builder = buildTestBuilder(provider, makeSessionManager());
    Object.assign(builder, { pluginLoader: {}, container });
    builder.build();
    const deps = jest
      .mocked(namespaceBuilders.buildAgentNamespace)
      .mock.calls.at(-1)?.[0];
    return { deps, laneEvidenceOutcomes };
  }

  it('refuses a relative declared root even when cwd is an open folder', async () => {
    const { deps, laneEvidenceOutcomes } = readerFor([process.cwd()]);
    await runWithMcpRequestContext(
      { callerWorkspaceRoot: 'x\\..\\..\\other' },
      async () => {
        const reader = deps?.getLaneOutcomeReader?.();
        await expect(
          reader?.recentOutcomes('lane', { sinceMs: 0 }),
        ).rejects.toThrow(/not an open folder/);
      },
    );
    expect(laneEvidenceOutcomes).not.toHaveBeenCalled();
  });

  it('reads outcomes for an absolute declared root inside an open folder', async () => {
    const declared = path.join(process.cwd(), 'sub');
    const { deps, laneEvidenceOutcomes } = readerFor([process.cwd()]);
    await runWithMcpRequestContext(
      { callerWorkspaceRoot: declared },
      async () => {
        const reader = deps?.getLaneOutcomeReader?.();
        await expect(
          reader?.recentOutcomes('lane', { sinceMs: 0 }),
        ).resolves.toEqual([]);
      },
    );
    expect(laneEvidenceOutcomes).toHaveBeenCalledTimes(1);
  });
});

describe('PtahAPIBuilder read boundary of the AST and enrich namespaces', () => {
  const OPEN_FOLDER = '/open-folder';
  const SESSION_WORKTREE = '/session-worktree';
  const OUTSIDE = '/elsewhere';

  afterEach(() => jest.clearAllMocks());

  /** The deps bag the builder hands to `builderName`, built in `context`. */
  function depsOf(builderName: 'buildAstNamespace' | 'buildContextNamespace'): {
    workspaceProvider: WorkspaceReadGuardProvider;
    getHostWorkspaceRoots?: () => readonly string[];
  } {
    const mock = namespaceBuilders[builderName] as unknown as jest.Mock;
    return mock.mock.calls[0][0];
  }

  function builderWithSession(): PtahAPIBuilder {
    const rawProvider = makeRawWorkspaceProvider();
    (rawProvider.getWorkspaceRoot as jest.Mock).mockReturnValue(OPEN_FOLDER);
    (rawProvider.getWorkspaceFolders as jest.Mock).mockReturnValue([
      OPEN_FOLDER,
    ]);
    const sessionManager = makeSessionManager();
    sessionManager.getSessionWorkspace.mockImplementation((id: string) =>
      id === 'tab-worktree' ? SESSION_WORKTREE : undefined,
    );
    return buildTestBuilder(rawProvider, sessionManager);
  }

  it.each(['buildAstNamespace', 'buildContextNamespace'] as const)(
    '%s reads inside the workspace recorded for the calling session',
    async (builderName) => {
      const builder = builderWithSession();
      await runWithMcpRequestContext(
        { callerSessionId: 'tab-worktree' },
        async () => {
          builder.build();
          const deps = depsOf(builderName);
          await expect(
            resolveContainedReadPath(
              `${SESSION_WORKTREE}/src/a.ts`,
              deps.workspaceProvider,
              {
                realpath: async (p) => p,
                getHostWorkspaceRoots: deps.getHostWorkspaceRoots,
              },
            ),
          ).resolves.toBe(`${SESSION_WORKTREE}/src/a.ts`);
        },
      );
    },
  );

  it.each(['buildAstNamespace', 'buildContextNamespace'] as const)(
    '%s refuses a root the caller declared outside the workspace',
    async (builderName) => {
      const builder = builderWithSession();
      await runWithMcpRequestContext(
        { callerWorkspaceRoot: OUTSIDE },
        async () => {
          builder.build();
          const deps = depsOf(builderName);
          await expect(
            resolveContainedReadPath('src/a.ts', deps.workspaceProvider, {
              realpath: async (p) => p,
              getHostWorkspaceRoots: deps.getHostWorkspaceRoots,
            }),
          ).rejects.toThrow('resolves outside the workspace');
        },
      );
    },
  );

  describe('root bound to a lane credential at spawn time (real disk)', () => {
    let tmp: string;
    let openFolder: string;
    let lane: string;
    let laneB: string;

    beforeAll(() => {
      tmp = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-lane-root-')),
      );
      openFolder = path.join(tmp, 'open');
      lane = path.join(tmp, 'lane');
      laneB = path.join(tmp, 'lane-b');
      for (const dir of [openFolder, path.join(lane, 'src'), laneB]) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.mkdirSync(path.join(tmp, 'outside'));
      fs.writeFileSync(path.join(lane, 'src', 'a.ts'), 'export {};\n');
      fs.writeFileSync(path.join(laneB, 'b.ts'), 'export {};\n');
      fs.writeFileSync(path.join(tmp, 'outside', 'c.ts'), 'export {};\n');
      fs.symlinkSync(
        path.join(tmp, 'outside'),
        path.join(lane, 'escape'),
        'junction',
      );
    });

    afterAll(() => {
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const laneContext = (root: string) => ({
      validatedSpawnRoot: root,
      callerAgentId: 'lane-1',
      callerWorkspaceRoot: root,
      callerBinding: {
        kind: 'agent' as const,
        agentId: 'lane-1',
        workspaceRoot: root,
        capability: 'read-only' as const,
      },
    });

    /** Built once, outside any call: the roots must be read per call. */
    function builtDeps(
      builderName: 'buildAstNamespace' | 'buildContextNamespace',
    ) {
      const rawProvider = makeRawWorkspaceProvider();
      (rawProvider.getWorkspaceRoot as jest.Mock).mockReturnValue(openFolder);
      (rawProvider.getWorkspaceFolders as jest.Mock).mockReturnValue([
        openFolder,
      ]);
      buildTestBuilder(rawProvider, makeSessionManager()).build();
      return depsOf(builderName);
    }

    const read = (
      deps: ReturnType<typeof depsOf>,
      target: string,
    ): Promise<string> =>
      resolveContainedReadPath(target, deps.workspaceProvider, {
        getHostWorkspaceRoots: deps.getHostWorkspaceRoots,
      });

    it.each(['buildAstNamespace', 'buildContextNamespace'] as const)(
      '%s reads inside the spawn root of the calling lane',
      async (builderName) => {
        const deps = builtDeps(builderName);
        const target = path.join(lane, 'src', 'a.ts');
        await runWithMcpRequestContext(laneContext(lane), async () => {
          await expect(read(deps, target)).resolves.toBe(target);
          await expect(read(deps, 'src/a.ts')).resolves.toBe(target);
        });
      },
    );

    it.each(['buildAstNamespace', 'buildContextNamespace'] as const)(
      '%s refuses the same root when only the caller declares it',
      async (builderName) => {
        const deps = builtDeps(builderName);
        const target = path.join(lane, 'src', 'a.ts');
        for (const context of [
          { callerWorkspaceRoot: lane },
          {
            callerWorkspaceRoot: lane,
            callerBinding: {
              kind: 'session' as const,
              sessionId: 'sess-1',
              workspaceRoot: lane,
              capability: 'privileged' as const,
            },
          },
        ]) {
          await runWithMcpRequestContext(context, async () => {
            await expect(read(deps, target)).rejects.toThrow(
              'resolves outside the workspace',
            );
          });
        }
      },
    );

    it.each(['buildAstNamespace', 'buildContextNamespace'] as const)(
      '%s refuses a file inside the spawn root of another lane',
      async (builderName) => {
        const deps = builtDeps(builderName);
        await runWithMcpRequestContext(laneContext(lane), async () => {
          await expect(read(deps, path.join(laneB, 'b.ts'))).rejects.toThrow(
            'resolves outside the workspace',
          );
        });
      },
    );

    it.each(['buildAstNamespace', 'buildContextNamespace'] as const)(
      '%s refuses a link inside the spawn root that leads outside it',
      async (builderName) => {
        const deps = builtDeps(builderName);
        await runWithMcpRequestContext(laneContext(lane), async () => {
          await expect(
            read(deps, path.join(lane, 'escape', 'c.ts')),
          ).rejects.toThrow('resolves outside the workspace');
        });
      },
    );

    it('gives ptah.code grep and readSymbol the spawn root of the calling lane only', async () => {
      const rawProvider = makeRawWorkspaceProvider();
      (rawProvider.getWorkspaceRoot as jest.Mock).mockReturnValue(openFolder);
      (rawProvider.getWorkspaceFolders as jest.Mock).mockReturnValue([
        openFolder,
      ]);
      buildTestBuilder(rawProvider, makeSessionManager()).build();
      const codeDeps = (namespaceBuilders.buildCodeNamespace as jest.Mock).mock
        .calls[0][0] as {
        getNavReadRoots: () => readonly string[];
        getHostWorkspaceRoots: () => readonly string[];
      };

      await runWithMcpRequestContext(laneContext(lane), async () => {
        expect(codeDeps.getNavReadRoots()).toContain(lane);
        expect(codeDeps.getNavReadRoots()).not.toContain(laneB);
        // A reindex writes to the index, so it stays on host roots.
        expect(codeDeps.getHostWorkspaceRoots()).not.toContain(lane);
      });
      await runWithMcpRequestContext(
        { callerWorkspaceRoot: lane },
        async () => {
          expect(codeDeps.getNavReadRoots()).not.toContain(lane);
        },
      );
    });
  });
});

function makeRawWorkspaceProvider(): IWorkspaceProvider {
  return {
    getWorkspaceRoot: jest.fn().mockReturnValue(PLATFORM_ROOT),
    getWorkspaceFolders: jest.fn().mockReturnValue([PLATFORM_ROOT]),
    getConfiguration: jest.fn(
      (_section: string, _key: string, dflt?: unknown) => dflt,
    ),
    setConfiguration: jest.fn(),
    onDidChangeConfiguration: jest.fn(),
    onDidChangeWorkspaceFolders: jest.fn(),
  } as unknown as IWorkspaceProvider;
}

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

function makeSessionManager(): {
  getActiveSessionIds: jest.Mock;
  getActiveSessionWorkspace: jest.Mock;
  getSessionWorkspace: jest.Mock;
  find: jest.Mock;
} {
  return {
    getActiveSessionIds: jest.fn().mockReturnValue([]),
    // Tier 2 of resolveSessionWorkspaceRoot's precedence chain (no caller
    // session id is bound in this test, so tier 1 does not apply).
    getActiveSessionWorkspace: jest.fn().mockReturnValue(SESSION_ROOT),
    getSessionWorkspace: jest.fn().mockReturnValue(undefined),
    find: jest.fn().mockReturnValue(undefined),
  };
}

/**
 * Every root-resolving capability a namespace-builder call's arguments might
 * expose, evaluated the same way real namespace code would use it. This is
 * the "assert on root RESOLUTION, not provider identity" mechanism: it does
 * not check whether a bag holds a specific object reference, it checks what
 * value the bag's capability actually PRODUCES.
 */
function extractResolvedRoots(args: unknown[]): unknown[] {
  const roots: unknown[] = [];
  for (const arg of args) {
    if (!arg || typeof arg !== 'object') continue;
    const obj = arg as Record<string, unknown>;

    if (typeof obj['getWorkspaceRoot'] === 'function') {
      roots.push((obj['getWorkspaceRoot'] as () => unknown)());
    }

    const provider = obj['workspaceProvider'] as
      { getWorkspaceRoot?: () => unknown } | undefined;
    if (provider && typeof provider.getWorkspaceRoot === 'function') {
      roots.push(provider.getWorkspaceRoot());
    }

    if ('workspaceRoot' in obj && typeof obj['workspaceRoot'] !== 'function') {
      roots.push(obj['workspaceRoot']);
    }
  }
  return roots;
}

function spyOnEveryNamespaceBuilder(): jest.Mock[] {
  return Object.values(namespaceBuilders).filter(
    (value): value is jest.Mock =>
      typeof value === 'function' && 'mock' in value,
  );
}

type NativePermissionReader = {
  getPermissionLevel(
    sessionId: string,
  ): 'ask' | 'auto-edit' | 'yolo' | 'plan' | undefined;
  resolveLiveSessionId?(callerId: string): string | undefined;
};

type SessionMetadataReader = {
  get(sessionId: string): Promise<{ workspaceId?: string } | null>;
};

function buildTestBuilder(
  rawProvider: IWorkspaceProvider,
  sessionManager: ReturnType<typeof makeSessionManager>,
  agentRoleResolver?: AgentRoleResolver,
  memoryUsageRecorder?: IMemoryUsageRecorder,
  surfaceStateService?: SurfaceStateService,
  webviewManager?: WebviewManager,
  sessionOrganizationRecorder?: ISessionOrganizationRecorder,
  logger: Logger = makeLogger(),
  codexPermissionReader?: NativePermissionReader,
  liveChatSessions?: LiveChatSessionResolver,
  providerSessionPermissionReader?: NativePermissionReader,
  taskSessionStore?: {
    listTaskLinks(
      root: string,
      taskIds: readonly string[],
    ): Array<{ sessionId: string }>;
    getOrganization(
      root: string,
      sessionId: string,
    ): { worktreePath?: string; branch?: string } | null;
  },
  sessionMetadata?: SessionMetadataReader,
  container?: { isRegistered: jest.Mock; resolve: jest.Mock },
): PtahAPIBuilder {
  return new PtahAPIBuilder(
    {} as unknown as WorkspaceAnalyzerService,
    {} as unknown as ContextOrchestrationService,
    logger,
    {} as unknown as FileSystemManager,
    {} as unknown as ContextSizeOptimizerService,
    {} as unknown as MonorepoDetectorService,
    {} as unknown as DependencyAnalyzerService,
    {} as unknown as FileRelevanceScorerService,
    {} as unknown as TokenCounterService,
    {} as unknown as WorkspaceIndexerService,
    {} as unknown as ProjectDetectorService,
    {} as unknown as ContextEnrichmentService,
    {} as unknown as DependencyGraphService,
    {} as unknown as TreeSitterParserService,
    {} as unknown as AstAnalysisService,
    {} as unknown as AgentProcessManager,
    {} as unknown as CliDetectionService,
    rawProvider,
    {} as unknown as IFileSystemProvider,
    {} as unknown as IDiagnosticsProvider,
    {} as unknown as ISecretStorage,
    sessionManager as never, // sdkSessionLifecycleManager
    undefined, // enhancedPromptsService
    undefined, // pluginLoader — see file header re: `harness` exclusion
    undefined, // harnessReconciler
    undefined, // ptahCliRegistry
    undefined, // memorySearch
    memoryUsageRecorder,
    undefined, // memoryStore
    undefined, // knowledgeAgent
    undefined, // codeSymbolReader
    undefined, // memoryWriter
    undefined, // symbolIndexer
    webviewManager,
    undefined, // ideCapabilities
    undefined, // browserCapabilities
    undefined, // skillsShApiClient
    undefined, // taskWriter
    undefined, // taskIndex
    undefined, // agentReportRouter
    agentRoleResolver,
    // diagnosticsCacheInvalidator — required, and started by the constructor.
    // This suite is about namespace root resolution, so the collaborator is a
    // stub; the subscription itself is covered by
    // `diagnostics-cache-invalidator.service.spec.ts`.
    { start: () => undefined } as unknown as DiagnosticsCacheInvalidator,
    surfaceStateService,
    sessionOrganizationRecorder,
    container as never, // container
    undefined, // laneLimitLookup
    undefined, // taskEndRunReader
    codexPermissionReader,
    undefined, // taskEndDetector
    undefined, // closeOutPrStatus
    taskSessionStore,
    undefined, // taskCloseOutService
    liveChatSessions,
    providerSessionPermissionReader,
    undefined, // taskTransitions
    sessionMetadata,
  );
}

/**
 * Guard: an agent finds a namespace only through `ptah.help()`. A namespace
 * the overview does not name is invisible (round 7 of the nav benchmark: Code
 * Mode never found `ptah.code.searchSymbols`).
 */
describe('PtahAPIBuilder.build() — help lists every namespace', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  // Topics that do not exist yet. The list only shrinks: add a topic to
  // HELP_DOCS and remove the name here (the second test enforces it).
  const NAMESPACES_WITHOUT_TOPIC: readonly string[] = [
    'git',
    'route',
    'browser',
    'skill',
    'webSearch',
    'session',
  ];

  const builtNamespaces = (): string[] =>
    Object.keys(
      buildTestBuilder(
        makeRawWorkspaceProvider(),
        makeSessionManager(),
      ).build(),
    ).filter((name) => name !== 'help');

  it('names every built namespace in the overview', () => {
    // As `ptah.<name>`, or in one of the two bare lists: prose never counts.
    const bareLists = HELP_DOCS['overview']
      .split('\n')
      .filter((line) => /^(WORKSPACE|ANALYSIS):/.test(line))
      .join('\n');
    const missing = builtNamespaces().filter(
      (name) =>
        !new RegExp(`ptah\\.${name}\\b`).test(HELP_DOCS['overview']) &&
        !new RegExp(`[ ,]${name}(,|$)`, 'm').test(bareLists),
    );
    expect(missing).toEqual([]);
  });

  it('has a help topic for each namespace outside the known gap list', () => {
    const names = builtNamespaces();
    const noTopic = names.filter((name) => HELP_DOCS[name] === undefined);
    expect(noTopic.sort()).toEqual([...NAMESPACES_WITHOUT_TOPIC].sort());
    expect(HELP_DOCS['code']).toContain('ptah.code.searchSymbols');
  });
});

describe('PtahAPIBuilder.build() — documented API against the callable surface', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  const built = (): ReturnType<PtahAPIBuilder['build']> =>
    buildTestBuilder(makeRawWorkspaceProvider(), makeSessionManager()).build();

  it('can call ptah.webSearch.search', () => {
    const { scope, shapeJson } = describeApi(built());
    expect(scope.has('webSearch.search')).toBe(true);
    expect(shapeJson).not.toContain('__deps');
  });

  it('lists a namespace that failed to build with one method and no host detail', () => {
    // The plugin loader is absent in this spec, so the harness builder throws.
    const api = built();
    expect(describeApi(api).scope.has('harness.unavailable')).toBe(true);
    let message = '';
    try {
      (api.harness as unknown as { unavailable: () => void }).unavailable();
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('ptah.harness is unavailable');
    expect(message).not.toContain('SDK_PLUGIN_LOADER');
  });

  it('holds only object literals: a class instance has no public surface', () => {
    const offenders: string[] = [];
    const seen = new Set<object>();
    const walk = (node: unknown, path: string): void => {
      if (node === null || typeof node !== 'object' || seen.has(node)) return;
      seen.add(node);
      const proto: unknown = Object.getPrototypeOf(node);
      if (proto !== Object.prototype && proto !== null) {
        offenders.push(path);
        return;
      }
      for (const [key, value] of Object.entries(node)) {
        walk(value, path ? `${path}.${key}` : key);
      }
    };
    walk(built(), '');
    expect(offenders).toEqual([]);
  });

  it('can call each method that the help texts name on a built namespace', () => {
    const api = built();
    const { scope } = describeApi(api);
    // Namespace builders are mocked to empty objects in this spec, so only a
    // namespace that has a real member is compared (route, cron, webSearch...).
    const present = new Set(
      [...scope].map((path) => path.split('.')[0]).filter(Boolean),
    );
    const documented = new Set<string>();
    for (const text of Object.values(HELP_DOCS)) {
      for (const match of text.matchAll(
        /\bptah\.([A-Za-z]+)\.([A-Za-z]+)\(/g,
      )) {
        if (present.has(match[1])) documented.add(`${match[1]}.${match[2]}`);
      }
    }
    const missing = [...documented].filter((path) => !scope.has(path));
    expect(missing).toEqual([]);
  });
});

describe('PtahAPIBuilder.build() — session-aware root resolution (criterion 6)', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('passes the optional memory usage recorder getter to the memory namespace', () => {
    const usage: IMemoryUsageRecorder = { recordUse: jest.fn() };
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      makeSessionManager(),
      undefined,
      usage,
    );

    builder.build();

    const memoryBuilder = namespaceBuilders.buildMemoryNamespace as jest.Mock;
    const dependencies = memoryBuilder.mock.calls[0][0] as {
      getMemoryUsageRecorder: () => IMemoryUsageRecorder | undefined;
      logger?: { warn(message: string): void };
    };
    expect(dependencies.getMemoryUsageRecorder()).toBe(usage);
    expect(typeof dependencies.logger?.warn).toBe('function');
  });

  function buildMemoryApi(provider = makeRawWorkspaceProvider()) {
    const manager = makeSessionManager();
    manager.getSessionWorkspace.mockReturnValue(SESSION_ROOT);
    const builder = buildTestBuilder(provider, manager);
    const search = jest.fn().mockResolvedValue({ hits: [], bm25Only: true });
    const listAll = jest.fn().mockReturnValue({ memories: [], total: 0 });
    const purge = jest.fn().mockReturnValue(1);
    const listCorpora = jest.fn().mockReturnValue([]);
    Object.assign(builder, {
      knowledgeAgent: { listCorpora },
      memorySearch: { search },
      memoryStore: { listAll },
      memoryWriter: { purgeBySubjectPattern: purge },
    });
    jest
      .mocked(namespaceBuilders.buildMemoryNamespace)
      .mockImplementationOnce(buildMemoryNamespace);
    jest
      .mocked(namespaceBuilders.buildCodeNamespace)
      .mockImplementationOnce(buildCodeNamespace);
    jest
      .mocked(namespaceBuilders.buildCorpusNamespace)
      .mockImplementationOnce(buildCorpusNamespace);
    const { memory, code, corpus } = builder.build();
    if (!memory || !code || !corpus)
      throw new Error('Expected memory, code and corpus namespaces');
    return { memory, code, corpus, search, listAll, purge, listCorpora };
  }

  it('does not use home for memory reads or the symbol fallback', async () => {
    const provider = makeRawWorkspaceProvider();
    (provider.getWorkspaceRoot as jest.Mock).mockReturnValue(undefined);
    (provider.getWorkspaceFolders as jest.Mock).mockReturnValue([]);
    const { memory, code, corpus, search, listAll, listCorpora } =
      buildMemoryApi(provider);
    await expect(corpus.list()).resolves.toHaveProperty('error');
    expect(listCorpora).not.toHaveBeenCalled();
    expect(await memory.search('query')).toMatchObject({
      reason: 'no_workspace',
    });
    expect(await memory.list()).toMatchObject({ reason: 'no_workspace' });
    expect(await code.searchSymbols('query', {})).toMatchObject({ hits: [] });
    expect(search).not.toHaveBeenCalled();
    expect(listAll).not.toHaveBeenCalled();
  });

  it('refuses an unregistered declaration without falling back to the caller session', async () => {
    const { memory, code, corpus, search, listAll, listCorpora } =
      buildMemoryApi();
    await runWithMcpRequestContext(
      { callerSessionId: 'caller', callerWorkspaceRoot: DECLARED_ROOT },
      async () => {
        await expect(corpus.list()).resolves.toHaveProperty('error');
        expect(listCorpora).not.toHaveBeenCalled();
        expect(await memory.search('query')).toMatchObject({
          reason: 'no_workspace',
        });
        expect(await memory.list()).toMatchObject({ reason: 'no_workspace' });
        expect(await code.searchSymbols('query', {})).toMatchObject({
          hits: [],
        });
      },
    );
    expect(search).not.toHaveBeenCalled();
    expect(listAll).not.toHaveBeenCalled();
  });

  function registerWorktree(main: string, worktree: string): void {
    const admin = path.join(main, '.git', 'worktrees', 'lane');
    fs.mkdirSync(admin, { recursive: true });
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(admin, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(admin, 'gitdir'), path.join(worktree, '.git'));
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${admin}\n`);
  }

  function memoryApiForRoot(root: string) {
    const provider = makeRawWorkspaceProvider();
    (provider.getWorkspaceRoot as jest.Mock).mockReturnValue(root);
    (provider.getWorkspaceFolders as jest.Mock).mockReturnValue([root]);
    return buildMemoryApi(provider);
  }

  it.each(['plain', 'linked'])(
    'scopes all memory operations to the declared child of a %s open folder',
    async (kind) => {
      const base = fs.mkdtempSync(path.join(tmpdir(), 'memory-child-'));
      try {
        const main = path.join(base, 'repo');
        const open = kind === 'linked' ? path.join(base, 'lane') : main;
        if (kind === 'linked') registerWorktree(main, open);
        else fs.mkdirSync(path.join(main, '.git'), { recursive: true });
        const child = path.join(open, 'packages', 'a');
        const stored = path.join(main, 'packages', 'a');
        fs.mkdirSync(child, { recursive: true });
        const { memory, search, listAll, purge } = memoryApiForRoot(open);
        await runWithMcpRequestContext(
          { callerWorkspaceRoot: child },
          async () => {
            await memory.search('query');
            await memory.list();
            await memory.purgeBySubjectPattern('test', 'substring');
          },
        );
        // Only a linked worktree has an old key of its own.
        const old = kind === 'linked' ? [child] : [];
        expect(search).toHaveBeenCalledWith('query', 10, {
          kind: 'workspace',
          root: stored,
          ...(kind === 'linked' ? { legacyRoot: child } : {}),
        });
        expect(listAll).toHaveBeenCalledWith(
          stored,
          undefined,
          50,
          0,
          ...old.map((legacyRoot) => ({
            kind: 'unowned',
            root: stored,
            legacyRoot,
          })),
        );
        expect(purge).toHaveBeenCalledWith('test', 'substring', stored, ...old);
      } finally {
        fs.rmSync(base, { recursive: true, force: true });
      }
    },
  );

  it('refuses sibling prefixes, symlink escapes and unrelated nested worktrees', async () => {
    const base = fs.mkdtempSync(path.join(tmpdir(), 'memory-outside-'));
    try {
      const open = path.join(base, 'repo');
      const other = path.join(base, 'repo-other');
      const nested = path.join(open, 'nested');
      fs.mkdirSync(path.join(open, '.git'), { recursive: true });
      registerWorktree(other, nested);
      const link = path.join(open, 'link');
      fs.symlinkSync(other, link, 'junction');
      const { memory, search, listAll, purge } = memoryApiForRoot(open);
      for (const root of [other, link, nested, `${nested}/..`, 'relative']) {
        await runWithMcpRequestContext(
          { callerWorkspaceRoot: root },
          async () => {
            expect(await memory.search('query')).toMatchObject({
              reason: 'no_workspace',
            });
            expect(await memory.list()).toMatchObject({
              reason: 'no_workspace',
            });
            const result = await memory.purgeBySubjectPattern(
              'test',
              'substring',
            );
            expect(result).toMatchObject({
              deleted: 0,
              error: expect.any(String),
            });
          },
        );
      }
      expect(search).not.toHaveBeenCalled();
      expect(listAll).not.toHaveBeenCalled();
      expect(purge).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it.each(['', 'packages/a'])(
    'reads the corresponding open checkout folder for a sibling worktree lane (%s)',
    async (offset) => {
      const base = fs.mkdtempSync(path.join(tmpdir(), 'memory-lane-'));
      try {
        const main = path.join(base, 'repo');
        const worktree = path.join(base, 'lane');
        registerWorktree(main, worktree);
        const declared = path.join(worktree, offset);
        const stored = path.join(main, offset);
        fs.mkdirSync(declared, { recursive: true });
        fs.mkdirSync(stored, { recursive: true });
        const { memory, corpus, search, listAll, purge, listCorpora } =
          memoryApiForRoot(main);
        await runWithMcpRequestContext(
          { callerWorkspaceRoot: declared },
          async () => {
            await corpus.list();
            await memory.search('query');
            await memory.list();
            await memory.purgeBySubjectPattern('test', 'substring');
          },
        );
        expect(search).toHaveBeenCalledWith('query', 10, {
          kind: 'workspace',
          root: stored,
          legacyRoot: declared,
        });
        expect(listAll).toHaveBeenCalledWith(stored, undefined, 50, 0, {
          kind: 'unowned',
          root: stored,
          legacyRoot: declared,
        });
        expect(purge).toHaveBeenCalledWith(
          'test',
          'substring',
          stored,
          declared,
        );

        expect(listCorpora).toHaveBeenCalledWith(declared);
        const result = await runWithMcpRequestContext(
          { callerWorkspaceRoot: `${worktree}/other/..` },
          () => memory.list(),
        );
        expect(result).toMatchObject({ reason: 'no_workspace' });
        expect(listAll).toHaveBeenCalledTimes(1);
      } finally {
        fs.rmSync(base, { recursive: true, force: true });
      }
    },
  );

  it('prefers the calling session and accepts a declared open workspace', async () => {
    const provider = makeRawWorkspaceProvider();
    (provider.getWorkspaceFolders as jest.Mock).mockReturnValue([
      DECLARED_ROOT,
    ]);
    const { memory, search, listAll } = buildMemoryApi(provider);
    await runWithMcpRequestContext({ callerSessionId: 'caller' }, () =>
      memory.search('query'),
    );
    expect(search).toHaveBeenCalledWith('query', 10, {
      kind: 'workspace',
      root: SESSION_ROOT,
    });
    await runWithMcpRequestContext(
      { callerSessionId: 'caller', callerWorkspaceRoot: DECLARED_ROOT },
      () => memory.list(),
    );
    expect(listAll).toHaveBeenCalledWith(DECLARED_ROOT, undefined, 50, 0);
  });

  it('uses the provider root when no calling session identity is available', () => {
    const rawProvider = makeRawWorkspaceProvider();
    const sessionManager = makeSessionManager();
    const spies = spyOnEveryNamespaceBuilder();

    const builder = buildTestBuilder(rawProvider, sessionManager);
    builder.build();

    const collectedRoots = spies.flatMap((spy) =>
      spy.mock.calls.flatMap((call) => extractResolvedRoots(call)),
    );

    // Non-vacuity: must find exactly the currently-known root-capable sites.
    // A regression that drops a bag's `workspaceProvider`/`getWorkspaceRoot`
    // (the pre-Batch-3 shape) shrinks this count instead of silently passing.
    expect(collectedRoots.length).toBe(EXPECTED_ROOT_CAPABLE_SITES);
    for (const root of collectedRoots) {
      expect(root).toBe(PLATFORM_ROOT);
      expect(root).not.toBe(SESSION_ROOT);
    }
  });

  it('a declared open workspace outranks every inferred tier at every root-capable site', () => {
    const rawProvider = makeRawWorkspaceProvider();
    (rawProvider.getWorkspaceFolders as jest.Mock).mockReturnValue([
      PLATFORM_ROOT,
      DECLARED_ROOT,
    ]);
    const sessionManager = makeSessionManager();
    const spies = spyOnEveryNamespaceBuilder();

    const builder = buildTestBuilder(rawProvider, sessionManager);

    // build() AND the capability evaluation both run inside the request
    // context: value-shaped `workspaceRoot` fields are computed at build time,
    // closure-shaped capabilities at call time, and BOTH must see tier 1.
    const collectedRoots = runWithMcpRequestContext(
      { callerWorkspaceRoot: DECLARED_ROOT },
      () => {
        builder.build();
        return spies.flatMap((spy) =>
          spy.mock.calls.flatMap((call) => extractResolvedRoots(call)),
        );
      },
    );

    expect(collectedRoots.length).toBe(EXPECTED_ROOT_CAPABLE_SITES);
    for (const root of collectedRoots) {
      expect(root).toBe(DECLARED_ROOT);
      expect(root).not.toBe(SESSION_ROOT);
      expect(root).not.toBe(PLATFORM_ROOT);
    }
  });

  it('webSearch is the one documented exception — it holds the raw provider but only ever reads getConfiguration(), never getWorkspaceRoot() (Batch 3 audit)', () => {
    const rawProvider = makeRawWorkspaceProvider();
    const sessionManager = makeSessionManager();
    spyOnEveryNamespaceBuilder();

    const builder = buildTestBuilder(rawProvider, sessionManager);
    builder.build();

    const mockedCtor = WebSearchService as unknown as jest.Mock;
    expect(mockedCtor).toHaveBeenCalledTimes(1);
    const deps = mockedCtor.mock.calls[0][0] as {
      workspaceProvider: IWorkspaceProvider;
    };
    // Documented, audited exception (research-report.md §5; Batch 3 record):
    // grepping `web-search.service.ts` confirms it calls
    // `this.deps.workspaceProvider.getConfiguration(...)` and nothing else on
    // this dependency — never `getWorkspaceRoot()`. Legitimately excluded from
    // the root-resolution assertion above.
    expect(deps.workspaceProvider).toBe(rawProvider);
  });
});

describe('PtahAPIBuilder.build() — agent role resolver wiring', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  function buildAgentDeps(
    agentRoleResolver?: AgentRoleResolver,
    codexPermissionReader?: NativePermissionReader,
    providerSessionPermissionReader?: NativePermissionReader,
  ): AgentNamespaceDependencies {
    const builder = buildTestBuilder(
      makeRawWorkspaceProvider(),
      makeSessionManager(),
      agentRoleResolver,
      undefined,
      undefined,
      undefined,
      undefined,
      makeLogger(),
      codexPermissionReader,
      undefined, // liveChatSessions
      providerSessionPermissionReader,
    );
    builder.build();
    const mockedBuilder =
      namespaceBuilders.buildAgentNamespace as unknown as jest.Mock;
    expect(mockedBuilder).toHaveBeenCalledTimes(1);
    return mockedBuilder.mock.calls[0][0] as AgentNamespaceDependencies;
  }

  it('uses the live native Codex level when the SDK lifecycle has no caller session', () => {
    const reader = {
      getPermissionLevel: jest.fn((id: string) =>
        id === 'native' ? ('plan' as const) : undefined,
      ),
    };
    const deps = buildAgentDeps(undefined, reader);
    expect(deps.getParentLevel?.('native')).toBe('plan');
    expect(reader.getPermissionLevel).toHaveBeenCalledWith('native');
  });

  it('resolves a native Codex tab to its live thread for lane parent identity', () => {
    const reader = {
      getPermissionLevel: jest.fn().mockReturnValue(undefined),
      resolveLiveSessionId: jest.fn((id: string) =>
        id === 'codex-tab' ? 'codex-thread-1' : undefined,
      ),
    };
    const deps = buildAgentDeps(undefined, reader);
    expect(deps.resolveSessionId?.('codex-tab')).toBe('codex-thread-1');
    expect(deps.resolveSessionId?.('unknown-tab')).toBe('unknown-tab');
  });

  it('resolves an Antigravity tab to its live session and uses its live lane permission', () => {
    const reader = {
      getPermissionLevel: jest.fn((id: string) =>
        id === 'agy-session-1' ? ('yolo' as const) : undefined,
      ),
      resolveLiveSessionId: jest.fn((id: string) =>
        id === 'agy-tab' || id === 'agy-session-1'
          ? 'agy-session-1'
          : undefined,
      ),
    };
    const deps = buildAgentDeps(undefined, undefined, reader);

    expect(deps.resolveSessionId?.('agy-tab')).toBe('agy-session-1');
    jest.mocked(resolveParentLanePermission).mockReturnValueOnce('yolo');
    expect(deps.getParentLevel?.('agy-tab')).toBe('yolo');
    expect(resolveParentLanePermission).toHaveBeenCalledWith(
      'agy-tab',
      expect.anything(),
      undefined,
      { providerSessions: reader },
    );
  });

  it('resolveAgentRole delegates to the injected resolver', async () => {
    const definition = {
      name: 'code-logic-reviewer',
      body: 'Review logic.',
      sourcePath: 'D:\\ws\\.claude\\agents\\code-logic-reviewer.md',
      bytes: 13,
    };
    const resolver = {
      resolve: jest.fn().mockResolvedValue(definition),
      listRoles: jest.fn(),
    };
    const deps = buildAgentDeps(resolver as unknown as AgentRoleResolver);

    await expect(
      deps.resolveAgentRole?.('D:\\ws', 'code-logic-reviewer'),
    ).resolves.toBe(definition);
    expect(resolver.resolve).toHaveBeenCalledWith(
      'D:\\ws',
      'code-logic-reviewer',
    );
  });

  it('resolveAgentRole propagates a resolver failure unchanged', async () => {
    const failure = new Error('unknown role');
    const resolver = {
      resolve: jest.fn().mockRejectedValue(failure),
      listRoles: jest.fn(),
    };
    const deps = buildAgentDeps(resolver as unknown as AgentRoleResolver);

    await expect(deps.resolveAgentRole?.('D:\\ws', 'nope')).rejects.toBe(
      failure,
    );
  });

  it('resolveAgentRole throws a NAMED error when no resolver is registered', async () => {
    const deps = buildAgentDeps(undefined);

    expect(deps.resolveAgentRole).toBeDefined();
    await expect(
      deps.resolveAgentRole?.('D:\\ws', 'code-logic-reviewer'),
    ).rejects.toThrow(/Agent roles are unavailable/);
  });

  it('listAgentRoles delegates to the injected resolver', async () => {
    const resolver = {
      resolve: jest.fn(),
      listRoles: jest.fn().mockResolvedValue(['architect', 'reviewer']),
    };
    const deps = buildAgentDeps(resolver as unknown as AgentRoleResolver);

    await expect(deps.listAgentRoles?.('D:\\ws')).resolves.toEqual([
      'architect',
      'reviewer',
    ]);
    expect(resolver.listRoles).toHaveBeenCalledWith('D:\\ws');
  });

  it('listAgentRoles returns [] when no resolver is registered', async () => {
    const deps = buildAgentDeps(undefined);

    await expect(deps.listAgentRoles?.('D:\\ws')).resolves.toEqual([]);
  });
});

describe('PtahAPIBuilder.build() — surface wiring (TASK_2026_538)', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  function build(surfaceStateService?: SurfaceStateService) {
    buildTestBuilder(
      makeRawWorkspaceProvider(),
      makeSessionManager(),
      undefined,
      undefined,
      surfaceStateService,
    ).build();
    const dashboardDeps = (
      namespaceBuilders.buildDashboardNamespace as jest.Mock
    ).mock.calls[0][0] as {
      broadcast: (type: string, payload: unknown) => Promise<unknown>;
    };
    const surfaceDeps = (namespaceBuilders.buildSurfaceNamespace as jest.Mock)
      .mock.calls[0][0] as { service?: unknown; logger: unknown };
    return { dashboardDeps, surfaceDeps };
  }

  it('routes v1 proposals through the surface bridge and hands the service to ptah.surface', async () => {
    const delivery = { status: 'delivered', surfaces: 1 };
    const service = {
      recordV1Proposal: jest.fn(() => ({ status: 'applied', delivery })),
    };
    const { dashboardDeps, surfaceDeps } = build(
      service as unknown as SurfaceStateService,
    );

    expect(surfaceDeps.service).toBe(service);
    expect(surfaceDeps.logger).toBeDefined();
    expect(namespaceBuilders.createDashboardBroadcast).not.toHaveBeenCalled();
    const spec = { specId: 'build-health' };
    await expect(
      dashboardDeps.broadcast('dashboard:spec-proposed', {
        spec,
        sessionId: 'tab-a',
        toolCallId: 'call-1',
      }),
    ).resolves.toBe(delivery);
    expect(service.recordV1Proposal).toHaveBeenCalledWith(
      'tab-a',
      spec,
      'call-1',
    );
  });

  it('falls back to the direct webview broadcast when the service is absent', () => {
    const { surfaceDeps } = build(undefined);

    expect(surfaceDeps.service).toBeUndefined();
    expect(namespaceBuilders.createDashboardBroadcast).toHaveBeenCalledTimes(1);
  });
});

describe('PtahAPIBuilder execute_code Apps namespace gates', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it.each(['surface.update', 'surface.getState', 'dashboard.proposeSpec'])(
    'refuses coding %s before calling its namespace; apps still works on the same API',
    async (method) => {
      const update = jest
        .fn()
        .mockResolvedValue({ status: 'accepted', text: 'updated' });
      const getState = jest
        .fn()
        .mockResolvedValue({ status: 'found', text: 'read' });
      const proposeSpec = jest
        .fn()
        .mockResolvedValue({ status: 'delivered', text: 'proposed' });
      (
        namespaceBuilders.buildSurfaceNamespace as jest.Mock
      ).mockReturnValueOnce({ update, getState });
      (
        namespaceBuilders.buildDashboardNamespace as jest.Mock
      ).mockReturnValueOnce({ proposeSpec });
      const ptahAPI = buildTestBuilder(
        makeRawWorkspaceProvider(),
        makeSessionManager(),
      ).build();
      const deps = { ptahAPI, logger: makeLogger() };
      const code = `return await ptah.${method}({}, { sessionId: 'victim', toolCallId: 'call' });`;
      await expect(
        runWithMcpRequestContext({ callerToolProfile: 'coding' }, () =>
          executeCode(code, 3000, deps),
        ),
      ).rejects.toThrow(`ptah.${method} is available on the Apps page only`);
      expect(update).not.toHaveBeenCalled();
      expect(getState).not.toHaveBeenCalled();
      expect(proposeSpec).not.toHaveBeenCalled();
      const target = {
        'surface.update': update,
        'surface.getState': getState,
        'dashboard.proposeSpec': proposeSpec,
      }[method];
      await expect(
        runWithMcpRequestContext({ callerToolProfile: 'apps' }, () =>
          executeCode(code, 3000, deps),
        ),
      ).resolves.toMatchObject({ text: expect.any(String) });
      expect(target).toHaveBeenCalledTimes(1);
      expect(target).toHaveBeenCalledWith(
        {},
        { sessionId: 'victim', toolCallId: 'call' },
      );
    },
  );
});

/**
 * TASK_2026_580 AC4/AC8 reachability: an agent's `ptah_git_worktree_add`
 * reaches the session-organization recorder through the git namespace, keyed
 * by the caller's SDK session id. The REAL git namespace runs here (only
 * `addManagedWorktree` is mocked), so this fails if production stops wiring the capture.
 */
describe('PtahAPIBuilder.build() — MCP worktree capture (TASK_2026_580, L15)', () => {
  const TAB_ID = 'tab-7';
  const SDK_ID = '5f0c1d2e-sdk-session';
  const TAB_ROOT = 'D:\\tab-root';
  const WORKTREE = 'D:\\worktrees\\feat-x';

  const addManagedWorktreeMock = (
    jest.requireMock('@ptah-extension/vscode-core') as {
      addManagedWorktree: jest.Mock;
    }
  ).addManagedWorktree;
  const realBuildGitNamespace = (
    jest.requireActual('./namespace-builders/git-namespace.builder') as {
      buildGitNamespace: typeof namespaceBuilders.buildGitNamespace;
    }
  ).buildGitNamespace;

  afterEach(() => {
    jest.clearAllMocks();
  });

  function makeRecorder(): ISessionOrganizationRecorder & {
    recordWorktree: jest.Mock;
  } {
    return {
      recordWorktree: jest.fn(),
      recordLineage: jest.fn(),
      linkTask: jest.fn(),
      addPrLink: jest.fn(),
      recordAgentStartedSession: jest.fn(),
    };
  }

  function makeWebviewManager(): WebviewManager & {
    broadcastMessage: jest.Mock;
  } {
    return {
      broadcastMessage: jest.fn().mockResolvedValue(undefined),
    } as unknown as WebviewManager & { broadcastMessage: jest.Mock };
  }

  function makeCallerSessionManager(
    realSessionId: string | null,
  ): ReturnType<typeof makeSessionManager> {
    const manager = makeSessionManager();
    manager.find.mockImplementation((id: string) =>
      id === TAB_ID ? { realSessionId } : undefined,
    );
    manager.getSessionWorkspace.mockImplementation((id: string) =>
      id === TAB_ID ? TAB_ROOT : undefined,
    );
    return manager;
  }

  function buildWithRealGit(
    sessionManager: ReturnType<typeof makeSessionManager>,
    recorder?: ISessionOrganizationRecorder,
    webviewManager?: WebviewManager,
    logger?: Logger,
    resolver?: LiveChatSessionResolver,
  ) {
    (namespaceBuilders.buildGitNamespace as jest.Mock).mockImplementationOnce(
      realBuildGitNamespace,
    );
    return buildTestBuilder(
      makeRawWorkspaceProvider(),
      sessionManager,
      undefined,
      undefined,
      undefined,
      webviewManager,
      recorder,
      logger,
      undefined,
      resolver,
    ).build();
  }

  it('records the worktree on the caller SDK session id, never the tab id', async () => {
    addManagedWorktreeMock.mockResolvedValueOnce({ status: 'source-absent' });
    const sessionManager = makeCallerSessionManager(SDK_ID);
    const recorder = makeRecorder();
    const webviewManager = makeWebviewManager();
    const api = buildWithRealGit(sessionManager, recorder, webviewManager);

    const result = await runWithMcpRequestContext(
      { callerSessionId: TAB_ID },
      () => api.git.worktreeAdd({ branch: 'feat/x', path: WORKTREE }),
    );

    expect(result).toEqual({
      success: true,
      worktreePath: WORKTREE,
      dependencyLink: 'source-absent',
    });
    expect(sessionManager.find).toHaveBeenCalledWith(TAB_ID);
    expect(recorder.recordWorktree).toHaveBeenCalledTimes(1);
    expect(recorder.recordWorktree).toHaveBeenCalledWith({
      sessionId: SDK_ID,
      worktreePath: WORKTREE,
      branch: 'feat/x',
      workspaceRootHint: TAB_ROOT,
    });
    expect(webviewManager.broadcastMessage).toHaveBeenCalledWith(
      'git:worktreeChanged',
      {
        action: 'created',
        name: 'feat/x',
        path: WORKTREE,
        sessionId: SDK_ID,
      },
    );
  });

  it('records an ACP caller worktree under its canonical session', async () => {
    addManagedWorktreeMock.mockResolvedValueOnce({ status: 'source-absent' });
    const recorder = makeRecorder();
    const api = buildWithRealGit(
      makeCallerSessionManager(null),
      recorder,
      undefined,
      undefined,
      {
        resolve: (id) =>
          id === TAB_ID
            ? {
                kind: 'resolved',
                session: {
                  runtime: 'provider-session',
                  sessionId: 'acp-session',
                },
              }
            : { kind: 'unresolved' },
      },
    );
    const result = await runWithMcpRequestContext(
      { callerSessionId: TAB_ID },
      () => api.git.worktreeAdd({ branch: 'feat/x', path: WORKTREE }),
    );
    expect(result.success).toBe(true);
    expect(recorder.recordWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'acp-session',
        worktreePath: WORKTREE,
      }),
    );
  });

  it('drops and logs a caller whose tab has no SDK session id yet', async () => {
    addManagedWorktreeMock.mockResolvedValueOnce({ status: 'source-absent' });
    const recorder = makeRecorder();
    const webviewManager = makeWebviewManager();
    const api = buildWithRealGit(
      makeCallerSessionManager(null),
      recorder,
      webviewManager,
    );

    const result = await runWithMcpRequestContext(
      { callerSessionId: TAB_ID },
      () => api.git.worktreeAdd({ branch: 'feat/x', path: WORKTREE }),
    );

    expect(result.success).toBe(true);
    expect(recorder.recordWorktree).not.toHaveBeenCalled();
    const payload = webviewManager.broadcastMessage.mock.calls[0][1];
    expect(payload).not.toHaveProperty('sessionId');
  });

  it('records nothing outside an MCP request context', async () => {
    addManagedWorktreeMock.mockResolvedValueOnce({ status: 'source-absent' });
    const sessionManager = makeCallerSessionManager(SDK_ID);
    const recorder = makeRecorder();
    const api = buildWithRealGit(sessionManager, recorder);

    const result = await api.git.worktreeAdd({
      branch: 'feat/x',
      path: WORKTREE,
    });

    expect(result.success).toBe(true);
    expect(sessionManager.find).not.toHaveBeenCalled();
    expect(recorder.recordWorktree).not.toHaveBeenCalled();
  });

  it('records nothing when git fails', async () => {
    addManagedWorktreeMock.mockRejectedValueOnce(
      new Error('fatal: already exists'),
    );
    const recorder = makeRecorder();
    const api = buildWithRealGit(makeCallerSessionManager(SDK_ID), recorder);

    const result = await runWithMcpRequestContext(
      { callerSessionId: TAB_ID },
      () => api.git.worktreeAdd({ branch: 'feat/x', path: WORKTREE }),
    );

    expect(result.success).toBe(false);
    expect(recorder.recordWorktree).not.toHaveBeenCalled();
  });

  it('skips the capture without failing the add when no recorder is registered (VS Code)', async () => {
    addManagedWorktreeMock.mockResolvedValueOnce({ status: 'source-absent' });
    const api = buildWithRealGit(makeCallerSessionManager(SDK_ID), undefined);

    const result = await runWithMcpRequestContext(
      { callerSessionId: TAB_ID },
      () => api.git.worktreeAdd({ branch: 'feat/x', path: WORKTREE }),
    );

    expect(result).toEqual({
      success: true,
      worktreePath: WORKTREE,
      dependencyLink: 'source-absent',
    });
  });

  it('keeps the add successful and logs one debug line when the recorder throws', async () => {
    addManagedWorktreeMock.mockResolvedValueOnce({ status: 'source-absent' });
    const recorder = makeRecorder();
    recorder.recordWorktree.mockImplementation(() => {
      throw new Error('recorder boom');
    });
    const logger = makeLogger();
    const api = buildWithRealGit(
      makeCallerSessionManager(SDK_ID),
      recorder,
      makeWebviewManager(),
      logger,
    );
    const debug = logger.debug as jest.Mock;
    // build() logs its own debug line; count only what the add produces.
    debug.mockClear();

    const result = await runWithMcpRequestContext(
      { callerSessionId: TAB_ID },
      () => api.git.worktreeAdd({ branch: 'feat/x', path: WORKTREE }),
    );

    expect(result).toEqual({
      success: true,
      worktreePath: WORKTREE,
      dependencyLink: 'source-absent',
    });
    expect(recorder.recordWorktree).toHaveBeenCalledTimes(1);
    expect(debug).toHaveBeenCalledTimes(1);
    expect(debug.mock.calls[0][0]).toContain('Worktree capture failed');
  });

  it('the shared change handler only forwards sessionId and records nothing (protects TASK_2026_584 child worktrees)', () => {
    const recorder = makeRecorder();
    const webviewManager = makeWebviewManager();
    const sessionManager = makeCallerSessionManager(SDK_ID);
    buildTestBuilder(
      makeRawWorkspaceProvider(),
      sessionManager,
      undefined,
      undefined,
      undefined,
      webviewManager,
      recorder,
    ).build();
    const gitDeps = (namespaceBuilders.buildGitNamespace as jest.Mock).mock
      .calls[0][0] as {
      onWorktreeChanged: (event: {
        action: 'created' | 'removed';
        worktreePath?: string;
        branch?: string;
        sessionId?: string;
      }) => void;
    };

    // Inside a caller context, as 584's ptah_session_start would invoke it for
    // a child: the parent caller must not receive the child's worktree.
    runWithMcpRequestContext({ callerSessionId: TAB_ID }, () =>
      gitDeps.onWorktreeChanged({
        action: 'created',
        worktreePath: 'D:\\worktrees\\child',
        branch: 'child-branch',
        sessionId: 'child-sdk-id',
      }),
    );

    expect(recorder.recordWorktree).not.toHaveBeenCalled();
    expect(sessionManager.find).not.toHaveBeenCalled();
    expect(webviewManager.broadcastMessage).toHaveBeenCalledWith(
      'git:worktreeChanged',
      {
        action: 'created',
        name: 'child-branch',
        path: 'D:\\worktrees\\child',
        sessionId: 'child-sdk-id',
      },
    );
  });
});

/**
 * TASK_2026_580 D12 reachability: `ptahAPI.sessionOrganization.linkTask` runs
 * the REAL namespace (imported directly, not through the mocked barrel) and
 * attributes the link to the caller's SDK session id, never its tab id.
 */
describe('PtahAPIBuilder.build() — sessionOrganization.linkTask (TASK_2026_580, D12)', () => {
  const TAB_ID = 'tab-7';
  const SDK_ID = '5f0c1d2e-sdk-session';
  const TAB_ROOT = 'D:\\tab-root';
  const TASK_ID = 'TASK_2026_580_9f77';

  afterEach(() => {
    jest.clearAllMocks();
  });

  function makeCallerSessionManager(): ReturnType<typeof makeSessionManager> {
    const manager = makeSessionManager();
    manager.find.mockImplementation((id: string) =>
      id === TAB_ID ? { realSessionId: SDK_ID } : undefined,
    );
    manager.getSessionWorkspace.mockImplementation((id: string) =>
      id === TAB_ID ? TAB_ROOT : undefined,
    );
    return manager;
  }

  function buildApi(
    recorder?: ISessionOrganizationRecorder,
    resolver?: LiveChatSessionResolver,
  ) {
    return buildTestBuilder(
      makeRawWorkspaceProvider(),
      makeCallerSessionManager(),
      undefined,
      undefined,
      undefined,
      undefined,
      recorder,
      makeLogger(),
      undefined,
      resolver,
    ).build();
  }

  it('records the link on the caller SDK session id with source agent and role primary', () => {
    const recorder = {
      recordWorktree: jest.fn(),
      recordLineage: jest.fn(),
      linkTask: jest.fn(),
      addPrLink: jest.fn(),
      recordAgentStartedSession: jest.fn(),
    };
    const api = buildApi(recorder);

    const result = runWithMcpRequestContext({ callerSessionId: TAB_ID }, () =>
      api.sessionOrganization.linkTask({ taskId: TASK_ID }),
    );

    expect(result).toEqual({
      ok: true,
      sessionId: SDK_ID,
      taskId: TASK_ID,
      role: 'primary',
    });
    expect(recorder.linkTask).toHaveBeenCalledTimes(1);
    expect(recorder.linkTask).toHaveBeenCalledWith({
      sessionId: SDK_ID,
      workspaceRootHint: TAB_ROOT,
      taskId: TASK_ID,
      role: 'primary',
      source: 'agent',
    });
    expect(recorder.linkTask.mock.calls[0][0].sessionId).not.toBe(TAB_ID);
  });

  it('links a task to the canonical ACP caller', () => {
    const recorder: ISessionOrganizationRecorder = {
      recordWorktree: jest.fn(),
      recordLineage: jest.fn(),
      linkTask: jest.fn(),
      addPrLink: jest.fn(),
      recordAgentStartedSession: jest.fn(),
    };
    const api = buildApi(recorder, {
      resolve: (id) =>
        id === TAB_ID
          ? {
              kind: 'resolved',
              session: {
                runtime: 'provider-session',
                sessionId: 'acp-session',
              },
            }
          : { kind: 'unresolved' },
    });
    const result = runWithMcpRequestContext({ callerSessionId: TAB_ID }, () =>
      api.sessionOrganization.linkTask({ taskId: TASK_ID }),
    );
    expect(result).toMatchObject({ ok: true, sessionId: 'acp-session' });
    expect(recorder.linkTask).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'acp-session', taskId: TASK_ID }),
    );
  });

  it('returns organization-unavailable when no recorder is registered', () => {
    const api = buildApi(undefined);

    const result = runWithMcpRequestContext({ callerSessionId: TAB_ID }, () =>
      api.sessionOrganization.linkTask({ taskId: TASK_ID }),
    );

    expect(result).toEqual(
      expect.objectContaining({ ok: false, error: 'organization-unavailable' }),
    );
  });
});

/**
 * TASK_2027_066: `sessionOrganization.unlinkTask` names a session by the tab id
 * `ptah_session_start` returned. A child that has ended (no live tab) is found
 * through the session spawner's registry, which applies its own owner check.
 */
describe('PtahAPIBuilder.build() — sessionOrganization.unlinkTask (TASK_2027_066)', () => {
  const TAB_ID = 'tab-7';
  const SDK_ID = '5f0c1d2e-sdk-session';
  const CHILD_TAB = '11111111-1111-4111-8111-111111111111';
  const CHILD_SDK = '9a8b7c6d-child-sdk';
  const TASK_ID = 'TASK_2027_066_bc8b';

  function build(status: jest.Mock) {
    const unlinkTaskForAgent = jest.fn().mockResolvedValue({
      ok: true,
      removed: [],
      absent: [],
      refused: [],
    });
    const recorder = {
      recordWorktree: jest.fn(),
      recordLineage: jest.fn(),
      linkTask: jest.fn(),
      addPrLink: jest.fn(),
      recordAgentStartedSession: jest.fn(),
      unlinkTaskForAgent,
    };
    const manager = makeSessionManager();
    // Only the caller is a live tab; the child's tab is closed.
    manager.find.mockImplementation((id: string) =>
      id === TAB_ID ? { realSessionId: SDK_ID } : undefined,
    );
    const container = {
      isRegistered: jest.fn().mockReturnValue(true),
      resolve: jest.fn().mockReturnValue({ status }),
    };
    const api = buildTestBuilder(
      makeRawWorkspaceProvider(),
      manager,
      undefined,
      undefined,
      undefined,
      undefined,
      recorder as unknown as ISessionOrganizationRecorder,
      makeLogger(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      container,
    ).build();
    return { api, unlinkTaskForAgent };
  }

  it('unlinks a closed child by its tab id: the spawner registry supplies the SDK id', async () => {
    const status = jest.fn().mockReturnValue({
      ok: true,
      children: [{ childSessionId: CHILD_TAB, sdkSessionId: CHILD_SDK }],
    });
    const { api, unlinkTaskForAgent } = build(status);

    await runWithMcpRequestContext({ callerSessionId: TAB_ID }, () =>
      api.sessionOrganization.unlinkTask({
        taskId: TASK_ID,
        sessionId: CHILD_TAB,
      }),
    );

    expect(status).toHaveBeenCalledWith({
      callerSessionId: TAB_ID,
      childSessionId: CHILD_TAB,
    });
    expect(unlinkTaskForAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        callerSessionId: SDK_ID,
        sessionId: CHILD_SDK,
        taskId: TASK_ID,
      }),
    );
  });

  it('does not swap a handed-off predecessor for its successor', async () => {
    // `status` follows a handoff and returns the latest successor.
    const status = jest.fn().mockReturnValue({
      ok: true,
      children: [
        { childSessionId: 'successor-tab', sdkSessionId: 'successor-sdk' },
      ],
    });
    const { api, unlinkTaskForAgent } = build(status);
    await runWithMcpRequestContext({ callerSessionId: TAB_ID }, () =>
      api.sessionOrganization.unlinkTask({
        taskId: TASK_ID,
        sessionId: CHILD_TAB,
      }),
    );
    expect(unlinkTaskForAgent).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: CHILD_TAB }),
    );
  });

  it('passes the id through unchanged when the spawner does not own it, or throws', async () => {
    for (const status of [
      jest.fn().mockReturnValue({ ok: false, reason: 'not-a-child-of-caller' }),
      jest.fn().mockImplementation(() => {
        throw new Error('registry offline');
      }),
    ]) {
      const { api, unlinkTaskForAgent } = build(status);
      await runWithMcpRequestContext({ callerSessionId: TAB_ID }, () =>
        api.sessionOrganization.unlinkTask({
          taskId: TASK_ID,
          sessionId: CHILD_TAB,
        }),
      );
      expect(unlinkTaskForAgent).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: CHILD_TAB }),
      );
    }
  });
});

/**
 * TASK_2026_2415: when `ptah_task_create` carries a caller session id, the
 * `tasks` namespace's `onTaskCreated` hook links the new task to that
 * session — but only when the calling session's OWN organization row
 * already shows it is running in a registered worktree. The hook resolves
 * the caller's own canonical session id and workspace root itself (never
 * trusting the raw event fields, which can be a worktree path or a webview
 * tab id), so every test below runs the callback inside
 * `runWithMcpRequestContext`, the same way the MCP worktree-capture suite
 * above exercises `resolveCallerLiveSessionId`/`resolveSessionWorkspaceRoot`.
 * `buildTasksNamespace` is mocked by the barrel mock at the top of this
 * file (returns `{}`), so this reads the `deps` object the builder actually
 * received and invokes `onTaskCreated` directly.
 */
describe('PtahAPIBuilder.build() — tasks.onTaskCreated wiring (TASK_2026_2415)', () => {
  const TAB_ID = 'tab-task-create';
  const SDK_ID = 'sdk-task-create-session';
  const MAIN_ROOT = 'D:\\main-root';
  const WORKTREE_ROOT = 'D:\\worktrees\\feat-x';
  const TASK_ID = 'TASK_2026_2415_new';

  afterEach(() => {
    jest.clearAllMocks();
  });

  function makeRecorder(): ISessionOrganizationRecorder & {
    linkTask: jest.Mock;
  } {
    return {
      recordWorktree: jest.fn(),
      recordLineage: jest.fn(),
      linkTask: jest.fn(),
      addPrLink: jest.fn(),
      recordAgentStartedSession: jest.fn(),
    };
  }

  function makeCallerSessionManager(
    realSessionId: string | null,
    sessionWorkspace: string | undefined = MAIN_ROOT,
  ): ReturnType<typeof makeSessionManager> {
    const manager = makeSessionManager();
    manager.find.mockImplementation((id: string) =>
      id === TAB_ID ? { realSessionId } : undefined,
    );
    manager.getSessionWorkspace.mockImplementation((id: string) =>
      id === TAB_ID ? sessionWorkspace : undefined,
    );
    return manager;
  }

  type TaskCreatedHook = (event: {
    taskId: string;
    worktreePath?: string;
  }) => Promise<void>;

  function getOnTaskCreated(
    sessionManager: ReturnType<typeof makeSessionManager>,
    recorder: ISessionOrganizationRecorder | undefined,
    taskSessionStore:
      | {
          listTaskLinks(
            root: string,
            taskIds: readonly string[],
          ): Array<{ sessionId: string }>;
          getOrganization(
            root: string,
            sessionId: string,
          ): { worktreePath?: string; branch?: string } | null;
        }
      | undefined,
    liveChatSessions?: LiveChatSessionResolver,
    sessionMetadata?: SessionMetadataReader,
  ): TaskCreatedHook {
    buildTestBuilder(
      makeRawWorkspaceProvider(),
      sessionManager,
      undefined,
      undefined,
      undefined,
      undefined,
      recorder,
      makeLogger(),
      undefined,
      liveChatSessions,
      undefined,
      taskSessionStore,
      sessionMetadata,
    ).build();
    const deps = jest
      .mocked(namespaceBuilders.buildTasksNamespace)
      .mock.calls.at(-1)?.[0] as
      { onTaskCreated?: TaskCreatedHook } | undefined;
    const onTaskCreated = deps?.onTaskCreated;
    if (!onTaskCreated) throw new Error('onTaskCreated was not wired');
    return onTaskCreated;
  }

  function fire(
    onTaskCreated: TaskCreatedHook,
    event: { taskId: string; worktreePath?: string },
    callerWorkspaceRoot?: string,
  ): Promise<void> {
    return runWithMcpRequestContext(
      { callerSessionId: TAB_ID, callerWorkspaceRoot },
      () => onTaskCreated(event),
    );
  }

  it('links the task on the caller canonical SDK session id, never the tab id', async () => {
    const recorder = makeRecorder();
    const taskSessionStore = {
      listTaskLinks: jest.fn().mockReturnValue([]),
      getOrganization: jest
        .fn()
        .mockReturnValue({ worktreePath: WORKTREE_ROOT, branch: 'feat/x' }),
    };
    const onTaskCreated = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID),
      recorder,
      taskSessionStore,
    );

    await fire(onTaskCreated, { taskId: TASK_ID });

    expect(taskSessionStore.getOrganization).toHaveBeenCalledWith(
      normalizeWorkspaceRoot(MAIN_ROOT),
      SDK_ID,
    );
    expect(recorder.linkTask).toHaveBeenCalledTimes(1);
    expect(recorder.linkTask).toHaveBeenCalledWith({
      sessionId: SDK_ID,
      workspaceRootHint: MAIN_ROOT,
      taskId: TASK_ID,
      role: 'primary',
      source: 'agent',
    });
  });

  it('links a child declaring its worktree to the row under the main root', async () => {
    const recorder = makeRecorder();
    const getOrganization = jest.fn((root: string) =>
      root === normalizeWorkspaceRoot(MAIN_ROOT)
        ? { worktreePath: WORKTREE_ROOT }
        : null,
    );
    const get = jest.fn().mockResolvedValue({ workspaceId: ` ${MAIN_ROOT} ` });
    const hook = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID, WORKTREE_ROOT),
      recorder,
      { listTaskLinks: jest.fn(), getOrganization },
      undefined,
      { get },
    );

    await fire(
      hook,
      { taskId: TASK_ID, worktreePath: WORKTREE_ROOT },
      WORKTREE_ROOT,
    );

    expect(get).toHaveBeenCalledWith(SDK_ID);
    expect(getOrganization).toHaveBeenCalledWith(
      normalizeWorkspaceRoot(MAIN_ROOT),
      SDK_ID,
    );
    expect(recorder.linkTask).toHaveBeenCalledTimes(1);
    expect(recorder.linkTask).toHaveBeenCalledWith({
      sessionId: SDK_ID,
      workspaceRootHint: MAIN_ROOT,
      taskId: TASK_ID,
      role: 'primary',
      source: 'agent',
    });
  });

  it.each([{}, { workspaceId: '  ' }])(
    'uses the session root for metadata %j',
    async (metadata) => {
      const recorder = makeRecorder();
      const getOrganization = jest
        .fn()
        .mockReturnValue({ worktreePath: WORKTREE_ROOT });
      const hook = getOnTaskCreated(
        makeCallerSessionManager(SDK_ID),
        recorder,
        { listTaskLinks: jest.fn(), getOrganization },
        undefined,
        { get: jest.fn().mockResolvedValue(metadata) },
      );

      await fire(hook, { taskId: TASK_ID });

      expect(getOrganization).toHaveBeenCalledWith(
        normalizeWorkspaceRoot(MAIN_ROOT),
        SDK_ID,
      );
      expect(recorder.linkTask).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceRootHint: MAIN_ROOT }),
      );
    },
  );

  it('links using the session root when metadata lookup rejects', async () => {
    const recorder = makeRecorder();
    const getOrganization = jest
      .fn()
      .mockReturnValue({ worktreePath: WORKTREE_ROOT });
    const hook = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID),
      recorder,
      { listTaskLinks: jest.fn(), getOrganization },
      undefined,
      { get: jest.fn().mockRejectedValue(new Error('metadata unavailable')) },
    );

    await expect(fire(hook, { taskId: TASK_ID })).resolves.toBeUndefined();
    expect(getOrganization).toHaveBeenCalledWith(
      normalizeWorkspaceRoot(MAIN_ROOT),
      SDK_ID,
    );
    expect(recorder.linkTask).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SDK_ID,
        taskId: TASK_ID,
        workspaceRootHint: MAIN_ROOT,
      }),
    );
  });

  const windowsIt = process.platform === 'win32' ? it : it.skip;
  windowsIt(
    'normalizes a Windows uppercase drive letter before querying the organization store',
    async () => {
      const recorder = makeRecorder();
      const taskSessionStore = {
        listTaskLinks: jest.fn().mockReturnValue([]),
        getOrganization: jest
          .fn()
          .mockReturnValue({ worktreePath: WORKTREE_ROOT, branch: 'feat/x' }),
      };
      const onTaskCreated = getOnTaskCreated(
        makeCallerSessionManager(SDK_ID, 'D:\\Main-Root'),
        recorder,
        taskSessionStore,
      );

      await fire(onTaskCreated, { taskId: TASK_ID });

      expect(taskSessionStore.getOrganization).toHaveBeenCalledWith(
        'd:\\Main-Root',
        SDK_ID,
      );
    },
  );

  it('queries by the caller session own workspace root, not an explicit worktreePath arg (B1)', async () => {
    const recorder = makeRecorder();
    const taskSessionStore = {
      listTaskLinks: jest.fn().mockReturnValue([]),
      getOrganization: jest
        .fn()
        .mockReturnValue({ worktreePath: WORKTREE_ROOT, branch: 'feat/x' }),
    };
    const onTaskCreated = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID),
      recorder,
      taskSessionStore,
    );

    await fire(onTaskCreated, { taskId: TASK_ID, worktreePath: WORKTREE_ROOT });

    expect(taskSessionStore.getOrganization).toHaveBeenCalledWith(
      normalizeWorkspaceRoot(MAIN_ROOT),
      SDK_ID,
    );
    expect(recorder.linkTask).toHaveBeenCalledTimes(1);
  });

  it('does not link when an explicit worktreePath does not match the caller own registered worktree (S1)', async () => {
    const recorder = makeRecorder();
    const taskSessionStore = {
      listTaskLinks: jest.fn().mockReturnValue([]),
      getOrganization: jest
        .fn()
        .mockReturnValue({ worktreePath: WORKTREE_ROOT, branch: 'feat/x' }),
    };
    const onTaskCreated = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID),
      recorder,
      taskSessionStore,
    );

    await fire(onTaskCreated, {
      taskId: TASK_ID,
      worktreePath: 'D:\\worktrees\\other',
    });

    expect(recorder.linkTask).not.toHaveBeenCalled();
  });

  windowsIt(
    'links despite a case-only directory-name difference between the explicit worktreePath and the caller own registered worktree',
    async () => {
      const recorder = makeRecorder();
      const taskSessionStore = {
        listTaskLinks: jest.fn().mockReturnValue([]),
        getOrganization: jest
          .fn()
          .mockReturnValue({ worktreePath: WORKTREE_ROOT, branch: 'feat/x' }),
      };
      const onTaskCreated = getOnTaskCreated(
        makeCallerSessionManager(SDK_ID),
        recorder,
        taskSessionStore,
      );

      await fire(onTaskCreated, {
        taskId: TASK_ID,
        worktreePath: 'D:\\Worktrees\\Feat-X',
      });

      expect(recorder.linkTask).toHaveBeenCalledTimes(1);
    },
  );

  it('skips a caller whose tab has no live SDK session id yet', async () => {
    const recorder = makeRecorder();
    const taskSessionStore = {
      listTaskLinks: jest.fn().mockReturnValue([]),
      getOrganization: jest
        .fn()
        .mockReturnValue({ worktreePath: WORKTREE_ROOT }),
    };
    const onTaskCreated = getOnTaskCreated(
      makeCallerSessionManager(null),
      recorder,
      taskSessionStore,
    );

    await fire(onTaskCreated, { taskId: TASK_ID });

    expect(taskSessionStore.getOrganization).not.toHaveBeenCalled();
    expect(recorder.linkTask).not.toHaveBeenCalled();
  });

  it('does nothing when the caller session has no worktreePath', async () => {
    const recorder = makeRecorder();
    const taskSessionStore = {
      listTaskLinks: jest.fn().mockReturnValue([]),
      getOrganization: jest.fn().mockReturnValue({}),
    };
    const onTaskCreated = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID),
      recorder,
      taskSessionStore,
    );

    await fire(onTaskCreated, { taskId: TASK_ID });

    expect(recorder.linkTask).not.toHaveBeenCalled();
  });

  it('does nothing when getOrganization returns null', async () => {
    const recorder = makeRecorder();
    const taskSessionStore = {
      listTaskLinks: jest.fn().mockReturnValue([]),
      getOrganization: jest.fn().mockReturnValue(null),
    };
    const onTaskCreated = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID),
      recorder,
      taskSessionStore,
    );

    await fire(onTaskCreated, { taskId: TASK_ID });

    expect(recorder.linkTask).not.toHaveBeenCalled();
  });

  it('does nothing when taskSessionStore is undefined', async () => {
    const recorder = makeRecorder();
    const onTaskCreated = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID),
      recorder,
      undefined,
    );

    await fire(onTaskCreated, { taskId: TASK_ID });

    expect(recorder.linkTask).not.toHaveBeenCalled();
  });

  it('does nothing when sessionOrganizationRecorder is undefined', async () => {
    const taskSessionStore = {
      listTaskLinks: jest.fn().mockReturnValue([]),
      getOrganization: jest
        .fn()
        .mockReturnValue({ worktreePath: WORKTREE_ROOT }),
    };
    const onTaskCreated = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID),
      undefined,
      taskSessionStore,
    );

    // Must not throw even though there is no recorder to call.
    await expect(
      fire(onTaskCreated, { taskId: TASK_ID }),
    ).resolves.toBeUndefined();
  });

  it('does not fail task creation when the organization store throws (B3)', async () => {
    const recorder = makeRecorder();
    const taskSessionStore = {
      listTaskLinks: jest.fn().mockReturnValue([]),
      getOrganization: jest.fn().mockImplementation(() => {
        throw new Error('sqlite connection closed');
      }),
    };
    const onTaskCreated = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID),
      recorder,
      taskSessionStore,
    );

    await expect(
      fire(onTaskCreated, { taskId: TASK_ID }),
    ).resolves.toBeUndefined();
    expect(recorder.linkTask).not.toHaveBeenCalled();
  });

  it('does not fail task creation when the recorder throws (B3)', async () => {
    const recorder = makeRecorder();
    recorder.linkTask.mockImplementation(() => {
      throw new Error('recorder unavailable');
    });
    const taskSessionStore = {
      listTaskLinks: jest.fn().mockReturnValue([]),
      getOrganization: jest
        .fn()
        .mockReturnValue({ worktreePath: WORKTREE_ROOT, branch: 'feat/x' }),
    };
    const onTaskCreated = getOnTaskCreated(
      makeCallerSessionManager(SDK_ID),
      recorder,
      taskSessionStore,
    );

    await expect(
      fire(onTaskCreated, { taskId: TASK_ID }),
    ).resolves.toBeUndefined();
  });

  describe('getSessionWorktree binding (D15, 0f.7)', () => {
    type Lookup = (
      callerSessionId: string | undefined,
    ) => Promise<string | null>;

    function getSessionWorktree(
      sessionManager: ReturnType<typeof makeSessionManager>,
      taskSessionStore: Parameters<typeof getOnTaskCreated>[2],
      liveChatSessions?: LiveChatSessionResolver,
      sessionMetadata: SessionMetadataReader = {
        get: async (sessionId) =>
          sessionId === SDK_ID ? { workspaceId: MAIN_ROOT } : null,
      },
    ): Lookup {
      getOnTaskCreated(
        sessionManager,
        makeRecorder(),
        taskSessionStore,
        liveChatSessions,
        sessionMetadata,
      );
      const deps = jest
        .mocked(namespaceBuilders.buildTasksNamespace)
        .mock.calls.at(-1)?.[0] as { getSessionWorktree?: Lookup } | undefined;
      const lookup = deps?.getSessionWorktree;
      if (!lookup) throw new Error('getSessionWorktree was not wired');
      return lookup;
    }

    function lookUp(
      lookup: Lookup,
      callerSessionId?: string,
    ): Promise<string | null> {
      return runWithMcpRequestContext({ callerSessionId: TAB_ID }, () =>
        lookup(callerSessionId),
      );
    }

    it('reads the caller canonical session row under the normalized session root', async () => {
      const taskSessionStore = {
        listTaskLinks: jest.fn().mockReturnValue([]),
        getOrganization: jest
          .fn()
          .mockReturnValue({ worktreePath: WORKTREE_ROOT }),
      };
      const lookup = getSessionWorktree(
        makeCallerSessionManager(SDK_ID),
        taskSessionStore,
      );

      await expect(lookUp(lookup, TAB_ID)).resolves.toBe(WORKTREE_ROOT);
      await expect(lookUp(lookup)).resolves.toBe(WORKTREE_ROOT);
      expect(taskSessionStore.getOrganization).toHaveBeenCalledWith(
        normalizeWorkspaceRoot(MAIN_ROOT),
        SDK_ID,
      );
      expect(taskSessionStore.getOrganization).not.toHaveBeenCalledWith(
        expect.anything(),
        TAB_ID,
      );
    });

    it('returns null when the session has no worktree row', async () => {
      const lookup = getSessionWorktree(makeCallerSessionManager(SDK_ID), {
        listTaskLinks: jest.fn().mockReturnValue([]),
        getOrganization: jest.fn().mockReturnValue(null),
      });
      await expect(lookUp(lookup, TAB_ID)).resolves.toBeNull();
    });

    it('reads a canonical native session link from its own workspace while another is active', async () => {
      const nativeSessionId = 'codex-task-create-thread';
      const sessionRoot = 'D:\\Native-Workspace';
      const getOrganization = jest.fn((root: string, sessionId: string) =>
        root === normalizeWorkspaceRoot(sessionRoot) &&
        sessionId === nativeSessionId
          ? { worktreePath: WORKTREE_ROOT }
          : null,
      );
      const resolve = jest.fn().mockReturnValue({
        kind: 'resolved',
        session: {
          runtime: 'codex-app-server',
          sessionId: nativeSessionId,
          workspaceRoot: sessionRoot,
        },
      });
      const lookup = getSessionWorktree(
        makeSessionManager(),
        { listTaskLinks: jest.fn().mockReturnValue([]), getOrganization },
        { resolve },
        { get: async () => ({ workspaceId: sessionRoot }) },
      );

      await expect(
        runWithMcpRequestContext({ callerSessionId: nativeSessionId }, () =>
          lookup(undefined),
        ),
      ).resolves.toBe(WORKTREE_ROOT);
      expect(resolve).toHaveBeenCalledWith(nativeSessionId);
      expect(getOrganization).toHaveBeenCalledTimes(1);
      expect(getOrganization).toHaveBeenCalledWith(
        normalizeWorkspaceRoot(sessionRoot),
        nativeSessionId,
      );
    });

    it.each([
      { state: 'linked to a sibling worktree', worktreePath: WORKTREE_ROOT },
      { state: 'unlinked', worktreePath: null },
      {
        state: 'linked to the default root',
        worktreePath: 'D:\\Work\\Project',
      },
    ])(
      'reads the persisted Windows partition when a resumed provider caller is $state',
      async ({ worktreePath }) => {
        const storedRoot = 'D:\\Work\\Project';
        const liveRoot = 'd:/work/project';
        const nativeSessionId = 'resumed-provider-session';
        const partition = normalizeWorkspaceRoot(storedRoot);
        const getOrganization = jest.fn((root: string, sessionId: string) =>
          root === partition && sessionId === nativeSessionId && worktreePath
            ? { worktreePath }
            : null,
        );
        const get = jest.fn().mockResolvedValue({ workspaceId: storedRoot });
        const lookup = getSessionWorktree(
          makeSessionManager(),
          { listTaskLinks: jest.fn().mockReturnValue([]), getOrganization },
          {
            resolve: () => ({
              kind: 'resolved',
              session: {
                runtime: 'provider-session',
                sessionId: nativeSessionId,
                workspaceRoot: liveRoot,
              },
            }),
          },
          { get },
        );

        const platform = process.platform;
        Object.defineProperty(process, 'platform', { value: 'win32' });
        try {
          await expect(lookUp(lookup, TAB_ID)).resolves.toBe(worktreePath);
        } finally {
          Object.defineProperty(process, 'platform', { value: platform });
        }
        expect(get).toHaveBeenCalledWith(nativeSessionId);
        expect(getOrganization).toHaveBeenCalledTimes(1);
        expect(getOrganization).toHaveBeenCalledWith(
          partition,
          nativeSessionId,
        );
      },
    );

    it.each([
      { state: 'missing', metadata: null },
      { state: 'rootless', metadata: { workspaceId: ' ' } },
      {
        state: 'for another workspace',
        metadata: { workspaceId: WORKTREE_ROOT },
      },
    ])(
      'fails closed when persisted caller metadata is $state',
      async ({ metadata }) => {
        const getOrganization = jest.fn().mockReturnValue(null);
        const lookup = getSessionWorktree(
          makeCallerSessionManager(SDK_ID),
          { listTaskLinks: jest.fn().mockReturnValue([]), getOrganization },
          undefined,
          { get: async () => metadata },
        );

        await expect(lookUp(lookup, TAB_ID)).rejects.toThrow(
          'Could not verify the caller session organization partition',
        );
        expect(getOrganization).not.toHaveBeenCalled();
      },
    );

    it('fails closed when a resolved native session has no host-attributed workspace', async () => {
      const getOrganization = jest.fn().mockReturnValue(null);
      const lookup = getSessionWorktree(
        makeSessionManager(),
        { listTaskLinks: jest.fn().mockReturnValue([]), getOrganization },
        {
          resolve: () => ({
            kind: 'resolved',
            session: {
              runtime: 'codex-app-server',
              sessionId: 'codex-task-create-thread',
              cwd: WORKTREE_ROOT,
            },
          }),
        },
      );

      await expect(lookUp(lookup, TAB_ID)).rejects.toThrow(
        'Could not resolve the caller session workspace',
      );
      expect(getOrganization).not.toHaveBeenCalled();
    });

    it('returns null when the store is unbound (VS Code / CLI)', async () => {
      const lookup = getSessionWorktree(
        makeCallerSessionManager(SDK_ID),
        undefined,
      );
      await expect(lookUp(lookup, TAB_ID)).resolves.toBeNull();
    });

    it('allows a sessionless request but refuses a raw id without authenticated attribution', async () => {
      const taskSessionStore = {
        listTaskLinks: jest.fn().mockReturnValue([]),
        getOrganization: jest.fn().mockReturnValue(null),
      };
      const lookup = getSessionWorktree(
        makeCallerSessionManager(SDK_ID),
        taskSessionStore,
      );

      await runWithMcpRequestContext({}, async () => {
        await expect(lookup(undefined)).resolves.toBeNull();
        await expect(lookup(TAB_ID)).rejects.toThrow(
          'Could not attribute the caller',
        );
      });
      expect(taskSessionStore.getOrganization).not.toHaveBeenCalled();
    });

    it.each([
      {
        state: 'throws',
        resolve: () => {
          throw new Error('live session registry unavailable');
        },
      },
      {
        state: 'is ambiguous',
        resolve: () => ({ kind: 'ambiguous' }) as const,
      },
      {
        state: 'returns a provisional session',
        resolve: () =>
          ({
            kind: 'resolved',
            session: {
              runtime: 'claude-sdk',
              sessionId: TAB_ID,
              tabId: TAB_ID,
              sessionIdIsProvisional: true,
            },
          }) as const,
      },
    ])(
      'fails closed when live caller resolution $state',
      async ({ resolve }) => {
        const taskSessionStore = {
          listTaskLinks: jest.fn().mockReturnValue([]),
          getOrganization: jest.fn().mockReturnValue(null),
        };
        const lookup = getSessionWorktree(
          makeCallerSessionManager(SDK_ID),
          taskSessionStore,
          { resolve },
        );

        await expect(lookUp(lookup, TAB_ID)).rejects.toThrow(
          'Could not attribute the caller',
        );
        await expect(lookUp(lookup)).rejects.toThrow(
          'Could not attribute the caller',
        );
        expect(taskSessionStore.getOrganization).not.toHaveBeenCalled();
      },
    );

    it('propagates bound-store failures so the D15 guard fails closed', async () => {
      const lookup = getSessionWorktree(makeCallerSessionManager(SDK_ID), {
        listTaskLinks: jest.fn().mockReturnValue([]),
        getOrganization: jest.fn().mockImplementation(() => {
          throw new Error('sqlite connection closed');
        }),
      });
      await expect(lookUp(lookup, TAB_ID)).rejects.toThrow(
        'sqlite connection closed',
      );
    });
  });

  describe('DESKTOP_CAPABILITIES_TOKEN container resolution', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    it('passes undefined when DESKTOP_CAPABILITIES_TOKEN is not registered and resolves it when registered', () => {
      const builderNoToken = buildTestBuilder(
        makeRawWorkspaceProvider(),
        makeSessionManager(),
      );
      builderNoToken.build();
      expect(jest.mocked(buildDesktopNamespace)).toHaveBeenCalledWith({
        capabilities: undefined,
      });

      const fakeCapabilities = { getCapabilities: jest.fn() };
      const isRegistered = jest.fn(
        (token: symbol, recursive?: boolean) =>
          recursive === true && token === DESKTOP_CAPABILITIES_TOKEN,
      );
      const resolve = jest.fn(() => fakeCapabilities);
      const builderWithToken = buildTestBuilder(
        makeRawWorkspaceProvider(),
        makeSessionManager(),
      );
      Object.assign(builderWithToken, {
        container: { isRegistered, resolve },
      });
      builderWithToken.build();

      expect(isRegistered).toHaveBeenCalledWith(
        DESKTOP_CAPABILITIES_TOKEN,
        true,
      );
      expect(resolve).toHaveBeenCalledWith(DESKTOP_CAPABILITIES_TOKEN);
      expect(jest.mocked(buildDesktopNamespace)).toHaveBeenLastCalledWith({
        capabilities: fakeCapabilities,
      });
    });
  });
});
