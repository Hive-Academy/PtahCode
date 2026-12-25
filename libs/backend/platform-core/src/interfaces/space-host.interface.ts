import type {
  SpaceConnection,
  SpaceRemoveConnectionResult,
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
}
