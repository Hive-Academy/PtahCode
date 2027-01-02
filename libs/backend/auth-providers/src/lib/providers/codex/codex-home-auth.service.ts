import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parse, type TomlTable } from 'smol-toml';
import type { DependencyContainer } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type IStateStorage,
} from '@ptah-extension/platform-core';
import type { CodexConnectionId } from '@ptah-extension/shared';
import {
  CodexAccountProbe,
  isCodexSpawnRefusal,
} from '@ptah-extension/codex-runtime';
import { NativeApiKeyAccess } from '../../auth/native-api-key-access';
import {
  CodexActivationState,
  codexHomeDigest,
} from './codex-activation-state';
import type {
  CodexAccountProbeResult,
  CodexHomeAuthReader,
  CodexUsageEligibility,
} from '@ptah-extension/codex-runtime';
import type { ICodexAuthService } from './codex-provider.types';

export { resolveCodexHome } from '@ptah-extension/codex-runtime';

/** Whether the host explicitly supplied an empty Codex home. */
export function isCodexHomeExplicitlyEmpty(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    environment['CODEX_HOME'] === '' ||
    (environment['CODEX_HOME'] === undefined &&
      environment['HOME'] === '' &&
      !environment['USERPROFILE'])
  );
}

function accountHome(home: string): string {
  const path = resolve(home);
  try {
    return realpathSync(path);
  } catch {
    // degradation-audit: optional-capability - a home can be absent before sign-in.
    return path;
  }
}

type HomeAccount =
  'chatgpt' | 'apiKey' | 'signedOut' | 'unknown' | 'homeMissing';
type Slot = 'saved' | 'missing' | 'unreadable';
type Action =
  'confirm' | 'stop' | 'activate' | 'logout' | 'chatgpt' | 'save' | 'delete';
type Probe = Pick<CodexAccountProbe, 'probe' | 'clearCache' | 'watch'>;

export interface CodexHomeSnapshot {
  readonly homeAccount: HomeAccount;
  readonly installed: boolean;
  readonly ptahActivated: boolean;
  readonly activeAccountConfirmed: boolean;
  readonly revision: number;
  readonly busy: boolean;
  readonly reason?:
    | 'missing-executable'
    | 'unknown'
    | 'home-missing'
    | 'storage'
    | 'slot'
    | 'stale';
}

function kind(result: CodexAccountProbeResult): HomeAccount {
  if (result.status === 'signed-out') return 'signedOut';
  if (
    result.status === 'unavailable' &&
    result.stage === 'home' &&
    result.homeMissing
  )
    return 'homeMissing';
  if (result.status !== 'signed-in') return 'unknown';
  const type = result.account?.type;
  return type === 'chatgpt' || type === 'apiKey' ? type : 'unknown';
}

/** Whether the account probe never confirmed a sign-in state for this home,
 * for either reason: a real error, or the home not existing yet. */
function isUnconfirmed(account: HomeAccount): boolean {
  return account === 'unknown' || account === 'homeMissing';
}

class HostQueue {
  private tail = Promise.resolve();
  pending = 0;
  chatgptHome?: string;
  revision = 0;
  accountEvidence = '';
  slotEvidence = '';

  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

const queues = new WeakMap<IStateStorage, HostQueue>();

/**
 * The refusal of the host spawn gate behind an unknown snapshot. A refusal is
 * no answer about the account, so `admit` passes it on instead of saying no.
 */
const refusals = new WeakMap<CodexHomeSnapshot, Error>();

export class CodexHomeAuthService implements CodexHomeAuthReader {
  private readonly state: CodexActivationState;
  private readonly queue: HostQueue;

  static forHost(c: DependencyContainer): CodexHomeAuthService {
    const token = PLATFORM_TOKENS.STATE_STORAGE;
    return new CodexHomeAuthService(
      () => c.resolve(CodexAccountProbe),
      c.isRegistered(token, true) ? c.resolve<IStateStorage>(token) : undefined,
      () => c.resolve(NativeApiKeyAccess),
    );
  }

  constructor(
    private readonly accountProbe: () => Probe,
    storage?: IStateStorage,
    private readonly keys?: () => Pick<
      NativeApiKeyAccess,
      'status' | 'revision'
    >,
  ) {
    this.state = new CodexActivationState(storage);
    this.queue = (storage && queues.get(storage)) ?? new HostQueue();
    if (storage) queues.set(storage, this.queue);
  }

  snapshot(home: string): Promise<CodexHomeSnapshot> {
    return this.inspect(home, true);
  }

  async admit(home: string, provider: CodexConnectionId): Promise<boolean> {
    if (provider !== 'openai-codex') return false;
    const snapshot = await this.inspect(home, false);
    const refusal = refusals.get(snapshot);
    if (refusal) throw refusal;
    if (
      snapshot.busy ||
      this.queue.pending ||
      snapshot.revision !== this.queue.revision
    )
      return false;
    return snapshot.homeAccount === 'chatgpt';
  }

  private inspect(home: string, withSlot: boolean): Promise<CodexHomeSnapshot> {
    if (this.queue.pending) return Promise.resolve(this.unknown(true));
    return this.queue.run(async () => {
      if (this.queue.pending) return this.unknown(true);
      const { snapshot } = await this.reconcile(home, withSlot);
      if (!this.queue.pending) return snapshot;
      const busy = this.unknown(true);
      const refusal = refusals.get(snapshot);
      if (refusal) refusals.set(busy, refusal);
      return busy;
    });
  }

  private unknown(busy: boolean): CodexHomeSnapshot {
    return {
      homeAccount: 'unknown',
      installed: true,
      busy,
      revision: this.queue.revision,
      ptahActivated: false,
      activeAccountConfirmed: false,
      reason: 'stale',
    };
  }

  /** Keep interactive login in the queue until its terminal result. Only the
   * host's confirmed saved-key login may supply the activate callback. */
  transition(
    home: string,
    revision: number,
    action: Action,
    perform?: () => Promise<boolean>,
    // A combined command reports full completion. The caller tracks the
    // committed storage result separately, even when follow-up is refused.
    afterStorage?: (nativeRevision: number) => Promise<boolean>,
  ): Promise<boolean> {
    // Two windows can both finish their consent snapshots before either
    // enqueues. Refuse synchronously so the caller can read the busy snapshot.
    if (this.queue.pending) return Promise.resolve(false);
    this.queue.pending++;
    return this.queue.run(async () => {
      const path = accountHome(home);
      try {
        const {
          snapshot,
          slot,
          nativeRevision,
          marker: captured,
        } = await this.reconcile(home, true);
        if (
          revision !== snapshot.revision ||
          snapshot.reason === 'stale' ||
          path !== accountHome(home)
        )
          return false;
        const api = snapshot.homeAccount === 'apiKey';
        if (action === 'confirm')
          return (
            api &&
            slot === 'missing' &&
            (await this.state.set(path, 'external'))
          );
        if (action === 'stop')
          return (
            snapshot.activeAccountConfirmed &&
            (await this.state.set(path, undefined))
          );
        if (!perform) return false;
        if (action === 'save' || action === 'delete') {
          if (!(await this.state.invalidateSlot())) return false;
        } else if (action === 'activate' || action === 'logout') {
          if (
            action === 'activate' &&
            (slot !== 'saved' || isUnconfirmed(snapshot.homeAccount))
          )
            return false;
          if (action === 'logout' && !snapshot.ptahActivated) return false;
          if (!(await this.state.set(path, undefined, true))) return false;
        } else if (action !== 'chatgpt') return false;
        if (action === 'chatgpt')
          this.queue.chatgptHome = codexHomeDigest(path);
        // degradation-audit: reported - A failed command returns false after home reconciliation without exposing credentials.
        const success = await Promise.resolve()
          .then(perform)
          .catch(() => false);
        this.queue.chatgptHome = undefined;
        if (success && action === 'chatgpt')
          await this.state.set(path, undefined);
        // Reconciliation can clear an inconsistent marker. Capture any
        // intervening ownership change before that cleanup can hide it.
        const persisted = afterStorage ? this.state.read(path) : undefined;
        const after = await this.reconcile(home, true);
        if (!success || path !== accountHome(home)) return false;
        if (afterStorage && (action === 'save' || action === 'delete')) {
          const marker = this.state.read(path);
          const saving = action === 'save';
          if (
            !captured ||
            !persisted ||
            !marker ||
            persisted.ptahActivated ||
            persisted.activeAccountConfirmed ||
            persisted.slotGeneration !== captured.slotGeneration + 1 ||
            marker.slotGeneration !== persisted.slotGeneration ||
            marker.ptahActivated ||
            marker.activeAccountConfirmed ||
            captured.ptahActivated !== snapshot.ptahActivated ||
            captured.activeAccountConfirmed !==
              snapshot.activeAccountConfirmed ||
            (!saving && (!snapshot.ptahActivated || slot !== 'saved')) ||
            isUnconfirmed(snapshot.homeAccount) ||
            after.snapshot.homeAccount !== snapshot.homeAccount ||
            after.slot !== (saving ? 'saved' : 'missing') ||
            nativeRevision === undefined ||
            after.nativeRevision !== nativeRevision + 1
          )
            return false;
          // degradation-audit: reported - Failed activation or logout returns false after reconciliation and cannot confirm ownership.
          const finished = await afterStorage(after.nativeRevision).catch(
            () => false,
          );
          const final = await this.reconcile(home, true);
          if (
            !finished ||
            path !== accountHome(home) ||
            final.nativeRevision !== after.nativeRevision ||
            this.state.read(path)?.slotGeneration !== marker.slotGeneration
          )
            return false;
          if (!saving) return final.snapshot.homeAccount === 'signedOut';
          return (
            final.snapshot.homeAccount === 'apiKey' &&
            final.slot === 'saved' &&
            (await this.state.set(path, 'ptah'))
          );
        }
        if (action === 'activate')
          return (
            after.snapshot.homeAccount === 'apiKey' &&
            after.slot === 'saved' &&
            after.nativeRevision === nativeRevision &&
            (await this.state.set(path, 'ptah'))
          );
        return true;
      } finally {
        this.queue.revision++;
        this.queue.pending--;
      }
    });
  }

  private async reconcile(
    home: string,
    withSlot: boolean,
  ): Promise<{
    snapshot: CodexHomeSnapshot;
    slot?: Slot;
    nativeRevision?: number;
    marker?: ReturnType<CodexActivationState['read']>;
  }> {
    if (!home.trim() || home.includes('\0'))
      return { snapshot: this.unknown(false) };
    const path = accountHome(home);
    let stale = false;
    let result: CodexAccountProbeResult | undefined;
    let slot: Slot | undefined;
    let nativeRevision: number | undefined;
    let watch: ReturnType<Probe['watch']> | undefined;
    try {
      const probe = this.accountProbe();
      watch = probe.watch(path, () => {
        stale = true;
      });
      result = await probe.probe(path, { refresh: true });
      if (withSlot) {
        slot = 'unreadable';
        const keys = this.keys?.();
        nativeRevision = keys?.revision('codex-api');
        const status = await keys?.status('codex-api');
        if (status?.status === 'saved' || status?.status === 'missing')
          slot = status.status;
        if (nativeRevision !== keys?.revision('codex-api')) stale = true;
      }
    } catch {
      // degradation-audit: reported - expose only unknown account or unreadable slot.
    } finally {
      watch?.dispose();
    }
    if (stale || path !== accountHome(home)) {
      this.queue.revision++;
      return { snapshot: this.unknown(false) };
    }
    // The spawn gate refused the probe, so nothing was read: the account is
    // unknown and the saved activation marker stays as it is.
    if (result?.status === 'unavailable' && result.refusal) {
      const snapshot = this.unknown(false);
      refusals.set(snapshot, result.refusal);
      return { snapshot };
    }
    const homeAccount = result ? kind(result) : 'unknown';
    const installed = !(
      result?.status === 'unavailable' && result.missingExecutable
    );
    let marker = this.state.read(path);
    if (
      marker &&
      (homeAccount !== 'apiKey' ||
        (marker.ptahActivated && slot === 'missing') ||
        (marker.activeAccountConfirmed && slot === 'saved'))
    ) {
      await this.state.set(path, undefined);
      marker = this.state.read(path);
    }
    // A ChatGPT-only admission must neither read the slot nor invalidate a
    // pending confirmation simply because it did not observe the slot.
    const accountEvidence = JSON.stringify([
      codexHomeDigest(path),
      homeAccount,
      installed,
      marker,
    ]);
    const slotEvidence = withSlot
      ? JSON.stringify([slot, nativeRevision])
      : this.queue.slotEvidence;
    if (
      this.queue.accountEvidence !== accountEvidence ||
      this.queue.slotEvidence !== slotEvidence
    ) {
      this.queue.accountEvidence = accountEvidence;
      this.queue.slotEvidence = slotEvidence;
      this.queue.revision++;
    }
    const reason = !installed
      ? 'missing-executable'
      : homeAccount === 'homeMissing'
        ? 'home-missing'
        : homeAccount === 'unknown'
          ? 'unknown'
          : !marker
            ? 'storage'
            : slot === 'unreadable'
              ? 'slot'
              : undefined;
    return {
      slot,
      nativeRevision,
      marker,
      snapshot: {
        homeAccount,
        installed,
        revision: this.queue.revision,
        busy: false,
        ptahActivated:
          homeAccount === 'apiKey' &&
          slot === 'saved' &&
          !!marker?.ptahActivated,
        activeAccountConfirmed:
          homeAccount === 'apiKey' &&
          slot === 'missing' &&
          !!marker?.activeAccountConfirmed,
        ...(reason ? { reason } : {}),
      },
    };
  }

  forHome(home: string): ICodexAuthService {
    const path = accountHome(home);
    return new HomeAuthState(
      path,
      this.accountProbe,
      () => this.inspect(home, false),
      () =>
        this.queue.chatgptHome === codexHomeDigest(path) &&
        path === accountHome(home),
    );
  }

  isAuthenticated(home: string): Promise<boolean> {
    return this.admit(home, 'openai-codex').catch((error: unknown) => {
      // A spawn gate refusal read nothing: the answer stays "not confirmed".
      if (isCodexSpawnRefusal(error)) return false;
      throw error;
    });
  }

  getUsageEligibility(home: string): Promise<CodexUsageEligibility> {
    return this.forHome(home).getAccountUsageEligibility();
  }

  watch(home: string, listener: Parameters<CodexHomeAuthReader['watch']>[1]) {
    return this.accountProbe().watch(accountHome(home), listener);
  }
}

class HomeAuthState implements ICodexAuthService {
  constructor(
    private readonly home: string,
    private readonly accountProbe: () => Pick<
      CodexAccountProbe,
      'probe' | 'clearCache'
    >,
    private readonly fresh: () => Promise<CodexHomeSnapshot>,
    private readonly completingChatGPT: () => boolean,
  ) {}

  async getAccountUsageEligibility(): Promise<CodexUsageEligibility> {
    let config: TomlTable;
    try {
      config = parse(await readFile(join(this.home, 'config.toml'), 'utf-8'));
    } catch {
      // degradation-audit: optional-capability - let App Server decide when
      // the local config is absent, unreadable or cannot be parsed.
      return 'supported';
    }
    // App Server resolves the effective configuration, including profiles.
    const { model_provider, openai_base_url, chatgpt_base_url } = config;
    if (
      typeof model_provider === 'string' &&
      model_provider &&
      model_provider !== 'openai'
    )
      return 'unsupported-config';
    if (
      typeof openai_base_url === 'string' &&
      openai_base_url &&
      openai_base_url.replace(/\/$/, '') !== 'https://api.openai.com/v1'
    )
      return 'unsupported-config';
    if (typeof chatgpt_base_url === 'string' && chatgpt_base_url)
      return 'unsupported-config';
    return 'supported';
  }

  async isAuthenticated(): Promise<boolean> {
    return (await this.fresh()).homeAccount === 'chatgpt';
  }

  async getTokenStatus() {
    const { homeAccount } = await this.fresh();
    if (homeAccount === 'homeMissing')
      return {
        authenticated: false,
        stale: false,
        unavailable: true as const,
        homeMissing: true as const,
      };
    if (isUnconfirmed(homeAccount))
      return { authenticated: false, stale: false, unavailable: true as const };
    return { authenticated: homeAccount === 'chatgpt', stale: false };
  }

  async getBillingMode(): Promise<'api-key' | 'subscription' | undefined> {
    const result = await this.readAccount();
    if (result.status !== 'signed-in') return undefined;
    if (result.account?.type === 'apiKey') return 'api-key';
    if (result.account?.type === 'chatgpt') return 'subscription';
    return undefined;
  }

  async getSignInOutcome(): Promise<'signed-in' | 'signed-out' | 'unreadable'> {
    // The login service needs this evidence before it can settle the transition.
    // Never re-enter the queue or use this read to admit a turn.
    if (this.completingChatGPT()) {
      try {
        const account = kind(await this.readAccount(true));
        if (!this.completingChatGPT()) return 'unreadable';
        return account === 'chatgpt'
          ? 'signed-in'
          : account === 'signedOut'
            ? 'signed-out'
            : 'unreadable';
      } catch {
        // degradation-audit: reported - a failed probe cannot complete sign-in.
        return 'unreadable';
      }
    }
    const { homeAccount: account } = await this.fresh();
    return isUnconfirmed(account)
      ? 'unreadable'
      : account === 'signedOut'
        ? 'signed-out'
        : 'signed-in';
  }

  clearCache(): void {
    this.accountProbe().clearCache(this.home);
  }

  private readAccount(refresh = false): Promise<CodexAccountProbeResult> {
    return this.accountProbe().probe(this.home, { refresh });
  }
}
