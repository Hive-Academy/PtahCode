import { Injectable, inject } from '@angular/core';
import { ClaudeRpcService, type RpcResult } from '@ptah-extension/core';
import {
  CHAT_ADMISSION_RPC_TIMEOUT_MS,
  type BotAvatarGetResult,
  type BotAvatarUploadResult,
  type BotsConversationRpcMethods,
  type BotsDeleteResult,
  type BotsGetResult,
  type BotsListResult,
  type BotsMessageResult,
  type BotsPreviewImportResult,
  type BotsRolloverResult,
  type BotsRpcMethods,
  type BotsRunsResult,
  type BotsStartResult,
  type BotsStatusResult,
  type BotsStopResult,
  type BotsTranscriptResult,
  type BotsWriteResult,
} from '@ptah-extension/shared';

/** Renderer timeout for rollover (exceeds the 180 s host rollover + 120 s summary budget). */
export const BOT_ROLLOVER_RPC_TIMEOUT_MS = 210_000;

/** Typed transport facade. Returns RpcResult unchanged so errorCode stays available. */
@Injectable({ providedIn: 'root' })
export class BotsClient {
  private readonly rpc = inject(ClaudeRpcService);

  // Wire inputs preserve schema defaults; ID-based calls rely on host workspace context.
  public list(
    params: BotsRpcMethods['bots:list']['params'],
  ): Promise<RpcResult<BotsListResult>> {
    return this.rpc.call('bots:list', params);
  }

  public get(
    params: BotsRpcMethods['bots:get']['params'],
  ): Promise<RpcResult<BotsGetResult>> {
    return this.rpc.call('bots:get', params);
  }

  public create(
    params: BotsRpcMethods['bots:create']['params'],
  ): Promise<RpcResult<BotsWriteResult>> {
    return this.rpc.call('bots:create', params);
  }

  public update(
    params: BotsRpcMethods['bots:update']['params'],
  ): Promise<RpcResult<BotsWriteResult>> {
    return this.rpc.call('bots:update', params);
  }

  public setEnabled(
    params: BotsRpcMethods['bots:set-enabled']['params'],
  ): Promise<RpcResult<BotsWriteResult>> {
    return this.rpc.call('bots:set-enabled', params);
  }

  public archive(
    params: BotsRpcMethods['bots:archive']['params'],
  ): Promise<RpcResult<BotsWriteResult>> {
    return this.rpc.call('bots:archive', params);
  }

  public restore(
    params: BotsRpcMethods['bots:restore']['params'],
  ): Promise<RpcResult<BotsWriteResult>> {
    return this.rpc.call('bots:restore', params);
  }

  public delete(
    params: BotsRpcMethods['bots:delete']['params'],
  ): Promise<RpcResult<BotsDeleteResult>> {
    return this.rpc.call('bots:delete', params);
  }

  public previewImport(
    params: BotsRpcMethods['bots:preview-import']['params'],
  ): Promise<RpcResult<BotsPreviewImportResult>> {
    return this.rpc.call('bots:preview-import', params);
  }

  public uploadAvatar(
    params: BotsRpcMethods['bots:upload-avatar']['params'],
  ): Promise<RpcResult<BotAvatarUploadResult>> {
    return this.rpc.call('bots:upload-avatar', params);
  }

  public getAvatar(
    params: BotsRpcMethods['bots:get-avatar']['params'],
  ): Promise<RpcResult<BotAvatarGetResult>> {
    return this.rpc.call('bots:get-avatar', params);
  }

  public start(
    params: BotsConversationRpcMethods['bots:start']['params'],
  ): Promise<RpcResult<BotsStartResult>> {
    return this.rpc.call('bots:start', params, {
      timeout: CHAT_ADMISSION_RPC_TIMEOUT_MS,
    });
  }

  public message(
    params: BotsConversationRpcMethods['bots:message']['params'],
  ): Promise<RpcResult<BotsMessageResult>> {
    return this.rpc.call('bots:message', params, {
      timeout: CHAT_ADMISSION_RPC_TIMEOUT_MS,
    });
  }

  public stop(
    params: BotsConversationRpcMethods['bots:stop']['params'],
  ): Promise<RpcResult<BotsStopResult>> {
    return this.rpc.call('bots:stop', params);
  }

  public status(
    params: BotsConversationRpcMethods['bots:status']['params'],
  ): Promise<RpcResult<BotsStatusResult>> {
    return this.rpc.call('bots:status', params);
  }

  public rollover(
    params: BotsConversationRpcMethods['bots:rollover']['params'],
  ): Promise<RpcResult<BotsRolloverResult>> {
    return this.rpc.call('bots:rollover', params, {
      timeout: BOT_ROLLOVER_RPC_TIMEOUT_MS,
    });
  }

  public runs(
    params: BotsConversationRpcMethods['bots:runs']['params'],
  ): Promise<RpcResult<BotsRunsResult>> {
    return this.rpc.call('bots:runs', params);
  }

  public transcript(
    params: BotsConversationRpcMethods['bots:transcript']['params'],
  ): Promise<RpcResult<BotsTranscriptResult>> {
    return this.rpc.call('bots:transcript', params);
  }
}
