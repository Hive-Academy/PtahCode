/** Shared types of the real-profile browser policy. */

import type { BrowserSessionKindKey } from '@ptah-extension/platform-core';

/** Who drives the browser. Derived from the caller credential, never from tool arguments. */
export type BrowserSessionKind = BrowserSessionKindKey;

export type BrowserMaxCapability = 'read' | 'act' | 'act-evaluate';

export type ClickTypeApproval = 'always' | 'first-per-origin' | 'never';

export type EvaluateApproval = 'always' | 'never';

/** The three origin lists of a profile. */
export type BrowserOriginList = 'read' | 'act' | 'evaluate';

export interface BrowserProfilePolicy {
  readonly readOrigins: readonly string[];
  readonly actOrigins: readonly string[];
  readonly evaluateOrigins: readonly string[];
  readonly allowDownloads: boolean;
}

export interface BrowserKindAccess {
  /** Profile id, or '' for the temporary sandbox. */
  readonly profile: string;
  readonly maxCapability: BrowserMaxCapability;
}

export interface BrowserKindApproval {
  readonly clickType: ClickTypeApproval;
  readonly evaluate: EvaluateApproval;
}

export interface BrowserPolicySnapshot {
  /** Kill switch. `false` sends every session to the sandbox. */
  readonly enabled: boolean;
  readonly profiles: readonly string[];
  /** '' lets the launcher find Chrome. */
  readonly chromePath: string;
  readonly auditRetentionDays: number;
  /** Keyed by profile id. Read it with `profilePolicyOf`, never by plain index. */
  readonly profile: Readonly<Record<string, BrowserProfilePolicy>>;
  readonly access: Readonly<Record<BrowserSessionKind, BrowserKindAccess>>;
  readonly approval: Readonly<Record<BrowserSessionKind, BrowserKindApproval>>;
}

export type BrowserTool =
  | 'navigate'
  | 'screenshot'
  | 'content'
  | 'network'
  | 'status'
  | 'click'
  | 'type'
  | 'evaluate'
  | 'close'
  | 'record_start'
  | 'record_stop';

export type BrowserToolCapability = BrowserOriginList | 'none';

export const TOOL_CAPABILITY: Readonly<
  Record<BrowserTool, BrowserToolCapability>
> = {
  navigate: 'read',
  screenshot: 'read',
  content: 'read',
  network: 'read',
  status: 'read',
  click: 'act',
  type: 'act',
  evaluate: 'evaluate',
  close: 'none',
  record_start: 'read',
  record_stop: 'read',
};

export const BROWSER_PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** A setting value that was ignored. `value` is shortened for display. */
export interface BrowserRejectedEntry {
  readonly key: string;
  readonly value: string;
  readonly reason: string;
}

export interface BrowserPolicyLogger {
  warn(message: string): void;
}

const EMPTY_PROFILE_POLICY: BrowserProfilePolicy = Object.freeze({
  readOrigins: Object.freeze([]),
  actOrigins: Object.freeze([]),
  evaluateOrigins: Object.freeze([]),
  allowDownloads: false,
});

/**
 * Own-property lookup. `constructor` is a valid profile id, so a plain index
 * could return a member of `Object.prototype`. An unknown id allows nothing.
 */
export function profilePolicyOf(
  policy: BrowserPolicySnapshot,
  id: string,
): BrowserProfilePolicy {
  return Object.hasOwn(policy.profile, id)
    ? policy.profile[id]
    : EMPTY_PROFILE_POLICY;
}
