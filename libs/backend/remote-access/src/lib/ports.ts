import {
  MESSAGE_TYPES,
  type RpcUserErrorCode,
  type RemoteAccessPushType,
  type RemoteAccessPushPayload,
} from '@ptah-extension/shared';

export interface Clock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): NodeJS.Timeout;
  clearTimeout(timer: NodeJS.Timeout): void;
  setInterval(callback: () => void, intervalMs: number): NodeJS.Timeout;
  clearInterval(timer: NodeJS.Timeout): void;
}

export type RemoteMessageSource = {
  kind: 'remote';
  deviceId: string;
  clientId: string;
};
export type MessageSource =
  { kind: 'desktop' } | { kind: 'display' } | RemoteMessageSource;

export interface RpcCall {
  method: string;
  params: unknown;
  correlationId: string;
}
export interface RpcResponseEnvelope {
  type: 'rpc:response';
  correlationId: string;
  success: boolean;
  data?: unknown;
  error?: string;
  errorCode?: RpcUserErrorCode;
  cause?: unknown;
  blockingCell?: unknown;
}

/** The gateway receives a host-generated correlation ID. */
export interface RemoteRendererGateway {
  dispatchRpc(
    call: RpcCall,
    source: RemoteMessageSource,
  ): Promise<RpcResponseEnvelope>;
  dispatchFireAndForget(
    type: RemoteFireAndForgetType,
    message: Record<string, unknown>,
    source: RemoteMessageSource,
  ): Promise<void>;
  readStartupConfig(): RemoteStartupConfig;
}

/** Implemented by RemoteClientHub; installed into IpcBridge.setRemotePushSink. Delivery must be nonblocking, leave messages intact and never throw. */
export interface RemotePushSink {
  deliver(message: unknown): void;
  hasLiveClients(): boolean;
}

export const REMOTE_FIRE_AND_FORGET_TYPES = [
  MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
  MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
  MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE,
  MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE,
] as const;
export type RemoteFireAndForgetType =
  (typeof REMOTE_FIRE_AND_FORGET_TYPES)[number];

/** Desktop-only path (admin notifications): ipcBridge.sendToRenderer with a remoteAccess:* type. */
export interface DesktopNotifier {
  notify(type: RemoteAccessPushType, payload: RemoteAccessPushPayload): void;
}

export interface RemoteAccessPlatform {
  readonly userDataDir: string;
  readonly rendererDir: string;
  readonly assetsDir: string;
  readonly isDevInstance: boolean;
  readonly osPlatform: NodeJS.Platform;
  isRoot(): boolean;
  onSystemResume(listener: () => void): { dispose(): void };
  readonly clock: Clock;
}

export interface RemoteStartupConfig {
  workspaceRoot: string;
  workspaceName: string;
  platform: NodeJS.Platform;
  initialView: string | null;
  zoneChangeDetectionFallback: boolean;
  isDevInstance: boolean;
}
