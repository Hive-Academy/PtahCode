import 'reflect-metadata';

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

jest.mock('node:fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    access: jest.fn(async () => undefined),
  };
});

import { EventEmitter } from 'node:events';
import { container as rootContainer } from 'tsyringe';
import { AGENT_GENERATION_TOKENS } from '@ptah-extension/agent-generation';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  BindingId,
  ConversationKey,
  ConversationTurnTracker,
  GATEWAY_TOKENS,
  type ConversationStore,
  type GatewayBinding,
  type GatewayConversation,
  type GatewayInboundEvent,
  type GatewayMessageId,
} from '@ptah-extension/messaging-gateway';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { SETTINGS_TOKENS } from '@ptah-extension/settings-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  GATEWAY_BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
  GatewayChatBridge,
  type GatewayBotSessionOwnershipGuard,
} from './gateway-chat-bridge';
import { GATEWAY_CHAT_BRIDGE_TOKENS } from './di/tokens';
import { registerGatewayChatBridge } from './di/register';

class FakeGateway extends EventEmitter {
  readonly markInboundTurnState = jest.fn();
  readonly appendOutboundChunk = jest.fn();
  readonly drainOutbound = jest.fn().mockResolvedValue(undefined);
  readonly discardOutbound = jest.fn();
  readonly completeOutboundTurn = jest.fn().mockResolvedValue(undefined);
  readonly recordTurnOutcome = jest.fn();
  readonly sendTyping = jest.fn().mockResolvedValue(undefined);
  readonly sendNotice = jest.fn().mockResolvedValue(undefined);
  readonly claimInterruptedInboundTurns = jest.fn().mockReturnValue([]);
}

function makeInboundEvent(
  ptahSessionId: string | null = '11111111-1111-4111-8111-111111111111',
): GatewayInboundEvent {
  const bindingId = BindingId.create('binding-1');
  const conversationId = 42 as unknown as GatewayConversation['id'];
  const binding: GatewayBinding = {
    id: bindingId,
    platform: 'discord',
    externalChatId: 'chat-1',
    allowListId: null,
    displayName: 'Discord',
    approvalStatus: 'approved',
    ptahSessionId,
    workspaceRoot: '/ws/proj',
    pairingCode: null,
    createdAt: 1,
    approvedAt: 1,
    lastActiveAt: 1,
  };
  const conversation: GatewayConversation = {
    id: conversationId,
    bindingId,
    externalConversationId: 'conv-1',
    ptahSessionId,
    workspaceRoot: '/ws/proj',
    createdAt: 1,
    lastActiveAt: 1,
  };
  return {
    messageId: 'msg-1' as unknown as GatewayMessageId,
    binding,
    conversation,
    message: {
      platform: 'discord',
      externalChatId: 'chat-1',
      externalMsgId: 'ext-1',
      body: 'Continue this bot session',
      userAuthoredText: 'Continue this bot session',
      conversationKey: ConversationKey.for('discord', 'chat-1'),
    },
  };
}

function createHarness(guard?: GatewayBotSessionOwnershipGuard) {
  const gateway = new FakeGateway();
  const conversations = {
    setPtahSessionId: jest.fn(),
  } as unknown as ConversationStore;
  const agentAdapter = {
    startChatSession: jest.fn(),
    resumeSession: jest.fn(),
    isSessionActive: jest.fn().mockReturnValue(false),
    setSessionPermissionLevel: jest.fn().mockResolvedValue(undefined),
    endSession: jest.fn(),
  };
  const workspace = {
    getWorkspaceRoot: jest.fn().mockReturnValue('/ws/proj'),
    getWorkspaceFolders: jest.fn().mockReturnValue(['/ws/proj']),
    getConfiguration: jest.fn((_s: string, _k: string, def?: unknown) => def),
  };
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  };
  const modelSettings = {
    selectedModel: { get: jest.fn().mockReturnValue('claude-sonnet-4-6') },
  };
  const codeExecutionMcp = {
    getPort: jest.fn().mockReturnValue(null),
    ensureRegisteredForSubagents: jest
      .fn()
      .mockResolvedValue({ registered: true }),
  };
  const enhancedPromptsService = {
    getEnhancedPromptContent: jest.fn().mockResolvedValue(null),
  };
  const turnTracker = new ConversationTurnTracker();
  const permissionHandler = {
    onPromptLifecycle: jest.fn(() => () => undefined),
  };
  const providerProfileResolver = {
    resolveStoredModel: jest.fn(
      (_p: string, model: string) => model || 'default',
    ),
    resolveProviderProfileForWorkspace: jest.fn().mockResolvedValue(undefined),
    resolveExecutionProfile: jest.fn().mockResolvedValue({
      runtime: 'claude-sdk',
      model: 'claude-sonnet-4-6',
      providerProfile: undefined,
    }),
  };

  const ctorArgs = [
    logger,
    gateway,
    conversations,
    agentAdapter,
    workspace,
    modelSettings,
    codeExecutionMcp,
    enhancedPromptsService,
    turnTracker,
    permissionHandler,
    providerProfileResolver,
    undefined,
    undefined,
    undefined,
    undefined,
    guard,
  ] as unknown as ConstructorParameters<typeof GatewayChatBridge>;

  const bridge = new GatewayChatBridge(...ctorArgs);
  return {
    bridge,
    gateway,
    conversations,
    agentAdapter,
    workspace,
    logger,
    modelSettings,
    codeExecutionMcp,
    enhancedPromptsService,
    turnTracker,
    permissionHandler,
    providerProfileResolver,
  };
}

async function flushTurns(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('GatewayChatBridge bot session ownership guard', () => {
  it('refuses a gateway message targeting a bot-owned session with BOT_SESSION_OWNED without starting, continuing, or ending it', async () => {
    const assertNotBotOwned = jest.fn(async () => {
      throw Object.assign(
        new Error(
          'This session belongs to a bot conversation and cannot be modified from ordinary chat.',
        ),
        { errorCode: 'BOT_SESSION_OWNED' },
      );
    });
    const h = createHarness({ assertNotBotOwned });
    h.bridge.start();
    const event = makeInboundEvent('bot-sdk-session-1');
    h.gateway.emit('inbound', event);

    await flushTurns();
    h.bridge.stop();

    expect(assertNotBotOwned).toHaveBeenCalledWith({
      sessionId: 'bot-sdk-session-1',
      tabId: 'gw-42',
    });
    expect(h.agentAdapter.startChatSession).not.toHaveBeenCalled();
    expect(h.agentAdapter.resumeSession).not.toHaveBeenCalled();
    expect(h.agentAdapter.endSession).not.toHaveBeenCalled();
    expect(h.gateway.markInboundTurnState).toHaveBeenCalledWith(
      event.messageId,
      'running',
    );
    expect(h.gateway.markInboundTurnState).toHaveBeenCalledWith(
      event.messageId,
      'failed',
    );
    expect(h.gateway.recordTurnOutcome).toHaveBeenCalledWith('discord', {
      ok: false,
      reason: 'BOT_SESSION_OWNED',
    });
    expect(h.gateway.appendOutboundChunk).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'discord',
        externalChatId: 'chat-1',
      }),
      'This session belongs to a bot conversation and cannot be modified from the gateway.',
    );
  });

  it('refuses every inbound turn when built without the ownership guard', async () => {
    const h = createHarness();
    h.bridge.start();
    const event = makeInboundEvent('ordinary-session');
    h.gateway.emit('inbound', event);

    await flushTurns();
    h.bridge.stop();

    expect(h.agentAdapter.startChatSession).not.toHaveBeenCalled();
    expect(h.agentAdapter.resumeSession).not.toHaveBeenCalled();
    expect(h.gateway.recordTurnOutcome).toHaveBeenCalledWith('discord', {
      ok: false,
      reason: 'BOT_POLICY_UNAVAILABLE',
    });
  });

  it('fails resolution when the composition has no ownership guard', () => {
    const c = rootContainer.createChildContainer();
    const h = createHarness();
    c.registerInstance(TOKENS.LOGGER, h.logger as unknown as Logger);
    c.registerInstance(GATEWAY_TOKENS.GATEWAY_SERVICE, h.gateway);
    c.registerInstance(
      GATEWAY_TOKENS.GATEWAY_CONVERSATION_STORE,
      h.conversations,
    );
    c.registerInstance(TOKENS.AGENT_ADAPTER, h.agentAdapter);
    c.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, h.workspace);
    c.registerInstance(SETTINGS_TOKENS.MODEL_SETTINGS, h.modelSettings);
    c.registerInstance(TOKENS.CODE_EXECUTION_MCP, h.codeExecutionMcp);
    c.registerInstance(
      AGENT_GENERATION_TOKENS.ENHANCED_PROMPTS_SERVICE,
      h.enhancedPromptsService,
    );
    c.registerInstance(GATEWAY_TOKENS.GATEWAY_TURN_TRACKER, h.turnTracker);
    c.registerInstance(SDK_TOKENS.SDK_PERMISSION_HANDLER, h.permissionHandler);
    c.registerInstance(
      AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
      h.providerProfileResolver,
    );
    registerGatewayChatBridge(c);

    expect(() =>
      c.resolve<GatewayChatBridge>(
        GATEWAY_CHAT_BRIDGE_TOKENS.GATEWAY_CHAT_BRIDGE,
      ),
    ).toThrow();
  });

  it('fails closed when ownership verification throws BOT_POLICY_UNAVAILABLE', async () => {
    const assertNotBotOwned = jest.fn(async () => {
      throw Object.assign(
        new Error('Bot session ownership could not be verified.'),
        { errorCode: 'BOT_POLICY_UNAVAILABLE' },
      );
    });
    const h = createHarness({ assertNotBotOwned });
    h.bridge.start();
    const event = makeInboundEvent('bot-sdk-session-2');
    h.gateway.emit('inbound', event);

    await flushTurns();
    h.bridge.stop();

    expect(h.agentAdapter.startChatSession).not.toHaveBeenCalled();
    expect(h.agentAdapter.resumeSession).not.toHaveBeenCalled();
    expect(h.agentAdapter.endSession).not.toHaveBeenCalled();
    expect(h.gateway.recordTurnOutcome).toHaveBeenCalledWith('discord', {
      ok: false,
      reason: 'BOT_POLICY_UNAVAILABLE',
    });
    expect(h.gateway.markInboundTurnState).toHaveBeenCalledWith(
      event.messageId,
      'failed',
    );
  });

  it('resolves the ownership guard from DI via GATEWAY_BOT_SESSION_OWNERSHIP_GUARD_TOKEN', async () => {
    const c = rootContainer.createChildContainer();
    const h = createHarness();
    const assertNotBotOwned = jest.fn(async () => {
      throw Object.assign(new Error('Bot owned'), {
        errorCode: 'BOT_SESSION_OWNED',
      });
    });

    c.registerInstance(TOKENS.LOGGER, h.logger as unknown as Logger);
    c.registerInstance(GATEWAY_TOKENS.GATEWAY_SERVICE, h.gateway);
    c.registerInstance(
      GATEWAY_TOKENS.GATEWAY_CONVERSATION_STORE,
      h.conversations,
    );
    c.registerInstance(TOKENS.AGENT_ADAPTER, h.agentAdapter);
    c.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, h.workspace);
    c.registerInstance(SETTINGS_TOKENS.MODEL_SETTINGS, h.modelSettings);
    c.registerInstance(TOKENS.CODE_EXECUTION_MCP, h.codeExecutionMcp);
    c.registerInstance(
      AGENT_GENERATION_TOKENS.ENHANCED_PROMPTS_SERVICE,
      h.enhancedPromptsService,
    );
    c.registerInstance(GATEWAY_TOKENS.GATEWAY_TURN_TRACKER, h.turnTracker);
    c.registerInstance(SDK_TOKENS.SDK_PERMISSION_HANDLER, h.permissionHandler);
    c.registerInstance(
      AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
      h.providerProfileResolver,
    );
    c.registerInstance(GATEWAY_BOT_SESSION_OWNERSHIP_GUARD_TOKEN, {
      assertNotBotOwned,
    });
    registerGatewayChatBridge(c);

    const bridge = c.resolve<GatewayChatBridge>(
      GATEWAY_CHAT_BRIDGE_TOKENS.GATEWAY_CHAT_BRIDGE,
    );
    bridge.start();
    h.gateway.emit('inbound', makeInboundEvent('bot-sdk-session-di'));
    await flushTurns();
    bridge.stop();

    expect(assertNotBotOwned).toHaveBeenCalledWith({
      sessionId: 'bot-sdk-session-di',
      tabId: 'gw-42',
    });
    expect(h.agentAdapter.resumeSession).not.toHaveBeenCalled();
    expect(h.gateway.recordTurnOutcome).toHaveBeenCalledWith('discord', {
      ok: false,
      reason: 'BOT_SESSION_OWNED',
    });
    await c.dispose();
  });

  it('continues normal gateway turns when the ownership guard allows the session', async () => {
    const assertNotBotOwned = jest.fn(async () => undefined);
    const h = createHarness({ assertNotBotOwned });
    async function* fakeStream() {
      yield {
        eventType: 'message_start',
        messageId: 'm-1',
        role: 'assistant',
      };
      yield {
        eventType: 'text_delta',
        messageId: 'm-1',
        delta: 'Hello from ordinary session',
      };
    }
    h.agentAdapter.resumeSession.mockResolvedValue(fakeStream());

    h.bridge.start();
    const event = makeInboundEvent('11111111-1111-4111-8111-111111111111');
    h.gateway.emit('inbound', event);

    await flushTurns();
    h.bridge.stop();

    expect(assertNotBotOwned).toHaveBeenCalledWith({
      sessionId: '11111111-1111-4111-8111-111111111111',
      tabId: 'gw-42',
    });
    expect(h.agentAdapter.resumeSession).toHaveBeenCalledTimes(1);
    expect(h.gateway.markInboundTurnState).toHaveBeenCalledWith(
      event.messageId,
      'done',
    );
  });
});
