import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import type { GithubOperationSnapshot } from '@ptah-extension/shared';
import {
  OperationPanelComponent,
  type OperationAction,
} from './operation-panel.component';

export interface DeferredOperationAction {
  readonly action: OperationAction;
  readonly operation: GithubOperationSnapshot;
}

/** Clones and creations that no open form follows, for Project and Home. */
@Component({
  selector: 'ptah-deferred-operations',
  standalone: true,
  imports: [OperationPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'grid min-w-0 gap-2 empty:hidden' },
  template: `
    @for (operation of operations(); track operation.operationId) {
      <ptah-operation-panel
        [operation]="operation"
        [deferred]="true"
        [openFailed]="failedId() === operation.operationId"
        (action)="chosen.emit({ action: $event, operation })"
      />
    }
  `,
})
export class DeferredOperationsComponent {
  public readonly operations =
    input.required<readonly GithubOperationSnapshot[]>();
  /** The operation whose folder did not open. */
  public readonly failedId = input<string | null>(null);
  public readonly chosen = output<DeferredOperationAction>();
}
