import 'reflect-metadata';
import { EventEmitter, on } from 'node:events';
import { Logger } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { SessionId } from '@ptah-extension/shared';
import type {
  ProviderSession,
  ProviderSessionEvent,
} from '@ptah-extension/provider-session-contracts';
import { SessionApprovalRouter } from './codex-app-server/session-approval-router';
import { SessionTurnStateRegistry } from './helpers/session-turn-state.registry';
import { ProviderSessionChatAdapter } from './provider-session/provider-session-chat-adapter';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup() {
  const bus = new EventEmitter();
  let turn = 0;
  let running = false;
  const prompt = jest.fn(async () => {
    running = true;
    return { turnId: String(++turn) };
  });
  const live: ProviderSession = {
    nativeSessionId: 'fixture',
    processGeneration: 1,
    restoredContext: false,
    replay: [],
    capabilities: () => ({
      steer: false,
      interrupt: true,
      setModel: true,
      setMode: true,
      images: false,
      resume: true,
      load: true,
      modes: [],
    }),
    prompt,
    getPermission: jest.fn(),
    getPid: jest.fn(),
    interrupt: jest.fn(),
    close: jest.fn(),
    setModel: jest.fn(),
    setEffort: jest.fn(),
    setPermission: jest.fn(),
    listModels: jest.fn(),
    isTurnRunning: () => running,
    async *events(signal) {
      for await (const [event] of on(bus, 'terminal', { signal }))
        yield event as ProviderSessionEvent;
    },
  };
  const finish = () => {
    running = false;
    bus.emit('terminal', {
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
      contextId: 'ctx',
      processGeneration: 1,
      sessionId: live.nativeSessionId,
      sequence: turn,
      turnId: String(turn),
    } satisfies ProviderSessionEvent);
  };
  const adapter = new ProviderSessionChatAdapter(
    {
      logger: Object.assign(
        Object.create(Logger.prototype),
        createMockLogger(),
      ),
      approvals: new SessionApprovalRouter(
        { handleResponse: jest.fn() },
        jest.fn(),
      ),
      info: {
        id: 'provider-session',
        name: 'Pi',
        vendor: 'fixture',
        version: '1',
        description: 'Provider session',
        capabilities: {
          streaming: true,
          fileAttachments: false,
          contextManagement: false,
          sessionPersistence: true,
          multiTurn: true,
          codeGeneration: true,
          imageAnalysis: false,
          functionCalling: true,
        },
      },
      prepare: async () => ({
        seed: {
          providerId: 'ptah-pi',
          profile: 'pi',
          consumer: 'chat',
          workspaceId: '/workspace',
          workspacePath: '/workspace',
          model: 'fixture',
        },
      }),
      acquire: async () => live,
      holds: (_, session) => session === live,
      release: jest.fn(),
      releaseAll: async () => undefined,
      identity: { save: jest.fn() },
      presentation: { present: jest.fn(), cancelPrompt: jest.fn() },
      setTabId: jest.fn(),
      publish: async (_, stream) => {
        for await (const event of stream) void event;
      },
      publishNotice: jest.fn(),
    },
    new SessionTurnStateRegistry(),
  );
  const resolved = jest.fn();
  adapter.setSessionIdResolvedCallback(resolved);
  return { adapter, resolved, prompt, finish };
}

it.each(['ptah-agent', 'ptah-session'])(
  'holds %s completion until Pi is idle and wakes an idle parent',
  async (from) => {
    const { adapter, resolved, prompt, finish } = setup();
    const stream = await adapter.startChatSession({
      tabId: 'tab',
      prompt: 'fixture',
    });
    const first = (async () => {
      for await (const event of stream) void event;
    })();
    await flush();
    const id = resolved.mock.calls[0][1] as SessionId;
    const origin = { kind: 'peer' as const, from };
    const held = adapter.sendMessageToSession(id, 'held', { origin });
    await expect(
      adapter.sendMessageToSession(id, 'blocked', {
        origin,
        admission: 'require-idle',
        checkBeforeDispatch: jest.fn(),
      }),
    ).rejects.toMatchObject({ reason: 'busy' });
    await flush();
    expect(prompt).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await flush();
    expect(prompt).toHaveBeenLastCalledWith({
      text: 'held',
      inboundPeer: { label: 'peer session' },
    });
    finish();
    await held;
    await flush();
    const idle = adapter.sendMessageToSession(id, 'idle', { origin });
    await flush();
    expect(prompt).toHaveBeenLastCalledWith({
      text: 'idle',
      inboundPeer: { label: 'peer session' },
    });
    expect(prompt).toHaveBeenCalledTimes(3);
    finish();
    await idle;
    adapter.dispose();
  },
);
