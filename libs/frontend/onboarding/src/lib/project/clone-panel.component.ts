import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import type {
  GithubFailure,
  GithubRepositoryRef,
  GithubRepositorySummary,
} from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { Globe, Lock, LucideAngularModule, RefreshCw } from 'lucide-angular';
import { DestinationFieldComponent } from './destination-field.component';

let nextCloneId = 0;

/** GitHub does not distinguish the case of owner and repository names. */
function sameRepository(a: GithubRepositoryRef, b: GithubRepositoryRef) {
  return (
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.name.toLowerCase() === b.name.toLowerCase()
  );
}

@Component({
  selector: 'ptah-clone-panel',
  standalone: true,
  imports: [
    PtahButtonDirective,
    DestinationFieldComponent,
    LucideAngularModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form
      class="grid min-w-0 gap-3"
      novalidate
      (submit)="submit($event)"
      (keydown)="moveRepository($event)"
    >
      <label [for]="id + '-search'" class="sr-only"
        >Search your repositories, or paste owner/name or a URL</label
      >
      <input
        [id]="id + '-search'"
        type="text"
        class="input input-bordered w-full min-w-0 text-sm leading-5 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
        placeholder="Search, or paste owner/name or a URL"
        autocomplete="off"
        spellcheck="false"
        [value]="search()"
        [readOnly]="busy()"
        [attr.aria-disabled]="busy() ? 'true' : null"
        (input)="changeSearch($event)"
        [attr.aria-invalid]="searchError() ? 'true' : null"
        [attr.aria-describedby]="searchError() ? id + '-error' : null"
      />
      @if (searchError()) {
        <p
          [id]="id + '-error'"
          role="alert"
          class="text-xs leading-4 text-error"
        >
          {{ searchError() }}
        </p>
      }
      @if (pastedChoice(); as repository) {
        <fieldset>
          <legend class="sr-only">From what you typed</legend>
          <label
            class="flex min-w-0 items-center gap-2 rounded-lg border p-3 text-sm leading-5"
            data-glass-surface="tile"
            [style.background-color]="
              isSelected(repository) ? 'var(--glass-sel)' : null
            "
            [class.border-primary]="isSelected(repository)"
            [class.border-base-300]="!isSelected(repository)"
          >
            <input
              type="radio"
              class="radio radio-primary aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
              [name]="id + '-repository'"
              [checked]="isSelected(repository)"
              [attr.aria-disabled]="busy() ? 'true' : null"
              (click)="blockWhileBusy($event)"
              (change)="repositoryChange.emit(repository)"
            />
            <span class="[overflow-wrap:anywhere]"
              >Use {{ repository.owner }}/{{ repository.name }}</span
            >
          </label>
        </fieldset>
      }
      @if (listState() === 'loading') {
        <div role="status" class="grid gap-2">
          <span class="sr-only">Loading repositories</span>
          @for (row of skeletonRows; track row) {
            <div class="h-10 rounded bg-base-200" aria-hidden="true"></div>
          }
        </div>
      } @else if (repositories().length) {
        <div
          class="flex flex-wrap gap-3 text-xs leading-4 text-base-content-muted"
        >
          <span>{{ privateCount() }} private in the loaded list</span
          ><span
            >{{ organizationCount() }}
            {{
              organizationCount() === 1 ? 'organization' : 'organizations'
            }}</span
          >
        </div>
        <fieldset [id]="id + '-repositories'">
          <legend class="sr-only">Your repositories</legend>
          <div class="grid gap-2">
            @for (
              repository of repositories();
              track repository.owner + '/' + repository.name
            ) {
              <label
                class="flex min-w-0 items-center gap-2 rounded-lg border p-3 text-sm leading-5"
                data-glass-surface="tile"
                [style.background-color]="
                  isSelected(repository) ? 'var(--glass-sel)' : null
                "
                [class.border-primary]="isSelected(repository)"
                [class.border-base-300]="!isSelected(repository)"
              >
                <input
                  type="radio"
                  class="radio radio-primary aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                  [name]="id + '-repository'"
                  [checked]="isSelected(repository)"
                  [attr.aria-disabled]="busy() ? 'true' : null"
                  (click)="blockWhileBusy($event)"
                  (change)="repositoryChange.emit(repository)"
                />
                <lucide-angular
                  [img]="repository.visibility === 'private' ? lock : globe"
                  class="size-4 shrink-0"
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1 [overflow-wrap:anywhere]"
                  >{{ repository.owner }}/{{ repository.name }}</span
                >
                <span class="text-xs leading-4 text-base-content-muted">{{
                  repository.visibility === 'private' ? 'Private' : 'Public'
                }}</span>
              </label>
            }
          </div>
        </fieldset>
        @if (hasMore() || moreFailed()) {
          <div class="flex flex-wrap items-center gap-2 text-sm leading-5">
            @if (moreFailed()) {
              <p role="alert" class="min-w-0 flex-1">
                More repositories did not load.
              </p>
            }
            <!-- One button for load and retry, so the focus stays on it. -->
            <button
              type="button"
              ptahButton
              [variant]="moreFailed() ? 'outline' : 'ghost'"
              size="xs"
              [attr.aria-label]="
                moreFailed()
                  ? 'Try again to load more repositories'
                  : 'Load more repositories'
              "
              [busy]="busy() || listState() === 'loading-more'"
              (click)="loadMore.emit()"
            >
              @if (moreFailed()) {
                <lucide-angular
                  [img]="refresh"
                  class="size-3.5"
                  aria-hidden="true"
                />Try again
              } @else {
                Load more
              }
            </button>
          </div>
        }
      } @else if (listState() === 'failed') {
        <div
          class="flex flex-wrap items-center gap-2 text-sm leading-5"
          data-glass-surface="content"
        >
          <p role="alert" class="min-w-0 flex-1">
            The list did not load. You can still paste owner/name.
          </p>
          <button
            type="button"
            ptahButton
            variant="outline"
            size="xs"
            aria-label="Try again to load repositories"
            [busy]="busy()"
            (click)="reloadList()"
          >
            <lucide-angular
              [img]="refresh"
              class="size-3.5"
              aria-hidden="true"
            />Try again
          </button>
        </div>
      } @else if (!pastedRepository()) {
        <p class="text-sm leading-5">
          {{
            search()
              ? 'No repository matches. You can paste owner/name.'
              : 'No repositories yet. Paste owner/name above.'
          }}
        </p>
      }
      @if (reviewRepository(); as repository) {
        <ptah-destination-field
          [childPath]="reviewPath()"
          [itemName]="repository.name"
          [error]="destinationError()"
          [disabled]="busy()"
          (chooseFolder)="chooseFolder.emit()"
        />
        @if (targetChanged(); as target) {
          <p role="alert" class="text-sm leading-5 [overflow-wrap:anywhere]">
            The target changed to
            <span class="font-mono"
              >{{ repository.owner }}/{{ repository.name }}</span
            ><span [hidden]="!target.childPath">
              in
              <span class="font-mono" [title]="target.childPath ?? ''">{{
                target.childPath
              }}</span></span
            >. Review it, then press Clone again.
          </p>
        }
        @if (refusal()) {
          <p role="alert" class="text-sm leading-5 text-error">
            {{ refusal() }}
          </p>
        }
        <div>
          <button
            type="submit"
            ptahButton
            variant="primary"
            [attr.aria-label]="
              'Clone ' + repository.owner + '/' + repository.name
            "
            [busy]="busy()"
          >
            Clone
          </button>
        </div>
      }
    </form>
  `,
})
export class ClonePanelComponent {
  public readonly search = input('');
  public readonly repositories = input<readonly GithubRepositorySummary[]>([]);
  public readonly pastedRepository = input<GithubRepositoryRef | null>(null);
  public readonly selectedRepository = input<GithubRepositoryRef | null>(null);
  public readonly listState = input<
    'ready' | 'loading' | 'loading-more' | 'failed'
  >('ready');
  public readonly hasMore = input(false);
  public readonly organizationCount = input(0);
  public readonly privateCount = computed(
    () =>
      this.repositories().filter(
        (repository) => repository.visibility === 'private',
      ).length,
  );
  public readonly searchError = input<string | null>(null);
  public readonly destinationError = input<string | null>(null);
  public readonly childPath = input<string | null>(null);
  /** The new name and path of a `target-changed` refusal. A start needs a new press. */
  public readonly targetChanged = input<GithubFailure | null>(null);
  /** Why the host refused the last request, when no field owns the reason. */
  public readonly refusal = input<string | null>(null);
  public readonly busy = input(false);
  public readonly searchChange = output<string>();
  public readonly repositoryChange = output<GithubRepositoryRef>();
  public readonly retryList = output<void>();
  public readonly loadMore = output<void>();
  public readonly chooseFolder = output<void>();
  public readonly submitted = output<void>();
  protected readonly moreFailed = computed(
    () => this.listState() === 'failed' && this.repositories().length > 0,
  );
  /** A pasted repository that the visible list also has is one choice: its list row. */
  protected readonly pastedChoice = computed(() => {
    const pasted = this.pastedRepository();
    const listed =
      pasted &&
      this.listState() !== 'loading' &&
      this.repositories().some((repository) =>
        sameRepository(repository, pasted),
      );
    return listed ? null : pasted;
  });
  protected readonly reviewRepository = computed(
    () => this.targetChanged()?.repository ?? this.selectedRepository(),
  );
  protected readonly reviewPath = computed(
    () => this.targetChanged()?.childPath ?? this.childPath(),
  );
  protected readonly id = `project-clone-${nextCloneId++}`;
  protected readonly skeletonRows = [0, 1, 2];
  protected readonly lock = Lock;
  protected readonly globe = Globe;
  protected readonly refresh = RefreshCw;
  private readonly destination = viewChild(DestinationFieldComponent);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected changeSearch(event: Event): void {
    if (event.target instanceof HTMLInputElement && !this.busy())
      this.searchChange.emit(event.target.value);
  }

  protected moveRepository(event: KeyboardEvent): void {
    if (
      !(event.target instanceof HTMLInputElement) ||
      event.target.type !== 'radio'
    )
      return;
    const direction =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0;
    if (!direction) return;
    event.preventDefault();
    if (this.busy()) return;
    const radios = Array.from(
      this.host.nativeElement.querySelectorAll<HTMLInputElement>(
        'input[type="radio"]',
      ),
    );
    const index = radios.indexOf(event.target);
    const next = radios[(index + direction + radios.length) % radios.length];
    next?.focus();
    next?.click();
  }

  protected isSelected(repository: GithubRepositoryRef): boolean {
    const selected = this.selectedRepository();
    return selected !== null && sameRepository(selected, repository);
  }

  /** Radios have no read-only state: a cancelled click keeps the old choice and the focus. */
  protected blockWhileBusy(event: Event): void {
    if (this.busy()) event.preventDefault();
  }

  /** The button leaves with the failed state, so the focus goes to the field that stays. */
  protected reloadList(): void {
    this.focusSearch();
    this.retryList.emit();
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (!this.busy()) this.submitted.emit();
  }

  public focusFirstError(): void {
    this.host.nativeElement
      .querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  }

  public focusSearch(): void {
    this.host.nativeElement.querySelector<HTMLInputElement>('input')?.focus();
  }

  public focusDestination(): void {
    this.destination()?.focus();
  }

  public focusSubmit(): void {
    this.host.nativeElement
      .querySelector<HTMLButtonElement>('button[type="submit"]')
      ?.focus();
  }

  /** Index in the repository list. The row from the search text does not count. */
  public focusRepository(index: number): void {
    const radios = this.host.nativeElement.querySelectorAll<HTMLInputElement>(
      `#${this.id}-repositories input[type="radio"]`,
    );
    radios[index]?.focus();
  }
}
