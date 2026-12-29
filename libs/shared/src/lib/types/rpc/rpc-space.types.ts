/**
 * RPC contract of the Space connections and runtime (`space:*`, issue 2016).
 * Desktop only.
 *
 * The app key goes only from the renderer to the host, in
 * `space:saveConnection`. No result has a key.
 */

export interface SpaceConnection {
  /** Random UUID. A connection that is added again gets a new id. */
  readonly id: string;
  readonly name: string;
  /** Normalized URL. It cannot change on an existing connection. */
  readonly serverUrl: string;
  /** Milliseconds since the epoch. */
  readonly createdAt: number;
  /** `set` when a key is in protected storage. */
  readonly keyState: 'set' | 'missing';
}

export interface SpaceCreateConnectionParams {
  readonly connectionId?: never;
  readonly name: string;
  readonly serverUrl: string;
  readonly key?: string;
}

/** Changes the name, the key or both. */
export interface SpaceUpdateConnectionParams {
  readonly connectionId: string;
  readonly name?: string;
  readonly serverUrl?: never;
  readonly key?: string;
}

export type SpaceSaveConnectionParams =
  SpaceCreateConnectionParams | SpaceUpdateConnectionParams;

export type SpaceSaveConnectionResult =
  | { readonly ok: true; readonly connection: SpaceConnection }
  | {
      readonly ok: false;
      readonly reason:
        | 'invalid-server-url'
        | 'not-found'
        | 'no-secure-storage'
        | 'key-not-saved';
      /** Text for the user. */
      readonly message: string;
    };

export type SpaceRemoveConnectionResult =
  /** `warning` is text for the user when stored data of the app stays. */
  | { readonly ok: true; readonly warning: string | null }
  | { readonly ok: false; readonly reason: 'not-found' };

export type SpaceConnectionState =
  'idle' | 'connected' | 'offline' | 'unauthorized';

export type SpaceTransportErrorReason =
  | 'unauthorized'
  | 'session-expired'
  | 'timeout'
  | 'network'
  | 'http-error'
  | 'invalid-response';

export interface SpaceManifestMenuItem {
  readonly id: string;
  readonly path: string;
  readonly label: Readonly<Record<string, string>>;
  readonly icon?: string;
  readonly count?: number;
}

export interface SpaceManifestMenuGroup {
  readonly id: string;
  readonly label: Readonly<Record<string, string>>;
  readonly items: readonly SpaceManifestMenuItem[];
}

export interface SpaceManifestSnapshot {
  readonly version: 1;
  readonly title: Readonly<Record<string, string>>;
  readonly home: string;
  readonly menu: readonly SpaceManifestMenuGroup[];
}

export interface SpaceLaunchToolInfo {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly _meta?: Record<string, unknown>;
}

export interface SpaceListParams {
  readonly connectionId?: string;
}

export interface SpaceListItem {
  readonly spaceId: string;
  readonly connectionId: string;
  readonly connectionName: string;
  readonly host: string;
  readonly spaceKey: string;
  readonly launchToolName: string;
  readonly manifestToolName: string;
  readonly resourceUri: string;
  readonly manifest: SpaceManifestSnapshot | null;
  readonly manifestWarning: string | null;
  readonly lastPath: string | null;
  readonly state: SpaceConnectionState;
}

export interface SpaceListConnectionStatus {
  readonly connectionId: string;
  readonly state: SpaceConnectionState;
  readonly reason?: SpaceTransportErrorReason | 'missing-key';
}

export interface SpaceListResult {
  readonly spaces: readonly SpaceListItem[];
  readonly connections: readonly SpaceListConnectionStatus[];
}

export interface SpaceOpenParams {
  readonly spaceId: string;
  readonly path?: string;
}

export type SpaceOpenResult =
  | {
      readonly ok: true;
      readonly instanceId: string;
      readonly spaceId: string;
      readonly host: string;
      readonly spaceKey: string;
      readonly documentUrl: string;
      /** Upstream origin; independent of optional renderer connection lookup. */
      readonly serverOrigin?: string;
      readonly path?: string;
      readonly hostVersion?: string;
      readonly hostLocale?: string;
      readonly hostsChanged?: boolean;
      readonly manifest: SpaceManifestSnapshot | null;
      readonly manifestWarning: string | null;
      readonly launchResult: Record<string, unknown>;
      readonly toolInfo: SpaceLaunchToolInfo;
    }
  | {
      readonly ok: false;
      readonly reason:
        | SpaceTransportErrorReason
        | 'not-found'
        | 'missing-key'
        | 'invalid-resource';
      readonly message: string;
      readonly httpStatus?: number;
    };

export type SpaceAppRequestParams =
  | {
      readonly instanceId: string;
      readonly connectionId?: string;
      readonly method: 'tools/call';
      readonly params: {
        readonly name: string;
        readonly arguments?: Record<string, unknown>;
      };
    }
  | {
      readonly instanceId: string;
      readonly connectionId?: string;
      readonly method: 'resources/read';
      readonly params: {
        readonly uri: string;
      };
    };

export interface SpaceAppRequestError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export type SpaceAppRequestResult =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: SpaceAppRequestError };

export interface SpaceCloseParams {
  readonly instanceId: string;
}

export interface SpaceCloseResult {
  readonly closed: boolean;
}

export type SpaceReportStateParams =
  | { readonly spaceId: string; readonly path: string }
  | { readonly spaceId: string; readonly menuChanged: true };

export interface SpaceReportStateResult {
  readonly ok: boolean;
  readonly manifest?: SpaceManifestSnapshot | null;
  readonly manifestWarning?: string | null;
}

export interface SpaceSharedSnapshot {
  readonly space: { readonly title: string; readonly origin: string };
  readonly path: string;
  readonly title: string;
  readonly selection: readonly {
    readonly type: string;
    readonly id: string;
    readonly label: string;
  }[];
}

export interface SpaceTurnContext {
  readonly spaceInstanceId: string;
  readonly snapshot: SpaceSharedSnapshot;
}

export interface SpaceBindSessionParams {
  readonly sessionId: string;
  readonly spaceInstanceId: string;
  readonly snapshot?: SpaceSharedSnapshot;
}

export interface SpaceNavigatePush {
  readonly requestId: string;
  readonly spaceInstanceId: string;
  readonly path: string;
  readonly highlight?: { readonly type: string; readonly id: string }[];
}

export type SpaceNavigateOutcome =
  | { readonly result: { readonly path: string }; readonly error?: never }
  | {
      readonly error: { readonly code: number; readonly message: string };
      readonly result?: never;
    };

export type SpaceNavigateResultParams = {
  readonly requestId: string;
} & SpaceNavigateOutcome;

/** Merged into `RpcMethodRegistry` through `extends`. */
export interface SpaceRpcMethodRegistry {
  'space:listConnections': {
    params: Record<string, never>;
    result: { readonly connections: readonly SpaceConnection[] };
  };
  'space:saveConnection': {
    params: SpaceSaveConnectionParams;
    result: SpaceSaveConnectionResult;
  };
  'space:removeConnection': {
    params: { readonly connectionId: string };
    result: SpaceRemoveConnectionResult;
  };
  'space:list': {
    params: SpaceListParams;
    result: SpaceListResult;
  };
  'space:open': {
    params: SpaceOpenParams;
    result: SpaceOpenResult;
  };
  'space:appRequest': {
    params: SpaceAppRequestParams;
    result: SpaceAppRequestResult;
  };
  'space:close': {
    params: SpaceCloseParams;
    result: SpaceCloseResult;
  };
  'space:bindSession': {
    params: SpaceBindSessionParams;
    result: { readonly ok: boolean };
  };
  'space:navigateResult': {
    params: SpaceNavigateResultParams;
    result: { readonly ok: boolean };
  };
  'space:reportState': {
    params: SpaceReportStateParams;
    result: SpaceReportStateResult;
  };
}
