import 'reflect-metadata';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join, relative } from 'path';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  MESSAGE_TYPES,
  SessionId,
  TabId,
  type AISessionConfig,
  type AuthEnv,
  type PermissionLevel,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { fakeProviderEnvResolver } from '../auth/testing/fake-provider-env-resolver';
import { SdkQueryOptionsBuilder } from '../helpers/sdk-query-options-builder';
import { bindRemoteQuery, withRemoteQuery } from '../remote-admission';
import {
  IdSchema,
  type Admission,
  type Card,
  type EngineItem,
  type Mode,
  type RemoteQueryBinding,
  type Respondent,
} from '../remote-admission.types';
import {
  SdkPermissionHandler,
  type PermissionPromptLifecycleEvent,
} from '../sdk-permission-handler';
import type {
  CanUseTool,
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
  Options,
  PermissionResult,
  PostToolUseHookInput,
} from '../types/sdk-types/claude-sdk.types';
import { createCronApprovalGate } from './cron-approval-gate';
import { createGatewayApprovalGate } from './gateway-approval-gate';
import { createPlanFileBook, type PlanFileBook } from './plan-file';
import {
  BUNDLED_CLAUDE_VERSION,
  MAX_UNBOUND_PROMPTS,
  VERIFIED_GATE_VERSIONS,
  decideRemoteEdit,
  gateSupport,
  permissionDeadline,
  type GateFailure,
} from './prompt-settlement';
import { UnattendedSessionPolicyRegistry } from './unattended-session-policy.registry';

const TAB = '11111111-1111-4111-8111-111111111111';
const CHILD = '33333333-3333-4333-8333-333333333333';
const LOCAL = '44444444-4444-4444-8444-444444444444';
const SESSION = '22222222-2222-4222-8222-222222222222';
const CRON = 'mcp__ptah__ptah_cron_create';
const GATEWAY = 'mcp__ptah__files__write';
const HOLD = 3_570_000;
const NOW = new Date('2026-01-01T00:00:00Z').getTime();

const id = (value: string) => IdSchema.parse(value);
const by: Respondent = {
  operationId: id('op-1'),
  actorKey: id('actor-1'),
  displayName: 'Laptop',
};
const admission = (over: Partial<Admission> = {}): Admission => ({
  ref: { workspaceId: id('ws'), workId: id('work'), generation: 2 },
  containerName: 'work.scope',
  tabId: id(TAB),
  sessionId: null,
  wait: { questionMs: 300_000, hookMs: HOLD },
  profile: 2,
  settings: null,
  ...over,
});
const QUESTIONS = {
  questions: [
    {
      question: 'Which color?',
      header: 'Color',
      multiSelect: false,
      options: [
        { label: 'Red', description: 'First' },
        { label: 'Blue', description: 'Second' },
      ],
    },
  ],
};
const isCard = (item: EngineItem): item is Card =>
  'kind' in item && (item.kind === 'permission' || item.kind === 'question');
const flush = () => jest.advanceTimersByTimeAsync(0);

function setup(over: Partial<Admission> = {}) {
  const logger = createMockLogger();
  const sendMessage = jest.fn(
    async (_view: string, _type: string, _payload: unknown) => true,
  );
  const policies = new UnattendedSessionPolicyRegistry();
  const background = { isBackground: false };
  const handler = new SdkPermissionHandler(
    logger as unknown as Logger,
    {
      getToolCallIdByAgentId: () => 'call-1',
      get: () => background,
    } as unknown as ConstructorParameters<typeof SdkPermissionHandler>[1],
    { sendMessage } as unknown as ConstructorParameters<
      typeof SdkPermissionHandler
    >[2],
    policies,
  );
  const cards: Card[] = [];
  const failing = { emit: false };
  const emit = async (item: EngineItem) => {
    if (failing.emit) throw new Error('disk full');
    if (isCard(item)) cards.push(item);
  };
  const state: { level: PermissionLevel; session: string | undefined } = {
    level: 'ask',
    session: undefined,
  };
  const prompts = handler.openRemotePrompts(admission(over), emit);
  const callbackFor = (tab: string, lane?: string): CanUseTool =>
    handler.createCallback(
      SessionId.safeParse(tab) ?? undefined,
      lane ? () => lane : undefined,
      TabId.safeParse(tab) ?? undefined,
      () => state.level,
      tab,
      () => state.session,
    );
  const callback = callbackFor(TAB);
  const run = (
    tool: string,
    input: Record<string, unknown> = {},
    options: { signal?: AbortSignal; agentID?: string } = {},
    using = callback,
  ) =>
    using(tool, input, {
      signal: new AbortController().signal,
      toolUseID: 'tool-1',
      requestId: 'request-1',
      ...options,
    });
  const open = () => cards.filter((card) => !card.outcome);
  const last = () => open().at(-1) as Card;
  return {
    handler,
    prompts,
    emit,
    cards,
    open,
    last,
    run,
    callback,
    callbackFor,
    state,
    failing,
    policies,
    background,
    sendMessage,
    logger,
  };
}

beforeEach(() => jest.useFakeTimers({ now: NOW }));
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('approval hook support', () => {
  it.each([
    ['2.1.329', true],
    ['2.1.355', true],
    ['2.1.355 (Claude Code)', true],
    ['2.1.340', false],
    ['2.1.356', false],
    ['2.1.355-beta.1', false],
    ['garbage', false],
    [null, false],
  ])('%p -> %p', (version, supported) => {
    expect(gateSupport(version)).toEqual(
      supported ? { onFailure: 'block' } : {},
    );
  });

  it('verifies the Claude Code that the installed SDK bundles', () => {
    const entry = require.resolve('@anthropic-ai/claude-agent-sdk');
    const { claudeCodeVersion } = JSON.parse(
      readFileSync(join(dirname(entry), 'package.json'), 'utf8'),
    ) as { claudeCodeVersion?: string };
    expect(claudeCodeVersion).toBe(BUNDLED_CLAUDE_VERSION);
    expect(VERIFIED_GATE_VERSIONS).toContain(claudeCodeVersion);
  });
});

/** The decision order of the tested CLIs, without a process. */
interface FakeCall {
  tool: string;
  agentId?: string;
  mode?: 'default' | 'acceptEdits' | 'plan';
  allowRule?: boolean;
  denyRule?: boolean;
  input?: Record<string, unknown>;
  /** The CLI allows this file by itself, unless a hook asks. */
  planFile?: string;
  signal?: AbortSignal;
}
async function fakeCli(
  matchers: readonly HookCallbackMatcher[],
  canUseTool: CanUseTool,
  call: FakeCall,
): Promise<number> {
  if (call.denyRule) return 0;
  const signal = call.signal ?? new AbortController().signal;
  const decisions: unknown[] = [];
  for (const matcher of matchers) {
    if (
      matcher.matcher &&
      !new RegExp(`^(${matcher.matcher})$`).test(call.tool)
    )
      continue;
    try {
      const output: HookJSONOutput = await matcher.hooks[0](
        {
          hook_event_name: 'PreToolUse',
          tool_name: call.tool,
          tool_input: call.input ?? {},
          tool_use_id: 'tool-1',
          ...(call.agentId ? { agent_id: call.agentId } : {}),
        } as unknown as HookInput,
        'tool-1',
        { signal },
      );
      const specific =
        'hookSpecificOutput' in output ? output.hookSpecificOutput : undefined;
      if (specific?.hookEventName !== 'PreToolUse') continue;
      const { permissionDecision, permissionDecisionReason } = specific;
      if (permissionDecision === 'deny' && !permissionDecisionReason)
        throw new Error('Invalid output');
      decisions.push(permissionDecision);
    } catch {
      if (matcher.onFailure === 'block') return 0;
    }
  }
  if (signal.aborted || decisions.includes('deny')) return 0;
  const isEdit = ['Edit', 'Write', 'NotebookEdit'].includes(call.tool);
  if (
    !decisions.includes('ask') &&
    (call.allowRule ||
      (call.mode === 'acceptEdits' && isEdit) ||
      (call.planFile && call.input?.['file_path'] === call.planFile))
  )
    return 1;
  const result = await canUseTool(call.tool, call.input ?? {}, {
    signal,
    toolUseID: 'tool-1',
    requestId: 'request-1',
    ...(call.agentId ? { agentID: call.agentId } : {}),
  });
  return result?.behavior === 'allow' ? 1 : 0;
}

describe.each([
  [
    'cron',
    CRON,
    (gate: CanUseTool, onError?: () => void) =>
      createCronApprovalGate(gate, { onError }),
  ],
  [
    'gateway',
    GATEWAY,
    (gate: CanUseTool, onError?: () => void) =>
      createGatewayApprovalGate(gate, { isGatewayTool: () => true, onError }),
  ],
])('%s approval gate', (_name, tool, create) => {
  const versions: [string | null][] = [
    ['2.1.329'],
    ['2.1.355'],
    ['2.1.200'],
    [null],
  ];
  const start = (
    version: string | null,
    gate: CanUseTool,
    signal?: AbortSignal,
    onError?: () => void,
  ) => {
    const approval = create(gate, onError);
    const failure: GateFailure = gateSupport(version);
    return fakeCli(
      [{ ...approval.hookMatcher, ...failure }],
      approval.canUseTool,
      { tool, allowRule: true, signal },
    );
  };

  it.each(versions)('invokes once when allowed (%p)', async (version) => {
    const gate = jest.fn(async (): Promise<PermissionResult> => ({
      behavior: 'allow',
    }));
    await expect(start(version, gate)).resolves.toBe(1);
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it.each(versions)('blocks a timeout despite a rule (%p)', async (version) => {
    let done = false;
    const run = start(version, () => new Promise(() => undefined));
    void run.then(() => (done = true));
    await jest.advanceTimersByTimeAsync(HOLD - 1);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await expect(run).resolves.toBe(0);
  });

  it.each(versions)('blocks a failed prompt (%p)', async (version) => {
    const failures: (() => unknown)[] = [
      () => {
        throw new Error('sync');
      },
      () => Promise.reject(new Error('async')),
      () => Promise.resolve(null),
      () => Promise.resolve('allow'),
      () => Promise.resolve({ behavior: 'maybe' }),
      () => Promise.resolve({ behavior: 'deny' }),
      () => Promise.resolve({ behavior: 'allow', updatedInput: [] }),
    ];
    for (const failure of failures)
      await expect(start(version, failure as CanUseTool)).resolves.toBe(0);
    // Not even a failing error report lets the call run.
    await expect(
      start(version, failures[1] as CanUseTool, undefined, () => {
        throw new Error('logger');
      }),
    ).resolves.toBe(0);
  });

  it.each(versions)('blocks a cancelled call (%p)', async (version) => {
    const controller = new AbortController();
    const gate: CanUseTool = (_tool, _input, { signal }) =>
      new Promise((resolve) =>
        signal.addEventListener('abort', () =>
          resolve({ behavior: 'deny', message: 'cancelled' }),
        ),
      );
    const run = start(version, gate, controller.signal);
    await flush();
    controller.abort();
    await expect(run).resolves.toBe(0);
  });

  it.each([
    [HOLD, HOLD],
    [60_000, 60_000],
  ])('expires a remote card after %p ms', async (hookMs, expected) => {
    const h = setup({ wait: { questionMs: null, hookMs } });
    let done = false;
    const run = start('2.1.355', h.callback);
    void run.then(() => (done = true));
    await flush();
    expect(h.last()).toMatchObject({
      deadline: NOW + expected,
      cause: 'hook',
      tool,
    });
    await jest.advanceTimersByTimeAsync(expected - 1);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await expect(run).resolves.toBe(0);
    expect(h.cards.at(-1)?.outcome).toMatchObject({
      kind: 'expired',
      source: 'engine',
    });
  });

  it('runs once after a remote answer', async () => {
    const h = setup();
    const run = start('2.1.355', h.callback);
    await flush();
    await h.prompts.answer(h.last().requestId, { decision: 'allow' }, by);
    await expect(run).resolves.toBe(1);
    expect(h.open()).toHaveLength(1);
  });
});

describe('permissionDeadline', () => {
  const base = {
    now: NOW,
    profile: 2 as const,
    wait: { questionMs: null, hookMs: HOLD },
  };
  const hookWindow = { startedAt: NOW - 1000, deadline: NOW - 1000 + HOLD };

  it.each([
    ['no limit', {}, null, null],
    ['a lane', { laneMs: 600_000 }, 600_000, 'cli'],
    ['an unroutable prompt', { routeMs: 60_000 }, 60_000, 'route'],
    ['a hook, from its entry', { hookWindow }, HOLD - 1000, 'hook'],
    ['an earlier route', { hookWindow, routeMs: 60_000 }, 60_000, 'route'],
    ['a legacy turn', { profile: 1 as const }, 60_000, 'legacy'],
    [
      'a legacy turn with an earlier route',
      { profile: 1 as const, routeMs: 5000 },
      5000,
      'route',
    ],
  ])('%s', (_name, over, ms, cause) => {
    expect(permissionDeadline({ ...base, ...over })).toEqual({
      deadline: ms === null ? null : NOW + ms,
      cause,
    });
  });
});

describe('remote permission prompts', () => {
  it('registers before delivery and settles with the client answer', async () => {
    const h = setup();
    const run = h.run('Bash', { command: 'make', env: { API_KEY: 'x' } });
    await flush();
    const card = h.last();
    expect(card).toMatchObject({
      workId: 'work',
      generation: 2,
      kind: 'permission',
      tool: 'Bash',
      always: true,
      deadline: null,
      cause: null,
    });
    expect(card.kind === 'permission' && card.argumentsJson).toContain('make');
    expect(card.kind === 'permission' && card.argumentsJson).not.toContain(
      '"x"',
    );
    const settled = await h.prompts.answer(
      card.requestId,
      { decision: 'allow' },
      by,
    );
    expect(settled).toEqual({
      ...card,
      outcome: {
        kind: 'permission',
        value: { decision: 'allow' },
        by: { mine: false, displayName: 'Laptop' },
        operationId: 'op-1',
        source: 'client',
      },
    });
    await expect(run).resolves.toMatchObject({ behavior: 'allow' });
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it('waits without a limit, and reports the wait', async () => {
    const h = setup();
    const run = h.run('Bash');
    await jest.advanceTimersByTimeAsync(48 * 3_600_000);
    expect(h.handler.isSessionWaitingOnPrompt(TAB)).toBe(true);
    await h.prompts.answer(h.last().requestId, { decision: 'allow' }, by);
    await expect(run).resolves.toMatchObject({ behavior: 'allow' });
    expect(h.handler.isSessionWaitingOnPrompt(TAB)).toBe(false);
  });

  it.each([
    [undefined, 'User denied permission', true],
    ['', 'No explanation given', false],
    ['use yarn', 'use yarn', false],
  ])('passes the denial reason %p', async (reason, text, interrupt) => {
    const h = setup();
    const run = h.run('Bash');
    await flush();
    await h.prompts.answer(
      h.last().requestId,
      { decision: 'deny', reason },
      by,
    );
    await expect(run).resolves.toMatchObject({
      behavior: 'deny',
      message: expect.stringContaining(text),
      interrupt,
    });
  });

  it('gives the second answer the card that won', async () => {
    const h = setup();
    const run = h.run('Bash');
    await flush();
    const { requestId } = h.last();
    const [first, second] = await Promise.all([
      h.prompts.answer(requestId, { decision: 'deny' }, by),
      h.prompts.answer(requestId, { decision: 'allow' }, by),
    ]);
    expect(second).toEqual(first);
    await expect(run).resolves.toMatchObject({ behavior: 'deny' });
    await expect(
      h.prompts.answer(id('other'), { decision: 'allow' }, by),
    ).rejects.toThrow('does not exist');
  });

  it('refuses an answer of the wrong kind and keeps the prompt', async () => {
    const h = setup();
    const run = h.run('ExitPlanMode', { plan: 'Do it' });
    await flush();
    const { requestId } = h.last();
    await expect(
      h.prompts.answer(requestId, { answers: {} }, by),
    ).rejects.toThrow('does not fit');
    await expect(
      h.prompts.answer(requestId, { decision: 'always' }, by),
    ).rejects.toThrow('does not fit');
    await h.prompts.answer(requestId, { decision: 'allow' }, by);
    await expect(run).resolves.toMatchObject({ behavior: 'allow' });
  });

  it('settles eligible siblings with Always, and excludes the others', async () => {
    const h = setup();
    const first = h.run('Bash');
    const sibling = h.run('Bash', {}, { agentID: 'agent-1' });
    void h.run('WebFetch');
    void h.run('ExitPlanMode', { plan: 'Do it' });
    void h.run('AskUserQuestion', QUESTIONS);
    void h.run(CRON);
    await flush();
    const [card] = h.open();
    await h.prompts.answer(card.requestId, { decision: 'always' }, by);
    await expect(first).resolves.toMatchObject({ behavior: 'allow' });
    await expect(sibling).resolves.toMatchObject({ behavior: 'allow' });
    const settled = h.cards.filter((item) => item.outcome);
    expect(settled).toHaveLength(1);
    expect(settled[0].outcome).toMatchObject({
      kind: 'permission',
      source: 'rule',
      operationId: 'op-1',
    });
    const always = h
      .open()
      .flatMap((item) => (item.kind === 'permission' ? [item] : []))
      .filter((item) => item.always)
      .map((item) => item.tool);
    expect(always).toEqual(['Bash', 'Bash', 'WebFetch']);
    const asked = h.open().length;
    await expect(h.run('Bash')).resolves.toMatchObject({ behavior: 'allow' });
    expect(h.open()).toHaveLength(asked);
  });

  it('moves an early rule to the session, for its next work only', async () => {
    const h = setup();
    const run = h.run('Bash');
    await flush();
    await h.prompts.answer(h.last().requestId, { decision: 'always' }, by);
    await run;
    h.state.session = SESSION;
    await h.prompts.cancel('done');

    const next = async (tab: string, workspace: string) => {
      h.handler.openRemotePrompts(
        admission({
          tabId: id(tab),
          sessionId: id(SESSION),
          ref: { ...admission().ref, workspaceId: id(workspace) },
        }),
        h.emit,
      );
      const asked = h.open().length;
      void h.run('Bash', {}, {}, h.callbackFor(tab));
      await flush();
      return h.open().length > asked ? 'prompt' : 'allow';
    };
    await expect(next('engine-tab-2', 'ws')).resolves.toBe('allow');
    await expect(next('engine-tab-3', 'other')).resolves.toBe('prompt');
  });

  it('refuses the call when a rule decision cannot be recorded', async () => {
    const h = setup();
    const first = h.run('Bash');
    const sibling = h.run('Bash');
    await flush();
    const [card] = h.open();
    h.failing.emit = true;
    await h.prompts.answer(card.requestId, { decision: 'always' }, by);
    await expect(first).resolves.toMatchObject({ behavior: 'allow' });
    await expect(sibling).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.logger.error).toHaveBeenCalled();
  });

  it('refuses a prompt that could not be registered', async () => {
    const h = setup();
    h.failing.emit = true;
    await expect(h.run('Bash')).resolves.toMatchObject({
      behavior: 'deny',
      interrupt: false,
    });
  });

  it('cancels on an interrupted call and on stop, and stays closed', async () => {
    const h = setup();
    const controller = new AbortController();
    const interrupted = h.run('Bash', {}, { signal: controller.signal });
    const stopped = h.run('Write');
    await flush();
    controller.abort();
    await expect(interrupted).resolves.toMatchObject({
      message: expect.stringContaining('interrupted'),
    });
    await h.prompts.cancel('The work was stopped');
    await expect(stopped).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.cards.slice(-2).map((card) => card.outcome?.kind)).toEqual([
      'cancelled',
      'cancelled',
    ]);
    const count = h.cards.length;
    await expect(h.run('Bash')).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.cards).toHaveLength(count);
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it('ends the prompts with the session', async () => {
    const h = setup();
    const run = h.run('Bash');
    await flush();
    h.handler.cleanupPendingPermissions(LOCAL);
    expect(h.handler.isSessionWaitingOnPrompt(TAB)).toBe(true);
    h.handler.cleanupPendingPermissions(TAB);
    await expect(run).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.handler.hasRemotePrompts(TAB)).toBe(false);
  });

  it('refuses the prompt above the limit of an unbound start', async () => {
    const h = setup();
    for (let i = 0; i < MAX_UNBOUND_PROMPTS; i++) void h.run('Bash');
    await flush();
    await expect(h.run('Bash')).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.cards.at(-1)?.outcome).toMatchObject({ kind: 'overflow' });
    h.state.session = SESSION;
    void h.run('Bash');
    await flush();
    expect(h.cards.at(-1)?.outcome).toBeNull();
  });

  it('expires a lane prompt after 600 s without blocking the turn', async () => {
    const h = setup();
    const run = h.run('Bash', {}, {}, h.callbackFor(TAB, 'lane-1'));
    await flush();
    expect(h.last()).toMatchObject({ cause: 'cli', deadline: NOW + 600_000 });
    expect(h.handler.isSessionWaitingOnPrompt(TAB)).toBe(false);
    await jest.advanceTimersByTimeAsync(600_000);
    await expect(run).resolves.toMatchObject({
      behavior: 'deny',
      message: expect.stringContaining('timed out'),
    });
  });

  it('refuses a late answer before the timer of the prompt fires', async () => {
    const h = setup();
    const run = h.run('Bash', {}, {}, h.callbackFor(TAB, 'lane-1'));
    await flush();
    // The clock passes the deadline, and the timer does not run.
    jest.setSystemTime(NOW + 600_001);
    const card = await h.prompts.answer(
      h.last().requestId,
      { decision: 'allow' },
      by,
    );
    expect(card.outcome).toMatchObject({ kind: 'expired', source: 'engine' });
    await expect(run).resolves.toMatchObject({ behavior: 'deny' });
  });

  it('does not settle an expired sibling with Always', async () => {
    const h = setup();
    const first = h.run('Bash');
    const sibling = h.run('Bash', {}, {}, h.callbackFor(TAB, 'lane-1'));
    await flush();
    const [card, late] = h.open();
    expect(late).toMatchObject({ always: true, deadline: NOW + 600_000 });
    jest.setSystemTime(NOW + 600_001);
    await h.prompts.answer(card.requestId, { decision: 'always' }, by);
    await expect(first).resolves.toMatchObject({ behavior: 'allow' });
    await jest.advanceTimersByTimeAsync(600_000);
    await expect(sibling).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.cards.at(-1)).toMatchObject({
      requestId: late.requestId,
      outcome: { kind: 'expired', source: 'engine' },
    });
  });

  it('keeps the legacy limits of a profile 1 turn', async () => {
    const h = setup({ profile: 1, wait: { questionMs: null, hookMs: HOLD } });
    void h.run('Bash');
    await flush();
    expect(h.last()).toMatchObject({ cause: 'legacy', deadline: NOW + 60_000 });
    const asked = h.run('AskUserQuestion', QUESTIONS);
    await flush();
    const card = h.last();
    expect(card).toMatchObject({
      answerable: false,
      deadline: NOW + 300_000,
    });
    await expect(
      h.prompts.answer(
        card.requestId,
        { answers: { 'Which color?': 'Blue' } },
        by,
      ),
    ).rejects.toThrow('does not fit');
    await jest.advanceTimersByTimeAsync(300_000);
    await expect(asked).resolves.toMatchObject({
      updatedInput: { answers: { 'Which color?': 'Red' } },
    });
  });
});

describe('remote questions', () => {
  it('returns the typed answer', async () => {
    const h = setup();
    const run = h.run('AskUserQuestion', QUESTIONS);
    await flush();
    await expect(
      h.prompts.answer(h.last().requestId, { answers: {} }, by),
    ).rejects.toThrow('does not fit');
    await h.prompts.answer(
      h.last().requestId,
      { answers: { 'Which color?': 'Green' } },
      by,
    );
    await expect(run).resolves.toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Which color?': 'Green' } },
    });
  });

  it('records the recommended answer before the turn goes on', async () => {
    const h = setup();
    const run = h.run('AskUserQuestion', QUESTIONS);
    await jest.advanceTimersByTimeAsync(300_000);
    expect(h.cards.at(-1)?.outcome).toMatchObject({
      kind: 'question',
      source: 'engine',
      answers: { 'Which color?': 'Red' },
    });
    await expect(run).resolves.toMatchObject({ behavior: 'allow' });
  });

  it('changes the wait of later questions only', async () => {
    const h = setup();
    void h.run('AskUserQuestion', QUESTIONS);
    await jest.advanceTimersByTimeAsync(1000);
    await h.prompts.setQuestionWait(null);
    void h.run('AskUserQuestion', QUESTIONS);
    await flush();
    await h.prompts.setQuestionWait(40 * 24 * 3_600_000);
    void h.run('AskUserQuestion', QUESTIONS);
    await flush();
    expect(h.open().map((card) => card.deadline)).toEqual([
      NOW + 300_000,
      null,
      NOW + 1000 + 40 * 24 * 3_600_000,
    ]);
    // A wait above the limit of a Node timer does not end at once.
    await jest.advanceTimersByTimeAsync(39 * 24 * 3_600_000);
    expect(h.cards.filter((card) => card.outcome)).toHaveLength(1);
    await expect(h.prompts.setQuestionWait(0)).rejects.toThrow('positive');
  });

  it('never enters the page questions, and leaves Pi and local chats alone', async () => {
    const h = setup();
    h.handler.holdPageQuestions(TAB);
    void h.run('AskUserQuestion', QUESTIONS);
    await flush();
    expect(h.open()).toHaveLength(1);

    const types = () => h.sendMessage.mock.calls.map((call) => call[1]);
    void h.handler.askPiQuestion(
      QUESTIONS,
      'pi-1',
      SessionId.from(LOCAL),
      new AbortController().signal,
      TabId.from(LOCAL),
    );
    void h.run('Bash', {}, {}, h.callbackFor(LOCAL));
    await flush();
    expect(types()).toEqual([
      MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST,
      MESSAGE_TYPES.PERMISSION_REQUEST,
    ]);
    expect(h.open()).toHaveLength(1);
  });

  it('asks for a child session through the work of its parent', async () => {
    const h = setup();
    h.policies.register(CHILD, {
      bashAllowlist: [],
      writableRoot: '/nonexistent',
      denyWindowMs: 0,
      ownerLabel: 'the parent tab',
      childLabel: 'child',
      parentRoutingId: TAB,
    });
    const child = h.callbackFor(CHILD);
    void h.run('AskUserQuestion', QUESTIONS, {}, child);
    void h.run('ExitPlanMode', { plan: 'Do it' }, {}, child);
    await flush();
    expect(h.open()).toEqual([
      expect.objectContaining({ kind: 'question', cause: 'question' }),
      expect.objectContaining({ tool: 'ExitPlanMode', cause: 'route' }),
    ]);
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  describe('bounded tool prompts of a child session', () => {
    const DENY_MS = 90_000;
    const childOf = (h: ReturnType<typeof setup>, parentRoutingId: string) => {
      h.policies.register(CHILD, {
        bashAllowlist: [],
        writableRoot: '/nonexistent',
        denyWindowMs: DENY_MS,
        ownerLabel: 'the parent tab',
        childLabel: 'child',
        parentRoutingId,
      });
      return h.callbackFor(CHILD);
    };
    const command = { command: 'rm -rf build' };
    let stop: AbortController;

    it('asks through the work of a remote parent', async () => {
      const h = setup();
      const result = h.run('Bash', command, {}, childOf(h, TAB));
      await flush();
      expect(h.open()).toEqual([
        expect.objectContaining({
          tool: 'Bash',
          cause: 'route',
          deadline: NOW + DENY_MS,
          always: false,
        }),
      ]);
      expect(h.sendMessage).not.toHaveBeenCalled();
      await h.prompts.answer(h.last().requestId, { decision: 'allow' }, by);
      expect(await result).toMatchObject({ behavior: 'allow' });
    });

    it('denies after the window when the remote parent does not answer', async () => {
      const h = setup();
      const result = h.run('Bash', command, {}, childOf(h, TAB));
      await jest.advanceTimersByTimeAsync(DENY_MS);
      expect(await result).toMatchObject({
        behavior: 'deny',
        interrupt: false,
        message: expect.stringContaining('Prompt outcome:'),
      });
      expect(h.sendMessage).not.toHaveBeenCalled();
    });

    it.each<[string, (h: ReturnType<typeof setup>) => Promise<unknown>]>([
      [
        'allowed',
        (h) => h.prompts.answer(h.last().requestId, { decision: 'allow' }, by),
      ],
      [
        'denied',
        (h) => h.prompts.answer(h.last().requestId, { decision: 'deny' }, by),
      ],
      ['timed-out', () => jest.advanceTimersByTimeAsync(DENY_MS)],
      ['aborted', async () => stop.abort()],
      ['aborted', (h) => h.prompts.cancel('The work ended')],
    ])('reports one %s prompt of the child', async (outcome, end) => {
      stop = new AbortController();
      const h = setup();
      const events: PermissionPromptLifecycleEvent[] = [];
      h.handler.onPromptLifecycle((event) => events.push(event));
      const { signal } = stop;
      const result = h.run('Bash', command, { signal }, childOf(h, TAB));
      await flush();
      const shared = {
        requestId: expect.any(String),
        routingHint: CHILD,
        toolName: 'Bash',
      };
      const requested = {
        ...shared,
        phase: 'requested',
        description: expect.any(String),
        routable: true,
        timeoutMs: DENY_MS,
      };
      expect(events).toEqual([requested]);
      await end(h);
      await result;
      await jest.advanceTimersByTimeAsync(DENY_MS);
      expect(events).toEqual([
        requested,
        { ...shared, phase: 'resolved', outcome },
      ]);
      expect(events[1].requestId).toBe(events[0].requestId);
    });

    it('asks in the local window when the parent is a local tab', async () => {
      const h = setup();
      void h.run('Bash', command, {}, childOf(h, LOCAL));
      await flush();
      expect(h.open()).toEqual([]);
      expect(h.sendMessage.mock.calls.map(([, type]) => type)).toContain(
        MESSAGE_TYPES.PERMISSION_REQUEST,
      );
    });
  });
});

describe('remote edits', () => {
  /** The real builder and handler, with the edit hook in front. */
  async function edits() {
    const h = setup();
    const { build } = builderFor(h.handler);
    const plans = createPlanFileBook().of(SESSION);
    const binding = {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Edit|Write|NotebookEdit',
            hooks: [
              (input: HookInput) =>
                decideRemoteEdit(h.state.level as Mode, input, plans),
            ],
          },
        ],
      },
      permissionReached: jest.fn(),
      spawn: jest.fn(),
    } as unknown as RemoteQueryBinding;
    const options = await build({
      config: withRemoteQuery({ tabId: TAB } as AISessionConfig, binding),
      level: () => h.state.level,
    });
    bindRemoteQuery(options, binding);
    const call = (over: Partial<FakeCall> = {}) =>
      fakeCli(
        options.hooks?.PreToolUse ?? [],
        options.canUseTool as CanUseTool,
        { tool: 'Edit', ...over },
      );
    const outcome = async (over: Partial<FakeCall> = {}) => {
      const asked = h.open().length;
      const run = call(over);
      await flush();
      if (h.open().length === asked) return (await run) ? 'runs' : 'denied';
      await h.prompts.answer(h.last().requestId, { decision: 'deny' }, by);
      expect(await run).toBe(0);
      return 'asks';
    };
    return { ...h, call, outcome };
  }

  it('asks under Ask, also for a pinned subagent and an allow rule', async () => {
    const h = await edits();
    await expect(h.outcome()).resolves.toBe('asks');
    await expect(
      h.outcome({ agentId: 'pinned', mode: 'acceptEdits' }),
    ).resolves.toBe('asks');
    await expect(h.outcome({ allowRule: true })).resolves.toBe('asks');
    await expect(h.outcome({ denyRule: true })).resolves.toBe('denied');
  });

  it('keeps the background and stored-rule exceptions of Ask', async () => {
    const h = await edits();
    h.background.isBackground = true;
    await expect(h.outcome({ agentId: 'background' })).resolves.toBe('runs');
    const run = h.call();
    await flush();
    await h.prompts.answer(h.last().requestId, { decision: 'always' }, by);
    await expect(run).resolves.toBe(1);
    await expect(h.outcome()).resolves.toBe('runs');
  });

  it('refuses under Plan until the plan is approved', async () => {
    const h = await edits();
    h.state.level = 'plan';
    h.background.isBackground = true;
    await expect(h.outcome({ mode: 'plan' })).resolves.toBe('denied');
    await expect(
      h.outcome({ mode: 'plan', agentId: 'background' }),
    ).resolves.toBe('denied');
    const plan = h.run('ExitPlanMode', { plan: 'Do it' });
    await flush();
    await h.prompts.answer(h.last().requestId, { decision: 'allow' }, by);
    await plan;
    await expect(h.outcome()).resolves.toBe('asks');
    h.state.level = 'ask';
    await expect(h.outcome()).resolves.toBe('asks');
    h.state.level = 'plan';
    await expect(h.outcome({ mode: 'plan' })).resolves.toBe('denied');
  });

  describe.each<[string, Partial<FakeCall>]>([
    [
      'a child pinned to acceptEdits',
      { agentId: 'pinned', mode: 'acceptEdits' },
    ],
    ['an explicit allow rule', { mode: 'plan', allowRule: true }],
  ])('Plan with %s', (_name, bypass) => {
    it('refuses before the approval and reaches the callback after it', async () => {
      const h = await edits();
      h.state.level = 'plan';
      await expect(h.outcome(bypass)).resolves.toBe('denied');
      const plan = h.run('ExitPlanMode', { plan: 'Do it' });
      await flush();
      await h.prompts.answer(h.last().requestId, { decision: 'allow' }, by);
      await plan;
      await expect(h.outcome(bypass)).resolves.toBe('asks');
      const run = h.call(bypass);
      await flush();
      await h.prompts.answer(h.last().requestId, { decision: 'allow' }, by);
      await expect(run).resolves.toBe(1);
    });

    it('refuses after a live change from Auto-edit', async () => {
      const h = await edits();
      h.state.level = 'auto-edit';
      h.handler.remoteLevelChanged(TAB);
      await expect(h.outcome(bypass)).resolves.toBe('runs');
      h.state.level = 'plan';
      h.handler.remoteLevelChanged(TAB);
      await expect(h.outcome(bypass)).resolves.toBe('denied');
    });
  });

  it.each([
    [
      'the level changed and came back without a tool call',
      async (h: Awaited<ReturnType<typeof edits>>) => {
        h.state.level = 'ask';
        h.handler.remoteLevelChanged(TAB);
        h.state.level = 'plan';
        h.handler.remoteLevelChanged(TAB);
      },
    ],
    [
      'the agent entered plan mode again',
      async (h: Awaited<ReturnType<typeof edits>>) => {
        await expect(h.run('EnterPlanMode', {})).resolves.toMatchObject({
          behavior: 'allow',
        });
      },
    ],
  ])('needs a new approval after %s', async (_name, replan) => {
    const h = await edits();
    h.state.level = 'plan';
    const approve = async () => {
      const plan = h.run('ExitPlanMode', { plan: 'Do it' });
      await flush();
      await h.prompts.answer(h.last().requestId, { decision: 'allow' }, by);
      await plan;
    };
    await approve();
    await expect(h.outcome()).resolves.toBe('asks');
    await replan(h);
    await expect(h.outcome({ mode: 'plan' })).resolves.toBe('denied');
    await approve();
    await expect(h.outcome()).resolves.toBe('asks');
  });

  describe('the plan file', () => {
    const ASKS = {
      hookSpecificOutput: expect.objectContaining({
        permissionDecision: 'ask',
      }),
    };
    const savedConfigDir = process.env['CLAUDE_CONFIG_DIR'];
    let configDir: string;
    let plans: string;
    beforeEach(() => {
      configDir = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-plans-')));
      plans = join(configDir, 'plans');
      mkdirSync(join(plans, 'nested'), { recursive: true });
      mkdirSync(join(configDir, 'project'));
      process.env['CLAUDE_CONFIG_DIR'] = configDir;
    });
    afterEach(() => {
      if (savedConfigDir === undefined) delete process.env['CLAUDE_CONFIG_DIR'];
      else process.env['CLAUDE_CONFIG_DIR'] = savedConfigDir;
      rmSync(configDir, { recursive: true, force: true });
    });

    /** The hook alone, as the CLI calls it under Plan. */
    function planHook(
      file_path: string,
      transcript_path?: string,
      book: PlanFileBook = createPlanFileBook(),
    ) {
      return decideRemoteEdit(
        'plan',
        planCall(file_path, transcript_path),
        book.of(SESSION),
      );
    }

    const planCall = (file_path: string, transcript_path?: string) =>
      ({
        hook_event_name: 'PreToolUse',
        session_id: SESSION,
        tool_name: 'Write',
        tool_use_id: 'plan-1',
        tool_input: { file_path },
        ...(transcript_path === undefined ? {} : { transcript_path }),
      }) as HookInput;

    /** The CLI wrote the admitted file as a new one. */
    async function created(book: PlanFileBook, file_path: string) {
      writeFileSync(file_path, 'plan');
      await book.settle({
        ...planCall(file_path),
        hook_event_name: 'PostToolUse',
        tool_response: { type: 'create', filePath: file_path },
      } as PostToolUseHookInput);
    }

    /** What the hook and the callback each decide before a plan is approved. */
    async function inPlan(tool: string, file_path: string) {
      const h = setup();
      h.state.level = 'plan';
      const hook = await decideRemoteEdit(
        'plan',
        {
          hook_event_name: 'PreToolUse',
          tool_name: tool,
          tool_input: { file_path },
        } as HookInput,
        createPlanFileBook().of(SESSION),
      );
      const result = await h.run(tool, { file_path });
      expect(h.cards).toEqual([]);
      return { hook, behavior: result?.behavior };
    }

    it.each(['Write', 'Edit'])(
      'leaves %s to the CLI, and the callback refuses it',
      async (tool) => {
        await expect(inPlan(tool, join(plans, 'calm-fox.md'))).resolves.toEqual(
          { hook: {}, behavior: 'deny' },
        );
      },
    );

    it('leaves the first plan to the CLI before the directory exists', async () => {
      rmSync(plans, { recursive: true });
      await expect(
        inPlan('Write', join(plans, 'calm-fox.md')),
      ).resolves.toEqual({ hook: {}, behavior: 'deny' });
    });

    it('keeps the record of a first plan when a link lies above the config dir', async () => {
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-home-')));
      try {
        const link = join(home, 'link');
        symlinkSync(configDir, link);
        process.env['CLAUDE_CONFIG_DIR'] = link;
        rmSync(plans, { recursive: true });
        const book = createPlanFileBook();
        const file = join(link, 'plans', 'calm-fox.md');
        await expect(planHook(file, undefined, book)).resolves.toEqual({});
        // The CLI created the directory and the file.
        mkdirSync(plans);
        await created(book, file);
        await expect(planHook(file, undefined, book)).resolves.toEqual({});
        await expect(planHook(file)).resolves.toEqual(ASKS);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });

    it('refuses a project file when the plans directory is a link', async () => {
      rmSync(plans, { recursive: true });
      symlinkSync(join(configDir, 'project'), plans, 'junction');
      await expect(
        inPlan('Write', join(configDir, 'project', 'README.md')),
      ).resolves.toMatchObject({ behavior: 'deny' });
    });

    it('refuses an existing plan file of another session', async () => {
      const other = join(plans, 'other-session.md');
      writeFileSync(other, 'their plan');
      await expect(inPlan('Write', other)).resolves.toEqual({
        hook: ASKS,
        behavior: 'deny',
      });
      await expect(inPlan('Edit', other)).resolves.toEqual({
        hook: ASKS,
        behavior: 'deny',
      });
    });

    it('leaves a new plan file to the CLI, then again for the same work item', async () => {
      const book = createPlanFileBook();
      const file = join(plans, 'calm-fox.md');
      await expect(planHook(file, undefined, book)).resolves.toEqual({});
      await created(book, file);
      await expect(planHook(file, undefined, book)).resolves.toEqual({});
      // Another work item has no record of it.
      await expect(
        planHook(file, undefined, createPlanFileBook()),
      ).resolves.toEqual(ASKS);
      await expect(planHook(file)).resolves.toEqual(ASKS);
    });

    it('keeps one record per spelling of the plans directory', async () => {
      const linked = join(configDir, 'linked');
      symlinkSync(plans, linked);
      const book = createPlanFileBook();
      const file = join(plans, 'calm-fox.md');
      await expect(
        planHook(join(linked, 'calm-fox.md'), undefined, book),
      ).resolves.toEqual({});
      await created(book, file);
      await expect(planHook(file, undefined, book)).resolves.toEqual({});
      await expect(
        planHook(join(linked, 'calm-fox.md'), undefined, book),
      ).resolves.toEqual({});
    });

    describe('with another config dir than the host', () => {
      let sessionDir: string;
      let sessionPlans: string;
      let transcript: string;
      beforeEach(() => {
        sessionDir = mkdtempSync(join(tmpdir(), 'ptah-session-plans-'));
        sessionPlans = join(sessionDir, 'plans');
        mkdirSync(sessionPlans);
        transcript = join(sessionDir, 'projects', '-work-app', 's-1.jsonl');
      });
      afterEach(() => {
        rmSync(sessionDir, { recursive: true, force: true });
      });

      it('takes the plans directory of the query, not the host one', async () => {
        await expect(
          planHook(join(sessionPlans, 'calm-fox.md'), transcript),
        ).resolves.toEqual({});
        await expect(
          planHook(join(plans, 'calm-fox.md'), transcript),
        ).resolves.toEqual(ASKS);
      });

      it.each([
        ['a relative path', () => join('projects', '-work-app', 's-1.jsonl')],
        [
          'a traversal',
          () => join(sessionDir, 'projects', '-work-app', '..', 's-1.jsonl'),
        ],
        ['a path of another shape', () => join(sessionDir, 's-1.jsonl')],
        [
          'another extension',
          () => join(sessionDir, 'projects', '-work-app', 's-1.txt'),
        ],
      ])('falls back to the host dir for %s', async (_name, path) => {
        await expect(
          planHook(join(plans, 'calm-fox.md'), path()),
        ).resolves.toEqual({});
        await expect(
          planHook(join(sessionPlans, 'calm-fox.md'), path()),
        ).resolves.toEqual(ASKS);
      });
    });

    it('refuses a plan file that the CLI does not allow', async () => {
      const h = await edits();
      h.state.level = 'plan';
      await expect(
        h.outcome({
          mode: 'plan',
          input: { file_path: join(plans, 'other-session.md') },
          planFile: join(plans, 'calm-fox.md'),
        }),
      ).resolves.toBe('denied');
    });

    /** The callback asks the user and returns the answer. */
    async function expectAsks(h: ReturnType<typeof setup>) {
      const asked = h.open().length;
      const run = h.run('Write', { file_path: join(plans, 'calm-fox.md') });
      await flush();
      expect(h.open()).toHaveLength(asked + 1);
      await h.prompts.answer(h.last().requestId, { decision: 'deny' }, by);
      await expect(run).resolves.toMatchObject({ behavior: 'deny' });
    }

    it('asks in the callback after the approval, as under Ask', async () => {
      const h = setup();
      h.state.level = 'plan';
      const file_path = join(plans, 'calm-fox.md');
      await expect(h.run('Write', { file_path })).resolves.toMatchObject({
        behavior: 'deny',
      });
      expect(h.cards).toEqual([]);
      const plan = h.run('ExitPlanMode', { plan: 'Do it' });
      await flush();
      await h.prompts.answer(h.last().requestId, { decision: 'allow' }, by);
      await plan;
      await expectAsks(h);
    });

    it('allows nothing late when Plan changes to Ask', async () => {
      const h = setup();
      h.state.level = 'plan';
      const file_path = join(plans, 'calm-fox.md');
      const running = h.run('Write', { file_path });
      // The callback has read Plan by now.
      await flush();
      h.state.level = 'ask';
      h.handler.remoteLevelChanged(TAB);
      await expect(running).resolves.toMatchObject({ behavior: 'deny' });
      await expectAsks(h);
    });

    it.each<[string, string, () => string]>([
      ['a .md file outside', 'Write', () => join(configDir, 'project', 'x.md')],
      ['a traversal', 'Write', () => `${plans}/../x.md`],
      ['a traversal back inside', 'Write', () => `${plans}/nested/../x.md`],
      ['a nested file', 'Write', () => join(plans, 'nested', 'x.md')],
      ['another extension', 'Write', () => join(plans, 'x.ts')],
      [
        'a relative path',
        'Write',
        () => relative(process.cwd(), join(plans, 'x.md')),
      ],
      ['a notebook edit', 'NotebookEdit', () => join(plans, 'x.md')],
      [
        'a linked file',
        'Edit',
        () => {
          const link = join(plans, 'link.md');
          symlinkSync(join(configDir, 'project', 'x.md'), link);
          return link;
        },
      ],
      [
        'a linked directory',
        'Write',
        () => {
          const link = join(plans, 'link');
          symlinkSync(join(configDir, 'project'), link, 'junction');
          return join(link, 'x.md');
        },
      ],
    ])('forces and refuses %s', async (_name, tool, file) => {
      await expect(inPlan(tool, file())).resolves.toEqual({
        hook: ASKS,
        behavior: 'deny',
      });
    });

    it('still forces the callback under Ask', async () => {
      const h = await edits();
      const planFile = join(plans, 'calm-fox.md');
      await expect(
        h.outcome({ input: { file_path: planFile }, planFile }),
      ).resolves.toBe('asks');
    });

    it('lets a plan be written, approved and then carried out', async () => {
      const h = await edits();
      h.state.level = 'plan';
      const planFile = join(plans, 'calm-fox.md');
      const write = { tool: 'Write', mode: 'plan', planFile } as const;
      await expect(
        h.outcome({ ...write, input: { file_path: planFile } }),
      ).resolves.toBe('runs');
      await expect(
        h.outcome({ ...write, input: { file_path: '/project/x.ts' } }),
      ).resolves.toBe('denied');
      const plan = h.run('ExitPlanMode', { plan: 'Do it' });
      await flush();
      await h.prompts.answer(h.last().requestId, { decision: 'allow' }, by);
      await plan;
      await expect(
        h.outcome({ ...write, input: { file_path: '/project/x.ts' } }),
      ).resolves.toBe('asks');
    });
  });

  it('runs under Full Auto and Auto-edit, with a prompt for cron', async () => {
    const h = await edits();
    h.state.level = 'yolo';
    await expect(h.outcome()).resolves.toBe('runs');
    await expect(h.outcome({ tool: 'Bash' })).resolves.toBe('runs');
    await expect(h.outcome({ tool: CRON })).resolves.toBe('asks');
    h.state.level = 'auto-edit';
    await expect(h.outcome({ mode: 'acceptEdits' })).resolves.toBe('runs');
    await expect(h.outcome({ tool: 'Bash' })).resolves.toBe('asks');
  });

  it('keeps an open card when the mode changes', async () => {
    const h = await edits();
    const run = h.call();
    await flush();
    h.state.level = 'yolo';
    await expect(h.outcome()).resolves.toBe('runs');
    expect(h.cards.filter((card) => card.outcome)).toHaveLength(0);
    await h.prompts.answer(h.last().requestId, { decision: 'deny' }, by);
    await expect(run).resolves.toBe(0);
  });

  it('refuses to build a remote query without open prompts', async () => {
    const h = setup();
    const { build } = builderFor(h.handler);
    await expect(
      build({
        config: withRemoteQuery(
          { tabId: LOCAL } as AISessionConfig,
          {} as RemoteQueryBinding,
        ),
      }),
    ).rejects.toThrow('needs open prompts');
  });
});

describe('builder approval hooks', () => {
  const onFailureWarnings = (logger: ReturnType<typeof createMockLogger>) =>
    logger.warn.mock.calls.filter(([text]) =>
      String(text).includes('onFailure'),
    );
  const versions: [string, string | undefined, string | undefined, boolean][] =
    [
      ['the bundled version', undefined, undefined, true],
      ['a verified external version', '/opt/claude', '2.1.355', true],
      ['an unverified external version', '/opt/claude', '2.1.340', false],
      ['an unknown version', '/opt/claude', undefined, false],
      ['another executable', '/opt/other', '2.1.355', false],
    ];

  it.each(versions)(
    'remote: %s',
    async (_name, executable, version, blocks) => {
      const h = setup();
      const { build, logger } = builderFor(h.handler, version);
      const options = await build({
        executable,
        config: withRemoteQuery(
          { tabId: TAB } as AISessionConfig,
          {} as RemoteQueryBinding,
        ),
      });
      const cron = options.hooks?.PreToolUse?.find((item) =>
        item.matcher?.includes('cron'),
      );
      expect(cron?.timeout).toBe(3600);
      expect(cron?.onFailure).toBe(blocks ? 'block' : undefined);
      const others = (options.hooks?.PreToolUse ?? []).filter(
        (item) => item !== cron,
      );
      expect(others.some((item) => 'onFailure' in item)).toBe(false);
      expect(onFailureWarnings(logger)).toHaveLength(blocks ? 0 : 1);
    },
  );

  it.each(versions)(
    'local, unchanged: %s',
    async (_name, executable, version) => {
      const h = setup();
      const { build, logger } = builderFor(h.handler, version);
      const options = await build({ executable });
      const matchers = options.hooks?.PreToolUse ?? [];
      const cron = matchers.find((item) => item.matcher?.includes('cron'));
      expect(Object.keys(cron ?? {}).sort()).toEqual([
        'hooks',
        'matcher',
        'timeout',
      ]);
      expect(matchers.some((item) => 'onFailure' in item)).toBe(false);
      expect(onFailureWarnings(logger)).toHaveLength(0);
    },
  );
});

function builderFor(handler: SdkPermissionHandler, version?: string) {
  const none = { createHooks: jest.fn().mockReturnValue({}) };
  const logger = createMockLogger();
  const args: unknown[] = [
    logger,
    handler,
    none,
    { getConfig: () => ({ enabled: true, contextTokenThreshold: null }) },
    none,
    none,
    fakeProviderEnvResolver({} as AuthEnv),
    {
      resolveModelId: (model: string) => model,
      hasCachedModels: jest.fn(),
      getSupportedModels: jest.fn(),
    },
    {
      buildBlock: async () => '',
      buildSessionStartBlock: async () => '',
      buildCorpusBlock: async () => '',
    },
    ...Array.from({ length: 10 }, () => none),
  ];
  args[23] = 'electron';
  args[24] = { issue: () => 'test-token', revokeSubject: jest.fn() };
  // runtimeState sits before delegateFirst, callerCapProvider and botRunAttendance.
  args[SdkQueryOptionsBuilder.length - 4] = {
    getCliJsPath: () => '/opt/claude',
    getCliVersion: () => version,
  };
  args[SdkQueryOptionsBuilder.length - 1] = undefined;
  const Builder = SdkQueryOptionsBuilder as unknown as new (
    ...values: unknown[]
  ) => SdkQueryOptionsBuilder;
  const builder = new Builder(...args);
  const build = async (
    input: {
      config?: AISessionConfig;
      executable?: string;
      level?: () => PermissionLevel;
    } = {},
  ): Promise<Options> => {
    const { options } = await builder.build({
      userMessageStream: (async function* () {
        // No message is needed to build the options.
      })(),
      abortController: new AbortController(),
      sessionConfig: {
        tabId: LOCAL,
        ...input.config,
        model: 'claude-sonnet-4',
        projectPath: '/nonexistent/remote-prompts',
      } as AISessionConfig,
      sessionId: LOCAL,
      permissionLevelResolver: input.level,
      pathToClaudeCodeExecutable: input.executable,
    });
    return options as Options;
  };
  return { build, logger };
}
