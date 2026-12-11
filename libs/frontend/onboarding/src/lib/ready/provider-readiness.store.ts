import { DestroyRef, Injectable, computed, inject, signal, untracked, type Signal } from '@angular/core';
import {
  AuthStateService,
  ClaudeAmbientStatusService,
  CodexReadinessService,
  ProvidersSettingsStateService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  deriveChosen,
  deriveClaudeReadiness,
  deriveCodexReadiness,
  deriveProviderSessionReadiness,
  deriveSelection,
  isProviderSessionKind,
  type ProviderKind,
  type ProviderReadinessView,
  type ProviderSessionKind,
} from './provider-readiness.derive';

const FOLLOW_UP_DELAY_MS = 5_000;
const MAX_FOLLOW_UPS = 2;

@Injectable({ providedIn: 'root' })
export class ProviderReadinessStore {
  private readonly providers = inject(ProvidersSettingsStateService);
  private readonly ambient = inject(ClaudeAmbientStatusService);
  private readonly codexService = inject(CodexReadinessService);
  private readonly auth = inject(AuthStateService);
  readonly available = inject(VSCodeService).isElectron;
  private readonly claudeRetrying = signal(false);
  private readonly codexRetrying = signal(false);
  private readonly claudeReadFailed = signal(false);
  private readonly codexReadFailed = signal(false);
  private readonly activeRechecks = signal(0);
  /**
   * The verdict a silent (background) poll keeps on screen while it reads.
   * The readers publish `checking` as soon as they start; shown, that would
   * swap the signed-out card (and its sign-in guide, which owns the poll)
   * out mid-watch.
   */
  private readonly heldViews = signal<Partial<Record<ProviderKind, ProviderReadinessView>>>({});
  private readonly notConfirmed = signal(false);
  /**
   * The newest mount or Re-check read of the provider-session rows
   * (`auth:getAuthStatus`) is running. Only that read clears it, so a
   * superseded read still awaiting its RPC cannot hold the cards on checking.
   */
  private readonly sessionReading = signal(false);
  private readonly sessionReadFailed = signal(false);
  /**
   * A read of the provider-session rows by this store has finished. Until
   * then a missing row means "not read yet" (checking), not a failure.
   */
  private readonly sessionReadSettled = signal(false);
  /** Bumped per provider-session read; only the newest one writes the flags. */
  private sessionReadSeq = 0;
  private readonly sessionTimers = new Set<{ id: ReturnType<typeof setTimeout>; cancel: () => void }>();
  private readonly _slowStarted = signal<{ provider: ProviderKind; mountId: number } | null>(null);
  private mountId = 0;
  private destroyed = false;
  private readonly pendingTimers = new Map<ProviderKind, { id: ReturnType<typeof setTimeout>; cancel: () => void }>();
  private readonly cycles = new Map<ProviderKind, Promise<void>>();
  private readonly epochs = new Map<ProviderKind, number>();
  private mountPromise: Promise<void> | null = null;

  readonly claude = computed<ProviderReadinessView>(() => this.heldViews()['claude-cli'] ?? (this.claudeReadFailed() ? {
    provider: 'claude-cli' as const, state: 'error' as const, errorCause: 'local' as const,
    failedFact: 'sign-in' as const, path: null, version: null, source: null,
  } : deriveClaudeReadiness({
    detection: this.providers.cliDetection(),
    ambient: this.ambient.view(),
    retrying: this.claudeRetrying(),
  })));
  readonly codex = computed<ProviderReadinessView>(() => this.heldViews()['openai-codex'] ?? (this.codexReadFailed() ? {
    provider: 'openai-codex' as const, state: 'error' as const, errorCause: 'local' as const,
    failedFact: 'sign-in' as const, path: null, version: null, source: null,
  } : deriveCodexReadiness(this.codexService.view(), this.codexRetrying())));
  /** Antigravity's readiness, from the host's `antigravity` provider-session row. */
  readonly antigravity = this.sessionReadiness('antigravity-cli');
  /** GitHub Copilot's readiness, from the host's `copilot` provider-session row. */
  readonly copilot = this.sessionReadiness('copilot-cli');
  /** Kimi Code's readiness, from the host's `kimi` provider-session row. */
  readonly kimi = this.sessionReadiness('kimi-cli');
  private readonly sessions: Record<ProviderSessionKind, Signal<ProviderReadinessView>> = {
    'antigravity-cli': this.antigravity,
    'copilot-cli': this.copilot,
    'kimi-cli': this.kimi,
  };
  readonly selection = computed(() => this.notConfirmed() ? { kind: 'not-confirmed' as const } :
    deriveSelection({
      isLoading: this.auth.isLoading(),
      isLoaded: this.auth.isLoaded(),
      authMethod: this.auth.persistedAuthMethod(),
      providerId: this.auth.persistedProviderId(),
      availableProviders: this.auth.availableProviders(),
    }));
  readonly chosen = computed(() => deriveChosen(this.selection(), this.claude(), this.codex(), {
    'antigravity-cli': this.antigravity(),
    'copilot-cli': this.copilot(),
    'kimi-cli': this.kimi(),
  }));
  readonly rechecking = computed(() => this.activeRechecks() > 0);
  readonly slowStarted = this._slowStarted.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      for (const timer of this.pendingTimers.values()) timer.cancel();
      this.pendingTimers.clear();
      for (const timer of [...this.sessionTimers]) timer.cancel();
    });
  }

  markSelectionNotConfirmed(): void {
    this.notConfirmed.set(true);
  }

  async retrySelection(): Promise<boolean> {
    if (!this.available || this.destroyed) return false;
    try {
      const ok = await this.auth.refreshAuthStatus();
      if (!ok) return false;
      this.notConfirmed.set(false);
      return true;
    } catch {
      // degradation-audit: reported - false keeps notConfirmed set, so
      // selection() stays 'not-confirmed' and the stage shows it;
      // connection-choice.store.ts uses the result.
      return false;
    }
  }

  refresh(kind: 'mount' | 'recheck'): Promise<void> {
    if (!this.available || this.destroyed) return Promise.resolve();
    if (kind === 'mount') {
      if (this.mountPromise) return this.mountPromise;
      const id = ++this.mountId;
      const mount = Promise.all([
        this.start('claude-cli', 'mount', id),
        this.start('openai-codex', 'mount', id),
        // The rows loaded with the app can predate host CLI detection.
        this.recheckProviderSessions('mount'),
      ]).then(() => undefined);
      this.mountPromise = mount.finally(() => { this.mountPromise = null; });
      return this.mountPromise;
    }
    return this.recheckBoth();
  }

  recheckCodex(): Promise<void> {
    if (!this.available || this.destroyed) return Promise.resolve();
    return this.start('openai-codex', 'recheck', ++this.mountId);
  }

  /** The readiness view of one provider card. */
  readiness(kind: ProviderKind): ProviderReadinessView {
    if (kind === 'claude-cli') return this.claude();
    if (kind === 'openai-codex') return this.codex();
    return this.sessions[kind]();
  }

  /**
   * Re-reads one provider and resolves true when it is signed in. The CLI
   * setup guide uses it as its sign-in watch check (every 5 s while the user
   * signs in in a terminal), so it re-reads only that provider. A `silent`
   * (background poll) re-read does not raise `rechecking()` or the session
   * cards' reading state, so the Re-check button does not flicker.
   */
  async recheckProvider(kind: ProviderKind, options?: { readonly silent?: boolean }): Promise<boolean> {
    if (!this.available || this.destroyed) return false;
    const silent = options?.silent === true;
    if (kind === 'copilot-cli') {
      try {
        // The host keeps Copilot's last verdict until an explicit check refreshes it.
        await this.providers.checkProviderConnection(kind);
      } catch {
        // degradation-audit: reported - the status read below still runs and shows the stored verdict.
      }
    }
    if (isProviderSessionKind(kind)) await this.recheckProviderSessions(silent ? 'silent' : 'recheck');
    else await this.start(kind, 'recheck', ++this.mountId, silent);
    return this.readiness(kind).state === 'ready';
  }

  private sessionReadiness(provider: ProviderSessionKind): Signal<ProviderReadinessView> {
    return computed(() => deriveProviderSessionReadiness({
      provider,
      row: this.auth.providerSessionRow(provider),
      authLoaded: this.auth.isLoaded(),
      reading: this.sessionReading(),
      readFailed: this.sessionReadFailed(),
      readSettled: this.sessionReadSettled(),
    }));
  }

  private async recheckBoth(): Promise<void> {
    if (this.selection().kind === 'unreadable' || this.selection().kind === 'not-confirmed') {
      await this.retrySelection();
    }
    await Promise.all([
      this.start('claude-cli', 'recheck', ++this.mountId),
      this.start('openai-codex', 'recheck', ++this.mountId),
      this.recheckProviderSessions('recheck'),
    ]);
  }

  /**
   * Provider-session rows come with the auth status; this reads it again.
   * `mount` shows cards without a row as checking without raising
   * `rechecking()` (a card with a known row keeps its state), `recheck`
   * (user) raises both, and `silent` (background poll) raises neither and
   * keeps the last verdict when a read fails while a row is known.
   *
   * A mount or Re-check read that returns no rows at all is followed up
   * (the host omits the rows while its first provider probe is still slow),
   * so a cold start shows "checking" rather than "could not check".
   */
  private async recheckProviderSessions(mode: 'mount' | 'recheck' | 'silent'): Promise<void> {
    const silent = mode === 'silent';
    const counted = mode === 'recheck';
    // A silent poll never supersedes a mount or Re-check in progress.
    const seq = silent ? this.sessionReadSeq : ++this.sessionReadSeq;
    // A superseded read waiting out a follow-up delay ends now instead of
    // issuing another host read.
    if (!silent) for (const timer of [...this.sessionTimers]) timer.cancel();
    if (counted) this.activeRechecks.update((count) => count + 1);
    if (mode === 'mount') {
      // Each mount is a fresh first read: an old verdict must not outlive it.
      this.sessionReadSettled.set(false);
      this.sessionReadFailed.set(false);
    }
    if (!silent) this.sessionReading.set(true);
    let ok = false;
    try {
      for (let attempt = 0; ; attempt++) {
        ok = await this.auth.refreshAuthStatus();
        if (this.destroyed || seq !== this.sessionReadSeq) return;
        const followUp = !silent && ok && !this.hasSessionRow() && attempt < MAX_FOLLOW_UPS;
        if (!followUp || !(await this.sessionDelay())) break;
        if (seq !== this.sessionReadSeq) return;
      }
    } catch {
      // degradation-audit: reported - the provider-session cards without a
      // row show "Could not check"; a card with a known row keeps its state.
      ok = false;
    } finally {
      if (!silent && seq === this.sessionReadSeq) this.sessionReading.set(false);
      if (counted) this.activeRechecks.update((count) => count - 1);
    }
    // The newest read decides; a slower older read writes nothing.
    if (this.destroyed || seq !== this.sessionReadSeq) return;
    if (silent && this.sessionReading()) return;
    // A failed silent poll keeps the last verdict while a row is known;
    // with none known it must report, or the cards stay on checking.
    if (silent && !ok && this.hasSessionRow()) return;
    this.sessionReadFailed.set(!ok);
    this.sessionReadSettled.set(true);
  }

  private hasSessionRow(): boolean {
    return (Object.keys(this.sessions) as ProviderSessionKind[])
      .some((kind) => this.auth.providerSessionRow(kind) !== null);
  }

  private sessionDelay(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const timer = {
        id: setTimeout(() => { this.sessionTimers.delete(timer); resolve(true); }, FOLLOW_UP_DELAY_MS),
        cancel: () => { clearTimeout(timer.id); this.sessionTimers.delete(timer); resolve(false); },
      };
      this.sessionTimers.add(timer);
    });
  }

  private start(provider: ProviderKind, kind: 'mount' | 'recheck', mountId: number, silent = false): Promise<void> {
    const active = this.cycles.get(provider);
    // A silent poll joins a running read instead of superseding it.
    if ((kind === 'mount' || silent) && active) return active;
    this.pendingTimers.get(provider)?.cancel();
    const view = provider === 'claude-cli' ? this.claude : this.codex;
    if (silent) {
      const shown = untracked(view);
      this.heldViews.update((held) => ({ ...held, [provider]: shown }));
    } else {
      this.release(provider);
    }
    const retrying = provider === 'claude-cli' ? this.claudeRetrying : this.codexRetrying;
    const readFailed = provider === 'claude-cli' ? this.claudeReadFailed : this.codexReadFailed;
    const epoch = (this.epochs.get(provider) ?? 0) + 1;
    this.epochs.set(provider, epoch);
    retrying.set(false);
    // A silent poll must not clear an error it may not replace.
    if (!silent) readFailed.set(false);
    const counted = kind === 'recheck' && !silent;
    if (counted) this.activeRechecks.update((count) => count + 1);
    const current = () => !this.destroyed && this.epochs.get(provider) === epoch;
    const cycle = this.run(provider, kind, mountId, epoch).then(() => {
      // A successful read, silent or not, replaces an old error.
      if (current()) readFailed.set(false);
    }, () => {
      if (!silent && current()) readFailed.set(true);
    }).finally(() => {
      if (this.epochs.get(provider) === epoch) {
        retrying.set(false);
        // Publish the poll's result, whatever it is.
        if (silent) this.release(provider);
      }
      if (counted) this.activeRechecks.update((count) => count - 1);
      if (this.cycles.get(provider) === cycle) this.cycles.delete(provider);
    });
    this.cycles.set(provider, cycle);
    return cycle;
  }

  private release(provider: ProviderKind): void {
    if (!untracked(this.heldViews)[provider]) return;
    this.heldViews.update((held) => {
      const next = { ...held };
      delete next[provider];
      return next;
    });
  }

  private async run(provider: ProviderKind, kind: 'mount' | 'recheck', mountId: number, epoch: number): Promise<void> {
    const retrying = provider === 'claude-cli' ? this.claudeRetrying : this.codexRetrying;
    for (let attempt = 0; attempt <= (kind === 'mount' ? MAX_FOLLOW_UPS : 0); attempt++) {
      if (this.destroyed || this.epochs.get(provider) !== epoch) return;
      if (attempt === 0 && provider === 'claude-cli') {
        await Promise.all([
          this.providers.redetectClis(),
          this.ambient.read(kind === 'recheck', kind),
        ]);
      } else if (provider === 'claude-cli') {
        await this.ambient.read(true, 'follow-up');
      } else {
        await this.codexService.read(kind === 'recheck' || attempt > 0,
          attempt > 0 ? 'follow-up' : kind);
      }
      if (this.destroyed || this.epochs.get(provider) !== epoch) return;
      const claudeView = this.ambient.view();
      const codexView = this.codexService.view();
      const codexBinary = codexView.result?.binary;
      const timedOut = provider === 'claude-cli'
        ? claudeView.transportTimeout ||
          (claudeView.result?.state === 'unknown' && claudeView.result.reason === 'timeout')
        : codexView.transportTimeout ||
          (codexBinary?.state === 'unknown' && codexBinary.reason === 'timeout') ||
          codexView.result?.signIn.outcome === 'timeout';
      if (kind === 'recheck' || !timedOut || attempt === MAX_FOLLOW_UPS) return;
      retrying.set(true);
      if (attempt === 0) this._slowStarted.set({ provider, mountId });
      const continued = await this.delay(provider);
      if (!continued || this.epochs.get(provider) !== epoch) return;
    }
  }

  private delay(provider: ProviderKind): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const cancel = () => { clearTimeout(id); this.pendingTimers.delete(provider); resolve(false); };
      const id = setTimeout(() => { this.pendingTimers.delete(provider); resolve(true); }, FOLLOW_UP_DELAY_MS);
      this.pendingTimers.set(provider, { id, cancel });
    });
  }
}
