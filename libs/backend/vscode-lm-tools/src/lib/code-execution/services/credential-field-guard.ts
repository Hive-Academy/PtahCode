/**
 * Credential field guard for a real browser profile.
 *
 * Ptah never types a password, a one-time code or a recovery code. The driver
 * evaluates FOCUSED_FIELD_PROBE_EXPRESSION on the page after it focuses the
 * target, and passes the result to isCredentialField() before it inserts text.
 * The result comes from page script, so a missing or malformed value refuses.
 */

/** What the probe reports about the element that would receive the text. */
export interface FocusedFieldDescriptor {
  /** True for an input, a textarea or a content-editable element. */
  readonly editable: boolean;
  readonly type: string;
  readonly autocomplete: string;
  readonly name: string;
  readonly id: string;
  readonly ariaLabel: string;
  readonly placeholder: string;
}

export type CredentialFieldReason =
  | 'unreadable-target'
  | 'password-type'
  | 'credential-autocomplete'
  | 'credential-name';

export interface CredentialFieldDecision {
  readonly refuse: boolean;
  readonly reason?: CredentialFieldReason;
}

/**
 * Describes the focused element, through open shadow roots. An iframe, and the
 * host of a closed shadow root, hide the real target: both report
 * `editable: false`, which isCredentialField() refuses.
 */
export const FOCUSED_FIELD_PROBE_EXPRESSION = `(() => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) {
    el = el.shadowRoot.activeElement;
  }
  if (!el) return null;
  const tag = String(el.localName).toLowerCase();
  const attr = (name) => String(el.getAttribute(name) || '');
  return {
    editable: tag === 'input' || tag === 'textarea' || el.isContentEditable === true,
    type: tag === 'input' ? String(el.type || '') : '',
    autocomplete: attr('autocomplete'),
    name: attr('name'),
    id: attr('id'),
    ariaLabel: attr('aria-label'),
    placeholder: attr('placeholder'),
  };
})()`;

const CREDENTIAL_AUTOCOMPLETE: ReadonlySet<string> = new Set([
  'current-password',
  'new-password',
  'one-time-code',
]);

/**
 * Matched against normalizeLabel() output: lower case words separated by one
 * space. `pin` and `otp` are whole words only, because they are part of
 * ordinary words ("shipping", "spinner", "footprint").
 */
const CREDENTIAL_LABELS: readonly RegExp[] = [
  /password|passwd|passcode|passphrase|pwd/,
  /\bpass (?:word|wd|code|phrase)/,
  /^pass$/,
  /\bpin(?: ?code)?\d*\b/,
  /\b(?:sms|email|login|user)?otp(?:code|input|field)?\d*\b/,
  /\bone ?time ?(?:pass ?)?code/,
  /\b\p{L}*2fa(?:code|input|field)?\b/u,
  /totp/,
  /\bmfa/,
  /\b(?:two|2) ?factor/,
  /\b(?:verification|security|auth|authentication|authenticator) ?code/,
  /\b(?:recovery|backup) ?(?:code|key)/,
];

/** Splits camelCase and separators into lower case words. */
function normalizeLabel(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function isFocusedFieldDescriptor(
  value: unknown,
): value is FocusedFieldDescriptor {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const field = value as Record<string, unknown>;
  return (
    typeof field['editable'] === 'boolean' &&
    ['type', 'autocomplete', 'name', 'id', 'ariaLabel', 'placeholder'].every(
      (key) => typeof field[key] === 'string',
    )
  );
}

/**
 * Decides whether Ptah must refuse to type into the probed element.
 *
 * @param descriptor - Probe result. Untrusted: anything that is not a complete
 *   FocusedFieldDescriptor refuses.
 */
export function isCredentialField(
  descriptor: unknown,
): CredentialFieldDecision {
  if (!isFocusedFieldDescriptor(descriptor) || !descriptor.editable) {
    return { refuse: true, reason: 'unreadable-target' };
  }
  if (descriptor.type.trim().toLowerCase() === 'password') {
    return { refuse: true, reason: 'password-type' };
  }
  const autocompleteTokens = descriptor.autocomplete.toLowerCase().split(/\s+/);
  if (autocompleteTokens.some((token) => CREDENTIAL_AUTOCOMPLETE.has(token))) {
    return { refuse: true, reason: 'credential-autocomplete' };
  }
  const labels = [
    descriptor.name,
    descriptor.id,
    descriptor.ariaLabel,
    descriptor.placeholder,
  ].map(normalizeLabel);
  if (
    labels.some((label) =>
      CREDENTIAL_LABELS.some((pattern) => pattern.test(label)),
    )
  ) {
    return { refuse: true, reason: 'credential-name' };
  }
  return { refuse: false };
}
