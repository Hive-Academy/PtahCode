/**
 * Settings keys, defaults, parsing and comparison of the browser policy.
 *
 * Two values meet here: the FILE policy (`~/.ptah/settings.json`, which an
 * agent with file access can edit) and the CONFIRMED policy (approved by the
 * user in the settings screen). Only their intersection is ever enforced.
 */

import { createHash } from 'node:crypto';
import {
  BROWSER_AUDIT_RETENTION_DAYS_KEY,
  BROWSER_CHROME_PATH_KEY,
  BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS,
  BROWSER_PROFILES_KEY,
  BROWSER_REAL_PROFILE_ENABLED_KEY,
  BROWSER_SESSION_KINDS,
  browserAccessKey,
  browserApprovalKey,
  browserProfileKey,
} from '@ptah-extension/platform-core';
import {
  BROWSER_PROFILE_ID_PATTERN,
  profilePolicyOf,
  type BrowserMaxCapability,
  type BrowserOriginList,
  type BrowserPolicySnapshot,
  type BrowserProfilePolicy,
  type BrowserRejectedEntry,
  type BrowserSessionKind,
  type ClickTypeApproval,
  type EvaluateApproval,
} from './browser-policy.types';
import { originPatternCovers, parseOriginPattern } from './origin-pattern';
import { originPatternCoversSignIn } from './sign-in-urls';

export const BROWSER_AUDIT_RETENTION_MIN_DAYS = 1;
export const BROWSER_AUDIT_RETENTION_MAX_DAYS = 365;

/** Each order goes from the most restrictive value to the widest one. */
const CAPABILITY_ORDER: readonly BrowserMaxCapability[] = [
  'read',
  'act',
  'act-evaluate',
];
const CLICK_TYPE_ORDER: readonly ClickTypeApproval[] = [
  'always',
  'first-per-origin',
  'never',
];
const EVALUATE_ORDER: readonly EvaluateApproval[] = ['always', 'never'];

const ORIGIN_LISTS = [
  ['readOrigins', 'read'],
  ['actOrigins', 'act'],
  ['evaluateOrigins', 'evaluate'],
] as const satisfies readonly (readonly [
  keyof BrowserProfilePolicy,
  BrowserOriginList,
])[];

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

function perKind<T>(
  build: (kind: BrowserSessionKind) => T,
): Record<BrowserSessionKind, T> {
  return {
    main: build('main'),
    child: build('child'),
    unattended: build('unattended'),
  };
}

export interface BrowserPolicyReadResult {
  readonly policy: BrowserPolicySnapshot;
  readonly rejectedEntries: readonly BrowserRejectedEntry[];
}

const UNREADABLE = Symbol('unreadable setting');
const MAX_REJECTED_VALUE_LENGTH = 200;

function describeValue(value: unknown): string {
  const text =
    value === UNREADABLE
      ? '(unreadable)'
      : typeof value === 'string'
        ? value
        : `(${Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value})`;
  return text.slice(0, MAX_REJECTED_VALUE_LENGTH);
}

/** Reads settings one by one and collects the values it cannot accept. */
class SettingsReader {
  readonly rejected: BrowserRejectedEntry[] = [];

  constructor(private readonly read: (key: string) => unknown) {}

  boolean(key: string): boolean {
    const value = this.value(key, false);
    if (typeof value === 'boolean') return value;
    this.reject(key, value, 'Expected true or false.');
    return false;
  }

  string(key: string): string {
    const value = this.value(key, '');
    if (typeof value === 'string') return value;
    this.reject(key, value, 'Expected text.');
    return '';
  }

  /** `order[0]` is the most restrictive value and replaces an unknown one. */
  choice<T extends string>(key: string, order: readonly T[]): T {
    const value = this.value(key);
    const known = order.find((option) => option === value);
    if (known !== undefined) return known;
    this.reject(key, value, `Expected one of: ${order.join(', ')}.`);
    return order[0];
  }

  /** An invalid value keeps the log for the longest time, never a shorter one. */
  retentionDays(key: string): number {
    const value = this.value(key);
    if (
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= BROWSER_AUDIT_RETENTION_MIN_DAYS &&
      value <= BROWSER_AUDIT_RETENTION_MAX_DAYS
    ) {
      return value;
    }
    this.reject(key, value, 'Expected a whole number from 1 to 365.');
    return BROWSER_AUDIT_RETENTION_MAX_DAYS;
  }

  /** Sorted, without duplicates. `accept` returns the entry to keep or a reason. */
  list(
    key: string,
    accept: (entry: unknown) => { keep: string } | { reason: string },
  ): string[] {
    const value = this.value(key, []);
    if (!Array.isArray(value)) {
      this.reject(key, value, 'Expected a list.');
      return [];
    }
    const kept = new Set<string>();
    for (const entry of value as unknown[]) {
      const result = accept(entry);
      if ('keep' in result) kept.add(result.keep);
      else this.reject(key, entry, result.reason);
    }
    return [...kept].sort();
  }

  reject(key: string, value: unknown, reason: string): void {
    this.rejected.push({ key, value: describeValue(value), reason });
  }

  private value(
    key: string,
    fallback: unknown = BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS[key],
  ): unknown {
    try {
      const value = this.read(key);
      return value === undefined ? fallback : value;
    } catch {
      // An unreadable key becomes its most restrictive value and is reported in
      // `rejectedEntries`.
      return UNREADABLE;
    }
  }
}

function acceptProfileId(
  entry: unknown,
): { keep: string } | { reason: string } {
  return typeof entry === 'string' && BROWSER_PROFILE_ID_PATTERN.test(entry)
    ? { keep: entry }
    : {
        reason:
          'A profile id has 1 to 32 characters (a-z, 0-9, hyphen) and does not start with a hyphen.',
      };
}

function acceptOrigin(
  entry: unknown,
  list: BrowserOriginList,
): { keep: string } | { reason: string } {
  const pattern = parseOriginPattern(entry);
  if (!pattern) {
    return {
      reason:
        'Expected scheme, host and optional port, for example https://example.com or https://*.example.com.',
    };
  }
  if (originPatternCoversSignIn(pattern.canonical, list)) {
    return {
      reason:
        'This origin includes a sign-in or account-security page, so it is not allowed in this list.',
    };
  }
  return { keep: pattern.canonical };
}

/**
 * Builds the policy from settings. `read` returns undefined for a key that is
 * not set. A value of the wrong type becomes the most restrictive value.
 */
export function readBrowserPolicy(
  read: (key: string) => unknown,
): BrowserPolicyReadResult {
  const reader = new SettingsReader(read);
  const profiles = reader.list(BROWSER_PROFILES_KEY, acceptProfileId);
  const policy: BrowserPolicySnapshot = {
    enabled: reader.boolean(BROWSER_REAL_PROFILE_ENABLED_KEY),
    profiles,
    chromePath: reader.string(BROWSER_CHROME_PATH_KEY),
    auditRetentionDays: reader.retentionDays(BROWSER_AUDIT_RETENTION_DAYS_KEY),
    profile: Object.fromEntries(
      profiles.map((id): [string, BrowserProfilePolicy] => {
        const origins = (
          field: 'readOrigins' | 'actOrigins' | 'evaluateOrigins',
          list: BrowserOriginList,
        ): string[] =>
          reader.list(browserProfileKey(id, field), (entry) =>
            acceptOrigin(entry, list),
          );
        return [
          id,
          {
            readOrigins: origins('readOrigins', 'read'),
            actOrigins: origins('actOrigins', 'act'),
            evaluateOrigins: origins('evaluateOrigins', 'evaluate'),
            allowDownloads: reader.boolean(
              browserProfileKey(id, 'allowDownloads'),
            ),
          },
        ];
      }),
    ),
    access: perKind((kind) => {
      const key = browserAccessKey(kind, 'profile');
      const selected = reader.string(key);
      const known = selected === '' || profiles.includes(selected);
      if (!known) {
        reader.reject(
          key,
          selected,
          'This profile is not in browser.profiles.',
        );
      }
      return {
        profile: known ? selected : '',
        maxCapability: reader.choice(
          browserAccessKey(kind, 'maxCapability'),
          CAPABILITY_ORDER,
        ),
      };
    }),
    approval: perKind((kind) => ({
      clickType: reader.choice(
        browserApprovalKey(kind, 'clickType'),
        CLICK_TYPE_ORDER,
      ),
      evaluate: reader.choice(
        browserApprovalKey(kind, 'evaluate'),
        EVALUATE_ORDER,
      ),
    })),
  };
  return { policy, rejectedEntries: reader.rejected };
}

/** No setting is set: no session reaches a real profile. */
export const DEFAULT_BROWSER_POLICY: BrowserPolicySnapshot = deepFreeze(
  readBrowserPolicy(() => undefined).policy,
);

function stricter<T extends string>(order: readonly T[], a: T, b: T): T {
  return order[Math.min(order.indexOf(a), order.indexOf(b))] ?? order[0];
}

function coveredByAny(pattern: string, patterns: readonly string[]): boolean {
  return patterns.some((other) => originPatternCovers(other, pattern));
}

/**
 * Origins that both lists match. `https://*.a.com` and `https://x.a.com` give
 * `https://x.a.com`, whichever side holds the wildcard.
 */
function intersectOrigins(
  file: readonly string[],
  confirmed: readonly string[],
): string[] {
  const kept = file.filter((pattern) => coveredByAny(pattern, confirmed));
  const narrower = confirmed.filter(
    (pattern) => coveredByAny(pattern, file) && !coveredByAny(pattern, kept),
  );
  return [...new Set([...kept, ...narrower])].sort();
}

/** Origins that `list` accepts. Act and evaluate imply read. */
export function originsForCapability(
  profile: BrowserProfilePolicy,
  list: BrowserOriginList,
): readonly string[] {
  switch (list) {
    case 'read':
      return [
        ...profile.readOrigins,
        ...profile.actOrigins,
        ...profile.evaluateOrigins,
      ];
    case 'act':
      return profile.actOrigins;
    case 'evaluate':
      return profile.evaluateOrigins;
  }
}

/**
 * The policy that both sides allow. The longer retention wins, so an edit of the
 * file alone cannot delete audit logs earlier. `chromePath` starts a program, so any difference keeps
 * the confirmed value.
 */
export function intersectPolicies(
  file: BrowserPolicySnapshot,
  confirmed: BrowserPolicySnapshot,
): BrowserPolicySnapshot {
  const profiles = file.profiles
    .filter((id) => confirmed.profiles.includes(id))
    .sort();
  return {
    enabled: file.enabled && confirmed.enabled,
    profiles,
    chromePath: confirmed.chromePath,
    auditRetentionDays: Math.max(
      file.auditRetentionDays,
      confirmed.auditRetentionDays,
    ),
    profile: Object.fromEntries(
      profiles.map((id): [string, BrowserProfilePolicy] => {
        const fromFile = profilePolicyOf(file, id);
        const fromConfirmed = profilePolicyOf(confirmed, id);
        const origins = (
          field: 'readOrigins' | 'actOrigins' | 'evaluateOrigins',
          list: BrowserOriginList,
        ): string[] =>
          intersectOrigins(
            fromFile[field],
            originsForCapability(fromConfirmed, list),
          );
        return [
          id,
          {
            readOrigins: origins('readOrigins', 'read'),
            actOrigins: origins('actOrigins', 'act'),
            evaluateOrigins: origins('evaluateOrigins', 'evaluate'),
            allowDownloads:
              fromFile.allowDownloads && fromConfirmed.allowDownloads,
          },
        ];
      }),
    ),
    access: perKind((kind) => {
      const selected = file.access[kind].profile;
      return {
        profile:
          selected === confirmed.access[kind].profile &&
          profiles.includes(selected)
            ? selected
            : '',
        maxCapability: stricter(
          CAPABILITY_ORDER,
          file.access[kind].maxCapability,
          confirmed.access[kind].maxCapability,
        ),
      };
    }),
    approval: perKind((kind) => ({
      clickType: stricter(
        CLICK_TYPE_ORDER,
        file.approval[kind].clickType,
        confirmed.approval[kind].clickType,
      ),
      evaluate: stricter(
        EVALUATE_ORDER,
        file.approval[kind].evaluate,
        confirmed.approval[kind].evaluate,
      ),
    })),
  };
}

/**
 * The confirmed policy without the rights that the file removed. It equals the
 * file policy when the file widens nothing. It also applies removals while a
 * widening is pending. Otherwise a right that the user removed from the file
 * could come back later without a confirmation.
 *
 * It differs from `intersectPolicies` in one point: a file that selects ANOTHER
 * profile for a kind is a pending widening, not a removal of the confirmed one.
 */
export function narrowConfirmedPolicy(
  file: BrowserPolicySnapshot,
  confirmed: BrowserPolicySnapshot,
): BrowserPolicySnapshot {
  const both = intersectPolicies(file, confirmed);
  return {
    ...both,
    access: perKind((kind) => {
      const selected = confirmed.access[kind].profile;
      const keep =
        file.access[kind].profile !== '' && both.profiles.includes(selected);
      return { ...both.access[kind], profile: keep ? selected : '' };
    }),
  };
}

/** The words of the settings screen. */
const KIND_LABEL: Readonly<Record<BrowserSessionKind, string>> = {
  main: 'Main chat',
  child: 'Child session',
  unattended: 'Unattended work',
};
const LIST_ACTION: Readonly<Record<BrowserOriginList, string>> = {
  read: 'read pages',
  act: 'click and type',
  evaluate: 'run scripts',
};

/** What a kind may do with no question to a person. Reading never asks. */
function unaskedActions(
  policy: BrowserPolicySnapshot,
  kind: BrowserSessionKind,
): BrowserOriginList[] {
  const { maxCapability } = policy.access[kind];
  const { clickType, evaluate } = policy.approval[kind];
  const unasked: BrowserOriginList[] = [];
  if (maxCapability !== 'read' && clickType === 'never') unasked.push('act');
  if (maxCapability === 'act-evaluate' && evaluate === 'never') {
    unasked.push('evaluate');
  }
  return unasked;
}

/**
 * One sentence for each right that the file adds to the confirmed policy. The
 * user reads these sentences and confirms exactly them, so each one names the
 * profile, the kind of session and the origin, and tells when nobody is asked.
 * The same two policies always give the same list, without duplicates.
 */
export function findWidenings(
  file: BrowserPolicySnapshot,
  confirmed: BrowserPolicySnapshot,
): string[] {
  const widenings = new Set<string>();

  if (file.enabled && !confirmed.enabled) {
    widenings.add('Agents can use real browser profiles.');
  }
  if (file.chromePath !== confirmed.chromePath) {
    widenings.add(
      file.chromePath === ''
        ? 'Ptah finds and starts the Chrome of this computer.'
        : `Ptah starts this program as Chrome: ${JSON.stringify(file.chromePath)}.`,
    );
  }
  if (file.auditRetentionDays < confirmed.auditRetentionDays) {
    widenings.add(
      `Ptah keeps the log of browser actions for fewer days: ${file.auditRetentionDays}, not ${confirmed.auditRetentionDays}.`,
    );
  }
  for (const id of file.profiles) {
    const name = `Profile "${id}"`;
    if (!confirmed.profiles.includes(id)) {
      widenings.add(`${name}: you can give it to agents.`);
    }
    const fromFile = profilePolicyOf(file, id);
    const fromConfirmed = profilePolicyOf(confirmed, id);
    for (const [field, list] of ORIGIN_LISTS) {
      const allowed = originsForCapability(fromConfirmed, list);
      const unasked = BROWSER_SESSION_KINDS.filter(
        (kind) =>
          file.access[kind].profile === id &&
          unaskedActions(file, kind).includes(list),
      ).map((kind) => KIND_LABEL[kind]);
      const suffix =
        unasked.length > 0
          ? ` (without asking you: ${unasked.join(', ')})`
          : '';
      for (const origin of fromFile[field]) {
        if (!coveredByAny(origin, allowed)) {
          widenings.add(
            `${name}: agents can ${LIST_ACTION[list]} on ${origin}${suffix}.`,
          );
        }
      }
    }
    if (fromFile.allowDownloads && !fromConfirmed.allowDownloads) {
      widenings.add(`${name}: agents can download files without asking you.`);
    }
  }
  for (const kind of BROWSER_SESSION_KINDS) {
    const label = KIND_LABEL[kind];
    const access = file.access[kind];
    const approval = file.approval[kind];
    const was = confirmed.access[kind];
    const wasApproval = confirmed.approval[kind];
    const unasked = unaskedActions(file, kind);
    if (access.profile !== '' && access.profile !== was.profile) {
      const actions = unasked.map((list) => LIST_ACTION[list]);
      widenings.add(
        `${label} can use the profile "${access.profile}"${
          actions.length > 0
            ? ` and ${actions.join(' and ')} without asking you`
            : ''
        }.`,
      );
    }
    const can = (list: BrowserOriginList, without: boolean): string =>
      `${label}: agents can ${LIST_ACTION[list]}${without ? ' without asking you' : ''}.`;
    const rank = (capability: BrowserMaxCapability): number =>
      CAPABILITY_ORDER.indexOf(capability);
    for (const [capability, list] of [
      ['act', 'act'],
      ['act-evaluate', 'evaluate'],
    ] as const) {
      if (
        rank(access.maxCapability) >= rank(capability) &&
        rank(was.maxCapability) < rank(capability)
      ) {
        widenings.add(can(list, unasked.includes(list)));
      }
    }
    const { clickType, evaluate } = approval;
    if (
      stricter(CLICK_TYPE_ORDER, wasApproval.clickType, clickType) !== clickType
    ) {
      widenings.add(
        clickType === 'never'
          ? can('act', true)
          : `${label}: agents ask you once for each site, and then click and type there without asking you.`,
      );
    }
    if (stricter(EVALUATE_ORDER, wasApproval.evaluate, evaluate) !== evaluate) {
      widenings.add(can('evaluate', true));
    }
  }
  return [...widenings];
}

/** Sorted keys; every list of the policy is a set, so lists are sorted too. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).sort().join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

/** sha256 of the canonical JSON form. */
export function policyFingerprint(policy: BrowserPolicySnapshot): string {
  return createHash('sha256').update(canonicalJson(policy)).digest('hex');
}
