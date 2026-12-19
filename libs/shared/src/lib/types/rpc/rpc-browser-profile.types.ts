/**
 * RPC contract of the browser profile settings screen.
 *
 * A change that gives agents fewer rights applies at once. A change that gives
 * them more rights applies only after the user confirms it in this screen, so
 * every method here is for the desktop app only, never for a remote device.
 */

export type BrowserSessionKindView = 'main' | 'child' | 'unattended';
export type BrowserMaxCapabilityView = 'read' | 'act' | 'act-evaluate';
export type BrowserClickTypeApprovalView =
  'always' | 'first-per-origin' | 'never';
export type BrowserEvaluateApprovalView = 'always' | 'never';

/** An empty origin list allows nothing. */
export interface BrowserProfileRightsView {
  readonly readOrigins: readonly string[];
  readonly actOrigins: readonly string[];
  readonly evaluateOrigins: readonly string[];
  readonly allowDownloads: boolean;
}

/** The whole policy. The screen always sends all of it, never a part. */
export interface BrowserPolicyView {
  readonly enabled: boolean;
  /** Profile ids: `^[a-z0-9][a-z0-9-]{0,31}$`. */
  readonly profiles: readonly string[];
  /** Empty string: Ptah finds Chrome. */
  readonly chromePath: string;
  readonly auditRetentionDays: number;
  readonly profile: Readonly<Record<string, BrowserProfileRightsView>>;
  readonly access: Readonly<
    Record<
      BrowserSessionKindView,
      {
        /** Empty string: the temporary sandbox browser. */
        readonly profile: string;
        readonly maxCapability: BrowserMaxCapabilityView;
      }
    >
  >;
  readonly approval: Readonly<
    Record<
      BrowserSessionKindView,
      {
        readonly clickType: BrowserClickTypeApprovalView;
        readonly evaluate: BrowserEvaluateApprovalView;
      }
    >
  >;
}

export interface BrowserPolicyRejectedEntryView {
  readonly key: string;
  readonly value: string;
  readonly reason: string;
}

export type BrowserProfileWindowState =
  /** No Chrome uses the profile. */
  | 'closed'
  /** The plain window that the user opened to sign in. */
  | 'sign-in-window'
  /** An agent session uses the profile. */
  | 'agent-session'
  /** Another Chrome process holds the profile. */
  | 'in-use';

export interface BrowserProfileStateView {
  /** The settings file. Shown and edited, but not enforced on its own. */
  readonly policy: BrowserPolicyView;
  /** Identifies `policy`. Send it back with each change. */
  readonly fingerprint: string;
  /** What Ptah enforces now. */
  readonly effective: BrowserPolicyView;
  /** File changes that give more rights and wait for the user. */
  readonly pendingWidenings: readonly string[];
  readonly rejectedEntries: readonly BrowserPolicyRejectedEntryView[];
  /** False when the OS keyring cannot protect the confirmation. */
  readonly canConfirm: boolean;
  readonly confirmationError?: string;
  readonly windows: Readonly<Record<string, BrowserProfileWindowState>>;
  readonly auditLogDir: string;
}

export interface BrowserProfileStateResult {
  readonly success: boolean;
  readonly state?: BrowserProfileStateView;
  readonly error?: string;
}

export interface BrowserProfileSaveParams {
  readonly policy: BrowserPolicyView;
  /** Fingerprint of the policy that the user started from. */
  readonly seenFingerprint: string;
  /**
   * The `widenings` that the user accepted, exactly as a previous call
   * returned them. Absent: a change that gives more rights is not saved.
   */
  readonly confirmedWidenings?: readonly string[];
}

export interface BrowserProfileSaveResult extends BrowserProfileStateResult {
  /** Set when the change needs a confirmation. Nothing was saved. */
  readonly widenings?: readonly string[];
}
