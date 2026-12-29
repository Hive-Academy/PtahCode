import {
  isSignInOrAccountSecurityUrl,
  originPatternCoversSignIn,
} from './sign-in-urls';

describe('isSignInOrAccountSecurityUrl', () => {
  it.each([
    'https://accounts.google.com/v3/signin',
    'http://accounts.google.com/',
    'https://accounts.google.com:8443/',
    'https://accounts.google.com./',
    'https://ACCOUNTS.google.com/',
    'https://myaccount.google.com/security',
    'https://login.microsoftonline.com/common/oauth2',
    'https://login.live.com/',
    'https://appleid.apple.com/',
    'https://signin.aws.amazon.com/signin',
    'https://us-east-1.signin.aws.amazon.com/',
    'https://login.yahoo.com/',
    'https://id.atlassian.com/login',
    'https://accounts.firefox.com/',
    'https://login.salesforce.com/',
    'https://tenant.okta.com/app',
    'https://tenant.eu.auth0.com/login',
    'https://tenant.onelogin.com/',
    'https://auth.openai.com/',
    'https://github.com/login',
    'https://github.com/login/oauth/authorize?client_id=1',
    'https://github.com/session',
    'https://github.com/sessions/two-factor',
    'https://github.com/settings/security',
    'https://github.com/password_reset',
    'https://github.com/orgs/acme/sso',
    'https://gitlab.com/users/sign_in',
    'https://gitlab.com/users/sign_in.json',
    'https://gitlab.com/-/profile/two_factor_auth',
    'https://gitlab.com/-/user_settings/password/edit',
    'https://www.paypal.com/signin',
    'https://www.paypal.com/us/signin',
    'https://www.amazon.com/ap/signin',
    'https://www.amazon.co.uk/ap/mfa',
    'https://x.com/i/flow/login',
    'https://mobile.twitter.com/login',
    'https://www.facebook.com/login.php',
    'https://m.facebook.com/checkpoint/1',
    'https://www.linkedin.com/uas/login',
  ])('denies %s', (url) => {
    expect(isSignInOrAccountSecurityUrl(url)).toBe(true);
  });

  it.each([
    'https://github.com/LOGIN',
    'https://github.com/login/',
    'https://github.com//login',
    'https://github.com/./login',
    'https://github.com/acme/../login',
    'https://github.com/%6cogin',
    'https://github.com/%256cogin',
    'https://github.com/%2flogin',
    'https://github.com/acme/%252e%252e/login',
    'https://github.com/login%2f..%2facme',
    'https://github.com/login;x=1',
    'https://github.com/settings%2Fsecurity',
    'https://github.com\\login',
    `https://github.com/%${'25'.repeat(20)}6cogin`,
  ])('denies the path variant %s', (url) => {
    expect(isSignInOrAccountSecurityUrl(url)).toBe(true);
  });

  it.each([
    'https://github.com/',
    'https://github.com/acme/login',
    'https://github.com/loginova',
    'https://github.com/settings/profile',
    'https://github.com/acme/repo/blob/main/100%25.md',
    'https://github.com/acme/%zz',
    'https://gitlab.com/acme/repo',
    'https://www.amazon.com/dp/B000',
    'https://docs.google.com/document/d/1',
    'https://notokta.com/',
    'https://accounts.google.com.evil.com/',
    'https://accounts.google.com@evil.com/',
    'about:blank',
    'junk',
  ])('does not match %s', (url) => {
    expect(isSignInOrAccountSecurityUrl(url)).toBe(false);
  });
});

describe('originPatternCoversSignIn', () => {
  const lists = ['read', 'act', 'evaluate'] as const;

  it.each([
    'https://accounts.google.com',
    'https://accounts.google.com:8443',
    'https://*.google.com',
    'https://*.apple.com',
    'https://tenant.okta.com',
    'https://*.okta.com',
    'https://*.tenant.okta.com',
    'https://*.aws.amazon.com',
    'not a pattern',
  ])('refuses %s in all lists', (pattern) => {
    expect(lists.map((l) => originPatternCoversSignIn(pattern, l))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it.each([
    'https://github.com',
    'https://gitlab.com',
    'https://www.paypal.com',
    'https://*.linkedin.com',
    'https://x.com',
  ])('refuses %s in the evaluate list only', (pattern) => {
    expect(lists.map((l) => originPatternCoversSignIn(pattern, l))).toEqual([
      false,
      false,
      true,
    ]);
  });

  it.each([
    'https://example.com',
    'https://mail.google.com',
    'https://*.github.com',
    'https://console.aws.amazon.com',
  ])('accepts %s in all lists', (pattern) => {
    expect(lists.map((l) => originPatternCoversSignIn(pattern, l))).toEqual([
      false,
      false,
      false,
    ]);
  });
});
