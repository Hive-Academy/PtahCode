import 'reflect-metadata';
import { Logger } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { container } from 'tsyringe';
import {
  CODEX_RUNTIME_TOKENS,
  type CodexContext,
  type CodexExecutionProfile,
  type CodexRuntimeEvent,
} from '@ptah-extension/codex-runtime';
import { SessionId } from '@ptah-extension/shared';
import {
  CodexChatAdapter,
  type CodexChatAdapterPorts,
} from './codex-chat-adapter';
import { SessionApprovalRouter } from './session-approval-router';
import { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';

const id = SessionId.from('11111111-1111-4111-8111-111111111111');
const tabId = SessionId.from('22222222-2222-4222-8222-222222222222');
const identity = {
  contextId: 'context',
  threadId: id,
  processGeneration: 1,
  normalizedHome: '/home',
  workspaceId: '/workspace',
  providerId: 'openai-codex',
  profileFingerprint: 'fp',
};
const profile: CodexExecutionProfile = {
  ...identity,
  consumer: 'chat',
  cwd: 'C:\\repo',
  model: 'gpt',
  permissionLevel: 'ask',
  approvalPolicy: 'on-request',
  sandboxPolicy: { mode: 'read-only', networkAccess: false, writableRoots: [] },
  instructionSources: [],
  mcpServers: [],
  attachments: [],
};
const terminal: CodexRuntimeEvent = {
  ...identity,
  turnId: 'turn',
  sequence: 2,
  type: 'terminal',
  status: 'completed',
};

function setup() {
  const logger: Logger = Object.assign(
    Object.create(Logger.prototype),
    createMockLogger(),
  );
  const context: jest.Mocked<CodexContext> = {
    listModels: jest.fn(async () => [
      { id: 'catalog-gpt', model: 'gpt', displayName: 'GPT', isDefault: true },
    ]),
    identity,
    turnPermissionLevel: profile.permissionLevel,
    events: jest.fn<
      ReturnType<CodexContext['events']>,
      Parameters<CodexContext['events']>
    >(() =>
      (async function* () {
        yield terminal;
        yield terminal;
      })(),
    ),
    startTurn: jest.fn<
      ReturnType<CodexContext['startTurn']>,
      Parameters<CodexContext['startTurn']>
    >(async () => ({
      threadId: id,
      turnId: 'turn',
      revision: 1,
    })),
    steer: jest.fn<
      ReturnType<CodexContext['steer']>,
      Parameters<CodexContext['steer']>
    >(async () => ({ threadId: id, turnId: 'turn', revision: 2 })),
    interrupt: jest.fn<
      ReturnType<CodexContext['interrupt']>,
      Parameters<CodexContext['interrupt']>
    >(async () => true),
    updateNextTurn: jest.fn<
      ReturnType<CodexContext['updateNextTurn']>,
      Parameters<CodexContext['updateNextTurn']>
    >(async () => ({
      timing: 'nextTurn' as const,
      revision: 2,
    })),
    compact: jest.fn(async () => undefined),
    close: jest.fn(async () => undefined),
  };
  const callbacks = {
    result: jest.fn(),
    content: jest.fn(),
    live: jest.fn(),
    compaction: jest.fn(),
    error: jest.fn(),
  };
  const scope = container.createChildContainer();
  const open = jest.fn(async () => context);
  scope.register(CODEX_RUNTIME_TOKENS.Logger, {
    useValue: { warn: jest.fn() },
  });
  scope.register(CODEX_RUNTIME_TOKENS.Runtime, { useValue: { open } });
  const dispose = jest.fn(async () => {
    await scope.dispose();
  });
  const cancelPrompt = jest.fn();
  const approvals = new SessionApprovalRouter(
    { handleResponse: jest.fn() },
    cancelPrompt,
  );
  const ports: CodexChatAdapterPorts = {
    driver: { admit: jest.fn(async () => ({ release: jest.fn() })) },
    checkOptions: jest.fn(),
    logger,
    resolveApprovalPath: async (value) => value,
    info: {
      id: 'ptah-cli',
      name: 'Codex',
      vendor: 'OpenAI',
      version: '1',
      description: 'Native chat',
      capabilities: {
        streaming: true,
        fileAttachments: true,
        contextManagement: true,
        sessionPersistence: true,
        multiTurn: true,
        codeGeneration: true,
        imageAnalysis: true,
        functionCalling: true,
      },
    },
    resolveBilling: jest.fn(async () => ({
      billingMode: 'subscription' as const,
    })),
    profile: jest.fn(async (_config, resumeId) => ({
      profile,
      ...(resumeId ? { resume: identity } : {}),
    })),
    createScope: () => ({ container: scope, dispose }),
    metadata: {
      save: jest.fn(async () => undefined),
      completedTurn: jest.fn(async () => undefined),
    },
    approvals,
    presentation: {
      present: jest.fn(),
      dismiss: jest.fn(),
      cancelPrompt,
    },
    replacement: { validateReplacement: jest.fn(), failed: jest.fn() },
    callbacks: jest.fn(() => callbacks),
    sessions: { opened: jest.fn(), closed: jest.fn() },
    publish: jest.fn(async (_id, stream) => {
      for await (const event of stream) void event;
    }),
    publishNotice: jest.fn(async () => undefined),
  };
  return {
    adapter: new CodexChatAdapter(ports, new SessionTurnStateRegistry()),
    context,
  };
}

/** Start a session whose first turn runs until `finish` is called. */
async function startRunning() {
  const h = setup();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let subscriptions = 0;
  h.context.events.mockImplementation(() => {
    const first = ++subscriptions === 1;
    return (async function* () {
      if (first) {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'working',
        };
        await released;
      }
      yield terminal;
    })();
  });
  const stream = await h.adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  await iterator.next();
  return {
    ...h,
    finish: async () => {
      release();
      while (!(await iterator.next()).done) {
        /* Drain the active turn. */
      }
    },
  };
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for the condition');
}

describe('CodexChatAdapter queuedInputCount', () => {
  it('returns 0 for an unknown session', () => {
    expect(setup().adapter.queuedInputCount(id)).toBe(0);
  });

  it('counts a held follow-up until its turn drains the queue', async () => {
    const h = await startRunning();
    expect(h.adapter.queuedInputCount(id)).toBe(0);
    await h.adapter.sendMessageToSession(id, 'next', {
      clientMessageId: 'follow-up-1',
      queueIntent: 'next-turn',
    });
    expect(h.adapter.queuedInputCount(id)).toBe(1);

    await h.finish();
    await waitFor(() => h.context.startTurn.mock.calls.length === 2);
    await waitFor(() => h.adapter.queuedInputCount(id) === 0);
    await h.adapter.dispose();
  });

  it('counts a held peer message beside a held follow-up', async () => {
    const h = await startRunning();
    const peer = h.adapter.sendMessageToSession(id, 'report', {
      origin: { kind: 'peer', from: 'ptah-agent:lane-a', name: 'Codex lane' },
    });
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([]);
    expect(h.adapter.queuedInputCount(id)).toBe(1);
    await h.adapter.sendMessageToSession(id, 'next', {
      clientMessageId: 'follow-up-1',
      queueIntent: 'next-turn',
    });
    expect(h.adapter.queuedInputCount(id)).toBe(2);

    await h.finish();
    await peer;
    await waitFor(() => h.context.startTurn.mock.calls.length === 3);
    await waitFor(() => h.adapter.queuedInputCount(id) === 0);
    await h.adapter.dispose();
  });
});
