import type {
  RemoteAccessStatusView,
  SignOutReason,
  StartupCause,
  TailscaleState,
} from '@ptah-extension/shared';

/**
 * Pure view logic of U1 (design-spec.md section 3): host status to display state, status line,
 * fixed copy and the tailnet address validation of R-P1-29. No Angular, no I/O, so each mapping
 * has a direct unit test.
 */

/** UI states of U1. L0/L1 are UI-local, the others come from the host status (design 3.3). */
export type RemoteAccessDisplayState =
  | 'L0'
  | 'L1'
  | 'S0'
  | 'S1'
  | 'S2'
  | 'S2F'
  | 'S3'
  | 'S4'
  | 'S4M'
  | 'S5'
  | 'S6'
  | 'S8'
  | 'S8-off'
  | 'S9A'
  | 'S9B'
  /** Funnel with an unknown port (design 7.1, combined copy). */
  | 'S9AB'
  | 'S9C'
  | 'S10'
  | 'S10C'
  | 'S11'
  | 'S15A'
  | 'S15B'
  | 'S15C'
  /** The remote access settings file cannot be read (contract `settings-unreadable`; not in the design table). */
  | 'S15S'
  /** The uploads root could not be wiped at startup (contract `uploads-unreadable`; not in the design table). */
  | 'S15U';

export type BadgeInk = 'neutral' | 'ok' | 'warn' | 'err';
export type BadgeGlyph = 'dot' | '!';

export interface StatusBadge {
  readonly label: string;
  readonly ink: BadgeInk;
  readonly glyph: BadgeGlyph;
}

export interface StatusPresentation {
  readonly badge: StatusBadge | null;
  readonly line: string;
  /** S1: `aria-busy` and the spinner. */
  readonly busy: boolean;
}

export const SERVE_STATUS_COMMAND = 'tailscale serve status';
export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
export const REMOTE_HINT_TEXT = 'Manage remote access on the desktop';

/** States in which the Devices row shows when the switch is on (design 3.1 item 6). */
const NO_DEVICES_ROW: ReadonlySet<RemoteAccessDisplayState> = new Set<RemoteAccessDisplayState>([
  'L0',
  'L1',
  'S0',
  'S1',
  'S8-off',
  'S9A',
  'S9B',
  'S9AB',
  'S9C',
  'S11',
  'S15A',
  'S15B',
  'S15C',
  'S15S',
  'S15U',
]);

export function showsDevicesRow(state: RemoteAccessDisplayState): boolean {
  return !NO_DEVICES_ROW.has(state);
}

/** States that show the manual setup block (design 3.3, 3.4). S4M shows only step 3. */
export function showsManualSteps(state: RemoteAccessDisplayState): boolean {
  return state === 'S2F' || state === 'S4' || state === 'S4M' || state === 'S6';
}

/**
 * The display state for a host status. `enableFailure` is the cause from the last `enable`
 * reply, used when the status itself carries no cause yet (design 7.1).
 */
export function deriveDisplayState(
  status: RemoteAccessStatusView,
  enableFailure: StartupCause | null,
): RemoteAccessDisplayState {
  const storeError = status.storeError;
  if (storeError?.kind === 'signout-and-settings-not-saved') return 'S15C';
  const cause = status.startupCause ?? enableFailure;

  if (status.state === 'blocked') {
    switch (status.blockedReason) {
      case 'store-unreadable':
        return 'S15A';
      case 'funnel-ptah-port':
        return 'S9A';
      case 'funnel-local-target':
        return status.funnelPort !== null ? 'S9B' : 'S9AB';
      case 'root':
        return 'S9C';
      default:
        if (storeError?.kind === 'devices-unreadable') return 'S15A';
        // `blocked` with no cause yet: keep "Starting" until the cause arrives (design 7.1).
        return causeState(cause, status) ?? 'S1';
    }
  }

  if (storeError?.kind === 'devices-unreadable') return 'S15A';
  if (storeError?.kind === 'settings-unreadable') return 'S15S';
  if (storeError?.kind === 'uploads-unreadable') return 'S15U';
  if (storeError?.kind === 'signout-not-saved') return 'S15B';

  switch (status.state) {
    case 'stopped':
      if (status.exposure?.whileOff) return 'S8-off';
      return causeState(cause, status) ?? 'S0';
    case 'checking':
      return 'S1';
    case 'exposure-unresolved':
      return 'S8';
    case 'local-only':
      if (status.conflict !== null) return 'S10C';
      // The host reports a stale managed check as local-only with the flag and no tailnet
      // URL (`statusView`). It is S10, not a setup in progress (plan 4.12, design 3.3).
      if (status.newConnectionsPaused) return 'S10';
      if (
        status.manual.discovered !== null &&
        !(status.manual.origin !== null && status.manual.exclusiveConfirmed)
      ) {
        return 'S4M';
      }
      if (status.tailscale.state === 'permission-denied') return 'S6';
      if (status.tailscale.state !== 'ready') return 'S4';
      if (status.mode === 'manual') return 'S4';
      // A managed setup in progress. Without a managed authority the setup ended: manual steps.
      return status.mode === 'managed' ? 'S2' : 'S2F';
    case 'tailnet-available':
      if (status.mode === 'manual') return 'S5';
      return status.newConnectionsPaused ? 'S10' : 'S3';
    default:
      return 'S0';
  }
}

function causeState(
  cause: StartupCause | null,
  status: RemoteAccessStatusView,
): RemoteAccessDisplayState | null {
  if (cause === null) return null;
  switch (cause.kind) {
    case 'port-in-use':
      return 'S11';
    case 'funnel':
      if (cause.target === 'ptah-port') return 'S9A';
      return cause.funnelPort !== null || status.funnelPort !== null ? 'S9B' : 'S9AB';
    case 'root':
      return 'S9C';
    case 'store-unreadable':
      return 'S15A';
    case 'settings-unreadable':
      return 'S15S';
    case 'uploads-unreadable':
      return 'S15U';
    case 'signout-not-saved':
      return 'S15B';
  }
}

/** Status line per Tailscale reason (design 3.4, "Status line" column). */
export const TAILSCALE_REASON_LINE: Readonly<Record<TailscaleState, string>> = {
  'not-installed': 'Tailscale is not installed.',
  'version-too-old': 'Tailscale is too old.',
  'not-running': 'Tailscale is not running.',
  'logged-out': 'Tailscale is signed out.',
  'needs-machine-auth': 'This computer needs approval in your tailnet.',
  'permission-denied': 'Ptah is not allowed to control Tailscale.',
  'https-disabled': 'HTTPS is off for your tailnet.',
  unknown: "Ptah could not read Tailscale's status.",
  ready: 'Tailscale is ready.',
};

/** Fix step per reason (design 3.4, "Fix step" column). `ready` reaches the steps only in S2F. */
export const TAILSCALE_FIX_STEP: Readonly<Record<TailscaleState, string>> = {
  'not-installed': 'Install or update Tailscale to 1.52 or later.',
  'version-too-old': 'Install or update Tailscale to 1.52 or later.',
  'not-running': 'Start Tailscale on this computer.',
  'logged-out': 'Sign in to Tailscale on this computer.',
  'needs-machine-auth': 'Approve this computer in the Tailscale admin console.',
  'permission-denied': 'Allow your account to control Tailscale. Run this in a terminal:',
  'https-disabled': 'Turn on HTTPS certificates in the Tailscale admin console.',
  unknown: 'Check that Tailscale works, or set it up by hand with the steps below.',
  ready: 'Check that Tailscale works, or set it up by hand with the steps below.',
};

export const PERMISSION_DENIED_LINUX_COMMAND = 'sudo tailscale set --operator=$USER';
export const PERMISSION_DENIED_OTHER_STEP =
  'Run Tailscale commands in a terminal opened as administrator.';

export function needsDownloadLink(state: TailscaleState): boolean {
  return state === 'not-installed' || state === 'version-too-old';
}

const NEUTRAL_LOCAL: StatusBadge = {
  label: 'Running on this computer only',
  ink: 'neutral',
  glyph: 'dot',
};
const OK_TAILNET: StatusBadge = { label: 'Available on your tailnet', ink: 'ok', glyph: 'dot' };
const BLOCKED: StatusBadge = { label: 'Blocked', ink: 'err', glyph: '!' };
const NEEDS_ATTENTION: StatusBadge = { label: 'Needs attention', ink: 'warn', glyph: '!' };

/** Badge and line of the switch row `[status]` slot (design 3.2, 3.3). */
export function presentStatus(
  state: RemoteAccessDisplayState,
  status: RemoteAccessStatusView | null,
): StatusPresentation {
  const plain = (line: string, busy = false): StatusPresentation => ({ badge: null, line, busy });
  switch (state) {
    case 'L0':
      return plain('Loading remote access status...');
    case 'L1':
      return plain('');
    case 'S0':
      return plain('Off. Nothing is listening for remote devices.');
    case 'S1':
      return plain('Starting. Checking Tailscale and your tailnet address...', true);
    case 'S2':
      return { badge: NEUTRAL_LOCAL, line: 'Setting up your tailnet address...', busy: false };
    case 'S2F':
      return { badge: NEUTRAL_LOCAL, line: 'Tailnet address not set up.', busy: false };
    case 'S3':
      return { badge: OK_TAILNET, line: 'Tailscale is ready.', busy: false };
    case 'S4':
      return {
        badge: NEUTRAL_LOCAL,
        line: TAILSCALE_REASON_LINE[status?.tailscale.state ?? 'unknown'],
        busy: false,
      };
    case 'S4M':
      return { badge: NEUTRAL_LOCAL, line: 'Ptah found a mapping that you added.', busy: false };
    case 'S5':
      return { badge: OK_TAILNET, line: 'Using the address you confirmed.', busy: false };
    case 'S6':
      return { badge: NEUTRAL_LOCAL, line: TAILSCALE_REASON_LINE['permission-denied'], busy: false };
    case 'S8':
      return { badge: NEEDS_ATTENTION, line: 'Tailnet access is stopped.', busy: false };
    case 'S8-off':
      return { badge: NEEDS_ATTENTION, line: 'Off.', busy: false };
    case 'S9A':
    case 'S9B':
    case 'S9AB':
      return { badge: BLOCKED, line: 'Remote access is stopped.', busy: false };
    case 'S9C':
      return { badge: BLOCKED, line: 'Remote access cannot start.', busy: false };
    case 'S10':
      return {
        badge: { label: 'Suspended', ink: 'warn', glyph: '!' },
        line: 'New connections are paused. Existing connections stay open.',
        busy: false,
      };
    case 'S10C':
      return { badge: NEUTRAL_LOCAL, line: 'Tailnet access is stopped.', busy: false };
    case 'S15A':
      return { badge: BLOCKED, line: 'Remote access is blocked.', busy: false };
    case 'S11':
    case 'S15B':
    case 'S15C':
    case 'S15S':
    case 'S15U':
      return plain('Off.');
  }
}

/** The configured local port for S11: the cause port, else the configured value (design 7.1). */
export function portInUse(
  status: RemoteAccessStatusView,
  enableFailure: StartupCause | null,
): number {
  const cause = status.startupCause ?? enableFailure;
  return cause?.kind === 'port-in-use' ? cause.port : status.ports.local;
}

/** The Funnel port for S9B (`<m>`), from the status or the cause. */
export function funnelPortOf(
  status: RemoteAccessStatusView,
  enableFailure: StartupCause | null,
): number | null {
  if (status.funnelPort !== null) return status.funnelPort;
  const cause = status.startupCause ?? enableFailure;
  return cause?.kind === 'funnel' ? cause.funnelPort : null;
}

/** The path for S15A / S15S / S15U, from the store error or the cause. */
export function storePathOf(
  status: RemoteAccessStatusView,
  enableFailure: StartupCause | null,
): string | null {
  const error = status.storeError;
  if (error !== null && error.kind !== 'signout-and-settings-not-saved') return error.path;
  const cause = status.startupCause ?? enableFailure;
  if (cause && 'path' in cause) return cause.path;
  return null;
}

/** The exact `tailscale serve` command for this instance (design 3.4 step 2). */
export function serveCommandOf(status: RemoteAccessStatusView): string {
  return (
    status.manual.serveCommand ??
    `tailscale serve --bg --https=${status.ports.tailnet} http://127.0.0.1:${status.ports.local}`
  );
}

export function localTargetOf(status: RemoteAccessStatusView): string {
  return `http://127.0.0.1:${status.ports.local}`;
}

/**
 * The reason text of "Devices were signed out: <reason>" (design S12). `manual` returns null:
 * the manual "Sign out all devices" shows its own success alert (S14).
 */
export function signOutReasonText(
  reason: SignOutReason,
  status: RemoteAccessStatusView,
): string | null {
  switch (reason) {
    case 'foreign-handler':
      return `something else is serving on port ${status.ports.tailnet}`;
    case 'origin-changed':
    case 'manual-origin-changed':
      return 'the tailnet address changed';
    case 'remote-access-off':
      return 'remote access was turned off';
    case 'port-held':
      return `port ${status.ports.local} is in use by another program`;
    case 'pending-marker':
      return 'Ptah completed a sign-out from an earlier session';
    case 'trust-metadata-lost':
      return 'Ptah could not read its saved trust data';
    case 'store-reset':
      return 'the paired device file was replaced';
    case 'manual':
      return null;
  }
}

/** "7K3M-Q9XD" → "Pairing code 7 K 3 M dash Q 9 X D", so a screen reader spells it. */
export function spellPairingCode(code: string): string {
  const spelled = Array.from(code)
    .map((char) => (char === '-' ? 'dash' : char))
    .join(' ');
  return `Pairing code ${spelled}`;
}

/** A local clock time ("14:05") for pause deadlines. */
export function formatClockTime(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Result of the tailnet address check (design 3.4 validation table, R-P1-29). */
export type TailnetOriginCheck =
  | { readonly ok: true; readonly origin: string; readonly host: string; readonly port: number }
  | { readonly ok: false; readonly error: string };

export const ORIGIN_ERRORS = {
  scheme: 'Use an address that starts with https://.',
  userInfo: 'Remove the part before @.',
  ip: 'Use the Tailscale name, not an IP address.',
  uppercase: 'Use lowercase letters only.',
  trailingDot: 'Remove the dot at the end of the name.',
  labels: 'Use a name with at least two parts, like my-laptop.tail1234.ts.net.',
  path: 'Remove everything after the port.',
  port: 'Use a port from 1 to 65535.',
} as const;

/** Decimal, octal-looking or hex parts joined by dots: `127.1`, `2130706433`, `0x7f.1` are IPv4. */
const NUMERIC_HOST = /^(?:0x[0-9a-f]*|\d+)(?:\.(?:0x[0-9a-f]*|\d+))*\.?$/i;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Checks a full tailnet origin `https://<dns-name>[:<port>]`. Errors come one at a time in the
 * design order. A valid origin is returned in canonical form: port 443 has no port.
 */
export function validateTailnetOrigin(raw: string): TailnetOriginCheck {
  const value = raw.trim();
  if (!/^https:\/\//i.test(value)) return { ok: false, error: ORIGIN_ERRORS.scheme };
  const rest = value.slice('https://'.length);
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const tail = authorityEnd === -1 ? '' : rest.slice(authorityEnd);

  if (authority.includes('@')) return { ok: false, error: ORIGIN_ERRORS.userInfo };
  if (authority.startsWith('[')) return { ok: false, error: ORIGIN_ERRORS.ip };

  const colon = authority.lastIndexOf(':');
  const host = colon === -1 ? authority : authority.slice(0, colon);
  const portText = colon === -1 ? null : authority.slice(colon + 1);

  if (host.length > 0 && NUMERIC_HOST.test(host)) return { ok: false, error: ORIGIN_ERRORS.ip };
  if (/[A-Z]/.test(value.slice(0, 'https://'.length)) || /[A-Z]/.test(host)) {
    return { ok: false, error: ORIGIN_ERRORS.uppercase };
  }
  if (host.endsWith('.')) return { ok: false, error: ORIGIN_ERRORS.trailingDot };
  const labels = host.split('.');
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) {
    return { ok: false, error: ORIGIN_ERRORS.labels };
  }
  if (tail.length > 0) return { ok: false, error: ORIGIN_ERRORS.path };

  let port = 443;
  if (portText !== null) {
    if (!/^\d{1,5}$/.test(portText)) return { ok: false, error: ORIGIN_ERRORS.port };
    port = Number(portText);
    if (port < 1 || port > 65535) return { ok: false, error: ORIGIN_ERRORS.port };
  }
  const origin = port === 443 ? `https://${host}` : `https://${host}:${port}`;
  return { ok: true, origin, host, port };
}
