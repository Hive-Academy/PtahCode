import { CONNECTION_DISPLAY_NAMES } from '@ptah-extension/shared';
import type {
  ConnectionCheckRecord,
  EffectiveRouteProvider,
} from '@ptah-extension/shared';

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
      return 'CLI subscription';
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

/** Non-secret evidence for the Gemini API card and its Overview. */
export interface GeminiApiCardInput {
  /** `false` when the host has no native support (`ProvidersConnection.nativeUnavailable`). */
  readonly hostSupported: boolean;
  /** `unavailable`: the key status read failed. */
  readonly keyStatus: GeminiApiKeyStatus;
  /** Masked host hint (`ProvidersConnection.keyHint`); never a key. */
  readonly keyHint: string | null;
  readonly runtimeInstalled: boolean;
  /** The CLI answered that it has no API-key sign-in method. */
  readonly protocolUnsupported?: boolean;
  readonly lastCheck: ConnectionCheckRecord | null;
  /** This connection's own check is running. */
  readonly checking: boolean;
  /** The effective main-agent driver is `gemini-api`. */
  readonly isDriver: boolean;
  /** `null` while Used By loads or after it failed. */
  readonly usedByCount: number | null;
  readonly now: number;
}

export type NativeCardStateKind =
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
export interface NativeCardState {
  readonly state: NativeCardStateKind;
  readonly statusText: string;
  readonly tone: ConnectionCardTone;
  /** Dot class; `null` when `warningIcon` replaces the dot. */
  readonly dot: string | null;
  readonly warningIcon: boolean;
  readonly spine: boolean;
  readonly credential: string;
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
  readonly tone: ConnectionCardTone;
  readonly dot: string | null;
  readonly spine: boolean;
  readonly action: ConnectionCardAction | null;
  /** `null`: the connection can be picked for the main agent. */
  readonly pickerReason: string | null;
  readonly pickerNote?: string;
}

const GEMINI_STATE_LOOKS: Readonly<
  Record<NativeCardStateKind, NativeStateLook>
> = {
  'needs-key': {
    statusText: 'Needs API key',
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
  'add-key': 'Add API key',
  'replace-key': 'Replace key',
  'check-connection': 'Check connection',
  'check-again': 'Check again',
  retry: 'Retry',
};

/**
 * Latest evidence first. A native rejection outranks local installation evidence, and a stored key
 * alone never proves authentication.
 */
function geminiStateKind(input: GeminiApiCardInput): NativeCardStateKind {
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
): string {
  if (state === 'needs-key') return 'API key · No key saved';
  if (state === 'key-unreadable') return 'API key · Stored key unreadable';
  if (state === 'check-unavailable') return 'API key · Status unavailable';
  if (state === 'disabled') return 'API key · pay-as-you-go';
  const key = keyHint ? `API key ${keyHint}` : 'API key';
  return `${key} · ${state === 'credential-rejected' ? 'rejected' : 'pay-as-you-go'}`;
}

/** Design §6.1, rows G1-G13. */
export function resolveGeminiApiCardState(
  input: GeminiApiCardInput,
): NativeCardState {
  const state = geminiStateKind(input);
  const look = GEMINI_STATE_LOOKS[state];
  const blockedMain = input.isDriver && BLOCKING_STATES.has(state);
  const label = look.action ? NATIVE_ACTION_LABELS[look.action] : undefined;
  return {
    state,
    statusText: blockedMain
      ? `Main agent · Needs attention · ${look.statusText}`
      : look.statusText,
    tone: blockedMain ? 'warning' : look.tone,
    dot: blockedMain ? 'bg-warning' : look.dot,
    warningIcon: !blockedMain && look.dot === null,
    spine: blockedMain || look.spine,
    credential: geminiCredential(state, input.keyHint),
    lastCheck: geminiLastCheck(state, input),
    action: look.action && label ? { id: look.action, label } : null,
    usedBy:
      state === 'disabled'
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
export interface SiblingKeyHint {
  readonly providerLabel: string;
  readonly targetId: string;
}

export interface SiblingKeyHintInput {
  readonly connectionId: string;
  /** The API connection of the pair; `null` while the connections are not loaded. */
  readonly sibling: {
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
 * D-14 hint (design §8.1, A1): a readable stored sibling key, and a confirmed use of this CLI by the
 * main agent, a role pin or a named agent. A system CLI lane alone never qualifies.
 */
export function siblingKeyHint(
  input: SiblingKeyHintInput,
): SiblingKeyHint | null {
  if (input.connectionId !== 'antigravity-cli') return null;
  if (!input.sibling?.hasKey || input.sibling.keyUnreadable) return null;
  if (!input.usedBy?.some((user) => user.kind !== 'system-cli')) return null;
  return { providerLabel: CONNECTION_DISPLAY_NAMES['gemini-api'], targetId: 'gemini-api' };
}
