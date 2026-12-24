import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';
import type { GithubOperationSnapshot } from '@ptah-extension/shared';
import { NativeModalComponent, PtahButtonDirective } from '@ptah-extension/ui';
import type { LeaveChoice } from './leave-operation.guard';
import { isWorking } from './project-step.store';

interface DialogButton {
  readonly label: string;
  readonly choice: LeaveChoice;
  readonly primary?: boolean;
}
const STAY: DialogButton = { label: 'Stay', choice: 'stay' };
const KEEP: DialogButton = {
  label: 'Keep running',
  choice: 'keep',
  primary: true,
};

@Component({
  selector: 'ptah-leave-operation-dialog',
  standalone: true,
  imports: [NativeModalComponent, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ptah-native-modal
      size="sm"
      [isOpen]="operation() !== null"
      [ariaLabel]="view().title || 'Leave setup'"
      (closed)="chosen.emit('stay')"
    >
      <div class="grid gap-3 [overflow-wrap:anywhere]">
        <h2 class="text-sm font-semibold leading-5">{{ view().title }}</h2>
        <p
          class="text-sm leading-5"
          [attr.role]="view().alert ? 'alert' : 'status'"
        >
          {{ view().text }}
        </p>
        <div class="flex flex-wrap justify-end gap-2">
          @for (button of view().buttons; track button.choice) {
            <button
              #choice
              type="button"
              ptahButton
              shape="pill"
              [variant]="button.primary ? 'primary' : 'ghost'"
              (click)="chosen.emit(button.choice)"
            >
              {{ button.label }}
            </button>
          }
        </div>
      </div>
    </ptah-native-modal>
  `,
})
export class LeaveOperationDialogComponent {
  /** Null closes the dialog. */
  public readonly operation = input.required<GithubOperationSnapshot | null>();
  public readonly chosen = output<LeaveChoice>();
  /** Stay, or the button that stays on the page, is always the first one. */
  private readonly first = viewChild<ElementRef<HTMLButtonElement>>('choice');

  public constructor() {
    afterRenderEffect(() => {
      this.view();
      const button = this.first()?.nativeElement;
      const active = button?.ownerDocument.activeElement;
      // A button of the previous state can leave with the focus.
      if (button && !button.parentElement?.contains(active ?? null))
        button.focus();
    });
  }

  protected readonly view = computed<{
    readonly title: string;
    readonly text: string;
    readonly alert?: boolean;
    readonly buttons: readonly DialogButton[];
  }>(() => {
    const operation = this.operation();
    if (!operation) return { title: '', text: '', buttons: [] };
    const { name } = operation.repository;
    const noun = operation.kind === 'create' ? 'create' : 'clone';
    if (operation.state === 'cancelling')
      return {
        title: 'Stopping...',
        text: `Ptah is stopping the ${noun} of ${name}.`,
        buttons: [STAY],
      };
    if (operation.state === 'stop-failed')
      return {
        title: 'Ptah could not stop it',
        text: 'Work may still be running.',
        alert: true,
        buttons: [STAY, { label: 'Try to stop again', choice: 'cancel' }, KEEP],
      };
    if (isWorking(operation))
      return {
        title: `${noun === 'create' ? 'Creating' : 'Cloning'} ${name} is still running`,
        text: 'Keep it running and it will finish without opening the folder.',
        buttons: [STAY, { label: `Cancel ${noun}`, choice: 'cancel' }, KEEP],
      };
    return {
      title: 'Stopped',
      text: this.result(operation),
      buttons: [
        { label: 'See options', choice: 'stay' },
        { label: 'Leave', choice: 'leave', primary: true },
      ],
    };
  });

  private result(operation: GithubOperationSnapshot): string {
    const { owner, name } = operation.repository;
    const facts = [
      ...(operation.remote
        ? [`${owner}/${name} is on GitHub, not on this computer.`]
        : operation.state === 'unconfirmed'
          ? [`${owner}/${name} may exist on GitHub.`]
          : []),
      ...(operation.retainedPath
        ? [`Some files are still in ${operation.retainedPath}.`]
        : []),
    ];
    return facts.join(' ') || 'Nothing was written.';
  }
}
