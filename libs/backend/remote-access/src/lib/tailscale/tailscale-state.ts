import type { TailscaleState } from '@ptah-extension/shared';
import { parseManualOrigin } from '../http/origin-policy';
import { EXPOSURE } from '../remote-access.constants';
import {
  parseServeStatus,
  incompleteStatus,
  type ServeStatus,
} from './serve-config';
import type { CliResult, TailscaleCli } from './tailscale-cli';

export interface TailscaleSnapshot {
  state: TailscaleState;
  version: string | null;
  dnsName: string | null;
  consentUrl: string | null;
  entries: ServeStatus;
}

export async function readVersion(cli: TailscaleCli) {
  const result = await cli.run({ kind: 'version' });
  const first = result.stdout.split('\n', 1)[0].trim();
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(first);
  if (
    result.exitCode !== 0 ||
    result.failure ||
    !match ||
    !first.split('.').every((n) => Number.isSafeInteger(Number(n)))
  )
    return { state: 'unknown', version: null } as const;
  const min = EXPOSURE.minCliVersion;
  const old =
    Number(match[1]) < min.major ||
    (Number(match[1]) === min.major && Number(match[2]) < min.minor);
  return {
    state: old ? 'version-too-old' : 'supported',
    version: first,
  } as const;
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // degradation-audit: reported - invalid JSON is undefined, and the state is reported as unknown.
    return undefined;
  }
}

function dnsNameOf(value: unknown) {
  if (typeof value !== 'string') return null;
  const host = value.toLowerCase().replace(/\.$/, '');
  const parsed = parseManualOrigin('https://' + host);
  return 'authority' in parsed && parsed.authority.host === host ? host : null;
}
function backend(
  result: CliResult,
): Pick<TailscaleSnapshot, 'state' | 'dnsName'> {
  if (result.failure === 'timeout' || result.failure === 'overflow')
    return { state: 'unknown', dnsName: null };
  if (result.exitCode !== 0 || result.failure)
    return { state: 'not-running', dnsName: null };
  const data = json(result.stdout);
  if (!data || typeof data !== 'object' || !('BackendState' in data))
    return { state: 'unknown', dnsName: null };
  const self = 'Self' in data ? data.Self : null;
  const dnsName =
    self && typeof self === 'object' && 'DNSName' in self
      ? dnsNameOf(self.DNSName)
      : null;
  switch (data.BackendState) {
    case 'Stopped':
      return { state: 'not-running', dnsName };
    case 'NeedsLogin':
      return { state: 'logged-out', dnsName };
    case 'NeedsMachineAuth':
      return { state: 'needs-machine-auth', dnsName };
    case 'Running': {
      if (!dnsName) return { state: 'unknown', dnsName };
      const domains = 'CertDomains' in data ? data.CertDomains : undefined;
      if (
        domains === undefined ||
        domains === null ||
        (Array.isArray(domains) && !domains.length)
      )
        return { state: 'https-disabled', dnsName };
      if (
        !Array.isArray(domains) ||
        !domains.every((value) => dnsNameOf(value))
      )
        return { state: 'unknown', dnsName };
      return { state: 'ready', dnsName };
    }
    default:
      return { state: 'unknown', dnsName };
  }
}

export function classifyServeResult(result: CliResult) {
  const output = result.stdout + '\n' + result.stderr;
  const consentUrl =
    output.match(
      /https:\/\/login\.tailscale\.com\/f\/[a-zA-Z0-9_/?=&%.-]+/,
    )?.[0] ?? null;
  if (consentUrl || /not enabled/i.test(output))
    return { state: 'https-disabled', consentUrl } as const;
  if (result.failure) return { state: 'unknown', consentUrl: null } as const;
  if (result.exitCode === 0)
    return { state: 'ready', consentUrl: null } as const;
  const denied =
    /access (?:is )?denied|permission denied|must be root|\bsudo\b|\boperator\b/i.test(
      output,
    );
  return {
    state: denied ? 'permission-denied' : 'unknown',
    consentUrl: null,
  } as const;
}

export async function readServeStatus(
  cli: TailscaleCli,
): Promise<Pick<TailscaleSnapshot, 'entries' | 'state' | 'consentUrl'>> {
  const result = await cli.run({ kind: 'serve-status' });
  // A user's Web.Text may itself contain a diagnostic phrase or URL.
  const data =
    result.exitCode === 0 && !result.failure ? json(result.stdout) : undefined;
  if (data === undefined)
    return { ...classifyMalformed(result), entries: 'unknown' };
  const entries = parseServeStatus(data);
  return {
    state: incompleteStatus(entries) ? 'unknown' : 'ready',
    entries,
    consentUrl: null,
  };
}
function classifyMalformed(result: CliResult) {
  const diagnostic = classifyServeResult(result);
  return diagnostic.state === 'ready'
    ? ({ state: 'unknown', consentUrl: null } as const)
    : diagnostic;
}

/** Called after the service root check. Preserve Serve evidence independently
 * of backend readiness, including when Self.DNSName is unavailable. */
export async function inspectTailscale(
  cli: TailscaleCli | null,
): Promise<TailscaleSnapshot> {
  const empty = {
    version: null,
    dnsName: null,
    consentUrl: null,
    entries: 'unknown',
  } as const;
  if (!cli) return { ...empty, state: 'not-installed' };
  const { state, version } = await readVersion(cli);
  if (state !== 'supported') return { ...empty, state, version };
  return pollTailscale(cli, version);
}

/** Monitor tick for an already version-checked CLI. */
export async function pollTailscale(
  cli: TailscaleCli,
  version: string,
): Promise<TailscaleSnapshot> {
  const status = backend(await cli.run({ kind: 'status' }));
  const serve = await readServeStatus(cli);
  return {
    ...serve,
    version,
    dnsName: status.dnsName,
    state: status.state === 'ready' ? serve.state : status.state,
  };
}
