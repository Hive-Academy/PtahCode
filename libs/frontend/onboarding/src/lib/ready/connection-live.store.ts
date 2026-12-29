import { Injectable, computed, inject } from '@angular/core';
import { CliInstallStateStore } from '@ptah-extension/chat/settings-embed';
import { CliSetupService, CodexSignInService } from '@ptah-extension/core';
import { connectionOption } from './connection-options';
import { ProviderReadinessStore } from './provider-readiness.store';
import type { ConnectionLiveState } from './setup-strip.component';

/** Name and live state of the main connection, for the strip on each step. */
@Injectable({ providedIn: 'root' })
export class ConnectionLiveStore {
  private readonly readiness = inject(ProviderReadinessStore);
  private readonly setup = inject(CliSetupService);
  private readonly stops = inject(CliInstallStateStore);
  private readonly signIn = inject(CodexSignInService);

  /** The name on the option's row, so the strip and the bar name it alike. */
  public readonly name = computed(() => {
    const { provider, name } = this.readiness.chosen();
    return provider ? connectionOption(provider).name : name;
  });
  public readonly state = computed<ConnectionLiveState>(() => {
    const { provider, readiness, selection } = this.readiness.chosen();
    if (!provider || !readiness) {
      if (selection.kind === 'loading') return 'Checking';
      if (selection.kind === 'other') return 'Set in Providers';
      return 'Could not read';
    }
    const run = this.setup.installState(provider)();
    if (run?.status === 'running') {
      const stop = this.stops.stateOf(run.runId);
      if (stop === 'unconfirmed') return 'Check install';
      return stop === 'stopping' ? 'Stopping' : 'Installing';
    }
    const installedState =
      readiness.state === 'ready' ||
      readiness.state === 'signed-out' ||
      readiness.state === 'unverified';
    if (
      run?.errorCode === 'kill-failed' &&
      !installedState &&
      !this.stops.isKillFailedChecked(run.runId)
    ) {
      return 'Check install';
    }
    if (
      this.setup.signInWatch(provider)() === 'watching' ||
      (provider === 'openai-codex' &&
        ['starting', 'running', 'awaiting-user'].includes(
          this.signIn.state()?.status ?? '',
        ))
    )
      return 'Signing in';
    switch (readiness.state) {
      case 'ready':
        return 'Ready';
      case 'missing':
        return 'Needs install';
      case 'signed-out':
        return 'Needs sign-in';
      case 'error':
        return 'Could not check';
      case 'stale':
      case 'unverified':
        return 'Not verified';
      default:
        return 'Checking';
    }
  });
}
