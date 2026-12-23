import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type {
  GithubFailure,
  GithubOwnerChoice,
  GithubStartOperationParams,
} from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';
import {
  ChevronDown,
  ChevronRight,
  Globe,
  Lock,
  LucideAngularModule,
  RefreshCw,
} from 'lucide-angular';
import { DestinationFieldComponent } from './destination-field.component';

type CreateParams = Extract<GithubStartOperationParams, { kind: 'create' }>;
export type CreateRepositoryDraft = Pick<
  CreateParams,
  'ownerChoiceId' | 'name' | 'description' | 'visibility'
>;
export type CreateRepositoryFieldErrors = Partial<
  Record<
    'owner' | 'name' | 'visibility' | 'description' | 'destination',
    string
  >
>;

let nextCreateId = 0;

@Component({
  selector: 'ptah-create-panel',
  standalone: true,
  imports: [
    PtahButtonDirective,
    DestinationFieldComponent,
    LucideAngularModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="grid min-w-0 gap-3" novalidate (submit)="submit($event)">
      <label class="grid gap-1 text-xs leading-4" [for]="id + '-name'"
        >Name
        <input
          [id]="id + '-name'"
          type="text"
          class="input input-bordered w-full min-w-0 text-sm leading-5 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          autocomplete="off"
          spellcheck="false"
          [value]="draft().name"
          [readOnly]="busy()"
          [attr.aria-disabled]="busy() ? 'true' : null"
          (input)="changeText('name', $event)"
          [attr.aria-invalid]="errors().name ? 'true' : null"
          [attr.aria-describedby]="errors().name ? id + '-name-error' : null"
        />
      </label>
      @if (errors().name) {
        <p
          [id]="id + '-name-error'"
          role="alert"
          class="text-xs leading-4 text-error"
        >
          {{ errors().name }}
        </p>
      }
      <fieldset (keydown)="moveVisibility($event)">
        <legend class="mb-2 text-xs leading-4">Visibility</legend>
        <div class="grid gap-2 min-[561px]:grid-cols-2">
          @for (visibility of visibilities; track visibility) {
            <label
              class="flex items-center gap-2 rounded-lg border p-3"
              data-glass-surface="tile"
              [style.background-color]="
                draft().visibility === visibility ? 'var(--glass-sel)' : null
              "
              [class.border-primary]="draft().visibility === visibility"
              [class.border-base-300]="draft().visibility !== visibility"
            >
              <input
                type="radio"
                class="radio radio-primary aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                [id]="id + '-' + visibility"
                [name]="id + '-visibility'"
                [value]="visibility"
                [checked]="draft().visibility === visibility"
                [attr.aria-disabled]="busy() ? 'true' : null"
                (click)="blockWhileBusy($event)"
                (change)="changeVisibility(visibility)"
                [attr.aria-invalid]="
                  errors().visibility && visibility === 'public' ? 'true' : null
                "
                [attr.aria-describedby]="
                  errors().visibility && visibility === 'public'
                    ? id + '-visibility-error'
                    : null
                "
              />
              <lucide-angular
                [img]="visibility === 'private' ? lock : globe"
                class="size-4 shrink-0"
                aria-hidden="true"
              />
              <span class="text-sm leading-5"
                ><b>{{ visibility === 'private' ? 'Private' : 'Public' }}</b>
                {{
                  visibility === 'private'
                    ? 'Only you and people you invite'
                    : 'Anyone on the internet'
                }}</span
              >
            </label>
          }
        </div>
      </fieldset>
      @if (errors().visibility) {
        <p
          [id]="id + '-visibility-error'"
          role="alert"
          class="text-xs leading-4 text-error"
        >
          {{ errors().visibility }}
        </p>
      }
      <div>
        <button
          type="button"
          ptahButton
          variant="link"
          size="xs"
          [attr.aria-expanded]="optionsOpen()"
          [attr.aria-controls]="id + '-options'"
          [attr.aria-label]="
            'More options for ' + (draft().name || 'the new repository')
          "
          (click)="optionsOpen.set(!optionsOpen())"
        >
          <lucide-angular
            [img]="optionsOpen() ? down : right"
            class="size-3.5"
            aria-hidden="true"
          />More options
        </button>
      </div>
      <!-- A constant 'grid' class wins over 'hidden' and always shows the options. -->
      <div
        [id]="id + '-options'"
        [hidden]="!optionsOpen()"
        class="gap-3"
        [class.grid]="optionsOpen()"
      >
        @if (organizationsFailed()) {
          <div
            class="flex flex-wrap items-center gap-2 text-sm leading-5"
            data-glass-surface="content"
          >
            <p class="flex-1">
              Organizations did not load. Your account still works.
            </p>
            <button
              type="button"
              ptahButton
              variant="outline"
              size="xs"
              aria-label="Load organizations again"
              [busy]="busy()"
              (click)="retryOwners.emit()"
            >
              <lucide-angular
                [img]="refresh"
                class="size-3.5"
                aria-hidden="true"
              />Retry
            </button>
          </div>
        }
        <label [for]="id + '-owner'" class="grid gap-1 text-xs leading-4"
          >Owner
          <select
            [id]="id + '-owner'"
            class="select select-bordered w-full min-w-0 text-sm leading-5 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            [attr.aria-disabled]="busy() ? 'true' : null"
            (mousedown)="blockWhileBusy($event)"
            (keydown)="blockWhileBusy($event)"
            (change)="changeOwner($event)"
            [attr.aria-invalid]="errors().owner ? 'true' : null"
            [attr.aria-describedby]="
              errors().owner ? id + '-owner-error' : null
            "
          >
            @if (!owner()) {
              <!-- Without this row the browser shows the first owner, which the draft does not have. -->
              <option value="" disabled [selected]="true">
                Choose an owner
              </option>
            }
            @for (choice of owners(); track choice.ownerChoiceId) {
              <option
                [value]="choice.ownerChoiceId"
                [selected]="choice.ownerChoiceId === draft().ownerChoiceId"
              >
                {{ choice.login }}
              </option>
            }
          </select>
        </label>
        @if (errors().owner) {
          <p
            [id]="id + '-owner-error'"
            role="alert"
            class="text-xs leading-4 text-error"
          >
            {{ errors().owner }}
          </p>
        }
        <label [for]="id + '-description'" class="grid gap-1 text-xs leading-4"
          >Description (optional)
          <input
            [id]="id + '-description'"
            type="text"
            class="input input-bordered w-full min-w-0 text-sm leading-5 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            [value]="draft().description ?? ''"
            [readOnly]="busy()"
            [attr.aria-disabled]="busy() ? 'true' : null"
            (input)="changeText('description', $event)"
            [attr.aria-invalid]="errors().description ? 'true' : null"
            [attr.aria-describedby]="
              errors().description ? id + '-description-error' : null
            "
          />
        </label>
        @if (errors().description) {
          <p
            [id]="id + '-description-error'"
            role="alert"
            class="text-xs leading-4 text-error"
          >
            {{ errors().description }}
          </p>
        }
      </div>
      <ptah-destination-field
        [childPath]="reviewPath()"
        [itemName]="targetChanged()?.repository?.name || draft().name"
        [error]="errors().destination ?? null"
        [disabled]="busy()"
        (chooseFolder)="chooseFolder.emit()"
      />
      @if (targetChanged(); as target) {
        <p role="alert" class="text-sm leading-5 [overflow-wrap:anywhere]">
          The target changed to
          <span class="font-mono">{{ reviewRepository() }}</span
          ><span [hidden]="!target.childPath">
            in
            <span class="font-mono" [title]="target.childPath ?? ''">{{
              target.childPath
            }}</span></span
          >. Review it, then press Create again.
        </p>
      }
      @if (reviewRepository() && reviewPath()) {
        <p class="text-sm leading-5 [overflow-wrap:anywhere]">
          Creates <b>{{ draft().visibility }}</b>
          <span class="font-mono">{{ reviewRepository() }}</span> on GitHub,
          then clones it.
        </p>
      }
      @if (refusal()) {
        <p role="alert" class="text-sm leading-5 text-error">
          {{ refusal() }}
        </p>
      }
      <div>
        <button type="submit" ptahButton variant="primary" [busy]="busy()">
          Create {{ draft().visibility }} repository
        </button>
      </div>
    </form>
  `,
})
export class CreatePanelComponent {
  public readonly draft = input<CreateRepositoryDraft>({
    ownerChoiceId: '',
    name: '',
    description: '',
    visibility: 'private',
  });
  public readonly owners = input<readonly GithubOwnerChoice[]>([]);
  public readonly organizationsFailed = input(false);
  public readonly childPath = input<string | null>(null);
  public readonly errors = input<CreateRepositoryFieldErrors>({});
  public readonly targetChanged = input<GithubFailure | null>(null);
  public readonly busy = input(false);
  /** Why the host refused the last request, when no field owns the reason. */
  public readonly refusal = input<string | null>(null);
  public readonly draftChange = output<CreateRepositoryDraft>();
  public readonly chooseFolder = output<void>();
  public readonly retryOwners = output<void>();
  public readonly submitted = output<void>();
  protected readonly optionsOpen = signal(false);
  protected readonly lock = Lock;
  protected readonly globe = Globe;
  protected readonly refresh = RefreshCw;
  protected readonly down = ChevronDown;
  protected readonly right = ChevronRight;
  protected readonly id = `project-create-${nextCreateId++}`;
  protected readonly visibilities = ['private', 'public'] as const;
  /** The owner of the draft. The select and the review line both use it. */
  protected readonly owner = computed(() =>
    this.owners().find(
      (owner) => owner.ownerChoiceId === this.draft().ownerChoiceId,
    ),
  );
  protected readonly reviewPath = computed(
    () => this.targetChanged()?.childPath ?? this.childPath(),
  );
  protected readonly reviewRepository = computed(() => {
    const target = this.targetChanged()?.repository;
    if (target) return `${target.owner}/${target.name}`;
    const owner = this.owner();
    return owner && this.draft().name
      ? `${owner.login}/${this.draft().name}`
      : null;
  });
  private readonly destination = viewChild.required(DestinationFieldComponent);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly changeDetector = inject(ChangeDetectorRef);

  protected changeText(field: 'name' | 'description', event: Event): void {
    if (event.target instanceof HTMLInputElement && !this.busy())
      this.draftChange.emit({ ...this.draft(), [field]: event.target.value });
  }

  protected changeOwner(event: Event): void {
    if (!(event.target instanceof HTMLSelectElement)) return;
    const ownerChoiceId = event.target.value;
    // The draft decides what the select shows, also when the parent refuses the change.
    event.target.value = this.owner()?.ownerChoiceId ?? '';
    if (!this.busy()) this.draftChange.emit({ ...this.draft(), ownerChoiceId });
  }

  /**
   * Radios and selects have no read-only state. A cancelled event keeps the
   * value and the focus; Tab and Escape still work.
   */
  protected blockWhileBusy(event: Event): void {
    if (!this.busy()) return;
    if (
      event instanceof KeyboardEvent &&
      (event.key === 'Tab' || event.key === 'Escape')
    )
      return;
    event.preventDefault();
  }

  protected changeVisibility(
    visibility: CreateRepositoryDraft['visibility'],
  ): void {
    this.draftChange.emit({ ...this.draft(), visibility });
  }

  protected moveVisibility(event: KeyboardEvent): void {
    if (
      !(event.target instanceof HTMLInputElement) ||
      !['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(event.key)
    )
      return;
    event.preventDefault();
    if (this.busy()) return;
    const visibility = event.target.value === 'private' ? 'public' : 'private';
    const next = this.host.nativeElement.querySelector<HTMLInputElement>(
      `input[value="${visibility}"]`,
    );
    next?.focus();
    next?.click();
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (!this.busy()) this.submitted.emit();
  }

  public focusFirstError(): void {
    const first = this.host.nativeElement.querySelector<HTMLElement>(
      '[aria-invalid="true"]',
    );
    this.focusInOptions(first);
  }

  public focusOwner(): void {
    this.focusInOptions(
      this.host.nativeElement.querySelector<HTMLSelectElement>('select'),
    );
  }

  public focusDestination(): void {
    this.destination().focus();
  }

  public focusSubmit(): void {
    this.host.nativeElement
      .querySelector<HTMLButtonElement>('button[type="submit"]')
      ?.focus();
  }

  private focusInOptions(element: HTMLElement | null): void {
    if (element?.closest('[hidden]')) {
      this.optionsOpen.set(true);
      this.changeDetector.detectChanges();
    }
    element?.focus();
  }
}
