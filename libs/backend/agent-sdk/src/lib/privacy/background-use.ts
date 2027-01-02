import type { SessionMetadata } from '../session-metadata-store';

/**
 * Whether a session is closed to background consumers (memory, learning,
 * carry-over, handoffs, other sessions). `SessionMetadataStore` implements it;
 * hosts resolve it through `SDK_TOKENS.SESSION_BACKGROUND_USE`.
 */
export interface SessionBackgroundUseReader {
  /**
   * Reads the stored mark. A session with no record, or whose record cannot be
   * read, answers `false`; a failed read is logged.
   */
  isBackgroundUseOff(sessionId: string): Promise<boolean>;
  /**
   * The mark as this process knows it, for synchronous callers: sessions
   * marked, resumed or already read here. `false` can mean "not read yet".
   */
  isKnownBackgroundUseOff(sessionId: string): boolean;
}

/** The reader plus the one writer, used where a session is created. */
export interface SessionBackgroundUseMarker extends SessionBackgroundUseReader {
  /** Sticky and idempotent: nothing clears the mark. */
  markBackgroundUseOff(sessionId: string): Promise<void>;
}

/** The mark on a metadata record that is already loaded. */
export function hasBackgroundUseOff(
  metadata: Pick<SessionMetadata, 'backgroundUse'> | null | undefined,
): boolean {
  return metadata?.backgroundUse === 'off';
}
