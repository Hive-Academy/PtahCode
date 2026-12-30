import { z } from 'zod';
import type { MESSAGE_TYPES } from '../messages/message-constants';
import type { RpcMethodName } from '../rpc.types';

export const REMOTE_ACCESS_RPC_PREFIX = 'remoteAccess:';
export const REMOTE_ACCESS_RPC_METHOD_NAMES = [
  'remoteAccess:getStatus',
  'remoteAccess:enable',
  'remoteAccess:disable',
  'remoteAccess:createPairingCode',
  'remoteAccess:cancelPairingCode',
  'remoteAccess:resumePairing',
  'remoteAccess:signOutAllDevices',
  'remoteAccess:setManualOrigin',
  'remoteAccess:recheckManualMapping',
  'remoteAccess:confirmManualMappingTarget',
] as const;
export type RemoteAccessRpcMethodName =
  (typeof REMOTE_ACCESS_RPC_METHOD_NAMES)[number];

export interface RemoteCapabilitySnapshot {
  /** 2: the host lets a device reach Full Auto and "always allow". */
  readonly v: 2;
  readonly unavailable: readonly {
    method: RpcMethodName;
    reason: 'host-only' | 'desktop-admin' | 'browser-fallback';
    fallback?: 'upload' | 'download' | 'new-tab' | 'known-workspaces';
  }[];
  readonly permissionCeiling: 'yolo';
  readonly alwaysAllow: true;
}

/**
 * Single source of truth for the RPC methods with a browser-side fallback
 * (`remote-fallback` + `via: 'browser'` in the backend's remote capability
 * registry). The backend registry test and the frontend's degraded-snapshot
 * fallback both import this instead of re-listing the method names, so the
 * two cannot silently drift apart.
 */
export const BROWSER_FALLBACK_METHOD_NAMES = [
  'file:save-dialog',
  'workspace:addFolder',
  'file:pick',
  'file:pick-images',
  'artifacts:openLink',
] as const satisfies readonly RpcMethodName[];
export type BrowserFallbackMethodName =
  (typeof BROWSER_FALLBACK_METHOD_NAMES)[number];

export type RemoteAccessState =
  | 'stopped'
  | 'checking'
  | 'local-only'
  | 'tailnet-available'
  | 'exposure-unresolved'
  | 'blocked';
export type SignOutReason =
  | 'manual'
  | 'foreign-handler'
  | 'origin-changed'
  | 'remote-access-off'
  | 'port-held'
  | 'pending-marker'
  | 'manual-origin-changed'
  | 'trust-metadata-lost'
  | 'store-reset';
export type TailscaleState =
  | 'not-installed'
  | 'version-too-old'
  | 'unknown'
  | 'not-running'
  | 'logged-out'
  | 'needs-machine-auth'
  | 'https-disabled'
  | 'permission-denied'
  | 'ready';

export type StartupCause =
  | { kind: 'port-in-use'; port: number }
  | {
      kind: 'funnel';
      funnelPort: number | null;
      target: 'ptah-port' | 'local-target';
    }
  | { kind: 'root' }
  | { kind: 'store-unreadable'; path: string }
  | { kind: 'settings-unreadable'; path: string }
  /** The uploads root could not be wiped at startup; `path` is the uploads root, not a settings file. */
  | { kind: 'uploads-unreadable'; path: string }
  | { kind: 'signout-not-saved'; path: string };

export interface RemoteAccessStatusView {
  /** Increments on every status change, invalidating prior mapping checks. */
  revision: number;
  state: RemoteAccessState;
  enabled: boolean;
  mode: 'managed' | 'manual' | null;
  tailscale: {
    state: TailscaleState;
    version: string | null;
    consentUrl: string | null;
  };
  ports: { local: number; tailnet: number };
  /** Both URLs stay null while unbound or awaiting durable sign-out. */
  urls: { tailnet: string | null; loopback: string | null };
  newConnectionsPaused: boolean;
  hostRewritten: boolean;
  conflict: { port: number } | null;
  blockedReason:
    | 'funnel-ptah-port'
    | 'funnel-local-target'
    | 'root'
    | 'store-unreadable'
    | null;
  funnelPort: number | null;
  startupCause: StartupCause | null;
  exposure: {
    tailnetPort: number;
    localPort: number;
    whileOff: boolean;
  } | null;
  manual: {
    origin: string | null;
    exclusiveConfirmed: boolean;
    discovered: { port: number } | null;
    serveCommand: string | null;
  };
  storeError:
    | {
        kind:
          | 'devices-unreadable'
          | 'settings-unreadable'
          | 'uploads-unreadable'
          | 'signout-not-saved';
        path: string;
      }
    | {
        kind: 'signout-and-settings-not-saved';
        devicesPath: string;
        settingsPath: string;
      }
    | null;
  removal:
    | { kind: 'removal-failed'; reason: 'command-failed' | 'handler-remains' }
    | { kind: 'removal-skipped'; reason: 'mapping-changed' | 'status-unknown' }
    | null;
  pairing: {
    state:
      | 'none'
      | 'active'
      | 'locked'
      | 'expired'
      | 'consumed'
      | 'save-failed'
      | 'canceled';
    kind: 'tailnet' | 'loopback' | null;
    expiresAt: number | null;
    canceledBy:
      | 'user'
      | 'replaced'
      | 'disable'
      | 'trust-lost'
      | 'restart'
      | 'sign-out'
      | null;
    storePath: string | null;
  };
  pause: { resumesAt: number } | null;
  lastPaired: { label: string } | null;
  counts: { connectedSockets: number; pairedDevices: number };
  notice: {
    kind: 'devices-signed-out';
    reason: SignOutReason;
    at: number;
  } | null;
}

const EmptyParamsSchema = z.strictObject({});
export const RemoteAccessGetStatusParamsSchema = EmptyParamsSchema;
export const RemoteAccessEnableParamsSchema = EmptyParamsSchema;
export const RemoteAccessDisableParamsSchema = EmptyParamsSchema;
export const RemoteAccessCreatePairingCodeParamsSchema = z.strictObject({
  ttlSec: z.number().int().min(60).max(900).optional(),
  scope: z.enum(['loopback', 'tailnet']).optional(),
});
export const RemoteAccessCancelPairingCodeParamsSchema = EmptyParamsSchema;
export const RemoteAccessResumePairingParamsSchema = EmptyParamsSchema;
export const RemoteAccessSignOutAllDevicesParamsSchema = z.strictObject({
  resetUnreadableStore: z.literal(true).optional(),
});
export const RemoteAccessSetManualOriginParamsSchema = z.strictObject({
  origin: z.string().nullable(),
  exclusiveUse: z.boolean(),
});
export const RemoteAccessRecheckManualMappingParamsSchema = EmptyParamsSchema;
export const RemoteAccessConfirmManualMappingTargetParamsSchema =
  z.strictObject({
    port: z.number().int().min(1).max(65535),
    target: z.string().min(1),
    revision: z.number().int().nonnegative(),
  });

export const REMOTE_ACCESS_RPC_PARAMS_SCHEMAS = {
  'remoteAccess:getStatus': RemoteAccessGetStatusParamsSchema,
  'remoteAccess:enable': RemoteAccessEnableParamsSchema,
  'remoteAccess:disable': RemoteAccessDisableParamsSchema,
  'remoteAccess:createPairingCode': RemoteAccessCreatePairingCodeParamsSchema,
  'remoteAccess:cancelPairingCode': RemoteAccessCancelPairingCodeParamsSchema,
  'remoteAccess:resumePairing': RemoteAccessResumePairingParamsSchema,
  'remoteAccess:signOutAllDevices': RemoteAccessSignOutAllDevicesParamsSchema,
  'remoteAccess:setManualOrigin': RemoteAccessSetManualOriginParamsSchema,
  'remoteAccess:recheckManualMapping':
    RemoteAccessRecheckManualMappingParamsSchema,
  'remoteAccess:confirmManualMappingTarget':
    RemoteAccessConfirmManualMappingTargetParamsSchema,
} as const satisfies Record<RemoteAccessRpcMethodName, z.ZodType>;

export type RemoteAccessGetStatusParams = z.infer<
  typeof RemoteAccessGetStatusParamsSchema
>;
export type RemoteAccessEnableParams = z.infer<
  typeof RemoteAccessEnableParamsSchema
>;
export type RemoteAccessDisableParams = z.infer<
  typeof RemoteAccessDisableParamsSchema
>;
export type RemoteAccessCreatePairingCodeParams = z.infer<
  typeof RemoteAccessCreatePairingCodeParamsSchema
>;
export type RemoteAccessCancelPairingCodeParams = z.infer<
  typeof RemoteAccessCancelPairingCodeParamsSchema
>;
export type RemoteAccessResumePairingParams = z.infer<
  typeof RemoteAccessResumePairingParamsSchema
>;
export type RemoteAccessSignOutAllDevicesParams = z.infer<
  typeof RemoteAccessSignOutAllDevicesParamsSchema
>;
export type RemoteAccessSetManualOriginParams = z.infer<
  typeof RemoteAccessSetManualOriginParamsSchema
>;
export type RemoteAccessRecheckManualMappingParams = z.infer<
  typeof RemoteAccessRecheckManualMappingParamsSchema
>;
export type RemoteAccessConfirmManualMappingTargetParams = z.infer<
  typeof RemoteAccessConfirmManualMappingTargetParamsSchema
>;

export type RemoteAccessEnableResult =
  { ok: true } | { ok: false; cause: StartupCause };
export type RemoteAccessSignOutResult =
  | { ok: true }
  | {
      ok: false;
      cause: 'signout-not-saved' | 'signout-and-settings-not-saved';
    };
/** The code is returned only to the requesting desktop window. */
export type RemoteAccessCreatePairingCodeResult =
  | {
      ok: true;
      code: string;
      expiresAt: number;
      kind: 'tailnet' | 'loopback';
      url: string;
    }
  | {
      ok: false;
      reason:
        | 'not-exclusive'
        | 'check-unknown'
        | 'manual-unconfirmed'
        | 'store-unreadable'
        | 'paused'
        | 'not-running'
        | 'revocation-pending'
        | 'already-paired';
    };
export type RemoteAccessSetManualOriginResult =
  { ok: true } | { ok: false; reason: 'invalid-origin' | 'not-exclusive' };
export type RemoteAccessRecheckManualMappingResult =
  | {
      result: 'match';
      port: number;
      target: string;
      revision: number;
      offCommand: string;
    }
  | {
      result: 'unreadable';
      port: number;
      target: string;
      revision: number;
      inspectCommand: string;
    }
  | { result: 'changed'; port: number; inspectCommand: string }
  | { result: 'not-applicable' };
export type RemoteAccessConfirmManualMappingTargetResult =
  | { ok: true; offCommand: string }
  | { ok: false; reason: 'stale' | 'not-applicable' };

export interface RemoteAccessRpcMethodRegistry {
  'remoteAccess:getStatus': {
    params: RemoteAccessGetStatusParams;
    result: RemoteAccessStatusView;
  };
  'remoteAccess:enable': {
    params: RemoteAccessEnableParams;
    result: RemoteAccessEnableResult;
  };
  'remoteAccess:disable': {
    params: RemoteAccessDisableParams;
    result: RemoteAccessSignOutResult;
  };
  'remoteAccess:createPairingCode': {
    params: RemoteAccessCreatePairingCodeParams;
    result: RemoteAccessCreatePairingCodeResult;
  };
  'remoteAccess:cancelPairingCode': {
    params: RemoteAccessCancelPairingCodeParams;
    result: { ok: true };
  };
  'remoteAccess:resumePairing': {
    params: RemoteAccessResumePairingParams;
    result: { ok: true };
  };
  'remoteAccess:signOutAllDevices': {
    params: RemoteAccessSignOutAllDevicesParams;
    result: RemoteAccessSignOutResult;
  };
  'remoteAccess:setManualOrigin': {
    params: RemoteAccessSetManualOriginParams;
    result: RemoteAccessSetManualOriginResult;
  };
  'remoteAccess:recheckManualMapping': {
    params: RemoteAccessRecheckManualMappingParams;
    result: RemoteAccessRecheckManualMappingResult;
  };
  'remoteAccess:confirmManualMappingTarget': {
    params: RemoteAccessConfirmManualMappingTargetParams;
    result: RemoteAccessConfirmManualMappingTargetResult;
  };
}

export interface RemoteAccessPushPayloads {
  [MESSAGE_TYPES.REMOTE_ACCESS_STATUS_CHANGED]: RemoteAccessStatusView;
  [MESSAGE_TYPES.REMOTE_ACCESS_DEVICE_PAIRED]: { label: string };
  [MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED]: {
    reason:
      | 'expired'
      | 'cancelled'
      | 'consumed'
      | 'disabled'
      | 'trust-lost'
      | 'save-failed';
  };
}
export type RemoteAccessPushType = keyof RemoteAccessPushPayloads;
export type RemoteAccessPushPayload =
  RemoteAccessPushPayloads[RemoteAccessPushType];
