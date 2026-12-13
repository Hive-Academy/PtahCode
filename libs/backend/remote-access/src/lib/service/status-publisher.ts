import {
  MESSAGE_TYPES,
  type RemoteAccessStatusView,
} from '@ptah-extension/shared';
import type { Clock, DesktopNotifier } from '../ports';
import { STATUS_PUSH } from '../remote-access.constants';

export class StatusPublisher {
  private timer?: NodeJS.Timeout;
  private last = -Infinity;
  private disposed = false;
  constructor(
    private readonly clock: Clock,
    private readonly desktop: DesktopNotifier,
    private readonly read: () => RemoteAccessStatusView,
  ) {}
  change(immediate = false) {
    if (this.disposed) return;
    const remaining = this.last + STATUS_PUSH.maxWaitMs - this.clock.now();
    if (immediate || remaining <= 0 || remaining > STATUS_PUSH.maxWaitMs)
      this.flush();
    else this.timer ??= this.clock.setTimeout(() => this.flush(), remaining);
  }
  private flush() {
    if (this.timer) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    if (this.disposed) return;
    this.last = this.clock.now();
    this.desktop.notify(
      MESSAGE_TYPES.REMOTE_ACCESS_STATUS_CHANGED,
      this.read(),
    );
  }
  dispose() {
    this.disposed = true;
    if (this.timer) this.clock.clearTimeout(this.timer);
  }
}
