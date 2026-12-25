/**
 * RPC contract of the Space connections (`space:*`, issue 2016). Desktop only.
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
}
