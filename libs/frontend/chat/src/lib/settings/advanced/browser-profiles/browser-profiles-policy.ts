import type {
  BrowserClickTypeApprovalView,
  BrowserEvaluateApprovalView,
  BrowserMaxCapabilityView,
  BrowserPolicyView,
  BrowserProfileRightsView,
  BrowserSessionKindView,
} from '@ptah-extension/shared';

export type SiteList = 'readOrigins' | 'actOrigins' | 'evaluateOrigins';
export type KindAccess = BrowserPolicyView['access'][BrowserSessionKindView];
export type KindApproval =
  BrowserPolicyView['approval'][BrowserSessionKindView];

export const SESSION_KINDS: readonly BrowserSessionKindView[] = [
  'main',
  'child',
  'unattended',
];
export const RETENTION_MIN_DAYS = 1;
export const RETENTION_MAX_DAYS = 365;

const NO_RIGHTS: BrowserProfileRightsView = {
  readOrigins: [],
  actOrigins: [],
  evaluateOrigins: [],
  allowDownloads: false,
};
const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** The same shape as `parseOriginPattern` of the host, which decides. This check only helps the user. */
const SITE =
  /^(https?):\/\/(\*\.)?(\[[0-9a-f:.]+\]|[^\s/?#@\\*:[\]%]+)(?::(\d{1,5}))?$/i;
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

export function profileIdError(
  id: string,
  existing: readonly string[],
): string | null {
  if (!PROFILE_ID.test(id)) {
    return 'Use 1 to 32 characters: a to z, 0 to 9 and hyphens. Do not start with a hyphen.';
  }
  return existing.includes(id) ? 'This profile is already in the list.' : null;
}

/** The canonical form of a site, or null. A single trailing slash, as a browser copies it, is accepted. */
export function parseSite(input: string): string | null {
  const match = SITE.exec(input.trim().replace(/([^/])\/$/, '$1'));
  if (!match) return null;
  const wildcard = match[2] !== undefined;
  const address = `${match[1]}://${match[3]}${match[4] === undefined ? '' : `:${match[4]}`}`;
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  const labels = url.hostname.split('.');
  if (labels.includes('')) return null;
  if (
    wildcard &&
    (labels.length < 2 ||
      url.hostname.startsWith('[') ||
      IPV4.test(url.hostname))
  )
    return null;
  return `${url.protocol}//${wildcard ? '*.' : ''}${url.host}`;
}

export function rightsOf(
  policy: BrowserPolicyView,
  id: string,
): BrowserProfileRightsView {
  return Object.hasOwn(policy.profile, id) ? policy.profile[id] : NO_RIGHTS;
}

export function retentionError(days: number): string | null {
  return Number.isInteger(days) &&
    days >= RETENTION_MIN_DAYS &&
    days <= RETENTION_MAX_DAYS
    ? null
    : `Enter a whole number from ${RETENTION_MIN_DAYS} to ${RETENTION_MAX_DAYS}.`;
}

/** Every list of the policy is a set, so the order does not count. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).sort().join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function samePolicy(
  a: BrowserPolicyView,
  b: BrowserPolicyView,
): boolean {
  return canonical(a) === canonical(b);
}

export function withProfile(
  policy: BrowserPolicyView,
  id: string,
): BrowserPolicyView {
  return {
    ...policy,
    profiles: [...policy.profiles, id],
    profile: { ...policy.profile, [id]: NO_RIGHTS },
  };
}

/** Removes the profile and its rights. A session kind that used it gets the temporary browser. */
export function withoutProfile(
  policy: BrowserPolicyView,
  id: string,
): BrowserPolicyView {
  return {
    ...policy,
    profiles: policy.profiles.filter((entry) => entry !== id),
    profile: Object.fromEntries(
      Object.entries(policy.profile).filter(([entry]) => entry !== id),
    ),
    access: perKind((kind) => {
      const access = policy.access[kind];
      return access.profile === id ? { ...access, profile: '' } : access;
    }),
  };
}

function perKind<T>(
  build: (kind: BrowserSessionKindView) => T,
): Record<BrowserSessionKindView, T> {
  return {
    main: build('main'),
    child: build('child'),
    unattended: build('unattended'),
  };
}

const pick = <T>(base: T, mine: T, next: T): T =>
  Object.is(mine, base) ? next : mine;

function pickList(
  base: readonly string[],
  mine: readonly string[],
  next: readonly string[],
): string[] {
  const kept = next.filter(
    (entry) => !base.includes(entry) || mine.includes(entry),
  );
  return [
    ...kept,
    ...mine.filter((entry) => !base.includes(entry) && !next.includes(entry)),
  ];
}

/**
 * Puts the edits of the user (`base` to `mine`) on top of a newer policy. An edit that the user did
 * not make never comes back, for example the main switch after "Revoke now".
 */
export function rebasePolicy(
  base: BrowserPolicyView,
  mine: BrowserPolicyView,
  next: BrowserPolicyView,
): BrowserPolicyView {
  const profiles = pickList(base.profiles, mine.profiles, next.profiles);
  return {
    enabled: pick(base.enabled, mine.enabled, next.enabled),
    chromePath: pick(base.chromePath, mine.chromePath, next.chromePath),
    auditRetentionDays: pick(
      base.auditRetentionDays,
      mine.auditRetentionDays,
      next.auditRetentionDays,
    ),
    profiles,
    profile: Object.fromEntries(
      profiles.map((id): [string, BrowserProfileRightsView] => {
        const [b, m, n] = [
          rightsOf(base, id),
          rightsOf(mine, id),
          rightsOf(next, id),
        ];
        return [
          id,
          {
            readOrigins: pickList(b.readOrigins, m.readOrigins, n.readOrigins),
            actOrigins: pickList(b.actOrigins, m.actOrigins, n.actOrigins),
            evaluateOrigins: pickList(
              b.evaluateOrigins,
              m.evaluateOrigins,
              n.evaluateOrigins,
            ),
            allowDownloads: pick(
              b.allowDownloads,
              m.allowDownloads,
              n.allowDownloads,
            ),
          },
        ];
      }),
    ),
    access: perKind((kind) => {
      const [b, m, n] = [
        base.access[kind],
        mine.access[kind],
        next.access[kind],
      ];
      const profile = pick(b.profile, m.profile, n.profile);
      return {
        profile: profiles.includes(profile) ? profile : '',
        maxCapability: pick<BrowserMaxCapabilityView>(
          b.maxCapability,
          m.maxCapability,
          n.maxCapability,
        ),
      };
    }),
    approval: perKind((kind) => {
      const [b, m, n] = [
        base.approval[kind],
        mine.approval[kind],
        next.approval[kind],
      ];
      return {
        clickType: pick<BrowserClickTypeApprovalView>(
          b.clickType,
          m.clickType,
          n.clickType,
        ),
        evaluate: pick<BrowserEvaluateApprovalView>(
          b.evaluate,
          m.evaluate,
          n.evaluate,
        ),
      };
    }),
  };
}
