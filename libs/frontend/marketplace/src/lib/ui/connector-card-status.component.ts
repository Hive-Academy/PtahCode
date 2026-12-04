import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import {
  CircleAlert,
  LoaderCircle,
  LucideAngularModule,
  X,
} from 'lucide-angular';

import type { ConnectorCardState } from './connector-card-state';
import { StatusPillComponent } from './status-pill.component';
import { PtahIconButtonDirective } from '@ptah-extension/ui';

/**
 * The `[card-status]` content of a connector: pill, the error reason, the
 * in-flight line and the action error with Dismiss. Render it only when
 * `card.hasStatus` so an empty slot collapses.
 */
@Component({
  selector: 'ptah-connector-card-status',
  standalone: true,
  imports: [PtahIconButtonDirective, LucideAngularModule, StatusPillComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex flex-col gap-2',
    'data-testid': 'connector-card-status',
  },
  template: `
    @if (card().pill; as pill) {
      <div class="flex flex-wrap items-center gap-2">
        <ptah-status-pill [status]="pill" />
      </div>
    }
    @if (card().detail; as detail) {
      <p
        class="m-0 text-xs text-base-content-muted"
        data-testid="connector-card-detail"
      >
        {{ detail }}
      </p>
    }
    @if (card().activity; as activity) {
      <p
        class="m-0 flex items-center gap-1.5 text-xs text-base-content-muted"
        role="status"
        [attr.data-activity]="activity"
        data-testid="connector-card-activity"
      >
        <lucide-angular
          [img]="SpinnerIcon"
          class="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
        Working…
      </p>
    }
    @if (card().error; as message) {
      <div
        class="flex items-start gap-1.5 rounded-lg border border-error/40 bg-error/10 px-2 py-1.5 text-xs text-base-content"
        role="alert"
        data-testid="connector-card-error"
      >
        <lucide-angular
          [img]="AlertIcon"
          class="mt-px h-3.5 w-3.5 shrink-0 text-error"
          aria-hidden="true"
        />
        <span class="min-w-0 flex-1 break-words">{{ message }}</span>
        <button
          type="button"
          ptahIconButton
          label="Dismiss error"
          size="xs"
          data-testid="connector-card-error-dismiss"
          (click)="dismissError.emit()"
        >
          <lucide-angular
            [img]="DismissIcon"
            class="h-3 w-3"
            aria-hidden="true"
          />
        </button>
      </div>
    }
  `,
})
export class ConnectorCardStatusComponent {
  protected readonly SpinnerIcon = LoaderCircle;
  protected readonly AlertIcon = CircleAlert;
  protected readonly DismissIcon = X;

  public readonly card = input.required<ConnectorCardState>();

  /** The action error was dismissed. */
  public readonly dismissError = output<void>();
}
