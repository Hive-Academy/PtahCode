/**
 * Extra read roots of the MCP caller in flight, for the Electron LSP cursor
 * file check (`ElectronIDECapabilities`), as the AST tools' host roots hold
 * them: the workspace the host recorded for the calling session, and the
 * working directory the host bound to a CLI lane's credential when it spawned
 * that lane. Both come from host records; a root the caller names in its MCP
 * URL is never included.
 */

import {
  getCallerSessionId,
  getCallerSpawnRoot,
} from '@ptah-extension/vscode-lm-tools';

/** Looks up the workspace the host recorded for a session id. */
export type SessionWorkspaceLookup = (sessionId: string) => string | undefined;

/**
 * The host-recorded roots of the current MCP caller. Empty off an MCP call.
 * `lookupSessionWorkspace` is `undefined` before the session manager is
 * registered; the spawn root still applies then.
 */
export function callerWorkspaceRoots(
  lookupSessionWorkspace: SessionWorkspaceLookup | undefined,
): readonly string[] {
  const roots: string[] = [];
  const callerId = getCallerSessionId();
  if (callerId && lookupSessionWorkspace !== undefined) {
    const sessionRoot = lookupSessionWorkspace(callerId);
    if (sessionRoot) {
      roots.push(sessionRoot);
    }
  }
  const spawnRoot = getCallerSpawnRoot();
  if (spawnRoot) {
    roots.push(spawnRoot);
  }
  return roots;
}
