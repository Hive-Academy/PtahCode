export type ParentActivationDeclineReason =
  /** No open chat tab of this host owns the session. */
  | 'not-owned'
  /** The user stopped the session, or the tab closed or was deleted, at or after the stream end. */
  | 'stopped'
  /** No stream end was recorded, or the stream did not end cleanly. */
  | 'no-clean-end'
  /** The session is not a canonical Claude parent. */
  | 'unsupported-runtime'
  /** A user activation currently owns the session. */
  | 'user-active'
  /** The host's attempt to resume the session failed. */
  | 'resume-failed';

export type ParentActivationResult =
  /** The session is live now, either resumed by this call or already live. */
  | { readonly activated: true }
  | { readonly activated: false; readonly reason: ParentActivationDeclineReason; readonly detail?: string };

export interface IParentActivationHost {
  activateParentForDelivery(input: {
    readonly parentSessionId: string;
    readonly deliveryId: string;
  }): Promise<ParentActivationResult>;
}
