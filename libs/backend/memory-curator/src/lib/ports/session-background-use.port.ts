/**
 * Whether a chat session is closed to background consumers. agent-sdk binds it
 * with the session metadata store; unbound means no session is marked.
 */
export interface SessionBackgroundUsePort {
  /**
   * Reads the stored mark. An unknown or unreadable session is not marked,
   * unless it is known to run a custom agent.
   */
  isBackgroundUseOff(sessionId: string): Promise<boolean>;
  /** The mark as this process knows it, for synchronous hook handlers. */
  isKnownBackgroundUseOff(sessionId: string): boolean;
}
