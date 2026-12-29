/**
 * Explicit check of one SAVED connection, behind `auth:checkConnection`
 * (TASK_2026_555 Batch 28c, Task 28c.2).
 *
 * - Built-in API-key connections and the direct Anthropic API run the stored-key probe
 *   of `auth:verifyDraftConnection` (`DraftVerificationService.verify` with
 *   `credential: { kind: 'stored' }` and no base URL, so it is bound to the
 *   saved endpoint). That is one minimal inference request; with no stored key
 *   it answers `no-stored-credential` before any request is made.
 * - Custom entries run the same round trip as `provider:testCustomEntry`
 *   (`probeCustomProvider` with the stored key), so both write one verdict.
 * - Codex API checks executable support and the Ptah slot locally.
 * - Sign-in and CLI connections (Copilot, Codex subscription, Claude CLI) are checked by
 *   their existing token read or CLI authentication status. No model request is made, so they
 *   record `latencyMs: null`.
 * - Provider-session connections (Antigravity) answer from the host's
 *   provider-session auth status row (install and sign-in, read from disk).
 *   Copilot can initialize an ACP session to check sign-in without a prompt.
 *   These checks record `latencyMs: null`. Missing profiles record `not-installed`.
 *
 * Every outcome is recorded in {@link ConnectionCheckRecorder} and returned.
 * A check never rejects: a probe that throws records `failed`/`unclassified`.
 * Concurrent checks of one connection JOIN the one in flight, so a double
 * click never sends two provider requests; a check started after the key
 * changed never joins one started before it (see `check`).
 *
 * SECURITY: the stored key is read inside `DraftVerificationService` or passed
 * straight to `probeCustomProvider`; it is never logged or returned. The
 * probe's `detail` text is discarded; the record carries the fixed reason
 * union, and logs carry the provider id, the reason and the error type only.
 */

import { resolveCodexNativeBinaryPath } from '@ptah-extension/agent-sdk';
import {
  assertCodexApiExecutableSupported,
  createNodeCodexExecutableProbes,
  selectCodexExecutable,
} from '@ptah-extension/codex-runtime';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  ClaudeAmbientLoginStatusReader,
  DraftVerificationService,
  ICodexAuthService,
  NativeApiKeyAccess,
} from '@ptah-extension/auth-providers';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  getAnthropicProvider,
  getCustomProviderEntry,
  getProviderSessionProfile,
  isCodexConnectionId,
  isGeminiConnectionId,
} from '@ptah-extension/shared';
import type {
  AuthVerifyDraftConnectionResult,
  CodexHomeSnapshot,
  ConnectionCheckFailureReason,
  ConnectionCheckRecord,
  CustomProviderEntry,
  ProviderTestCustomEntryResult,
} from '@ptah-extension/shared';
import type {
  ConnectionCheckRecorder,
  ConnectionCheckTicket,
} from '../utils/connection-check-recorder';
import type { ProviderSessionAuthStatusProbe } from '../chat/provider-session-host/provider-session-auth-status';
import {
  probeCustomProvider,
  type CustomProviderProbeResult,
} from '../utils/custom-provider-probe';

/** How a saved connection is checked. */
export type ConnectionCheckKind =
  'apiKey' | 'custom' | 'codex' | 'claude-cli' | 'provider-session';

/** Classify a saved connection. `undefined` = unknown id; `null` = no check (local servers). */
export function connectionCheckKind(
  providerId: string,
): ConnectionCheckKind | null | undefined {
  if (providerId === ANTHROPIC_DIRECT_PROVIDER_ID) return 'apiKey';
  if (isGeminiConnectionId(providerId)) return 'provider-session';
  if (isCodexConnectionId(providerId)) return 'codex';
  const provider = getAnthropicProvider(providerId);
  if (!provider) return undefined;
  if (provider.nativeAuth) return 'claude-cli';
  if (getProviderSessionProfile(provider.id)) return 'provider-session';
  if (provider.isCustom) return 'custom';
  // Local servers and key-optional routes (e.g. Ollama Cloud) have no stored-key check.
  return (provider.authType ?? 'apiKey') === 'apiKey' && !provider.isLocal
    ? 'apiKey'
    : null;
}

export interface ConnectionCheckerDeps {
  readonly recorder: ConnectionCheckRecorder;
  readonly readCodexHome?: () => Promise<CodexHomeSnapshot | undefined>;
  readonly nativeApiKeyAccess?: Pick<NativeApiKeyAccess, 'status' | 'revision'>;
  readonly draftVerification: Pick<DraftVerificationService, 'verify'>;
  readonly codexAuth: Pick<ICodexAuthService, 'getTokenStatus' | 'clearCache'>;
  readonly ambientLogin?: Pick<ClaudeAmbientLoginStatusReader, 'read'>;
  /** The provider-session auth rows; absent on a host that admits no profile. */
  readonly providerSessionAuth?: Pick<ProviderSessionAuthStatusProbe, 'probe'>;
  /** Stored key of a custom entry, for its probe (`IAuthSecretsService.getProviderKey`). */
  readonly readProviderKey: (providerId: string) => Promise<string | undefined>;
  readonly logger: Logger;
}

export class ConnectionChecker {
  /** One in-flight check per connection; later callers join it while it is current. */
  private readonly inFlight = new Map<
    string,
    {
      readonly ticket: ConnectionCheckTicket;
      readonly revision: number | undefined;
      readonly result: Promise<ConnectionCheckRecord>;
    }
  >();

  constructor(private readonly deps: ConnectionCheckerDeps) {}

  /**
   * `kind` comes from {@link connectionCheckKind}; the caller validated the id.
   *
   * A caller joins the running check only while its result would still be
   * recorded. After the key was replaced or deleted (`recorder.clear`), or a
   * newer check was recorded, the running check describes an old key, so a
   * new check starts and records its own result.
   */
  check(
    providerId: string,
    kind: ConnectionCheckKind,
  ): Promise<ConnectionCheckRecord> {
    // A switch prompt needs a fresh revision even when another check is running.
    if (
      kind === 'codex' &&
      providerId === 'openai-codex' && this.deps.readCodexHome
    ) {
      return this.checkCodexHome(providerId);
    }
    const revision =
      providerId === 'gemini-api' || providerId === 'codex-api'
        ? this.deps.nativeApiKeyAccess?.revision(providerId)
        : undefined;
    const running = this.inFlight.get(providerId);
    if (
      running &&
      running.revision === revision &&
      this.deps.recorder.isCurrent(running.ticket)
    ) {
      return running.result;
    }
    const ticket = this.deps.recorder.begin(providerId);
    const result = this.run(ticket, kind, revision).finally(() => {
      if (this.inFlight.get(providerId)?.result === result)
        this.inFlight.delete(providerId);
    });
    this.inFlight.set(providerId, { ticket, revision, result });
    return result;
  }

  private async run(
    ticket: ConnectionCheckTicket,
    kind: ConnectionCheckKind,
    revision: number | undefined,
  ): Promise<ConnectionCheckRecord> {
    const { providerId } = ticket;
    let record: ConnectionCheckRecord;
    try {
      record =
        providerId === 'gemini-api'
          ? await this.checkGeminiKey()
          : await this.probe(providerId, kind, ticket.sequence);
    } catch (error: unknown) {
      // Never the message: a provider or SDK error can echo request details.
      this.deps.logger.warn('Connection check failed unexpectedly', {
        providerId,
        errorType: error instanceof Error ? 'Error' : 'unknown',
      });
      record = failedCheck('unclassified');
    }
    if (providerId === 'gemini-api' || providerId === 'codex-api') {
      const current = this.deps.recorder.get(providerId);
      if (!this.deps.recorder.isCurrent(ticket)) {
        return current ?? failedCheck('cancelled');
      }
      if (revision !== this.deps.nativeApiKeyAccess?.revision(providerId)) {
        return failedCheck('cancelled');
      }
      // Local installation and storage evidence cannot reverse a native rejection.
      if (current?.reason === 'credential-rejected') return current;
    }
    this.deps.recorder.complete(ticket, record);
    this.deps.logger.info('Connection check recorded', {
      providerId,
      status: record.status,
      reason: record.reason,
      latencyMs: record.latencyMs,
    });
    return record;
  }

  private async checkCodexHome(
    providerId: string,
  ): Promise<ConnectionCheckRecord> {
    const ticket = this.deps.recorder.begin(providerId);
    const codexHome = await this.deps.readCodexHome?.();
    if (!this.deps.recorder.isCurrent(ticket)) return failedCheck('cancelled');
    let record: ConnectionCheckRecord;
    if (!codexHome || codexHome.busy || codexHome.reason === 'stale') {
      record = failedCheck('unclassified');
    } else if (!codexHome.installed) {
      record = failedCheck('not-installed');
    } else if (codexHome.homeAccount === 'unknown') {
      record = failedCheck('unclassified');
    } else if (codexHome.homeAccount !== 'chatgpt') {
      record = failedCheck('signed-out');
    } else {
      // A ChatGPT home is not enough: the sign-in token must also be fresh.
      this.deps.codexAuth.clearCache();
      const token = await this.deps.codexAuth.getTokenStatus();
      if (!this.deps.recorder.isCurrent(ticket))
        return failedCheck('cancelled');
      record = token.unavailable
        ? failedCheck('unclassified')
        : token.authenticated && !token.stale
          ? verified(null)
          : failedCheck('signed-out');
    }
    this.deps.recorder.complete(ticket, record);
    return codexHome ? { ...record, codexHome } : record;
  }

  private async checkCodexKey(): Promise<ConnectionCheckRecord> {
    try {
      const probes = createNodeCodexExecutableProbes(async () => resolveCodexNativeBinaryPath());
      const { selected, bundledFallback } = await selectCodexExecutable(probes);
      await assertCodexApiExecutableSupported(selected, bundledFallback);
    } catch {
      // No usable binary. Do not expose paths or probe diagnostics.
      return failedCheck('not-installed');
    }
    const slot = await this.deps.nativeApiKeyAccess?.status('codex-api');
    if (slot?.status === 'missing') return failedCheck('no-stored-credential');
    return slot?.status === 'saved' ? verified(null) : failedCheck('unclassified');
  }

  private async checkGeminiKey(): Promise<ConnectionCheckRecord> {
    const row = await this.deps.providerSessionAuth?.probe({
      refreshProfile: 'antigravity',
    });
    if (!row?.antigravity?.installed) return failedCheck('not-installed');
    const key = await this.deps.nativeApiKeyAccess?.status('gemini-api');
    if (key?.status === 'missing') return failedCheck('no-stored-credential');
    if (key?.status !== 'saved') return failedCheck('unclassified');
    return failedCheck('authentication-deferred');
  }

  private async probe(
    providerId: string,
    kind: ConnectionCheckKind,
    sequence: number,
  ): Promise<ConnectionCheckRecord> {
    switch (kind) {
      case 'apiKey':
        return fromDraftProbe(
          await this.deps.draftVerification.verify({
            probeId: `connection-check:${providerId}:${sequence}`,
            providerId,
            authMode: 'apiKey',
            credential: { kind: 'stored' },
          }),
        );
      case 'custom': {
        // The same probe as `provider:testCustomEntry`, so both write the same
        // verdict for one gateway (a tool-less gateway fails both).
        const entry = getCustomProviderEntry(providerId);
        if (!entry) return failedCheck('unclassified');
        return customProbeCheckRecord(
          await probeCustomProvider(
            entry,
            await this.deps.readProviderKey(providerId),
          ),
        );
      }
      case 'codex': {
        if (providerId === 'codex-api') return this.checkCodexKey();
        // An explicit check requests a fresh account snapshot.
        this.deps.codexAuth.clearCache();
        const token = await this.deps.codexAuth.getTokenStatus();
        if (token.unavailable) return failedCheck('unclassified');
        return token.authenticated && !token.stale
          ? verified(null)
          : failedCheck('signed-out');
      }
      case 'claude-cli': {
        const status = await this.deps.ambientLogin?.read({ refresh: true });
        if (status?.state === 'connected') return verified(null);
        if (status?.state === 'signed-out') return failedCheck('signed-out');
        if (status?.reason === 'cli-missing')
          return failedCheck('not-installed');
        if (status?.reason === 'timeout') return failedCheck('timeout');
        return failedCheck('unclassified');
      }
      case 'provider-session':
        return this.probeProviderSession(providerId);
    }
  }

  /**
   * A provider session may defer sign-in until ACP opens. An explicit Copilot
   * check refreshes sign-in with a bounded ACP open and close, without a prompt.
   */
  private async probeProviderSession(
    providerId: string,
  ): Promise<ConnectionCheckRecord> {
    const profile = getProviderSessionProfile(providerId);
    const row =
      profile && this.deps.providerSessionAuth
        ? (
            await this.deps.providerSessionAuth.probe({
              refreshProfile: profile,
            })
          )[profile]
        : undefined;
    if (row?.authenticationCheckedOnOpen)
      return failedCheck('authentication-deferred');
    if (!row?.installed) return failedCheck('not-installed');
    return row.authenticated ? verified(null) : failedCheck('signed-out');
  }
}

function verified(latencyMs: number | null): ConnectionCheckRecord {
  return {
    status: 'verified',
    reason: null,
    latencyMs,
    checkedAt: new Date().toISOString(),
  };
}

/** A failed check never carries a latency: there is no successful round trip to report. */
export function failedCheck(
  reason: ConnectionCheckFailureReason,
): ConnectionCheckRecord {
  return {
    status: 'failed',
    reason,
    latencyMs: null,
    checkedAt: new Date().toISOString(),
  };
}

/** Keep the outcome, the reason and the latency; drop `detail` and `modelUsed`. */
function fromDraftProbe(
  result: AuthVerifyDraftConnectionResult,
): ConnectionCheckRecord {
  if (result.outcome === 'verified') {
    return verified(
      result.latencyMs === null
        ? null
        : Math.max(0, Math.round(result.latencyMs)),
    );
  }
  return failedCheck(result.reason ?? 'unclassified');
}

/**
 * `provider:testCustomEntry`: one real round trip for a saved custom entry,
 * recorded as its last check.
 *
 * - The ticket is taken before the first await, so an older test that
 *   finishes late never replaces a newer check.
 * - A key-store or probe throw is recorded as `failed`/`unclassified` and
 *   answers fixed text; its message can carry key material, so only the error
 *   type is logged.
 * - The wire result is exactly `{ ok, message, latencyMs? }`: `failure` is an
 *   internal classification for logs, tests and the record.
 */
export async function testCustomEntryAndRecord(
  recorder: ConnectionCheckRecorder,
  logger: Logger,
  entry: CustomProviderEntry,
  readKey: () => Promise<string | undefined>,
): Promise<ProviderTestCustomEntryResult> {
  const ticket = recorder.begin(entry.id);
  let result: CustomProviderProbeResult;
  try {
    result = await probeCustomProvider(entry, await readKey());
  } catch (error: unknown) {
    recorder.complete(ticket, failedCheck('unclassified'));
    logger.warn('RPC: provider:testCustomEntry could not run', {
      providerId: entry.id,
      errorType: error instanceof Error ? error.name : 'unknown',
    });
    return { ok: false, message: 'Could not test the connection.' };
  }
  recorder.complete(ticket, customProbeCheckRecord(result));
  logger.info('RPC: provider:testCustomEntry completed', {
    providerId: entry.id,
    lane: entry.lane,
    ok: result.ok,
    failure: result.failure,
    latencyMs: result.latencyMs,
  });
  return {
    ok: result.ok,
    message: result.message,
    ...(result.latencyMs === undefined ? {} : { latencyMs: result.latencyMs }),
  };
}

/** `provider:testCustomEntry`'s real round trip, as a check record. */
export function customProbeCheckRecord(
  result: CustomProviderProbeResult,
): ConnectionCheckRecord {
  if (result.ok) {
    return verified(
      result.latencyMs === undefined
        ? null
        : Math.max(0, Math.round(result.latencyMs)),
    );
  }
  switch (result.failure) {
    case 'timeout':
      return failedCheck('timeout');
    case 'dns':
    case 'unreachable':
    case 'tls':
      return failedCheck('unreachable');
    case 'unauthorized':
      return failedCheck('credential-rejected');
    case 'not-found':
    case 'no-model':
      return failedCheck('model-unavailable');
    default:
      return failedCheck('unclassified');
  }
}

/** Custom-entry fields that do not change what a check talks to or with. */
const DISPLAY_ONLY_ENTRY_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'keyPrefix',
  'helpUrl',
  'pricing',
  'createdAt',
]);

/**
 * True when a `provider:updateCustomEntry` edit makes the entry's last check
 * stale: a supplied key (replaced or cleared), or any change to the endpoint,
 * lane, auth variable, models endpoint or tier models. Unknown fields count as
 * stale, so a new field is safe by default.
 */
export function customEntryEditStalesCheck(
  changes: object,
  apiKey: string | undefined,
): boolean {
  if (apiKey !== undefined) return true;
  return Object.keys(changes).some(
    (field) => !DISPLAY_ONLY_ENTRY_FIELDS.has(field),
  );
}
