/**
 * SessionSpawnerService (TASK_2026_584, Task 5.4).
 *
 * Real: the child registry, the unattended policy registry and the three SDK
 * event registries (driven by hand). Fake: the agent adapter (pattern
 * `peer-session-messenger.service.spec.ts`), the host port, the provisioner,
 * the notifier, turn state, lifecycle, transcript reader, MCP status and the
 * root registrar.
 */
import 'reflect-metadata';
import { AgentSpawnEnvironment } from '../cli-agents/agent-spawn-environment.service';
import { ampleFreeMemory } from '../__fixtures__/memory-probe';
// One factory for every spec that imports this file. `realpath` stays an
// identity so attach checks do not depend on a real worktree. `access` stays
// real unless a suite sets `sessionSpawnerFsAccess.current` (succession and
// start-guard): a second `jest.mock` in those files would replace this factory.
jest.mock('node:fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  const accessHolder = jest.requireActual<
    typeof import('./__fixtures__/session-spawner-fs-access')
  >('./__fixtures__/session-spawner-fs-access');
  const carrierKind = (path: Parameters<typeof actual.stat>[0]) =>
    accessHolder.sessionSpawnerFsKind.current?.(path) ??
    (/[\\/]specs[\\/]TASK_2026_(584|001)[\\/]task\.md$/.test(String(path))
      ? 'file'
      : undefined);
  return {
    ...actual,
    readFile: jest.fn(actual.readFile),
    lstat: (path: string) => {
      const kind = carrierKind(join(String(path), 'task.md'));
      if (kind && kind !== 'missing')
        return Promise.resolve({ isDirectory: () => true });
      return actual.lstat(path);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const kind = carrierKind(args[0]);
      if (kind === 'missing') throw new Error('ENOENT');
      if (!kind) return actual.open(...args);
      return {
        stat: async () => ({ isFile: () => kind === 'file' }),
        readFile: async () =>
          '---\ntitle: Existing task\nstatus: backlog\n---\n',
        close: async (): Promise<void> => undefined,
      };
    },
    realpath: jest.fn(async (path: string) => path),
    access: (path: Parameters<typeof actual.access>[0]) => {
      const override = accessHolder.sessionSpawnerFsAccess.current;
      if (override) return override(path);
      return actual.access(path);
    },
  };
});
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import {
  sessionSpawnerFsAccess,
  sessionSpawnerFsKind,
} from './__fixtures__/session-spawner-fs-access';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'path';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import {
  SDK_TOKENS,
  CodexChatAdapter,
  SessionLifecycleManager,
  SessionTurnStateRegistry,
  SessionToolDispositionRegistry,
  SdkAdapterEvents,
  SessionAdmissionRefusedError,
  SessionEndCallbackRegistry,
  SessionIdResolvedCallbackRegistry,
  UnattendedSessionPolicyRegistry,
  type PermissionPromptLifecycleEvent,
  type PermissionPromptLifecycleListener,
  type SdkAdapterTurnEndedEvent,
} from '@ptah-extension/agent-sdk';
import {
  formatProviderHang,
  type AgentProcessInfo,
  type HeldPeerMessagesDropped,
  type PermissionLevel,
  type SessionEndCause,
  type SessionTurnPhase,
  parseLaneEnvelope,
} from '@ptah-extension/shared';
import { resolveWorktreePath, type Logger } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { SessionChildRegistry } from './session-child.registry';
import {
  SESSION_CHILD_GRACE_MS,
  SessionSpawnerService,
  resolveChildPaths,
} from './session-spawner.service';
import type {
  SessionChildCompletionDelivery,
  SessionChildCompletionEnvelope,
  SessionChildCompletionSubject,
  SessionChildSettle,
  SessionChildStartRequest,
  SessionChildStartupUpdate,
} from './session-spawner.port';
import { buildSessionChildCompletionEnvelope } from '../cli-agents/lane-completion-notifier.service';
import type {
  ChildChatSessionStartInput,
  IChildChatSessionHost,
  WatchdogRecoveryInput,
  WatchdogRecoveryOutcome,
} from './child-chat-session-host.port';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import { SessionHandoffService } from './session-handoff.service';
import { SessionHandoffAckStore } from './session-handoff-ack.store';
/** In-memory storage for the handoff acknowledgement store. */
function memoryAckStorage() {
  const stored = new Map<string, unknown>();
  return {
    get: <T>(key: string) => stored.get(key) as T | undefined,
    update: async (key: string, value: unknown) => {
      stored.set(key, value);
    },
    keys: () => [...stored.keys()],
  };
}
export const PARENT = '11111111-2222-4333-8444-555555555555';
const PARENT_SDK = '22222222-3333-4444-8555-666666666666';
const PARENT_NEW_TAB = '33333333-4444-4555-8666-777777777777';
const OTHER = '44444444-5555-4666-8777-888888888888';
const CHILD_SDK = '55555555-6666-4777-8888-999999999999';
const ROOT = resolve('/repo');
const BRANCH = 'feat/child-1';
const WORKTREE = resolveWorktreePath(ROOT, BRANCH);
const SHA = 'b'.repeat(40);
const PROVISIONED_AT = Date.UTC(2026, 9, 1, 12, 0, 0);
function envelope(
  turn: number,
  cause?: SessionEndCause,
): SessionChildCompletionEnvelope {
  return {
    childSessionId: 'child',
    turn,
    verdict: 'unverified',
    text: `<agent-lane-completed turn="${turn}"/>`,
    ...(cause ? { cause } : {}),
  };
}
export function makeHarness(
  options: {
    root?: string;
    config?: Record<string, unknown>;
    closer?: { close: jest.Mock };
    /** `null` builds the spawner with no recorder bound (VS Code). */
    recorder?: { recordAgentStartedSession: jest.Mock } | null;
    memoryProbe?: () => number;
    globalStoragePath?: string;
    wasStoppedSince?: IChildChatSessionHost['wasStoppedSince'];
    /** Keeps the child limit; absent builds a stub, `null` builds none. */
    metadataStore?: {
      setChildLimit: jest.Mock;
      get: jest.Mock;
      setChildUserLevel?: jest.Mock;
      narrowChildLevel?: jest.Mock;
    } | null;
  } = {},
) {
  const logger = createMockLogger() as unknown as Logger;
  const registry = new SessionChildRegistry();
  const policies = new UnattendedSessionPolicyRegistry();
  const dispositions = new SessionToolDispositionRegistry();
  const adapterEvents = new SdkAdapterEvents(logger);
  const idResolved = new SessionIdResolvedCallbackRegistry(logger);
  const sessionEnd = new SessionEndCallbackRegistry(logger);
  const permissionListeners = new Set<PermissionPromptLifecycleListener>();
  const permissions = {
    onPromptLifecycle: (listener: PermissionPromptLifecycleListener) => {
      permissionListeners.add(listener);
      return () => permissionListeners.delete(listener);
    },
  };
  const active = new Set<string>([PARENT]);
  const nativeIds = new Set<string>();
  const heldDropListeners = new Set<(event: HeldPeerMessagesDropped) => void>();
  const adapter = {
    queuedInputCount: jest.fn((_sessionId: string) => 0),
    isSessionActive: jest.fn((id: string) => active.has(id)),
    resolveLiveSessionId: jest.fn((id: string) =>
      nativeIds.has(id) ? id : undefined,
    ),
    /** Live level of a native (Codex or provider-session) chat. */
    getPermissionLevel: jest.fn(
      (_id: string): PermissionLevel | undefined => undefined,
    ),
    sendMessageToSession: jest.fn().mockResolvedValue(undefined),
    claimHeldPeerMessages: jest.fn().mockReturnValue([]),
    onHeldPeerMessagesDropped: jest.fn(
      (listener: (event: HeldPeerMessagesDropped) => void) => {
        heldDropListeners.add(listener);
        return () => heldDropListeners.delete(listener);
      },
    ),
    interruptCurrentTurn: jest.fn().mockResolvedValue(true),
    // A parent-stop interrupt ends the session, as the Codex adapter now does.
    interruptSession: jest.fn(async (id: string, _cause?: string) => {
      active.delete(id);
    }),
    endSession: jest.fn((id: string) => {
      active.delete(id);
    }),
  };
  const host = {
    wasStoppedSince: options.wasStoppedSince,
    recoverAfterWatchdogStop: jest.fn(
      async (
        input: WatchdogRecoveryInput,
      ): Promise<WatchdogRecoveryOutcome> => {
        active.add(input.tabId);
        return { recovered: true };
      },
    ),
    listChildModels: jest.fn(async () => ['claude-haiku-4', 'claude-opus-4']),
    resolveChildModel: jest.fn(
      async ({
        model,
      }: {
        model: string;
      }): ReturnType<IChildChatSessionHost['resolveChildModel']> => ({
        accepted: true,
        resolvedModel: model,
      }),
    ),
    startChildSession: jest.fn(async (input: ChildChatSessionStartInput) => {
      active.add(input.tabId);
      return { started: true as const, uiAnnounced: true };
    }),
    startHandoffSession: jest.fn(async () => ({
      started: true as const,
      uiAnnounced: true,
    })),
    isNamedAccountParent: jest.fn(async () => false),
  };
  const provisioner = {
    create: jest.fn(
      async (
        root: string,
        branch: string,
        _base?: string,
        _signal?: AbortSignal,
        onLeaseAcquired?: () => void,
        _childStartId?: string,
      ) => {
        onLeaseAcquired?.();
        jest.setSystemTime(PROVISIONED_AT);
        return {
          ok: true as const,
          worktree: {
            root,
            branch,
            worktreePath: resolveWorktreePath(root, branch),
            baseSha: SHA,
          },
        };
      },
    ),
    attach: jest.fn(
      async (root: string, branch: string, worktreePath: string) => ({
        ok: true as const,
        worktree: { root, branch, worktreePath, baseSha: SHA, owned: false },
      }),
    ),
    reconcile: jest.fn().mockResolvedValue({ kind: 'liveness-unknown' }),
    commitCheckout: jest.fn().mockResolvedValue(undefined),
    rollback: jest.fn().mockResolvedValue([
      { step: 'remove-worktree', ok: true },
      { step: 'delete-branch', ok: true },
    ]),
  };
  const notifier = {
    signalSessionChild: jest.fn(
      async (
        _subject: unknown,
        settle: { turn: number; cause?: SessionEndCause },
      ) =>
        ({
          delivered: true,
          parentSessionId: PARENT,
          envelope: envelope(settle.turn, settle.cause),
        }) as SessionChildCompletionDelivery,
    ),
  };
  const environment = {
    scopedWorkspaceRoot: jest.fn(
      () => (options.root ?? ROOT) as string | undefined,
    ),
  };
  const lanes: AgentProcessInfo[] = [];
  const agents = {
    stop: jest.fn().mockResolvedValue(undefined),
    listTrackedAgents: jest.fn(() => lanes),
    adoptLanes: jest.fn(
      (_fromIds: readonly string[], _toSessionId: string) => [] as string[],
    ),
    settleLaneAdoption: jest.fn(),
  };
  const lifecycleIds = new Map<string, string | null>([[PARENT, PARENT_SDK]]);
  /** The parent record's live level; what the autopilot toggle rewrites. */
  const parentLevel: { value: PermissionLevel } = { value: 'yolo' };
  const readLiveWork = jest.fn<readonly string[] | undefined, []>(() => []);
  const queryRecords = new Map<
    string,
    {
      tabId: string;
      token: string;
      nativeTurnActive: boolean;
      abortController: AbortController;
      query: object;
      activityHold: { readLiveWork: typeof readLiveWork };
    }
  >();
  const lifecycle = {
    find: jest.fn((id: string) => {
      if (
        !lifecycleIds.has(id) &&
        !(active.has(id) && registry.isChild(id)) &&
        !queryRecords.has(id)
      )
        return undefined;
      const record = queryRecords.get(id) ?? {
        tabId: id,
        token: id,
        nativeTurnActive: false,
        abortController: new AbortController(),
        query: {},
        activityHold: { readLiveWork },
      };
      queryRecords.set(id, record);
      return Object.assign(record, {
        realSessionId:
          lifecycleIds.get(id) ?? registry.get(id)?.sdkSessionId ?? null,
        permissionLevel: parentLevel.value,
      });
    }),
    endSessionIfTokenMatches: jest.fn(
      async (id: string, _token: string, cause: string) => {
        await adapter.interruptSession(id, cause);
        return true;
      },
    ),
  };
  const phases = new Map<string, SessionTurnPhase>();
  /** Turn-state revision per session; the spawner's settle dedupe key. */
  const revisions = new Map<string, number>();
  /** Live background tasks per session, as `background_tasks_changed` sets them. */
  const liveBackgroundTasks = new Map<string, { taskId: string }[]>();
  const generatingListeners = new Set<() => void>();
  const turnState = {
    get: jest.fn((id: string) => {
      const phase = phases.get(id);
      const backgroundTasks = liveBackgroundTasks.get(id);
      if (!phase && !backgroundTasks) return undefined;
      return {
        phase,
        revision: revisions.get(id),
        backgroundTasks: backgroundTasks ?? [],
      };
    }),
    onGeneratingChange: jest.fn((listener: () => void) => {
      generatingListeners.add(listener);
      return () => generatingListeners.delete(listener);
    }),
  };
  /** A turn starts in the child tab: the phase changes and listeners fire. */
  const startGenerating = (id: string): void => {
    phases.set(id, 'generating');
    for (const listener of [...generatingListeners]) listener();
  };
  const transcripts = { read: jest.fn().mockResolvedValue('') };
  const config = options.config ?? {};
  const workspace = {
    getConfiguration: jest.fn(
      <T>(_section: string, key: string, fallback?: T) =>
        (key in config ? config[key] : fallback) as T,
    ),
    getWorkspaceFolders: jest.fn(() => [options.root ?? ROOT]),
  };
  const lines: string[] = [];
  const output = { appendLine: jest.fn((line: string) => lines.push(line)) };
  const mcpStatus = { getPort: jest.fn((): number | null => 4321) };
  const registrar = {
    retainRoot: jest.fn().mockResolvedValue({ registered: true }),
    releaseRoot: jest.fn().mockResolvedValue(undefined),
  };
  const recorder =
    'recorder' in options
      ? (options.recorder ?? null)
      : { recordAgentStartedSession: jest.fn() };
  const sessionBudget = { release: jest.fn() };
  /** A real child container holding `hostValue` (none when `null`). */
  const containerWith = (hostValue: unknown): DependencyContainer => {
    const scope = rootContainer.createChildContainer();
    scope.registerInstance(
      SDK_TOKENS.SDK_SESSION_TOOL_DISPOSITION,
      dispositions,
    );
    if (options.closer) {
      scope.register(CLI_AGENT_RUNTIME_TOKENS.HANDOFF_PREDECESSOR_CLOSER, {
        useValue: options.closer,
      });
    }
    if (hostValue !== null) {
      scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_CHAT_SESSION_HOST, {
        useValue: hostValue,
      });
    }
    return scope;
  };
  const build = (
    overrides: {
      host?: unknown;
      mcpStatus?: unknown;
      container?: DependencyContainer | null;
      router?: unknown;
      backgroundUse?: unknown;
    } = {},
  ) =>
    new SessionSpawnerService(
      registry,
      provisioner as never,
      notifier as never,
      environment as never,
      agents as never,
      policies,
      adapterEvents,
      idResolved,
      sessionEnd,
      permissions as never,
      lifecycle as never,
      turnState as never,
      transcripts,
      workspace as never,
      output as never,
      adapter as never,
      'container' in overrides
        ? (overrides.container ?? null)
        : containerWith('host' in overrides ? overrides.host : host),
      ('mcpStatus' in overrides ? overrides.mcpStatus : mcpStatus) as never,
      registrar,
      recorder as never,
      sessionBudget,
      logger,
      ('router' in overrides ? overrides.router : null) as never,
      options.memoryProbe ?? ampleFreeMemory,
      options.globalStoragePath
        ? { globalStoragePath: options.globalStoragePath }
        : null,
      (options.metadataStore === undefined
        ? {
            get: jest.fn().mockResolvedValue(null),
            setChildUserLevel: jest.fn().mockResolvedValue('written'),
            narrowChildLevel: jest.fn().mockResolvedValue('written'),
            setChildLimit: jest.fn().mockResolvedValue('written'),
          }
        : options.metadataStore) as never,
      overrides.backgroundUse as never,
    );
  const scope = containerWith(host);
  const spawner = build({ container: scope });
  const request = (
    overrides: Partial<SessionChildStartRequest> = {},
  ): SessionChildStartRequest => ({
    callerSessionId: PARENT,
    task: 'Fix the parser',
    branch: BRANCH,
    label: 'parser fix',
    ...overrides,
  });
  async function startChild(overrides: Partial<SessionChildStartRequest> = {}) {
    const result = await spawner.start(request(overrides));
    if (!result.ok)
      throw new Error(`start refused: ${result.refusal} ${result.detail}`);
    if (!('child' in result)) throw new Error('expected a child start');
    return result.child;
  }
  function turnEnded(
    sessionId: string,
    overrides: Partial<SdkAdapterTurnEndedEvent> = {},
  ): void {
    adapterEvents.emitTurnEnded({
      sessionId,
      cwd: WORKTREE,
      lastAssistantMessage: 'done',
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: null,
      timestamp: 1000,
      ...overrides,
    });
  }
  /**
   * Bind a fresh SDK id to a child: it ran its first turn, so the first-turn
   * watchdog and the failed-start path of a session end leave it alone.
   */
  function markRan(childSessionId: string): void {
    idResolved.notifyAll({
      tabId: childSessionId,
      realSessionId: randomUUID(),
      timestamp: 1,
    });
  }
  function emitPermission(event: PermissionPromptLifecycleEvent): void {
    for (const listener of permissionListeners) listener(event);
  }
  return {
    spawner,
    scope,
    build,
    containerWith,
    registry,
    policies,
    dispositions,
    adapterEvents,
    idResolved,
    sessionEnd,
    permissionListeners,
    active,
    nativeIds,
    heldDropListeners,
    adapter,
    host,
    provisioner,
    notifier,
    environment,
    lanes,
    agents,
    lifecycle,
    queryRecords,
    readLiveWork,
    lifecycleIds,
    parentLevel,
    phases,
    revisions,
    liveBackgroundTasks,
    startGenerating,
    transcripts,
    workspace,
    lines,
    mcpStatus,
    registrar,
    recorder,
    sessionBudget,
    logger,
    request,
    startChild,
    turnEnded,
    emitPermission,
    markRan,
  };
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
beforeEach(() => {
  jest.useFakeTimers({ now: Date.UTC(2026, 9, 1, 11, 0, 0) });
});
describe('registered same-task attach', () => {
  it('starts an ordinary child without a phase when none is requested', async () => {
    const h = makeHarness();
    const result = await h.spawner.start(h.request());
    expect(result.ok).toBe(true);
    expect(h.host.startChildSession.mock.calls[0][0].phase).toBeUndefined();
    h.spawner.dispose();
  });
  it('delivers resolved phase discipline and skill text once through SDK options', async () => {
    const h = makeHarness();
    h.host.startChildSession.mockImplementationOnce(async () => ({
      started: true as const,
      uiAnnounced: true,
      toolProfileApplied: true,
    }));
    const definition = {
      version: 1 as const,
      kind: 'implement' as const,
      input: ['task'],
      deliverable: ['change'],
      verdict: ['done'],
      acceptanceStep: ['check'],
      requiredCapabilities: [],
      machineCapabilities: [],
      toolProfile: { disallowedTools: ['Bash'], permission: 'allow' as const },
      discipline: {
        method: 'Follow the plan.',
        outputContract: 'Commit.',
        returnValue: 'Code.',
        refusals: 'Report.',
        escalationProtocol: 'Ask.',
      },
    };
    const started = await h.spawner.start(
      h.request({
        phase: {
          version: 1,
          kind: 'implement',
          text: 'Phase discipline: follow the plan.',
          definition,
          toolProfile: definition.toolProfile,
        },
        skills: [{ name: 'coding', text: 'Run focused checks.' }],
      }),
    );
    if (started.ok) {
      expect(
        h.registry.get(started.child.childSessionId)?.toolProfileApplied,
      ).toBe(true);
    } else {
      throw new Error(`Child start failed: ${started.refusal}`);
    }
    expect(h.host.startChildSession.mock.calls[0][0].prompt).not.toContain(
      'Phase discipline: follow the plan.',
    );
    expect(h.host.startChildSession.mock.calls[0][0].phase).toMatchObject({
      kind: 'implement',
      toolProfile: { disallowedTools: ['Bash'] },
    });
    expect(h.host.startChildSession.mock.calls[0][0].phase?.skills).toEqual([
      { name: 'coding', text: 'Run focused checks.' },
    ]);
    h.spawner.dispose();
  });
  it('refuses a path-only skill outside the workspace', async () => {
    const h = makeHarness();
    const directory = mkdtempSync(join(tmpdir(), 'ptah-skill-'));
    const skillPath = join(directory, 'SKILL.md');
    try {
      writeFileSync(skillPath, 'Run the focused check.');
      const result = await h.spawner.start(
        h.request({ skills: [{ name: 'coding', path: skillPath }] }),
      );
      expect(result).toMatchObject({ ok: false, refusal: 'invalid-arguments' });
      expect(h.host.startChildSession).not.toHaveBeenCalled();
    } finally {
      h.spawner.dispose();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it('reads a relative skill inside the workspace', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ptah-skill-root-'));
    const h = makeHarness({ root: directory });
    try {
      writeFileSync(join(directory, 'SKILL.md'), 'Run focused checks.');
      const request = h.request({
        skills: [{ name: 'coding', path: 'SKILL.md' }],
      });
      const [result, joined] = await Promise.all([
        h.spawner.start(request),
        h.spawner.start(request),
      ]);
      expect(result.ok).toBe(true);
      expect(joined.ok).toBe(true);
      if (result.ok && joined.ok) {
        expect(joined.child.childSessionId).toBe(result.child.childSessionId);
        expect([result.alreadyExists, joined.alreadyExists]).toContain(true);
      }
      expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
      expect(h.host.startChildSession.mock.calls[0][0].prompt).toContain(
        'Run focused checks.',
      );
    } finally {
      h.spawner.dispose();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it('joins a task retry after its skill file was removed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ptah-skill-retry-'));
    const h = makeHarness({ root });
    const skill = join(root, 'SKILL.md');
    try {
      writeFileSync(skill, 'Run focused checks.');
      const request = h.request({
        taskId: 'TASK_2026_001',
        skills: [{ name: 'coding', path: 'SKILL.md' }],
      });
      const first = await h.spawner.start(request);
      if (!first.ok) throw new Error(first.detail);
      rmSync(skill);
      await expect(h.spawner.start(request)).resolves.toMatchObject({
        ok: true,
        alreadyExists: true,
        child: { childSessionId: first.child.childSessionId },
      });
      expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
    } finally {
      h.spawner.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('refuses admission when the parent ends during a skill read', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ptah-ended-skill-parent-'));
    const h = makeHarness({ root: directory });
    try {
      writeFileSync(join(directory, 'SKILL.md'), 'Run focused checks.');
      let finishRead!: (text: string) => void;
      const reading = new Promise<string>((resolve) => {
        finishRead = resolve;
      });
      let enteredRead!: () => void;
      const entered = new Promise<void>((resolve) => {
        enteredRead = resolve;
      });
      jest.mocked(readFile).mockImplementationOnce(() => {
        enteredRead();
        return reading;
      });
      const start = h.spawner.start(
        h.request({ skills: [{ name: 'coding', path: 'SKILL.md' }] }),
      );
      await entered;
      h.active.delete(PARENT);
      h.sessionEnd.notifyAll({
        sessionId: PARENT,
        workspaceRoot: directory,
        cause: 'user-stop',
      });
      finishRead('Run focused checks.');
      await expect(start).resolves.toMatchObject({
        ok: false,
        refusal: 'unattributed-caller',
      });
      expect(h.provisioner.create).not.toHaveBeenCalled();
      expect(h.host.startChildSession).not.toHaveBeenCalled();
    } finally {
      h.spawner.dispose();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('refuses an unavailable skill path before host dispatch', async () => {
    const h = makeHarness();
    const skillPath = join(ROOT, `missing-skill-${randomUUID()}.md`);
    const result = await h.spawner.start(
      h.request({ skills: [{ name: 'coding', path: skillPath }] }),
    );
    expect(result).toMatchObject({
      ok: false,
      refusal: 'invalid-arguments',
      detail: expect.stringContaining('Skill coding delivery unavailable'),
    });
    expect(h.host.startChildSession).not.toHaveBeenCalled();
    expect(h.provisioner.create).not.toHaveBeenCalled();
    h.spawner.dispose();
  });
  it.each([
    { taskId: 'TASK_SOURCE' },
    { taskFolder: '.ptah/specs/TASK_SOURCE' },
  ])(
    'requires a valid task in the source and fresh checkout for %o',
    async (reference) => {
      const root = mkdtempSync(join(tmpdir(), 'ptah-task-source-'));
      const folder = join(root, '.ptah', 'specs', 'TASK_SOURCE');
      const carrier = join(folder, 'task.md');
      const h = makeHarness({ root });
      const start = () => h.spawner.start(h.request(reference));
      const refusal = {
        ok: false,
        refusal: 'invalid-arguments',
        detail: expect.stringMatching(/task\.md.*repair/),
      };
      try {
        await expect(start()).resolves.toMatchObject({
          ...refusal,
          detail: expect.stringMatching(/task\.md.*ptah_task_create/),
        });
        expect(existsSync(folder)).toBe(false);
        const sibling = join(root, '.ptah', 'specs', 'SIBLING');
        mkdirSync(sibling, { recursive: true });
        writeFileSync(
          join(sibling, 'task.md'),
          '---\ntitle: Sibling\nstatus: backlog\n---\n',
        );
        jest
          .mocked(realpath)
          .mockImplementation(async (path) =>
            String(path) === folder ? sibling : String(path),
          );
        await expect(start()).resolves.toMatchObject(refusal);
        jest.mocked(realpath).mockImplementation(async (path) => String(path));
        mkdirSync(carrier, { recursive: true });
        await expect(start()).resolves.toMatchObject(refusal);
        rmSync(carrier, { recursive: true });
        writeFileSync(
          carrier,
          '---\ntitle: Incomplete\nstatus: nonsense\n---\n',
        );
        await expect(start()).resolves.toMatchObject(refusal);
        expect(h.provisioner.create).not.toHaveBeenCalled();
        writeFileSync(
          carrier,
          '---\ntitle: Existing task\nstatus: backlog\n---\n',
        );
        await expect(start()).resolves.toMatchObject({
          ok: false,
          refusal: 'session-start-failed',
          detail: expect.stringContaining('no valid task.md for TASK_SOURCE'),
        });
        expect(h.provisioner.rollback).toHaveBeenCalledWith(
          expect.objectContaining({
            worktreePath: resolveWorktreePath(root, BRANCH),
          }),
        );
        expect(h.host.startChildSession).not.toHaveBeenCalled();

        const target = join(
          resolveWorktreePath(root, BRANCH),
          '.ptah',
          'specs',
          'TASK_SOURCE',
          'task.md',
        );
        sessionSpawnerFsKind.current = (path) =>
          String(path) === target ? 'file' : undefined;
        await expect(start()).resolves.toMatchObject({ ok: true });
        expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
        rmSync(carrier);
        await expect(start()).resolves.toMatchObject({
          ...refusal,
          detail: expect.stringMatching(/task\.md.*ptah_task_create/),
        });
        expect(h.provisioner.create).toHaveBeenCalledTimes(2);
      } finally {
        sessionSpawnerFsKind.current = null;
        jest.mocked(realpath).mockImplementation(async (path) => String(path));
        h.spawner.dispose();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
  it('refuses conflicting task references before provisioning', async () => {
    const h = makeHarness();
    const result = await h.spawner.start(
      h.request({
        taskId: 'TASK_2026_001',
        taskFolder: '.ptah/specs/TASK_2026_584',
      }),
    );
    expect(result).toMatchObject({ ok: false, refusal: 'invalid-arguments' });
    expect(h.provisioner.create).not.toHaveBeenCalled();
    h.spawner.dispose();
  });
  it('checks the canonical carrier even for a recorded task id', async () => {
    const h = makeHarness();
    const taskId = 'TASK_2026_584';
    const first = await h.startChild({ taskId });
    jest
      .mocked(realpath)
      .mockImplementation(async (path) =>
        String(path).endsWith(join('specs', taskId))
          ? join(WORKTREE, '.ptah', 'specs', 'OTHER')
          : String(path),
      );
    try {
      const result = await h.spawner.start(
        h.request({ taskId, attachToSessionId: first.childSessionId }),
      );
      expect(result).toMatchObject({
        ok: false,
        detail: expect.stringContaining('repair'),
      });
      expect(h.provisioner.attach).not.toHaveBeenCalled();
    } finally {
      jest.mocked(realpath).mockImplementation(async (path) => String(path));
      h.spawner.dispose();
    }
  });
  it('starts two separate sessions on one branch and worktree', async () => {
    const h = makeHarness();
    const first = await h.spawner.start(h.request({ taskId: 'TASK_2026_584' }));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = await h.spawner.start(
      h.request({
        taskId: 'TASK_2026_584',
        attachToSessionId: first.child.childSessionId,
      }),
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.child.childSessionId).not.toBe(first.child.childSessionId);
    expect(second.child.parentSessionId).toBe(PARENT);
    expect(second.child.worktreePath).toBe(first.child.worktreePath);
    expect(second.child.branch).toBe(first.child.branch);
    expect(h.provisioner.create).toHaveBeenCalledTimes(1);
    expect(h.provisioner.attach).toHaveBeenCalledTimes(1);
    expect(h.registry.findByCwd(first.child.worktreePath)?.childSessionId).toBe(
      first.child.childSessionId,
    );
    h.spawner.dispose();
  });
  it('refuses an attach retry with a different target ID', async () => {
    const h = makeHarness();
    const first = await h.spawner.start(h.request({ taskId: 'TASK_2026_584' }));
    if (!first.ok) throw new Error('first start failed');
    const attach = h.request({
      taskId: 'TASK_2026_584',
      attachToSessionId: first.child.childSessionId,
    });
    const second = await h.spawner.start(attach);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const wrongTarget = await h.spawner.start({
      ...attach,
      attachToSessionId: randomUUID(),
    });
    expect(wrongTarget).toMatchObject({
      ok: false,
      refusal: 'branch-exists',
      detail: expect.stringContaining('registered child'),
    });
    expect(h.host.startChildSession).toHaveBeenCalledTimes(2);
    h.spawner.dispose();
  });
  it('retains an attached worktree after host failure and rolls back an owned one', async () => {
    const h = makeHarness();
    const first = await h.spawner.start(h.request({ taskId: 'TASK_2026_584' }));
    if (!first.ok) throw new Error('first start failed');
    h.host.startChildSession.mockResolvedValueOnce({
      started: false,
      error: 'spawn failed',
    } as never);
    const attached = await h.spawner.start(
      h.request({
        taskId: 'TASK_2026_584',
        attachToSessionId: first.child.childSessionId,
      }),
    );
    expect(attached).toMatchObject({
      ok: false,
      refusal: 'session-start-failed',
    });
    expect(h.provisioner.rollback).not.toHaveBeenCalled();
    expect(h.registry.get(first.child.childSessionId)).toBeDefined();
    h.host.startChildSession.mockResolvedValueOnce({
      started: false,
      error: 'spawn failed',
    } as never);
    const owned = await h.spawner.start(h.request({ branch: 'feat/owned' }));
    expect(owned).toMatchObject({ ok: false, refusal: 'session-start-failed' });
    expect(h.provisioner.rollback).toHaveBeenCalledTimes(1);
    h.spawner.dispose();
  });
  it('refuses a different task or unrelated branch', async () => {
    const h = makeHarness();
    const first = await h.spawner.start(h.request({ taskId: 'TASK_2026_584' }));
    if (!first.ok) throw new Error('first start failed');
    h.active.add(OTHER);
    for (const changes of [
      { taskId: 'TASK_2026_585' },
      { branch: 'feat/unrelated' },
    ]) {
      const result = await h.spawner.start(
        h.request({
          callerSessionId: OTHER,
          taskId: 'TASK_2026_584',
          attachToSessionId: first.child.childSessionId,
          ...changes,
        }),
      );
      expect(result).toMatchObject({ ok: false, refusal: 'branch-exists' });
    }
    expect(h.provisioner.attach).not.toHaveBeenCalled();
    h.spawner.dispose();
  });
  describe('a child started before its task existed', () => {
    const TASK = 'TASK_2026_2288_5a47';
    /** The task carrier exists only at `<worktree>/.ptah/specs/<TASK>/task.md` of `worktree`. */
    const taskFolderPresent = (
      worktree: string | null,
      kind: 'file' | 'directory' = 'file',
    ): void => {
      const expected =
        worktree === null
          ? null
          : join(worktree, '.ptah', 'specs', TASK, 'task.md');
      sessionSpawnerFsKind.current = (path) =>
        expected !== null && String(path) === expected ? kind : 'missing';
    };
    // Other specs import this file and set a shared override once; restore it.
    let previousAccess: typeof sessionSpawnerFsAccess.current = null;
    beforeEach(() => {
      previousAccess = sessionSpawnerFsAccess.current;
    });
    afterEach(() => {
      sessionSpawnerFsAccess.current = previousAccess;
      sessionSpawnerFsKind.current = null;
    });
    it('attaches to an ended child whose record has no task id when the task carrier exists', async () => {
      const h = makeHarness();
      const first = await h.spawner.start(h.request());
      if (!first.ok) throw new Error('first start failed');
      expect(
        h.registry.get(first.child.childSessionId)?.taskId,
      ).toBeUndefined();
      h.registry.markEnded(
        first.child.childSessionId,
        'failed',
        'ended by the watchdog',
      );
      h.active.delete(first.child.childSessionId);
      taskFolderPresent(first.child.worktreePath);
      const second = await h.spawner.start(
        h.request({
          taskId: TASK,
          attachToSessionId: first.child.childSessionId,
        }),
      );
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.child.taskId).toBe(TASK);
      expect(second.child.worktreePath).toBe(first.child.worktreePath);
      expect(h.provisioner.attach).toHaveBeenCalledTimes(1);
      h.spawner.dispose();
    });
    it('attaches to the handed-off predecessor and to its successor', async () => {
      const h = makeHarness();
      const first = await h.spawner.start(h.request());
      if (!first.ok) throw new Error('first start failed');
      const predecessor = h.registry.get(first.child.childSessionId);
      if (!predecessor) throw new Error('predecessor missing');
      const successorId = randomUUID();
      h.registry.succeed(
        predecessor.childSessionId,
        { ...predecessor, childSessionId: successorId },
        'handed off',
      );
      // The handoff closes the session of the predecessor.
      h.active.delete(first.child.childSessionId);
      h.registry.markEnded(successorId, 'failed', 'ended by the watchdog');
      h.active.delete(successorId);
      taskFolderPresent(first.child.worktreePath);
      for (const target of [first.child.childSessionId, successorId]) {
        const attached = await h.spawner.start(
          h.request({ taskId: TASK, attachToSessionId: target }),
        );
        expect(attached.ok).toBe(true);
        if (attached.ok) {
          h.registry.markEnded(attached.child.childSessionId, 'failed', 'done');
          h.active.delete(attached.child.childSessionId);
        }
      }
      h.spawner.dispose();
    });
    it('refuses when the task carrier is missing from the worktree', async () => {
      const h = makeHarness();
      const first = await h.spawner.start(h.request());
      if (!first.ok) throw new Error('first start failed');
      taskFolderPresent(null);
      const result = await h.spawner.start(
        h.request({
          taskId: TASK,
          attachToSessionId: first.child.childSessionId,
        }),
      );
      expect(result).toMatchObject({
        ok: false,
        refusal: 'branch-exists',
        detail: expect.stringContaining('task carrier'),
      });
      expect(h.provisioner.attach).not.toHaveBeenCalled();
      h.spawner.dispose();
    });
    it('refuses the fallback while a live session works in the worktree', async () => {
      const h = makeHarness();
      const first = await h.spawner.start(h.request());
      if (!first.ok) throw new Error('first start failed');
      taskFolderPresent(first.child.worktreePath);
      const result = await h.spawner.start(
        h.request({
          taskId: TASK,
          attachToSessionId: first.child.childSessionId,
        }),
      );
      expect(result).toMatchObject({
        ok: false,
        refusal: 'branch-exists',
        detail: expect.stringContaining('live session'),
      });
      expect(h.provisioner.attach).not.toHaveBeenCalled();
      h.spawner.dispose();
    });
    it('refuses the fallback when the user resumed the ended child in its tab', async () => {
      const h = makeHarness();
      const first = await h.spawner.start(h.request());
      if (!first.ok) throw new Error('first start failed');
      // The record is ended, but its session is active: the user resumed it.
      h.registry.markEnded(
        first.child.childSessionId,
        'failed',
        'ended by the watchdog',
      );
      taskFolderPresent(first.child.worktreePath);
      const attach = h.request({
        taskId: TASK,
        attachToSessionId: first.child.childSessionId,
      });
      expect(await h.spawner.start(attach)).toMatchObject({
        ok: false,
        refusal: 'branch-exists',
        detail: expect.stringContaining('live session'),
      });
      expect(h.provisioner.attach).not.toHaveBeenCalled();
      h.active.delete(first.child.childSessionId);
      expect((await h.spawner.start(attach)).ok).toBe(true);
      h.spawner.dispose();
    });
    it('refuses a task carrier that is a directory', async () => {
      const h = makeHarness();
      const first = await h.spawner.start(h.request());
      if (!first.ok) throw new Error('first start failed');
      h.registry.markEnded(first.child.childSessionId, 'failed', 'ended');
      h.active.delete(first.child.childSessionId);
      taskFolderPresent(first.child.worktreePath, 'directory');
      const result = await h.spawner.start(
        h.request({
          taskId: TASK,
          attachToSessionId: first.child.childSessionId,
        }),
      );
      expect(result).toMatchObject({
        ok: false,
        refusal: 'branch-exists',
        detail: expect.stringContaining('task carrier'),
      });
      expect(h.provisioner.attach).not.toHaveBeenCalled();
      h.spawner.dispose();
    });
    it('admits only one of two concurrent fallback attaches to the same ended child', async () => {
      const h = makeHarness();
      const first = await h.spawner.start(h.request());
      if (!first.ok) throw new Error('first start failed');
      h.registry.markEnded(
        first.child.childSessionId,
        'failed',
        'ended by the watchdog',
      );
      h.active.delete(first.child.childSessionId);
      taskFolderPresent(first.child.worktreePath);
      const attach = h.request({
        taskId: TASK,
        attachToSessionId: first.child.childSessionId,
      });
      const results = await Promise.all([
        h.spawner.start(attach),
        h.spawner.start(attach),
      ]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.find((result) => !result.ok)).toMatchObject({
        refusal: 'branch-exists',
        detail: expect.stringContaining('live session'),
      });
      expect(h.provisioner.attach).toHaveBeenCalledTimes(1);
      h.spawner.dispose();
    });
    it('refuses a task carrier that resolves outside the worktree', async () => {
      const h = makeHarness();
      const first = await h.spawner.start(h.request());
      if (!first.ok) throw new Error('first start failed');
      h.registry.markEnded(first.child.childSessionId, 'failed', 'ended');
      h.active.delete(first.child.childSessionId);
      taskFolderPresent(first.child.worktreePath);
      jest
        .mocked(realpath)
        .mockImplementation(async (path) =>
          String(path).endsWith(join('specs', TASK, 'task.md'))
            ? join('/outside', TASK, 'task.md')
            : String(path),
        );
      try {
        const result = await h.spawner.start(
          h.request({
            taskId: TASK,
            attachToSessionId: first.child.childSessionId,
          }),
        );
        expect(result).toMatchObject({
          ok: false,
          refusal: 'branch-exists',
          detail: expect.stringContaining('repair'),
        });
        expect(h.provisioner.attach).not.toHaveBeenCalled();
      } finally {
        jest.mocked(realpath).mockImplementation(async (path) => String(path));
        h.spawner.dispose();
      }
    });
    it('refuses a task id that is not a plain id before it builds a path', async () => {
      const h = makeHarness();
      const first = await h.spawner.start(h.request());
      if (!first.ok) throw new Error('first start failed');
      sessionSpawnerFsAccess.current = async () => undefined;
      const result = await h.spawner.start(
        h.request({
          taskId: '../../etc',
          attachToSessionId: first.child.childSessionId,
        }),
      );
      expect(result).toMatchObject({ ok: false, refusal: 'invalid-arguments' });
      expect(h.provisioner.attach).not.toHaveBeenCalled();
      h.spawner.dispose();
    });
    it('names the failed check in the refusal', async () => {
      const h = makeHarness();
      const first = await h.spawner.start(
        h.request({ taskId: 'TASK_2026_584' }),
      );
      if (!first.ok) throw new Error('first start failed');
      const cases: readonly [
        Partial<Parameters<typeof h.request>[0]>,
        string,
      ][] = [
        [{ taskId: 'TASK_2026_585' }, 'another task'],
        [{ attachToSessionId: randomUUID() }, 'not a registered child'],
        [{ branch: 'feat/unrelated' }, 'another branch'],
      ];
      for (const [changes, text] of cases) {
        const result = await h.spawner.start(
          h.request({
            taskId: 'TASK_2026_584',
            attachToSessionId: first.child.childSessionId,
            ...changes,
          }),
        );
        expect(result).toMatchObject({
          ok: false,
          detail: expect.stringContaining(text),
        });
      }
      h.spawner.dispose();
    });
  });
  it('refuses another caller attaching to an owned child', async () => {
    const h = makeHarness();
    const first = await h.spawner.start(h.request({ taskId: 'TASK_2026_584' }));
    if (!first.ok) throw new Error('first start failed');
    h.active.add(OTHER);
    const result = await h.spawner.start(
      h.request({
        callerSessionId: OTHER,
        taskId: 'TASK_2026_584',
        attachToSessionId: first.child.childSessionId,
      }),
    );
    expect(result).toMatchObject({ ok: false, refusal: 'branch-exists' });
    expect(h.provisioner.attach).not.toHaveBeenCalled();
    h.spawner.dispose();
  });
});
afterEach(() => {
  jest.useRealTimers();
});
describe('SessionSpawnerService.isNamedAccountParent', () => {
  it('passes the caller and workspaceRoot through to the host', async () => {
    const h = makeHarness();
    h.host.isNamedAccountParent.mockResolvedValueOnce(true);

    const result = await h.spawner.isNamedAccountParent(PARENT, ROOT);

    expect(result).toBe(true);
    expect(h.host.isNamedAccountParent).toHaveBeenCalledWith({
      workspaceRoot: ROOT,
      parentSessionId: PARENT,
    });
  });
  it('reports false for an ineligible caller without calling the host', async () => {
    const h = makeHarness();

    const result = await h.spawner.isNamedAccountParent(undefined, ROOT);

    expect(result).toBe(false);
    expect(h.host.isNamedAccountParent).not.toHaveBeenCalled();
  });
  it('reports false when the host has no isNamedAccountParent method', async () => {
    const h = makeHarness();
    const { isNamedAccountParent, ...hostWithoutCheck } = h.host;
    const spawner = h.build({ host: hostWithoutCheck });

    const result = await spawner.isNamedAccountParent(PARENT, ROOT);

    expect(result).toBe(false);
  });
  it('reports true (the safer default) when the host throws', async () => {
    const h = makeHarness();
    h.host.isNamedAccountParent.mockRejectedValueOnce(new Error('kaboom'));

    const result = await h.spawner.isNamedAccountParent(PARENT, ROOT);

    expect(result).toBe(true);
  });
});
describe('SessionSpawnerService.start — guards in order', () => {
  it('does not reserve a slot when checking an eligible caller', () => {
    const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
    expect(h.spawner.canStart(PARENT)).toEqual({ ok: true });
    const reservation = h.registry.reserveSlot(1);
    expect(reservation).not.toBeNull();
    if (reservation !== null) h.registry.release(reservation);
  });
  it('shares read-only eligibility refusals with start', async () => {
    const cases = [
      {
        name: 'no host',
        setup: (h: ReturnType<typeof makeHarness>) => h.build({ host: null }),
        caller: PARENT,
        code: 'chat-runtime-unavailable',
      },
      {
        name: 'unattributed',
        setup: (h: ReturnType<typeof makeHarness>) => h.spawner,
        caller: undefined,
        code: 'unattributed-caller',
      },
      {
        name: 'MCP unavailable',
        setup: (h: ReturnType<typeof makeHarness>) =>
          h.build({ mcpStatus: { getPort: () => null } }),
        caller: PARENT,
        code: 'mcp-unavailable',
      },
    ] as const;
    for (const entry of cases) {
      const h = makeHarness();
      const spawner = entry.setup(h);
      const before = h.registry.liveCount();
      expect(spawner.canStart(entry.caller)).toMatchObject({
        ok: false,
        code: entry.code,
      });
      expect(h.registry.liveCount()).toBe(before);
      expect(h.provisioner.create).not.toHaveBeenCalled();
      expect(
        await spawner.start(h.request({ callerSessionId: entry.caller })),
      ).toMatchObject({ ok: false, refusal: entry.code });
      spawner.dispose();
    }
  });
  it('passes the parent permission level captured before worktree provisioning', async () => {
    const h = makeHarness();
    h.provisioner.create.mockImplementationOnce(
      async (root: string, branch: string) => {
        h.lifecycleIds.delete(PARENT);
        return {
          ok: true as const,
          worktree: {
            root,
            branch,
            worktreePath: resolveWorktreePath(root, branch),
            baseSha: SHA,
          },
        };
      },
    );
    await h.startChild();
    expect(h.host.startChildSession.mock.calls[0][0].permissionLevel).toBe(
      'yolo',
    );
  });
  it('passes the level the parent holds when each child starts (TASK_2026_660)', async () => {
    const h = makeHarness();
    await h.startChild();
    // The user changes the parent's autopilot level between two starts.
    h.parentLevel.value = 'auto-edit';
    await h.startChild({ branch: 'feat/second-child', label: 'second' });
    const levels = h.host.startChildSession.mock.calls.map(
      ([input]) => input.permissionLevel,
    );
    expect(levels).toEqual(['yolo', 'auto-edit']);
  });
  it('passes the live level of a native parent that is not in the SDK lifecycle', async () => {
    const h = makeHarness();
    // A Codex or Antigravity parent has no SDK lifecycle record.
    h.lifecycleIds.delete(PARENT);
    h.adapter.getPermissionLevel.mockImplementation((id: string) =>
      id === PARENT ? 'yolo' : undefined,
    );
    await h.startChild();
    expect(h.adapter.getPermissionLevel).toHaveBeenCalledWith(PARENT);
    expect(h.host.startChildSession.mock.calls[0][0].permissionLevel).toBe(
      'yolo',
    );
  });
  it('passes no level when neither the lifecycle nor the adapter knows the parent', async () => {
    const h = makeHarness();
    h.lifecycleIds.delete(PARENT);
    await h.startChild();
    expect(
      h.host.startChildSession.mock.calls[0][0].permissionLevel,
    ).toBeUndefined();
  });
  it('refuses chat-runtime-unavailable first, even for an unattributed caller', async () => {
    const h = makeHarness();
    const spawner = h.build({ host: null });
    const result = await spawner.start(
      h.request({ callerSessionId: undefined }),
    );
    expect(result).toMatchObject({
      ok: false,
      refusal: 'chat-runtime-unavailable',
    });
    expect(h.provisioner.create).not.toHaveBeenCalled();
  });
  describe('lazy chat host lookup (Task 6.6)', () => {
    it('reaches a host registered AFTER the spawner was constructed', async () => {
      const h = makeHarness();
      const scope = h.containerWith(null);
      const spawner = h.build({ container: scope });
      scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_CHAT_SESSION_HOST, {
        useValue: h.host,
      });
      const result = await spawner.start(h.request());
      expect(result.ok).toBe(true);
      expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
    });
    it('refuses chat-runtime-unavailable while the host is still unregistered at start()', async () => {
      const h = makeHarness();
      const spawner = h.build({ container: h.containerWith(null) });
      const result = await spawner.start(h.request());
      expect(result).toMatchObject({
        ok: false,
        refusal: 'chat-runtime-unavailable',
      });
      expect(h.provisioner.create).not.toHaveBeenCalled();
    });
    it('refuses chat-runtime-unavailable without a container', async () => {
      const h = makeHarness();
      const spawner = h.build({ container: null });
      const result = await spawner.start(h.request());
      expect(result).toMatchObject({
        ok: false,
        refusal: 'chat-runtime-unavailable',
      });
    });
    it('refuses chat-runtime-unavailable and logs when the host fails to construct', async () => {
      const h = makeHarness();
      const scope = h.containerWith(null);
      scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_CHAT_SESSION_HOST, {
        useFactory: () => {
          throw new Error('chat services half-registered');
        },
      });
      const spawner = h.build({ container: scope });
      const result = await spawner.start(h.request());
      expect(result).toMatchObject({
        ok: false,
        refusal: 'chat-runtime-unavailable',
      });
      expect(
        h.lines.some((line) => line.includes('chat services half-registered')),
      ).toBe(true);
    });
  });
  it.each([
    ['absent', undefined],
    ['not a UUID (gateway id)', 'gw-telegram-1'],
    ['not live', OTHER],
  ])('refuses an %s caller as unattributed-caller', async (_label, caller) => {
    const h = makeHarness();
    const result = await h.spawner.start(
      h.request({ callerSessionId: caller }),
    );
    expect(result).toMatchObject({ ok: false, refusal: 'unattributed-caller' });
  });
  it('tells a child caller from a top-level caller', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    expect(h.spawner.isChildSession(child.childSessionId)).toBe(true);
    expect(h.spawner.isChildSession(PARENT)).toBe(false);
    expect(h.spawner.isChildSession(undefined)).toBe(false);
    expect(h.spawner.isChildSession('  ')).toBe(false);
  });
  it('counts a resumed limited child as a child after a restart', () => {
    const h = makeHarness();
    // The registry is empty after a restart. Only the stored policy is left.
    expect(h.spawner.isChildSession('restored-tab')).toBe(false);
    h.policies.register('restored-tab', {
      bashAllowlist: [],
      writableRoot: '/work',
      denyWindowMs: 0,
      ownerLabel: 'child',
      childLabel: 'child session',
      limitedByChild: true,
    });
    expect(h.spawner.isChildSession('restored-tab')).toBe(true);
    // A policy without the limit mark does not make a child.
    h.policies.register('other-tab', {
      bashAllowlist: [],
      writableRoot: '/work',
      denyWindowMs: 0,
      ownerLabel: 'owner',
      childLabel: 'x',
    });
    expect(h.spawner.isChildSession('other-tab')).toBe(false);
  });
  it('tells a resumed limited child why it cannot hand off, and keeps the refusal code', async () => {
    const h = makeHarness();
    const RESTORED_TAB = '77777777-7777-4777-8777-777777777777';
    h.policies.register(RESTORED_TAB, {
      bashAllowlist: [],
      writableRoot: '/work',
      denyWindowMs: 0,
      ownerLabel: 'child',
      childLabel: 'child session',
      limitedByChild: true,
    });
    const refused = await h.spawner.succeed({
      callerSessionId: RESTORED_TAB,
      handoffPath: '/work/HANDOFF.md',
    } as never);
    expect(refused).toMatchObject({ ok: false, refusal: 'not-a-live-child' });
    expect((refused as { detail: string }).detail).toMatch(
      /resumed after an app restart/,
    );
    const unknown = await h.spawner.succeed({
      callerSessionId: '88888888-8888-4888-8888-888888888888',
      handoffPath: '/work/HANDOFF.md',
    } as never);
    expect(unknown).toMatchObject({
      ok: false,
      detail: 'caller is not a live child',
    });
  });
  it('finds a resumed limited child by its SDK id and keeps depth 1 after a restart', () => {
    const h = makeHarness();
    const RESTORED_TAB = '77777777-7777-4777-8777-777777777777';
    const RESTORED_SDK = '66666666-6666-4666-8666-666666666666';
    h.lifecycleIds.set(RESTORED_TAB, RESTORED_SDK);
    h.active.add(RESTORED_TAB);
    h.active.add(RESTORED_SDK);
    const original = h.lifecycle.find.getMockImplementation();
    h.lifecycle.find.mockImplementation((id: string) => {
      if (id === RESTORED_TAB || id === RESTORED_SDK)
        return { tabId: RESTORED_TAB, realSessionId: RESTORED_SDK } as never;
      return original?.(id);
    });
    h.policies.register(RESTORED_TAB, {
      bashAllowlist: [],
      writableRoot: '/work',
      denyWindowMs: 0,
      ownerLabel: 'child',
      childLabel: 'child session',
      limitedByChild: true,
    });
    expect(h.spawner.isChildSession(RESTORED_TAB)).toBe(true);
    expect(h.spawner.isChildSession(RESTORED_SDK)).toBe(true);
    expect(h.spawner.canStart(RESTORED_TAB)).toMatchObject({
      ok: false,
      code: 'depth-exceeded',
    });
    expect(h.spawner.canStart(RESTORED_SDK)).toMatchObject({
      ok: false,
      code: 'depth-exceeded',
    });
  });
  it('refuses a child calling start as depth-exceeded', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    expect(h.spawner.canStart(child.childSessionId)).toMatchObject({
      ok: false,
      code: 'depth-exceeded',
    });
    const result = await h.spawner.start(
      h.request({
        callerSessionId: child.childSessionId,
        branch: 'feat/grandchild',
      }),
    );
    expect(result).toMatchObject({ ok: false, refusal: 'depth-exceeded' });
  });
  it('refuses mcp-unavailable when the server has no port, before reserving', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
    h.mcpStatus.getPort.mockReturnValue(null);
    expect(h.spawner.canStart(PARENT)).toMatchObject({
      ok: false,
      code: 'mcp-unavailable',
    });
    const result = await h.spawner.start(h.request());
    expect(result).toMatchObject({ ok: false, refusal: 'mcp-unavailable' });
    expect(h.registry.reserveSlot(1)).not.toBeNull();
  });
  it('reserves synchronously: two concurrent starts against cap 1 → one cap-reached', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
    const [first, second] = await Promise.all([
      h.spawner.start(h.request()),
      h.spawner.start(h.request({ branch: 'feat/child-2' })),
    ]);
    expect(first.ok).toBe(true);
    expect(second).toMatchObject({
      ok: true,
      child: { status: 'queued', startup: { reason: 'slot' } },
    });
    h.spawner.dispose();
    expect(h.provisioner.create).toHaveBeenCalledTimes(1);
  });
  it('reads a full cap without reserving another slot', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
    await h.startChild();
    expect(h.spawner.canStart(PARENT)).toMatchObject({
      ok: false,
      code: 'cap-reached',
    });
    expect(h.registry.liveCount()).toBe(1);
    expect(h.registry.reserveSlot(1)).toBeNull();
  });
  it('starts more than five live children with the default unlimited setting', async () => {
    const h = makeHarness();
    for (let index = 0; index < 6; index++) {
      await h.startChild({ branch: `feat/child-${index}` });
    }
    expect(h.registry.liveCount()).toBe(6);
    expect(h.provisioner.create).toHaveBeenCalledTimes(6);
  });
  it('wakes the slot FIFO on release and does not admit the third start ahead of the second', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
    const child = await h.startChild();
    const second = await h.spawner.start(h.request({ branch: 'feat/second' }));
    const third = await h.spawner.start(h.request({ branch: 'feat/third' }));
    expect(second).toMatchObject({
      ok: true,
      child: { startup: { kind: 'queued', reason: 'slot' } },
    });
    expect(third).toMatchObject({
      ok: true,
      child: { startup: { kind: 'queued', reason: 'slot' } },
    });
    if (!second.ok || !third.ok)
      throw new Error('expected two queued children');
    const started = jest.fn();
    h.spawner.onQueuedStart(second.child.childSessionId, started);
    h.registry.markEnded(child.childSessionId, 'ended', 'done');
    for (let microtask = 0; microtask < 50; microtask++)
      await Promise.resolve();
    expect(started).toHaveBeenCalledWith(
      expect.objectContaining({ childSessionId: second.child.childSessionId }),
    );
    expect(h.provisioner.create).toHaveBeenCalledTimes(2);
    expect(
      await h.spawner.cancelQueuedStart(ROOT, third.child.childSessionId),
    ).toEqual({ kind: 'cancelled' });
    h.spawner.dispose();
  });

  it('refuses checkout when configured startup storage cannot be written', async () => {
    const directory = mkdtempSync(
      join(tmpdir(), 'ptah-unwritable-start-history-'),
    );
    const blocked = join(directory, 'file-in-place-of-store-directory');
    writeFileSync(blocked, '');
    const h = makeHarness({ globalStoragePath: blocked });
    try {
      await expect(h.spawner.start(h.request())).resolves.toMatchObject({
        ok: false,
        refusal: 'session-start-failed',
        detail: expect.stringContaining('persist'),
      });
      expect(h.provisioner.create).not.toHaveBeenCalled();
      expect(h.host.startChildSession).not.toHaveBeenCalled();
    } finally {
      h.spawner.dispose();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('retains an owned worktree failure with exact rollback after a host restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ptah-child-history-'));
    try {
      const first = makeHarness({ globalStoragePath: directory });
      const rollback = [
        {
          step: 'remove-worktree',
          ok: false,
          phase: 'index-lock',
          status: 'failed',
          resource: 'index.lock',
        },
      ];
      first.provisioner.create.mockResolvedValueOnce({
        ok: false,
        refusal: 'worktree-failed',
        detail: 'disk full',
        rollback,
      } as never);
      const result = await first.spawner.start(first.request());
      if (result.ok || !result.childSessionId)
        throw new Error('expected retained start failure');
      first.spawner.dispose();

      const second = makeHarness({ globalStoragePath: directory });
      expect(
        second.spawner.status({
          callerSessionId: PARENT,
          childSessionId: result.childSessionId,
        }),
      ).toMatchObject({
        ok: true,
        children: [
          {
            status: 'failed',
            endReason: 'disk full',
            startup: { kind: 'failed', rollback },
          },
        ],
      });
      expect(
        second.spawner.status({
          callerSessionId: result.childSessionId,
          childSessionId: result.childSessionId,
        }),
      ).toMatchObject({ ok: false, reason: 'not-a-child-of-caller' });
      expect(second.provisioner.create).not.toHaveBeenCalled();
      expect(
        second.spawner.clearFinished({
          callerSessionId: PARENT,
          childSessionIds: [result.childSessionId],
        }),
      ).toMatchObject({ ok: true, cleared: [result.childSessionId] });
      second.spawner.dispose();
      const third = makeHarness({ globalStoragePath: directory });
      expect(third.spawner.status({ callerSessionId: PARENT })).toEqual({
        ok: true,
        children: [],
      });
      third.spawner.dispose();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('dismisses a failed start from the startup list, durably, at the user request', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ptah-child-history-'));
    try {
      const first = makeHarness({ globalStoragePath: directory });
      first.provisioner.create.mockResolvedValueOnce({
        ok: false,
        refusal: 'worktree-failed',
        detail: 'disk full',
      } as never);
      const result = await first.spawner.start(first.request());
      if (result.ok || !result.childSessionId)
        throw new Error('expected retained start failure');
      const id = result.childSessionId;
      expect(first.spawner.listStartup(ROOT).rows).toMatchObject([
        { childSessionId: id, state: { kind: 'failed' } },
      ]);
      const updates: SessionChildStartupUpdate[] = [];
      first.spawner.onStartupChanged((update) => updates.push(update));

      expect(await first.spawner.dismissFailedStart('/elsewhere', id)).toEqual({
        kind: 'unavailable',
      });
      expect(await first.spawner.dismissFailedStart(ROOT, id)).toEqual({
        kind: 'dismissed',
      });
      expect(first.spawner.listStartup(ROOT).rows).toEqual([]);
      expect(updates).toMatchObject([{ kind: 'removed', childSessionId: id }]);
      expect(await first.spawner.dismissFailedStart(ROOT, id)).toEqual({
        kind: 'unavailable',
      });
      first.spawner.dispose();

      const second = makeHarness({ globalStoragePath: directory });
      expect(second.spawner.listStartup(ROOT).rows).toEqual([]);
      second.spawner.dispose();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps a failed start whose rollback left a failed step', async () => {
    const h = makeHarness();
    try {
      const rollback = [
        {
          step: 'remove-worktree',
          ok: false,
          phase: 'index-lock',
          status: 'failed',
          resource: 'index.lock',
        },
      ];
      h.provisioner.create.mockResolvedValueOnce({
        ok: false,
        refusal: 'worktree-failed',
        detail: 'disk full',
        rollback,
      } as never);
      const result = await h.spawner.start(h.request());
      if (result.ok || !result.childSessionId)
        throw new Error('expected retained start failure');

      expect(
        await h.spawner.dismissFailedStart(ROOT, result.childSessionId),
      ).toEqual({
        kind: 'not-dismissable',
      });
      expect(h.spawner.listStartup(ROOT).rows).toHaveLength(1);
    } finally {
      h.spawner.dispose();
    }
  });

  it('refuses to dismiss a failed start that still has an orphan quietCarry note', async () => {
    const h = makeHarness();
    try {
      h.provisioner.create.mockResolvedValueOnce({
        ok: false,
        refusal: 'worktree-failed',
        detail: 'disk full',
      } as never);
      const result = await h.spawner.start(h.request());
      if (result.ok || !result.childSessionId)
        throw new Error('expected retained start failure');

      h.registry.update(result.childSessionId, {
        quietCarry: 'Orphan quiet note',
      });
      expect(
        await h.spawner.dismissFailedStart(ROOT, result.childSessionId),
      ).toEqual({ kind: 'not-dismissable' });
      expect(h.spawner.listStartup(ROOT).rows).toHaveLength(1);

      expect(h.spawner.takeQuietCarried(PARENT)).toEqual([
        {
          childSessionId: result.childSessionId,
          childLabel: 'parser fix',
          text: 'Orphan quiet note',
        },
      ]);
      expect(
        await h.spawner.dismissFailedStart(ROOT, result.childSessionId),
      ).toEqual({ kind: 'dismissed' });
      expect(h.spawner.listStartup(ROOT).rows).toEqual([]);
    } finally {
      h.spawner.dispose();
    }
  });

  it('retains checkout reconciliation identity after restarting without replaying Git', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ptah-child-reconciliation-'));
    try {
      const first = makeHarness({ globalStoragePath: directory });
      const worktree = { branch: BRANCH, worktreePath: WORKTREE, baseSha: SHA };
      first.provisioner.create.mockResolvedValueOnce({
        ok: false,
        refusal: 'worktree-failed',
        detail: 'Checkout outcome unproven',
        reconciliationRequired: worktree,
      } as never);
      const result = await first.spawner.start(first.request());
      if (result.ok || !result.childSessionId)
        throw new Error('expected an unresolved start');
      first.spawner.dispose();

      const restarted = makeHarness({ globalStoragePath: directory });
      expect(
        restarted.spawner.status({
          callerSessionId: PARENT,
          childSessionId: result.childSessionId,
        }),
      ).toMatchObject({
        ok: true,
        children: [
          {
            status: 'reconciliation-required',
            startup: { kind: 'reconciliation-required', worktree },
          },
        ],
      });
      expect(await restarted.spawner.start(restarted.request())).toMatchObject({
        ok: false,
        childSessionId: result.childSessionId,
        reconciliationRequired: worktree,
      });
      expect(restarted.provisioner.create).not.toHaveBeenCalled();
      restarted.spawner.dispose();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(['timeout', 'disposal'])(
    'cancels recovery lease waiting on %s without finalizing the interrupted start',
    async (reason) => {
      const h = makeHarness({
        config: { 'agentOrchestration.spawnQueueTimeoutMs': 60_000 },
      });
      try {
        h.provisioner.create.mockResolvedValueOnce({
          ok: false,
          refusal: 'worktree-failed',
          detail: 'Checkout outcome unproven',
          reconciliationRequired: {
            branch: BRANCH,
            worktreePath: WORKTREE,
            baseSha: SHA,
          },
        } as never);
        const first = await h.spawner.start(h.request());
        if (first.ok || !first.childSessionId)
          throw new Error('expected an unresolved start');
        let enteredRecovery!: () => void;
        const entered = new Promise<void>((resolve) => {
          enteredRecovery = resolve;
        });
        h.provisioner.reconcile.mockImplementationOnce(
          (_root, _branch, _id, signal: AbortSignal) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), {
                once: true,
              });
              enteredRecovery();
            }),
        );
        const retry = h.spawner.start(h.request());
        await entered;
        if (reason === 'disposal') h.spawner.dispose();
        else jest.advanceTimersByTime(60_000);
        await expect(retry).resolves.toMatchObject({
          ok: false,
          detail: expect.stringContaining(
            reason === 'timeout' ? 'timed out' : 'shutting down',
          ),
        });
        expect(h.provisioner.create).toHaveBeenCalledTimes(1);
        expect(h.provisioner.rollback).not.toHaveBeenCalled();
        if (reason === 'timeout') {
          h.provisioner.reconcile.mockResolvedValueOnce({ kind: 'complete' });
          await expect(h.spawner.start(h.request())).resolves.toMatchObject({
            ok: true,
            child: { childSessionId: first.childSessionId },
          });
        }
      } finally {
        h.spawner.dispose();
      }
    },
  );

  it.each([
    { kind: 'complete' },
    { kind: 'absent' },
    { kind: 'incomplete', cleaned: true, rollback: [] },
    { kind: 'incomplete', cleaned: false, rollback: [] },
  ])(
    'retries a previous checkout with reconciliation outcome $kind',
    async (outcome) => {
      const h = makeHarness();
      try {
        const worktree = {
          branch: BRANCH,
          worktreePath: WORKTREE,
          baseSha: SHA,
        };
        h.provisioner.create.mockResolvedValueOnce({
          ok: false,
          refusal: 'worktree-failed',
          detail: 'Checkout outcome unproven',
          reconciliationRequired: worktree,
        } as never);
        const first = await h.spawner.start(h.request());
        if (first.ok || !first.childSessionId)
          throw new Error('expected an unresolved start');
        h.provisioner.reconcile.mockResolvedValueOnce(outcome);
        const retry = await h.spawner.start(h.request());
        if (outcome.kind === 'incomplete' && !outcome.cleaned) {
          expect(retry).toMatchObject({
            ok: false,
            childSessionId: first.childSessionId,
          });
          expect(h.provisioner.create).toHaveBeenCalledTimes(1);
        } else {
          expect(retry.ok).toBe(true);
          if (retry.ok) {
            if (outcome.kind === 'complete')
              expect(retry.child.childSessionId).toBe(first.childSessionId);
            else
              expect(retry.child.childSessionId).not.toBe(first.childSessionId);
          }
        }
      } finally {
        h.spawner.dispose();
      }
    },
  );
  it.each([
    ['no root', () => undefined],
    [
      'a resolver that names an unopened workspace',
      () => {
        throw new Error('workspace /other is not open');
      },
    ],
    ['a root outside the open folders', () => resolve('/elsewhere')],
  ])('refuses no-workspace for %s and frees the slot', async (_label, impl) => {
    const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
    h.environment.scopedWorkspaceRoot.mockImplementation(impl as () => string);
    const result = await h.spawner.start(h.request());
    expect(result).toMatchObject({ ok: false, refusal: 'no-workspace' });
    expect(h.provisioner.create).not.toHaveBeenCalled();
    expect(h.registry.reserveSlot(1)).not.toBeNull();
  });
  it.each([
    ['an escaping deliverable', { deliverables: ['../../etc/passwd'] }],
    ['an absolute task folder', { taskFolder: resolve('/tmp/x') }],
    ['an escaping task folder', { taskFolder: '../outside' }],
    ['an empty task', { task: '   ' }],
  ])(
    'refuses %s as invalid-arguments before any git work',
    async (_label, overrides) => {
      const h = makeHarness();
      const result = await h.spawner.start(h.request(overrides));
      expect(result).toMatchObject({ ok: false, refusal: 'invalid-arguments' });
      expect(h.provisioner.create).not.toHaveBeenCalled();
    },
  );

  it('passes a provisioner refusal through with its rollback and frees the slot', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
    const rollback = [{ step: 'delete-branch', ok: true }];
    h.provisioner.create.mockResolvedValueOnce({
      ok: false,
      refusal: 'worktree-failed',
      detail: 'fatal: disk full',
      rollback,
    } as never);

    const result = await h.spawner.start(h.request());

    expect(result).toEqual({
      ok: false,
      refusal: 'worktree-failed',
      detail: 'fatal: disk full',
      rollback,
      childSessionId: expect.any(String),
    });
    expect(h.registry.reserveSlot(1)).not.toBeNull();
  });
});

describe('SessionSpawnerService.start — success', () => {
  it.each(['pump', 'codex'])(
    'checks approved sends on the real %s path',
    async (kind) => {
      const h = makeHarness();
      const { childSessionId } = await h.startChild();
      const route = { target: kind, network: 'allow', permission: 'yolo' };
      Object.assign(h.host, { piChildRoute: () => route });
      const request = {
        callerSessionId: PARENT,
        childSessionId,
        mode: 'if-idle' as const,
        message: 'test',
      };
      const send = async () => {
        const card = await h.spawner.previewPiChild(request);
        return AgentSpawnEnvironment.withPiCall(
          { ownerId: PARENT, chatMode: 'yolo', card, check: jest.fn() },
          () => h.spawner.send(request),
        );
      };
      const logger = createMockLogger() as unknown as Logger;
      let change = false;
      const prepare = async () => {
        await Promise.resolve();
        if (change) route.network = 'deny';
      };
      if (kind === 'pump') {
        const manager = new SessionLifecycleManager(
          logger,
          {} as never,
          {} as never,
          {} as never,
          {
            createUserMessage: async ({ content }: { content: string }) => {
              await prepare();
              return {
                type: 'user',
                uuid: randomUUID(),
                message: { role: 'user', content },
              };
            },
          } as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
        );
        try {
          const record = manager['_registry'].register(
            childSessionId,
            {},
            new AbortController(),
          );
          h.adapter.sendMessageToSession.mockImplementation(
            (target, message, options) =>
              manager.sendMessage(
                target,
                message,
                undefined,
                undefined,
                options,
              ),
          );
          change = true;
          expect(await send()).toMatchObject({ delivered: false });
          expect(record.messageQueue).toHaveLength(0);
          change = false;
          expect(await send()).toMatchObject({ delivered: true });
          expect(record.messageQueue).toHaveLength(1);
        } finally {
          manager.dispose();
          h.spawner.dispose();
        }
        return;
      }

      const identity = {
        threadId: childSessionId,
        contextId: 'context',
        processGeneration: 1,
        providerId: 'openai-codex',
        normalizedHome: ROOT,
        workspaceId: ROOT,
        profileFingerprint: 'fixture',
      };
      const startTurn = jest.fn(async () => ({
        threadId: childSessionId,
        turnId: 'turn',
        revision: 1,
      }));
      const context = {
        identity,
        startTurn,
        close: jest.fn(),
        steer: jest.fn(),
        compact: jest.fn(),
        interrupt: jest.fn(),
        listModels: jest.fn(),
        updateNextTurn: jest.fn(),
        events: async function* () {
          yield {
            ...identity,
            turnId: 'turn',
            sequence: 1,
            type: 'terminal',
            status: 'completed',
          };
        },
      };
      const adapter = new CodexChatAdapter(
        {
          logger,
          driver: { admit: async () => ({ release: jest.fn() }) },
          checkOptions: jest.fn(),
          approvals: { register: jest.fn(), unregister: jest.fn() },
          resolveBilling: async () => {
            await prepare();
            return { billingMode: 'subscription' };
          },
          profile: async () => ({
            profile: {
              ...identity,
              consumer: 'chat',
              cwd: WORKTREE,
              model: 'fixture',
              permissionLevel: 'yolo',
              attachments: [],
              mcpServers: [],
              instructionSources: [],
            },
          }),
          createScope: () => ({ container: rootContainer, dispose: jest.fn() }),
          resolveRuntime: () => ({ open: async () => context }),
          metadata: { save: jest.fn(), completedTurn: jest.fn() },
          callbacks: () => ({
            result: jest.fn(),
            live: jest.fn(),
            content: jest.fn(),
            error: jest.fn(),
          }),
          publish: async (_id: string, stream: AsyncIterable<unknown>) => {
            for await (const event of stream) void event;
          },
        } as never,
        new SessionTurnStateRegistry(),
      );
      try {
        const first = await adapter.startChatSession({ tabId: childSessionId });
        for await (const event of first) void event;
        startTurn.mockClear();
        h.adapter.sendMessageToSession.mockImplementation(
          adapter.sendMessageToSession.bind(adapter),
        );
        change = true;
        expect(await send()).toMatchObject({ delivered: false });
        expect(startTurn).not.toHaveBeenCalled();
        expect(adapter.resolveLiveSessionId(childSessionId)).toBe(
          childSessionId,
        );
        change = false;
        expect(await send()).toMatchObject({ delivered: true });
        expect(startTurn).toHaveBeenCalledTimes(1);
      } finally {
        await adapter.dispose();
        h.spawner.dispose();
      }
    },
  );

  it.each(['stop', 'close', 'send'] as const)(
    'keeps Pi %s approval across updates and rejects a new child with the same ID',
    async (action) => {
      const h = makeHarness();
      if (action === 'close') registerTabCloser(h);
      Object.assign(h.host, {
        piChildRoute: () => ({
          target: 'copilot',
          network: 'allow',
          permission: 'yolo',
        }),
      });
      try {
        const { childSessionId } = await h.startChild();
        const query = { callerSessionId: PARENT, childSessionId };
        const send = { ...query, message: 'next', mode: 'if-idle' as const };
        const preview = () =>
          h.spawner.previewPiChild(
            action === 'send' ? send : { ...query, action },
          );
        const execute = (card: Awaited<ReturnType<typeof preview>>) =>
          AgentSpawnEnvironment.withPiCall(
            { ownerId: PARENT, chatMode: 'yolo', card, check: jest.fn() },
            async () =>
              action === 'send'
                ? h.spawner.send(send)
                : h.spawner[action](query),
          );
        const stale = await preview();
        const record = h.registry.get(childSessionId);
        if (!record) throw new Error('Missing child');
        h.registry.remove(childSessionId);
        const slot = h.registry.reserveSlot(1);
        if (!slot) throw new Error('Missing reservation');
        h.registry.add(record, slot);
        await expect(execute(stale)).rejects.toThrow(/changed/);
        expect(h.adapter.interruptSession).not.toHaveBeenCalled();
        expect(h.adapter.sendMessageToSession).not.toHaveBeenCalled();

        const card = await preview();
        h.registry.update(childSessionId, { turnsSettled: 1 });
        await expect(execute(card)).resolves.toMatchObject(
          action === 'send' ? { delivered: true } : { ok: true },
        );
      } finally {
        h.spawner.dispose();
      }
    },
  );

  it('keeps a pending Pi stop valid when the child goes live', async () => {
    const h = makeHarness();
    try {
      const { childSessionId } = await h.startChild();
      const record = h.registry.get(childSessionId);
      if (!record) throw new Error('Missing child');
      h.registry.returnToPending(record);
      const query = { callerSessionId: PARENT, childSessionId };
      const card = await h.spawner.previewPiChild({ ...query, action: 'stop' });
      const slot = h.registry.reserveSlot(1);
      if (!slot) throw new Error('Missing reservation');
      h.registry.add(record, slot);
      await expect(
        AgentSpawnEnvironment.withPiCall(
          { ownerId: PARENT, chatMode: 'yolo', card, check: jest.fn() },
          () => h.spawner.stop(query),
        ),
      ).resolves.toMatchObject({ ok: true });
    } finally {
      h.spawner.dispose();
    }
  });

  it('refuses a Pi start before checkout if approval is revoked while waiting for the repository lease', async () => {
    const h = makeHarness();
    const route = {
      target: 'copilot',
      model: 'resolved',
      network: 'allow',
      permission: 'yolo',
    };
    const check = jest.fn();
    let releaseLease!: () => void;
    const leaseHeld = new Promise<void>((resolve) => {
      releaseLease = resolve;
    });
    let ranCheckout = false;
    const startApprovedChild = jest.fn();
    Object.assign(h.host, {
      piChildRoute: () => route,
      prepareChild: async () => route,
      startApprovedChild,
    });
    (h.provisioner.create as jest.Mock).mockImplementationOnce(
      async (
        root: string,
        branch: string,
        _base?: string,
        _signal?: AbortSignal,
        onLeaseAcquired?: () => void,
        _childStartId?: string,
        guard?: () => void,
      ) => {
        await leaseHeld;
        onLeaseAcquired?.();
        try {
          guard?.();
        } catch (error: unknown) {
          return {
            ok: false as const,
            refusal: 'worktree-failed' as const,
            detail: error instanceof Error ? error.message : String(error),
          };
        }
        ranCheckout = true;
        return {
          ok: true as const,
          worktree: {
            root,
            branch,
            worktreePath: resolveWorktreePath(root, branch),
            baseSha: SHA,
          },
        };
      },
    );
    try {
      const card = await h.spawner.previewPiChild(h.request());
      const startPromise = AgentSpawnEnvironment.withPiCall(
        {
          ownerId: PARENT,
          chatMode: 'yolo',
          check,
          card,
        },
        () => h.spawner.start(h.request()),
      );
      for (let i = 0; i < 20; i++) await Promise.resolve();
      h.parentLevel.value = 'plan';
      check.mockImplementation(() => {
        throw new Error('Pi approval revoked on mode change');
      });
      releaseLease();
      const result = await startPromise;
      expect(result).toMatchObject({
        ok: false,
        refusal: 'worktree-failed',
      });
      expect(ranCheckout).toBe(false);
      expect(startApprovedChild).not.toHaveBeenCalled();
      expect(h.registry.pendingOf([PARENT])).toHaveLength(0);
    } finally {
      h.spawner.dispose();
    }
  });

  it('clears pause and tool disposition on an accepted Pi send to a paused child and restores them on refusal', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxSuccessions': 0 } });
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    const sdkSessionId = h.registry.get(child.childSessionId)?.sdkSessionId;
    expect(sdkSessionId).toBeDefined();
    await expect(
      h.spawner.succeed({
        callerSessionId: child.childSessionId,
        handoffPath: `${child.worktreePath}/HANDOFF.md`,
        prompt: 'Continue at the next milestone',
      }),
    ).resolves.toMatchObject({ refusal: 'max-successions-reached' });
    await flush();
    expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
      children: [{ childSessionId: child.childSessionId, status: 'paused' }],
    });
    expect(h.dispositions.lookup({ tabId: child.childSessionId })?.phase).toBe(
      'paused',
    );
    expect(h.dispositions.lookup({ sdkSessionId })?.phase).toBe('paused');

    const route = {
      target: 'copilot',
      model: child.model,
      network: 'allow',
      permission: 'yolo',
    };
    Object.assign(h.host, {
      piChildRoute: () => route,
    });
    const sendReq = {
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
      mode: 'if-idle' as const,
      message: 'resume work',
    };
    const idEventsBefore = jest.fn();
    const unregisterIdEvent = h.idResolved.register(idEventsBefore);
    try {
      const card = await h.spawner.previewPiChild(sendReq);
      h.adapter.sendMessageToSession.mockClear();
      // 1) Approval check fails before resuming: child stays paused and adapter is not called.
      const revokedCheck = jest
        .fn()
        .mockImplementationOnce(() => undefined)
        .mockImplementation(() => {
          throw new Error('Pi approval revoked');
        });
      await expect(
        AgentSpawnEnvironment.withPiCall(
          { ownerId: PARENT, chatMode: 'yolo', card, check: revokedCheck },
          () => h.spawner.send(sendReq),
        ),
      ).rejects.toThrow('Pi approval revoked');
      expect(h.adapter.sendMessageToSession).not.toHaveBeenCalled();
      expect(h.registry.get(child.childSessionId)?.paused).toBe(true);
      expect(
        h.dispositions.lookup({ tabId: child.childSessionId })?.phase,
      ).toBe('paused');
      expect(h.dispositions.lookup({ sdkSessionId })?.phase).toBe('paused');

      // 2) Send refused at dispatch (e.g. busy child): pause, tool disposition, and timers are restored.
      const clearTimeoutSpy = jest.spyOn(globalThis, 'clearTimeout');
      h.adapter.sendMessageToSession.mockRejectedValueOnce(
        new Error('session is busy'),
      );
      const refused = await AgentSpawnEnvironment.withPiCall(
        { ownerId: PARENT, chatMode: 'yolo', card, check: jest.fn() },
        () => h.spawner.send(sendReq),
      );
      expect(refused).toMatchObject({ delivered: false });
      // 2 timers cleared when resuming + 2 newly armed timers cleared when restoring the pause,
      // and 1 read timeout of the stored child level.
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(5);
      clearTimeoutSpy.mockRestore();
      expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
        children: [{ childSessionId: child.childSessionId, status: 'paused' }],
      });
      expect(
        h.dispositions.lookup({ tabId: child.childSessionId })?.phase,
      ).toBe('paused');
      expect(h.dispositions.lookup({ sdkSessionId })?.phase).toBe('paused');

      // 2b) Late checkBeforeDispatch failure inside sendMessageToSession also restores pause, tool disposition, and timers.
      const checkForDrift = jest.fn();
      const cardForDrift = await h.spawner.previewPiChild(sendReq);
      h.adapter.sendMessageToSession.mockImplementationOnce(
        async (_target, _msg, options) => {
          checkForDrift.mockImplementation(() => {
            throw new Error('Pi approval drifted before dispatch');
          });
          options.checkBeforeDispatch();
        },
      );
      const drifted = await AgentSpawnEnvironment.withPiCall(
        {
          ownerId: PARENT,
          chatMode: 'yolo',
          card: cardForDrift,
          check: checkForDrift,
        },
        () => h.spawner.send(sendReq),
      );
      expect(drifted).toMatchObject({ delivered: false });
      expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
        children: [{ childSessionId: child.childSessionId, status: 'paused' }],
      });
      expect(
        h.dispositions.lookup({ tabId: child.childSessionId })?.phase,
      ).toBe('paused');
      expect(h.dispositions.lookup({ sdkSessionId })?.phase).toBe('paused');

      // 3) Accepted send: clears pause and tool disposition without a new ID event.
      h.adapter.sendMessageToSession.mockImplementationOnce(
        async (_target, _msg, options) => {
          options.checkBeforeDispatch();
        },
      );
      const accepted = await AgentSpawnEnvironment.withPiCall(
        { ownerId: PARENT, chatMode: 'yolo', card, check: jest.fn() },
        () => h.spawner.send(sendReq),
      );
      expect(accepted).toEqual({
        delivered: true,
        effect: 'started-turn',
      });
      expect(h.registry.get(child.childSessionId)?.paused).toBeUndefined();
      expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
        children: [
          {
            childSessionId: child.childSessionId,
            status: expect.not.stringMatching(/^paused$/),
          },
        ],
      });
      expect(
        h.dispositions.lookup({ tabId: child.childSessionId }),
      ).toBeUndefined();
      expect(h.dispositions.lookup({ sdkSessionId })).toBeUndefined();
      unregisterIdEvent();
      expect(idEventsBefore).not.toHaveBeenCalled();
    } finally {
      h.spawner.dispose();
    }
  });

  it('rechecks an idle-only Pi child send at dispatch', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    let deliver: (() => void) | undefined;
    const effect = jest.fn();
    const route = { target: 'copilot', network: 'allow', permission: 'yolo' };
    Object.assign(h.host, {
      piChildRoute: () => route,
    });
    h.adapter.sendMessageToSession.mockImplementationOnce(
      (_target, _message, options) => {
        expect(options.admission).toBe('require-idle');
        deliver = () => {
          options.checkBeforeDispatch();
          effect();
        };
      },
    );
    try {
      const request = {
        callerSessionId: PARENT,
        childSessionId: child.childSessionId,
        mode: 'if-idle' as const,
        message: 'next',
      };
      const card = await h.spawner.previewPiChild(request);
      for (const mode of ['queue', 'steer'] as const) {
        await expect(
          h.spawner.previewPiChild({ ...request, mode }),
        ).rejects.toThrow('if-idle');
        await expect(
          AgentSpawnEnvironment.withPiCall(
            { ownerId: PARENT, chatMode: 'yolo', card, check: jest.fn() },
            () => h.spawner.send({ ...request, mode }),
          ),
        ).rejects.toThrow('if-idle');
      }
      await AgentSpawnEnvironment.withPiCall(
        { ownerId: PARENT, chatMode: 'yolo', card, check: jest.fn() },
        () => h.spawner.send(request),
      );
      route.network = 'deny';
      expect(deliver).toBeDefined();
      expect(() => deliver?.()).toThrow();
      expect(effect).not.toHaveBeenCalled();
    } finally {
      h.spawner.dispose();
    }
  });

  it('rolls back checkout and releases the only slot on a late receipt failure', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
    const store = await import('./session-child-start.store');
    const original = store.piChildStartReceipt;
    const reserve = jest.spyOn(h.registry, 'reserveSlot');
    const release = jest.spyOn(h.registry, 'release');
    const receipt = jest
      .spyOn(store, 'piChildStartReceipt')
      .mockImplementationOnce(original)
      .mockImplementationOnce(() => {
        throw new Error('invalid receipt');
      });
    Object.assign(h.host, {
      piChildRoute: () => undefined,
      prepareChild: async () => ({
        target: 'claude-cli',
        model: 'resolved',
        network: 'allow',
        permission: 'yolo',
      }),
      startApprovedChild: jest.fn(),
    });
    try {
      const card = await h.spawner.previewPiChild(h.request());
      const result = await AgentSpawnEnvironment.withPiCall(
        {
          ownerId: PARENT,
          chatMode: 'yolo',
          check: jest.fn(),
          card,
        },
        () => h.spawner.start(h.request()),
      );
      expect(result).toMatchObject({
        ok: false,
        detail: expect.stringContaining('receipt'),
      });
      expect(h.provisioner.rollback).toHaveBeenCalledTimes(1);
      expect(reserve).toHaveBeenCalledTimes(1);
      const reservation = reserve.mock.results[0].value;
      expect(reservation).toBeTruthy();
      expect(release).toHaveBeenCalledWith(reservation);
      expect(h.registry.pendingOf([PARENT])).toHaveLength(0);
      const available = h.registry.reserveSlot(1);
      expect(available).not.toBeNull();
      if (available) h.registry.release(available);
    } finally {
      receipt.mockRestore();
      h.spawner.dispose();
    }
  });

  it.each(['target', 'model', 'permission', 'network', 'childConsent'])(
    'rolls back late Pi child %s drift',
    async (field) => {
      const h = makeHarness();
      const route = {
        target: 'claude-cli',
        model: 'resolved',
        network: 'allow',
        permission: 'yolo',
      };
      const launch = jest.fn();
      Object.assign(h.host, {
        piChildRoute: () => undefined,
        prepareChild: async () => route,
        startApprovedChild: async (
          _input: unknown,
          check: (actual: typeof route) => void,
        ) => {
          check({ ...route, [field]: 'changed' });
          launch();
        },
      });
      try {
        const card = await h.spawner.previewPiChild(h.request());
        expect(h.host.startChildSession).not.toHaveBeenCalled();
        const result = await AgentSpawnEnvironment.withPiCall(
          {
            ownerId: PARENT,
            chatMode: 'yolo',
            check: jest.fn(),
            card,
          },
          () => h.spawner.start(h.request()),
        );
        expect(result).toMatchObject({
          ok: false,
          refusal: 'session-start-failed',
        });
        expect(h.provisioner.rollback).toHaveBeenCalledTimes(1);
        expect(launch).not.toHaveBeenCalled();
      } finally {
        h.spawner.dispose();
      }
    },
  );

  it.each([true, false])(
    'rechecks a queued Pi start after dispatch returns (drift %s)',
    async (drift) => {
      const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
      const occupying = await h.startChild({ branch: 'feat/occupying' });
      const route = {
        target: 'copilot',
        model: 'resolved',
        network: 'allow',
        permission: 'yolo',
      };
      const launch = jest.fn();
      const prepareChild = jest.fn(async () => route);
      Object.assign(h.host, {
        piChildRoute: () => route,
        prepareChild,
        startApprovedChild: async (
          _input: unknown,
          check: (actual: typeof route) => void,
        ) => {
          check(route);
          launch();
          return { started: true, uiAnnounced: true };
        },
      });
      try {
        const card = await h.spawner.previewPiChild(h.request());
        expect(card).toMatchObject({
          target: route.target,
          folder: WORKTREE,
          options: { model: route.model },
        });
        const result = await AgentSpawnEnvironment.withPiCall(
          {
            ownerId: PARENT,
            chatMode: 'yolo',
            check: jest.fn(),
            card,
          },
          () => h.spawner.start(h.request()),
        );
        expect(result).toMatchObject({
          ok: true,
          child: { startup: { kind: 'queued' } },
        });
        expect(AgentSpawnEnvironment.piCall).toBeUndefined();
        expect(launch).not.toHaveBeenCalled();
        if (drift) route.target = 'another adapter';
        h.registry.markEnded(occupying.childSessionId, 'ended', 'done');
        for (let microtask = 0; microtask < 100; microtask++)
          await Promise.resolve();
        // Preview and start both resolve the route for the calling session.
        expect(prepareChild).toHaveBeenCalledTimes(2);
        for (const call of [1, 2])
          expect(prepareChild).toHaveBeenNthCalledWith(
            call,
            expect.objectContaining({ parentSessionId: PARENT }),
          );
        expect(launch).toHaveBeenCalledTimes(drift ? 0 : 1);
        expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
      } finally {
        h.spawner.dispose();
      }
    },
  );
  it('uses the routed model and effort and stores their sources on the snapshot', async () => {
    const h = makeHarness();
    const router = {
      route: jest.fn().mockResolvedValue({
        reason: { rule: 'code-work-kind', input: 'workKind: code' },
        candidates: [],
        model: 'claude-opus-4',
        effort: 'high',
        modelSource: 'model',
        effortSource: 'ranking',
      }),
    };
    const result = await h
      .build({ router })
      .start(h.request({ workKind: 'code' }));
    expect(router.route).toHaveBeenCalledWith(
      expect.objectContaining({ workKind: 'code' }),
    );
    expect(result).toMatchObject({
      ok: true,
      child: {
        settingReason: { rule: 'code-work-kind', input: 'workKind: code' },
        model: 'claude-opus-4',
        effort: 'high',
        modelSource: 'model',
        effortSource: 'ranking',
      },
    });
    expect(router.route).toHaveBeenCalledTimes(1);
  });

  it('falls back to the host default when the routed model is refused by admission', async () => {
    const h = makeHarness();
    h.host.resolveChildModel.mockResolvedValueOnce({
      accepted: false,
      code: 'invalid-model',
      message: 'not admitted',
    });
    const router = {
      route: jest.fn().mockResolvedValue({
        reason: { rule: 'code-work-kind', input: 'workKind: code' },
        candidates: [],
        model: 'claude-opus-4',
        effort: 'low',
        modelSource: 'ranking',
        effortSource: 'ranking',
      }),
    };
    await expect(h.build({ router }).start(h.request())).resolves.toMatchObject(
      {
        ok: true,
        child: {
          modelSource: 'default',
          effortSource: 'ranking',
          effort: 'low',
        },
      },
    );
  });

  it('still fails the start when an explicit model is refused', async () => {
    const h = makeHarness();
    h.host.resolveChildModel.mockResolvedValueOnce({
      accepted: false,
      code: 'invalid-model',
      message: 'not admitted',
    });
    const router = { route: jest.fn() };
    await expect(
      h
        .build({ router })
        .start(h.request({ model: 'invalid', effort: 'high' })),
    ).resolves.toMatchObject({ ok: false, refusal: 'invalid-model' });
    expect(router.route).not.toHaveBeenCalled();
  });

  it('uses a router bound in the container after construction', async () => {
    const h = makeHarness();
    const scope = h.containerWith(h.host);
    const spawner = h.build({ container: scope });
    const router = {
      route: jest.fn().mockResolvedValue({
        reason: { rule: 'code-work-kind', input: 'workKind: code' },
        candidates: [],
        model: 'claude-opus-4',
        effort: 'high',
        modelSource: 'model',
        effortSource: 'ranking',
      }),
    };
    scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_SETTING_ROUTER, {
      useValue: router,
    });
    const result = await spawner.start(h.request());
    expect(result).toMatchObject({
      ok: true,
      child: { model: 'claude-opus-4' },
    });
    expect(router.route).toHaveBeenCalledTimes(1);
  });

  it('starts without routing when the router cannot be resolved', async () => {
    const h = makeHarness();
    const scope = h.containerWith(h.host);
    scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_SETTING_ROUTER, {
      useFactory: () => {
        throw new Error('router boom');
      },
    });
    const result = await h.build({ container: scope }).start(h.request());
    expect(result).toMatchObject({ ok: true });
    expect(
      h.lines.some((line: string) =>
        line.includes('child setting router could not be resolved'),
      ),
    ).toBe(true);
  });

  it('starts with the host default model and the effort floor when no router is bound', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    expect(child).toMatchObject({
      modelSource: 'default',
      effort: 'high',
      effortSource: 'ranking',
    });
    expect(h.host.listChildModels).not.toHaveBeenCalled();
  });

  it('routes before provisioner.create', async () => {
    const h = makeHarness();
    const router = {
      route: jest.fn().mockResolvedValue({
        reason: { rule: 'code-work-kind', input: 'workKind: code' },
        candidates: [],
        modelSource: 'default',
        effortSource: 'default',
      }),
    };
    await h.build({ router }).start(h.request());
    expect(router.route.mock.invocationCallOrder[0]).toBeLessThan(
      h.provisioner.create.mock.invocationCallOrder[0],
    );
  });

  it('opened payload carries model, effort, modelSource and effortSource', async () => {
    const h = makeHarness();
    const router = {
      route: jest.fn().mockResolvedValue({
        reason: { rule: 'code-work-kind', input: 'workKind: code' },
        candidates: [],
        model: 'claude-opus-4',
        effort: 'high',
        modelSource: 'model',
        effortSource: 'model',
      }),
    };
    const spawner = h.build({ router });
    await spawner.start(h.request());
    expect(spawner.listUiDescriptors()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          model: 'claude-opus-4',
          effort: 'high',
          modelSource: 'model',
          effortSource: 'model',
        }),
      ]),
    );
  });
  it('refuses an unknown model before provisioning and lists accepted values', async () => {
    const h = makeHarness();
    h.host.resolveChildModel.mockResolvedValueOnce({
      accepted: false,
      code: 'invalid-model',
      message: 'unavailable',
      acceptedModels: ['opus', 'sonnet'],
    });
    const result = await h.spawner.start({
      callerSessionId: PARENT,
      task: 'fix',
      branch: BRANCH,
      model: 'unknown',
    });
    expect(result).toMatchObject({ ok: false, refusal: 'invalid-model' });
    expect(result.ok ? '' : result.detail).toContain('opus, sonnet');
    expect(h.provisioner.create).not.toHaveBeenCalled();
  });

  it('refuses an unavailable catalog before provisioning', async () => {
    const h = makeHarness();
    h.host.resolveChildModel.mockResolvedValueOnce({
      accepted: false,
      code: 'model-catalog-unavailable',
      message: 'catalog offline',
    });
    const result = await h.spawner.start({
      callerSessionId: PARENT,
      task: 'fix',
      branch: BRANCH,
      model: 'opus',
    });
    expect(result).toMatchObject({
      ok: false,
      refusal: 'model-catalog-unavailable',
      detail: 'catalog offline',
    });
    expect(h.provisioner.create).not.toHaveBeenCalled();
  });

  it('releases the slot after a model refusal and after a thrown catalog error', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
    h.host.resolveChildModel.mockResolvedValueOnce({
      accepted: false,
      code: 'invalid-model',
      message: 'unavailable',
    });
    const refused = await h.spawner.start({
      callerSessionId: PARENT,
      task: 'fix',
      branch: BRANCH,
      model: 'unknown',
    });
    expect(refused).toMatchObject({ ok: false, refusal: 'invalid-model' });
    h.host.resolveChildModel.mockRejectedValueOnce(
      new Error('catalog exploded'),
    );
    const thrown = await h.spawner.start({
      callerSessionId: PARENT,
      task: 'fix',
      branch: BRANCH,
      model: 'opus',
    });
    expect(thrown).toMatchObject({
      ok: false,
      refusal: 'model-catalog-unavailable',
    });
    expect(thrown.ok ? '' : thrown.detail).toContain('catalog exploded');
    expect(h.provisioner.create).not.toHaveBeenCalled();
    expect(h.registry.reserveSlot(1)).not.toBeNull();
  });

  it('reports an empty task before it reads the model catalog', async () => {
    const h = makeHarness();
    const result = await h.spawner.start({
      callerSessionId: PARENT,
      task: ' ',
      branch: BRANCH,
      model: 'unknown',
    });
    expect(result).toMatchObject({ ok: false, refusal: 'invalid-arguments' });
    expect(h.host.resolveChildModel).not.toHaveBeenCalled();
  });

  it('makes no catalog call and passes no model but the effort floor when no router is bound', async () => {
    const h = makeHarness();
    const child = await h.startChild({});
    expect(h.host.resolveChildModel).not.toHaveBeenCalled();
    expect(child.model).toBeUndefined();
    expect(child.effort).toBe('high');
  });

  it('passes resolved model and effort into the child record and host launch', async () => {
    const h = makeHarness();
    h.host.resolveChildModel.mockResolvedValueOnce({
      accepted: true,
      resolvedModel: 'claude-opus-4',
    });
    const child = await h.startChild({ model: 'opus', effort: 'high' });
    expect(child).toMatchObject({ model: 'claude-opus-4', effort: 'high' });
    expect(h.host.startChildSession).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'claude-opus-4', effort: 'high' }),
    );
  });
  it('links, registers policy and MCP root, then starts on the host', async () => {
    const h = makeHarness({
      config: {
        'agentSessions.bashAllowlist': ['git status'],
        'agentSessions.permissionDenyWindowMs': 30_000,
      },
    });
    // A limit exists only below yolo; a yolo parent gives an unlimited child.
    h.parentLevel.value = 'ask';

    const child = await h.startChild({
      taskFolder: '.ptah/specs/TASK_2026_001',
      deliverables: ['report.md'],
      taskId: 'TASK_2026_001',
      baseRef: 'origin/main',
      model: 'claude-x',
    });

    expect(h.provisioner.create).toHaveBeenCalledWith(
      ROOT,
      BRANCH,
      'origin/main',
      expect.any(AbortSignal),
      expect.any(Function),
      child.childSessionId,
    );
    expect(child).toMatchObject({
      parentSessionId: PARENT,
      parentSdkSessionId: PARENT_SDK,
      label: 'parser fix',
      taskId: 'TASK_2026_001',
      branch: BRANCH,
      baseRef: SHA,
      workspaceRoot: ROOT,
      worktreePath: WORKTREE,
      taskFolder: resolve(WORKTREE, '.ptah/specs/TASK_2026_001'),
      deliverables: [
        resolve(WORKTREE, '.ptah/specs/TASK_2026_001', 'report.md'),
      ],
      status: 'starting',
      subagentPtahTools: 'available',
      startedAt: new Date(PROVISIONED_AT).toISOString(),
      turnsSettled: 0,
    });
    expect(h.policies.get(child.childSessionId)).toEqual({
      bashAllowlist: ['git status'],
      writableRoot: WORKTREE,
      denyWindowMs: 30_000,
      ownerLabel: 'child session parser fix',
      parentRoutingId: PARENT,
      childLabel: `parser fix (${BRANCH})`,
      limitedByChild: true,
    });
    expect(h.registrar.retainRoot).toHaveBeenCalledWith(WORKTREE);

    const input = h.host.startChildSession.mock.calls[0][0];
    expect(input).toMatchObject({
      tabId: child.childSessionId,
      workspaceRoot: ROOT,
      worktreePath: WORKTREE,
      sessionName: 'parser fix',
      model: 'claude-x',
    });
    expect(input.prompt).toMatch(/^<ptah-session-contract>/);
    expect(input.prompt).toContain('For initial and later parent fixes');
    expect(input.prompt).toMatch(/Fix the parser$/);
    expect(input.descriptor).toEqual({
      tabId: child.childSessionId,
      sessionId: null,
      parentTabId: PARENT,
      parentSessionId: PARENT_SDK,
      workspaceRoot: ROOT,
      worktreePath: WORKTREE,
      branch: BRANCH,
      label: 'parser fix',
      taskId: 'TASK_2026_001',
      displayPrompt: 'Fix the parser',
      startedAt: PROVISIONED_AT,
      model: 'claude-x',
      effort: 'high',
      modelSource: 'pin',
      effortSource: 'ranking',
    });
  });

  it('keeps a slash-command task first in the prompt', async () => {
    const h = makeHarness();
    await h.startChild({ task: '/orchestrate TASK_2026_001' });
    expect(h.host.startChildSession.mock.calls[0][0].prompt).toMatch(
      /^\/orchestrate TASK_2026_001\n\n<ptah-session-contract>/,
    );
  });

  it('starts with subagent Ptah tools unavailable when the registrar declines', async () => {
    const h = makeHarness();
    h.registrar.retainRoot.mockResolvedValueOnce({
      registered: false,
      reason: 'busy',
    });
    const child = await h.startChild();
    expect(child.subagentPtahTools).toBe('unavailable');
  });

  it('cancels provider setup and releases a root retained after the parent stops the child', async () => {
    const h = makeHarness();
    try {
      let finishRetain!: (retention: { registered: boolean }) => void;
      const retention = new Promise<{ registered: boolean }>((resolve) => {
        finishRetain = resolve;
      });
      let enteredRetain!: () => void;
      const entered = new Promise<void>((resolve) => {
        enteredRetain = resolve;
      });
      h.registrar.retainRoot.mockImplementationOnce(() => {
        enteredRetain();
        return retention;
      });
      const starting = h.spawner.start(h.request());
      await entered;
      const [child] = h.registry.live();
      if (!child) throw new Error('expected a child in provider setup');
      await expect(
        h.spawner.stop({
          callerSessionId: PARENT,
          childSessionId: child.childSessionId,
        }),
      ).resolves.toMatchObject({ ok: true, child: { status: 'stopped' } });
      finishRetain({ registered: true });
      await expect(starting).resolves.toMatchObject({
        ok: false,
        refusal: 'session-start-failed',
      });
      expect(h.host.startChildSession).not.toHaveBeenCalled();
      expect(h.registrar.releaseRoot).toHaveBeenCalledTimes(1);
      expect(h.registrar.releaseRoot).toHaveBeenCalledWith(WORKTREE);
    } finally {
      h.spawner.dispose();
    }
  });

  it('keeps failed provider rollback retryable under the checkout owner', async () => {
    const h = makeHarness();
    try {
      h.provisioner.create.mockImplementationOnce(
        async (
          _root,
          _branch,
          _base,
          _signal,
          onLeaseAcquired,
          childStartId,
        ) => {
          onLeaseAcquired?.();
          return {
            ok: true,
            worktree: {
              root: ROOT,
              branch: BRANCH,
              worktreePath: WORKTREE,
              baseSha: SHA,
              childStartId,
            },
          };
        },
      );
      h.host.startChildSession.mockRejectedValueOnce(
        new Error('provider setup failed'),
      );
      h.provisioner.rollback.mockResolvedValueOnce([
        { step: 'remove-worktree', ok: false },
      ]);
      const first = await h.spawner.start(h.request());
      if (first.ok || !first.childSessionId)
        throw new Error('expected a failed start');
      expect(first.reconciliationRequired).toEqual({
        branch: BRANCH,
        worktreePath: WORKTREE,
        baseSha: SHA,
      });
      expect(h.provisioner.commitCheckout).not.toHaveBeenCalled();
      h.provisioner.reconcile.mockResolvedValueOnce({ kind: 'complete' });
      await expect(h.spawner.start(h.request())).resolves.toMatchObject({
        ok: true,
        child: { childSessionId: first.childSessionId },
      });
    } finally {
      h.spawner.dispose();
    }
  });
});

describe('SessionSpawnerService.start — host failure rollback', () => {
  it.each([
    [
      'returns started: false',
      async () => ({ started: false, error: 'sdk down' }),
    ],
    [
      'throws',
      async () => {
        throw new Error('sdk down');
      },
    ],
  ])('rolls back in reverse when the host %s', async (_label, impl) => {
    const h = makeHarness({ config: { 'agentSessions.maxConcurrent': 1 } });
    // A yolo parent gives a child with no policy; the policy step needs a limit.
    h.parentLevel.value = 'ask';
    h.host.startChildSession.mockImplementationOnce(impl as never);

    const result = await h.spawner.start(h.request());

    expect(result).toEqual({
      ok: false,
      refusal: 'session-start-failed',
      detail: 'sdk down',
      childSessionId: expect.any(String),
      rollback: [
        { step: 'release-mcp-root', ok: true },
        { step: 'release-policy', ok: true },
        { step: 'remove-link', ok: true },
        { step: 'remove-worktree', ok: true },
        { step: 'delete-branch', ok: true },
      ],
    });
    const tabId = h.host.startChildSession.mock.calls[0][0].tabId;
    // The exact string retained is the exact string released.
    expect(h.registrar.releaseRoot).toHaveBeenCalledWith(
      h.registrar.retainRoot.mock.calls[0][0],
    );
    expect(h.policies.get(tabId)).toBeUndefined();
    expect(h.registry.get(tabId)).toMatchObject({
      terminalStatus: 'failed',
      endReason: 'sdk down',
    });
    expect(h.provisioner.rollback).toHaveBeenCalledWith(
      expect.objectContaining({ worktreePath: WORKTREE, branch: BRANCH }),
    );
    expect(h.registry.reserveSlot(1)).not.toBeNull();
  });
});

describe('SessionSpawnerService — settle and completion push', () => {
  it('binds the SDK id from the resolved callback and pushes one completion per settled turn', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.idResolved.notifyAll({
      tabId: child.childSessionId,
      realSessionId: CHILD_SDK,
      timestamp: 1,
    });
    h.phases.set(CHILD_SDK, 'idle');

    h.turnEnded(CHILD_SDK, {
      lastAssistantMessage:
        '<!-- spoken: omitted -->\ndone\n<!-- spoken: also omitted -->',
    });
    await flush();

    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    const [subject, settle] = h.notifier.signalSessionChild.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(subject).toMatchObject({
      childSessionId: child.childSessionId,
      label: 'parser fix',
      parentSessionIds: [PARENT, PARENT_SDK],
      task: 'Fix the parser',
      worktreePath: WORKTREE,
      branch: BRANCH,
      startedAt: new Date(PROVISIONED_AT).toISOString(),
      lastRecap: 'done',
    });
    expect(settle).toEqual({
      turn: 1,
      status: 'completed',
      completedAt: new Date(1000).toISOString(),
      // Send-time cause lookup (TASK_2026_2378 D16).
      latestCause: expect.any(Function),
    });
    const status = h.spawner.status({ callerSessionId: PARENT });
    expect(status).toMatchObject({
      ok: true,
      children: [
        {
          sdkSessionId: CHILD_SDK,
          status: 'idle',
          turnsSettled: 1,
          lastCompletion: { turn: 1, verdict: 'unverified', delivered: true },
        },
      ],
    });
  });

  it('keeps a Codex child idle after its settled turn when the turn-state record is cleared', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.idResolved.notifyAll({
      tabId: child.childSessionId,
      realSessionId: CHILD_SDK,
      timestamp: 1,
    });
    h.phases.set(CHILD_SDK, 'generating');
    // The Codex turn stream publishes its native terminal on the adapter bus.
    h.turnEnded(CHILD_SDK, {
      lastAssistantMessage: 'wrote probe.md',
      turnRevision: 3,
    });
    await flush();
    // The broadcaster clears the turn-state record when the turn stream exits.
    h.phases.delete(CHILD_SDK);

    expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
      ok: true,
      children: [
        {
          sdkSessionId: CHILD_SDK,
          status: 'idle',
          turnsSettled: 1,
          lastRecap: 'wrote probe.md',
        },
      ],
    });
  });

  it('delivers failed -> clear -> completed Codex turns as two separate settled turns', async () => {
    const h = makeHarness();
    h.notifier.signalSessionChild.mockImplementation(
      async (subject: unknown, settle: unknown) =>
        ({
          delivered: true,
          parentSessionId: PARENT,
          envelope: buildSessionChildCompletionEnvelope(
            subject as SessionChildCompletionSubject,
            settle as SessionChildSettle,
            [],
          ),
        }) as SessionChildCompletionDelivery,
    );
    const child = await h.startChild();
    const turnState = new SessionTurnStateRegistry();
    h.idResolved.notifyAll({
      tabId: child.childSessionId,
      realSessionId: CHILD_SDK,
      timestamp: 1,
    });

    const rev1 = turnState.openTurn(CHILD_SDK);
    turnState.recordFailure(CHILD_SDK, {
      error: 'unknown',
      terminalReason: null,
    });
    turnState.settleTurn(CHILD_SDK);
    h.adapterEvents.emitTurnFailed({
      sessionId: CHILD_SDK,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: 'boom',
      terminalReason: null,
      turnRevision: rev1,
      source: 'result',
      timestamp: 10,
    });
    await flush();
    turnState.clear(CHILD_SDK);

    const rev2 = turnState.openTurn(CHILD_SDK);
    turnState.settleTurn(CHILD_SDK, 'completed');
    h.turnEnded(CHILD_SDK, {
      lastAssistantMessage: 'recovered',
      terminalReason: 'completed',
      turnRevision: rev2,
      timestamp: 20,
    });
    await flush();

    expect(rev2).toBeGreaterThan(rev1);
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(2);
    expect(h.notifier.signalSessionChild.mock.calls[0][1]).toMatchObject({
      turn: 1,
      status: 'failed',
    });
    expect(h.notifier.signalSessionChild.mock.calls[1][1]).toMatchObject({
      turn: 2,
      status: 'completed',
    });
    expect(h.notifier.signalSessionChild.mock.calls[1][1]).not.toHaveProperty(
      'correction',
    );
    expect(h.registry.get(child.childSessionId)).toMatchObject({
      turnsSettled: 2,
      lastRecap: 'recovered',
      lastCompletion: { turn: 2, verdict: 'unverified' },
    });
  });

  it('delivers completed -> clear -> failed Codex turns as two separate settled turns without correction', async () => {
    const h = makeHarness();
    h.notifier.signalSessionChild.mockImplementation(
      async (subject: unknown, settle: unknown) =>
        ({
          delivered: true,
          parentSessionId: PARENT,
          envelope: buildSessionChildCompletionEnvelope(
            subject as SessionChildCompletionSubject,
            settle as SessionChildSettle,
            [],
          ),
        }) as SessionChildCompletionDelivery,
    );
    const child = await h.startChild();
    const turnState = new SessionTurnStateRegistry();
    h.idResolved.notifyAll({
      tabId: child.childSessionId,
      realSessionId: CHILD_SDK,
      timestamp: 1,
    });

    const rev1 = turnState.openTurn(CHILD_SDK);
    turnState.settleTurn(CHILD_SDK, 'completed');
    h.turnEnded(CHILD_SDK, {
      lastAssistantMessage: 'first ok',
      terminalReason: 'completed',
      turnRevision: rev1,
      timestamp: 10,
    });
    await flush();
    turnState.clear(CHILD_SDK);

    const rev2 = turnState.openTurn(CHILD_SDK);
    turnState.recordFailure(CHILD_SDK, {
      error: 'unknown',
      terminalReason: null,
    });
    turnState.settleTurn(CHILD_SDK);
    h.adapterEvents.emitTurnFailed({
      sessionId: CHILD_SDK,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: 'boom',
      terminalReason: null,
      turnRevision: rev2,
      source: 'result',
      timestamp: 20,
    });
    await flush();

    expect(rev2).toBeGreaterThan(rev1);
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(2);
    expect(h.notifier.signalSessionChild.mock.calls[0][1]).toMatchObject({
      turn: 1,
      status: 'completed',
    });
    expect(h.notifier.signalSessionChild.mock.calls[1][1]).toMatchObject({
      turn: 2,
      status: 'failed',
    });
    expect(h.notifier.signalSessionChild.mock.calls[1][1]).not.toHaveProperty(
      'correction',
    );
    expect(h.registry.get(child.childSessionId)).toMatchObject({
      turnsSettled: 2,
      lastCompletion: { turn: 2, verdict: 'failed' },
    });
  });

  it('dedupes a repeated event timestamp', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.turnEnded(child.childSessionId, { timestamp: 7 });
    h.turnEnded(child.childSessionId, { timestamp: 7 });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
  });

  it('does not push while background tasks run; status reads waiting', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.phases.set(child.childSessionId, 'awaiting-background');

    h.turnEnded(child.childSessionId, {
      backgroundTasks: [{ taskId: 't1' }] as never,
    });
    await flush();

    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
    expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
      children: [{ status: 'waiting' }],
    });
  });

  it('signals only the last turn when queued input drains', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.adapter.queuedInputCount.mockReturnValue(1);
    h.turnEnded(childSessionId, { timestamp: 7, turnRevision: 7 });
    await flush();
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();

    h.adapter.queuedInputCount.mockReturnValue(0);
    h.turnEnded(childSessionId, { timestamp: 8, turnRevision: 8 });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
  });

  it('signals both revisions when the queue stays empty', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.adapter.queuedInputCount.mockReturnValue(0);
    h.turnEnded(childSessionId, { timestamp: 7, turnRevision: 7 });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    h.turnEnded(childSessionId, { timestamp: 8, turnRevision: 8 });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(2);
  });

  it('settles a queued turn after 30 seconds without another turn end', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.adapter.queuedInputCount.mockReturnValue(1);
    h.turnEnded(childSessionId);
    await jest.advanceTimersByTimeAsync(29_999);
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
  });

  it('waits through generation and signals only the drained turn', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.adapter.queuedInputCount.mockReturnValue(1);
    h.turnEnded(childSessionId, { turnRevision: 1 });
    h.phases.set(childSessionId, 'generating');
    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();

    h.phases.set(childSessionId, 'idle');
    h.adapter.queuedInputCount.mockReturnValue(0);
    h.turnEnded(childSessionId, { turnRevision: 2 });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
  });

  it.each(['generation', 'a live lane', 'a background task'])(
    'rechecks %s at the deadline and settles once after it clears',
    async (busy) => {
      const h = makeHarness();
      const { childSessionId } = await h.startChild();
      h.adapter.queuedInputCount.mockReturnValue(1);
      h.turnEnded(childSessionId);
      if (busy === 'generation') h.phases.set(childSessionId, 'generating');
      if (busy === 'a live lane') {
        h.lanes.push({
          agentId: 'lane',
          parentSessionId: childSessionId,
          status: 'running',
        } as AgentProcessInfo);
      }
      if (busy === 'a background task') {
        h.liveBackgroundTasks.set(childSessionId, [{ taskId: 'task' }]);
      }
      await jest.advanceTimersByTimeAsync(30_000);
      expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();

      h.phases.set(childSessionId, 'idle');
      h.lanes.length = 0;
      h.liveBackgroundTasks.delete(childSessionId);
      await jest.advanceTimersByTimeAsync(30_000);
      expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(30_000);
      expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    },
  );

  it('reads live background tasks, not the turn-end snapshot, at the queued-input deadline', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.adapter.queuedInputCount.mockReturnValue(1);
    // The turn ends with an empty background-task snapshot, so the fallback arms.
    h.turnEnded(childSessionId, { backgroundTasks: [] });
    // A later `background_tasks_changed` updates live turn state only; no new
    // turn-ended event refreshes the snapshot the fallback holds.
    h.liveBackgroundTasks.set(childSessionId, [{ taskId: 'late-task' }]);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();

    h.liveBackgroundTasks.set(childSessionId, []);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
  });

  it('settles the latest queued turn at the first 30 second deadline', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.adapter.queuedInputCount.mockReturnValue(1);
    for (const turnRevision of [1, 2, 3]) {
      if (turnRevision > 1) await jest.advanceTimersByTimeAsync(10_000);
      h.turnEnded(childSessionId, {
        turnRevision,
        lastAssistantMessage: 'turn ' + turnRevision,
      });
    }
    await jest.advanceTimersByTimeAsync(9_999);
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    expect(h.notifier.signalSessionChild.mock.calls[0][0]).toMatchObject({
      lastRecap: 'turn 3',
    });
  });

  it('passes turnRecap, lastRecapAt, and lastParentMessageAt into the subject and clears turnRecap when empty', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.idResolved.notifyAll({
      tabId: child.childSessionId,
      realSessionId: CHILD_SDK,
      timestamp: 1,
    });
    h.phases.set(CHILD_SDK, 'idle');

    // Turn 1 settles with a recap at timestamp 1000.
    h.turnEnded(CHILD_SDK, {
      lastAssistantMessage: '<!-- spoken: omitted -->\n  turn one recap  ',
      timestamp: 1000,
    });
    await flush();

    const subject1 = h.notifier.signalSessionChild.mock
      .calls[0][0] as SessionChildCompletionSubject;
    expect(subject1.turnRecap).toBe('turn one recap');
    expect(subject1.lastRecap).toBe('turn one recap');
    expect(subject1.lastRecapAt).toBe(new Date(1000).toISOString());
    expect(subject1.lastParentMessageAt).toBeUndefined();

    // Parent sends a message, setting lastParentMessageAt.
    await h.spawner.send({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
      message: 'follow up',
      mode: 'queue',
    });
    const sentAt = h.registry.get(child.childSessionId)?.lastParentMessageAt;
    expect(sentAt).toEqual(expect.any(String));

    // Turn 2 settles with an empty recap (only spoken block / whitespace).
    h.turnEnded(CHILD_SDK, {
      lastAssistantMessage: '<!-- spoken: omitted -->\n   ',
      timestamp: 2000,
    });
    await flush();

    const subject2 = h.notifier.signalSessionChild.mock
      .calls[1][0] as SessionChildCompletionSubject;
    expect(subject2.turnRecap).toBeUndefined();
    expect(subject2.lastRecap).toBe('turn one recap');
    expect(subject2.lastRecapAt).toBe(new Date(1000).toISOString());
    expect(subject2.lastParentMessageAt).toBe(sentAt);
  });

  it('keeps the deferred settle after a still-active refusal', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.adapter.queuedInputCount.mockReturnValue(1);
    h.turnEnded(childSessionId);
    h.lifecycle.find.mockReturnValue(undefined);
    h.phases.set(childSessionId, 'idle');
    h.adapter.interruptSession.mockImplementation(async () => undefined);
    h.adapter.endSession.mockImplementation(() => undefined);
    await expect(
      h.spawner.stop({ callerSessionId: PARENT, childSessionId }),
    ).resolves.toMatchObject({ ok: false, reason: 'still-active' });
    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
  });

  it('reads the current stop state from a previously signalled subject', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.turnEnded(childSessionId);
    await flush();
    const subject = h.notifier.signalSessionChild.mock
      .calls[0][0] as SessionChildCompletionSubject;
    expect(subject.endState?.()).toBeUndefined();
    await h.spawner.stop({ callerSessionId: PARENT, childSessionId });
    expect(subject.endState?.()).toEqual({
      status: 'stopped',
      endedAt: h.registry.get(childSessionId)?.endedAt,
      reason: 'stopped-by-parent',
    });
  });

  it('cancels the deferred settle when the child stops', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.adapter.queuedInputCount.mockReturnValue(1);
    h.turnEnded(childSessionId);
    await flush();
    await h.spawner.stop({ callerSessionId: PARENT, childSessionId });
    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
  });

  it('does not push while a CLI lane the child spawned is running', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.phases.set(child.childSessionId, 'idle');
    h.lanes.push({
      agentId: 'lane-1',
      status: 'running',
      parentSessionId: child.childSessionId,
    } as AgentProcessInfo);

    h.turnEnded(child.childSessionId);
    await flush();

    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
    expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
      children: [{ status: 'waiting' }],
    });
  });

  it('keeps a child waiting when its only CLI lane is starting', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.phases.set(child.childSessionId, 'idle');
    h.lanes.push({
      agentId: 'lane-starting',
      status: 'starting',
      parentSessionId: child.childSessionId,
    } as AgentProcessInfo);
    h.turnEnded(child.childSessionId);
    await flush();
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
    expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
      children: [{ status: 'waiting' }],
    });
  });

  it('pushes failed for a failed turn', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: null,
      timestamp: 5,
    });
    await flush();
    expect(h.notifier.signalSessionChild.mock.calls[0][1]).toMatchObject({
      turn: 1,
      status: 'failed',
    });
  });

  it('settles a max_turns result failed with cause max-turns', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.notifier.signalSessionChild.mockImplementationOnce(
      async (subject: unknown, settle: { turn: number }) =>
        ({
          delivered: true,
          parentSessionId: PARENT,
          envelope: buildSessionChildCompletionEnvelope(
            subject as SessionChildCompletionSubject,
            settle as SessionChildSettle,
            [],
          ),
        }) as SessionChildCompletionDelivery,
    );
    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: 'ran out of turns',
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: 'max_turns',
      timestamp: 5,
    });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    expect(h.notifier.signalSessionChild.mock.calls[0][1]).toMatchObject({
      turn: 1,
      status: 'failed',
      cause: 'max-turns',
    });
    expect(h.registry.get(child.childSessionId)?.lastCompletion).toMatchObject({
      turn: 1,
      verdict: 'failed',
      delivered: true,
      cause: 'max-turns',
    });
  });

  it('settles a turn once when the hook and the result subtype both end it', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    // Both emitters captured the SAME turn's revision at their own emission
    // point (production code reads it there, not later from live phase —
    // TASK_2026_2378 review finding 1), even though by the time the second
    // event's handler runs, the registry has already settled past
    // `generating` for this turn.
    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: 'max_turns',
      timestamp: 5,
      turnRevision: 7,
      source: 'result',
    });
    h.turnEnded(child.childSessionId, { timestamp: 6, turnRevision: 7 });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    expect(h.notifier.signalSessionChild.mock.calls[0][1]).toMatchObject({
      status: 'failed',
      cause: 'max-turns',
    });
    expect(h.registry.get(child.childSessionId)?.turnsSettled).toBe(1);

    // A later turn (new revision) settles again.
    h.turnEnded(child.childSessionId, { timestamp: 7, turnRevision: 8 });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(2);
  });

  it('settles once when the turn ends before any assistant chunk (no revision to read)', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    // No `markGenerating` ever ran for this turn, so the emitter had no
    // open record to read a revision from — `turnRevision` is absent, as it
    // would be for a real early-abort result.
    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: 'max_turns',
      timestamp: 5,
    });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    expect(h.registry.get(child.childSessionId)?.lastCompletion).toMatchObject({
      turn: 1,
      cause: 'max-turns',
    });
  });

  it('corrects an already-settled StopFailure cause once the max_turns result arrives', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    // StopFailure fires first with its generic, hook-only cause.
    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: null,
      timestamp: 5,
      turnRevision: 7,
    });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    expect(h.registry.get(child.childSessionId)?.lastCompletion).toMatchObject({
      cause: 'provider-error',
    });

    // The result arrives moments later, carrying the same turn's revision
    // and the SDK's actual `error_max_turns` subtype.
    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: 'max_turns',
      timestamp: 6,
      turnRevision: 7,
      source: 'result',
    });
    await flush();
    // Same status ('failed'): the cause is corrected in place, with no
    // second notification to the parent.
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    expect(h.registry.get(child.childSessionId)?.lastCompletion).toMatchObject({
      turn: 1,
      cause: 'max-turns',
    });
  });

  it('settles a turn deferred by a Stop with background tasks once the max_turns result arrives', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    // `onTurnEnded` defers (no settle) while background tasks are pending.
    h.turnEnded(child.childSessionId, {
      timestamp: 5,
      turnRevision: 7,
      backgroundTasks: [{ taskId: 't1' }] as never,
    });
    await flush();
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();

    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: 'max_turns',
      timestamp: 6,
      turnRevision: 7,
    });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    expect(h.registry.get(child.childSessionId)?.lastCompletion).toMatchObject({
      turn: 1,
      cause: 'max-turns',
    });
  });

  it('keeps a deferred settle when a stale duplicate turn-failed event arrives', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.turnEnded(childSessionId, { timestamp: 5, turnRevision: 1 });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);

    h.adapter.queuedInputCount.mockReturnValue(1);
    h.turnEnded(childSessionId, {
      timestamp: 6,
      turnRevision: 2,
      lastAssistantMessage: 'turn 2',
    });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);

    // A duplicate, no-revision turn-failed event for the already-settled
    // turn 1 must not wipe the unrelated deferred settle for turn 2.
    h.adapterEvents.emitTurnFailed({
      sessionId: childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: null,
      timestamp: 5,
    });
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(2);
    expect(h.notifier.signalSessionChild.mock.calls[1][0]).toMatchObject({
      lastRecap: 'turn 2',
    });
  });

  describe('Stop/result turn correlation (TASK_2026_2378 D9/D10)', () => {
    /** Notifier that builds the real envelope, so verdicts follow status. */
    function realEnvelopes(h: ReturnType<typeof makeHarness>): void {
      h.notifier.signalSessionChild.mockImplementation(
        async (subject: unknown, settle: { turn: number }) =>
          ({
            delivered: true,
            parentSessionId: PARENT,
            envelope: buildSessionChildCompletionEnvelope(
              subject as SessionChildCompletionSubject,
              settle as SessionChildSettle,
              [],
            ),
          }) as SessionChildCompletionDelivery,
      );
    }
    function maxTurnsResult(
      h: ReturnType<typeof makeHarness>,
      sessionId: string,
      turnRevision: number,
    ): void {
      h.adapterEvents.emitTurnFailed({
        sessionId,
        cwd: WORKTREE,
        lastAssistantMessage: 'ran out of turns',
        error: 'unknown' as never,
        errorDetails: null,
        terminalReason: 'max_turns',
        timestamp: 6,
        turnRevision,
        source: 'result',
      });
    }

    it('re-delivers a Stop-completed turn as a correction when the result reports error_max_turns', async () => {
      const h = makeHarness();
      const child = await h.startChild();
      realEnvelopes(h);

      h.turnEnded(child.childSessionId, { timestamp: 5, turnRevision: 3 });
      maxTurnsResult(h, child.childSessionId, 3);
      await flush();
      await flush();

      expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(2);
      expect(h.notifier.signalSessionChild.mock.calls[0][1]).toMatchObject({
        turn: 1,
        status: 'completed',
      });
      expect(h.notifier.signalSessionChild.mock.calls[0][1]).not.toHaveProperty(
        'correction',
      );
      expect(h.notifier.signalSessionChild.mock.calls[1][1]).toMatchObject({
        turn: 1,
        status: 'failed',
        cause: 'max-turns',
        correction: true,
      });
      const record = h.registry.get(child.childSessionId);
      expect(record?.turnsSettled).toBe(1);
      expect(record?.lastCompletion).toMatchObject({
        turn: 1,
        verdict: 'failed',
        delivered: true,
        cause: 'max-turns',
      });
    });

    // Covers pre-correlated turn ids only: the Stop carries the same turn id
    // as the result. Live hook/result ordering is decision D17.
    it('keeps the result outcome when a stale Stop for the same pre-correlated turn id lands after it', async () => {
      const h = makeHarness();
      const child = await h.startChild();
      realEnvelopes(h);

      maxTurnsResult(h, child.childSessionId, 3);
      h.turnEnded(child.childSessionId, { timestamp: 7, turnRevision: 3 });
      await flush();
      await flush();

      expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
      const record = h.registry.get(child.childSessionId);
      expect(record?.turnsSettled).toBe(1);
      expect(record?.lastCompletion).toMatchObject({
        turn: 1,
        verdict: 'failed',
        cause: 'max-turns',
      });
    });

    it('treats two hook events with the same pre-chunk revision as two turns', async () => {
      const h = makeHarness();
      const child = await h.startChild();
      const hookFailure = (timestamp: number): void =>
        h.adapterEvents.emitTurnFailed({
          sessionId: child.childSessionId,
          cwd: WORKTREE,
          lastAssistantMessage: null,
          error: 'unknown' as never,
          errorDetails: null,
          terminalReason: null,
          timestamp,
          turnRevision: 0,
          source: 'hook',
        });

      hookFailure(5);
      await flush();
      hookFailure(6);
      await flush();

      expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(2);
      expect(h.notifier.signalSessionChild.mock.calls[0][1]).toMatchObject({
        turn: 1,
        status: 'failed',
      });
      expect(h.notifier.signalSessionChild.mock.calls[1][1]).toMatchObject({
        turn: 2,
        status: 'failed',
      });
      expect(h.registry.get(child.childSessionId)?.turnsSettled).toBe(2);
    });

    it('[review-codex-3.md finding 2] still delivers a correction when the hook and the result share the same millisecond', async () => {
      const h = makeHarness();
      const child = await h.startChild();
      realEnvelopes(h);

      // Same timestamp on both events: the old guard compared only
      // `runtime.lastSettleTimestamp === event.timestamp` before any
      // turnRevision-based dedupe ran, so the result's correction below
      // would have been dropped outright (TASK_2026_2378 D11).
      h.turnEnded(child.childSessionId, { timestamp: 5, turnRevision: 3 });
      h.adapterEvents.emitTurnFailed({
        sessionId: child.childSessionId,
        cwd: WORKTREE,
        lastAssistantMessage: 'ran out of turns',
        error: 'unknown' as never,
        errorDetails: null,
        terminalReason: 'max_turns',
        timestamp: 5,
        turnRevision: 3,
        source: 'result',
      });
      await flush();
      await flush();

      expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(2);
      expect(h.notifier.signalSessionChild.mock.calls[1][1]).toMatchObject({
        turn: 1,
        status: 'failed',
        cause: 'max-turns',
        correction: true,
      });
      expect(
        h.registry.get(child.childSessionId)?.lastCompletion,
      ).toMatchObject({
        turn: 1,
        verdict: 'failed',
        cause: 'max-turns',
      });
    });

    it("[review-codex-3.md finding 3] an older turn's suspended delivery cannot overwrite a newer turn's lastCompletion", async () => {
      const h = makeHarness();
      const child = await h.startChild();

      let releaseFirst: (() => void) | undefined;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let calls = 0;
      const defaultImpl = (
        subject: unknown,
        settle: { turn: number; cause?: SessionEndCause },
      ): Promise<SessionChildCompletionDelivery> =>
        Promise.resolve({
          delivered: true,
          parentSessionId: PARENT,
          envelope: envelope(settle.turn, settle.cause),
        });
      h.notifier.signalSessionChild.mockImplementation(
        async (subject, settle) => {
          calls += 1;
          if (calls === 1) await firstGate;
          return defaultImpl(
            subject,
            settle as { turn: number; cause?: SessionEndCause },
          );
        },
      );

      // Turn 1 fails via hook (provider-error); its delivery is suspended.
      h.adapterEvents.emitTurnFailed({
        sessionId: child.childSessionId,
        cwd: WORKTREE,
        lastAssistantMessage: null,
        error: 'unknown' as never,
        errorDetails: null,
        terminalReason: null,
        timestamp: 1,
        turnRevision: 1,
        source: 'hook',
      });
      await flush();
      // Turn 1's own result corrects its cause to max-turns while that
      // delivery is still pending — a same-status refinement, recorded in
      // the turn map even though nothing has reached `lastCompletion` yet.
      maxTurnsResult(h, child.childSessionId, 1);
      await flush();

      // Turn 2 settles normally; its delivery resolves immediately and
      // writes `lastCompletion` first.
      h.turnEnded(child.childSessionId, { timestamp: 2, turnRevision: 2 });
      await flush();
      await flush();
      expect(
        h.registry.get(child.childSessionId)?.lastCompletion,
      ).toMatchObject({ turn: 2 });

      // Turn 1's suspended delivery finally resolves. The monotonic guard
      // in `recordDelivery` must drop it rather than clobber turn 2's
      // already-written `lastCompletion` (TASK_2026_2378 D11).
      releaseFirst?.();
      await flush();
      await flush();

      expect(
        h.registry.get(child.childSessionId)?.lastCompletion,
      ).toMatchObject({ turn: 2 });
    });

    it('[review-codex-3.md finding 4] a held completion correction updates the rendered text, not just the cause field', async () => {
      const h = makeHarness();
      const child = await h.startChild();
      h.notifier.signalSessionChild.mockImplementation(
        async (subject: unknown, settle: { turn: number }) =>
          ({
            delivered: false,
            reason: 'parent-session-not-active',
            envelope: buildSessionChildCompletionEnvelope(
              subject as SessionChildCompletionSubject,
              settle as SessionChildSettle,
              [],
            ),
          }) as SessionChildCompletionDelivery,
      );

      h.adapterEvents.emitTurnFailed({
        sessionId: child.childSessionId,
        cwd: WORKTREE,
        lastAssistantMessage: null,
        error: 'unknown' as never,
        errorDetails: null,
        terminalReason: null,
        timestamp: 1,
        turnRevision: 1,
        source: 'hook',
      });
      await flush();
      const heldBefore = h.registry.get(child.childSessionId)?.heldCompletion;
      expect(heldBefore?.envelope.text).toContain('Cause: provider-error.');

      maxTurnsResult(h, child.childSessionId, 1);
      await flush();

      const [corrected] = h.spawner.takeHeldCompletions(PARENT);
      expect(corrected.cause).toBe('max-turns');
      expect(corrected.text).toContain('Cause: max-turns.');
      expect(corrected.text).not.toContain('Cause: provider-error.');
      expect(corrected.completion?.parentSignal).toContain('Cause: max-turns.');
      expect(corrected.completion?.parentSignal).not.toContain(
        'Cause: provider-error.',
      );
    });

    it("[review-codex-4.md finding 1] a 3rd turn settling does not discard turn 1's pending correction", async () => {
      const h = makeHarness();
      const child = await h.startChild();

      const gates: Array<() => void> = [];
      let calls = 0;
      h.notifier.signalSessionChild.mockImplementation(
        async (
          subject: unknown,
          settle: { turn: number; cause?: SessionEndCause },
        ) => {
          const index = calls;
          calls += 1;
          await new Promise<void>((resolve) => {
            gates[index] = resolve;
          });
          return {
            delivered: true,
            parentSessionId: PARENT,
            envelope: buildSessionChildCompletionEnvelope(
              subject as SessionChildCompletionSubject,
              settle as SessionChildSettle,
              [],
            ),
          } as SessionChildCompletionDelivery;
        },
      );

      // Turn 1 fails via hook (provider-error); its delivery is suspended.
      h.adapterEvents.emitTurnFailed({
        sessionId: child.childSessionId,
        cwd: WORKTREE,
        lastAssistantMessage: null,
        error: 'unknown' as never,
        errorDetails: null,
        terminalReason: null,
        timestamp: 1,
        turnRevision: 1,
        source: 'hook',
      });
      await flush();
      // Turn 1's own result corrects its cause to max-turns while that
      // delivery is still pending (same-status refinement, no new delivery
      // — `settled.finalizedBy` becomes 'result' in the turn map).
      maxTurnsResult(h, child.childSessionId, 1);
      await flush();

      // Turn 2 settles; its delivery is also suspended.
      h.turnEnded(child.childSessionId, { timestamp: 2, turnRevision: 2 });
      await flush();
      // Turn 3 settles. Before the fix, THIS settle() call's own prune
      // deleted turn 1's entry (age 3 - 1 = 2, and 1 < 2) purely by age,
      // even though turn 1's delivery had not resolved yet.
      h.turnEnded(child.childSessionId, { timestamp: 3, turnRevision: 3 });
      await flush();
      expect(calls).toBe(3);

      // Release turn 1's suspended delivery FIRST, before turns 2 and 3
      // have written anything to `lastCompletion` — the monotonic
      // "newer write" guard in `recordDelivery` has nothing to compare
      // against yet, so only the settledTurns lookup (if it survived) can
      // supply the authoritative max-turns cause.
      gates[0]();
      await flush();
      await flush();

      expect(
        h.registry.get(child.childSessionId)?.lastCompletion,
      ).toMatchObject({ turn: 1, cause: 'max-turns' });

      gates[1]();
      gates[2]();
      await flush();
      await flush();

      // [review-codex-7.md finding 2] Once every delivery has landed, later
      // turns must reclaim turn 1's entry. Turn 1's cause correction replaced
      // the entry by spread while its delivery ran; a per-object pending flag
      // stayed `true` on the copy and kept the entry alive forever (D15).
      h.turnEnded(child.childSessionId, { timestamp: 4, turnRevision: 4 });
      await flush();
      gates[3]();
      await flush();
      await flush();
      h.turnEnded(child.childSessionId, { timestamp: 5, turnRevision: 5 });
      await flush();
      gates[4]();
      await flush();
      await flush();
      expect(calls).toBe(5);

      // No public surface exposes the per-turn map; this local peek is the
      // only way to observe that the entry was reclaimed.
      const internals = h.spawner as unknown as {
        runtimes: Map<string, { settledTurns: Map<number, unknown> }>;
      };
      const settledTurns = internals.runtimes.get(
        child.childSessionId,
      )?.settledTurns;
      expect(settledTurns).toBeDefined();
      expect(settledTurns?.has(1)).toBe(false);
      expect(settledTurns?.has(5)).toBe(true);
    });

    it('[review-codex-4.md finding 2] a held failure corrected before delivery lands still renders the corrected cause', async () => {
      const h = makeHarness();
      const child = await h.startChild();

      let releaseHeld: (() => void) | undefined;
      const heldGate = new Promise<void>((resolve) => {
        releaseHeld = resolve;
      });
      h.notifier.signalSessionChild.mockImplementation(
        async (
          subject: unknown,
          settle: { turn: number; cause?: SessionEndCause },
        ) => {
          await heldGate;
          return {
            delivered: false,
            reason: 'parent-session-not-active',
            envelope: buildSessionChildCompletionEnvelope(
              subject as SessionChildCompletionSubject,
              settle as SessionChildSettle,
              [],
            ),
          } as SessionChildCompletionDelivery;
        },
      );

      // Turn 1 fails via hook (provider-error); its held delivery is
      // suspended on the gate above.
      h.adapterEvents.emitTurnFailed({
        sessionId: child.childSessionId,
        cwd: WORKTREE,
        lastAssistantMessage: null,
        error: 'unknown' as never,
        errorDetails: null,
        terminalReason: null,
        timestamp: 1,
        turnRevision: 1,
        source: 'hook',
      });
      await flush();
      expect(
        h.registry.get(child.childSessionId)?.heldCompletion,
      ).toBeUndefined();

      // The result corrects the SAME turn's cause to max-turns before the
      // held delivery above has landed — `correctSettledCause` has no
      // same-turn `lastCompletion` yet to patch, so the correction can only
      // reach the parent through the held delivery's own completion below.
      maxTurnsResult(h, child.childSessionId, 1);
      await flush();
      expect(
        h.registry.get(child.childSessionId)?.lastCompletion,
      ).toBeUndefined();

      releaseHeld?.();
      await flush();
      await flush();

      const [held] = h.spawner.takeHeldCompletions(PARENT);
      expect(held.cause).toBe('max-turns');
      expect(held.text).toContain('Cause: max-turns.');
      expect(held.text).not.toContain('Cause: provider-error.');
      expect(held.completion?.parentSignal).toContain('Cause: max-turns.');
      expect(held.completion?.parentSignal).not.toContain(
        'Cause: provider-error.',
      );
    });
  });

  it('binds the SDK id by cwd when the turn event arrives first', async () => {
    const h = makeHarness();
    const child = await h.startChild();

    h.turnEnded(CHILD_SDK, { cwd: `${WORKTREE}/` });
    await flush();

    expect(h.registry.get(CHILD_SDK)?.childSessionId).toBe(
      child.childSessionId,
    );
    expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
  });

  it('ignores a turn of another session in the same worktree once the child is bound', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.registry.bindSdkSessionId(child.childSessionId, CHILD_SDK);

    h.turnEnded(OTHER);
    await flush();

    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
  });
});

describe('SessionSpawnerService — parent not live: held completions', () => {
  function refusedWith(turn: number): SessionChildCompletionDelivery {
    return {
      delivered: false,
      reason: 'parent-session-not-active',
      envelope: envelope(turn),
    };
  }

  it('holds the latest completion, replaced by a newer one, returned once', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.notifier.signalSessionChild
      .mockResolvedValueOnce(refusedWith(1))
      .mockResolvedValueOnce(refusedWith(2));

    h.turnEnded(child.childSessionId, { timestamp: 1 });
    await flush();
    h.turnEnded(child.childSessionId, { timestamp: 2 });
    await flush();

    expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
      children: [
        {
          heldCompletion: { turn: 2, verdict: 'unverified' },
          lastCompletion: {
            turn: 2,
            delivered: false,
            refusal: 'parent-session-not-active',
          },
        },
      ],
    });

    expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([envelope(2)]);
    expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([]);
    expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
      children: [{ lastCompletion: { turn: 2, delivered: true } }],
    });
  });

  it('keeps the end cause on a held completion restored later', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const held: SessionChildCompletionEnvelope = {
      ...envelope(1),
      verdict: 'failed',
      cause: 'max-turns',
    };
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: false,
      reason: 'parent-session-not-active',
      envelope: held,
    } as SessionChildCompletionDelivery);
    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: 'max_turns',
      timestamp: 5,
    });
    await flush();
    expect(h.notifier.signalSessionChild.mock.calls[0][1]).toMatchObject({
      cause: 'max-turns',
    });
    expect(h.registry.get(child.childSessionId)?.lastCompletion).toMatchObject({
      turn: 1,
      delivered: false,
      cause: 'max-turns',
    });

    expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([held]);
    expect(h.registry.get(child.childSessionId)?.lastCompletion).toEqual({
      turn: 1,
      verdict: 'failed',
      delivered: true,
      cause: 'max-turns',
    });
  });

  it('records a quiet delivery on lastCompletion without clearing an earlier heldCompletion', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const heldEnvelope: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 1,
      verdict: 'delivered',
      text: 'turn 1 held',
    };
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: false,
      reason: 'parent-session-not-active',
      envelope: heldEnvelope,
    } as SessionChildCompletionDelivery);

    h.turnEnded(child.childSessionId, { timestamp: 1, turnRevision: 1 });
    await flush();
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion?.envelope,
    ).toEqual(heldEnvelope);

    const quietEnvelope: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 2,
      verdict: 'delivered',
      text: 'turn 2 quiet',
      cause: 'max-turns',
    };
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: true,
      quiet: true,
      envelope: quietEnvelope,
    });

    h.turnEnded(child.childSessionId, { timestamp: 2, turnRevision: 2 });
    await flush();

    const record = h.registry.get(child.childSessionId);
    expect(record?.lastCompletion).toEqual({
      turn: 2,
      verdict: 'delivered',
      delivered: true,
      quiet: true,
      cause: 'max-turns',
    });
    expect(record?.heldCompletion?.envelope).toEqual(heldEnvelope);
  });

  it('stores a quiet heldCompletion when none exists and hands it over via takeQuietCarried or takeHeldCompletions', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const quietEnvelope: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 1,
      verdict: 'delivered',
      text: '<agent-lane-completed agent-id="c1" agent="auth-fix" cli="ptah-session" status="completed" verdict="delivered" turn="1">\nNot new, written after the report: Carried paraphrase\n</agent-lane-completed>',
    };
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: true,
      quiet: true,
      envelope: quietEnvelope,
    });

    h.turnEnded(child.childSessionId, { timestamp: 1, turnRevision: 1 });
    await flush();

    const record = h.registry.get(child.childSessionId);
    expect(record?.heldCompletion).toMatchObject({
      quiet: true,
      envelope: quietEnvelope,
    });
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual([
      {
        childSessionId: child.childSessionId,
        childLabel: child.label,
        text: 'Carried paraphrase',
      },
    ]);
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual([]);
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion,
    ).toBeUndefined();
    expect(h.registry.get(child.childSessionId)?.lastCompletion).toMatchObject({
      turn: 1,
      delivered: true,
      quiet: true,
    });

    // When taken via takeHeldCompletions instead, quiet: true stays on lastCompletion.
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: true,
      quiet: true,
      envelope: { ...quietEnvelope, turn: 2 },
    });
    h.turnEnded(child.childSessionId, { timestamp: 2, turnRevision: 2 });
    await flush();
    const [handed] = h.spawner.takeHeldCompletions(PARENT);
    expect(handed.turn).toBe(2);
    expect(h.registry.get(child.childSessionId)?.lastCompletion).toMatchObject({
      turn: 2,
      delivered: true,
      quiet: true,
    });
  });

  it('does not store a quiet heldCompletion when a quiet completion has no recap', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.registry.update(child.childSessionId, { lastRecap: 'Older recap' });
    const plainQuietEnvelope: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 1,
      verdict: 'delivered',
      text: '<agent-lane-completed agent-id="c1" agent="auth-fix" cli="ptah-session" status="completed" verdict="delivered" turn="1">\nLast message: Older recap\n</agent-lane-completed>',
    };
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: true,
      quiet: true,
      envelope: plainQuietEnvelope,
    });

    h.turnEnded(child.childSessionId, { timestamp: 1, turnRevision: 1 });
    await flush();

    const record = h.registry.get(child.childSessionId);
    expect(record?.heldCompletion).toBeUndefined();
    expect(record?.lastCompletion).toMatchObject({
      turn: 1,
      delivered: true,
      quiet: true,
    });
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual([]);
  });

  it('preserves an earlier quiet heldCompletion across another quiet turn and passes carriedQuietNote on wake', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const quiet1: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 1,
      verdict: 'delivered',
      text: '<agent-lane-completed agent-id="c1" agent="auth-fix" cli="ptah-session" status="completed" verdict="delivered" turn="1">\nNot new, written after the report: First quiet summary\n</agent-lane-completed>',
    };
    const quiet2: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 2,
      verdict: 'delivered',
      text: '<agent-lane-completed agent-id="c1" agent="auth-fix" cli="ptah-session" status="completed" verdict="delivered" turn="2">\nNot new, written after the report: Second quiet summary\n</agent-lane-completed>',
    };
    h.notifier.signalSessionChild
      .mockResolvedValueOnce({
        delivered: true,
        quiet: true,
        envelope: quiet1,
      })
      .mockResolvedValueOnce({
        delivered: true,
        quiet: true,
        envelope: quiet2,
      });

    h.turnEnded(child.childSessionId, {
      timestamp: 1,
      turnRevision: 1,
      lastAssistantMessage: 'First quiet summary',
    });
    await flush();
    h.turnEnded(child.childSessionId, {
      timestamp: 2,
      turnRevision: 2,
      lastAssistantMessage: 'Second quiet summary',
    });
    await flush();

    const held = h.registry.get(child.childSessionId)?.heldCompletion;
    expect(held?.quiet).toBe(true);
    expect(held?.envelope.text).toContain('First quiet summary');
    expect(held?.envelope.text).toContain('Second quiet summary');

    // Next waking turn receives carriedQuietNote on the subject and clears heldCompletion once delivered.
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: true,
      parentSessionId: PARENT,
      envelope: {
        childSessionId: child.childSessionId,
        turn: 3,
        verdict: 'failed',
        text: '<agent-lane-completed turn="3"/>',
      },
    });
    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: 'New failure recap',
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: null,
      timestamp: 3,
      turnRevision: 3,
    });
    await flush();

    const wakeSubject = h.notifier.signalSessionChild.mock
      .calls[2][0] as SessionChildCompletionSubject;
    expect(wakeSubject.carriedQuietNote).toBe(
      'First quiet summary\nSecond quiet summary',
    );
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion,
    ).toBeUndefined();
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual([]);
  });

  it('preserves a quiet carry note alongside a non-quiet heldCompletion and hands both over once via takeHeldCompletions or takeQuietCarried', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const heldEnvelope: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 1,
      verdict: 'delivered',
      text: '<agent-lane-completed agent-id="c1" agent="auth-fix" cli="ptah-session" status="completed" verdict="delivered" turn="1">\nturn 1 held\n</agent-lane-completed>',
    };
    const quietEnvelope: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 2,
      verdict: 'delivered',
      text: '<agent-lane-completed agent-id="c1" agent="auth-fix" cli="ptah-session" status="completed" verdict="delivered" turn="2">\nNot new, written after the report: Quiet note after held\n</agent-lane-completed>',
    };

    h.notifier.signalSessionChild
      .mockResolvedValueOnce({
        delivered: false,
        reason: 'parent-session-not-active',
        envelope: heldEnvelope,
      } as SessionChildCompletionDelivery)
      .mockResolvedValueOnce({
        delivered: true,
        quiet: true,
        envelope: quietEnvelope,
      });

    h.turnEnded(child.childSessionId, { timestamp: 1, turnRevision: 1 });
    await flush();
    h.turnEnded(child.childSessionId, {
      timestamp: 2,
      turnRevision: 2,
      lastAssistantMessage: 'Quiet note after held',
    });
    await flush();

    expect(
      h.registry.get(child.childSessionId)?.heldCompletion?.envelope,
    ).toEqual(heldEnvelope);
    expect(h.registry.get(child.childSessionId)?.quietCarry).toBe(
      'Quiet note after held',
    );
    const statusAfterQuiet = h.spawner.status({ callerSessionId: PARENT });
    expect(statusAfterQuiet.ok).toBe(true);
    if (statusAfterQuiet.ok) {
      expect(statusAfterQuiet.children).toHaveLength(1);
      expect(
        (statusAfterQuiet.children[0] as unknown as Record<string, unknown>)[
          'quietCarry'
        ],
      ).toBeUndefined();
    }

    // Path A: takeQuietCarried consumes quietCarry without dropping the non-quiet heldCompletion.
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual([
      {
        childSessionId: child.childSessionId,
        childLabel: child.label,
        text: 'Quiet note after held',
      },
    ]);
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual([]);
    expect(h.registry.get(child.childSessionId)?.quietCarry).toBeUndefined();
    expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([heldEnvelope]);
    expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([]);

    // Path B: takeHeldCompletions hands over both when quietCarry is still pending.
    h.notifier.signalSessionChild
      .mockResolvedValueOnce({
        delivered: false,
        reason: 'parent-session-not-active',
        envelope: { ...heldEnvelope, turn: 3 },
      } as SessionChildCompletionDelivery)
      .mockResolvedValueOnce({
        delivered: true,
        quiet: true,
        envelope: { ...quietEnvelope, turn: 4 },
      });
    h.turnEnded(child.childSessionId, { timestamp: 3, turnRevision: 3 });
    await flush();
    h.turnEnded(child.childSessionId, {
      timestamp: 4,
      turnRevision: 4,
      lastAssistantMessage: 'Quiet note after held',
    });
    await flush();

    const handed = h.spawner.takeHeldCompletions(PARENT);
    expect(handed).toHaveLength(1);
    expect(handed[0].text).toContain('turn 1 held');
    expect(handed[0].text).toContain(
      'Not new, written after the report: Quiet note after held',
    );
    expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([]);
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual([]);
  });

  it('restores a quiet note for a clearWhenCollected child even if takeHeldCompletions removed it before delivery failed', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const quietEnvelope: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 1,
      verdict: 'delivered',
      text: '<agent-lane-completed agent-id="c1" agent="auth-fix" cli="ptah-session" status="completed" verdict="delivered" turn="1">\nNot new, written after the report: Pending carry\n</agent-lane-completed>',
    };
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: true,
      quiet: true,
      envelope: quietEnvelope,
    });
    h.turnEnded(child.childSessionId, { timestamp: 1, turnRevision: 1 });
    await flush();
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    expect(
      h.spawner.clearFinished({
        callerSessionId: PARENT,
        childSessionIds: [child.childSessionId],
      }),
    ).toMatchObject({ ok: true, cleared: [child.childSessionId] });

    const taken = h.spawner.takeQuietCarried(PARENT);
    expect(taken).toEqual([
      {
        childSessionId: child.childSessionId,
        childLabel: child.label,
        text: 'Pending carry',
      },
    ]);
    // Concurrent session tool call clears the ended record while the batch awaits delivery.
    expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([]);
    expect(h.registry.get(child.childSessionId)).toBeUndefined();

    // Send fails: restoring the quiet note brings back the record and note for the next attempt.
    h.spawner.restoreQuietCarried(PARENT, taken);
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual(taken);
  });

  describe('undelivered quiet notes', () => {
    const quietEnvelope = (
      childSessionId: string,
      turn: number,
      note?: string,
    ): SessionChildCompletionEnvelope => ({
      childSessionId,
      turn,
      verdict: 'delivered',
      text:
        `<agent-lane-completed agent-id="c" agent="a" cli="ptah-session" status="completed" verdict="delivered" turn="${turn}">\nsettled` +
        (note ? `\nNot new, written after the report: ${note}` : '') +
        '\n</agent-lane-completed>',
    });

    it('collecting an older held completion keeps the newer lastCompletion', async () => {
      const h = makeHarness();
      const child = await h.startChild();
      h.registry.update(child.childSessionId, {
        heldCompletion: {
          heldSince: '2026-10-01T10:00:00.000Z',
          envelope: quietEnvelope(child.childSessionId, 1),
        },
        lastCompletion: {
          turn: 2,
          verdict: 'delivered',
          delivered: true,
          quiet: true,
        },
      });
      expect(h.spawner.takeHeldCompletions(PARENT)).toHaveLength(1);
      expect(h.registry.get(child.childSessionId)).toMatchObject({
        lastCompletion: { turn: 2, quiet: true },
      });
      expect(
        h.registry.get(child.childSessionId)?.heldCompletion,
      ).toBeUndefined();
    });

    it('collects a note that has no held completion, once, and lets the child be cleared', async () => {
      const h = makeHarness();
      const child = await h.startChild({ label: 'carry-only' });
      h.registry.update(child.childSessionId, {
        quietCarry: 'Only a note',
        lastCompletion: {
          turn: 3,
          verdict: 'delivered',
          delivered: true,
          quiet: true,
        },
      });
      const [handed, ...others] = h.spawner.takeHeldCompletions(PARENT);
      expect(others).toEqual([]);
      expect(handed).toMatchObject({
        childSessionId: child.childSessionId,
        turn: 3,
        verdict: 'delivered',
      });
      expect(parseLaneEnvelope(handed.text)).toMatchObject({
        agent: 'carry-only',
        status: 'completed',
      });
      expect(handed.text).toContain(
        'Not new, written after the report: Only a note',
      );
      expect(h.registry.get(child.childSessionId)?.quietCarry).toBeUndefined();
      expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([]);
    });

    it('restores a note to its own child when two children share a label', async () => {
      const h = makeHarness();
      const a = await h.startChild({ label: 'same' });
      const b = await h.startChild({
        label: 'same',
        branch: 'fix/other-branch',
      });
      h.registry.update(a.childSessionId, {
        heldCompletion: {
          heldSince: '2026-10-01T10:00:00.000Z',
          envelope: quietEnvelope(a.childSessionId, 1),
        },
      });
      h.registry.update(b.childSessionId, { quietCarry: 'Note of b' });
      const items = h.spawner.takeQuietCarried(PARENT);
      h.spawner.restoreQuietCarried(PARENT, items);
      expect(h.registry.get(a.childSessionId)?.quietCarry).toBeUndefined();
      expect(h.registry.get(b.childSessionId)?.quietCarry).toBe('Note of b');
    });

    it('keeps a note that is restored while a newer completion is being delivered', async () => {
      const h = makeHarness();
      const child = await h.startChild();
      h.notifier.signalSessionChild.mockImplementationOnce(async () => {
        h.registry.update(child.childSessionId, {
          quietCarry: 'Restored meanwhile',
        });
        return {
          delivered: true,
          parentSessionId: PARENT,
          envelope: quietEnvelope(child.childSessionId, 1),
        };
      });
      h.turnEnded(child.childSessionId, { timestamp: 1, turnRevision: 1 });
      await flush();
      expect(h.registry.get(child.childSessionId)?.quietCarry).toBe(
        'Restored meanwhile',
      );
    });
  });

  it('re-stores quiet carried notes via restoreQuietCarried so a failed render batch does not drop them', async () => {
    const h = makeHarness();
    const child = await h.startChild({ label: 'worker-a' });
    const quietEnvelope: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 1,
      verdict: 'delivered',
      text: '<agent-lane-completed agent-id="c1" agent="worker-a" cli="ptah-session" status="completed" verdict="delivered" turn="1">\nNot new, written after the report: Restored note\n</agent-lane-completed>',
    };
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: true,
      quiet: true,
      envelope: quietEnvelope,
    });

    h.turnEnded(child.childSessionId, { timestamp: 1, turnRevision: 1 });
    await flush();

    const consumed = h.spawner.takeQuietCarried(PARENT);
    expect(consumed).toEqual([
      {
        childSessionId: child.childSessionId,
        childLabel: 'worker-a',
        text: 'Restored note',
      },
    ]);
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual([]);

    h.spawner.restoreQuietCarried(PARENT, consumed);
    expect(h.registry.get(child.childSessionId)?.quietCarry).toBe(
      'Restored note',
    );
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual([
      {
        childSessionId: child.childSessionId,
        childLabel: 'worker-a',
        text: 'Restored note',
      },
    ]);
    expect(h.spawner.takeQuietCarried(PARENT)).toEqual([]);
  });

  it('restores prior quiet note on throw and already-signalled, and restores on stale/hook-skip only when wake was not already sent', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const quietEnvelope: SessionChildCompletionEnvelope = {
      childSessionId: child.childSessionId,
      turn: 1,
      verdict: 'delivered',
      text: '<agent-lane-completed agent-id="c1" agent="auth-fix" cli="ptah-session" status="completed" verdict="delivered" turn="1">\nNot new, written after the report: Preserved quiet note\n</agent-lane-completed>',
    };

    // 1. Seed a quiet heldCompletion, then throw on turn 2 -> restored.
    h.notifier.signalSessionChild
      .mockResolvedValueOnce({
        delivered: true,
        quiet: true,
        envelope: quietEnvelope,
      })
      .mockRejectedValueOnce(new Error('transient notifier failure'));
    h.turnEnded(child.childSessionId, {
      timestamp: 1,
      turnRevision: 1,
      lastAssistantMessage: 'Preserved quiet note',
    });
    await flush();
    h.turnEnded(child.childSessionId, { timestamp: 2, turnRevision: 2 });
    await flush();
    expect(h.registry.get(child.childSessionId)?.heldCompletion?.quiet).toBe(
      true,
    );
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion?.envelope.text,
    ).toContain('Preserved quiet note');

    // 2. already-signalled -> restored.
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: false,
      reason: 'already-signalled',
    });
    h.turnEnded(child.childSessionId, { timestamp: 3, turnRevision: 3 });
    await flush();
    expect(h.registry.get(child.childSessionId)?.heldCompletion?.quiet).toBe(
      true,
    );
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion?.envelope.text,
    ).toContain('Preserved quiet note');

    // 3. Stale turn (turn 4 deferred while turn 5 wakes) returning a WAKING delivery -> NOT restored.
    let resolveStaleWake!: (d: SessionChildCompletionDelivery) => void;
    h.notifier.signalSessionChild
      .mockImplementationOnce(
        () =>
          new Promise<SessionChildCompletionDelivery>((resolve) => {
            resolveStaleWake = resolve;
          }),
      )
      .mockResolvedValueOnce({
        delivered: true,
        parentSessionId: PARENT,
        envelope: {
          childSessionId: child.childSessionId,
          turn: 5,
          verdict: 'delivered',
          text: '<agent-lane-completed turn="5"/>',
        },
      });
    h.turnEnded(child.childSessionId, { timestamp: 4, turnRevision: 4 });
    await flush();
    // Turn 5 settles and wakes while turn 4 is in flight -> lastCompletion.turn becomes 5, heldCompletion cleared.
    h.turnEnded(child.childSessionId, {
      timestamp: 5,
      turnRevision: 5,
      lastAssistantMessage: 'Turn 5 wake',
    });
    await flush();
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion,
    ).toBeUndefined();
    // Now turn 4's stale wake returns delivered: true (not quiet): must NOT restore turn 1's quiet note!
    resolveStaleWake({
      delivered: true,
      parentSessionId: PARENT,
      envelope: {
        childSessionId: child.childSessionId,
        turn: 4,
        verdict: 'delivered',
        text: '<agent-lane-completed turn="4"/>',
      },
    });
    await flush();
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion,
    ).toBeUndefined();

    // 4. Stale turn returning refused/quiet -> prior quiet note IS restored.
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: true,
      quiet: true,
      envelope: {
        ...quietEnvelope,
        turn: 6,
        text: '<agent-lane-completed turn="6">\nNot new, written after the report: Quiet turn 6\n</agent-lane-completed>',
      },
    });
    h.turnEnded(child.childSessionId, {
      timestamp: 6,
      turnRevision: 6,
      lastAssistantMessage: 'Quiet turn 6',
    });
    await flush();
    let resolveStaleRefused!: (d: SessionChildCompletionDelivery) => void;
    h.notifier.signalSessionChild
      .mockImplementationOnce(
        () =>
          new Promise<SessionChildCompletionDelivery>((resolve) => {
            resolveStaleRefused = resolve;
          }),
      )
      .mockResolvedValueOnce({
        delivered: true,
        parentSessionId: PARENT,
        envelope: {
          childSessionId: child.childSessionId,
          turn: 8,
          verdict: 'delivered',
          text: '<agent-lane-completed turn="8"/>',
        },
      });
    h.turnEnded(child.childSessionId, { timestamp: 7, turnRevision: 7 });
    await flush();
    h.turnEnded(child.childSessionId, { timestamp: 8, turnRevision: 8 });
    await flush();
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion,
    ).toBeUndefined();
    resolveStaleRefused({
      delivered: false,
      reason: 'parent-session-not-active',
      envelope: {
        childSessionId: child.childSessionId,
        turn: 7,
        verdict: 'delivered',
        text: '<agent-lane-completed turn="7"/>',
      },
    });
    await flush();
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion?.envelope.text,
    ).toContain('Quiet turn 6');

    // 5. Hook-skip path: wake already delivered -> NOT restored; refused/quiet -> restored.
    let resolveHookWake!: (d: SessionChildCompletionDelivery) => void;
    h.notifier.signalSessionChild
      .mockImplementationOnce(
        () =>
          new Promise<SessionChildCompletionDelivery>((resolve) => {
            resolveHookWake = resolve;
          }),
      )
      .mockResolvedValueOnce({
        delivered: true,
        parentSessionId: PARENT,
        envelope: {
          childSessionId: child.childSessionId,
          turn: 9,
          verdict: 'failed',
          text: '<agent-lane-completed turn="9"/>',
        },
      });
    // Hook arrives first for turn 9 (status completed), taking Quiet turn 6.
    h.turnEnded(child.childSessionId, { timestamp: 9, turnRevision: 9 });
    await flush();
    // Authoritative result flips turn 9 status to failed before the hook delivery resolves.
    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: 'Failed turn 9',
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: null,
      timestamp: 9,
      turnRevision: 9,
    });
    await flush();
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion,
    ).toBeUndefined();
    // Hook's own wake returns delivered: true (not quiet) -> must NOT restore Quiet turn 6.
    resolveHookWake({
      delivered: true,
      parentSessionId: PARENT,
      envelope: {
        childSessionId: child.childSessionId,
        turn: 9,
        verdict: 'delivered',
        text: '<agent-lane-completed turn="9"/>',
      },
    });
    await flush();
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion,
    ).toBeUndefined();

    // Seed another quiet note, then hook-skip with quiet delivery -> IS restored.
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: true,
      quiet: true,
      envelope: {
        ...quietEnvelope,
        turn: 10,
        text: '<agent-lane-completed turn="10">\nNot new, written after the report: Quiet turn 10\n</agent-lane-completed>',
      },
    });
    h.turnEnded(child.childSessionId, {
      timestamp: 10,
      turnRevision: 10,
      lastAssistantMessage: 'Quiet turn 10',
    });
    await flush();
    let resolveHookQuiet!: (d: SessionChildCompletionDelivery) => void;
    h.notifier.signalSessionChild
      .mockImplementationOnce(
        () =>
          new Promise<SessionChildCompletionDelivery>((resolve) => {
            resolveHookQuiet = resolve;
          }),
      )
      .mockResolvedValueOnce({
        delivered: true,
        parentSessionId: PARENT,
        envelope: {
          childSessionId: child.childSessionId,
          turn: 11,
          verdict: 'failed',
          text: '<agent-lane-completed turn="11"/>',
        },
      });
    h.turnEnded(child.childSessionId, { timestamp: 11, turnRevision: 11 });
    await flush();
    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: 'Failed turn 11',
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: null,
      timestamp: 11,
      turnRevision: 11,
    });
    await flush();
    resolveHookQuiet({
      delivered: true,
      quiet: true,
      envelope: {
        childSessionId: child.childSessionId,
        turn: 11,
        verdict: 'delivered',
        text: '<agent-lane-completed turn="11"/>',
      },
    });
    await flush();
    expect(
      h.registry.get(child.childSessionId)?.heldCompletion?.envelope.text,
    ).toContain('Quiet turn 10');
  });

  it('starts the held-report flush in dispose before closing children and awaits it in flushPendingNotices', async () => {
    const h = makeHarness();
    const events: string[] = [];
    let finishFlush!: () => void;
    const spawner = h.build();
    Object.assign(h.notifier, {
      dispose: jest.fn(() => {
        events.push('flush-started');
        return new Promise<void>((resolve) => {
          finishFlush = () => {
            events.push('flush-finished');
            resolve();
          };
        });
      }),
    });
    const started = await spawner.start(h.request());
    if (!started.ok || !('child' in started)) {
      throw new Error('expected child start');
    }

    spawner.dispose();
    expect(events).toEqual(['flush-started']);
    expect(h.registry.get(started.child.childSessionId)?.terminalStatus).toBe(
      'stopped',
    );

    let flushSettled = false;
    const pending = spawner.flushPendingNotices().then(() => {
      flushSettled = true;
    });
    await flush();
    expect(flushSettled).toBe(false);

    finishFlush();
    await pending;
    expect(flushSettled).toBe(true);
    expect(events).toEqual(['flush-started', 'flush-finished']);
  });

  it('sets pendingInput and hasNotice on the completion subject when applicable', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.emitPermission({
      phase: 'requested',
      requestId: 'req-1',
      routingHint: child.childSessionId,
      toolName: 'Bash',
      description: 'run',
      routable: true,
    });
    h.registry.update(child.childSessionId, {
      paused: true,
      notice: {
        actor: 'ptah-budget',
        action: 'paused',
        reason: 'weighted-budget',
        nextStep: 'write-notes-and-return',
      },
    });

    h.turnEnded(child.childSessionId, { timestamp: 1, turnRevision: 1 });
    await flush();

    const subject = h.notifier.signalSessionChild.mock
      .calls[0][0] as SessionChildCompletionSubject;
    expect(subject.pendingInput).toBe(true);
    expect(subject.hasNotice).toBe(true);
  });

  it('marks a held completion stale when the child has since stopped', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.notifier.signalSessionChild.mockImplementationOnce(
      async (subject: unknown, settle: { turn: number }) =>
        ({
          delivered: false,
          reason: 'parent-session-not-active',
          envelope: buildSessionChildCompletionEnvelope(
            subject as SessionChildCompletionSubject,
            settle as SessionChildSettle,
            [],
          ),
        }) as SessionChildCompletionDelivery,
    );
    h.turnEnded(child.childSessionId, { timestamp: 5 });
    await flush();
    expect(h.registry.get(child.childSessionId)?.heldCompletion).toBeDefined();

    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    const [held] = h.spawner.takeHeldCompletions(PARENT);
    expect(held.text).toContain(
      'This signal is from before the child session was stopped at',
    );
    expect(held.text).toContain('Stop reason:');
    expect(held.completion?.parentSignal).toContain(
      'This signal is from before the child session was stopped at',
    );
  });

  it('inserts the stale note literally when the stop reason contains a $ replacement token', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.notifier.signalSessionChild.mockImplementationOnce(
      async (subject: unknown, settle: { turn: number }) =>
        ({
          delivered: false,
          reason: 'parent-session-not-active',
          envelope: buildSessionChildCompletionEnvelope(
            subject as SessionChildCompletionSubject,
            settle as SessionChildSettle,
            [],
          ),
        }) as SessionChildCompletionDelivery,
    );
    h.turnEnded(child.childSessionId, { timestamp: 5 });
    await flush();

    h.lifecycle.find.mockReturnValue(undefined);
    h.phases.set(child.childSessionId, 'idle');
    h.adapter.interruptSession.mockRejectedValueOnce(
      new Error("boom $& $' $1 $$ here"),
    );
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    const [held] = h.spawner.takeHeldCompletions(PARENT);
    expect(held.text).toContain("boom $& $' $1 $$ here");
    expect(held.text).toContain(
      'This signal is from before the child session was stopped at',
    );
    expect(held.completion?.parentSignal).toContain("boom $& $' $1 $$ here");
  });

  it('does not mark a held completion stale while the child is still live', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.notifier.signalSessionChild.mockImplementationOnce(
      async (subject: unknown, settle: { turn: number }) =>
        ({
          delivered: false,
          reason: 'parent-session-not-active',
          envelope: buildSessionChildCompletionEnvelope(
            subject as SessionChildCompletionSubject,
            settle as SessionChildSettle,
            [],
          ),
        }) as SessionChildCompletionDelivery,
    );
    h.turnEnded(child.childSessionId, { timestamp: 5 });
    await flush();

    const [held] = h.spawner.takeHeldCompletions(PARENT);
    expect(held.text).not.toContain('before the child session was stopped');
  });

  it('lets a parent resumed under a new tab id own, read and collect from its children', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.notifier.signalSessionChild.mockResolvedValueOnce(refusedWith(1));
    h.turnEnded(child.childSessionId);
    await flush();

    h.lifecycleIds.set(PARENT_NEW_TAB, PARENT_SDK);

    expect(h.spawner.status({ callerSessionId: PARENT_NEW_TAB })).toMatchObject(
      {
        ok: true,
        children: [{ childSessionId: child.childSessionId }],
      },
    );
    expect(h.spawner.takeHeldCompletions(PARENT_NEW_TAB)).toEqual([
      envelope(1),
    ]);
  });

  it('never stops children when the parent ends', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);

    h.active.delete(PARENT);
    h.sessionEnd.notifyAll({
      sessionId: PARENT,
      workspaceRoot: ROOT,
      cause: 'user-stop',
    });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS * 10);

    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
  });
});

describe('SessionSpawnerService — session organization record (TASK_2026_580 R-TL8)', () => {
  function resolveChild(
    h: ReturnType<typeof makeHarness>,
    childSessionId: string,
  ): void {
    h.idResolved.notifyAll({
      tabId: childSessionId,
      realSessionId: CHILD_SDK,
      timestamp: 1,
    });
  }

  /** The harness's default recorder; fails loudly if a test lost it. */
  function recordCalls(h: ReturnType<typeof makeHarness>): jest.Mock {
    if (!h.recorder) throw new Error('harness built without a recorder');
    return h.recorder.recordAgentStartedSession;
  }

  it('records the child under its SDK id with the parent SDK id, worktree, branch and task', async () => {
    const h = makeHarness();
    const child = await h.startChild({ taskId: 'TASK_2026_001' });
    expect(recordCalls(h)).not.toHaveBeenCalled();

    resolveChild(h, child.childSessionId);
    await flush();

    expect(recordCalls(h)).toHaveBeenCalledTimes(1);
    expect(recordCalls(h)).toHaveBeenCalledWith({
      sessionId: CHILD_SDK,
      workspaceRoot: ROOT,
      parentSessionId: PARENT_SDK,
      worktreePath: WORKTREE,
      branch: BRANCH,
      taskId: 'TASK_2026_001',
    });
  });

  it('omits the task id when the child was started without one', async () => {
    const h = makeHarness();
    const child = await h.startChild();

    resolveChild(h, child.childSessionId);
    await flush();

    const input = recordCalls(h).mock.calls[0][0];
    expect(input).not.toHaveProperty('taskId');
  });

  it('falls back to the parent tab live SDK id when none was captured at start', async () => {
    const h = makeHarness();
    h.lifecycleIds.delete(PARENT);
    const child = await h.startChild();
    expect(child.parentSdkSessionId).toBeUndefined();

    h.lifecycleIds.set(PARENT, PARENT_SDK);
    resolveChild(h, child.childSessionId);
    await flush();

    expect(recordCalls(h)).toHaveBeenCalledWith(
      expect.objectContaining({ parentSessionId: PARENT_SDK }),
    );
  });

  it('omits the parent when its SDK id is unknown, never passing the parent tab id', async () => {
    const h = makeHarness();
    h.lifecycleIds.delete(PARENT);
    const child = await h.startChild();

    resolveChild(h, child.childSessionId);
    await flush();

    const input = recordCalls(h).mock.calls[0][0];
    expect(input).not.toHaveProperty('parentSessionId');
    expect(Object.values(input)).not.toContain(PARENT);
  });

  it('recognizes a live SDK ID (e.g., Codex thread) as an active parent and records it (regression)', async () => {
    // When a Codex parent starts a child, the parent's SDK ID is already a live thread ID,
    // not a tab ID in the lifecycle manager. The spawner must recognize it as active
    // and use it directly as parentSdkSessionId.
    const h = makeHarness();
    const codexThreadId = randomUUID();
    // Simulate Codex parent: add it to active sessions, but NOT to lifecycleIds.
    h.active.add(codexThreadId);
    h.nativeIds.add(codexThreadId);
    h.lifecycleIds.delete(PARENT);

    const child = await h.startChild({
      callerSessionId: codexThreadId,
    });
    expect(child.parentSessionId).toBe(codexThreadId);
    expect(child.parentSdkSessionId).toBe(codexThreadId);

    resolveChild(h, child.childSessionId);
    await flush();

    expect(recordCalls(h)).toHaveBeenCalledWith(
      expect.objectContaining({ parentSessionId: codexThreadId }),
    );
  });

  it('does not use an unresolved Claude tab as its parent SDK id', async () => {
    const h = makeHarness();
    h.lifecycleIds.set(PARENT, null);
    const child = await h.startChild();
    expect(child.parentSdkSessionId).toBeUndefined();
    resolveChild(h, child.childSessionId);
    await flush();
    expect(recordCalls(h).mock.calls[0][0]).not.toHaveProperty(
      'parentSessionId',
    );
  });

  it('does not use an unknown inactive id as the parent on resolve', async () => {
    const h = makeHarness();
    h.lifecycleIds.delete(PARENT);
    const child = await h.startChild();
    resolveChild(h, child.childSessionId);
    await flush();
    expect(recordCalls(h).mock.calls[0][0]).not.toHaveProperty(
      'parentSessionId',
    );
  });

  it('does not mistake a native opening tab for its thread id', async () => {
    const h = makeHarness();
    h.lifecycleIds.delete(PARENT);
    h.adapter.resolveLiveSessionId.mockReturnValueOnce(PARENT_SDK);
    const child = await h.startChild();
    expect(child.parentSdkSessionId).toBeUndefined();
  });

  it('records the same input again when the same child resolves twice (the store upserts)', async () => {
    const h = makeHarness();
    const child = await h.startChild({ taskId: 'TASK_2026_001' });

    resolveChild(h, child.childSessionId);
    resolveChild(h, child.childSessionId);
    await flush();

    expect(recordCalls(h)).toHaveBeenCalledTimes(2);
    expect(recordCalls(h).mock.calls[1][0]).toEqual(
      recordCalls(h).mock.calls[0][0],
    );
    expect(h.registry.get(child.childSessionId)?.sdkSessionId).toBe(CHILD_SDK);
  });

  it('records nothing for a resolve that is not one of its children', async () => {
    const h = makeHarness();
    await h.startChild();

    h.idResolved.notifyAll({
      tabId: OTHER,
      realSessionId: CHILD_SDK,
      timestamp: 1,
    });
    await flush();

    expect(recordCalls(h)).not.toHaveBeenCalled();
  });

  it('binds the child without a recorder bound', async () => {
    const h = makeHarness({ recorder: null });
    const child = await h.startChild();

    expect(() => resolveChild(h, child.childSessionId)).not.toThrow();
    await flush();

    expect(h.registry.get(child.childSessionId)?.sdkSessionId).toBe(CHILD_SDK);
  });

  it('keeps the bind and logs when the recorder throws', async () => {
    const recorder = {
      recordAgentStartedSession: jest.fn(() => {
        throw new Error('db closed');
      }),
    };
    const h = makeHarness({ recorder });
    const child = await h.startChild();

    expect(() => resolveChild(h, child.childSessionId)).not.toThrow();
    await flush();

    expect(recorder.recordAgentStartedSession).toHaveBeenCalledTimes(1);
    expect(h.registry.get(child.childSessionId)?.sdkSessionId).toBe(CHILD_SDK);
    expect(
      h.lines.some((line) =>
        line.includes(
          `${child.childSessionId} organization not recorded: db closed`,
        ),
      ),
    ).toBe(true);
  });
});

describe('SessionSpawnerService.send', () => {
  async function started() {
    const h = makeHarness();
    const child = await h.startChild();
    return { h, child };
  }

  it('queue on an idle child starts a turn with the parent as peer origin', async () => {
    const { h, child } = await started();

    const result = await h.spawner.send({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
      message: 'also update the docs',
      mode: 'queue',
    });

    expect(result).toEqual({ delivered: true, effect: 'started-turn' });
    expect(h.adapter.sendMessageToSession).toHaveBeenCalledWith(
      child.childSessionId,
      'also update the docs',
      {
        origin: {
          kind: 'peer',
          from: `ptah-session:${PARENT}`,
          name: 'parent session',
        },
        onQueued: expect.any(Function),
      },
    );
  });

  it('queue on a working child is held until the turn ends', async () => {
    const { h, child } = await started();
    h.phases.set(child.childSessionId, 'generating');
    await expect(
      h.spawner.send({
        callerSessionId: PARENT,
        childSessionId: child.childSessionId,
        message: 'm',
        mode: 'queue',
      }),
    ).resolves.toEqual({ delivered: true, effect: 'held-until-turn-end' });
    expect(h.adapter.sendMessageToSession.mock.calls[0][1]).toBe('m');
  });

  it('if-idle passes require-idle and maps SessionAdmissionRefusedError(busy)', async () => {
    const { h, child } = await started();
    h.adapter.sendMessageToSession.mockRejectedValueOnce(
      new SessionAdmissionRefusedError('busy', child.childSessionId),
    );

    const result = await h.spawner.send({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
      message: 'm',
      mode: 'if-idle',
    });

    expect(result).toMatchObject({ delivered: false, reason: 'busy' });
    expect(h.adapter.sendMessageToSession.mock.calls[0][2]).toMatchObject({
      admission: 'require-idle',
    });
  });

  it('queues a busy steer with peer origin and keeps the current turn running', async () => {
    const { h, child } = await started();
    h.phases.set(child.childSessionId, 'generating');

    await expect(
      h.spawner.send({
        callerSessionId: PARENT,
        childSessionId: child.childSessionId,
        message: 'redirect',
        mode: 'steer',
      }),
    ).resolves.toEqual({ delivered: true, effect: 'held-until-turn-end' });
    expect(h.adapter.interruptCurrentTurn).not.toHaveBeenCalled();
    expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.adapter.sendMessageToSession.mock.calls[0][2]).toMatchObject({
      origin: { kind: 'peer' },
    });
    expect(h.registry.get(child.childSessionId)?.lastParentMessageAt).toEqual(
      expect.any(String),
    );
  });

  describe('held messages', () => {
    type SendOptions = { onQueued?: () => void };
    type Mode = 'queue' | 'steer' | 'if-idle';

    async function setup(phase?: 'generating') {
      const { h, child } = await started();
      if (phase) h.phases.set(child.childSessionId, phase);
      const send = (mode: Mode, message = 'm') =>
        h.spawner.send({
          callerSessionId: PARENT,
          childSessionId: child.childSessionId,
          message,
          mode,
        });
      return { h, id: child.childSessionId, send };
    }

    it.each(['queue', 'steer', 'if-idle'] as const)(
      '%s on an idle child starts a turn',
      async (mode) => {
        const { h, send } = await setup();

        await expect(send(mode)).resolves.toEqual({
          delivered: true,
          effect: 'started-turn',
        });
        expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(1);
      },
    );

    it('refuses if-idle on a busy child as busy', async () => {
      const { h, id, send } = await setup('generating');
      h.adapter.sendMessageToSession.mockRejectedValueOnce(
        new SessionAdmissionRefusedError('busy', id),
      );

      await expect(send('if-idle')).resolves.toMatchObject({
        delivered: false,
        reason: 'busy',
      });
      expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['queue', 'a busy child', 'generating'],
      ['steer', 'a busy child', 'generating'],
      ['queue', 'a child whose turn the phase missed', undefined],
    ] as const)(
      '%s returns held for %s while the send is still pending',
      async (mode, _name, phase) => {
        const { h, send } = await setup(phase);
        h.adapter.sendMessageToSession.mockImplementationOnce(
          (_id: string, _text: string, options: SendOptions) => {
            options.onQueued?.();
            return new Promise<void>(() => undefined);
          },
        );

        await expect(send(mode)).resolves.toEqual({
          delivered: true,
          effect: 'held-until-turn-end',
        });
        expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(1);
        expect(h.adapter.interruptCurrentTurn).not.toHaveBeenCalled();
      },
    );

    it('reports a rejection before the message is held as delivery-failed', async () => {
      const { h, send } = await setup('generating');
      h.adapter.sendMessageToSession.mockRejectedValueOnce(
        new Error('queue full'),
      );

      await expect(send('queue')).resolves.toEqual({
        delivered: false,
        reason: 'delivery-failed',
        detail: 'queue full',
      });
      await flush();
      expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(1);
    });

    it('tells the parent once when a held message is lost', async () => {
      const { h, id, send } = await setup('generating');
      let lose!: (error: Error) => void;
      h.adapter.sendMessageToSession.mockImplementationOnce(
        (_id: string, _text: string, options: SendOptions) =>
          new Promise<void>((_resolve, reject) => {
            lose = reject;
            options.onQueued?.();
          }),
      );

      await expect(send('queue')).resolves.toEqual({
        delivered: true,
        effect: 'held-until-turn-end',
      });
      expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(1);

      lose(new Error('session closed'));
      await flush();
      await flush();

      const lost = `to child session ${id} was held but not delivered: session closed. Send it again if it is still needed.`;
      expect(
        h.lines.filter((line) => line.includes(`A message ${lost}`)),
      ).toHaveLength(1);
      const notices = h.adapter.sendMessageToSession.mock.calls.slice(1);
      expect(notices).toEqual([
        [
          PARENT,
          `The message "m" ${lost}`,
          { origin: { kind: 'peer', from: 'ptah-host', name: 'Ptah host' } },
        ],
      ]);
    });

    it('names each lost message, so the parent knows which one to send again', async () => {
      const { h, id } = await setup('generating');
      const lose: Array<(error: Error) => void> = [];
      const hold = (_id: string, _text: string, options: SendOptions) =>
        new Promise<void>((_resolve, reject) => {
          lose.push(reject);
          options.onQueued?.();
        });
      h.adapter.sendMessageToSession
        .mockImplementationOnce(hold)
        .mockImplementationOnce(hold);
      for (const message of ['run the tests', 'update the docs'])
        await h.spawner.send({
          callerSessionId: PARENT,
          childSessionId: id,
          message,
          mode: 'queue',
        });

      for (const reject of lose) reject(new Error('session closed'));
      await flush();
      await flush();

      const notices = h.adapter.sendMessageToSession.mock.calls
        .filter(([target]) => target === PARENT)
        .map(([, text]) => text as string);
      expect(notices).toHaveLength(2);
      expect(notices[0]).toContain('"run the tests"');
      expect(notices[1]).toContain('"update the docs"');
      // The log keeps the reason only, never the message text.
      expect(h.lines.join('\n')).not.toContain('run the tests');
    });

    it('tells the parent when the child record was cleared before the message is lost', async () => {
      const { h, id, send } = await setup();
      let lose!: (error: Error) => void;
      h.adapter.sendMessageToSession.mockImplementationOnce(
        (_id: string, _text: string, options: SendOptions) =>
          new Promise<void>((_resolve, reject) => {
            lose = reject;
            options.onQueued?.();
          }),
      );
      await send('queue');
      await h.spawner.stop({ callerSessionId: PARENT, childSessionId: id });
      h.spawner.clearFinished({ callerSessionId: PARENT });
      expect(h.registry.get(id)).toBeUndefined();

      lose(new Error('session closed'));
      await flush();
      await flush();

      expect(h.adapter.sendMessageToSession).toHaveBeenLastCalledWith(
        PARENT,
        expect.stringContaining(
          `to child session ${id} was held but not delivered`,
        ),
        expect.anything(),
      );
    });

    it('sends no notice for a held message that is rejected at shutdown', async () => {
      const { h, send } = await setup('generating');
      let lose!: (error: Error) => void;
      h.adapter.sendMessageToSession.mockImplementationOnce(
        (_id: string, _text: string, options: SendOptions) =>
          new Promise<void>((_resolve, reject) => {
            lose = reject;
            options.onQueued?.();
          }),
      );
      await send('queue');

      h.spawner.dispose();
      lose(new Error('session closed'));
      await flush();
      await flush();

      expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(h.lines.join('\n')).toContain('was held but not delivered');
    });

    describe('dropped with the session record', () => {
      type Held = HeldPeerMessagesDropped['messages'][number];
      const held = (
        content: string,
        from = `ptah-session:${PARENT}`,
      ): Held => ({
        content,
        origin: { kind: 'peer', from },
      });
      const drop = async (
        h: ReturnType<typeof makeHarness>,
        sessionIds: string[],
        messages: Held[] = [held(`fix\n  the lint ${'x'.repeat(100)}`)],
      ): Promise<void> => {
        for (const listener of h.heldDropListeners)
          listener({ sessionIds, messages });
        await flush();
        await flush();
      };
      const notices = (h: ReturnType<typeof makeHarness>) =>
        h.adapter.sendMessageToSession.mock.calls.map((call) => [
          call[0],
          call[1],
        ]);

      it.each(['tab id', 'SDK id'])(
        'gives the parent one notice with a preview, matched by %s',
        async (kind) => {
          const { h, id } = await setup('generating');
          const sdkId = '77777777-2222-4333-8444-555555555555';
          h.idResolved.notifyAll({
            tabId: id,
            realSessionId: sdkId,
            timestamp: 1,
          });
          await drop(h, kind === 'tab id' ? [id, sdkId] : [sdkId]);
          const preview = `fix the lint ${'x'.repeat(67)}...`;
          expect(h.adapter.sendMessageToSession.mock.calls).toEqual([
            [
              PARENT,
              `1 held message(s) to child session ${id} not delivered, because the session ended before they ran: "${preview}". Send again what is still needed.`,
              {
                origin: { kind: 'peer', from: 'ptah-host', name: 'Ptah host' },
              },
            ],
          ]);
        },
      );

      it('ignores an unknown session and stops listening at dispose', async () => {
        const { h } = await setup('generating');
        expect(h.heldDropListeners.size).toBe(1);
        await drop(h, [OTHER]);
        expect(h.adapter.sendMessageToSession).not.toHaveBeenCalled();
        h.spawner.dispose();
        expect(h.heldDropListeners.size).toBe(0);
      });

      it('sends one notice for many messages and caps the previews', async () => {
        const { h, id } = await setup('generating');
        await drop(
          h,
          [id],
          Array.from({ length: 12 }, (_, index) => held(`m${index + 1}`)),
        );
        const previews = Array.from(
          { length: 10 },
          (_, index) => `"m${index + 1}"`,
        ).join('; ');
        expect(notices(h)).toEqual([
          [
            PARENT,
            `12 held message(s) to child session ${id} not delivered, because the session ended before they ran: ${previews}; and 2 more. Send again what is still needed.`,
          ],
        ]);
      });

      it('accepts the SDK id of the parent as the sender', async () => {
        const { h, id } = await setup('generating');
        await drop(h, [id], [held('one', `ptah-session:${PARENT_SDK}`)]);
        expect(notices(h)).toEqual([
          [PARENT, expect.stringContaining('"one"')],
        ]);
      });

      it('names only the messages of the parent and logs the others', async () => {
        const { h, id } = await setup('generating');
        await drop(
          h,
          [id],
          [
            held('lane done', 'ptah-host'),
            held('mine'),
            held('child report', `ptah-session:${OTHER}`),
          ],
        );
        expect(notices(h)).toEqual([
          [
            PARENT,
            `1 held message(s) to child session ${id} not delivered, because the session ended before they ran: "mine". Send again what is still needed.`,
          ],
        ]);
        expect(h.lines.join('\n')).toContain(
          `${id} lost 2 held message(s) that its parent did not send`,
        );
      });

      it('names the messages of a parent that handed off after it sent them', async () => {
        const { h, id } = await setup('generating');
        const oldParent = 'old-parent-tab';
        h.scope.register(CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_ACK_STORE, {
          useValue: {
            records: async () => [
              {
                state: 'recorded',
                predecessorTabId: oldParent,
                successorTabId: PARENT,
              },
            ],
          },
        });
        await drop(
          h,
          [id],
          [
            held('mine', `ptah-session:${oldParent}`),
            held('other', `ptah-session:${OTHER}`),
          ],
        );
        expect(notices(h)).toEqual([
          [
            PARENT,
            `1 held message(s) to child session ${id} not delivered, because the session ended before they ran: "mine". Send again what is still needed.`,
          ],
        ]);
        expect(h.lines.join('\n')).toContain(
          `${id} lost 1 held message(s) that its parent did not send`,
        );
      });

      it('does not name a sender that the handoff records do not link to the parent', async () => {
        const { h, id } = await setup('generating');
        h.scope.register(CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_ACK_STORE, {
          useValue: {
            records: async () => [
              {
                state: 'recorded',
                predecessorTabId: 'unrelated-tab',
                successorTabId: 'unrelated-successor',
              },
            ],
          },
        });
        await drop(h, [id], [held('theirs', 'ptah-session:unrelated-tab')]);
        expect(notices(h)).toEqual([]);
      });

      it('sends no notice when the parent wrote none of the messages', async () => {
        const { h, id } = await setup('generating');
        await drop(h, [id], [held('lane done', 'ptah-host')]);
        expect(notices(h)).toEqual([]);
      });

      it('sends one notice for a child that already ended', async () => {
        const { h, id } = await setup('generating');
        await h.spawner.stop({ callerSessionId: PARENT, childSessionId: id });
        expect(h.registry.get(id)?.terminalStatus).toBe('stopped');
        await drop(h, [id], [held('one'), held('two')]);
        expect(notices(h)).toEqual([
          [PARENT, expect.stringContaining('"one"; "two"')],
        ]);
      });

      it('logs one dropped notice when the parent is not active', async () => {
        const { h, id } = await setup('generating');
        h.active.delete(PARENT);
        await drop(h, [id], [held('one'), held('two')]);
        expect(notices(h)).toEqual([]);
        expect(
          h.lines.filter((line) =>
            line.includes('parent notice dropped: verified parent is inactive'),
          ),
        ).toHaveLength(1);
      });

      it('logs one failure when the notice cannot be sent', async () => {
        const { h, id } = await setup('generating');
        h.adapter.sendMessageToSession.mockRejectedValue(
          new Error('parent queue full'),
        );
        await drop(h, [id], [held('one'), held('two')]);
        expect(notices(h)).toHaveLength(1);
        expect(
          h.lines.filter((line) =>
            line.includes('parent notice delivery failed: parent queue full'),
          ),
        ).toHaveLength(1);
      });
    });

    it('passes two held sends through to the adapter in call order', async () => {
      const { h, send } = await setup('generating');
      h.adapter.sendMessageToSession.mockImplementation(
        (_id: string, _text: string, options: SendOptions) => {
          options.onQueued?.();
          return new Promise<void>(() => undefined);
        },
      );

      const results = await Promise.all([
        send('queue', 'first'),
        send('queue', 'second'),
      ]);

      expect(results).toEqual([
        { delivered: true, effect: 'held-until-turn-end' },
        { delivered: true, effect: 'held-until-turn-end' },
      ]);
      expect(
        h.adapter.sendMessageToSession.mock.calls.map((call) => call[1]),
      ).toEqual(['first', 'second']);
    });
  });

  it.each([
    ['unattributed-caller', undefined, 'self'],
    ['not-a-child-of-caller', OTHER, 'self'],
    ['unknown-child', PARENT, OTHER],
  ])('refuses %s and sends nothing', async (reason, caller, target) => {
    const { h, child } = await started();
    const result = await h.spawner.send({
      callerSessionId: caller,
      childSessionId: target === 'self' ? child.childSessionId : target,
      message: 'm',
      mode: 'queue',
    });
    expect(result).toMatchObject({ delivered: false, reason });
    expect(h.adapter.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('refuses session-ended for a stopped child', async () => {
    const { h, child } = await started();
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    await expect(
      h.spawner.send({
        callerSessionId: PARENT,
        childSessionId: child.childSessionId,
        message: 'm',
        mode: 'queue',
      }),
    ).resolves.toMatchObject({ delivered: false, reason: 'session-ended' });
  });
});

describe('SessionSpawnerService.stop', () => {
  it.each([false, true])(
    'waits for native work and rechecks ownership (replacement: %s)',
    async (replace) => {
      const h = makeHarness();
      const child = await h.startChild();
      const id = child.childSessionId;
      const record = {
        tabId: id,
        token: 'query-token',
        nativeTurnActive: true,
        abortController: new AbortController(),
        query: {},
        activityHold: { readLiveWork: h.readLiveWork },
      };
      h.queryRecords.set(id, record);
      const pending = h.spawner.stop({
        callerSessionId: PARENT,
        childSessionId: id,
      });
      expect(h.lifecycle.endSessionIfTokenMatches).not.toHaveBeenCalled();
      expect(h.adapter.interruptCurrentTurn).not.toHaveBeenCalled();

      if (replace) h.queryRecords.set(id, { ...record, token: 'replacement' });
      record.nativeTurnActive = false;
      // A boundary releases whenRootQuiet's waiter without retiring this record.
      record.abortController.signal.dispatchEvent(new Event('abort'));

      if (replace) {
        await expect(pending).resolves.toMatchObject({
          ok: false,
          reason: 'still-active',
        });
        expect(h.lifecycle.endSessionIfTokenMatches).not.toHaveBeenCalled();
      } else {
        await expect(pending).resolves.toMatchObject({ ok: true });
        expect(h.lifecycle.endSessionIfTokenMatches).toHaveBeenCalledWith(
          id,
          'query-token',
          'parent-stop',
          true,
        );
      }
      expect(h.adapter.interruptCurrentTurn).not.toHaveBeenCalled();
    },
  );

  it('interrupts, ends as stopped, releases policy and MCP root, keeps the worktree, no push', async () => {
    const h = makeHarness();
    const child = await h.startChild();

    const result = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toMatchObject({
      ok: true,
      requestedSessionId: child.childSessionId,
      followed: false,
      alreadyEnded: false,
      child: {
        status: 'stopped',
        endReason: 'stopped-by-parent',
        outcome: {
          kind: 'stopped',
          cause: 'parent-stop',
          reason: expect.stringContaining('stopped by the parent session'),
        },
      },
    });
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      child.childSessionId,
      'parent-stop',
    );
    expect(h.policies.get(child.childSessionId)).toBeUndefined();
    expect(h.registrar.releaseRoot).toHaveBeenCalledWith(WORKTREE);
    expect(h.provisioner.rollback).not.toHaveBeenCalled();

    h.adapterEvents.emitTurnFailed({
      sessionId: child.childSessionId,
      cwd: WORKTREE,
      lastAssistantMessage: null,
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: null,
      timestamp: 9,
    });
    await flush();
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();

    await expect(
      h.spawner.stop({
        callerSessionId: PARENT,
        childSessionId: child.childSessionId,
      }),
    ).resolves.toMatchObject({
      ok: true,
      requestedSessionId: child.childSessionId,
      followed: false,
      alreadyEnded: true,
      child: { status: 'stopped' },
    });
    expect(h.adapter.interruptSession).toHaveBeenCalledTimes(1);
  });

  it('refuses handed-off without followHandoff and stops the latest successor when followHandoff is true (Defect B)', async () => {
    const h = makeHarness();
    const childA = await h.startChild();
    const s1 = await h.spawner.succeed({
      callerSessionId: childA.childSessionId,
      handoffPath: `${childA.worktreePath}/HANDOFF.md`,
      prompt: 'step 2',
    });
    if (!s1.ok) throw new Error('expected s1');
    expect(h.host.startChildSession.mock.calls[1][0].prompt).toContain(
      'For initial and later parent fixes',
    );
    const childB = s1.successor;
    const s2 = await h.spawner.succeed({
      callerSessionId: childB.childSessionId,
      handoffPath: `${childB.worktreePath}/HANDOFF.md`,
      prompt: 'step 3',
    });
    if (!s2.ok) throw new Error('expected s2');
    const childC = s2.successor;
    h.adapter.interruptSession.mockClear();

    const refused = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: childA.childSessionId,
    });

    expect(refused).toEqual({
      ok: false,
      reason: 'handed-off',
      requestedSessionId: childA.childSessionId,
      successorId: childC.childSessionId,
      successorStatus: 'starting',
      detail: `session ${childA.childSessionId} already handed off to ${childC.childSessionId} (status starting); nothing was stopped. Call again with followHandoff: true to stop ${childC.childSessionId}.`,
    });
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    expect(
      h.registry.get(childC.childSessionId)?.terminalStatus,
    ).toBeUndefined();

    const followedStop = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: childA.childSessionId,
      followHandoff: true,
    });

    expect(followedStop).toMatchObject({
      ok: true,
      requestedSessionId: childA.childSessionId,
      followed: true,
      alreadyEnded: false,
      child: {
        childSessionId: childC.childSessionId,
        status: 'stopped',
      },
    });
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      childC.childSessionId,
      'parent-stop',
    );

    const followedAlreadyEnded = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: childA.childSessionId,
      followHandoff: true,
    });

    expect(followedAlreadyEnded).toMatchObject({
      ok: true,
      requestedSessionId: childA.childSessionId,
      followed: true,
      alreadyEnded: true,
      child: {
        childSessionId: childC.childSessionId,
        status: 'stopped',
      },
    });
  });

  it('stops only live child lanes across both ids even if one stop rejects', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.idResolved.notifyAll({
      tabId: childSessionId,
      realSessionId: CHILD_SDK,
      timestamp: 1,
    });
    h.lanes.push(
      {
        agentId: 'tab',
        parentSessionId: childSessionId,
        status: 'running',
      } as AgentProcessInfo,
      {
        agentId: 'sdk',
        parentSessionId: CHILD_SDK,
        status: 'starting',
      } as AgentProcessInfo,
      {
        agentId: 'other',
        parentSessionId: PARENT,
        status: 'running',
      } as AgentProcessInfo,
      {
        agentId: 'done',
        parentSessionId: childSessionId,
        status: 'completed',
      } as AgentProcessInfo,
    );
    h.agents.stop.mockRejectedValueOnce(new Error('lane stop failed'));

    await expect(
      h.spawner.stop({ callerSessionId: PARENT, childSessionId }),
    ).resolves.toMatchObject({ ok: true, child: { status: 'stopped' } });
    expect(h.registry.get(childSessionId)?.terminalStatus).toBe('stopped');
    expect(h.agents.stop).toHaveBeenCalledTimes(2);
    expect(h.agents.stop).toHaveBeenCalledWith('tab');
    expect(h.agents.stop).toHaveBeenCalledWith('sdk');
  });

  it('releases the budget before waiting up to 10 seconds for lane stops', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.lanes.push({
      agentId: 'pending',
      parentSessionId: childSessionId,
      status: 'running',
    } as AgentProcessInfo);
    h.agents.stop.mockImplementationOnce(
      () =>
        new Promise<never>(() => {
          // Simulate a lane that never acknowledges the stop.
        }),
    );
    const result = h.spawner.stop({ callerSessionId: PARENT, childSessionId });
    await jest.advanceTimersByTimeAsync(0);
    expect(h.agents.stop).toHaveBeenCalledWith('pending');
    expect(h.sessionBudget.release).toHaveBeenCalledWith(childSessionId);
    await jest.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toMatchObject({ ok: true });
  });

  it('ends the child even when listing tracked lanes throws', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.agents.listTrackedAgents.mockImplementationOnce(() => {
      throw new Error('listing failed');
    });
    await expect(
      h.spawner.stop({ callerSessionId: PARENT, childSessionId }),
    ).resolves.toMatchObject({ ok: true });
    expect(h.registry.get(childSessionId)?.terminalStatus).toBe('stopped');
    expect(h.sessionBudget.release).toHaveBeenCalledWith(childSessionId);
  });

  it('retries live lanes on a second stop of a stopped child', async () => {
    const h = makeHarness();
    const { childSessionId } = await h.startChild();
    h.lanes.push({
      agentId: 'live',
      parentSessionId: childSessionId,
      status: 'running',
    } as AgentProcessInfo);
    const request = { callerSessionId: PARENT, childSessionId };
    await h.spawner.stop(request);
    expect(h.agents.stop).toHaveBeenCalledTimes(1);
    await expect(h.spawner.stop(request)).resolves.toMatchObject({
      ok: true,
      alreadyEnded: true,
    });
    expect(h.agents.stop).toHaveBeenCalledTimes(2);
    expect(h.agents.stop).toHaveBeenLastCalledWith('live');
  });

  it('reports alreadyEnded false for a live stop and true for a terminal child without a successor (Defect B)', async () => {
    const h = makeHarness();
    const child = await h.startChild();

    const first = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    expect(first).toMatchObject({
      ok: true,
      requestedSessionId: child.childSessionId,
      followed: false,
      alreadyEnded: false,
      child: { childSessionId: child.childSessionId, status: 'stopped' },
    });

    h.adapter.interruptSession.mockClear();
    const again = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    expect(again).toMatchObject({
      ok: true,
      requestedSessionId: child.childSessionId,
      followed: false,
      alreadyEnded: true,
    });
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
  });

  it('F.1 M7: releases the child budget under its tab and SDK ids, after the interrupt', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.idResolved.notifyAll({
      tabId: child.childSessionId,
      realSessionId: CHILD_SDK,
      timestamp: 2,
    });
    let releasedBeforeInterruptSettled = false;
    h.adapter.interruptSession.mockImplementationOnce(async () => {
      releasedBeforeInterruptSettled =
        h.sessionBudget.release.mock.calls.length > 0;
    });

    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(releasedBeforeInterruptSettled).toBe(false);
    expect(h.sessionBudget.release).toHaveBeenCalledWith(child.childSessionId);
    expect(h.sessionBudget.release).toHaveBeenCalledWith(CHILD_SDK);
    expect(h.sessionBudget.release).toHaveBeenCalledTimes(2);
  });

  it('F.1 M7: an already ended child releases nothing again', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    h.sessionBudget.release.mockClear();

    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(h.sessionBudget.release).not.toHaveBeenCalled();
  });

  it('records an interrupt failure in the end reason and still stops', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.lifecycle.find.mockReturnValue(undefined);
    h.phases.set(child.childSessionId, 'idle');
    h.adapter.interruptSession.mockRejectedValueOnce(new Error('gone'));

    await expect(
      h.spawner.stop({
        callerSessionId: PARENT,
        childSessionId: child.childSessionId,
      }),
    ).resolves.toMatchObject({
      ok: true,
      child: {
        status: 'stopped',
        endReason: 'stopped-by-parent (interrupt failed: gone)',
      },
    });
  });
});

describe('SessionSpawnerService.stop - hard stop verification (D13)', () => {
  it('starts the host turn interrupt before session end and retains its cause for consumers', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.lifecycle.find.mockReturnValue(undefined);
    h.phases.set(child.childSessionId, 'idle');
    let recordedCause: string | undefined;
    let sessionEndStarted = false;
    h.adapter.interruptCurrentTurn.mockImplementation(
      async (_id: string, cause: string) => {
        recordedCause = cause;
        return true;
      },
    );
    h.adapter.interruptSession.mockImplementation(async () => {
      sessionEndStarted = true;
    });

    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(sessionEndStarted).toBe(true);
    expect(recordedCause).toBe('host-stop');
  });
  it('hard-ends the session when the soft interrupt leaves it active', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.lifecycle.find.mockReturnValue(undefined);
    h.phases.set(child.childSessionId, 'idle');
    h.adapter.interruptSession.mockImplementationOnce(async () => undefined);

    const result = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(h.adapter.endSession).toHaveBeenCalledWith(child.childSessionId);
    expect(h.active.has(child.childSessionId)).toBe(false);
    expect(result).toMatchObject({ ok: true, child: { status: 'stopped' } });
  });

  it('refuses and does not mark stopped while the adapter stays active', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.lifecycle.find.mockReturnValue(undefined);
    h.phases.set(child.childSessionId, 'idle');
    h.adapter.interruptSession.mockImplementation(async () => undefined);
    h.adapter.endSession.mockImplementation(() => undefined);

    const result = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toMatchObject({ ok: false, reason: 'still-active' });
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBeFalsy();
    expect(h.sessionBudget.release).not.toHaveBeenCalled();
  });

  it('checks and ends the SDK session id when it differs from the child id', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.lifecycle.find.mockReturnValue(undefined);
    h.phases.set(child.childSessionId, 'idle');
    const sdkId = '00000000-0000-4000-8000-0000000000aa';
    h.registry.bindSdkSessionId(child.childSessionId, sdkId);
    h.active.delete(child.childSessionId);
    h.active.add(sdkId);
    h.phases.set(sdkId, 'idle');
    h.adapter.interruptSession.mockImplementation(async () => undefined);

    const result = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(h.adapter.endSession).toHaveBeenCalledWith(sdkId);
    expect(h.active.has(sdkId)).toBe(false);
    expect(result).toMatchObject({ ok: true, child: { status: 'stopped' } });
  });
});
describe('SessionSpawnerService — child session end grace', () => {
  async function startApprovedChild() {
    const h = makeHarness({ config: { 'agentSessions.maxSuccessions': 1 } });
    const route = {
      target: 'copilot',
      model: 'resolved',
      network: 'allow',
      permission: 'yolo',
    };
    const launch = jest.fn(
      async (_input: unknown, check: (actual: typeof route) => void) => {
        check(route);
        return { started: true, uiAnnounced: true };
      },
    );
    Object.assign(h.host, {
      prepareChild: async () => route,
      piChildRoute: () => route,
      startApprovedChild: launch,
    });
    const card = await h.spawner.previewPiChild(h.request());
    const child = await AgentSpawnEnvironment.withPiCall(
      { ownerId: PARENT, chatMode: 'yolo', check: jest.fn(), card },
      () => h.startChild(),
    );
    expect(launch).toHaveBeenCalledTimes(1);
    return { h, id: child.childSessionId, route, launch };
  }

  it('requires new approval before succeeding an active Pi child after provider drift', async () => {
    const { h, id, route, launch } = await startApprovedChild();
    try {
      h.markRan(id);
      h.phases.set(id, 'generating');
      route.target = 'claude-cli';
      h.active.delete(id);
      h.sessionEnd.notifyAll({
        sessionId: id,
        workspaceRoot: WORKTREE,
        cause: 'unknown',
      });
      jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
      await flush();
      expect(h.host.startChildSession).not.toHaveBeenCalled();
      expect(launch).toHaveBeenCalledTimes(1);
      expect(h.registry.get(id)).toMatchObject({
        terminalStatus: 'ended',
        endReason: expect.stringContaining('requires new approval'),
      });
      expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    } finally {
      h.spawner.dispose();
    }
  });

  it.each([true, false])(
    'refuses watchdog replay for a Pi child with SDK id bound = %s',
    async (bound) => {
      const { h, id, launch } = await startApprovedChild();
      try {
        const sdkId = randomUUID();
        if (bound)
          h.idResolved.notifyAll({
            tabId: id,
            realSessionId: sdkId,
            timestamp: 1,
          });
        h.active.delete(id);
        h.sessionEnd.notifyAll({
          sessionId: bound ? sdkId : id,
          workspaceRoot: WORKTREE,
          cause: 'provider-no-response',
          zeroOutwardEvents: true,
        });
        jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
        await flush();
        expect(h.host.recoverAfterWatchdogStop).not.toHaveBeenCalled();
        expect(h.host.startChildSession).not.toHaveBeenCalled();
        expect(launch).toHaveBeenCalledTimes(1);
        expect(h.registry.get(id)?.terminalStatus).toBe('failed');
      } finally {
        h.spawner.dispose();
      }
    },
  );

  it.each(['user-stop', 'stream-exit', 'no-activity-timeout'] as const)(
    'signals one failed completion when a generating child ends with %s',
    async (cause) => {
      const h = makeHarness({ config: { 'agentSessions.maxSuccessions': 0 } });
      const child = await h.startChild();
      h.markRan(child.childSessionId);
      h.phases.set(child.childSessionId, 'generating');
      h.active.delete(child.childSessionId);
      h.sessionEnd.notifyAll({
        sessionId: child.childSessionId,
        workspaceRoot: WORKTREE,
        cause,
      });
      jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
      await flush();
      expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
      expect(h.notifier.signalSessionChild.mock.calls[0][1]).toMatchObject({
        status: 'failed',
        turn: 1,
      });
      jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
      await flush();
      expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
    },
  );

  // Incident f7ea7de9: turn 1 settled, the watchdog ended turn 2. First-turn
  // recovery does not apply, and the phase may already read `failed`.
  describe.each(['generating', 'failed'] as const)(
    'a watchdog end in turn 2 (phase %s)',
    (phase) => {
      async function endTurnTwo(
        cause: 'provider-no-response' | 'no-activity-timeout',
      ) {
        const h = makeHarness({
          config: { 'agentSessions.maxSuccessions': 0 },
        });
        const child = await h.startChild();
        h.markRan(child.childSessionId);
        h.turnEnded(child.childSessionId, { timestamp: 1 });
        await flush();
        expect(h.registry.get(child.childSessionId)?.turnsSettled).toBe(1);
        h.notifier.signalSessionChild.mockClear();
        h.phases.set(child.childSessionId, phase);
        h.active.delete(child.childSessionId);
        h.sessionEnd.notifyAll({
          sessionId: child.childSessionId,
          workspaceRoot: WORKTREE,
          cause,
          startedAt: Date.now(),
          zeroOutwardEvents: false,
        });
        jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
        await flush();
        return { h, child };
      }

      it.each(['provider-no-response', 'no-activity-timeout'] as const)(
        'tells the parent the Ptah provider-hang reason and the kept worktree (%s)',
        async (cause) => {
          const { h, child } = await endTurnTwo(cause);
          expect(h.host.recoverAfterWatchdogStop).not.toHaveBeenCalled();
          expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
          expect(h.notifier.signalSessionChild).toHaveBeenCalledTimes(1);
          const [subject, settle] = h.notifier.signalSessionChild.mock.calls[0];
          expect(settle).toMatchObject({ status: 'failed', turn: 2 });
          expect(subject).toMatchObject({
            childSessionId: child.childSessionId,
            worktreePath: WORKTREE,
            lastRecap: formatProviderHang(undefined),
          });
          expect(h.registry.get(child.childSessionId)).toMatchObject({
            terminalStatus: 'ended',
            endReason: expect.stringContaining(
              `uncommitted work is kept in ${WORKTREE}`,
            ),
          });
        },
      );

      it('holds the failed completion when the parent is not active', async () => {
        const h = makeHarness({
          config: { 'agentSessions.maxSuccessions': 0 },
        });
        h.notifier.signalSessionChild.mockImplementation(
          async (_subject, { turn }) => ({
            delivered: false,
            reason: 'parent-session-not-active',
            envelope: envelope(turn),
          }),
        );
        const child = await h.startChild();
        h.markRan(child.childSessionId);
        h.turnEnded(child.childSessionId, { timestamp: 1 });
        await flush();
        h.phases.set(child.childSessionId, phase);
        h.active.delete(child.childSessionId);
        h.active.delete(PARENT);
        h.sessionEnd.notifyAll({
          sessionId: child.childSessionId,
          workspaceRoot: WORKTREE,
          cause: 'provider-no-response',
          startedAt: Date.now(),
        });
        jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
        await flush();
        expect(
          h.registry.get(child.childSessionId)?.heldCompletion?.envelope.turn,
        ).toBe(2);
        expect(h.lines.join('\n')).toContain(
          `${child.childSessionId} turn 2 settled (unverified); held for the parent (parent-session-not-active)`,
        );
      });
    },
  );

  it('does not signal a second completion when the turn settled during the grace', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxSuccessions': 0 } });
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    h.phases.set(child.childSessionId, 'generating');
    h.active.delete(child.childSessionId);
    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: WORKTREE,
      cause: 'no-activity-timeout',
    });
    // A normal turn settle lands inside the grace window.
    h.registry.update(child.childSessionId, { turnsSettled: 1 });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
    await flush();
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
  });

  it('does not signal an extra completion when an idle child ends', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    h.phases.set(child.childSessionId, 'idle');
    h.active.delete(child.childSessionId);
    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: WORKTREE,
      cause: 'user-stop',
    });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
    await flush();
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
  });

  it('ends the child when its session stays inactive for the grace period', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.active.delete(child.childSessionId);

    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: WORKTREE,
      cause: 'user-stop',
    });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS - 1);
    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    jest.advanceTimersByTime(1);

    expect(h.registry.get(child.childSessionId)).toMatchObject({
      terminalStatus: 'ended',
      endReason: `ended outside the spawner (user-stop); uncommitted work is kept in ${WORKTREE}`,
    });
    expect(h.policies.get(child.childSessionId)).toBeUndefined();
    expect(h.registrar.releaseRoot).toHaveBeenCalledWith(WORKTREE);
    // F.1 M7: a true end (the Stop button's interrupt keeps the budget).
    expect(h.sessionBudget.release).toHaveBeenCalledWith(child.childSessionId);
  });

  it('F.1 M7: a session end within the grace releases no budget', async () => {
    const h = makeHarness();
    const child = await h.startChild();

    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: WORKTREE,
      cause: 'user-stop',
    });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);

    expect(h.sessionBudget.release).not.toHaveBeenCalled();
  });

  it('ends a user-stopped session without starting a successor', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.phases.set(child.childSessionId, 'generating');
    h.active.delete(child.childSessionId);

    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: WORKTREE,
      cause: 'user-stop',
    });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
    await flush();

    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe('ended');
    expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
  });

  it('a re-registration within the grace cancels it', async () => {
    const h = makeHarness();
    const child = await h.startChild();

    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: WORKTREE,
      cause: 'user-stop',
    });
    h.idResolved.notifyAll({
      tabId: child.childSessionId,
      realSessionId: CHILD_SDK,
      timestamp: 2,
    });
    h.active.delete(child.childSessionId);
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS * 2);

    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
  });

  it('a child live again at expiry is left alone', async () => {
    const h = makeHarness();
    const child = await h.startChild();

    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: WORKTREE,
      cause: 'user-stop',
    });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);

    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
  });
});

describe('SessionSpawnerService — runtime cap', () => {
  it('keeps a busy child running at the cap', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxRuntimeMinutes': 5 } });
    const child = await h.startChild();
    h.phases.set(child.childSessionId, 'generating');

    jest.advanceTimersByTime(5 * 60_000);
    await flush();

    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
  });

  it('retains the budget through pause and clears the tool disposition on explicit stop', async () => {
    const h = makeHarness({
      config: {
        'agentSessions.maxSuccessions': 0,
      },
    });
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    const sdkSessionId = h.registry.get(child.childSessionId)?.sdkSessionId;
    await expect(
      h.spawner.succeed({
        callerSessionId: child.childSessionId,
        handoffPath: `${child.worktreePath}/HANDOFF.md`,
        prompt: 'Continue at the next milestone',
      }),
    ).resolves.toMatchObject({ refusal: 'max-successions-reached' });
    await flush();
    expect(h.sessionBudget.release).not.toHaveBeenCalled();
    expect(h.dispositions.lookup({ tabId: child.childSessionId })?.phase).toBe(
      'paused',
    );
    expect(h.dispositions.lookup({ sdkSessionId })?.phase).toBe('paused');

    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    expect(h.sessionBudget.release).toHaveBeenCalledWith(child.childSessionId);
    expect(
      h.dispositions.lookup({ tabId: child.childSessionId }),
    ).toBeUndefined();
    expect(h.dispositions.lookup({ sdkSessionId })).toBeUndefined();
  });
});

describe('SessionSpawnerService — permission prompts', () => {
  it('reports awaiting-permission with the deny time, cleared on resolution', async () => {
    const h = makeHarness();
    const child = await h.startChild();

    h.emitPermission({
      phase: 'requested',
      requestId: 'r1',
      routingHint: child.childSessionId,
      toolName: 'Bash',
      description: 'curl example.com',
      routable: true,
      timeoutMs: 60_000,
    });
    expect(h.spawner.status({ callerSessionId: PARENT })).toMatchObject({
      children: [
        {
          status: 'awaiting-permission',
          pendingPermission: {
            toolName: 'Bash',
            deniesAt: new Date(Date.now() + 60_000).toISOString(),
          },
        },
      ],
    });

    h.emitPermission({
      phase: 'resolved',
      requestId: 'r1',
      routingHint: child.childSessionId,
      toolName: 'Bash',
      outcome: 'timed-out',
    });
    const after = h.spawner.status({ callerSessionId: PARENT });
    if (!after.ok) throw new Error('status refused');
    expect(after.children[0].status).toBe('starting');
    expect(after.children[0].pendingPermission).toBeUndefined();
  });
});

describe('SessionSpawnerService.read', () => {
  it('reports no transcript before the SDK id is known', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const result = await h.spawner.read({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    expect(result).toMatchObject({ ok: true, result: { available: false } });
    expect(h.transcripts.read).not.toHaveBeenCalled();
  });

  it('reads the JSONL by SDK id and worktree path, clamped to tailKiB', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.registry.bindSdkSessionId(child.childSessionId, CHILD_SDK);
    h.transcripts.read.mockResolvedValueOnce('x'.repeat(3000));

    const result = await h.spawner.read({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
      tailKiB: 2,
    });

    expect(h.transcripts.read).toHaveBeenCalledWith(CHILD_SDK, WORKTREE, {
      tailBytes: 2 * 4096,
    });
    expect(result).toMatchObject({
      ok: true,
      result: { available: true, truncated: true },
    });
    if (result.ok) expect(result.result.transcript).toHaveLength(2048);
  });

  it.each([
    ['never reads the transcript of a child closed to background use', true],
    ['reads an unmarked child', false],
  ])('%s', async (_name, marked) => {
    const h = makeHarness();
    const child = await h.startChild();
    h.registry.bindSdkSessionId(child.childSessionId, CHILD_SDK);
    h.transcripts.read.mockResolvedValue('USER: hi');
    const isBackgroundUseOff = jest.fn().mockResolvedValue(marked);
    const spawner = h.build({ backgroundUse: { isBackgroundUseOff } });

    const result = await spawner.read({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(isBackgroundUseOff).toHaveBeenCalledWith(CHILD_SDK);
    expect(result).toMatchObject({
      ok: true,
      result: marked
        ? { available: false, transcript: 'this session is private' }
        : { available: true, transcript: 'USER: hi' },
    });
    expect(h.transcripts.read).toHaveBeenCalledTimes(marked ? 0 : 1);
  });

  it('uses 32 KiB by default and caps at 256', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.registry.bindSdkSessionId(child.childSessionId, CHILD_SDK);
    h.transcripts.read.mockResolvedValue('USER: hi');

    await h.spawner.read({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    await h.spawner.read({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
      tailKiB: 9999,
    });

    expect(h.transcripts.read.mock.calls[0][2]).toEqual({
      tailBytes: 32 * 4096,
    });
    expect(h.transcripts.read.mock.calls[1][2]).toEqual({
      tailBytes: 256 * 4096,
    });
  });
});

describe('SessionSpawnerService.listUiDescriptors', () => {
  it('lists live children, optionally for one workspace root', async () => {
    const h = makeHarness();
    const child = await h.startChild();

    expect(h.spawner.listUiDescriptors()).toHaveLength(1);
    expect(h.spawner.listUiDescriptors(`${ROOT}/`)).toEqual([
      expect.objectContaining({ tabId: child.childSessionId, sessionId: null }),
    ]);
    expect(h.spawner.listUiDescriptors(resolve('/other'))).toEqual([]);

    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    expect(h.spawner.listUiDescriptors()).toEqual([]);
  });
});

describe('SessionSpawnerService.dispose', () => {
  it('releases every listener, stops live children without a push, and is idempotent', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const listenersBefore = h.idResolved.size + h.sessionEnd.size;

    h.spawner.dispose();
    h.spawner.dispose();

    expect(h.spawner.canStart(PARENT)).toMatchObject({
      ok: false,
      code: 'chat-runtime-unavailable',
      reason: 'the host is shutting down',
    });

    expect(h.idResolved.size + h.sessionEnd.size).toBe(listenersBefore - 2);
    expect(h.permissionListeners.size).toBe(0);
    expect(h.registry.get(child.childSessionId)).toMatchObject({
      terminalStatus: 'stopped',
      endReason: 'host-shutdown',
    });
    expect(h.adapter.interruptSession).toHaveBeenCalledTimes(1);
    expect(h.policies.get(child.childSessionId)).toBeUndefined();

    h.turnEnded(child.childSessionId);
    await flush();
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
    await expect(
      h.spawner.start(h.request({ branch: 'feat/late' })),
    ).resolves.toMatchObject({
      ok: false,
      refusal: 'chat-runtime-unavailable',
    });
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('resolveChildPaths', () => {
  it('resolves relative deliverables against the task folder, absolute ones as given', () => {
    const inside = resolve(WORKTREE, 'out', 'a.md');
    expect(
      resolveChildPaths(WORKTREE, {
        taskFolder: 'specs',
        deliverables: ['r.md', inside],
      }),
    ).toEqual({
      ok: true,
      taskFolder: resolve(WORKTREE, 'specs'),
      deliverables: [resolve(WORKTREE, 'specs', 'r.md'), inside],
    });
  });
});

/**
 * Handoff adoption against the REAL registry the spawner reads (review of
 * f80136b99): the new session has only its tab id (no SDK id yet), so the
 * cleared parent SDK id must not stop it from owning and draining the child.
 */
describe('SessionSpawnerService — after ptah_session_handoff', () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('lets the new session (tab id only) own the child and collect its held completion', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: false,
      reason: 'parent-session-not-active',
      envelope: envelope(1),
    });
    h.turnEnded(child.childSessionId);
    await flush();
    expect(h.registry.get(child.childSessionId)?.heldCompletion).toBeDefined();

    // The handoff awaits real file I/O and a real deadline timer.
    jest.useRealTimers();
    dir = mkdtempSync(join(tmpdir(), 'ptah-handoff-adopt-'));
    const handoffPath = join(dir, 'HANDOFF.md');
    writeFileSync(handoffPath, '# Handoff\n');
    const caller = {
      tabId: PARENT,
      realSessionId: PARENT_SDK,
      token: 'parent-query',
      query: {},
      activityHold: { readLiveWork: () => [] },
      config: { projectPath: dir, workspaceId: dir, sessionName: 'Parent' },
      permissionLevel: 'ask',
      currentModel: '',
    };
    let successor = '';
    const handoffHost = {
      startChildSession: jest.fn(),
      startHandoffSession: jest.fn(async (input: { tabId: string }) => {
        successor = input.tabId;
        h.active.add(input.tabId);
        return { started: true as const, uiAnnounced: true };
      }),
    };
    const handoff = new SessionHandoffService(
      h.registry,
      {
        find: (id: string) =>
          id === PARENT || id === PARENT_SDK ? caller : undefined,
      } as never,
      { getWorkspaceFolders: () => [dir] } as never,
      { appendLine: jest.fn() } as never,
      {
        listTrackedAgents: () => [],
        adoptLanes: () => [],
        settleLaneAdoption: jest.fn(),
      } as never,
      h.adapter as never,
      h.containerWith(handoffHost),
      h.mcpStatus as never,
      null,
      null,
      null,
      null,
      new SessionHandoffAckStore(memoryAckStorage()),
    );

    const closingChild = await h.startChild({
      branch: 'feat/closing-during-handoff',
    });
    registerTabCloser(h);
    let finishStop!: () => void;
    h.adapter.interruptSession.mockImplementationOnce(
      (id) =>
        new Promise<void>((resolve) => {
          finishStop = () => {
            h.active.delete(id);
            resolve();
          };
        }),
    );
    const closing = h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: closingChild.childSessionId,
    });
    await flush();
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      closingChild.childSessionId,
      'parent-stop',
    );

    const result = await handoff.handoff({
      callerSessionId: PARENT,
      handoffPath,
      prompt: 'Continue.',
    });

    expect(result).toMatchObject({
      ok: true,
      adoptedChildSessions: [child.childSessionId],
    });
    expect(h.registry.get(closingChild.childSessionId)?.parentSessionId).toBe(
      PARENT,
    );
    finishStop();
    await expect(closing).resolves.toMatchObject({ ok: true, cleared: true });
    expect(successor).not.toBe('');
    expect(h.lifecycleIds.has(successor)).toBe(false);
    // The caller no longer owns the child or its held completion.
    expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([]);
    expect(
      h.spawner.status({
        callerSessionId: PARENT,
        childSessionId: child.childSessionId,
      }),
    ).toMatchObject({ ok: false, reason: 'not-a-child-of-caller' });
    expect(
      h.spawner.status({
        callerSessionId: PARENT_SDK,
        childSessionId: child.childSessionId,
      }),
    ).toMatchObject({ ok: false, reason: 'not-a-child-of-caller' });
    expect(h.spawner.status({ callerSessionId: PARENT_SDK })).toMatchObject({
      ok: true,
      children: [],
    });
    // The new session does, by its tab id alone.
    expect(
      h.spawner.status({
        callerSessionId: successor,
        childSessionId: child.childSessionId,
      }),
    ).toMatchObject({
      ok: true,
      children: [{ childSessionId: child.childSessionId }],
    });
    expect(h.spawner.status({ callerSessionId: successor })).toMatchObject({
      ok: true,
      children: [{ childSessionId: child.childSessionId }],
    });
    expect(
      await h.spawner.read({
        callerSessionId: successor,
        childSessionId: child.childSessionId,
      }),
    ).toMatchObject({ ok: true });
    expect(
      await h.spawner.send({
        callerSessionId: successor,
        childSessionId: child.childSessionId,
        message: 'continue',
        mode: 'queue',
      }),
    ).toMatchObject({ delivered: true });
    expect(h.spawner.takeHeldCompletions(successor)).toEqual([envelope(1)]);
    expect(h.spawner.takeHeldCompletions(successor)).toEqual([]);
    expect(
      await h.spawner.stop({
        callerSessionId: successor,
        childSessionId: child.childSessionId,
      }),
    ).toMatchObject({ ok: true });
  });
});

describe('SessionSpawnerService — snapshot outcome & endCause privacy (Defect C)', () => {
  it('populates outcome on terminal snapshots and never leaks endCause', async () => {
    const h = makeHarness();
    const completedChild = await h.startChild({ branch: 'feat/completed' });
    h.turnEnded(completedChild.childSessionId, { timestamp: 10 });
    await flush();
    h.active.delete(completedChild.childSessionId);
    h.sessionEnd.notifyAll({
      sessionId: completedChild.childSessionId,
      workspaceRoot: WORKTREE,
      cause: 'user-stop',
    });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
    await flush();

    const status = h.spawner.status({
      callerSessionId: PARENT,
      childSessionId: completedChild.childSessionId,
    });
    expect(status.ok).toBe(true);
    if (!status.ok) return;
    const snap = status.children[0];
    expect(snap.outcome).toMatchObject({
      kind: 'completed',
      cause: 'user-stop',
      reason: 'stopped by the user (Stop button or /clear)',
    });
    expect('endCause' in snap).toBe(false);
  });

  it('omits outcome on live snapshots and records parent-stop on stop', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const live = h.spawner.status({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    if (!live.ok) throw new Error('expected live status');
    expect(live.children[0].outcome).toBeUndefined();

    const stopped = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    if (!stopped.ok) throw new Error('expected stop');
    expect(stopped.child.outcome).toMatchObject({
      kind: 'stopped',
      cause: 'parent-stop',
      reason: `stopped by the parent session ${PARENT} (ptah_session_stop)`,
    });
    expect(h.registry.get(child.childSessionId)?.endCause).toBe('parent-stop');
  });

  it('gives a handed-off snapshot the latest successor in the chain', async () => {
    const h = makeHarness();
    const childA = await h.startChild();
    const s1 = await h.spawner.succeed({
      callerSessionId: childA.childSessionId,
      handoffPath: `${childA.worktreePath}/HANDOFF.md`,
      prompt: 'step 2',
    });
    if (!s1.ok) throw new Error('expected s1');
    const s2 = await h.spawner.succeed({
      callerSessionId: s1.successor.childSessionId,
      handoffPath: `${s1.successor.worktreePath}/HANDOFF.md`,
      prompt: 'step 3',
    });
    if (!s2.ok) throw new Error('expected s2');
    const status = h.spawner.status({ callerSessionId: PARENT });
    if (!status.ok) throw new Error('expected status');
    const snapA = status.children.find(
      (c) => c.childSessionId === childA.childSessionId,
    );
    expect(snapA?.outcome).toMatchObject({
      kind: 'handed-off',
      cause: 'handed-off',
      successorId: s2.successor.childSessionId,
      reason: `handed off to ${s2.successor.childSessionId}`,
    });
  });
});

describe('SessionSpawnerService.clearFinished (Defect D)', () => {
  it('refuses an unattributed caller', () => {
    const h = makeHarness();
    expect(h.spawner.clearFinished({ callerSessionId: undefined })).toEqual({
      ok: false,
      reason: 'unattributed-caller',
      detail: 'this call carries no live chat session id',
    });
  });

  it.each([undefined, false])(
    'preserves the clear result without tab closure (%s)',
    async (closeTabs) => {
      const h = makeHarness();
      const closer = { closeTabs: jest.fn() };
      h.scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, {
        useValue: closer,
      });
      const { childSessionId } = await h.startChild();
      await h.spawner.stop({ callerSessionId: PARENT, childSessionId });
      await expect(
        h.spawner.clearFinishedAndCloseTabs({
          callerSessionId: PARENT,
          ...(closeTabs === undefined ? {} : { closeTabs }),
        }),
      ).resolves.toStrictEqual({
        ok: true,
        cleared: [childSessionId],
        skipped: [],
      });
      expect(closer.closeTabs).not.toHaveBeenCalled();
    },
  );

  it('closes only cleared tabs with their original SDK identity and maps replies by id', async () => {
    const h = makeHarness();
    const { childSessionId: held } = await h.startChild({
      branch: 'feat/held',
    });
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: false,
      reason: 'parent-session-not-active',
      envelope: envelope(1),
    });
    h.turnEnded(held);
    await flush();
    await h.spawner.stop({ callerSessionId: PARENT, childSessionId: held });
    const { childSessionId: live } = await h.startChild({
      branch: 'feat/live',
    });
    const { childSessionId: first } = await h.startChild({
      branch: 'feat/first',
    });
    h.markRan(first);
    const { childSessionId: second } = await h.startChild({
      branch: 'feat/second',
    });
    for (const childSessionId of [first, second]) {
      await h.spawner.stop({ callerSessionId: PARENT, childSessionId });
    }
    const targets = [first, second].map((tabId) => ({
      tabId,
      sessionId: h.registry.get(tabId)?.sdkSessionId ?? null,
    }));
    expect(targets[0].sessionId).toBeTruthy();
    const closeTabs = jest.fn().mockResolvedValue([
      { tabId: second, outcome: 'skipped', reason: 'unsent-input' },
      { tabId: first, outcome: 'closed' },
    ]);
    h.scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, {
      useValue: { closeTabs },
    });
    const result = await h.spawner.clearFinishedAndCloseTabs({
      callerSessionId: PARENT,
      closeTabs: true,
    });
    expect(closeTabs).toHaveBeenCalledTimes(1);
    expect(closeTabs).toHaveBeenCalledWith(targets);
    expect(result).toEqual({
      ok: true,
      cleared: [first, second],
      skipped: [
        { childSessionId: held, reason: 'held-completion' },
        { childSessionId: live, reason: 'live' },
      ],
      tabs: [
        { childSessionId: first, outcome: 'closed' },
        { childSessionId: second, outcome: 'skipped', reason: 'unsent-input' },
      ],
    });
  });

  it('fills missing tab replies in cleared order and preserves a confirmed not-open', async () => {
    const h = makeHarness();
    const { childSessionId: first } = await h.startChild({
      branch: 'feat/first',
    });
    const { childSessionId: second } = await h.startChild({
      branch: 'feat/second',
    });
    for (const childSessionId of [first, second]) {
      await h.spawner.stop({ callerSessionId: PARENT, childSessionId });
    }
    const closeTabs = jest
      .fn()
      .mockResolvedValue([{ tabId: second, outcome: 'not-open' }]);
    h.scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, {
      useValue: { closeTabs },
    });
    await expect(
      h.spawner.clearFinishedAndCloseTabs({
        callerSessionId: PARENT,
        closeTabs: true,
      }),
    ).resolves.toEqual({
      ok: true,
      cleared: [first, second],
      skipped: [],
      tabs: [
        { childSessionId: first, outcome: 'unavailable' },
        { childSessionId: second, outcome: 'not-open' },
      ],
    });
  });

  it.each(['absent', 'throwing'])(
    'reports unavailable when the closer is %s',
    async (mode) => {
      const h = makeHarness();
      if (mode === 'throwing') {
        h.scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, {
          useValue: {
            closeTabs: jest.fn().mockRejectedValue(new Error('offline')),
          },
        });
      }
      const { childSessionId } = await h.startChild();
      await h.spawner.stop({ callerSessionId: PARENT, childSessionId });
      await expect(
        h.spawner.clearFinishedAndCloseTabs({
          callerSessionId: PARENT,
          closeTabs: true,
        }),
      ).resolves.toEqual({
        ok: true,
        cleared: [childSessionId],
        skipped: [],
        tabs: [{ childSessionId, outcome: 'unavailable' }],
      });
    },
  );

  it('clears all terminal children of the caller in start order, skips live ones, and never touches worktrees or foreign children', async () => {
    const h = makeHarness();
    h.active.add(OTHER);
    const ended1 = await h.startChild({ branch: 'feat/ended-1' });
    const live1 = await h.startChild({ branch: 'feat/live-1' });
    const ended2 = await h.startChild({ branch: 'feat/ended-2' });
    const foreign = await h.startChild({
      callerSessionId: OTHER,
      branch: 'feat/foreign',
    });

    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: ended1.childSessionId,
    });
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: ended2.childSessionId,
    });
    await h.spawner.stop({
      callerSessionId: OTHER,
      childSessionId: foreign.childSessionId,
    });

    const result = h.spawner.clearFinished({ callerSessionId: PARENT });

    expect(result).toEqual({
      ok: true,
      cleared: [ended1.childSessionId, ended2.childSessionId],
      skipped: [{ childSessionId: live1.childSessionId, reason: 'live' }],
    });
    expect(h.registry.get(ended1.childSessionId)).toBeUndefined();
    expect(h.registry.get(ended2.childSessionId)).toBeUndefined();
    expect(h.registry.get(live1.childSessionId)).toBeDefined();
    expect(h.registry.get(foreign.childSessionId)).toBeDefined();
    expect(h.provisioner.rollback).not.toHaveBeenCalled();
    expect(
      h.lines.some((line) =>
        line.includes('cleared 2 finished child session(s)'),
      ),
    ).toBe(true);
  });

  it('filters by explicit childSessionIds and reports live, unknown-child, and not-a-child-of-caller skips', async () => {
    const h = makeHarness();
    h.active.add(OTHER);
    const ended1 = await h.startChild({ branch: 'feat/e1' });
    const ended2 = await h.startChild({ branch: 'feat/e2' });
    const live = await h.startChild({ branch: 'feat/live' });
    const foreign = await h.startChild({
      callerSessionId: OTHER,
      branch: 'feat/foreign',
    });

    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: ended1.childSessionId,
    });
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: ended2.childSessionId,
    });
    await h.spawner.stop({
      callerSessionId: OTHER,
      childSessionId: foreign.childSessionId,
    });

    // Pass ended2 before ended1 to verify cleared is returned in start order.
    const result = h.spawner.clearFinished({
      callerSessionId: PARENT,
      childSessionIds: [
        ended2.childSessionId,
        'missing-id',
        live.childSessionId,
        foreign.childSessionId,
        ended1.childSessionId,
      ],
    });

    expect(result).toEqual({
      ok: true,
      cleared: [ended1.childSessionId, ended2.childSessionId],
      skipped: [
        { childSessionId: 'missing-id', reason: 'unknown-child' },
        { childSessionId: live.childSessionId, reason: 'live' },
        {
          childSessionId: foreign.childSessionId,
          reason: 'not-a-child-of-caller',
        },
      ],
    });
  });

  it('skips a finished child whose completion is still held until it is delivered (review M1)', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.notifier.signalSessionChild.mockResolvedValueOnce({
      delivered: false,
      reason: 'parent-session-not-active',
      envelope: envelope(1),
    });
    h.turnEnded(child.childSessionId);
    await flush();
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    expect(h.registry.get(child.childSessionId)?.heldCompletion).toBeDefined();

    expect(h.spawner.clearFinished({ callerSessionId: PARENT })).toEqual({
      ok: true,
      cleared: [],
      skipped: [
        { childSessionId: child.childSessionId, reason: 'held-completion' },
      ],
    });
    expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([envelope(1)]);
    expect(h.spawner.clearFinished({ callerSessionId: PARENT })).toEqual({
      ok: true,
      cleared: [child.childSessionId],
      skipped: [],
    });
  });

  it('clears a finished child with a quiet note and hands the note over once', async () => {
    const h = makeHarness();
    const child = await h.startChild({ label: 'quiet-orphan' });
    const { childSessionId } = child;
    await h.spawner.stop({ callerSessionId: PARENT, childSessionId });
    h.registry.update(childSessionId, { quietCarry: 'Orphan carry note' });

    expect(h.spawner.clearFinished({ callerSessionId: PARENT })).toEqual({
      ok: true,
      cleared: [childSessionId],
      skipped: [],
    });
    const handed = h.spawner.takeHeldCompletions(PARENT);
    expect(handed).toHaveLength(1);
    expect(handed[0].text).toContain('Orphan carry note');
    expect(h.registry.get(childSessionId)).toBeUndefined();
    expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([]);
  });
});

function registerTabCloser(h: ReturnType<typeof makeHarness>) {
  h.scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, {
    useValue: {
      closeTabs: async (
        targets: readonly { tabId: string; checkSessionId?: string | null }[],
      ) =>
        targets.map(({ tabId, ...target }) =>
          'checkSessionId' in target
            ? { tabId, outcome: 'skipped', reason: 'safe-to-close' }
            : { tabId, outcome: 'closed' },
        ),
    },
  });
}

describe('SessionSpawnerService — child limit record', () => {
  const REAL_ID = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb';
  const makeStore = (outcome: 'written' | 'kept' | 'missing' = 'written') => ({
    get: jest.fn().mockResolvedValue(null),
    setChildUserLevel: jest.fn().mockResolvedValue('written'),
    narrowChildLevel: jest.fn().mockResolvedValue('written'),
    setChildLimit: jest.fn().mockResolvedValue(outcome),
  });
  const resolve = (h: ReturnType<typeof makeHarness>, tabId: string) =>
    h.idResolved.notifyAll({ tabId, realSessionId: REAL_ID, timestamp: 1 });
  const interrupted = (h: ReturnType<typeof makeHarness>, tabId: string) =>
    h.adapter.interruptSession.mock.calls.some(([id]) => id === tabId) ||
    h.lifecycle.endSessionIfTokenMatches.mock.calls.some(
      ([id]) => id === tabId,
    );

  describe.each([['plan'], ['ask'], ['auto-edit']] as const)(
    'registered policy at %s',
    (level) => {
      it('marks a started child and its successor as limited', async () => {
        const h = makeHarness({ metadataStore: makeStore() });
        h.parentLevel.value = level;
        const child = await h.startChild();
        expect(h.policies.get(child.childSessionId)).toMatchObject({
          writableRoot: WORKTREE,
          parentRoutingId: PARENT,
          limitedByChild: true,
        });
        const next = await h.spawner.succeed({
          callerSessionId: child.childSessionId,
          handoffPath: `${child.worktreePath}/HANDOFF.md`,
          prompt: 'step 2',
        });
        if (!next.ok) throw new Error('expected a successor');
        expect(h.policies.get(next.successor.childSessionId)).toMatchObject({
          parentRoutingId: PARENT,
          limitedByChild: true,
        });
      });
    },
  );

  it('does not mark a yolo child or its successor as limited', async () => {
    const h = makeHarness({ metadataStore: makeStore() });
    h.parentLevel.value = 'yolo';
    const child = await h.startChild();
    expect(h.policies.get(child.childSessionId)).toBeUndefined();
    const next = await h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'step 2',
    });
    if (!next.ok) throw new Error('expected a successor');
    expect(h.policies.get(next.successor.childSessionId)).toBeUndefined();
  });

  it('writes the full limit of a limited child when its id resolves', async () => {
    const metadataStore = makeStore();
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'auto-edit';
    const child = await h.startChild();
    const policy = h.policies.get(child.childSessionId);

    resolve(h, child.childSessionId);
    await flush();

    expect(metadataStore.setChildLimit).toHaveBeenCalledTimes(1);
    const [sessionId, limit] = metadataStore.setChildLimit.mock.calls[0];
    expect(sessionId).toBe(REAL_ID);
    expect(limit).toEqual({
      version: 1,
      level: 'auto-edit',
      writableRoot: WORKTREE,
      parentRoutingId: policy?.parentRoutingId,
      childLabel: policy?.childLabel,
      bashAllowlist: policy?.bashAllowlist,
      denyWindowMs: policy?.denyWindowMs,
    });
    expect(limit.parentRoutingId).toBe(PARENT);
    expect(limit.childLabel).toContain('parser fix');
    expect(interrupted(h, child.childSessionId)).toBe(false);
  });

  it('writes the level ask for a limited child at ask', async () => {
    const metadataStore = makeStore();
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'ask';
    const child = await h.startChild();

    resolve(h, child.childSessionId);
    await flush();

    expect(metadataStore.setChildLimit.mock.calls[0][1].level).toBe('ask');
  });

  it('writes unlimited for a yolo child', async () => {
    const metadataStore = makeStore();
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'yolo';
    const child = await h.startChild();

    resolve(h, child.childSessionId);
    await flush();

    expect(metadataStore.setChildLimit).toHaveBeenCalledTimes(1);
    expect(metadataStore.setChildLimit.mock.calls[0][1].level).toBe(
      'unlimited',
    );
  });

  it('passes the data to create the record, and makes one call on the normal path', async () => {
    const metadataStore = makeStore();
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'ask';
    const child = await h.startChild();

    resolve(h, child.childSessionId);
    await flush();

    expect(metadataStore.setChildLimit).toHaveBeenCalledTimes(1);
    const create = metadataStore.setChildLimit.mock.calls[0][2];
    expect(create).toEqual({
      workspaceId: ROOT,
      name: metadataStore.setChildLimit.mock.calls[0][1].childLabel,
      workingDirectory: WORKTREE,
    });
  });

  it('writes nothing when the app ends before the real id resolves', async () => {
    const metadataStore = makeStore();
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'ask';
    await h.startChild();
    await jest.advanceTimersByTimeAsync(250 * 25);
    await flush();

    expect(metadataStore.setChildLimit).not.toHaveBeenCalled();
  });

  it('interrupts a limited child and refuses a later message when the write is missing', async () => {
    const metadataStore = makeStore('missing');
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'ask';
    const child = await h.startChild();

    resolve(h, child.childSessionId);
    await jest.advanceTimersByTimeAsync(250 * 25);
    await flush();

    expect(metadataStore.setChildLimit).toHaveBeenCalledTimes(1);
    expect(interrupted(h, child.childSessionId)).toBe(true);
    const sent = await h.spawner.send({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
      message: 'continue',
    } as never);
    expect(sent.delivered).toBe(false);
  });

  it('logs and interrupts a limited child when the write keeps throwing', async () => {
    const metadataStore = makeStore();
    metadataStore.setChildLimit.mockRejectedValue(new Error('disk full'));
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'plan';
    const child = await h.startChild();

    resolve(h, child.childSessionId);
    await jest.advanceTimersByTimeAsync(250 * 25);
    await flush();

    expect(metadataStore.setChildLimit).toHaveBeenCalledTimes(3);
    expect(interrupted(h, child.childSessionId)).toBe(true);
    expect(h.lines.join('\n')).toContain('was not saved: disk full');
  });

  it('stops a busy limited child at once when its limit cannot be saved', async () => {
    const metadataStore = makeStore('missing');
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'ask';
    const child = await h.startChild();
    // A child that is generating: an automatic stop would wait for it to be quiet.
    const record = {
      tabId: child.childSessionId,
      realSessionId: REAL_ID,
      token: 'busy-token',
      turnInFlight: true,
      retired: false,
      abortController: new AbortController(),
    };
    h.lifecycle.find.mockReturnValue(record as never);

    resolve(h, child.childSessionId);
    await jest.advanceTimersByTimeAsync(250 * 25);
    await flush();

    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      child.childSessionId,
      'parent-stop',
    );
    expect(h.lifecycle.endSessionIfTokenMatches).not.toHaveBeenCalled();
    const sent = await h.spawner.send({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
      message: 'continue',
    } as never);
    expect(sent.delivered).toBe(false);
  });

  it('releases both budget ids after successfully stopping a child whose limit was lost', async () => {
    const h = makeHarness({ metadataStore: makeStore('missing') });
    h.parentLevel.value = 'ask';
    const child = await h.startChild();
    resolve(h, child.childSessionId);
    await jest.advanceTimersByTimeAsync(250 * 25);
    await flush();
    expect(h.sessionBudget.release).toHaveBeenCalledWith(child.childSessionId);
    expect(h.sessionBudget.release).toHaveBeenCalledWith(REAL_ID);
  });

  it('keeps the budget slot of a child whose stop failed after its limit was lost', async () => {
    const metadataStore = makeStore('missing');
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'ask';
    const child = await h.startChild();
    // The adapter session stays alive: the hard stop fails.
    h.adapter.isSessionActive.mockReturnValue(true);

    resolve(h, child.childSessionId);
    await jest.advanceTimersByTimeAsync(250 * 25);
    await flush();

    expect(h.adapter.interruptSession).toHaveBeenCalled();
    expect(h.lines.join('\n')).toContain(
      'could not be stopped after its limit was not saved',
    );
    expect(h.sessionBudget.release).not.toHaveBeenCalled();
  });

  it('retries a thrown error, then stops after one write', async () => {
    const metadataStore = makeStore();
    metadataStore.setChildLimit
      .mockRejectedValueOnce(new Error('busy'))
      .mockResolvedValue('written');
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'ask';
    const child = await h.startChild();

    resolve(h, child.childSessionId);
    await jest.advanceTimersByTimeAsync(250 * 2);
    await flush();

    expect(metadataStore.setChildLimit).toHaveBeenCalledTimes(2);
    expect(interrupted(h, child.childSessionId)).toBe(false);
  });

  it('does not interrupt an unlimited child whose write fails', async () => {
    const metadataStore = makeStore('missing');
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'yolo';
    const child = await h.startChild();

    resolve(h, child.childSessionId);
    await jest.advanceTimersByTimeAsync(250 * 25);
    await flush();

    expect(metadataStore.setChildLimit).toHaveBeenCalledTimes(1);
    expect(interrupted(h, child.childSessionId)).toBe(false);
  });

  it('refuses to start a limited child when the host has no metadata store', async () => {
    const h = makeHarness({ metadataStore: null });
    h.parentLevel.value = 'ask';

    const result = await h.spawner.start(h.request());

    expect(result).toMatchObject({
      ok: false,
      refusal: 'session-start-failed',
    });
    expect(h.provisioner.create).not.toHaveBeenCalled();
    expect(h.host.startChildSession).not.toHaveBeenCalled();
  });

  it('starts a yolo child unchanged without a metadata store', async () => {
    const h = makeHarness({ metadataStore: null });
    h.parentLevel.value = 'yolo';
    const child = await h.startChild();

    resolve(h, child.childSessionId);
    await jest.advanceTimersByTimeAsync(250 * 25);
    await flush();

    expect(interrupted(h, child.childSessionId)).toBe(false);
  });
});

describe('SessionSpawnerService — level of a successor', () => {
  const NEXT_SDK = 'aaaaaaaa-1111-4222-8333-cccccccccccc';
  const record = (
    level: PermissionLevel,
    userLevel?: PermissionLevel,
  ): Record<string, unknown> => ({
    childLimit: {
      version: 1,
      level: level === 'yolo' ? 'unlimited' : level,
      ...(userLevel ? { userLevel } : {}),
      parentRoutingId: PARENT,
      writableRoot: WORKTREE,
      childLabel: 'child',
      bashAllowlist: [],
      denyWindowMs: 0,
    },
  });
  const storeWith = (get: jest.Mock) => ({
    get,
    setChildLimit: jest.fn().mockResolvedValue('written'),
    setChildUserLevel: jest.fn().mockResolvedValue('written'),
    narrowChildLevel: jest.fn().mockResolvedValue('written'),
  });
  const handOff = async (
    metadataStore: ReturnType<typeof storeWith>,
    start: PermissionLevel,
    parent: PermissionLevel | undefined,
  ) => {
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = start;
    const child = await h.startChild();
    h.registry.bindSdkSessionId(child.childSessionId, CHILD_SDK);
    if (parent) h.parentLevel.value = parent;
    else {
      // Only the parent becomes unreadable; the child record stays known.
      const find = h.lifecycle.find.getMockImplementation();
      h.lifecycle.find.mockImplementation((id: string) =>
        id === PARENT ? undefined : find?.(id),
      );
    }
    const next = await h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'next',
    });
    if (!next.ok) throw new Error('succession refused');
    return { h, successorId: next.successor.childSessionId };
  };
  const resolveNext = async (
    h: ReturnType<typeof makeHarness>,
    tabId: string,
  ) => {
    h.idResolved.notifyAll({ tabId, realSessionId: NEXT_SDK, timestamp: 1 });
    await flush();
  };

  it('resolves a live parent and leaves an unknown parent undefined', () => {
    const h = makeHarness();
    h.parentLevel.value = 'plan';
    expect(h.policies.parentLevelOf(PARENT)).toBe('plan');
    expect(h.policies.parentLevelOf('unknown')).toBeUndefined();
  });

  it.each([
    ['user lowered', 'yolo', 'plan', 'yolo', 'plan'],
    ['user raised', 'ask', 'yolo', 'ask', 'yolo'],
    ['parent raised', 'ask', undefined, 'yolo', 'yolo'],
    ['parent lowered', 'yolo', undefined, 'plan', 'plan'],
    ['parent unavailable', 'auto-edit', undefined, undefined, 'auto-edit'],
  ] as const)('%s', async (_name, start, userLevel, parent, expected) => {
    const metadataStore = storeWith(
      jest.fn().mockResolvedValue(record(start, userLevel)),
    );
    const { h, successorId } = await handOff(metadataStore, start, parent);
    expect(h.host.startChildSession.mock.lastCall?.[0]).toMatchObject({
      permissionLevel: expected,
    });
    expect(h.policies.get(successorId)?.limitedByChild).toBe(
      expected === 'yolo' ? undefined : true,
    );
    await resolveNext(h, successorId);
    expect(metadataStore.setChildLimit.mock.lastCall?.[1].userLevel).toBe(
      userLevel,
    );
  });

  it.each([
    ['damaged', jest.fn().mockResolvedValue({ childLimit: { version: 99 } })],
    ['unreadable', jest.fn().mockRejectedValue(new Error('store offline'))],
  ])('limits the successor at ask when the record is %s', async (_n, get) => {
    const { h, successorId } = await handOff(storeWith(get), 'yolo', 'yolo');
    expect(h.host.startChildSession.mock.lastCall?.[0]).toMatchObject({
      permissionLevel: 'ask',
    });
    expect(h.policies.get(successorId)?.limitedByChild).toBe(true);
  });

  it.each([
    [undefined, 1],
    ['ask', 0],
  ] as const)(
    'adds the user level to a record the runtime wrote first (it has %s)',
    async (written, calls) => {
      const metadataStore = storeWith(
        jest.fn(async (id: string) =>
          id === NEXT_SDK ? record('plan', written) : record('yolo', 'plan'),
        ),
      );
      const { h, successorId } = await handOff(metadataStore, 'yolo', 'yolo');
      metadataStore.setChildLimit.mockResolvedValue('kept');
      await resolveNext(h, successorId);
      expect(metadataStore.setChildUserLevel).toHaveBeenCalledTimes(calls);
      if (calls)
        expect(metadataStore.setChildUserLevel).toHaveBeenCalledWith(
          NEXT_SDK,
          'plan',
        );
    },
  );

  it('drops the policy of the start when the child resumes at yolo', async () => {
    const h = makeHarness();
    h.parentLevel.value = 'ask';
    const child = await h.startChild();
    await resolveNext(h, child.childSessionId);
    expect(h.policies.get(child.childSessionId)?.limitedByChild).toBe(true);
    h.parentLevel.value = 'yolo';
    await resolveNext(h, child.childSessionId);
    expect(h.policies.get(child.childSessionId)).toBeUndefined();
  });
});
