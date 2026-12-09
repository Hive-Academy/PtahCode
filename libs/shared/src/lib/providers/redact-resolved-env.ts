/**
 * The one redactor every provider-env diagnostic uses (#1715, B15).
 *
 * A diagnostic may say **which** provider names are set and **which host** a
 * route points at. It may never carry a value: not a key, not a token, not a
 * full base URL (a URL can hold userinfo or a `?key=` query), and not a
 * config directory (a path names the user). Every logger, telemetry or
 * permission-prompt path that can see a resolved provider env or a composed
 * child env goes through this module instead of formatting the env itself.
 */

import { AUTH_ENV_KEYS, type AuthEnv } from '../types/auth-env.types';
import {
  ANTHROPIC_ROUTING_ENV_VAR,
  PROVIDER_CONFIG_LOCATION_ENV_VARS,
  PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP,
  providerCredentialEnvVars,
} from './provider-env-vars';

/** The placeholder that stands in for a removed value. */
export const REDACTED_ENV_VALUE = '[redacted]';

/**
 * Every name a presence summary reports: the strip set's credential and
 * routing names, the tier names, the provider keys held out of the strip set
 * (they are still credentials), and the config-location names (routing
 * identity: they select whose account a child uses).
 */
export function diagnosticEnvNames(): readonly string[] {
  return [
    ...new Set<string>([
      ...providerCredentialEnvVars(),
      ...AUTH_ENV_KEYS,
      ...PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP,
      ...PROVIDER_CONFIG_LOCATION_ENV_VARS,
    ]),
  ].sort();
}

/** Names whose value is a secret: a match anywhere in text is removed. */
function secretEnvNames(): readonly string[] {
  return [
    ...new Set<string>([
      ...providerCredentialEnvVars(),
      ...PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP,
    ]),
  ];
}

/**
 * The names whose **value** a diagnostic hides: credentials, the route and
 * the config locations. The tier names are left out on purpose — a model id
 * is not a secret, and hiding it would only make logs harder to read.
 */
export function providerIdentityEnvNames(): readonly string[] {
  return [
    ...new Set<string>([
      ...secretEnvNames(),
      ...PROVIDER_CONFIG_LOCATION_ENV_VARS,
    ]),
  ].sort();
}

/** Case-folded membership: Windows env names are case-insensitive. */
function hasName(names: readonly string[], key: string): boolean {
  const upper = key.toUpperCase();
  return names.some((name) => name.toUpperCase() === upper);
}

/** True when `key` names a provider credential, route or config location. */
export function isProviderIdentityEnvName(key: string): boolean {
  return hasName(providerIdentityEnvNames(), key);
}

/**
 * The host of a base URL, and nothing else: no scheme, userinfo, port, path
 * or query. `null` when the value is empty or not a URL, so a malformed
 * value is never echoed back as its own "host".
 */
export function baseUrlHost(value: string | undefined | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const host = new URL(trimmed).hostname;
    return host.length > 0 ? host : null;
  } catch {
    // degradation-audit: optional-capability - a value that is not a URL has no host to report; the caller prints a placeholder instead
    return null;
  }
}

/** What a diagnostic may say about a provider env. */
export interface RedactedProviderEnv {
  /** Diagnostic names that carry a non-empty value, sorted. */
  readonly set: readonly string[];
  /** Diagnostic names that are absent or empty, sorted. */
  readonly unset: readonly string[];
  /** Host of `ANTHROPIC_BASE_URL`, or `null`. */
  readonly baseUrlHost: string | null;
}

/**
 * Presence booleans for every diagnostic name, plus the base URL host.
 * Matches names case-insensitively, so a Windows `anthropic_api_key` counts.
 */
export function redactResolvedEnv(
  env: Readonly<Record<string, string | undefined>> | AuthEnv,
): RedactedProviderEnv {
  const present = new Set<string>();
  let routeValue: string | undefined;
  const routeUpper = ANTHROPIC_ROUTING_ENV_VAR.toUpperCase();
  const names = diagnosticEnvNames();
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string' || value.length === 0) continue;
    const upper = key.toUpperCase();
    const name = names.find((n) => n.toUpperCase() === upper);
    if (name === undefined) continue;
    present.add(name);
    if (upper === routeUpper) routeValue = value;
  }
  return {
    set: names.filter((n) => present.has(n)),
    unset: names.filter((n) => !present.has(n)),
    baseUrlHost: baseUrlHost(routeValue),
  };
}

/** One-line form for a log message: `set=[A, B] host=example.com`. */
export function formatRedactedEnv(summary: RedactedProviderEnv): string {
  const host = summary.baseUrlHost ?? 'none';
  return `set=[${summary.set.join(', ')}] host=${host}`;
}

/**
 * The value to show for one env entry in a structured diagnostic (a
 * permission prompt, a telemetry field): the base URL becomes its host, any
 * other identity name becomes {@link REDACTED_ENV_VALUE}, and any other name
 * is returned unchanged.
 */
export function redactProviderEnvEntry(key: string, value: unknown): unknown {
  if (!isProviderIdentityEnvName(key)) return value;
  if (key.toUpperCase() === ANTHROPIC_ROUTING_ENV_VAR.toUpperCase()) {
    const host = typeof value === 'string' ? baseUrlHost(value) : null;
    return host === null ? REDACTED_ENV_VALUE : `[host ${host}]`;
  }
  return REDACTED_ENV_VALUE;
}

const namesPattern = providerIdentityEnvNames()
  .map((name) => name.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'))
  .join('|');
// One shell word after `NAME=` on the same line: closed quoted segments,
// backslash escapes, unquoted runs, and a stray (unclosed) quote character,
// which is consumed alone so the word still ends at whitespace. The
// separator never crosses a newline: in a command, the next line is the next
// command, and the permission prompt must keep showing it.
const assignment = new RegExp(
  String.raw`(?<!\w)(${namesPattern})([ \t]*[=:][ \t]*)((?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[^\r\n]|[^\s"'\\]|["'])+)`,
  'gi',
);
const receivedPayload = new RegExp(
  String.raw`(options\.env\[(["'])(?:${namesPattern})\2\][^\r\n]*?\bReceived)\b[^\r\n]*`,
  'gi',
);
const jsonField = new RegExp(
  String.raw`"(${namesPattern})"(\s*:\s*)("(?:\\.|[^"\\])*")`,
  'gi',
);

/** Mask provider assignments in commands and serialized diagnostic text. */
export function redactProviderEnvAssignments(text: string, placeholder = REDACTED_ENV_VALUE): string {
  function replacement(name: string, value: string): string {
    const host = name.toUpperCase() === ANTHROPIC_ROUTING_ENV_VAR ? baseUrlHost(value) : null;
    return host ? `[host ${host}]` : placeholder;
  }
  return text.replace(jsonField, (_match, name: string, separator: string, literal: string) => {
    let value = '';
    try {
      value = JSON.parse(literal) as string;
    } catch {
      // Malformed JSON still needs redaction.
    }
    return `"${name}"${separator}"${replacement(name, value)}"`;
  }).replace(assignment, (_match, name: string, separator: string, literal: string) => {
    const quote = /^(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*')$/.test(literal) ? literal[0] : '';
    const value = literal.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g,
      (_segment, single?: string, double?: string, escaped?: string) =>
        single ?? double?.replace(/\\\n/g, '').replace(/\\(["\\$\x60])/g, '$1') ?? escaped ?? '');
    return `${name}${separator}${quote}${replacement(name, value)}${quote}`;
  });
}

/** Shortest value worth searching for; shorter ones would mask ordinary text. */
const MIN_SECRET_LENGTH = 6;

/**
 * Remove from `text` every value that `env` holds for a secret provider name
 * (credentials and the base URL). For error paths: a spawn failure message
 * can quote an env value (Node's null-byte check prints it), so the message
 * is cleaned against the env the spawn was given before anyone logs it.
 */
export function redactEnvValues(
  text: string,
  env: Readonly<Record<string, string | undefined>> | undefined,
): string {
  let redacted = text.replace(receivedPayload, '$1 ' + REDACTED_ENV_VALUE);
  if (!env || !redacted) return redacted;
  const secrets = providerIdentityEnvNames();
  const values: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string' || !value || !hasName(secrets, key)) continue;
    // eslint-disable-next-line no-control-regex
    const hasControl = /[\x00-\x1f\x7f-\x9f]/.test(value);
    if (!hasControl && value.length < MIN_SECRET_LENGTH) continue;
    values.push(value);
    if (hasControl) {
      values.push(JSON.stringify(value).slice(1, -1));
      const inspected = Array.from(value, (char) => {
        const code = char.charCodeAt(0);
        if ((code < 32 && !'\b\t\n\f\r'.includes(char)) || (code >= 127 && code <= 159)) {
          return '\\x' + code.toString(16).padStart(2, '0').toUpperCase();
        }
        return char === '"' ? char : JSON.stringify(char).slice(1, -1);
      }).join('');
      values.push(inspected, inspected.replace(/'/g, "\\'"));
    }
    // Node prints a control character escaped (`\x00`), so the raw value
    // never appears in its message; each printable run of it does.
    // eslint-disable-next-line no-control-regex
    for (const run of value.split(/[\x00-\x1f\x7f]+/)) {
      if (run.length >= MIN_SECRET_LENGTH && run !== value) values.push(run);
    }
  }
  // Longest first, so a value that contains another is removed whole.
  values.sort((a, b) => b.length - a.length);
  for (const value of values) {
    if (value.length < 16) {
      redacted = redacted.split(value).join(REDACTED_ENV_VALUE);
      continue;
    }
    // Node may abbreviate an inspected value. Consume the entire matching prefix.
    const prefix = value.slice(0, 16);
    let start = 0;
    let result = '';
    for (let index = redacted.indexOf(prefix); index !== -1; index = redacted.indexOf(prefix, start)) {
      let length = prefix.length;
      while (length < value.length && redacted[index + length] === value[length]) length++;
      result += redacted.slice(start, index) + REDACTED_ENV_VALUE;
      start = index + length;
    }
    redacted = result + redacted.slice(start);
  }
  return redacted;
}
