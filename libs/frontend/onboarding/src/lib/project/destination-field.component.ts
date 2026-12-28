import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { PtahButtonDirective, PtahTooltipDirective } from '@ptah-extension/ui';
import { Folder, Pencil, LucideAngularModule } from 'lucide-angular';

let nextDestinationId = 0;

@Component({
  selector: 'ptah-destination-field',
  standalone: true,
  imports: [PtahButtonDirective, PtahTooltipDirective, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="grid min-w-0 gap-2">
      <div
        class="flex min-w-0 items-center gap-2 p-3 text-xs leading-4"
        data-glass-surface="content"
      >
        <lucide-angular
          [img]="folder"
          class="size-4 shrink-0"
          aria-hidden="true"
        />
        <span class="min-w-0 flex-1"
          >Save in
          <span
            class="font-mono [overflow-wrap:anywhere]"
            [title]="childPath() ?? ''"
            >{{ childPath() }}</span
          ></span
        >
        <button
          type="button"
          ptahButton
          variant="ghost"
          size="xs"
          [id]="id"
          [busy]="disabled()"
          [attr.aria-invalid]="error() ? 'true' : null"
          [attr.aria-describedby]="error() ? id + '-error' : null"
          [attr.aria-label]="buttonLabel()"
          [ptahTooltip]="
            childPath() ? 'Change the folder to save in' : 'Choose folder'
          "
          (click)="chooseFolder.emit()"
        >
          @if (childPath()) {
            <lucide-angular
              [img]="pencil"
              class="size-3.5"
              aria-hidden="true"
            />
          } @else {
            Choose folder
          }
        </button>
      </div>
      @if (error()) {
        <p
          [id]="id + '-error'"
          role="alert"
          class="text-xs leading-4 text-error"
        >
          {{ error() }}
        </p>
      }
    </div>
  `,
})
export class DestinationFieldComponent {
  public readonly childPath = input<string | null>(null);
  public readonly error = input<string | null>(null);
  /** Refuses a new pick but keeps the button focusable. */
  public readonly disabled = input(false);
  /** Repository name, so the button name is not the same in two panels. */
  public readonly itemName = input<string | null>(null);
  public readonly chooseFolder = output<void>();
  protected readonly buttonLabel = computed(() => {
    const action = this.childPath() ? 'Change folder' : 'Choose folder';
    const item = this.itemName();
    return item ? `${action} for ${item}` : action;
  });
  protected readonly id = `project-destination-${nextDestinationId++}`;
  protected readonly folder = Folder;
  protected readonly pencil = Pencil;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  public focus(): void {
    this.host.nativeElement.querySelector<HTMLButtonElement>('button')?.focus();
  }
}
