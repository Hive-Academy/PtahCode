/**
 * The document source that the windows use. `main.ts` or the app connection
 * manager replaces the closed default.
 */
import {
  CLOSED_SPACE_DOCUMENT_SOURCE,
  type SpaceDocumentSource,
} from './space-document-source';

let current: SpaceDocumentSource = CLOSED_SPACE_DOCUMENT_SOURCE;

export function setSpaceDocumentSource(source: SpaceDocumentSource): void {
  current = source;
}

export const spaceDocuments: SpaceDocumentSource = {
  isOpen: (host, spaceKey) => current.isOpen(host, spaceKey),
  take: (host, spaceKey) => current.take(host, spaceKey),
  notifyTeardown: (host, spaceKey) => current.notifyTeardown(host, spaceKey),
};
