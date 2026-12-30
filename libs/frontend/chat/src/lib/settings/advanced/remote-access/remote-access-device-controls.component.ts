import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import {
  PtahButtonDirective,
  PtahFormSectionComponent,
  PtahInlineConfirmComponent,
} from '@ptah-extension/ui';
import { RemoteAccessRemoteHintComponent } from './remote-access-remote-hint.component';

type DeviceAction = 'remoteAccess:signOutAllDevices' | 'remoteAccess:disable';

/** Paired-device actions deliberately do not load the desktop administration store. */
@Component({
  selector: 'ptah-remote-access-device-controls',
  standalone: true,
  imports: [
    PtahButtonDirective,
    PtahFormSectionComponent,
    PtahInlineConfirmComponent,
    RemoteAccessRemoteHintComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (available()) {
      <ptah-form-section heading="Remote access" [level]="3" wide flushInGlass>
        <p class="text-base-content-muted">
          To add a new device, open Ptah on the computer.
        </p>
        <div
          class="flex flex-wrap items-center gap-[var(--ptah-gap-controls)]"
          [attr.aria-busy]="busy()"
        >
          <button
            type="button"
            ptahButton
            variant="secondary"
            [disabled]="busy()"
            (click)="open('remoteAccess:signOutAllDevices')"
            data-testid="device-sign-out"
          >
            Sign out all devices
          </button>
          <button
            type="button"
            ptahButton
            variant="secondary"
            [disabled]="busy()"
            (click)="open('remoteAccess:disable')"
            data-testid="device-turn-off"
          >
            Turn off remote access
          </button>
          @if (pending(); as action) {
            <ptah-inline-confirm
              [message]="
                action === 'remoteAccess:disable'
                  ? 'Turning off remote access signs out all paired devices.'
                  : 'Sign out all devices?'
              "
              [detail]="
                action === 'remoteAccess:disable'
                  ? 'Quitting keeps tailnet devices paired. Browsers paired through ‘This computer only’ must pair again. This device loses its connection, and remote access must be turned on again in Ptah on the computer.'
                  : 'Each device shows the pairing page and needs a new code. A pairing code that is still active stays valid. This device is signed out too.'
              "
              [confirmLabel]="
                action === 'remoteAccess:disable'
                  ? 'Turn off and sign out'
                  : 'Sign out all devices'
              "
              tone="danger"
              buttonSize="sm"
              [busy]="busy()"
              confirmTestId="device-action-confirm"
              cancelTestId="device-action-cancel"
              (confirm)="confirm()"
              (cancelled)="cancel()"
            />
          }
        </div>
        @if (busy()) {
          <p role="status">Working...</p>
        }
        @if (failed()) {
          <p role="alert">
            The host could not complete the request. Try again.
          </p>
        }
      </ptah-form-section>
    } @else {
      <ptah-remote-access-remote-hint />
    }
  `,
})
export class RemoteAccessDeviceControlsComponent {
  private readonly vscode = inject(VSCodeService);
  private readonly rpc = inject(ClaudeRpcService);
  protected readonly available = computed(
    () =>
      this.vscode.isAvailableRemotely('remoteAccess:disable') &&
      this.vscode.isAvailableRemotely('remoteAccess:signOutAllDevices'),
  );
  protected readonly pending = signal<DeviceAction | null>(null);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);

  protected open(action: DeviceAction): void {
    if (this.busy() || !this.available()) return;
    this.failed.set(false);
    this.pending.set(action);
  }

  protected cancel(): void {
    if (!this.busy()) this.pending.set(null);
  }

  protected async confirm(): Promise<void> {
    const action = this.pending();
    if (!action || this.busy() || !this.available()) return;
    this.busy.set(true);
    try {
      const result = await this.rpc.call(action, {});
      // A successful action closes the socket before its reply. These locally generated
      // transport failures must not flash an error while the bridge leaves the page.
      const transportFailure =
        result.error === 'Remote connection lost' ||
        result.error === `RPC timeout: ${action}` ||
        result.error === `RPC aborted: ${action}`;
      if (
        (result.success === false && !transportFailure) ||
        result.data?.ok === false
      ) {
        this.failed.set(true);
        this.busy.set(false);
        this.pending.set(null);
      }
    } catch {
      // A missing transport reply is expected; the bridge owns the disconnected page.
    }
  }
}
