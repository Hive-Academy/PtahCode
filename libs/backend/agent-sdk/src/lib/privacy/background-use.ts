import { isCustomAcpProviderId } from '@ptah-extension/shared';
import type { SessionMetadata } from '../session-metadata-store';

/**
 * Whether a session is closed to background consumers (memory, learning,
 * carry-over, handoffs, other sessions). `SessionMetadataStore` implements it;
 * hosts resolve it through `SDK_TOKENS.SESSION_BACKGROUND_USE`.
 */
export interface SessionBackgroundUseReader {
  /**
   * Reads the stored mark. A session of a custom ACP agent is marked unless its
   * record says `on` and {@link CustomAcpBackgroundUse} still does: a missing
   * record or field answers `true` for it, and so does a failed read when this
   * process knows the session. A session found switched off is marked. Any other
   * session
   * with no record, or whose record cannot be read, answers `false`. A failed
   * read is logged.
   */
  isBackgroundUseOff(sessionId: string): Promise<boolean>;
  /**
   * The mark as this process knows it, for synchronous callers: sessions
   * marked, resumed or already read here. `false` can mean "not read yet".
   */
  isKnownBackgroundUseOff(sessionId: string): boolean;
}

/**
 * The current switch of the custom ACP agent behind a provider id; `off` when
 * there is no such agent. Hosts bind it to `SDK_TOKENS.CUSTOM_ACP_BACKGROUND_USE`.
 * It throws when the settings are not available: the session then counts as
 * off, and nothing is stored.
 */
export type CustomAcpBackgroundUse = (providerId: string) => 'on' | 'off';

/** The reader plus the writers, used where a session is opened. */
export interface SessionBackgroundUseMarker extends SessionBackgroundUseReader {
  /** Sticky and idempotent: nothing clears the mark. */
  markBackgroundUseOff(sessionId: string): Promise<void>;
  /**
   * Names a session of a custom ACP agent, so an unknown mark counts as off.
   * `on` is for a new session only: its first stored record then says `on`,
   * unless the session is marked.
   */
  declareCustomSession(sessionId: string, backgroundUse?: 'on'): void;
}

type ProviderFields = Pick<
  SessionMetadata,
  'providerId' | 'providerSessionExecution'
>;

/** The provider id of a custom ACP session, or undefined for any other. */
export function customAcpProviderOf(
  metadata: ProviderFields,
): string | undefined {
  const providerId =
    metadata.providerSessionExecution?.providerId ?? metadata.providerId ?? '';
  return isCustomAcpProviderId(providerId) ? providerId : undefined;
}

/**
 * The mark on a metadata record that is already loaded. A record of a custom
 * ACP agent without the field counts as marked. The stored mark only: it does
 * not ask the current switch.
 */
export function hasBackgroundUseOff(
  metadata:
    | (ProviderFields & Pick<SessionMetadata, 'backgroundUse'>)
    | null
    | undefined,
): boolean {
  if (!metadata) return false;
  if (metadata.backgroundUse !== undefined)
    return metadata.backgroundUse !== 'on';
  return customAcpProviderOf(metadata) !== undefined;
}
