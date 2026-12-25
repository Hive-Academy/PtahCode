/**
 * Spaces (issue 2016): the port between the `ptah-space:` scheme, the frame
 * guard and the owner of the open Spaces.
 *
 * The app connection manager fills this port. Until it does, no document is
 * open, so the scheme answers 404 and the guard refuses every mount.
 */

import type { SpaceCspInput } from '@ptah-extension/shared/mcp-apps-contracts';

export const SPACE_APP_MIME_TYPE = 'text/html;profile=mcp-app';

export interface SpaceDocument {
  readonly body: Uint8Array;
  readonly mimeType: string;
  /** The URL of the app server. It sets which hosts the CSP may name. */
  readonly serverUrl: string;
  /** `_meta.ui.csp` as the server sent it. The handler builds the header. */
  readonly csp: SpaceCspInput | undefined;
}

export interface SpaceDocumentSource {
  /** True while a document of this Space waits for its first mount. */
  isOpen(host: string, spaceKey: string): boolean;
  /** Gives the document one time for each launch. */
  take(host: string, spaceKey: string): SpaceDocument | null;
  /** The frame of this Space must be removed. */
  notifyTeardown(host: string, spaceKey: string): void;
}

export const CLOSED_SPACE_DOCUMENT_SOURCE: SpaceDocumentSource = {
  isOpen: () => false,
  take: () => null,
  notifyTeardown: () => undefined,
};
