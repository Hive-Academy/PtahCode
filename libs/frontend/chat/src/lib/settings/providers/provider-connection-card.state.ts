import { CONNECTION_DISPLAY_NAMES } from '@ptah-extension/shared';
import type {
  CodexCommandResult,
  CodexHomeSnapshot,
  ConnectionCheckRecord,
  EffectiveRouteProvider,
} from '@ptah-extension/shared';
import { PROVIDER_BRAND_SLUGS } from '@ptah-extension/ui';
import { pairMarkProviderId } from './connection-pairs';

/**
 * Pure derivations for the compact connection card (plan :627-636, design-spec state table): the
 * resolved state, its label, one-line copy, tone and dot, and the single inline action the card
 * keeps. The component holds no state logic of its own.
 */

/** Status inputs: the state table's states plus the wire values of `EffectiveRouteProvider['status']`. */
export type ProviderConnectionCardStatus =
  | 'active'
  | 'connected'
  | 'needs-key'
  | 'unauthenticated'
  | 'unreachable'
  | 'not-installed'
  | 'not-configured'
  | 'checking'
  | 'not-checked'
  | 'check-unavailable'
  | EffectiveRouteProvider['status'];

/** Canonical resolved state (design-spec state table). */
export type ResolvedConnectionState =
  | 'active'
  | 'connected'
  | 'needs-key'
  | 'unauthenticated'
  | 'unreachable'
  | 'not-installed'
  | 'not-configured'
  | 'checking'
  | 'not-checked'
  | 'check-unavailable'
  | 'check-failed'
  | 'authentication-deferred';

export type ConnectionCardTone = 'neutral' | 'primary' | 'warning' | 'error';

/**
 * Fixed copy for a connection whose stored key the host could not read (`ProvidersConnection.keyUnreadable`, M-6).
 * The card and the drawer show it with a Retry, never "no key" wording: the key's state is unknown.
 */
export const KEY_UNREADABLE_TEXT = 'Could not read the stored key.';

/**
 * Only explicit positive probe evidence justifies Connected or Active. `unknown` → Not checked,
 * `skipped` → Check unavailable, `missing` → Not configured.
 */
export function resolveConnectionState(
  status: ProviderConnectionCardStatus,
  positiveProbeEvidence: boolean | null,
  isActive: boolean,
  isBlocked: boolean,
): ResolvedConnectionState {
  switch (status) {
    case 'active':
      return positiveProbeEvidence === false ? 'not-checked' : 'active';
    case 'unknown':
      return 'not-checked';
    case 'skipped':
      return 'check-unavailable';
    case 'missing':
      return 'not-configured';
    case 'reachable':
      return positiveProbeEvidence === true ? 'connected' : 'not-checked';
    case 'connected':
      if (positiveProbeEvidence === false) return 'not-checked';
      return isActive && !isBlocked ? 'active' : 'connected';
    default:
      return status as ResolvedConnectionState;
  }
}

/** The states a recorded failed check overrides: they claim, or do not deny, that the connection works. */
const CHECK_FAILED_OVERRIDES: ReadonlySet<ResolvedConnectionState> = new Set([
  'active',
  'connected',
  'not-checked',
  'check-unavailable',
]);

/**
 * Batch 53.1 (B38-1): the connection's last recorded check (`route.providers[].lastCheck`) on the card, as the drawer
 * shows it. A failed record that is not older than the route's own probe wins over Active, Connected, Not checked and
 * Check unavailable: "Check failed" (D15: never verified after a failure). A more specific state (Needs API key,
 * Unreachable, Not installed, …) or a running check is kept. A later verified record replaces the failed one, so it
 * clears. An unreadable time on either side counts as "not older" for the check: a failure is never hidden.
 */
export function applyRecordedCheck(
  state: ResolvedConnectionState,
  check: ConnectionCheckRecord | null,
  routeProbedAt: string | null,
): ResolvedConnectionState {
  if (!check || check.status !== 'failed' || !CHECK_FAILED_OVERRIDES.has(state))
    return state;
  const checkedAt = Date.parse(check.checkedAt),
    probedAt = routeProbedAt ? Date.parse(routeProbedAt) : Number.NaN;
  return !Number.isNaN(checkedAt) &&
    !Number.isNaN(probedAt) &&
    checkedAt < probedAt
    ? state
    : check.reason === 'authentication-deferred'
      ? 'authentication-deferred'
      : 'check-failed';
}

/** Short status label shown on the card face (prototype `.conn-card` labels). */
export function connectionStateLabel(
  state: ResolvedConnectionState,
  credentialRejected: boolean,
): string {
  switch (state) {
    case 'active':
      return 'Active for main agent';
    case 'connected':
      return 'Connected';
    case 'needs-key':
      return 'Needs API key';
    case 'unauthenticated':
      return credentialRejected ? 'Credential rejected' : 'Sign-in required';
    case 'unreachable':
      return 'Unreachable';
    case 'not-installed':
      return 'Not installed';
    case 'not-configured':
      return 'Not configured';
    case 'checking':
      return 'Checking…';
    case 'not-checked':
      return 'Not checked';
    case 'check-unavailable':
      return 'Check unavailable';
    case 'authentication-deferred':
      return 'Sign-in checked on open';
    case 'check-failed':
      return 'Check failed';
  }
}

/** The state table's exact one-line copy. */
export function connectionStateCopy(
  state: ResolvedConnectionState,
  provider: string,
  cliName: string,
): string {
  switch (state) {
    case 'active':
      return 'Used for new main-agent requests.';
    case 'connected':
      return 'Connected and available to use.';
    case 'needs-key':
      return `Add an API key to connect ${provider}.`;
    case 'unauthenticated':
      return 'Your credential is missing or expired; authenticate again.';
    case 'unreachable':
      return `Could not reach ${provider}; check the connection and retry.`;
    case 'not-installed':
      return `Install ${cliName} to use this connection.`;
    case 'not-configured':
      return `Set up ${provider} when you are ready.`;
    case 'checking':
      return `Checking ${provider}…`;
    case 'not-checked':
      return 'Connection has not been verified.';
    case 'check-unavailable':
      return 'Could not check this connection. Retry.';
    case 'authentication-deferred':
      return `Run ${cliName} in a terminal and enter /login to sign in.`;
    case 'check-failed':
      return `The last check of ${provider} failed. Retry, or open the details for the reason.`;
  }
}

/**
 * Card tone (spine and border): a blocked main route always warns. The main agent's card uses the primary accent,
 * as in the prototype (Gate V 28): a warm secondary spine read as a warning beside the unreachable one.
 */
export function connectionCardTone(
  state: ResolvedConnectionState,
  blockedMain: boolean,
): ConnectionCardTone {
  if (blockedMain) return 'warning';
  switch (state) {
    case 'active':
      return 'primary';
    case 'needs-key':
    case 'unreachable':
      return 'warning';
    case 'unauthenticated':
    case 'check-failed':
      return 'error';
    default:
      return 'neutral';
  }
}

/** The spine marks the states that need the eye: the main agent, and attention states. */
export function connectionCardSpine(
  state: ResolvedConnectionState,
  blockedMain: boolean,
): boolean {
  return (
    blockedMain ||
    state === 'active' ||
    state === 'needs-key' ||
    state === 'unreachable' ||
    state === 'check-failed'
  );
}

/**
 * Status dot colour (colour sits on the dot; the label stays text-base-content, deviation 6).
 * Checking pulses (opacity only).
 */
export function connectionStateDot(state: ResolvedConnectionState): string {
  switch (state) {
    case 'active':
    case 'connected':
      return 'bg-success';
    case 'needs-key':
    case 'unreachable':
      return 'bg-warning';
    case 'unauthenticated':
    case 'check-failed':
      return 'bg-error';
    case 'checking':
      return 'bg-info animate-pulse';
    default:
      return 'bg-base-content-muted';
  }
}

/** The one inline action a card keeps (plan :631); every other per-state action lives in the drawer. */
export type ConnectionCardAction =
  | 'activate-key'
  | 'save-key'
  | 'add-key'
  | 'replace-key'
  | 'sign-in'
  | 'retry'
  | 'check-again'
  | 'set-up'
  | 'check-connection';

/**
 * The state's primary action, a repair only (prototype cards: status and "Used by", Gate V 28):
 * - Active, Checking and Connected keep none: the whole card opens the drawer, and the main agent is changed in the
 *   Main Agent popover (its provider select offers only connections that can be used, parity #3);
 * - a checkable Not checked connection is checked first (RUX-7); a not-checkable one has nothing to repair;
 * - otherwise: Add API key, Replace key / Sign in, Retry, Check again, Set up.
 */
export function primaryConnectionAction(
  state: ResolvedConnectionState,
  options: {
    readonly uncheckable: boolean;
    readonly credentialRejected: boolean;
  },
): ConnectionCardAction | null {
  switch (state) {
    case 'active':
    case 'checking':
    case 'connected':
      return null;
    case 'needs-key':
      return 'add-key';
    case 'authentication-deferred':
      return 'sign-in';
    case 'unauthenticated':
      return options.credentialRejected ? 'replace-key' : 'sign-in';
    case 'unreachable':
      return 'retry';
    case 'not-installed':
      return 'check-again';
    case 'not-configured':
      return 'set-up';
    case 'not-checked':
      return options.uncheckable ? null : 'check-connection';
    case 'check-unavailable':
    case 'check-failed':
      return 'retry';
  }
}

/** Short auth modality for the card's top-right badge (prototype "API Key", "OAuth", "CLI auth"). */
export function authModalityBadge(modality: string | null): string | null {
  switch (modality) {
    case null:
    case '':
      return null;
    case 'api-key':
    case 'apiKey':
      return 'API key';
    case 'cli':
      return 'CLI';
    case 'oauth':
    case 'oauth-proxy':
      return 'OAuth';
    case 'local':
    case 'local-native':
    case 'local-proxy':
      return 'Local';
    default:
      return modality;
  }
}

/** Full auth modality label: the card's provenance line when nothing more specific is known. */
export function authModalityLabel(modality: string | null): string | null {
  switch (modality) {
    case null:
    case '':
      return null;
    case 'api-key':
    case 'apiKey':
      return 'API key';
    case 'cli':
      return 'CLI sign-in';
    case 'oauth':
    case 'oauth-proxy':
      return 'OAuth';
    case 'local':
    case 'local-native':
    case 'local-proxy':
      return 'Local endpoint';
    default:
      return modality;
  }
}

export const PAIRED_SIGN_IN_METHODS: Readonly<Record<string, string>> = {
  'claude-cli': 'CLI sign-in',
  'antigravity-cli': 'CLI sign-in',
  'openai-codex': 'ChatGPT sign-in',
};

export function pairedSignInMethod(id: string): string | null {
  return Object.hasOwn(PAIRED_SIGN_IN_METHODS, id)
    ? PAIRED_SIGN_IN_METHODS[id]
    : null;
}

/** Resolves a vendored mark or lets the caller render initials. */
export function connectionMarkProviderId(
  id: string,
  isCustom: boolean,
): string | null {
  if (isCustom) return null;

  const markId = pairMarkProviderId(id) ?? id;
  return Object.hasOwn(PROVIDER_BRAND_SLUGS, markId) ? markId : null;
}

/** Avatar surfaces (prototype `iconClass`); the initials stay text-base-content (deviation 6). */
const AVATAR_TONES: readonly string[] = [
  'border-primary/30 bg-primary/10',
  'border-secondary/30 bg-secondary/10',
  'border-info/40 bg-info/10',
];

/** Two-letter avatar text: the first letters of the first two words, else the first two letters. */
export function connectionInitials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // Code points, not UTF-16 units, so an astral first letter is never split in half.
  const [first = ['?'], second = ['']] = words.map((word) => Array.from(word));
  const initials =
    words.length > 1 ? first[0] + second[0] : first.slice(0, 2).join('');
  return initials.toUpperCase();
}

/** Avatar tone picked from the connection id, so a connection keeps its tone on the card and in the drawer. */
export function connectionAvatarTone(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

// --- Native connections (design-spec §6.1 and §8) ------------------------------------------------

export type GeminiApiKeyStatus =
  'saved' | 'missing' | 'unreadable' | 'unavailable';

interface NativeApiCardInput {
  /** `false` when the host has no native support (`ProvidersConnection.nativeUnavailable`). */
  readonly hostSupported: boolean;
  /** `unavailable`: the key status read failed. */
  readonly keyStatus: GeminiApiKeyStatus;
  /** Masked host hint (`ProvidersConnection.keyHint`); never a key. */
  readonly keyHint: string | null;
  readonly isDriver: boolean;
  /** `null` while Used By loads or after it failed. */
  readonly usedByCount: number | null;
  readonly now: number;
}

export interface GeminiApiCardInput extends NativeApiCardInput {
  readonly runtimeInstalled: boolean;
  /** The CLI answered that it has no API-key sign-in method. */
  readonly protocolUnsupported?: boolean;
  readonly lastCheck: ConnectionCheckRecord | null;
  readonly checking: boolean;
}

type GeminiStateKind =
  | 'needs-key'
  | 'not-checked'
  | 'checking'
  | 'connected'
  | 'active'
  | 'authentication-deferred'
  | 'credential-rejected'
  | 'not-installed'
  | 'check-failed'
  | 'key-unreadable'
  | 'check-unavailable'
  | 'disabled';

/** One resolved view model. The card and the drawer Overview bind the same object. */
export type NativeCardStateKind =
  | GeminiStateKind
  | 'key-inactive'
  | 'activating'
  | 'activation-failed'
  | 'api-active-unsaved'
  | 'api-active-confirmed'
  | 'home-signed-out'
  | 'home-unknown'
  | 'home-other-account'
  | 'host-unsupported';

export type NativeKeyFact =
  | 'saved'
  | 'none'
  | 'unreadable'
  | 'unavailable'
  | 'external'
  | 'hidden';

export interface NativeCredential {
  readonly key: NativeKeyFact;
  /** Masked hint supplied by the producer. */
  readonly hint: string | null;
  readonly payer: boolean;
  readonly inactive: boolean;
}

export interface NativeCardState {
  readonly state: NativeCardStateKind;
  readonly statusText: string;
  readonly statusStatesKeyAbsence: boolean;
  readonly tone: ConnectionCardTone;
  /** Dot class; `null` when `warningIcon` replaces the dot. */
  readonly dot: string | null;
  readonly warningIcon: boolean;
  readonly spine: boolean;
  readonly credential: NativeCredential;
  readonly lastCheck: string;
  readonly action: {
    readonly id: ConnectionCardAction;
    readonly label: string;
  } | null;
  readonly usedBy:
    | { readonly kind: 'count'; readonly count: number }
    | { readonly kind: 'loading' | 'hidden' };
  readonly picker: {
    readonly available: boolean;
    readonly reason: string | null;
    readonly note: string | null;
  };
  /** Verified usable and selected: the only case that claims "Active". */
  readonly active: boolean;
  /** The selected main agent, whatever its state. */
  readonly current: boolean;
  readonly blockedMain: boolean;
}

const NO_KEY: NativeCredential = { key: 'none', hint: null, payer: false, inactive: false };
const UNREADABLE_KEY: NativeCredential = { ...NO_KEY, key: 'unreadable' };
const UNAVAILABLE_KEY: NativeCredential = { ...NO_KEY, key: 'unavailable' };
const SAVED_KEY_UNREADABLE = 'Saved key unreadable';
const KEY_STATUS_UNAVAILABLE = 'Key status unavailable';

export function nativeCardProvenance(native: NativeCardState): string | null {
  const { key, hint, payer } = native.credential;
  switch (key) {
    case 'saved':
      if (!hint) return payer ? 'Pay-as-you-go' : null;
      return payer ? `Key ${hint} · pay-as-you-go` : `Key ${hint}`;
    case 'unavailable':
      return KEY_STATUS_UNAVAILABLE;
    case 'hidden':
      return payer ? 'Pay-as-you-go' : null;
    case 'external':
      return 'Pay-as-you-go';
    default:
      return null;
  }
}

export function nativeOverviewCredential(
  native: NativeCardState,
  nativeLineShown: boolean,
): string | null {
  const { key, hint } = native.credential;
  switch (key) {
    case 'saved':
      return hint;
    case 'none':
      return nativeLineShown && native.statusStatesKeyAbsence ? null : 'No key saved';
    case 'unreadable':
      // The activating line can coexist with an unreadable key and only names the switch.
      return nativeLineShown && native.state === 'key-unreadable' ? null : SAVED_KEY_UNREADABLE;
    default:
      return null;
  }
}

export function nativeDrawerSubtitle(native: NativeCardState, tabId: string): string | null {
  const { key, inactive } = native.credential;
  switch (key) {
    case 'saved':
      return inactive ? null : 'Key saved on this machine';
    case 'unreadable':
      return tabId === 'overview' || tabId === 'credentials' ? null : SAVED_KEY_UNREADABLE;
    case 'unavailable':
      return KEY_STATUS_UNAVAILABLE;
    default:
      return null;
  }
}

/** The states that flag a selected connection (G12: G1 and G7-G11). */
const BLOCKING_STATES: ReadonlySet<NativeCardStateKind> = new Set([
  'needs-key',
  'credential-rejected',
  'not-installed',
  'check-failed',
  'key-unreadable',
  'check-unavailable',
]);

const MUTED_DOT = 'bg-base-content-muted';

interface NativeStateLook {
  readonly statusText: string;
  readonly statesKeyAbsence?: boolean;
  readonly tone: ConnectionCardTone;
  readonly dot: string | null;
  readonly spine: boolean;
  readonly action: ConnectionCardAction | null;
  /** `null`: the connection can be picked for the main agent. */
  readonly pickerReason: string | null;
  readonly pickerNote?: string;
}

const NATIVE_STATE_LOOKS: Readonly<
  Record<GeminiStateKind, NativeStateLook>
> = {
  'needs-key': {
    statusText: 'Needs key',
    statesKeyAbsence: true,
    tone: 'warning',
    dot: 'bg-warning',
    spine: true,
    action: 'add-key',
    pickerReason: 'Needs an API key',
  },
  'not-checked': {
    statusText: 'Not checked',
    tone: 'neutral',
    dot: MUTED_DOT,
    spine: false,
    action: 'check-connection',
    pickerReason: null,
  },
  checking: {
    statusText: 'Checking…',
    tone: 'neutral',
    dot: 'bg-info animate-pulse',
    spine: false,
    action: null,
    pickerReason: null,
  },
  connected: {
    statusText: 'Connected',
    tone: 'neutral',
    dot: 'bg-success',
    spine: false,
    action: null,
    pickerReason: null,
  },
  active: {
    statusText: 'Active for main agent',
    tone: 'primary',
    dot: 'bg-success',
    spine: true,
    action: null,
    pickerReason: null,
  },
  'authentication-deferred': {
    statusText: 'Key checked on open',
    tone: 'neutral',
    dot: MUTED_DOT,
    spine: false,
    action: 'check-connection',
    pickerReason: null,
    pickerNote: 'Gemini checks the key when a session opens',
  },
  'credential-rejected': {
    statusText: 'Credential rejected',
    tone: 'error',
    dot: 'bg-error',
    spine: false,
    action: 'replace-key',
    pickerReason: 'Key rejected',
  },
  'not-installed': {
    statusText: 'Not installed',
    tone: 'neutral',
    dot: MUTED_DOT,
    spine: false,
    action: 'check-again',
    pickerReason: 'Install agy',
  },
  'check-failed': {
    statusText: 'Check failed',
    tone: 'error',
    dot: 'bg-error',
    spine: true,
    action: 'retry',
    pickerReason: 'Check failed',
  },
  'key-unreadable': {
    statusText: KEY_UNREADABLE_TEXT,
    tone: 'neutral',
    dot: null,
    spine: false,
    action: 'retry',
    pickerReason: KEY_UNREADABLE_TEXT,
  },
  'check-unavailable': {
    statusText: 'Check unavailable',
    tone: 'neutral',
    dot: MUTED_DOT,
    spine: false,
    action: 'retry',
    pickerReason: 'Check unavailable',
  },
  disabled: {
    statusText: 'Not available on this host',
    tone: 'neutral',
    dot: MUTED_DOT,
    spine: false,
    action: null,
    pickerReason: 'Not available on this host',
  },
};

const NATIVE_ACTION_LABELS: Readonly<
  Partial<Record<ConnectionCardAction, string>>
> = {
  'activate-key': 'Activate key',
  'save-key': 'Save key',
  'add-key': 'Add key',
  'replace-key': 'Replace key',
  'check-connection': 'Check connection',
  'check-again': 'Check again',
  retry: 'Retry',
};

/**
 * Latest evidence first. A native rejection outranks local installation evidence, and a stored key
 * alone never proves authentication.
 */
function geminiStateKind(input: GeminiApiCardInput): GeminiStateKind {
  if (!input.hostSupported) return 'disabled';
  if (input.keyStatus === 'unreadable') return 'key-unreadable';
  if (input.keyStatus === 'unavailable') return 'check-unavailable';
  if (input.keyStatus === 'missing') return 'needs-key';
  if (input.checking) return 'checking';
  const check = input.lastCheck;
  if (check?.reason === 'credential-rejected') return 'credential-rejected';
  if (!input.runtimeInstalled || check?.reason === 'not-installed')
    return 'not-installed';
  if (geminiMethodUnsupported(input)) return 'check-failed';
  if (!check) return 'not-checked';
  if (check.status === 'verified')
    return input.isDriver ? 'active' : 'connected';
  switch (check.reason) {
    case 'authentication-deferred':
      return 'authentication-deferred';
    case 'cancelled':
    case 'no-stored-credential':
      return 'not-checked';
    default:
      return 'check-failed';
  }
}

/** The host records `method-unsupported` when agy does not offer API-key sign-in (D-45). */
function geminiMethodUnsupported(input: GeminiApiCardInput): boolean {
  return input.protocolUnsupported === true || input.lastCheck?.reason === 'method-unsupported';
}

function elapsed(checkedAt: string, now: number): string {
  const at = Date.parse(checkedAt);
  if (Number.isNaN(at)) return '';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return ' just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return ` ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24
    ? ` ${hours} h ago`
    : ` on ${new Date(at).toLocaleDateString()}`;
}

/** Fixed copy only: no provider or SDK message reaches this text. */
function geminiLastCheck(
  state: NativeCardStateKind,
  input: GeminiApiCardInput,
): string {
  if (state === 'needs-key' || state === 'disabled') return '—';
  if (state === 'not-installed') return 'agy not found';
  if (state === 'check-failed' && geminiMethodUnsupported(input))
    return 'Failed: agy did not offer API-key sign-in';
  const check = input.lastCheck;
  if (!check) return 'Never';
  if (check.status === 'verified')
    return `Checked${elapsed(check.checkedAt, input.now)}`;
  switch (check.reason) {
    case 'authentication-deferred':
      return 'Deferred until a session opens';
    case 'credential-rejected':
      return `Failed${elapsed(check.checkedAt, input.now)}: Google rejected the key`;
    case 'timeout':
      return 'Timed out';
    case 'cancelled':
    case 'no-stored-credential':
      return 'Never';
    default:
      return `Failed${elapsed(check.checkedAt, input.now)}: the check did not complete`;
  }
}

function geminiCredential(
  state: NativeCardStateKind,
  keyHint: string | null,
): NativeCredential {
  if (state === 'needs-key') return NO_KEY;
  if (state === 'key-unreadable') return UNREADABLE_KEY;
  if (state === 'check-unavailable') return UNAVAILABLE_KEY;
  if (state === 'disabled') return { ...NO_KEY, key: 'hidden', payer: true };
  return { key: 'saved', hint: keyHint, payer: state !== 'credential-rejected', inactive: false };
}

/** Design §6.1, rows G1-G13. */
export function resolveGeminiApiCardState(
  input: GeminiApiCardInput,
): NativeCardState {
  const state = geminiStateKind(input);
  const look = NATIVE_STATE_LOOKS[state];
  const blockedMain = input.isDriver && BLOCKING_STATES.has(state);
  return nativeCard(input, state, look, geminiCredential(state, input.keyHint),
    geminiLastCheck(state, input), blockedMain);
}

function nativeCard(
  input: Pick<NativeApiCardInput, 'isDriver' | 'usedByCount'>,
  state: NativeCardStateKind,
  look: NativeStateLook,
  credential: NativeCredential,
  lastCheck: string,
  blockedMain: boolean,
): NativeCardState {
  const label = look.action ? NATIVE_ACTION_LABELS[look.action] : undefined;
  return {
    state,
    statusText: blockedMain
      ? `Main agent · Needs attention · ${look.statusText}`
      : look.statusText,
    statusStatesKeyAbsence: look.statesKeyAbsence === true,
    tone: blockedMain ? 'warning' : look.tone,
    dot: blockedMain ? 'bg-warning' : look.dot,
    warningIcon: !blockedMain && look.dot === null,
    spine: blockedMain || look.spine,
    credential,
    lastCheck,
    action: look.action && label ? { id: look.action, label } : null,
    usedBy:
      state === 'disabled' || state === 'host-unsupported'
        ? { kind: 'hidden' }
        : state === 'check-unavailable' || input.usedByCount === null
          ? { kind: 'loading' }
          : { kind: 'count', count: input.usedByCount },
    picker: {
      available: look.pickerReason === null,
      reason: look.pickerReason,
      note: look.pickerNote ?? null,
    },
    active: state === 'active',
    current: input.isDriver,
    blockedMain,
  };
}

/** What `ptah-sibling-key-hint` needs; the component supplies its variant. */
export interface CodexApiCardInput extends NativeApiCardInput {
  readonly codexHome?: CodexHomeSnapshot;
  /** Keep check evidence tied to the account and slot it actually probed. */
  readonly check?: {
    readonly revision: number;
    readonly checking: boolean;
    readonly lastCheck: ConnectionCheckRecord | null;
  };
  readonly command?: Pick<CodexCommandResult, 'codexHome' | 'activation'>;
  /** Time of consent E, when observed by this renderer. */
  readonly confirmedAt?: string;
}

const INACTIVE_KEY: NativeStateLook = {
  statusText: 'Key not active',
  dot: MUTED_DOT,
  tone: 'neutral',
  spine: false,
  action: 'activate-key',
  pickerReason: 'Activate the key first',
};

/**
 * `homeAccount: 'homeMissing'` / `reason: 'home-missing'` (`CodexHomeAuthService.kind`/`reconcile`):
 * the Codex home directory does not exist yet.
 */
function isCodexHomeMissing(home: CodexHomeSnapshot): boolean {
  return home.homeAccount === 'homeMissing' || home.reason === 'home-missing';
}

/** §6.2. Only the current host observation can establish either API binding. */
export function resolveCodexApiCardState(input: CodexApiCardInput): NativeCardState {
  const home = input.codexHome;
  const saved = input.keyStatus === 'saved';
  const hint = saved && /^•••• \S{4}$/u.test(input.keyHint ?? '') ? input.keyHint : null;
  const savedKey: NativeCredential = { key: 'saved', hint, payer: false, inactive: false };
  const stored = saved
    ? savedKey
    : input.keyStatus === 'unreadable'
      ? UNREADABLE_KEY
      : input.keyStatus === 'unavailable'
        ? UNAVAILABLE_KEY
        : NO_KEY;
  const check = home && input.check?.revision === home.revision ? input.check : undefined;
  const record = check?.lastCheck;
  const last =
    record?.codexHome && record.codexHome.revision !== home?.revision ? null : record;
  const previous =
    last?.status === 'verified'
      ? `Checked${elapsed(last.checkedAt, input.now)}`
      : last?.reason === 'credential-rejected'
        ? 'Failed: OpenAI rejected the key'
        : last?.reason === 'timeout'
          ? 'Timed out'
          : last
            ? 'The check did not complete'
            : 'Never';
  const looks = NATIVE_STATE_LOOKS;
  const row = (
    state: NativeCardStateKind,
    look: NativeStateLook,
    credential: NativeCredential,
    time: string,
  ) =>
    nativeCard(
      input,
      state,
      look,
      credential,
      time,
      input.isDriver && look.pickerReason !== null && state !== 'host-unsupported',
    );
  const ready = (
    state: 'connected' | 'api-active-confirmed',
    credential: NativeCredential,
    time: string,
  ) =>
    input.isDriver
      ? row('active', looks.active, credential, time)
      : row(
          state,
          state === 'connected'
            ? looks.connected
            : { ...looks.connected, statusText: 'Using active account' },
          credential,
          time,
        );

  if (!input.hostSupported)
    return row('host-unsupported', looks.disabled, { ...NO_KEY, key: 'hidden' }, '—');
  if (home?.busy)
    return row(
      'activating',
      {
        ...looks.checking,
        statusText: 'Switching home…',
        pickerReason: 'Switching home…',
      },
      stored,
      '—',
    );
  if (input.keyStatus === 'unreadable' || home?.reason === 'slot')
    return row(
      'key-unreadable',
      looks['key-unreadable'],
      UNREADABLE_KEY,
      previous,
    );
  if (input.keyStatus === 'unavailable')
    return row(
      'check-unavailable',
      looks['check-unavailable'],
      UNAVAILABLE_KEY,
      '—',
    );
  if (home && !home.installed)
    return row(
      'not-installed',
      { ...looks['not-installed'], pickerReason: 'Install Codex' },
      stored,
      'Codex not found',
    );
  // A missing Codex home is a neutral first-run state. A saved key still needs a check,
  // and the real usage count includes assignments that do not depend on the Codex home.
  if (home && isCodexHomeMissing(home))
    return nativeCard(
      input,
      saved ? 'not-checked' : 'needs-key',
      saved
        ? { ...looks['not-checked'], pickerReason: 'Check connection' }
        : looks['needs-key'],
      stored,
      '—',
      input.isDriver,
    );
  if (
    !home ||
    home.homeAccount === 'unknown' ||
    home.reason === 'stale' ||
    home.reason === 'unknown' ||
    !Number.isSafeInteger(home.revision) ||
    home.revision < 0
  )
    return row('home-unknown', looks['check-failed'], stored, 'Could not read the Codex home');

  const api = home.homeAccount === 'apiKey';
  const confirmed = api && !saved && home.activeAccountConfirmed;
  const activated = api && saved && home.ptahActivated;
  const external: NativeCredential = { ...NO_KEY, key: 'external', payer: true };
  const paid: NativeCredential = { ...savedKey, payer: true };
  const command = input.command;
  if (home.reason === 'storage')
    return row(
      'check-failed',
      looks['check-failed'],
      stored,
      'Could not read the Codex activation state',
    );
  if (saved && last?.reason === 'credential-rejected')
    return row(
      'credential-rejected',
      looks['credential-rejected'],
      savedKey,
      previous,
    );
  if (
    saved &&
    command?.codexHome.revision === home.revision &&
    (command.activation === 'failed' || command.activation === 'unconfirmed')
  )
    return row(
      'activation-failed',
      {
        ...looks['check-failed'],
        statusText: 'Activation failed',
        pickerReason: 'Activation failed',
      },
      savedKey,
      'Failed: Codex could not switch to this key',
    );
  if (activated || confirmed) {
    const credential = confirmed ? external : paid;
    const time = input.confirmedAt
      ? `Confirmed${elapsed(input.confirmedAt, input.now)}`
      : 'Confirmed';
    if (last?.status === 'failed')
      return row('check-failed', looks['check-failed'], credential, previous);
    if (check?.checking)
      return row('checking', looks.checking, credential, confirmed ? time : previous);
    if (confirmed) return ready('api-active-confirmed', external, time);
    if (last?.status === 'verified') return ready('connected', paid, previous);
    return row(
      'not-checked',
      { ...looks['not-checked'], pickerReason: 'Check connection' },
      paid,
      previous,
    );
  }
  if (api && !saved)
    return row(
      'api-active-unsaved',
      {
        ...looks['needs-key'],
        statusText: 'API key active, not saved in Ptah',
        statesKeyAbsence: false,
        action: 'save-key',
        pickerReason: 'Save a key or confirm the active account',
      },
      external,
      'Home uses an API key',
    );
  const signedOut = home.homeAccount === 'signedOut';
  const signedOutText = 'Codex home is signed out';
  if (!saved)
    return nativeCard(
      { ...input, usedByCount: 0 },
      signedOut ? 'home-signed-out' : 'needs-key',
      looks['needs-key'],
      stored,
      signedOut ? signedOutText : '—',
      input.isDriver,
    );
  return row(
    signedOut ? 'home-signed-out' : api ? 'home-other-account' : 'key-inactive',
    INACTIVE_KEY,
    { ...savedKey, inactive: true },
    signedOut
      ? signedOutText
      : api
        ? 'Home uses another API account'
        : 'Home signed in with ChatGPT',
  );
}

export interface SiblingKeyHint {
  readonly providerLabel: string;
  readonly targetId: string;
}

export interface SiblingKeyHintInput {
  readonly connectionId: string;
  /** The API connection of the pair; `null` while the connections are not loaded. */
  readonly sibling: {
    readonly codexHome?: CodexHomeSnapshot;
    readonly hasKey: boolean;
    readonly keyUnreadable?: boolean;
  } | null;
  /** Used By of this CLI connection in the displayed scope; `null` while it loads or after it failed. */
  readonly usedBy:
    | readonly {
        readonly kind:
          'main-agent' | 'background-role' | 'ptah-cli' | 'system-cli';
      }[]
    | null;
}

/**
 * D-14 hint (design §8.1, A1/O1): a readable stored sibling key, and a confirmed use of this CLI by the
 * main agent, a role pin or a named agent. A system CLI lane alone never qualifies.
 */
export function siblingKeyHint(
  input: SiblingKeyHintInput,
): SiblingKeyHint | null {
  const home = input.sibling?.codexHome;
  const targetId = input.connectionId === 'antigravity-cli'
    ? 'gemini-api'
    : input.connectionId === 'openai-codex' && home?.homeAccount === 'chatgpt' &&
        home.installed && !home.busy
      ? 'codex-api'
      : null;
  if (!targetId) return null;
  if (!input.sibling?.hasKey || input.sibling.keyUnreadable) return null;
  if (!input.usedBy?.some((user) => user.kind !== 'system-cli')) return null;
  return { providerLabel: CONNECTION_DISPLAY_NAMES[targetId], targetId };
}
