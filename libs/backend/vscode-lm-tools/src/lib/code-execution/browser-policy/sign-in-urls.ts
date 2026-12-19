/**
 * Built-in list of sign-in and account-security pages. No agent capability
 * works on them in a real profile, and no setting can make them usable.
 *
 * This is a documented MINIMUM, not a complete list: a sign-in page of a site
 * that is missing here is protected only by the origin allowlists and by the
 * password-field rule of the `type` tool.
 *
 * Two rule types:
 * - HOST rules: the whole host serves sign-in or account security. A pattern
 *   that covers such a host is refused in the read, act and evaluate lists.
 * - PATH rules: some paths of a general site. The site may be read-listed and
 *   act-listed: the paths stay denied at call time and in the document guard.
 *   It may not be evaluate-listed, because a script can send requests to every
 *   path of its origin without a navigation.
 *
 * Scheme and port are ignored, so a variant on another port is denied too.
 */

import type { BrowserOriginList } from './browser-policy.types';
import { parseHttpUrl, parseOriginPattern } from './origin-pattern';

interface HostRule {
  readonly host: string;
  readonly subdomains?: boolean;
}

interface PathRule extends HostRule {
  /** Path prefixes by whole segment. `*` stands for one segment. */
  readonly paths: readonly string[];
}

const HOST_RULES: readonly HostRule[] = [
  // Google
  { host: 'accounts.google.com', subdomains: true },
  { host: 'myaccount.google.com', subdomains: true },
  { host: 'passwords.google.com' },
  { host: 'accounts.youtube.com' },
  // Microsoft
  { host: 'microsoftonline.com', subdomains: true },
  { host: 'microsoftonline.us', subdomains: true },
  { host: 'partner.microsoftonline.cn', subdomains: true },
  { host: 'login.microsoft.com', subdomains: true },
  { host: 'login.windows.net', subdomains: true },
  { host: 'login.live.com', subdomains: true },
  { host: 'signup.live.com' },
  { host: 'account.live.com' },
  { host: 'account.microsoft.com' },
  { host: 'myaccount.microsoft.com' },
  { host: 'mysignins.microsoft.com' },
  { host: 'account.activedirectory.windowsazure.com' },
  { host: 'b2clogin.com', subdomains: true },
  { host: 'ciamlogin.com', subdomains: true },
  // Apple
  { host: 'appleid.apple.com', subdomains: true },
  { host: 'account.apple.com' },
  { host: 'idmsa.apple.com' },
  { host: 'iforgot.apple.com' },
  // AWS sign-in
  { host: 'signin.aws.amazon.com', subdomains: true },
  { host: 'signin.aws', subdomains: true },
  { host: 'signin.amazonaws.cn', subdomains: true },
  { host: 'amazoncognito.com', subdomains: true },
  // Amazon account host
  { host: 'account.amazon.com', subdomains: true },
  // Yahoo
  { host: 'login.yahoo.com', subdomains: true },
  { host: 'login.yahoo.co.jp', subdomains: true },
  // Atlassian
  { host: 'id.atlassian.com' },
  { host: 'auth.atlassian.com' },
  // Firefox
  { host: 'accounts.firefox.com' },
  // Salesforce
  { host: 'login.salesforce.com' },
  { host: 'test.salesforce.com' },
  // Identity providers: each tenant is a subdomain
  { host: 'okta.com', subdomains: true },
  { host: 'okta-emea.com', subdomains: true },
  { host: 'okta-gov.com', subdomains: true },
  { host: 'oktapreview.com', subdomains: true },
  { host: 'auth0.com', subdomains: true },
  { host: 'onelogin.com', subdomains: true },
  // OpenAI
  { host: 'auth.openai.com' },
  { host: 'auth0.openai.com' },
  // Meta account settings
  { host: 'accountscenter.facebook.com' },
  { host: 'accountscenter.instagram.com' },
];

const AMAZON_SITES = [
  'amazon.com',
  'amazon.ca',
  'amazon.com.mx',
  'amazon.com.br',
  'amazon.co.uk',
  'amazon.de',
  'amazon.fr',
  'amazon.it',
  'amazon.es',
  'amazon.nl',
  'amazon.se',
  'amazon.pl',
  'amazon.com.be',
  'amazon.com.tr',
  'amazon.ae',
  'amazon.sa',
  'amazon.eg',
  'amazon.in',
  'amazon.co.jp',
  'amazon.sg',
  'amazon.com.au',
] as const;

const X_PATHS = [
  '/login',
  '/logout',
  '/account',
  '/i/flow',
  '/i/oauth2',
  '/oauth',
  '/settings/account',
  '/settings/password',
  '/settings/security',
  '/settings/security_and_account_access',
  '/settings/apps_and_sessions',
] as const;

const PATH_RULES: readonly PathRule[] = [
  {
    host: 'github.com',
    paths: [
      '/login',
      '/session',
      '/sessions',
      '/password_reset',
      '/settings/admin',
      '/settings/applications',
      '/settings/apps',
      '/settings/auth',
      '/settings/emails',
      '/settings/keys',
      '/settings/passkeys',
      '/settings/personal-access-tokens',
      '/settings/security',
      '/settings/security-log',
      '/settings/sessions',
      '/settings/tokens',
      '/settings/two_factor_authentication',
      '/orgs/*/sso',
      '/enterprises/*/sso',
    ],
  },
  {
    host: 'gitlab.com',
    paths: [
      '/oauth',
      // Every account page: sign in, password, second factor, unlock.
      '/users/*',
      '/profile/account',
      '/profile/password',
      '/profile/two_factor_auth',
      '/-/profile/account',
      '/-/profile/keys',
      '/-/profile/password',
      '/-/profile/personal_access_tokens',
      '/-/profile/two_factor_auth',
      '/-/user_settings',
    ],
  },
  {
    host: 'paypal.com',
    subdomains: true,
    paths: [
      '/signin',
      '/*/signin',
      '/authflow',
      '/connect',
      '/myaccount/security',
      '/myaccount/settings',
      '/webapps/auth',
    ],
  },
  // Exact hosts only: `*.amazon.com` also serves the AWS console.
  ...AMAZON_SITES.flatMap((site): PathRule[] =>
    [site, `www.${site}`].map((host) => ({
      host,
      paths: ['/ap', '/ax', '/a/settings'],
    })),
  ),
  { host: 'x.com', subdomains: true, paths: X_PATHS },
  { host: 'twitter.com', subdomains: true, paths: X_PATHS },
  {
    host: 'facebook.com',
    subdomains: true,
    paths: [
      '/login',
      '/checkpoint',
      '/recover',
      '/password',
      '/reg',
      '/security',
      '/settings',
      '/two_factor',
      '/two_step_verification',
      '/dialog/oauth',
      '/*/dialog/oauth',
    ],
  },
  {
    host: 'linkedin.com',
    subdomains: true,
    paths: [
      '/login',
      '/checkpoint',
      '/uas',
      '/oauth',
      '/signup',
      '/psettings',
      '/mypreferences',
    ],
  },
];

/** Deeper percent-encoding than this has no honest use and counts as a match. */
const MAX_DECODE_PASSES = 8;

function hostMatches(rule: HostRule, host: string): boolean {
  return (
    host === rule.host ||
    (rule.subdomains === true && host.endsWith(`.${rule.host}`))
  );
}

/** Decodes ASCII escapes only. The rules are ASCII, and this cannot throw. */
function decodeAsciiOnce(path: string): string {
  return path.replace(/%([0-7][0-9a-f])/gi, (_escape, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}

/** Segments without empty parts, `.` parts and `;matrix` parameters. */
function segmentsOf(path: string): string[] {
  return path
    .toLowerCase()
    .replaceAll('\\', '/')
    .split('/')
    .map((segment) => segment.split(';')[0].trim())
    .filter((segment) => segment !== '' && segment !== '.');
}

function resolveParents(segments: readonly string[]): string[] {
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === '..') resolved.pop();
    else resolved.push(segment);
  }
  return resolved;
}

function segmentsMatchRule(
  segments: readonly string[],
  rulePath: string,
): boolean {
  const expected = rulePath.split('/').slice(1);
  return (
    segments.length >= expected.length &&
    expected.every(
      (part, index) =>
        part === '*' ||
        segments[index] === part ||
        // `/login.php`, `/session.json`
        segments[index].startsWith(`${part}.`),
    )
  );
}

/**
 * A server may decode a path more often than the URL parser does, so every
 * decoding level is checked, with and without `..` resolution.
 */
function pathMatches(pathname: string, rulePaths: readonly string[]): boolean {
  let path = pathname;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass++) {
    const raw = segmentsOf(path);
    const resolved = resolveParents(raw);
    if (
      rulePaths.some(
        (rule) =>
          segmentsMatchRule(raw, rule) || segmentsMatchRule(resolved, rule),
      )
    ) {
      return true;
    }
    const decoded = decodeAsciiOnce(path);
    if (decoded === path) return false;
    path = decoded;
  }
  return true;
}

/**
 * True for a sign-in or account-security page. Returns false for text that is
 * not an http or https URL: callers deny such a URL because no list matches it.
 */
export function isSignInOrAccountSecurityUrl(url: string): boolean {
  const parsed = parseHttpUrl(url);
  if (!parsed) return false;
  const host = parsed.hostname.replace(/\.+$/, '');
  return (
    HOST_RULES.some((rule) => hostMatches(rule, host)) ||
    PATH_RULES.some(
      (rule) =>
        hostMatches(rule, host) && pathMatches(parsed.pathname, rule.paths),
    )
  );
}

/**
 * True when `pattern` must be refused in `list`, because it matches at least
 * one host with a rule. A pattern that does not parse is refused too.
 */
export function originPatternCoversSignIn(
  pattern: string,
  list: BrowserOriginList,
): boolean {
  const parsed = parseOriginPattern(pattern);
  if (!parsed) return true;
  const covers = (rule: HostRule): boolean =>
    parsed.wildcard
      ? rule.host.endsWith(`.${parsed.host}`) ||
        (rule.subdomains === true && hostMatches(rule, parsed.host))
      : hostMatches(rule, parsed.host);
  return (
    HOST_RULES.some(covers) || (list === 'evaluate' && PATH_RULES.some(covers))
  );
}
