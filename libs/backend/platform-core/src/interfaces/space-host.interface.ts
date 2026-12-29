import type {
  SpaceAppRequestParams,
  SpaceBindSessionParams,
  SpaceNavigateResultParams,
  SpaceAppRequestResult,
  SpaceCloseParams,
  SpaceCloseResult,
  SpaceConnection,
  SpaceListParams,
  SpaceListResult,
  SpaceOpenParams,
  SpaceOpenResult,
  SpaceRemoveConnectionResult,
  SpaceReportStateParams,
  SpaceReportStateResult,
  SpaceSaveConnectionParams,
  SpaceSaveConnectionResult,
} from '@ptah-extension/shared';

/**
 * Electron-only host of the Spaces (issue 2016). Other hosts leave the token
 * unbound and turn off the `spaces` capability.
 *
 * The port has no method that gives an app key. The key stays in the host.
 */
export interface ISpaceHost {
  listConnections(): Promise<readonly SpaceConnection[]>;

  /** Adds a connection, or changes the name or the key of an existing one. */
  saveConnection(
    params: SpaceSaveConnectionParams,
  ): Promise<SpaceSaveConnectionResult>;

  /** Deletes the connection, its key and all data that Ptah stored for it. */
  removeConnection(connectionId: string): Promise<SpaceRemoveConnectionResult>;

  /** Discovers and lists Spaces across connections (or for one connection). */
  listSpaces(params: SpaceListParams): Promise<SpaceListResult>;

  /** Opens a Space, loads and registers its one-shot UI document. */
  openSpace(params: SpaceOpenParams): Promise<SpaceOpenResult>;

  /** Proxies an app-visible `tools/call` or `resources/read` for an open Space. */
  appRequest(params: SpaceAppRequestParams): Promise<SpaceAppRequestResult>;

  /** Closes an open Space instance and aborts its in-flight requests. */
  closeSpace(params: SpaceCloseParams): Promise<SpaceCloseResult>;

  bindSession(
    params: SpaceBindSessionParams,
  ): Promise<{ readonly ok: boolean }>;

  resolveNavigateResult(
    params: SpaceNavigateResultParams,
  ): Promise<{ readonly ok: boolean }>;

  /** Persists `spaces.lastPath.<spaceId>`, throttled to at most once per second. */
  reportSpaceState(
    params: SpaceReportStateParams,
  ): Promise<SpaceReportStateResult>;
}
