import type { ElectronApplication } from '@playwright/test';
import {
  BotsConversationRpcSchemas,
  type BotConversation,
  type BotRun,
  type BotSessionLink,
  type BotsConversationRpcMethods,
} from '@ptah-extension/shared';
import { prepareBotsUi, test as botsTest } from './bots.fixtures';

export const CONVERSATION_METHODS = [
  'bots:start',
  'bots:message',
  'bots:stop',
  'bots:status',
  'bots:rollover',
  'bots:runs',
  'bots:transcript',
] as const satisfies readonly (keyof BotsConversationRpcMethods)[];
export type ConversationMethod = (typeof CONVERSATION_METHODS)[number];

/** Same envelope fields the UiDriver fake listener sends on 'to-renderer'. */
export type ConversationReply<M extends ConversationMethod> =
  | { success: true; data: BotsConversationRpcMethods[M]['result'] }
  | { success: false; error: string; errorCode: string };
export type ConversationScene = {
  [M in ConversationMethod]: ConversationReply<M>;
};

/**
 * CRUD `bots:*` methods go to the real backend; the six conversation methods
 * are answered from `globalThis.botsConversationReplies` in the main process.
 * Real `bots:list` / `bots:get` results get `executionAvailable: true` so the
 * "Talk to bot" entry renders even though the e2e host cannot run a model.
 */
export async function installConversationDispatcher(
  app: ElectronApplication,
): Promise<void> {
  await app.evaluate(
    ({ ipcMain, BrowserWindow }, conversationMethods) => {
      type Reply = {
        success: boolean;
        data?: unknown;
        error?: string;
        errorCode?: string;
      };
      const state = globalThis as typeof globalThis & {
        botsShotListeners?: ReturnType<typeof ipcMain.listeners>;
        botsConversationReplies?: Record<string, Reply>;
      };
      const real = state.botsShotListeners;
      if (!real?.length) throw new Error('Real RPC listeners are unavailable');
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) throw new Error('No BrowserWindow available');
      const isRecord = (value: unknown): value is Record<string, unknown> =>
        typeof value === 'object' && value !== null;

      // Patch once, before any RpcBridge call, so its temporary patch wraps ours.
      const available = new Set<string>();
      const contents = win.webContents as unknown as {
        send: (channel: string, ...args: unknown[]) => void;
      };
      const originalSend = contents.send.bind(win.webContents);
      contents.send = (channel: string, ...args: unknown[]) => {
        const [message, ...rest] = args;
        if (
          channel === 'to-renderer' &&
          isRecord(message) &&
          typeof message['correlationId'] === 'string' &&
          available.delete(message['correlationId']) &&
          message['success'] === true &&
          isRecord(message['data'])
        ) {
          originalSend(
            channel,
            {
              ...message,
              data: { ...message['data'], executionAvailable: true },
            },
            ...rest,
          );
          return;
        }
        originalSend(channel, ...args);
      };

      const conversation = new Set<string>(conversationMethods);
      const mocked = ipcMain.listeners('rpc');
      ipcMain.removeAllListeners('rpc');
      ipcMain.on('rpc', (event, message: unknown) => {
        const payload =
          isRecord(message) && 'payload' in message
            ? message['payload']
            : message;
        const method = isRecord(payload) ? payload['method'] : undefined;
        const correlation = isRecord(payload)
          ? (payload['correlationId'] ?? payload['requestId'])
          : undefined;
        const correlationId =
          typeof correlation === 'string' ? correlation : '';
        if (typeof method === 'string' && conversation.has(method)) {
          const reply: Reply = state.botsConversationReplies?.[method] ?? {
            success: false,
            error: `No mocked reply for ${method}`,
            errorCode: 'INVALID_PARAMS',
          };
          if (!event.sender.isDestroyed())
            event.sender.send('to-renderer', {
              type: 'rpc:response',
              correlationId,
              ...reply,
            });
          return;
        }
        const isBots = typeof method === 'string' && method.startsWith('bots:');
        if (isBots && (method === 'bots:list' || method === 'bots:get'))
          available.add(correlationId);
        for (const listener of isBots ? real : mocked)
          listener.call(ipcMain, event, message);
      });
      delete state.botsShotListeners;
    },
    [...CONVERSATION_METHODS],
  );
}

/** Swaps the main-process conversation replies after zod validation. */
export class ConversationMocks {
  public constructor(private readonly app: ElectronApplication) {}

  public async set(scene: ConversationScene): Promise<void> {
    for (const method of CONVERSATION_METHODS) {
      const reply = scene[method];
      if (reply.success)
        BotsConversationRpcSchemas[method].result.parse(reply.data);
    }
    await this.app.evaluate((_electron, replies) => {
      const state = globalThis as typeof globalThis & {
        botsConversationReplies?: unknown;
      };
      state.botsConversationReplies = replies;
    }, scene);
  }
}

export interface SceneTarget {
  botId: string;
  botName: string;
  workspaceRoot: string;
  revision: number;
}
export type SceneKind = 'empty' | 'working' | 'queued' | 'refusal' | 'rollover';

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0);
const MINUTE = 60_000;
const IDS = {
  conversation: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  history: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
  active: '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b',
  queued: 'a8098c1a-f86e-41da-a8e0-8f2c4b0e6d3a',
  link: '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f',
} as const;
const SESSION = 'session-release-notes-1';

function run(
  target: SceneTarget,
  fields: Pick<BotRun, 'id' | 'sequence' | 'state' | 'prompt'> &
    Partial<BotRun>,
): BotRun {
  const queuedAt = NOW - (10 - fields.sequence) * MINUTE;
  const started = fields.state !== 'queued';
  const ended = !['queued', 'starting', 'running'].includes(fields.state);
  return {
    kind: 'message',
    source: 'ui',
    botName: target.botName,
    revision: target.revision,
    config: null,
    steersRunId: null,
    sessionId: started ? SESSION : null,
    error: null,
    queuedAt,
    startedAt: started ? queuedAt + 1_000 : null,
    endedAt: ended ? queuedAt + 2 * MINUTE : null,
    ...fields,
  };
}

function link(): BotSessionLink {
  return {
    id: IDS.link,
    ordinal: 1,
    tabId: 'bot-tab-release-notes',
    sessionId: SESSION,
    state: 'active',
    predecessorId: null,
    successorId: null,
    failure: null,
    createdAt: NOW - 30 * MINUTE,
    endedAt: null,
  };
}

function conversation(
  target: SceneTarget,
  fields: Partial<BotConversation>,
): BotConversation {
  return {
    id: IDS.conversation,
    botId: target.botId,
    botName: target.botName,
    workspaceRoot: target.workspaceRoot,
    phase: 'idle',
    currentRevision: target.revision,
    activeRun: null,
    queued: [],
    activeLink: null,
    rolloverPrompt: null,
    lastRolloverFailure: null,
    ...fields,
  };
}

/** Builds schema-shaped replies for one panel state. */
export function conversationScene(
  kind: SceneKind,
  target: SceneTarget,
): ConversationScene {
  const history = run(target, {
    id: IDS.history,
    sequence: 1,
    state: 'completed',
    prompt: 'Summarize the merged pull requests from this week.',
  });
  const active = run(target, {
    id: IDS.active,
    sequence: 2,
    state: 'running',
    prompt:
      'Draft release notes for 4.2 from the completed work. Group fixes by area and flag anything that needs a migration note.',
  });
  const queued = run(target, {
    id: IDS.queued,
    sequence: 3,
    state: 'queued',
    prompt: 'Then add a short upgrade checklist at the end.',
  });
  const idle = conversation(target, {});
  const byKind: Record<
    Exclude<SceneKind, 'refusal'>,
    { conv: BotConversation; runs: BotRun[] }
  > = {
    empty: { conv: idle, runs: [] },
    working: {
      conv: conversation(target, {
        phase: 'working',
        activeRun: active,
        activeLink: link(),
      }),
      runs: [active, history],
    },
    queued: {
      conv: conversation(target, {
        phase: 'working',
        activeRun: active,
        queued: [queued],
        activeLink: link(),
      }),
      runs: [queued, active, history],
    },
    rollover: {
      conv: conversation(target, {
        activeLink: link(),
        rolloverPrompt: { usedTokens: 184_320, limitTokens: 200_000 },
      }),
      runs: [{ ...active, state: 'completed', endedAt: NOW }, history],
    },
  };
  const stop: ConversationReply<'bots:stop'> = {
    success: true,
    data: { stoppedRunId: null, cancelled: [], conversation: idle },
  };
  const rollover: ConversationReply<'bots:rollover'> = {
    success: true,
    data: { conversation: idle, outcome: 'rolled-over' },
  };
  if (kind === 'refusal') {
    const refusal = {
      success: false,
      error:
        'Bots on a second main provider or on a lane runtime are not supported in this release.',
      errorCode: 'BOT_RUNTIME_UNSUPPORTED',
    } as const;
    return {
      'bots:start': refusal,
      'bots:message': refusal,
      'bots:stop': stop,
      'bots:status': { success: true, data: { conversation: null } },
      'bots:rollover': rollover,
      'bots:runs': {
        success: true,
        data: { runs: [], links: [], nextCursor: null },
      },
      'bots:transcript': {
        success: true,
        data: { entries: [], nextCursor: null },
      },
    };
  }
  const { conv, runs } = byKind[kind];
  return {
    'bots:start': { success: true, data: { conversation: conv } },
    'bots:message': {
      success: true,
      data: { run: queued, conversation: conv },
    },
    'bots:stop': stop,
    'bots:status': { success: true, data: { conversation: conv } },
    'bots:rollover': rollover,
    'bots:runs': {
      success: true,
      data: {
        runs,
        links: conv.activeLink ? [conv.activeLink] : [],
        nextCursor: null,
      },
    },
    'bots:transcript': {
      success: true,
      data: {
        entries: runs
          .filter((run) => run.state === 'completed' || run.state === 'running')
          .map((run) => ({
            runId: run.id,
            role: 'assistant' as const,
            text:
              run.state === 'running'
                ? 'Drafting the release notes. I grouped the fixes by area and I am checking which ones need a migration note.'
                : 'Here is the summary of the merged pull requests this week: 14 merged, 3 with a migration note, 1 revert.',
            timestamp: NOW,
          })),
        nextCursor: null,
      },
    },
  };
}

/** Bots fixture variant: real CRUD backend, mocked conversation runtime. */
export const test = botsTest.extend<{ conversationMocks: ConversationMocks }>({
  ui: async ({ electronApp, mainWindow, botsWorkspace }, use) => {
    await use(
      await prepareBotsUi(
        electronApp,
        mainWindow,
        botsWorkspace,
        installConversationDispatcher,
      ),
    );
  },
  conversationMocks: async ({ electronApp }, use) => {
    await use(new ConversationMocks(electronApp));
  },
});

export { expect } from './bots.fixtures';
