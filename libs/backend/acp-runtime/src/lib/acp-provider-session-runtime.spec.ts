import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { copilotAcpProfile } from './profiles/copilot-acp-profile';
import { kimiAcpProfile } from './profiles/kimi-acp-profile';
/**
 * createAcpProviderSessionRuntime — the chat `ProviderSessionRuntime` against
 * the scripted fake ACP agent: open (new, resume, load with replay, a failed
 * attach), capabilities and models from the advertisement, prompt content
 * (text, image, file), the runtime-level image guard, instructions delivery
 * (`session/new` `_meta` vs prompt prefix, never on restore), MCP mapping,
 * process exit, and close.
 */
import type {
  ProviderApprovalSink,
  ProviderMcpAttachment,
  ProviderSession,
  ProviderSessionEvent,
  AcpProviderSessionOpenRequest,
} from '@ptah-extension/provider-session-contracts';
import type { IProcessSpawner } from '@ptah-extension/platform-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
  type FakeAcpAgent,
  type FakeAcpAgentOptions,
  type FakeAcpMessage,
  type FakeAcpTransport,
} from './__fixtures__/fake-acp-agent';
import {
  AcpProviderSessionError,
  createAcpProviderSessionRuntime,
  type AcpProviderSessionRuntimeDeps,
} from './acp-provider-session-runtime';
import * as eventHub from './acp-event-hub';
import { acpInstructionsPrefix } from './acp-session-runtime';
import type { AcpVendorProfile } from './acp-vendor-profile';
import {
  ANTIGRAVITY_ACP_PTAH_MCP_NAME,
  ANTIGRAVITY_PLAN_EXIT_TITLE,
  antigravityAcpProfile,
} from './profiles/antigravity-acp-profile';

const SESSION_ID = 'agy-sess-1';
const INSTRUCTIONS = 'You are Ptah. Answer briefly.';

/** agy 1.5.13's advertisement (`antigravity-p2-handshake.ndjson`). */
const AGY_CAPABILITIES = {
  loadSession: true,
  promptCapabilities: { image: true, audio: false, embeddedContext: true },
  sessionCapabilities: { resume: {}, load: {} },
  _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
};

const AGY_SESSION_REPLY = {
  sessionId: SESSION_ID,
  models: {
    availableModels: [
      { modelId: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
      { modelId: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
    ],
    currentModelId: 'gemini-4-hydrogen-high',
  },
  modes: {
    currentModeId: 'default',
    availableModes: [
      { id: 'default', name: 'Default' },
      { id: 'accept-edits', name: 'Accept edits' },
      { id: 'auto', name: 'Auto' },
      { id: 'plan', name: 'Plan' },
    ],
  },
  configOptions: [
    {
      id: 'model',
      category: 'model',
      type: 'select',
      currentValue: 'gemini-4-hydrogen',
      options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }],
    },
    {
      id: 'thought_level',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: [
        { value: 'low' },
        { value: 'medium' },
        { value: 'high' },
        { value: 'xhigh' },
      ],
    },
  ],
};

/** A vendor-neutral profile with no system-prompt hook. */
const plainProfile: AcpVendorProfile = {
  vendor: 'grok',
  displayName: 'Plain Agent',
  signInHint: 'run `plain login`',
  cancelBehavior: 'await-reply',
  buildSpawn: () => ({ args: ['agent', 'stdio'] }),
  buildMcpServers: () => [],
};

const approvals: ProviderApprovalSink = {
  request: jest.fn(async () => 'decline' as const),
};

const live: FakeAcpAgent[] = [];

interface Harness {
  readonly agent: FakeAcpAgent;
  readonly transport: FakeAcpTransport;
  open(
    overrides?: Partial<AcpProviderSessionOpenRequest>,
    signal?: AbortSignal,
  ): Promise<ProviderSession>;
}

function harness(
  agentOptions: FakeAcpAgentOptions = {},
  script?: (agent: FakeAcpAgent) => void,
  profiles: readonly AcpVendorProfile[] = [antigravityAcpProfile, plainProfile],
  onPromptError?: AcpProviderSessionRuntimeDeps['onPromptError'],
): Harness {
  const agent = createFakeAcpAgent({
    sessionId: SESSION_ID,
    agentCapabilities: AGY_CAPABILITIES,
    // agy advertises its modes on every session reply; a Manual chat needs `plan`.
    modes: AGY_SESSION_REPLY.modes,
    ...agentOptions,
  });
  live.push(agent);
  agent.handle('session/set_mode', () => ({ result: {} }));
  script?.(agent);
  const transport = createFakeAcpTransport(agent);
  const runtime = createAcpProviderSessionRuntime({
    spawner: {} as IProcessSpawner,
    logger: createMockLogger(),
    profiles,
    transportFactory: () => transport,
    ...(onPromptError && { onPromptError }),
  });
  return {
    agent,
    transport,
    open: (overrides = {}, signal) =>
      runtime.open(
        {
          profile: 'antigravity',
          binaryPath: 'agy',
          policy: { permission: 'ask', cwd: process.cwd() },
          mcp: [],
          approvals,
          baseEnv: { PATH: '/bin' },
          consumer: 'chat',
          runId: 'chat-1',
          ...overrides,
        },
        signal,
      ),
  };
}

const sent = (agent: FakeAcpAgent, method: string): FakeAcpMessage[] =>
  agent.received.filter((message) => message.method === method);

const params = (message: FakeAcpMessage | undefined): Record<string, unknown> =>
  (message?.params ?? {}) as Record<string, unknown>;

/** Collect one subscription's events until its terminal. */
async function untilTerminal(
  session: ProviderSession,
  run: () => Promise<unknown>,
): Promise<ProviderSessionEvent[]> {
  const abort = new AbortController();
  const events: ProviderSessionEvent[] = [];
  const iterator = session.events(abort.signal)[Symbol.asyncIterator]();
  await run();
  for (;;) {
    const next = await iterator.next();
    if (next.done) break;
    events.push(next.value);
    if (next.value.type === 'terminal') break;
  }
  abort.abort();
  return events;
}

/** Wait for a matching `session/prompt` request and answer it via the default handler. */
const promptsOf = (agent: FakeAcpAgent): unknown[][] =>
  sent(agent, 'session/prompt').map(
    (message) => params(message)['prompt'] as unknown[],
  );

afterEach(async () => {
  await Promise.all(live.splice(0).map((agent) => agent.close()));
});

describe('createAcpProviderSessionRuntime: open', () => {
  it('opens a new session with the advertised capabilities and models', async () => {
    const { agent, open } = harness({}, (fake) => {
      fake.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
    });
    const session = await open();

    expect(session.nativeSessionId).toBe(SESSION_ID);
    expect(session.restoredContext).toBe(false);
    expect(session.replay).toEqual([]);
    expect(session.processGeneration).toBe(1);
    expect(session.capabilities()).toEqual({
      steer: false,
      interrupt: true,
      setModel: true,
      setMode: true,
      images: true,
      resume: true,
      load: true,
      modes: ['default', 'accept-edits', 'auto', 'plan'],
    });
    await expect(session.listModels()).resolves.toEqual([
      { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
      {
        id: 'gemini-4-hydrogen-high',
        name: 'Gemini 4 Hydrogen (High)',
        isDefault: true,
      },
    ]);
    // The chat's `ask` (Manual) maps to agy's read-only `plan` mode: agy's
    // `default` self-approves workspace edits (live test 2026-11-21). No
    // approve-everything flag.
    expect(
      sent(agent, 'session/set_mode').map((m) => params(m)['modeId']),
    ).toEqual(['plan']);
    await session.close();
  });

  it('never spawns a chat with an approve-everything flag, even in yolo', async () => {
    const agent = createFakeAcpAgent({ sessionId: SESSION_ID });
    live.push(agent);
    const transport = createFakeAcpTransport(agent);
    let args: readonly string[] = [];
    const runtime = createAcpProviderSessionRuntime({
      spawner: {} as IProcessSpawner,
      logger: createMockLogger(),
      profiles: [antigravityAcpProfile],
      transportFactory: (spawn) => {
        args = spawn.args;
        return transport;
      },
    });
    const session = await runtime.open({
      profile: 'antigravity',
      binaryPath: 'agy',
      policy: { permission: 'yolo', cwd: process.cwd() },
      mcp: [],
      approvals,
      baseEnv: {},
      consumer: 'chat',
      runId: 'chat-yolo',
    });
    expect(args).not.toContain('--dangerously-skip-permissions');
    await session.close();
  });

  it('reports images false when the agent did not advertise image input', async () => {
    const { open } = harness({
      agentCapabilities: {
        loadSession: false,
        promptCapabilities: { image: false },
      },
    });
    const session = await open({ profile: 'grok' });
    expect(session.capabilities()).toMatchObject({
      images: false,
      resume: false,
      load: false,
      steer: false,
    });
    await session.close();
  });

  it('resumes by native id: restored context, no replay', async () => {
    const { agent, open } = harness();
    const session = await open({
      attach: {
        nativeSessionId: 'old-1',
        method: 'resume',
        onFailure: 'error',
      },
    });
    expect(session.nativeSessionId).toBe('old-1');
    expect(session.restoredContext).toBe(true);
    expect(session.replay).toEqual([]);
    expect(sent(agent, 'session/resume')).toHaveLength(1);
    expect(sent(agent, 'session/new')).toHaveLength(0);
    await session.close();
  });

  it('loads by native id and keeps the replayed history, flagged replayed', async () => {
    const { agent, open } = harness({
      replay: [
        {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: 'earlier question' },
        },
        {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'earlier answer' },
        },
      ],
    });
    const session = await open({
      attach: { nativeSessionId: 'old-2', method: 'load', onFailure: 'error' },
    });
    expect(session.restoredContext).toBe(true);
    expect(sent(agent, 'session/load')).toHaveLength(1);
    expect(session.replay.map((event) => event.type)).toEqual([
      'userText',
      'textDelta',
    ]);
    expect(session.replay.every((event) => event.replayed === true)).toBe(true);
    await session.close();
  });

  it('rejects with resume-failed when the attach fails and onFailure is error', async () => {
    const { transport, open } = harness({}, (fake) => {
      fake.handle('session/resume', () => ({
        error: { code: -32002, message: 'unknown session' },
      }));
    });
    const opening = open({
      attach: {
        nativeSessionId: 'gone-1',
        method: 'resume',
        onFailure: 'error',
      },
    });
    await expect(opening).rejects.toBeInstanceOf(AcpProviderSessionError);
    await expect(opening).rejects.toMatchObject({ code: 'resume-failed' });
    await transport.exited;
  });

  it('starts a new session when the attach fails and onFailure is new-session', async () => {
    const { agent, open } = harness({}, (fake) => {
      fake.handle('session/resume', () => ({
        error: { code: -32002, message: 'unknown session' },
      }));
    });
    const session = await open({
      instructions: INSTRUCTIONS,
      attach: {
        nativeSessionId: 'gone-2',
        method: 'resume',
        onFailure: 'new-session',
      },
    });
    expect(session.nativeSessionId).toBe(SESSION_ID);
    expect(session.restoredContext).toBe(false);
    // A new session is owed its instructions even though an attach was asked.
    expect(params(sent(agent, 'session/new')[0])['_meta']).toEqual({
      antigravity: { systemPrompt: { append: INSTRUCTIONS } },
    });
    await session.close();
  });

  it('rejects with the setup error code (auth-required) and stops the agent', async () => {
    const { transport, open } = harness({}, (fake) => {
      fake.handle('session/new', () => ({
        error: { code: -32000, message: 'Authentication required' },
      }));
    });
    await expect(open()).rejects.toMatchObject({ code: 'auth-required' });
    await transport.exited;
  });

  it('rejects for a profile that is not registered', async () => {
    const { open } = harness({}, undefined, [plainProfile]);
    await expect(open({ profile: 'opencode' })).rejects.toMatchObject({
      code: 'protocol-unsupported',
    });
  });

  it('rejects with cancelled when the open signal aborts during setup', async () => {
    const abort = new AbortController();
    const { open } = harness({}, (fake) => {
      fake.handle('session/new', () => {
        abort.abort();
        return { hold: true };
      });
    });
    await expect(open({}, abort.signal)).rejects.toMatchObject({
      code: 'cancelled',
    });
  });
});

describe('createAcpProviderSessionRuntime: prompt content', () => {
  it('keeps the latest idle context for subsequent chat subscriptions', async () => {
    const { agent, open } = harness();
    const session = await open();
    try {
      await untilTerminal(session, () => session.prompt({ text: 'First' }));
      const watcher = new AbortController();
      const events = session.events(watcher.signal)[Symbol.asyncIterator]();
      await agent.sessionUpdate(SESSION_ID, {
        sessionUpdate: 'usage_update',
        used: 100,
        size: 1000,
        cost: { amount: 0.01, currency: 'USD' },
        _meta: { usage: { model: 'billed-model', costUsd: 0.01 } },
      });
      await events.next();
      await agent.sessionUpdate(SESSION_ID, {
        sessionUpdate: 'usage_update',
        used: 150,
        size: 1000,
        _meta: { usage: { cacheReadTokens: 5, costUsd: 'malformed' } },
      });
      await events.next();
      watcher.abort();

      const nextTurn = await untilTerminal(session, () =>
        session.prompt({ text: 'Second' }),
      );
      expect(nextTurn[0]).toMatchObject({
        type: 'sessionUsage',
        usage: {
          contextTokens: 150,
          contextWindow: 1000,
          model: 'billed-model',
          costUsd: 0.01,
          cacheReadTokens: 5,
          cost: { amount: 0.01, currency: 'USD' },
        },
      });
      expect(nextTurn[0]).not.toHaveProperty('turnId');
      expect(nextTurn.at(-1)).not.toHaveProperty('usage');
    } finally {
      await session.close();
    }
  });

  it('sends text, image and file blocks; a Windows path becomes a file URI', async () => {
    const { agent, open } = harness();
    const session = await open();
    const events = await untilTerminal(session, async () => {
      const receipt = await session.prompt({
        text: 'Describe these',
        images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
        files: [
          { path: 'C:\\Users\\dev\\project\\notes 1.md', name: 'notes 1.md' },
        ],
      });
      expect(receipt.turnId).toBeTruthy();
    });
    expect(promptsOf(agent)[0]).toEqual([
      { type: 'text', text: 'Describe these' },
      { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
      {
        type: 'resource_link',
        uri: 'file:///C:/Users/dev/project/notes%201.md',
        name: 'notes 1.md',
      },
    ]);
    const terminal = events.at(-1);
    expect(terminal).toMatchObject({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    // Every event of the turn carries the receipt's turn id.
    expect(new Set(events.map((event) => event.turnId)).size).toBe(1);
    await session.close();
  });

  it('maps a POSIX path to a file URI', async () => {
    const { agent, open } = harness();
    const session = await open();
    await untilTerminal(session, () =>
      session.prompt({
        text: '',
        files: [{ path: '/home/dev/a.ts', name: 'a.ts' }],
      }),
    );
    expect(promptsOf(agent)[0]).toEqual([
      { type: 'resource_link', uri: 'file:///home/dev/a.ts', name: 'a.ts' },
    ]);
    await session.close();
  });

  it('refuses an image when the agent did not advertise image input, sending nothing', async () => {
    const { agent, open } = harness({
      agentCapabilities: { promptCapabilities: { image: false } },
    });
    const session = await open({ profile: 'grok' });
    await expect(
      session.prompt({
        text: 'look',
        images: [{ mimeType: 'image/png', data: 'AAAA' }],
      }),
    ).rejects.toMatchObject({ code: 'turn-failed' });
    expect(sent(agent, 'session/prompt')).toHaveLength(0);
    expect(session.isTurnRunning()).toBe(false);
    await session.close();
  });

  it('rejects an overlapping prompt while a turn runs', async () => {
    const { open } = harness({}, (fake) => {
      fake.handle('session/prompt', () => ({ hold: true }));
    });
    const session = await open();
    const { turnId } = await session.prompt({ text: 'first' });
    await expect(session.prompt({ text: 'second' })).rejects.toThrow(
      'still running a turn',
    );
    await expect(session.interrupt(turnId)).resolves.toBe(true);
    await session.close();
  });

  // Bug 5 (live test 2026-11-21): after a restart the chat's run id is the
  // same and the prompt counter restarts, so the loaded process named its
  // first turn like the first turn of the earlier process. The renderer then
  // merged the reply into the old message and showed nothing new.
  it('never reuses the turn id of an earlier process of the same chat run', async () => {
    const first = harness();
    const before = await first.open();
    const { turnId: earlier } = await before.prompt({ text: 'first process' });
    await before.close();
    const second = harness({
      replay: [
        {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: 'first process' },
        },
        {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'answer' },
        },
      ],
    });
    const after = await second.open({
      attach: {
        nativeSessionId: SESSION_ID,
        method: 'load',
        onFailure: 'error',
      },
    });
    const { turnId: later } = await after.prompt({ text: 'after restart' });
    expect(later).not.toBe(earlier);
    expect(after.replay.some((event) => event.turnId === later)).toBe(false);
    await after.close();
  });

  it('repeats the turn usage on its terminal', async () => {
    const { open } = harness({}, (fake) => {
      fake.handle('session/prompt', () => ({
        result: {
          stopReason: 'end_turn',
          usage: { inputTokens: 12, outputTokens: 3 },
        },
      }));
    });
    const session = await open({ model: 'gemini-4-hydrogen-low' });
    const events = await untilTerminal(session, () =>
      session.prompt({ text: 'hi' }),
    );
    expect(events.at(-1)).toMatchObject({
      type: 'terminal',
      usage: {
        inputTokens: 12,
        outputTokens: 3,
        model: 'gemini-4-hydrogen-low',
      },
    });
    await session.close();
  });

  it('bills a Kimi chat turn from its native wire log written after the reply', async () => {
    // The live Kimi shape (kimi 2.8, wire protocol 1.5): the reply has no
    // usage, the session directory appears with the first prompt, the wire
    // records land shortly after `session/prompt` answers, and the
    // workspace directory hash is over Kimi's own spelling of the cwd.
    const home = mkdtempSync(join(tmpdir(), 'ptah-kimi-chat-'));
    const cwd = join(home, 'worktree');
    const sessionId = 'session_22304f4f-5533-4a17-84ed-a9e9cd940a09';
    const model = 'kimi-code/kimi-for-coding';
    const wire = join(
      home,
      'sessions',
      'wd_worktree_0123456789ab',
      sessionId,
      'agents',
      'main',
      'wire.jsonl',
    );
    const records = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1000 },
      {
        type: 'turn.prompt',
        agentId: 'main',
        promptId: 'msg_1',
        turnId: 0,
        time: 1001,
      },
      {
        type: 'usage.record',
        agentId: 'main',
        model,
        usageScope: 'turn',
        time: 1002,
        usage: {
          inputOther: 1464,
          output: 34,
          inputCacheRead: 32512,
          inputCacheCreation: 0,
        },
      },
      {
        type: 'turn.ended',
        agentId: 'main',
        turnId: 0,
        reason: 'completed',
        time: 1003,
      },
      {
        type: 'prompt.completed',
        agentId: 'main',
        promptId: 'msg_1',
        reason: 'completed',
        finishedAt: '2026-12-05T18:25:42.773Z',
        time: 1004,
      },
    ];
    let flushed: Promise<void> | undefined;
    try {
      mkdirSync(join(home, 'sessions'), { recursive: true });
      const { open } = harness(
        { sessionId },
        (fake) => {
          fake.handle('session/prompt', () => {
            flushed = new Promise<void>((resolve) => {
              setTimeout(() => {
                mkdirSync(dirname(wire), { recursive: true });
                writeFileSync(
                  wire,
                  records.map((row) => JSON.stringify(row)).join('\n') + '\n',
                );
                resolve();
              }, 150);
            });
            return { result: { stopReason: 'end_turn' } };
          });
        },
        [kimiAcpProfile],
      );
      const session = await open({
        profile: 'kimi',
        binaryPath: 'kimi',
        policy: { permission: 'ask', cwd },
        baseEnv: { PATH: '/bin', KIMI_CODE_HOME: home },
      });
      const events = await untilTerminal(session, () =>
        session.prompt({ text: 'Reply with OK' }),
      );
      await flushed;
      const usage = {
        model,
        inputTokens: 1464,
        cacheReadTokens: 32512,
        cacheWriteTokens: 0,
        outputTokens: 34,
      };
      expect(events.filter((event) => event.type === 'usage')).toEqual([
        expect.objectContaining({ usage }),
      ]);
      expect(events.at(-1)).toMatchObject({
        type: 'terminal',
        status: 'completed',
        usage,
      });
      await session.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('createAcpProviderSessionRuntime: instructions', () => {
  it('delivers instructions through session/new _meta when agy advertises the hook', async () => {
    const { agent, open } = harness();
    const session = await open({ instructions: INSTRUCTIONS });
    expect(params(sent(agent, 'session/new')[0])['_meta']).toEqual({
      antigravity: { systemPrompt: { append: INSTRUCTIONS } },
    });
    await untilTerminal(session, () => session.prompt({ text: 'hello' }));
    expect(promptsOf(agent)[0]).toEqual([{ type: 'text', text: 'hello' }]);
    await session.close();
  });

  it('prefixes the first prompt only when the agent has no hook', async () => {
    const { agent, open } = harness({
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {} },
      },
    });
    const session = await open({ instructions: INSTRUCTIONS });
    expect(params(sent(agent, 'session/new')[0])['_meta']).toBeUndefined();
    await untilTerminal(session, () => session.prompt({ text: 'one' }));
    await untilTerminal(session, () => session.prompt({ text: 'two' }));
    expect(promptsOf(agent)).toEqual([
      [
        { type: 'text', text: acpInstructionsPrefix(INSTRUCTIONS) },
        { type: 'text', text: 'one' },
      ],
      [{ type: 'text', text: 'two' }],
    ]);
    await session.close();
  });

  it('prefixes for a profile without instructionsMeta even when agy-style meta is advertised', async () => {
    const { agent, open } = harness();
    const session = await open({ profile: 'grok', instructions: INSTRUCTIONS });
    expect(params(sent(agent, 'session/new')[0])['_meta']).toBeUndefined();
    await untilTerminal(session, () => session.prompt({ text: 'one' }));
    expect(promptsOf(agent)[0]?.[0]).toEqual({
      type: 'text',
      text: acpInstructionsPrefix(INSTRUCTIONS),
    });
    await session.close();
  });

  it.each(['resume', 'load'] as const)(
    'never re-sends instructions to a session restored by %s',
    async (method) => {
      const { agent, open } = harness({
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {} },
        },
      });
      const session = await open({
        instructions: INSTRUCTIONS,
        attach: { nativeSessionId: 'old-3', method, onFailure: 'error' },
      });
      expect(session.restoredContext).toBe(true);
      await untilTerminal(session, () => session.prompt({ text: 'continue' }));
      expect(promptsOf(agent)[0]).toEqual([{ type: 'text', text: 'continue' }]);
      expect(
        agent.received.some((message) =>
          JSON.stringify(message).includes(INSTRUCTIONS),
        ),
      ).toBe(false);
      await session.close();
    },
  );

  it.each(['resume', 'load'] as const)(
    're-sends the hook _meta on %s only for a profile with instructionsOnRestore meta',
    async (method) => {
      const restoring: AcpVendorProfile = {
        ...antigravityAcpProfile,
        instructionsOnRestore: 'meta',
      };
      const { agent, open } = harness({}, undefined, [restoring]);
      const session = await open({
        instructions: INSTRUCTIONS,
        attach: { nativeSessionId: 'old-4', method, onFailure: 'error' },
      });
      expect(params(sent(agent, `session/${method}`)[0])['_meta']).toEqual({
        antigravity: { systemPrompt: { append: INSTRUCTIONS } },
      });
      // Never as a prompt prefix on a restored session.
      await untilTerminal(session, () => session.prompt({ text: 'continue' }));
      expect(promptsOf(agent)[0]).toEqual([{ type: 'text', text: 'continue' }]);
      await session.close();
    },
  );

  it('agy sends no instructions on restore until the live probe confirms its behaviour', async () => {
    expect(antigravityAcpProfile.instructionsOnRestore).toBe('none');
    const { agent, open } = harness();
    const session = await open({
      instructions: INSTRUCTIONS,
      attach: {
        nativeSessionId: 'old-5',
        method: 'resume',
        onFailure: 'error',
      },
    });
    expect(params(sent(agent, 'session/resume')[0])['_meta']).toBeUndefined();
    await session.close();
  });
});

describe('createAcpProviderSessionRuntime: spawn report', () => {
  it('reports the pid and the exit of the agent process before open resolves', async () => {
    let resolveSession!: () => void;
    const { transport, open } = harness({}, (fake) => {
      fake.handle(
        'session/new',
        () =>
          new Promise((resolve) => {
            resolveSession = () =>
              resolve({ result: { sessionId: SESSION_ID } });
          }),
      );
    });
    const spawned: { pid: number; exited: Promise<void> }[] = [];
    const opening = open({ onSpawn: (process) => spawned.push(process) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(spawned.map((process) => process.pid)).toEqual([4242]);
    let exited = false;
    void spawned[0]?.exited.then(() => (exited = true));
    resolveSession();
    const session = await opening;
    await Promise.resolve();
    expect(exited).toBe(false);
    await session.close();
    await spawned[0]?.exited;
    expect(exited).toBe(true);
    expect(transport.killCount).toBe(1);
  });

  it('keeps opening when the caller callback throws', async () => {
    const { open } = harness();
    const session = await open({
      onSpawn: () => {
        throw new Error('ledger down');
      },
    });
    expect(session.nativeSessionId).toBe(SESSION_ID);
    await session.close();
  });
});

describe('createAcpProviderSessionRuntime: MCP attachments', () => {
  it('maps Ptah http, user sse and user stdio attachments to ACP entries', async () => {
    const mcp: ProviderMcpAttachment[] = [
      {
        name: 'ptah',
        url: 'http://127.0.0.1:5000/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer t' }],
      },
      {
        type: 'sse',
        name: 'docs',
        url: 'https://docs.example/sse',
        headers: [],
      },
      {
        type: 'stdio',
        name: 'files',
        command: 'node',
        args: ['server.js', '--root', 'C:/Users/dev/project'],
        env: [{ name: 'TOKEN', value: 'x' }],
      },
    ];
    const { agent, open } = harness();
    const session = await open({ mcp });
    expect(params(sent(agent, 'session/new')[0])['mcpServers']).toEqual([
      {
        type: 'http',
        name: ANTIGRAVITY_ACP_PTAH_MCP_NAME,
        // Tagged with the `cli` marker (TASK_2026_2331) so the MCP server can
        // shorten oversized tool declarations for this caller only.
        url: 'http://127.0.0.1:5000/mcp?cli=antigravity',
        headers: [{ name: 'Authorization', value: 'Bearer t' }],
      },
      {
        type: 'sse',
        name: 'docs',
        url: 'https://docs.example/sse',
        headers: [],
      },
      {
        name: 'files',
        command: 'node',
        args: ['server.js', '--root', 'C:/Users/dev/project'],
        env: [{ name: 'TOKEN', value: 'x' }],
      },
    ]);
    await session.close();
  });
});

describe('createAcpProviderSessionRuntime: controls', () => {
  it('sets the model, the effort (thought_level) and the permission mode', async () => {
    const { agent, open } = harness({}, (fake) => {
      fake.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
      fake.handle('session/set_config_option', () => ({
        result: { configOptions: AGY_SESSION_REPLY.configOptions },
      }));
    });
    const session = await open();
    await expect(session.setModel('gemini-4-hydrogen')).resolves.toMatchObject({
      timing: 'effectiveNow',
      revision: 1,
    });
    await expect(session.setEffort('max')).resolves.toMatchObject({
      revision: 2,
    });
    await expect(session.setPermission('auto-edit')).resolves.toMatchObject({
      revision: 3,
    });
    const writes = sent(agent, 'session/set_config_option').map((m) => [
      params(m)['configId'],
      params(m)['value'],
    ]);
    expect(writes).toEqual([
      ['model', 'gemini-4-hydrogen'],
      ['thought_level', 'xhigh'],
    ]);
    expect(
      sent(agent, 'session/set_mode').map((m) => params(m)['modeId']),
    ).toEqual(['plan', 'accept-edits']);
    await session.close();
  });

  it('applies no thought_level when the model id carries its own effort', async () => {
    const { agent, open } = harness({}, (fake) => {
      fake.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
    });
    const session = await open({ model: 'gemini-4-hydrogen-low' });
    await session.setEffort('high');
    expect(
      sent(agent, 'session/set_config_option').filter(
        (m) => params(m)['configId'] === 'thought_level',
      ),
    ).toHaveLength(0);
    await session.close();
  });

  it('rejects a model the agent refuses', async () => {
    const { open } = harness({}, (fake) => {
      fake.handle('session/set_config_option', () => ({
        error: {
          code: -32602,
          message: 'Invalid params',
          data: 'unknown model',
        },
      }));
    });
    const session = await open();
    await expect(session.setModel('nope')).rejects.toMatchObject({
      code: 'request-failed',
    });
    await session.close();
  });

  it('interrupts only the named running turn and keeps the process', async () => {
    const { transport, open } = harness({}, (fake) => {
      fake.handle('session/prompt', () => ({ hold: true }));
    });
    const session = await open();
    await expect(session.interrupt('no-turn')).resolves.toBe(false);
    const events = await untilTerminal(session, async () => {
      const { turnId } = await session.prompt({ text: 'long task' });
      await expect(session.interrupt('another-turn')).resolves.toBe(false);
      await expect(session.interrupt(turnId)).resolves.toBe(true);
    });
    expect(events.at(-1)).toMatchObject({
      type: 'terminal',
      status: 'interrupted',
      disposition: 'reusable',
    });
    expect(transport.killCount).toBe(0);
    await session.close();
  });
});

describe('createAcpProviderSessionRuntime: process lifetime', () => {
  it('ends a turn with terminal failed/broken when the process exits mid-turn', async () => {
    const owner: { transport?: FakeAcpTransport } = {};
    const h = harness({}, (fake) => {
      fake.handle('session/prompt', () => {
        void owner.transport?.exit(1);
        return { hold: true };
      });
    });
    owner.transport = h.transport;
    const session = await h.open();
    const events = await untilTerminal(session, () =>
      session.prompt({ text: 'crash' }),
    );
    expect(events.at(-1)).toMatchObject({
      type: 'terminal',
      status: 'failed',
      disposition: 'broken',
    });
    expect(
      events.some(
        (event) =>
          event.type === 'error' && event.error.code === 'process-exited',
      ),
    ).toBe(true);
    await session.close();
  });

  it('rejects the next prompt with process-exited after an idle exit', async () => {
    const { transport, open } = harness();
    const session = await open();
    await transport.exit(0);
    await expect(session.prompt({ text: 'hello?' })).rejects.toMatchObject({
      code: 'process-exited',
    });
    await expect(session.setModel('x')).rejects.toMatchObject({
      code: 'process-exited',
    });
    expect(session.getPid()).toBeUndefined();
    await session.close();
  });

  it('close stops the agent, ends subscriptions, and touches nothing of the caller', async () => {
    const sink: ProviderApprovalSink = { request: jest.fn() };
    const { transport, open } = harness();
    const session = await open({ approvals: sink });
    const events = session.events(new AbortController().signal);
    const iterator = events[Symbol.asyncIterator]();
    const pending = iterator.next();
    await session.close();
    await expect(pending).resolves.toEqual({ done: true, value: undefined });
    await expect(session.close()).resolves.toBeUndefined();
    expect(transport.killCount).toBe(1);
    // The pool that minted the MCP credential revokes it; close asks nothing.
    expect(sink.request).not.toHaveBeenCalled();
    await expect(session.prompt({ text: 'after close' })).rejects.toMatchObject(
      {
        code: 'cancelled',
      },
    );
  });
});

describe('createAcpProviderSessionRuntime: Manual chat plan exit covers one turn (PR #1462 review)', () => {
  /** agy's request to leave plan mode, as a Manual chat sees it (`kind` is optional in ACP). */
  const planExit = (sessionId: unknown, withKind: boolean) => ({
    sessionId,
    toolCall: {
      toolCallId: 'exit-1',
      title: 'Leave plan',
      ...(withKind ? { kind: 'switch_mode' } : {}),
    },
    options: [
      { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
      { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
    ],
  });

  /**
   * Turn 1 asks to leave plan mode (the sink accepts) and, when `report` is
   * set, reports the switch to `default` as agy does; later turns just end.
   */
  function scriptPlanExit(report: boolean, withKind = true) {
    return (agent: FakeAcpAgent): void => {
      agent.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
      let turns = 0;
      agent.handle('session/prompt', async (prompt, fake) => {
        if (++turns === 1) {
          await fake.request(
            'session/request_permission',
            planExit(prompt['sessionId'], withKind),
          );
          if (report) {
            await fake.sessionUpdate(String(prompt['sessionId']), {
              sessionUpdate: 'current_mode_update',
              currentModeId: 'default',
            });
          }
        }
        // Usage on the reply: no usage-drain wait per turn.
        return {
          result: {
            stopReason: 'end_turn',
            _meta: { usage: { inputTokens: 1, outputTokens: 1 } },
          },
        };
      });
    };
  }

  /** The `session/set_mode` and `session/prompt` requests the agent received, in order. */
  const modeAndPrompts = (agent: FakeAcpAgent): string[] =>
    agent.received
      .filter(
        (m) => m.method === 'session/set_mode' || m.method === 'session/prompt',
      )
      .map((m) =>
        m.method === 'session/set_mode'
          ? `set_mode:${String(params(m)['modeId'])}`
          : 'prompt',
      );

  const accepting = (): ProviderApprovalSink => ({
    request: jest.fn(async () => 'accept' as const),
  });

  it.each([
    ['agy reports the switch (current_mode_update)', true, true],
    ['agy does not report the switch', false, true],
    [
      'the approval has no kind and agy does not report the switch',
      false,
      false,
    ],
  ])(
    'turn 2 starts in plan mode after a plan exit approved in turn 1: %s',
    async (_label, report, withKind) => {
      const { agent, open } = harness({}, scriptPlanExit(report, withKind));
      const sink = accepting();
      const session = await open({ approvals: sink });

      const first = await untilTerminal(session, () =>
        session.prompt({ text: 'plan it' }),
      );
      expect(first.at(-1)).toMatchObject({
        type: 'terminal',
        status: 'completed',
      });
      if (withKind) {
        // The card says plainly what approving allows.
        expect(sink.request).toHaveBeenCalledWith(
          expect.objectContaining({
            kind: 'switch_mode',
            title: ANTIGRAVITY_PLAN_EXIT_TITLE,
          }),
          expect.anything(),
        );
      }
      const second = await untilTerminal(session, () =>
        session.prompt({ text: 'next' }),
      );
      expect(second.at(-1)).toMatchObject({
        type: 'terminal',
        status: 'completed',
      });

      // Open sets plan; every prompt re-enters plan first, whatever happened before.
      expect(modeAndPrompts(agent)).toEqual([
        'set_mode:plan',
        'set_mode:plan',
        'prompt',
        'set_mode:plan',
        'prompt',
      ]);
      await session.close();
    },
  );

  it('sets plan mode before every Manual prompt even when no approval happened', async () => {
    const { agent, open } = harness({}, (fake) => {
      fake.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
      fake.handle('session/prompt', () => ({
        result: {
          stopReason: 'end_turn',
          _meta: { usage: { inputTokens: 1, outputTokens: 1 } },
        },
      }));
    });
    const session = await open({ approvals: accepting() });
    for (const text of ['one', 'two', 'three']) {
      await untilTerminal(session, () => session.prompt({ text }));
    }
    expect(modeAndPrompts(agent)).toEqual([
      'set_mode:plan',
      'set_mode:plan',
      'prompt',
      'set_mode:plan',
      'prompt',
      'set_mode:plan',
      'prompt',
    ]);
    await session.close();
  });

  it('does not send the prompt when agy refuses to go back to plan mode', async () => {
    const { agent, open } = harness({}, scriptPlanExit(true));
    const session = await open({ approvals: accepting() });
    await untilTerminal(session, () => session.prompt({ text: 'plan it' }));
    agent.handle('session/set_mode', () => ({
      error: { code: -32603, message: 'mode switch failed' },
    }));

    const events = await untilTerminal(session, () =>
      session.prompt({ text: 'next' }),
    );
    expect(sent(agent, 'session/prompt')).toHaveLength(1);
    const error = events.find((event) => event.type === 'error');
    expect(error).toMatchObject({ error: { code: 'request-failed' } });
    expect(error?.type === 'error' ? error.error.message : '').toMatch(
      /could not switch back to the "plan" mode.*not sent/,
    );
    expect(events.at(-1)).toMatchObject({
      type: 'terminal',
      status: 'failed',
      disposition: 'reusable',
    });

    // The session stays usable: once the switch works, the next prompt goes out in plan.
    agent.handle('session/set_mode', () => ({ result: {} }));
    const retry = await untilTerminal(session, () =>
      session.prompt({ text: 'again' }),
    );
    expect(retry.at(-1)).toMatchObject({
      type: 'terminal',
      status: 'completed',
    });
    expect(modeAndPrompts(agent).slice(-2)).toEqual([
      'set_mode:plan',
      'prompt',
    ]);
    await session.close();
  });

  it.each(['auto-edit', 'yolo', 'plan'] as const)(
    'leaves a %s chat in its mode across turns',
    async (permission) => {
      const { agent, open } = harness({}, scriptPlanExit(true));
      const session = await open({
        approvals: accepting(),
        policy: { permission, cwd: process.cwd() },
      });
      await untilTerminal(session, () => session.prompt({ text: 'one' }));
      await untilTerminal(session, () => session.prompt({ text: 'two' }));
      const steps = modeAndPrompts(agent);
      expect(steps.filter((step) => step !== 'prompt')).toHaveLength(1);
      expect(steps.slice(-2)).toEqual(['prompt', 'prompt']);
      await session.close();
    },
  );

  it('follows a permission change: Manual guards from then on, another permission stops it', async () => {
    const { agent, open } = harness({}, scriptPlanExit(true));
    const session = await open({
      approvals: accepting(),
      policy: { permission: 'auto-edit', cwd: process.cwd() },
    });
    await session.setPermission('ask');
    await untilTerminal(session, () => session.prompt({ text: 'plan it' }));
    await untilTerminal(session, () => session.prompt({ text: 'next' }));
    await session.setPermission('auto-edit');
    await untilTerminal(session, () => session.prompt({ text: 'edit' }));
    expect(modeAndPrompts(agent)).toEqual([
      'set_mode:accept-edits',
      'set_mode:plan',
      'set_mode:plan',
      'prompt',
      'set_mode:plan',
      'prompt',
      'set_mode:accept-edits',
      'prompt',
    ]);
    await session.close();
  });

  it('leaves a CLI lane consumer in its mode across turns', async () => {
    const { agent, open } = harness({}, scriptPlanExit(true));
    const session = await open({ approvals: accepting(), consumer: 'lane' });
    await untilTerminal(session, () => session.prompt({ text: 'one' }));
    await untilTerminal(session, () => session.prompt({ text: 'two' }));
    // A lane's ask is agy's `default`, set once at open.
    expect(modeAndPrompts(agent)).toEqual([
      'set_mode:default',
      'prompt',
      'prompt',
    ]);
    await session.close();
  });
});

describe('createAcpProviderSessionRuntime: yolo auto-approval and getPermission', () => {
  const permissionRequest = (
    sessionId: unknown,
    toolCall: Record<string, unknown>,
    options: readonly Record<string, unknown>[] = [
      { optionId: 'allow-once-1', kind: 'allow_once', name: 'Allow' },
      { optionId: 'reject-once-1', kind: 'reject_once', name: 'Reject' },
    ],
  ) => ({
    sessionId,
    toolCall,
    options,
  });

  const fastEndTurn = {
    result: {
      stopReason: 'end_turn',
      _meta: { usage: { inputTokens: 1, outputTokens: 1 } },
    },
  };

  it('returns the initial permission from getPermission and updates it after setPermission', async () => {
    const { open } = harness({}, (fake) => {
      fake.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
    });
    const session = await open({
      policy: { permission: 'ask', cwd: process.cwd() },
    });
    expect(session.getPermission?.()).toBe('ask');

    await session.setPermission('yolo');
    expect(session.getPermission?.()).toBe('yolo');

    await session.setPermission('auto-edit');
    expect(session.getPermission?.()).toBe('auto-edit');

    await session.close();
  });

  it('auto-approves MCP (kind: other) and bash (kind: execute) requests in yolo without calling approvals or emitting approvalRequested', async () => {
    const replies: FakeAcpMessage[] = [];
    const { open } = harness({}, (fake) => {
      fake.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
      fake.handle('session/prompt', async (prompt, agent) => {
        replies.push(
          await agent.request(
            'session/request_permission',
            permissionRequest(prompt['sessionId'], {
              toolCallId: 'mcp-1',
              kind: 'other',
              title: 'Run mcp_ptah_lane_ptah_agent_list',
            }),
          ),
        );
        replies.push(
          await agent.request(
            'session/request_permission',
            permissionRequest(prompt['sessionId'], {
              toolCallId: 'bash-1',
              kind: 'execute',
              title: 'Run bash command',
            }),
          ),
        );
        return fastEndTurn;
      });
    });
    const sink: ProviderApprovalSink = {
      request: jest.fn(async () => 'decline' as const),
    };
    const session = await open({
      approvals: sink,
      policy: { permission: 'yolo', cwd: process.cwd() },
    });

    const events = await untilTerminal(session, () =>
      session.prompt({ text: 'do work' }),
    );
    expect(events.at(-1)).toMatchObject({
      type: 'terminal',
      status: 'completed',
    });
    expect(events.some((event) => event.type === 'approvalRequested')).toBe(
      false,
    );
    expect(sink.request).not.toHaveBeenCalled();
    expect(replies.map((reply) => reply.result)).toEqual([
      { outcome: { outcome: 'selected', optionId: 'allow-once-1' } },
      { outcome: { outcome: 'selected', optionId: 'allow-once-1' } },
    ]);
    await session.close();
  });

  it('follows live permission toggles between ask and yolo immediately', async () => {
    const replies: FakeAcpMessage[] = [];
    let turn = 0;
    const { open } = harness({}, (fake) => {
      fake.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
      fake.handle('session/prompt', async (prompt, agent) => {
        turn += 1;
        replies.push(
          await agent.request(
            'session/request_permission',
            permissionRequest(prompt['sessionId'], {
              toolCallId: `tool-${turn}`,
              kind: 'execute',
              title: `Run command ${turn}`,
            }),
          ),
        );
        return fastEndTurn;
      });
    });
    const sink: ProviderApprovalSink = {
      request: jest.fn(async () => 'accept' as const),
    };
    const session = await open({
      approvals: sink,
      policy: { permission: 'ask', cwd: process.cwd() },
    });

    await session.setPermission('yolo');
    const yoloEvents = await untilTerminal(session, () =>
      session.prompt({ text: 'in yolo' }),
    );
    expect(yoloEvents.some((event) => event.type === 'approvalRequested')).toBe(
      false,
    );
    expect(sink.request).not.toHaveBeenCalled();
    expect(replies[0]?.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once-1' },
    });

    await session.setPermission('ask');
    const askEvents = await untilTerminal(session, () =>
      session.prompt({ text: 'back to ask' }),
    );
    expect(askEvents.some((event) => event.type === 'approvalRequested')).toBe(
      true,
    );
    expect(sink.request).toHaveBeenCalledTimes(1);
    expect(replies[1]?.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once-1' },
    });
    await session.close();
  });

  it('cancels late permission requests after interrupting a yolo turn', async () => {
    let finishPrompt!: () => void;
    const promptMayFinish = new Promise<void>((resolve) => {
      finishPrompt = resolve;
    });
    const { agent, open } = harness({}, (fake) => {
      fake.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
      fake.handle('session/prompt', async () => {
        await promptMayFinish;
        return { result: { stopReason: 'cancelled' } };
      });
    });
    const sink: ProviderApprovalSink = {
      request: jest.fn(async () => 'decline' as const),
    };
    const session = await open({
      approvals: sink,
      policy: { permission: 'yolo', cwd: process.cwd() },
    });

    try {
      const { turnId } = await session.prompt({ text: 'interruptible work' });
      const stopping = session.interrupt(turnId);
      await agent.next((message) => message.method === 'session/cancel');
      const reply = await agent.request(
        'session/request_permission',
        permissionRequest(SESSION_ID, {
          toolCallId: 'late-1',
          kind: 'execute',
          title: 'Run bash command',
        }),
      );
      finishPrompt();
      await expect(stopping).resolves.toBe(true);

      expect(reply).toMatchObject({
        result: { outcome: { outcome: 'cancelled' } },
      });
      expect(sink.request).not.toHaveBeenCalled();
    } finally {
      finishPrompt();
      await session.close();
    }
  });

  it.each(['switch_mode', undefined])(
    'routes mode changes with kind %p through the approval sink in yolo',
    async (kind) => {
      const replies: FakeAcpMessage[] = [];
      const { open } = harness({}, (fake) => {
        fake.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
        fake.handle('session/prompt', async (prompt, agent) => {
          replies.push(
            await agent.request(
              'session/request_permission',
              permissionRequest(prompt['sessionId'], {
                toolCallId: 'mode-1',
                ...(kind === undefined ? {} : { kind }),
                title: 'Leave plan',
              }),
            ),
          );
          return fastEndTurn;
        });
      });
      const sink: ProviderApprovalSink = {
        request: jest.fn(async () => 'accept' as const),
      };
      const session = await open({
        approvals: sink,
        policy: { permission: 'yolo', cwd: process.cwd() },
      });

      const events = await untilTerminal(session, () =>
        session.prompt({ text: 'switch' }),
      );
      expect(events.some((event) => event.type === 'approvalRequested')).toBe(
        true,
      );
      expect(sink.request).toHaveBeenCalledTimes(1);
      expect(sink.request).toHaveBeenCalledWith(
        expect.objectContaining({ toolCallId: 'mode-1' }),
        expect.anything(),
      );
      expect(replies[0]?.result).toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once-1' },
      });
      await session.close();
    },
  );

  it('falls back to approvals.request in yolo when no allow_once option is offered', async () => {
    const replies: FakeAcpMessage[] = [];
    const { open } = harness({}, (fake) => {
      fake.handle('session/new', () => ({ result: AGY_SESSION_REPLY }));
      fake.handle('session/prompt', async (prompt, agent) => {
        replies.push(
          await agent.request(
            'session/request_permission',
            permissionRequest(
              prompt['sessionId'],
              {
                toolCallId: 'no-allow-once-1',
                kind: 'execute',
                title: 'Run privileged command',
              },
              [
                {
                  optionId: 'allow-always-1',
                  kind: 'allow_always',
                  name: 'Always allow',
                },
                {
                  optionId: 'reject-once-1',
                  kind: 'reject_once',
                  name: 'Reject',
                },
              ],
            ),
          ),
        );
        return fastEndTurn;
      });
    });
    const sink: ProviderApprovalSink = {
      request: jest.fn(async () => 'accept' as const),
    };
    const session = await open({
      approvals: sink,
      policy: { permission: 'yolo', cwd: process.cwd() },
    });

    const events = await untilTerminal(session, () =>
      session.prompt({ text: 'privileged' }),
    );
    expect(events.some((event) => event.type === 'approvalRequested')).toBe(
      true,
    );
    expect(events.some((event) => event.type === 'approvalSettled')).toBe(true);
    expect(sink.request).toHaveBeenCalledTimes(1);
    // `requestAcpApproval` never widens to `allow_always`, so an accepted
    // request with no `allow_once` settles as `cancelled` rather than
    // `decideAcpPermission`'s silent `reject_once`.
    expect(replies[0]?.result).toEqual({
      outcome: { outcome: 'cancelled' },
    });
    await session.close();
  });
});

describe('Copilot ACP provider sessions', () => {
  it('directs signed-out users to terminal login', async () => {
    const { open, transport } = harness(
      {},
      (fake) => {
        fake.handle('session/new', () => ({
          error: { code: -32000, message: 'Authentication required' },
        }));
      },
      [copilotAcpProfile],
    );
    await expect(open({ profile: 'copilot' })).rejects.toMatchObject({
      code: 'auth-required',
      message: expect.stringContaining(
        'Launch `copilot` in a terminal and run `/login`.',
      ),
    });
    await transport.exited;
  });

  it('only loads a prior Copilot session when the agent advertises load', async () => {
    const { open, agent } = harness({ agentCapabilities: {} }, undefined, [
      copilotAcpProfile,
    ]);
    await expect(
      open({
        profile: 'copilot',
        attach: {
          nativeSessionId: 'prior',
          method: 'load',
          onFailure: 'error',
        },
      }),
    ).rejects.toMatchObject({ code: 'resume-failed' });
    expect(sent(agent, 'session/load')).toHaveLength(0);
  });

  it('loads a prior Copilot session by native ID when load is advertised', async () => {
    const { open, agent } = harness(
      { agentCapabilities: { loadSession: true } },
      undefined,
      [copilotAcpProfile],
    );
    const session = await open({
      profile: 'copilot',
      attach: { nativeSessionId: 'prior', method: 'load', onFailure: 'error' },
    });
    try {
      expect(session.restoredContext).toBe(true);
      expect(sent(agent, 'session/load')).toEqual([
        expect.objectContaining({
          params: expect.objectContaining({ sessionId: 'prior' }),
        }),
      ]);
    } finally {
      await session.close();
    }
  });

  it('sends ACP cancellation and retires the process without promising in-process continuation', async () => {
    const { agent, open, transport } = harness(
      {},
      (fake) => fake.handle('session/prompt', () => ({ hold: true })),
      [copilotAcpProfile],
    );
    const session = await open({ profile: 'copilot' });
    try {
      expect(session.capabilities().interrupt).toBe(false);
      const { turnId } = await session.prompt({ text: 'test' });
      await agent.next(({ method }) => method === 'session/prompt');
      await expect(session.interrupt(turnId)).resolves.toBe(false);
      expect(sent(agent, 'session/cancel')).toHaveLength(1);
      await transport.exited;
    } finally {
      await session.close();
    }
  });

  it('routes Copilot permission requests through the approval sink and projects cancellation', async () => {
    const sink: ProviderApprovalSink = {
      request: jest.fn(async () => 'decline' as const),
    };
    const { open } = harness(
      {},
      (fake) => {
        fake.handle('session/prompt', async (prompt, agent) => {
          const response = await agent.request('session/request_permission', {
            sessionId: prompt['sessionId'],
            toolCall: {
              toolCallId: 'synthetic-tool',
              kind: 'execute',
              title: 'Run command',
            },
            options: [
              { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
            ],
          });
          expect(response.result).toEqual({
            outcome: { outcome: 'selected', optionId: 'reject' },
          });
          return { result: { stopReason: 'cancelled' } };
        });
      },
      [copilotAcpProfile],
    );
    const session = await open({ profile: 'copilot', approvals: sink });
    try {
      const events = await untilTerminal(session, () =>
        session.prompt({ text: 'test' }),
      );
      expect(sink.request).toHaveBeenCalledTimes(1);
      expect(events).toContainEqual(
        expect.objectContaining({ type: 'approvalRequested' }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({ type: 'terminal' }),
      );
    } finally {
      await session.close();
    }
  });
});
describe('Antigravity typed slash admission', () => {
  function prepare(
    session: ProviderSession,
    ...args: Parameters<NonNullable<ProviderSession['prepareSlashTurn']>>
  ) {
    if (!session.prepareSlashTurn) throw new Error('Expected slash support');
    return session.prepareSlashTurn(...args);
  }
  const input = { text: '/compact', userTypedSlash: true as const };
  const templates = () => ({
    scanForDispatch: jest.fn(async () => ({
      entries: new Map([
        [
          'compact',
          {
            name: 'compact',
            folded: 'compact',
            description: '',
            scope: 'project' as const,
          },
        ],
      ]),
      errored: new Set<string>(),
      scanFailed: false,
    })),
    read: jest.fn(async () => 'review $ARGUMENTS'),
  });
  it('rejects mode drift even when the permission requires no turn-start RPC', async () => {
    const { agent, open } = harness();
    const session = await open({
      policy: { permission: 'yolo', cwd: process.cwd() },
    });
    const preparedSlash = await prepare(
      session,
      input,
      new AbortController().signal,
    );
    await agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'current_mode_update',
      currentModeId: 'plan',
    });
    await expect(session.prompt({ ...input, preparedSlash })).rejects.toThrow();
    expect(promptsOf(agent)).toEqual([]);
    await session.close();
  });
  it('reports a process that exits during the mode switch as exited', async () => {
    const { agent, transport, open } = harness();
    const session = await open();
    agent.handle('session/set_mode', () => {
      void transport.exit(1);
      return new Promise(() => undefined);
    });
    await expect(
      prepare(session, input, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'process-exited' });
    expect(promptsOf(agent)).toEqual([]);
  });
  it('submits seeded compact once, first, after one mode switch', async () => {
    const { agent, open } = harness();
    const lookup = templates();
    const session = await open({ antigravityTemplates: lookup });
    const count = sent(agent, 'session/set_mode').length;
    const preparedSlash = await prepare(
      session,
      input,
      new AbortController().signal,
    );
    await untilTerminal(session, async () =>
      expect(await session.prompt({ ...input, preparedSlash })).toMatchObject({
        slashCommandKind: 'native-compact',
      }),
    );
    expect(sent(agent, 'session/set_mode')).toHaveLength(count + 1);
    expect(promptsOf(agent)).toEqual([[{ type: 'text', text: '/compact' }]]);
    expect(lookup.scanForDispatch).not.toHaveBeenCalled();
    await session.close();
  });
  it('honors an empty load advertisement and submits the selected template once', async () => {
    const { agent, open } = harness({
      replay: [
        { sessionUpdate: 'available_commands_update', availableCommands: [] },
      ],
    });
    const lookup = templates();
    const session = await open({
      attach: { nativeSessionId: 'old', method: 'load', onFailure: 'error' },
      antigravityTemplates: lookup,
    });
    expect(session.getAvailableCommands?.()).toEqual([]);
    const turn = { ...input, text: '/compact $&' };
    const preparedSlash = await prepare(
      session,
      turn,
      new AbortController().signal,
    );
    expect(preparedSlash?.kind).toBe('template');
    await untilTerminal(session, () =>
      session.prompt({ ...turn, preparedSlash }),
    );
    expect(promptsOf(agent)).toEqual([[{ type: 'text', text: 'review $&' }]]);
    expect(lookup.read).toHaveBeenCalledTimes(1);
    await expect(session.prompt({ ...turn, preparedSlash })).rejects.toThrow();
    expect(promptsOf(agent)).toHaveLength(1);
    await session.close();
  });
  it.each(['/..', '/../file', '/CLEAR', '/broken'])(
    'rejects unsafe or local %s without sending',
    async (text) => {
      const { agent, open } = harness();
      const lookup = templates();
      lookup.scanForDispatch.mockRejectedValue(new Error('private'));
      const session = await open({ antigravityTemplates: lookup });
      await expect(
        prepare(session, { ...input, text }, new AbortController().signal),
      ).rejects.toMatchObject({
        errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
        message: expect.not.stringContaining('private'),
      });
      expect(promptsOf(agent)).toEqual([]);
      await session.close();
    },
  );
  it('starts an ordinary path prompt with the pending instructions and no template lookup', async () => {
    const { agent, open } = harness({ agentCapabilities: {} });
    const lookup = templates();
    const session = await open({
      instructions: INSTRUCTIONS,
      antigravityTemplates: lookup,
    });
    const text = '/home/me/a.ts explain this';
    await untilTerminal(session, () => session.prompt({ text }));
    expect(promptsOf(agent)).toEqual([
      [
        { type: 'text', text: acpInstructionsPrefix(INSTRUCTIONS) },
        { type: 'text', text },
      ],
    ]);
    expect(lookup.scanForDispatch).not.toHaveBeenCalled();
    await session.close();
  });

  it('sends an unknown slash word as text after the pending instructions', async () => {
    const { agent, open } = harness({ agentCapabilities: {} });
    const lookup = templates();
    const session = await open({
      instructions: INSTRUCTIONS,
      antigravityTemplates: lookup,
    });
    const turn = { ...input, text: '/etc is full' };
    const preparedSlash = await prepare(
      session,
      turn,
      new AbortController().signal,
    );
    expect(preparedSlash?.kind).toBe('unknown');
    await untilTerminal(session, () =>
      session.prompt({ ...turn, preparedSlash }),
    );
    expect(promptsOf(agent)).toEqual([
      [
        { type: 'text', text: acpInstructionsPrefix(INSTRUCTIONS) },
        { type: 'text', text: '/etc is full' },
      ],
    ]);
    await session.close();
  });

  it.each([
    ['/compact', 'template'],
    ['/other', 'refused'],
  ])('with a partly failed scan, %s is %s', async (text, result) => {
    const { open } = harness({
      replay: [
        { sessionUpdate: 'available_commands_update', availableCommands: [] },
      ],
    });
    const lookup = templates();
    const scan = await lookup.scanForDispatch();
    lookup.scanForDispatch.mockResolvedValue({ ...scan, scanFailed: true });
    const session = await open({
      attach: { nativeSessionId: 'old', method: 'load', onFailure: 'error' },
      antigravityTemplates: lookup,
    });
    const pending = prepare(
      session,
      { ...input, text },
      new AbortController().signal,
    );
    if (result === 'template')
      await expect(pending).resolves.toMatchObject({ kind: 'template' });
    else
      await expect(pending).rejects.toMatchObject({
        errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      });
    await session.close();
  });

  it('keeps owed instructions when refusing raw slash', async () => {
    const { agent, open } = harness({ agentCapabilities: {} });
    const session = await open({ instructions: INSTRUCTIONS });
    await expect(
      prepare(session, input, new AbortController().signal),
    ).rejects.toMatchObject({
      errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
    });
    expect(promptsOf(agent)).toEqual([]);
    await untilTerminal(session, () => session.prompt({ text: 'next' }));
    expect(promptsOf(agent)[0][0]).toEqual({
      type: 'text',
      text: acpInstructionsPrefix(INSTRUCTIONS),
    });
    await session.close();
  });
  it.each(['stop', 'advertise'])(
    'declines %s during set_mode before send',
    async (race) => {
      const { agent, open } = harness({
        replay: [
          { sessionUpdate: 'available_commands_update', availableCommands: [] },
        ],
      });
      const lookup = templates();
      const session = await open({
        attach: {
          nativeSessionId: SESSION_ID,
          method: 'load',
          onFailure: 'error',
        },
        antigravityTemplates: lookup,
      });
      const abort = new AbortController();
      agent.handle('session/set_mode', async () => {
        if (race === 'stop') abort.abort();
        else
          await agent.sessionUpdate(SESSION_ID, {
            sessionUpdate: 'available_commands_update',
            availableCommands: [{ name: 'compact', description: 'native' }],
          });
        return { result: {} };
      });
      const turn = { ...input, text: '/compact' };
      const dispatch = async () =>
        session.prompt({
          ...turn,
          preparedSlash: await prepare(session, turn, abort.signal),
        });
      await expect(dispatch()).rejects.toMatchObject(
        race === 'stop'
          ? { name: 'AbortError' }
          : { errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION' },
      );
      expect(lookup.read).toHaveBeenCalledTimes(1);
      expect(promptsOf(agent)).toEqual([]);
      await session.close();
    },
  );
});

describe('B4a Antigravity steer admission', () => {
  it.each([
    ['1.6.4', 'chat', true],
    ['1.6.3', 'chat', false],
    ['1.5.0', 'chat', false],
    [undefined, 'chat', false],
    ['unknown', 'chat', false],
    ['1.6.4', 'lane', false],
  ] as const)(
    'gates version %s and consumer %s',
    async (version, consumer, expected) => {
      const { open } = harness({}, (agent) => {
        agent.handle('initialize', () => ({
          result: {
            protocolVersion: 1,
            agentCapabilities: AGY_CAPABILITIES,
            ...(version ? { agentInfo: { name: 'agy', version } } : {}),
          },
        }));
      });
      const session = await open({ consumer });
      expect(session.capabilities().steer).toBe(expected);
      await session.close();
    },
  );
});

it.each([false, true])(
  'B4a keeps the promoted prompt active and bills each reply once (older last: %s)',
  async (olderLast) => {
    const replies: Array<
      (
        value:
          { result: unknown } | { error: { code: number; message: string } },
      ) => void
    > = [];
    const { agent, open } = harness({}, (fake) => {
      fake.handle('initialize', () => ({
        result: {
          protocolVersion: 1,
          agentCapabilities: AGY_CAPABILITIES,
          agentInfo: { name: 'agy', version: '1.6.4' },
        },
      }));
      fake.handle('session/prompt', async () => {
        const reply = new Promise<
          { result: unknown } | { error: { code: number; message: string } }
        >((resolve) => replies.push(resolve));
        await fake.sessionUpdate(SESSION_ID, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'working' },
        });
        return reply;
      });
    });
    const session = await open();
    const abort = new AbortController();
    const events: ProviderSessionEvent[] = [];
    const reading = (async () => {
      for await (const event of session.events(abort.signal)) {
        events.push(event);
        if (event.type === 'terminal') break;
      }
    })();
    const receipt = await session.prompt({ text: 'start' });
    await agent.next((message) => message.method === 'session/prompt');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(session.steer).toBeDefined();
    await expect(
      session.steer?.(
        { text: 'continue', clientMessageId: 'steer-1' },
        receipt.turnId,
      ),
    ).resolves.toEqual({ turnId: receipt.turnId });
    await agent.next(
      (message) =>
        message.method === 'session/prompt' &&
        params(message)['prompt'] instanceof Array &&
        JSON.stringify(params(message)['prompt']).includes('continue'),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    const first = {
      result: {
        stopReason: 'end_turn',
        usage: { inputTokens: 12000, outputTokens: 1, totalTokens: 12001 },
      },
    };
    const second = {
      result: {
        stopReason: 'end_turn',
        usage: { inputTokens: 25000, outputTokens: 866, totalTokens: 25866 },
      },
    };
    replies[olderLast ? 1 : 0](olderLast ? second : first);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events.some((event) => event.type === 'terminal')).toBe(false);
    replies[olderLast ? 0 : 1](olderLast ? first : second);
    await reading;
    expect(
      events.filter((event) => event.type === 'steerInjected'),
    ).toHaveLength(1);
    expect(events.filter((event) => event.type === 'usage')).toEqual([
      expect.objectContaining({
        usage: expect.objectContaining({
          inputTokens: 37000,
          outputTokens: 867,
        }),
      }),
    ]);
    expect(events.filter((event) => event.type === 'terminal')).toHaveLength(1);
    expect(sent(agent, 'session/set_mode')).toHaveLength(2);
    abort.abort();
    await session.close();
  },
);

async function steerHarness(
  silent = false,
  overrides: Partial<AcpProviderSessionOpenRequest> = {},
) {
  const replies: Array<
    (
      value: { result: unknown } | { error: { code: number; message: string } },
    ) => void
  > = [];
  const h = harness({}, (fake) => {
    fake.handle('initialize', () => ({
      result: {
        protocolVersion: 1,
        agentCapabilities: AGY_CAPABILITIES,
        agentInfo: { name: 'agy', version: '1.6.4' },
      },
    }));
    fake.handle('session/prompt', async () => {
      const reply = new Promise<
        { result: unknown } | { error: { code: number; message: string } }
      >((resolve) => replies.push(resolve));
      if (!silent)
        await fake.sessionUpdate(SESSION_ID, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'working' },
        });
      return reply;
    });
  });
  const abort = new AbortController();
  const session = await h.open(overrides, abort.signal);
  const subscription = new AbortController();
  const events: ProviderSessionEvent[] = [];
  const reading = (async () => {
    for await (const event of session.events(subscription.signal)) {
      events.push(event);
      if (event.type === 'terminal') break;
    }
  })();
  const receipt = await session.prompt({ text: 'start' });
  await h.agent.next((message) => message.method === 'session/prompt');
  await new Promise<void>((resolve) => setImmediate(resolve));
  return {
    ...h,
    session,
    abort,
    subscription,
    events,
    reading,
    receipt,
    replies,
  };
}

it('B4a refuses a silent opener and typed slash before dispatch', async () => {
  const h = await steerHarness(true);
  await expect(
    h.session.steer?.(
      { text: 'hello', clientMessageId: 's1' },
      h.receipt.turnId,
    ),
  ).rejects.toMatchObject({ preSend: true });
  await expect(
    h.session.steer?.(
      { text: '/usage', userTypedSlash: true },
      h.receipt.turnId,
    ),
  ).rejects.toBeDefined();
  expect(sent(h.agent, 'session/prompt')).toHaveLength(1);
  expect(h.events.some((event) => event.type === 'steerInjected')).toBe(false);
  h.replies[0]({ result: { stopReason: 'end_turn' } });
  await h.reading;
  await h.session.close();
});

it('B4a clears cumulative preview at committed promotion', async () => {
  const h = await steerHarness();
  await h.session.steer?.(
    { text: 'next', clientMessageId: 's1' },
    h.receipt.turnId,
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  const boundary = h.events.findIndex(
    (event) => event.type === 'steerInjected',
  );
  expect(h.events.slice(boundary + 1)).toContainEqual(
    expect.objectContaining({
      type: 'usageProgress',
      usage: expect.objectContaining({ inputTokens: 0, outputTokens: 0 }),
    }),
  );
  h.replies.forEach((reply) => reply({ result: { stopReason: 'end_turn' } }));
  await h.reading;
  expect(
    h.events.find((event) => event.type === 'terminal'),
  ).not.toHaveProperty('usage');
  await h.session.close();
});

it.each(['stop', 'abort'] as const)(
  'B4a %s cancels once across promoted prompts; only an abort stops the healthy process',
  async (action) => {
    const h = await steerHarness();
    await h.session.steer?.(
      { text: 'next', clientMessageId: 's1' },
      h.receipt.turnId,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    const cancelled = h.agent
      .next((message) => message.method === 'session/cancel')
      .then(() => {
        h.replies.forEach((reply, index) =>
          reply({
            result: {
              stopReason: 'cancelled',
              usage: {
                inputTokens: index ? 25000 : 12000,
                outputTokens: index ? 866 : 1,
                totalTokens: index ? 25866 : 12001,
              },
            },
          }),
        );
      });
    const closing = action === 'abort' ? h.session.close() : undefined;
    if (action !== 'abort')
      await Promise.all([
        h.session.interrupt(h.receipt.turnId),
        h.session.interrupt(h.receipt.turnId),
      ]);
    await cancelled;
    await h.reading;
    expect(sent(h.agent, 'session/cancel')).toHaveLength(1);
    expect(h.events.filter((event) => event.type === 'usage')).toHaveLength(0);
    expect(h.events.filter((event) => event.type === 'terminal')).toEqual([
      expect.objectContaining({
        status: 'interrupted',
        usage: expect.objectContaining({
          inputTokens: 37000,
          outputTokens: 867,
        }),
      }),
    ]);
    if (action === 'stop') expect(h.transport.killCount).toBe(0);
    // Nobody ends the fake process by hand: close() itself must stop it.
    await (closing ?? h.session.close());
    expect(h.transport.killCount).toBe(1);
  },
);

it.each([true, false])(
  'B4a close during an explicit Stop still stops the process (cancel answered: %s)',
  async (answered) => {
    const h = await steerHarness();
    const stop = h.session.interrupt(h.receipt.turnId);
    await h.agent.next((message) => message.method === 'session/cancel');
    const closing = h.session.close();
    if (answered) h.replies[0]({ result: { stopReason: 'cancelled' } });
    await closing;
    await stop;
    await h.reading;
    expect(sent(h.agent, 'session/cancel')).toHaveLength(1);
    expect(h.transport.killCount).toBe(1);
    // Without an answer the exit also ends the event hub, so close() itself
    // is the end signal, as for every provider.
    if (answered)
      expect(
        h.events.filter((event) => event.type === 'terminal'),
      ).toHaveLength(1);
  },
  4000,
);

it('B4a Stop during the grace joins settlement and keeps the completed turn', async () => {
  const h = await steerHarness();
  await h.session.steer?.(
    { text: 'next', clientMessageId: 's1' },
    h.receipt.turnId,
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  h.replies[1]({
    result: {
      stopReason: 'end_turn',
      usage: { inputTokens: 25000, outputTokens: 866, totalTokens: 25866 },
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const stop = h.session.interrupt(h.receipt.turnId);
  await new Promise<void>((resolve) => setImmediate(resolve));
  h.replies[0]({
    result: {
      stopReason: 'end_turn',
      usage: { inputTokens: 12000, outputTokens: 1, totalTokens: 12001 },
    },
  });
  await stop;
  await h.reading;
  expect(sent(h.agent, 'session/cancel')).toHaveLength(0);
  expect(h.events.filter((event) => event.type === 'usage')).toHaveLength(1);
  expect(h.events.filter((event) => event.type === 'terminal')).toEqual([
    expect.objectContaining({
      status: 'completed',
      disposition: 'reusable',
      usage: expect.objectContaining({
        inputTokens: 37000,
        outputTokens: 867,
      }),
    }),
  ]);
  expect(h.transport.killCount).toBe(0);
  await h.session.close();
});

it('B4a refuses a steer while an approval is pending and accepts it afterwards', async () => {
  let decide: (decision: 'decline') => void = () => undefined;
  const sink: ProviderApprovalSink = {
    request: jest.fn(
      () =>
        new Promise<'decline'>((resolve) => {
          decide = resolve;
        }),
    ),
  };
  const h = await steerHarness(false, { approvals: sink });
  const permission = h.agent.request('session/request_permission', {
    sessionId: SESSION_ID,
    toolCall: { toolCallId: 'tool', kind: 'execute', title: 'Run command' },
    options: [{ optionId: 'reject', kind: 'reject_once', name: 'Reject' }],
  });
  while (!h.events.some((event) => event.type === 'approvalRequested'))
    await new Promise<void>((resolve) => setImmediate(resolve));
  const steer = () =>
    h.session.steer?.(
      { text: 'next', clientMessageId: 's1' },
      h.receipt.turnId,
    );
  await expect(steer()).rejects.toMatchObject({ preSend: true });
  expect(sent(h.agent, 'session/prompt')).toHaveLength(1);
  decide('decline');
  await permission;
  await expect(steer()).resolves.toEqual({ turnId: h.receipt.turnId });
  await new Promise<void>((resolve) => setImmediate(resolve));
  h.replies.forEach((reply) => reply({ result: { stopReason: 'end_turn' } }));
  await h.reading;
  await h.session.close();
});

it('B4a does not mark a failure after the dispatch as pre-send', async () => {
  const createHub = eventHub.createAcpEventHub;
  const spy = jest
    .spyOn(eventHub, 'createAcpEventHub')
    .mockImplementation(() => {
      const hub = createHub();
      return {
        ...hub,
        publish: (event) => {
          if (event.type === 'steerInjected')
            throw new Error('synthetic publish failure');
          hub.publish(event);
        },
      };
    });
  try {
    const h = await steerHarness();
    const error: unknown = await Promise.resolve(
      h.session.steer?.(
        { text: 'next', clientMessageId: 's1' },
        h.receipt.turnId,
      ),
    ).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AcpProviderSessionError);
    expect(error).toMatchObject({ message: 'synthetic publish failure' });
    expect((error as AcpProviderSessionError).preSend).toBeUndefined();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(sent(h.agent, 'session/prompt')).toHaveLength(2);
    h.replies.forEach((reply) => reply({ result: { stopReason: 'end_turn' } }));
    await h.reading;
    await h.session.close();
  } finally {
    spy.mockRestore();
  }
});

it('B4a promotion wakes an outer waiter whose older prompt never replies', async () => {
  const h = await steerHarness();
  await h.session.steer?.(
    { text: 'next', clientMessageId: 's1' },
    h.receipt.turnId,
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  h.replies[1]({ result: { stopReason: 'end_turn' } });
  await h.reading;
  expect(h.events.filter((event) => event.type === 'terminal')).toHaveLength(1);
  expect(h.transport.killCount).toBe(1);
  await h.session.close();
}, 15000);

it.each([
  { inGrace: false, close: false },
  { inGrace: true, close: false },
  { inGrace: false, close: true },
  { inGrace: true, close: true },
])(
  'B4a generation exit or connection close wakes the active wait or grace (%j)',
  async ({ inGrace, close }) => {
    const h = await steerHarness();
    await h.session.steer?.(
      { text: 'next', clientMessageId: 's1' },
      h.receipt.turnId,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (inGrace) {
      h.replies[1]({ result: { stopReason: 'end_turn' } });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (close) await h.agent.close();
    else await h.transport.exit(137);
    await h.reading;
    expect(
      h.events.flatMap((event) =>
        event.type === 'error' ? [event.error] : [],
      ),
    ).toEqual(
      inGrace
        ? []
        : [
            {
              code: 'process-exited',
              // Without a connection Ptah stops the child, so that exit shows.
              message: close
                ? expect.stringMatching(/during the turn$/)
                : expect.stringContaining('exited (code 137) during the turn'),
            },
          ],
    );
    expect(h.events.filter((event) => event.type === 'terminal')).toHaveLength(
      1,
    );
    h.replies[0]({ result: { stopReason: 'end_turn' } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.events.filter((event) => event.type === 'terminal')).toHaveLength(
      1,
    );
    await h.session.close();
  },
  3000,
);

it.each([false, true])(
  'B4a asynchronous rejection commits and only the active failure fails the turn (active: %s)',
  async (activeFailure) => {
    const h = await steerHarness();
    const accepted = jest.fn();
    await h.session.steer?.(
      { text: 'next', clientMessageId: 's1' },
      h.receipt.turnId,
      accepted,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    h.replies[activeFailure ? 1 : 0]({
      error: { code: -32603, message: 'prompt failed' },
    });
    h.replies[activeFailure ? 0 : 1]({
      result: {
        stopReason: 'end_turn',
        usage: { inputTokens: 12000, outputTokens: 1, totalTokens: 12001 },
      },
    });
    await h.reading;
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(
      h.events.filter((event) => event.type === 'steerInjected'),
    ).toHaveLength(1);
    expect(h.events.filter((event) => event.type === 'terminal')).toEqual([
      expect.objectContaining({
        status: activeFailure ? 'failed' : 'completed',
        usage: expect.objectContaining({ inputTokens: 12000, outputTokens: 1 }),
      }),
    ]);
    expect(h.events.filter((event) => event.type === 'usage')).toHaveLength(
      activeFailure ? 0 : 1,
    );
    await h.session.close();
  },
);

it('B4a bounds a shared cancel operation when every prompt reply hangs', async () => {
  const h = await steerHarness();
  await h.session.steer?.(
    { text: 'next', clientMessageId: 's1' },
    h.receipt.turnId,
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  await Promise.all([
    h.session.interrupt(h.receipt.turnId),
    h.session.interrupt(h.receipt.turnId),
  ]);
  await h.reading;
  expect(sent(h.agent, 'session/cancel')).toHaveLength(1);
  expect(h.transport.killCount).toBe(1);
  expect(h.events.filter((event) => event.type === 'terminal')).toHaveLength(1);
  h.replies.forEach((reply) => reply({ result: { stopReason: 'cancelled' } }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(h.events.filter((event) => event.type === 'terminal')).toHaveLength(1);
  await h.session.close();
}, 15000);

describe('createAcpProviderSessionRuntime: prompt error observer', () => {
  it('names the launch and the current model of the failed session', async () => {
    const onPromptError = jest.fn();
    const baseEnv = { PATH: '/bin', HOME: '/home/u' };
    const { open } = harness(
      AGY_SESSION_REPLY,
      (agent) => {
        agent.handle('session/prompt', () => ({
          error: { code: -32603, message: 'RESOURCE_EXHAUSTED' },
        }));
      },
      [antigravityAcpProfile],
      onPromptError,
    );
    const session = await open({ baseEnv, model: 'claude-sonnet' });
    await untilTerminal(session, () => session.prompt({ text: 'hi' }));

    expect(onPromptError).toHaveBeenCalledWith(
      {
        profile: 'antigravity',
        runId: 'chat-1',
        credentialKind: undefined,
        baseEnv,
        // The agent's own report outranks the model the chat was opened with.
        model: 'gemini-4-hydrogen',
      },
      expect.objectContaining({ message: 'RESOURCE_EXHAUSTED' }),
    );
  });
});
