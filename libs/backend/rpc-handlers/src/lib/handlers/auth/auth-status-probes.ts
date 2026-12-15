import type {
  IAuthSecretsService,
  Logger,
  SentryService,
} from '@ptah-extension/vscode-core';
import type {
  ICodexAuthService,
  NativeApiKeyAccess,
} from '@ptah-extension/auth-providers';
import {
  isProviderSessionProviderId,
  type AuthGetAuthStatusResponse,
} from '@ptah-extension/shared';
import type {
  ProviderSessionAuthStatusProbe,
  ProviderSessionAuthStatusRows,
} from '../../chat/provider-session-host/provider-session-auth-status';
import { maskKeyHint } from '../../utils/mask-key-hint';
import { keyStoreReadFailure } from './key-store-read-failure';
import { withProbeTimeout } from './probe-timeout';

/** A shared first provider-session probe older than this is treated as hung. */
export const SHARED_FIRST_PROBE_MAX_AGE_MS = 30_000;

/** Codex half of the status payload. */
export interface CodexProbeResult {
  codexAuthenticated?: boolean;
  codexTokenStale?: boolean;
  /** The Codex home does not exist yet (first run) — distinct from a real read error. */
  codexHomeMissing?: boolean;
}

/** Secret-store half of the status payload. */
export interface SecretProbeResult {
  hasApiKey: boolean;
  /** Masked hint of the Claude API key (`maskKeyHint`); never logged. */
  apiKeyHint: string | undefined;
  hasOpenRouterKey: boolean;
  hasAnyProviderKey: boolean;
}

export interface AuthStatusProbesDeps {
  readonly logger: Logger;
  readonly sentryService: SentryService;
  readonly authSecretsService: IAuthSecretsService;
  readonly codexAuth: ICodexAuthService;
  /** Absent on a host that admits no provider-session profile. */
  readonly providerSessions?: ProviderSessionAuthStatusProbe;
  /** Host-only key store of the native API connections; status reads only. */
  readonly nativeApiKeys?: Pick<NativeApiKeyAccess, 'status'>;
}

/**
 * The stateless sources behind `auth:getAuthStatus`: the secret store, Copilot,
 * Codex and the admitted provider-session profiles. The memoised Claude-CLI probe lives in `ClaudeCliHealthProbe`.
 */
export class AuthStatusProbes {
  /** The last completed provider-session rows; answers a probe that times out. */
  private lastProviderSessions: ProviderSessionAuthStatusRows | undefined;
  /**
   * The first provider-session probe while it runs. Until one completes,
   * callers share it instead of starting a new probe (and new CLI
   * detections) each time the slow first one times out. A probe older than
   * {@link SHARED_FIRST_PROBE_MAX_AGE_MS} is treated as hung and not joined.
   */
  private firstProviderSessions: {
    readonly startedAt: number;
    readonly rows: Promise<ProviderSessionAuthStatusRows>;
  } | null = null;

  constructor(private readonly deps: AuthStatusProbesDeps) {}

  /**
   * Secret-store presence flags. The per-provider sweep keeps its early break:
   * one hit answers the question, and the whole set is only walked when NO
   * provider key exists at all.
   */
  async probeSecrets(
    checkProviderId: string,
    allProviders: ReadonlyArray<{ id: string }>,
  ): Promise<SecretProbeResult> {
    const { authSecretsService } = this.deps;
    try {
      // The Claude API key is read once for presence AND its masked hint; the
      // value never leaves this scope.
      const [apiKey, hasOpenRouterKey] = await Promise.all([
        authSecretsService.getCredential('apiKey'),
        // A provider session owns no generic slot. A native API connection is
        // answered by `probeNativeApiKeys`.
        isProviderSessionProviderId(checkProviderId)
          ? false
          : authSecretsService.hasProviderKey(checkProviderId),
      ]);

      let hasAnyProviderKey = hasOpenRouterKey;
      if (!hasAnyProviderKey) {
        for (const p of allProviders) {
          if (await authSecretsService.hasProviderKey(p.id)) {
            hasAnyProviderKey = true;
            break;
          }
        }
      }

      return {
        hasApiKey: !!apiKey && apiKey.length > 0,
        apiKeyHint: maskKeyHint(apiKey),
        hasOpenRouterKey,
        hasAnyProviderKey,
      };
    } catch (error: unknown) {
      throw keyStoreReadFailure(
        this.deps.logger,
        this.deps.sentryService,
        'auth:getAuthStatus',
        error,
      );
    }
  }

  /**
   * Saved-key state of each native API connection. `disabled` when the host
   * has no key access. Gemini (API) is also `disabled` without a
   * provider-session probe or without an `antigravity` row; rows that are
   * still unknown do not disable it. Codex (API) does not depend on those
   * rows: its card is shown only when the host runs native Codex.
   */
  async probeNativeApiKeys(
    rows: ProviderSessionAuthStatusRows | undefined,
  ): Promise<NonNullable<AuthGetAuthStatusResponse['nativeApiKeyStatus']>> {
    const { nativeApiKeys, providerSessions } = this.deps;
    const disabled = { status: 'disabled' } as const;
    if (!nativeApiKeys) {
      return { 'gemini-api': disabled, 'codex-api': disabled };
    }
    const [gemini, codex] = await Promise.all([
      !providerSessions || (rows && !rows.antigravity)
        ? disabled
        : nativeApiKeys.status('gemini-api'),
      nativeApiKeys.status('codex-api'),
    ]);
    return { 'gemini-api': gemini, 'codex-api': codex };
  }

  /** Codex probe. Failed reads leave sign-in status unknown. */
  async probeCodex(): Promise<CodexProbeResult> {
    return withProbeTimeout(
      this.deps.logger,
      'Codex',
      this.runCodexProbe(),
      () => ({}),
    );
  }

  private async runCodexProbe(): Promise<CodexProbeResult> {
    try {
      const codexStatus = await this.deps.codexAuth.getTokenStatus();
      if (codexStatus.unavailable)
        return codexStatus.homeMissing ? { codexHomeMissing: true } : {};
      return {
        codexAuthenticated: codexStatus.authenticated,
        codexTokenStale: codexStatus.stale,
      };
    } catch (codexError: unknown) {
      // degradation-audit: reported - the failure is logged and sign-in status is left unknown.
      this.deps.logger.warn(
        'Codex auth status check failed (non-fatal)',
        codexError instanceof Error
          ? codexError
          : new Error(String(codexError)),
      );
      return {};
    }
  }

  /**
   * One row per admitted provider-session profile; `undefined` when the host
   * bound no probe. Each row swallows its own failure. A probe that exceeds
   * the timeout answers with the last completed rows, or `undefined` (field
   * omitted, state unknown) before the first one: never an empty set, which
   * would hide every installed provider's card. The slow probe keeps running
   * and refreshes the rows for the next caller.
   */
  /**
   * A provider-session probe is bound, so a payload without rows means the
   * first probe timed out (state unknown), not that the host admits none.
   */
  get hasProviderSessionProbe(): boolean {
    return !!this.deps.providerSessions;
  }

  /**
   * Auth state changed (install, login): a later caller must not join a
   * first probe that started before the change.
   */
  forgetSharedProviderSessionProbe(): void {
    this.firstProviderSessions = null;
  }

  async probeProviderSessions(): Promise<
    ProviderSessionAuthStatusRows | undefined
  > {
    const probe = this.deps.providerSessions;
    if (!probe) return undefined;
    let rows: Promise<ProviderSessionAuthStatusRows>;
    const shared = this.firstProviderSessions;
    if (
      this.lastProviderSessions === undefined &&
      shared &&
      Date.now() - shared.startedAt < SHARED_FIRST_PROBE_MAX_AGE_MS
    ) {
      rows = shared.rows;
    } else {
      rows = probe.probe().then((value) => {
        this.lastProviderSessions = value;
        return value;
      });
      if (this.lastProviderSessions === undefined) {
        const first = {
          startedAt: Date.now(),
          rows: rows.finally(() => {
            if (this.firstProviderSessions === first)
              this.firstProviderSessions = null;
          }),
        };
        this.firstProviderSessions = first;
        rows = first.rows;
      }
    }
    return withProbeTimeout(
      this.deps.logger,
      'Provider session',
      rows,
      () => this.lastProviderSessions,
    );
  }
}
