import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { MESSAGE_TYPES, type CodexHomeSnapshot, type NativeApiKeyStatus, type CodexLoginMode, type CodexLoginState } from '@ptah-extension/shared';
import { AuthStateService } from './auth-state.service';
import { ClaudeRpcService } from './claude-rpc.service';
import { acceptsCodexLogin, isFinalCodexLogin, parseCodexLoginState } from './codex-login';
import type { MessageHandler } from './message-router.types';
import { VSCodeService } from './vscode.service';

const NOTHING_SEEN_MS = 20_000;
const RPC_TIMEOUT_MS = 15_000;

type SwitchConsent = { expectedRevision: number; confirmation: 'B' };
interface SwitchRequest {
  readonly home: CodexHomeSnapshot;
  readonly mode: CodexLoginMode;
  readonly restart: boolean;
  readonly key: NativeApiKeyStatus | undefined;
}

@Injectable({ providedIn: 'root' })
export class CodexSignInService implements MessageHandler {
  readonly handledMessageTypes = [MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS] as const;
  private readonly rpc = inject(ClaudeRpcService);
  private readonly vscode = inject(VSCodeService);
  private readonly authState = inject(AuthStateService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly stateValue = signal<CodexLoginState | null>(null);
  readonly state = this.stateValue.asReadonly();
  private readonly nothingSeenValue = signal(false);
  readonly nothingSeen = this.nothingSeenValue.asReadonly();
  private readonly refreshFailedValue = signal(false);
  readonly refreshFailed = this.refreshFailedValue.asReadonly();
  private readonly refreshingValue = signal(false);
  readonly refreshing = this.refreshingValue.asReadonly();
  private readonly confirmationValue = signal<'idle' | 'checking' | 'confirmed' | 'failed'>('idle');
  readonly confirmation = this.confirmationValue.asReadonly();
  readonly home = this.authState.codexHome;
  readonly key = this.authState.codexKey;
  private readonly pending = signal<SwitchRequest | null>(null);
  readonly pendingSwitch = this.pending.asReadonly();
  private readonly refusal = signal<'busy' | 'confirmation-required' | 'unavailable' | null>(null);
  readonly signInIssue = this.refusal.asReadonly();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private launching = false;
  private replacing: CodexLoginState | null = null;
  private previousAttemptId: string | null = null;
  private disposed = false;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.disposed = true;
      this.generation++;
      this.clearTimer();
    });
  }

  handleMessage(message: { type: string; payload?: unknown }): void {
    if (!this.vscode.isElectron || this.disposed || message.type !== MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS) return;
    const state = parseCodexLoginState(message.payload);
    if (!state) return;
    if (this.replacing && state.attemptId !== this.replacing.attemptId) this.resetAttempt();
    this.accept(state);
  }

  start(mode: CodexLoginMode = 'browser'): Promise<void> {
    return this.launch(mode, false);
  }

  restart(mode: CodexLoginMode = 'browser'): Promise<void> {
    return this.launch(mode, true);
  }

  async confirmSwitch(request: SwitchRequest, command: SwitchConsent | null): Promise<void> {
    if (this.pending() !== request) return;
    this.pending.set(null);
    if (!command || command.expectedRevision !== request.home.revision ||
        request.home.homeAccount !== this.home()?.homeAccount) {
      this.refusal.set('confirmation-required');
      // degradation-audit: reported - Invalid switch consent still shows confirmation-required if the refresh fails.
      await this.authState.refreshAuthStatus().catch(() => false);
      return;
    }
    await this.launch(request.mode, request.restart, command);
  }

  dismissSwitch(): void {
    this.pending.set(null);
  }

  async recheckHome(): Promise<void> {
    const generation = ++this.generation;
    // degradation-audit: reported - A failed home recheck sets the unavailable refusal for the current attempt.
    const ok = await this.authState.refreshAuthStatus().catch(() => false);
    if (this.disposed || generation !== this.generation) return;
    const home = ok && this.home();
    this.refusal.set(!home || !home.installed ? 'unavailable' : home.busy ? 'busy' : null);
  }

  private async launch(mode: CodexLoginMode, restart: boolean, confirmed?: SwitchConsent): Promise<void> {
    if (!this.vscode.isElectron || this.disposed || this.pending() || this.launching) return;
    const generation = ++this.generation;
    let home = this.home();
    if (!home || this.refusal()) {
      // degradation-audit: reported - A failed preflight refresh blocks sign-in with the unavailable refusal.
      const ok = await this.authState.refreshAuthStatus().catch(() => false);
      if (generation !== this.generation || this.disposed) return;
      home = ok ? this.home() : undefined;
    }
    if (!home?.installed || home.reason === 'stale' || !Number.isSafeInteger(home.revision) || home.revision < 0 || home.busy) {
      this.refusal.set(home?.busy ? 'busy' : 'unavailable');
      return;
    }
    this.refusal.set(null);
    const switching = home.homeAccount === 'apiKey' || home.homeAccount === 'unknown';
    if (confirmed && (confirmed.expectedRevision !== home.revision || !switching)) {
      this.refusal.set('confirmation-required');
      // degradation-audit: reported - A changed account or revision still requires confirmation if the refresh fails.
      await this.authState.refreshAuthStatus().catch(() => false);
      return;
    }
    if (switching && !confirmed) {
      this.pending.set({ mode, restart, home, key: this.key() });
      return;
    }
    this.refreshFailedValue.set(false);
    this.refreshingValue.set(false);
    this.confirmationValue.set('idle');
    this.launching = true;
    const previous = this.stateValue();
    // A refused restart leaves the current device code, timer and progress intact.
    this.replacing = restart || isFinalCodexLogin(previous) ? previous : null;
    try {
      const params = { mode, restart, expectedRevision: home.revision,
        ...(confirmed ? { confirmation: confirmed.confirmation } : {}) };
      const result = await this.rpc.call('auth:codexLogin', params, { timeout: RPC_TIMEOUT_MS });
      if (generation !== this.generation || this.disposed) return;
      const reason = result.isSuccess() ? result.data?.reason : undefined;
      if (reason === 'busy' || reason === 'confirmation-required') {
        this.replacing = null;
        this.refusal.set(reason);
        // degradation-audit: reported - The host refusal stays visible even if refreshing the home fails.
        await this.authState.refreshAuthStatus().catch(() => false);
        return;
      }
      if (this.replacing) this.resetAttempt();
      if (!result.isSuccess()) {
        this.localFailure(mode);
        return;
      }
      const response: unknown = result.data;
      if (isRecord(response)) {
        const state = parseCodexLoginState(response['state']);
        if (state) {
          this.accept(state);
          return;
        }
        if (response['state'] === undefined && response['success'] === false) {
          this.localFailure(mode);
        }
      } else {
        this.localFailure(mode);
      }
    } catch {
      if (generation === this.generation && !this.disposed) {
        if (this.replacing) this.resetAttempt();
        this.localFailure(mode);
      }
    } finally {
      this.launching = false;
      this.replacing = null;
    }
  }

  private resetAttempt(): void {
    this.previousAttemptId = this.replacing?.attemptId ?? null;
    this.replacing = null;
    this.stateValue.set(null);
    this.nothingSeenValue.set(false);
    this.clearTimer();
  }

  async cancel(): Promise<void> {
    if (!this.vscode.isElectron || this.disposed) return;
    this.dismissSwitch();
    try {
      await this.rpc.call('auth:codexLoginCancel', {}, { timeout: RPC_TIMEOUT_MS });
    } catch {
      // A status push, if any, remains authoritative.
    }
  }

  private localFailure(mode: CodexLoginMode): void {
    const current = this.stateValue();
    if (isFinalCodexLogin(current)) return;
    this.accept({ attemptId: current?.attemptId ?? `local-${this.generation}`, mode, status: 'failed' });
  }

  private accept(next: CodexLoginState): void {
    if (!this.stateValue() && next.attemptId === this.previousAttemptId) return;
    if (!acceptsCodexLogin(this.stateValue(), next)) return;
    if (isFinalCodexLogin(next)) {
      this.pending.set(null);
      this.refusal.set(null);
    }
    this.previousAttemptId = null;
    const previous = this.stateValue();
    this.stateValue.set(next);
    if (next.status !== 'succeeded') {
      this.refreshFailedValue.set(false);
      this.refreshingValue.set(false);
      this.confirmationValue.set('idle');
    }
    this.nothingSeenValue.set(false);
    this.clearTimer();
    if ((next.status === 'starting' || next.status === 'running') && !next.verificationUrl && !next.userCode) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.nothingSeenValue.set(true);
      }, NOTHING_SEEN_MS);
    }
    if (next.status === 'succeeded' && previous?.status !== 'succeeded') {
      void this.checkAuthStatus();
    }
  }

  async checkAuthStatus(): Promise<void> {
    if (this.disposed || this.stateValue()?.status !== 'succeeded' || this.refreshingValue()) return;
    const generation = this.generation;
    this.refreshingValue.set(true);
    this.refreshFailedValue.set(false);
    this.confirmationValue.set('checking');
    let confirmed: boolean;
    try {
      confirmed = await this.authState.refreshAuthStatus();
    } catch {
      confirmed = false;
    }
    if (this.disposed || generation !== this.generation) return;
    this.refreshingValue.set(false);
    this.refreshFailedValue.set(!confirmed);
    this.confirmationValue.set(confirmed ? 'confirmed' : 'failed');
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
