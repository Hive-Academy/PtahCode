import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  BotDomainError,
  botRecordState,
  type BotApplicationService,
  type BotConversationService,
  type BotExecutionAvailabilityPredicate,
  type BotWorkspaceAuthorizationPort,
} from '@ptah-extension/bots';
import {
  BotsConversationRpcSchemas,
  BotsRpcSchemas,
  type BotRunChannel,
  type BotRunSource,
  type BotsBotChangedEvent,
  type BotsWriteResult,
  type RpcMethodName,
} from '@ptah-extension/shared';
import { RpcUserError, type Logger } from '@ptah-extension/vscode-core';
import { BotWorkspaceAuthorizer } from '../bots/bot-workspace-authorizer';
import type { BotTranscriptReaderPort } from '../bots/bot-transcript-reader';

/** Supplied by each composition root; resolution must remain request-time. */
export type BotApplicationResolver = () => BotApplicationService;

/** Supplied by each composition root; resolution must remain request-time. */
export type BotConversationResolver = () => BotConversationService;

/** Supplied by each composition root; resolution must remain request-time. */
export type BotTranscriptReaderResolver = () => BotTranscriptReaderPort;

/** Host composition source attached to RPC-initiated bot turns. */
export type BotConversationRpcSource = Extract<BotRunSource, 'ui' | 'cli'>;

export interface BotsRpcHandlerOptions {
  readonly resolveConversation?: BotConversationResolver;
  readonly resolveTranscript?: BotTranscriptReaderResolver;
  readonly source?: BotConversationRpcSource;
  readonly workspaceAuthorization?: BotWorkspaceAuthorizationPort;
  readonly executionAvailable?: BotExecutionAvailabilityPredicate;
  /** Called after each successful change of an existing bot record. */
  readonly onBotChanged?: (event: BotsBotChangedEvent) => void;
}

type BotsCrudMethod = keyof typeof BotsRpcSchemas;
type BotsConversationMethod = keyof typeof BotsConversationRpcSchemas;

function toBotChange({ record }: BotsWriteResult): BotsBotChangedEvent {
  return { botId: record.id, state: botRecordState(record) };
}

function isConversationMethod(
  method: BotsCrudMethod | BotsConversationMethod,
): method is BotsConversationMethod {
  return Object.hasOwn(BotsConversationRpcSchemas, method);
}

export class BotsRpcHandlers {
  private registered = false;
  private readonly resolveConversation?: BotConversationResolver;
  private readonly resolveTranscript?: BotTranscriptReaderResolver;
  private readonly source: BotConversationRpcSource;
  private readonly workspaceAuthorization: BotWorkspaceAuthorizationPort;
  private readonly executionAvailable?: BotExecutionAvailabilityPredicate;
  private readonly onBotChanged?: (event: BotsBotChangedEvent) => void;

  private static readonly EXECUTION_METHODS: ReadonlySet<BotsConversationMethod> =
    new Set(['bots:start', 'bots:message', 'bots:rollover']);

  static readonly METHODS = [
    'bots:list',
    'bots:get',
    'bots:create',
    'bots:update',
    'bots:set-enabled',
    'bots:archive',
    'bots:restore',
    'bots:delete',
    'bots:preview-import',
    'bots:upload-avatar',
    'bots:get-avatar',
    'bots:start',
    'bots:message',
    'bots:stop',
    'bots:status',
    'bots:rollover',
    'bots:runs',
    'bots:transcript',
    'bots:open',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    private readonly rpcHandler: {
      registerMethod(
        name: string,
        handler: (params: unknown) => Promise<unknown>,
      ): void;
    },
    private readonly resolveApplication: BotApplicationResolver,
    private readonly workspace: Pick<IWorkspaceProvider, 'getWorkspaceFolders'>,
    private readonly logger: Pick<Logger, 'error'>,
    options: BotsRpcHandlerOptions = {},
  ) {
    this.resolveConversation = options.resolveConversation;
    this.resolveTranscript = options.resolveTranscript;
    this.source = options.source ?? 'ui';
    this.workspaceAuthorization =
      options.workspaceAuthorization ?? new BotWorkspaceAuthorizer(workspace);
    this.executionAvailable = options.executionAvailable;
    this.onBotChanged = options.onBotChanged;
  }

  register(): void {
    if (this.registered) return;
    for (const method of BotsRpcHandlers.METHODS) {
      this.rpcHandler.registerMethod(method, (raw: unknown) =>
        this.call(method, raw),
      );
    }
    this.registered = true;
  }

  private async call(
    method: (typeof BotsRpcHandlers.METHODS)[number],
    raw: unknown,
  ): Promise<unknown> {
    if (method === 'bots:transcript') {
      return this.callTranscript(raw);
    }
    if (isConversationMethod(method)) {
      return this.callConversation(method, raw);
    }
    const parsed = BotsRpcSchemas[method].params.safeParse(raw);
    if (!parsed.success) {
      throw new RpcUserError('Invalid bot parameters.', 'INVALID_PARAMS');
    }
    let app: BotApplicationService;
    try {
      app = this.resolveApplication();
    } catch {
      // DI errors can contain host paths and token names. Never expose them.
      throw new RpcUserError(
        'Bot storage is unavailable.',
        'PERSISTENCE_UNAVAILABLE',
      );
    }
    try {
      const roots = this.workspace.getWorkspaceFolders();
      const params = parsed.data;
      let result: unknown;
      let change: BotsBotChangedEvent | null = null;
      switch (method) {
        case 'bots:list':
          result = await app.list(params);
          break;
        case 'bots:get':
          result = await app.get(params, roots);
          break;
        case 'bots:create':
          result = await app.create(params, roots[0]);
          break;
        case 'bots:update': {
          const written = await app.update(params, roots);
          result = written;
          change = toBotChange(written);
          break;
        }
        case 'bots:set-enabled': {
          const written = await app.setEnabled(params, roots);
          result = written;
          change = toBotChange(written);
          break;
        }
        case 'bots:archive': {
          const written = await app.archive(params, roots);
          result = written;
          change = toBotChange(written);
          break;
        }
        case 'bots:restore': {
          const written = await app.restore(params, roots);
          result = written;
          change = toBotChange(written);
          break;
        }
        case 'bots:delete': {
          const deleted = await app.delete(params, roots);
          result = deleted;
          change = { botId: deleted.id, state: 'deleted' };
          break;
        }
        case 'bots:preview-import':
          result = await app.previewImport(params);
          break;
        case 'bots:upload-avatar':
          result = await app.uploadAvatar(params);
          break;
        case 'bots:get-avatar':
          result = await app.getAvatar(params, roots);
          break;
      }
      // Before the reply check: the write is stored even if that check fails.
      if (change) this.reportBotChange(change);
      return BotsRpcSchemas[method].result.parse(result);
    } catch (error: unknown) {
      this.rethrowMappedError(error);
    }
  }

  /** The write is stored: a failing listener must not fail the request. */
  private reportBotChange(change: BotsBotChangedEvent): void {
    try {
      this.onBotChanged?.(change);
    } catch (error: unknown) {
      // degradation-audit: reported - the bot record is stored; a bots:status read repairs the lost push
      this.logger.error(
        'Bot change listener failed',
        error instanceof Error ? error : { error },
      );
    }
  }

  private async callConversation(
    method: Exclude<BotsConversationMethod, 'bots:transcript'>,
    raw: unknown,
  ): Promise<unknown> {
    const parsed = BotsConversationRpcSchemas[method].params.safeParse(raw);
    if (!parsed.success) {
      throw new RpcUserError('Invalid bot parameters.', 'INVALID_PARAMS');
    }
    let conversation: BotConversationService;
    try {
      if (!this.resolveConversation) {
        throw new Error('Bot conversation service is unavailable.');
      }
      conversation = this.resolveConversation();
    } catch {
      // DI errors can contain host paths and token names. Never expose them.
      throw new RpcUserError(
        'Bot storage is unavailable.',
        'PERSISTENCE_UNAVAILABLE',
      );
    }
    try {
      const workspaceRoot = await this.authorizeWorkspace(
        parsed.data.workspaceRoot,
      );
      if (BotsRpcHandlers.EXECUTION_METHODS.has(method)) {
        this.assertExecutionAvailable();
      }
      const authorizedParams = { ...parsed.data, workspaceRoot };
      let result: unknown;
      switch (method) {
        case 'bots:start':
          result = await conversation.start(authorizedParams);
          break;
        case 'bots:open':
          // Creates the conversation and its active link with a tab id in
          // one transaction, so the tab has a stored identity (I2) before
          // it accepts input. Starts no run.
          result = await conversation.open(authorizedParams);
          break;
        case 'bots:message':
          result = await conversation.message(
            authorizedParams,
            this.source,
            this.messageChannel(
              'voice' in authorizedParams && authorizedParams.voice === true,
            ),
          );
          break;
        case 'bots:stop':
          result = await conversation.stop(authorizedParams);
          break;
        case 'bots:status':
          result = await conversation.status(authorizedParams);
          break;
        case 'bots:rollover':
          result = await conversation.rollover(authorizedParams);
          break;
        case 'bots:runs':
          result = await conversation.runs(authorizedParams);
          break;
      }
      return BotsConversationRpcSchemas[method].result.parse(result);
    } catch (error: unknown) {
      this.rethrowMappedError(error);
    }
  }

  private async callTranscript(raw: unknown): Promise<unknown> {
    const parsed =
      BotsConversationRpcSchemas['bots:transcript'].params.safeParse(raw);
    if (!parsed.success) {
      throw new RpcUserError('Invalid bot parameters.', 'INVALID_PARAMS');
    }
    let reader: BotTranscriptReaderPort;
    try {
      if (!this.resolveTranscript) {
        throw new Error('Bot transcript reader is unavailable.');
      }
      reader = this.resolveTranscript();
    } catch {
      // DI errors can contain host paths and token names. Never expose them.
      throw new RpcUserError(
        'Bot storage is unavailable.',
        'PERSISTENCE_UNAVAILABLE',
      );
    }
    try {
      const workspaceRoot = await this.authorizeWorkspace(
        parsed.data.workspaceRoot,
      );
      const result = await reader.readTranscript({
        ...parsed.data,
        workspaceRoot,
      });
      return BotsConversationRpcSchemas['bots:transcript'].result.parse(result);
    } catch (error: unknown) {
      this.rethrowMappedError(error);
    }
  }

  /**
   * Channel of a bot message, set by this host composition: the CLI records
   * `cli`; the desktop records `tab`, or `voice` for a voice send.
   */
  private messageChannel(voice: boolean): BotRunChannel {
    if (this.source === 'cli') return 'cli';
    return voice ? 'voice' : 'tab';
  }

  private assertExecutionAvailable(): void {
    if (!this.checkExecutionAvailable()) {
      throw new BotDomainError(
        'PROVIDER_SESSION_UNAVAILABLE',
        'Bot execution is unavailable.',
      );
    }
  }

  private checkExecutionAvailable(): boolean {
    if (this.executionAvailable) {
      return this.executionAvailable();
    }
    let app: BotApplicationService;
    try {
      app = this.resolveApplication();
    } catch {
      // DI errors can contain host paths and token names. Never expose them.
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot storage is unavailable.',
      );
    }
    return typeof app.isExecutionAvailable === 'function'
      ? app.isExecutionAvailable()
      : true;
  }

  private async authorizeWorkspace(workspaceRoot: string): Promise<string> {
    try {
      return await this.workspaceAuthorization.authorize(workspaceRoot);
    } catch (error: unknown) {
      if (error instanceof BotDomainError) throw error;
      throw new BotDomainError(
        'UNAUTHORIZED_WORKSPACE',
        'Workspace is not authorized.',
      );
    }
  }

  private rethrowMappedError(error: unknown): never {
    if (error instanceof BotDomainError) {
      // Only fixed messages cross RPC: domain details may contain host paths.
      const message =
        error.code === 'PERSISTENCE_UNAVAILABLE'
          ? 'Bot storage is unavailable.'
          : error.code === 'PROVIDER_SESSION_UNAVAILABLE'
            ? 'Bot execution is unavailable.'
            : 'Bot request was refused.';
      throw new RpcUserError(message, error.code);
    }
    this.logger.error(
      'Bot RPC request failed',
      error instanceof Error ? error : { error },
    );
    // RpcHandler reports generic internal failures without exposing the original details.
    throw new Error('Bot request failed.', { cause: error });
  }
}
