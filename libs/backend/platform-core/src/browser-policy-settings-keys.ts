/**
 * Settings keys of the real-profile browser policy: names, defaults and the
 * per-profile key pattern. The one source for the settings registry here and
 * for the policy parser in `vscode-lm-tools`.
 */

export const BROWSER_SESSION_KINDS = ['main', 'child', 'unattended'] as const;
export type BrowserSessionKindKey = (typeof BROWSER_SESSION_KINDS)[number];

export const BROWSER_REAL_PROFILE_ENABLED_KEY = 'browser.realProfile.enabled';
export const BROWSER_PROFILES_KEY = 'browser.profiles';
export const BROWSER_AUDIT_RETENTION_DAYS_KEY = 'browser.audit.retentionDays';
export const BROWSER_CHROME_PATH_KEY = 'browser.chromePath';

export const BROWSER_PROFILE_SETTING_FIELDS = [
  'readOrigins',
  'actOrigins',
  'evaluateOrigins',
  'allowDownloads',
] as const;

export function browserAccessKey(
  kind: BrowserSessionKindKey,
  field: 'profile' | 'maxCapability',
): string {
  return `browser.access.${kind}.${field}`;
}

export function browserApprovalKey(
  kind: BrowserSessionKindKey,
  field: 'clickType' | 'evaluate',
): string {
  return `browser.approval.${kind}.${field}`;
}

export function browserProfileKey(
  id: string,
  field: (typeof BROWSER_PROFILE_SETTING_FIELDS)[number],
): string {
  return `browser.profile.${id}.${field}`;
}

/** Matches exactly the keys that `browserProfileKey` builds for a valid id. */
export const BROWSER_PROFILE_SETTING_KEY_PATTERN =
  /^browser\.profile\.[a-z0-9][a-z0-9-]{0,31}\.(?:readOrigins|actOrigins|evaluateOrigins|allowDownloads)$/;

/**
 * Defaults of every key that is not per profile. Disabled and empty: no
 * session reaches a real profile. Nobody can answer a prompt of an unattended
 * session, so its approval defaults to `never` and its capability to `read`.
 */
export const BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS: Readonly<
  Record<string, unknown>
> = Object.freeze({
  [BROWSER_REAL_PROFILE_ENABLED_KEY]: false,
  [BROWSER_PROFILES_KEY]: Object.freeze([]),
  [BROWSER_AUDIT_RETENTION_DAYS_KEY]: 30,
  [BROWSER_CHROME_PATH_KEY]: '',
  ...Object.fromEntries(
    BROWSER_SESSION_KINDS.flatMap((kind): [string, unknown][] => {
      const unattended = kind === 'unattended';
      const approval = unattended ? 'never' : 'always';
      return [
        [browserAccessKey(kind, 'profile'), ''],
        [browserAccessKey(kind, 'maxCapability'), unattended ? 'read' : 'act'],
        [browserApprovalKey(kind, 'clickType'), approval],
        [browserApprovalKey(kind, 'evaluate'), approval],
      ];
    }),
  ),
});

/** True for every key that can change what an agent may do in a real profile. */
export function isBrowserPolicySettingKey(key: string): boolean {
  return (
    Object.hasOwn(BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS, key) ||
    BROWSER_PROFILE_SETTING_KEY_PATTERN.test(key)
  );
}
