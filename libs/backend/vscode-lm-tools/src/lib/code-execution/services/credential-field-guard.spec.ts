/**
 * @jest-environment jsdom
 *
 * Specs for the credential field guard: the decision on a descriptor, and the
 * page probe against a real DOM.
 */

import {
  FOCUSED_FIELD_PROBE_EXPRESSION,
  isCredentialField,
  type FocusedFieldDescriptor,
} from './credential-field-guard';

function field(
  overrides: Partial<FocusedFieldDescriptor> = {},
): FocusedFieldDescriptor {
  return {
    editable: true,
    type: 'text',
    autocomplete: '',
    name: '',
    id: '',
    ariaLabel: '',
    placeholder: '',
    ...overrides,
  };
}

describe('isCredentialField', () => {
  it('refuses type=password', () => {
    expect(isCredentialField(field({ type: 'password' }))).toEqual({
      refuse: true,
      reason: 'password-type',
    });
  });

  it.each([
    'current-password',
    'new-password',
    'one-time-code',
    'section-login Current-Password',
  ])('refuses autocomplete=%s', (autocomplete) => {
    expect(isCredentialField(field({ autocomplete }))).toEqual({
      refuse: true,
      reason: 'credential-autocomplete',
    });
  });

  it.each([
    'password',
    'userPassword',
    'login_passwd',
    'txtPwd',
    'passCode',
    'pass',
    'pin',
    'cardPin',
    'PIN-code',
    'pin1',
    'otp',
    'otpCode',
    'smsOtp',
    'otp-3',
    'one-time code',
    'oneTimeCode',
    'One-time passcode',
    '2fa',
    'enable2FA',
    'user_2fa_code',
    'mfaToken',
    'totp',
    'totpSecret',
    'Verification code',
    'verificationCode',
    'security-code',
    'authCode',
    'Authentication code',
    'recoveryCode',
    'backup code',
    'Recovery key',
  ])('refuses the label "%s" in each labelled attribute', (label) => {
    for (const key of ['name', 'id', 'ariaLabel', 'placeholder'] as const) {
      expect(isCredentialField(field({ [key]: label }))).toEqual({
        refuse: true,
        reason: 'credential-name',
      });
    }
  });

  it.each([
    'search',
    'q',
    'email',
    'username',
    'comment',
    'spinner',
    'opinion',
    'shipping',
    'shippingAddress',
    'footprint',
    'hotpink',
    'zip code',
    'author',
    'country-code',
    'compass',
    'pinned',
    'session-e2fa91',
  ])('accepts the label "%s"', (label) => {
    expect(
      isCredentialField(field({ name: label, id: label, placeholder: label })),
    ).toEqual({ refuse: false });
  });

  it.each([
    null,
    undefined,
    'text',
    {},
    { editable: true },
    { ...field(), name: 1 },
    field({ editable: false }),
  ])(
    'refuses a descriptor that does not describe an editable field: %j',
    (d) => {
      expect(isCredentialField(d)).toEqual({
        refuse: true,
        reason: 'unreadable-target',
      });
    },
  );
});

describe('FOCUSED_FIELD_PROBE_EXPRESSION', () => {
  const probe = (): unknown => window.eval(FOCUSED_FIELD_PROBE_EXPRESSION);
  const focus = (element: Element | null | undefined): void =>
    (element as HTMLElement).focus();

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('describes the focused input', () => {
    document.body.innerHTML =
      '<input type="email" name="mail" id="m" autocomplete="username" aria-label="Email" placeholder="you">';
    focus(document.querySelector('input'));
    expect(probe()).toEqual({
      editable: true,
      type: 'email',
      autocomplete: 'username',
      name: 'mail',
      id: 'm',
      ariaLabel: 'Email',
      placeholder: 'you',
    });
    expect(isCredentialField(probe()).refuse).toBe(false);
  });

  it('follows focus into nested open shadow roots', () => {
    document.body.innerHTML = '<div id="outer"></div>';
    const outer = document
      .querySelector('#outer')
      ?.attachShadow({ mode: 'open' }) as ShadowRoot;
    outer.innerHTML = '<div id="inner"></div>';
    const inner = outer
      .querySelector('#inner')
      ?.attachShadow({ mode: 'open' }) as ShadowRoot;
    inner.innerHTML = '<input type="password" id="secret">';
    focus(inner.querySelector('input'));
    expect(probe()).toMatchObject({ type: 'password', id: 'secret' });
  });

  it('reports the host of a closed shadow root as unreadable', () => {
    document.body.innerHTML = '<div id="host"></div>';
    const closed = document
      .querySelector('#host')
      ?.attachShadow({ mode: 'closed' }) as ShadowRoot;
    closed.innerHTML = '<input type="password">';
    focus(closed.querySelector('input'));
    expect(isCredentialField(probe()).reason).toBe('unreadable-target');
  });

  it('reports an iframe, and a page without a focused field, as unreadable', () => {
    document.body.innerHTML = '<iframe tabindex="0"></iframe>';
    expect(isCredentialField(probe()).reason).toBe('unreadable-target');
    focus(document.querySelector('iframe'));
    expect(document.activeElement?.localName).toBe('iframe');
    expect(isCredentialField(probe()).reason).toBe('unreadable-target');
  });
});
