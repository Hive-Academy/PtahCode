import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideAngularModule, Plus, X } from 'lucide-angular';
import type { ProjectGroup } from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahFieldComponent,
  PtahInputDirective,
  PtahTextareaDirective,
} from '@ptah-extension/ui';
import {
  FACT_TEXT_MAX_CHARS,
  factBadge,
  factRowState,
  newUserGroup,
  newUserRow,
  unknownRowCount,
  type FactRow,
} from './project-start.model';

/**
 * The "Here is what I understood" screen: one editable line per fact, each
 * with a source badge that follows the user's edits, the user groups as chips,
 * and a way to add a fact or a group. An empty fact stays Unknown; nothing is
 * filled in for the user.
 */
@Component({
  selector: 'ptah-understood-facts',
  standalone: true,
  imports: [
    FormsModule,
    LucideAngularModule,
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahFieldComponent,
    PtahInputDirective,
    PtahTextareaDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    /* Info and warn chips: pull the ink toward the text colour so the label keeps 4.5:1 in both themes. */
    .chip-contrast[data-ptah-badge][data-tone='info'] {
      --_ink: color-mix(in oklch, var(--ptah-state-info) 70%, oklch(var(--bc)));
    }
    .chip-contrast[data-ptah-badge][data-tone='warn'] {
      --_ink: color-mix(in oklch, var(--ptah-state-warn) 70%, oklch(var(--bc)));
    }
  `,
  template: `
    <section
      class="mx-auto max-w-[760px] space-y-[var(--np-space-section)] p-[var(--ptah-page-gutter)]"
      aria-labelledby="understood-title"
      data-testid="understood-facts"
    >
      <header class="space-y-2">
        <h1 id="understood-title" class="np-title" tabindex="-1">
          Here is what I understood
        </h1>
        <p class="np-body np-measure text-base-content-muted">
          Correct anything that is wrong. A fact marked unknown stays unknown.
          Ptah does not guess it and does not fill it in silently.
        </p>
        <p class="np-item-title" role="status" data-testid="unknown-count">
          {{ unknownSummary() }}
        </p>
      </header>

      @if (notice(); as text) {
        <ptah-alert tone="info" data-testid="facts-notice">{{
          text
        }}</ptah-alert>
      }

      <ul class="space-y-[var(--np-space-item)]" aria-label="Facts">
        @for (row of rows(); track row.id) {
          <li
            class="rounded-[14px] border border-base-300 p-[var(--np-card-pad)]"
            [class.border-dashed]="stateOf(row) === 'unknown'"
            data-glass-surface="tile"
            [attr.data-testid]="'fact-' + row.id"
          >
            <ptah-field [label]="row.label" appearance="stacked">
              <textarea
                ptahTextarea
                rows="1"
                class="w-full [field-sizing:content]"
                [attr.maxlength]="factMax"
                [attr.name]="'fact-' + row.id"
                [placeholder]="
                  stateOf(row) === 'unknown'
                    ? 'Not stated. Ptah will not guess it.'
                    : ''
                "
                [ngModel]="row.value"
                (ngModelChange)="setValue(row.id, $event)"
              ></textarea>
              <div
                ptahFieldBeforeHint
                class="mt-2 flex flex-wrap items-center gap-2"
              >
                <span
                  ptahBadge
                  class="chip-contrast"
                  [tone]="badgeOf(row).tone"
                  [attr.data-testid]="'badge-' + row.id"
                >
                  {{ badgeOf(row).label }}
                </span>
                @if (row.why) {
                  <span class="np-body text-base-content-muted">{{
                    row.why
                  }}</span>
                }
              </div>
            </ptah-field>
          </li>
        }
      </ul>

      <section
        class="rounded-[14px] border border-base-300 p-[var(--np-card-pad)]"
        data-glass-surface="tile"
        aria-labelledby="understood-groups-title"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 id="understood-groups-title" class="np-section">User groups</h2>
          <span ptahBadge class="chip-contrast" [tone]="groupsBadge().tone">{{
            groupsBadge().label
          }}</span>
        </div>
        @if (groups().length === 0) {
          <p class="mt-2 np-body text-base-content-muted">
            No user groups were stated. Ptah does not assume any.
          </p>
        } @else {
          <ul class="mt-2 flex flex-wrap gap-2" aria-label="User groups">
            @for (group of groups(); track group.id) {
              <li
                class="inline-flex items-center gap-1 rounded-full border border-base-300 py-1 pl-3 pr-1 np-body"
                [attr.data-testid]="'group-' + group.id"
              >
                <span
                  >{{ group.label }}
                  @if (group.description) {
                    : {{ group.description }}
                  }
                </span>
                <button
                  ptahButton
                  variant="ghost"
                  size="xs"
                  type="button"
                  [attr.aria-label]="'Remove group ' + group.label"
                  (click)="removeGroup(group.id)"
                >
                  <lucide-angular
                    [img]="icons.remove"
                    class="size-3.5"
                    aria-hidden="true"
                  />
                </button>
              </li>
            }
          </ul>
        }
        @if (addingGroup()) {
          <div class="mt-3 flex flex-wrap items-end gap-2">
            <ptah-field
              class="min-w-[220px] grow"
              label="Group name"
              appearance="stacked"
              [error]="groupError()"
              errorRole="alert"
            >
              <input
                ptahInput
                size="md"
                class="w-full"
                name="group-name"
                maxlength="200"
                [ngModel]="groupDraft()"
                (ngModelChange)="groupDraft.set($event)"
                (keydown.enter)="addGroup($event)"
              />
            </ptah-field>
            <button
              ptahButton
              variant="primary"
              type="button"
              (click)="addGroup($event)"
            >
              Add group
            </button>
            <button
              ptahButton
              variant="ghost"
              type="button"
              (click)="closeGroup()"
            >
              Cancel
            </button>
          </div>
        } @else {
          <button
            ptahButton
            size="sm"
            type="button"
            class="mt-3"
            (click)="addingGroup.set(true)"
          >
            <lucide-angular
              [img]="icons.add"
              class="size-4"
              aria-hidden="true"
            />
            Add a user group
          </button>
        }
      </section>

      <section
        class="rounded-[14px] border border-base-300 p-[var(--np-card-pad)]"
        data-glass-surface="tile"
        aria-labelledby="understood-add-title"
      >
        <h2 id="understood-add-title" class="np-section">Something missing?</h2>
        @if (addingFact()) {
          <div class="mt-3 space-y-[var(--np-space-item)]">
            <ptah-field
              label="Fact name"
              appearance="stacked"
              [required]="true"
              [error]="factError()"
              errorRole="alert"
            >
              <input
                ptahInput
                size="md"
                class="w-full"
                name="fact-name"
                maxlength="200"
                [ngModel]="factNameDraft()"
                (ngModelChange)="factNameDraft.set($event)"
              />
            </ptah-field>
            <ptah-field
              label="What it is (leave empty if unknown)"
              appearance="stacked"
            >
              <textarea
                ptahTextarea
                rows="2"
                class="w-full"
                name="fact-value"
                [attr.maxlength]="factMax"
                [ngModel]="factValueDraft()"
                (ngModelChange)="factValueDraft.set($event)"
              ></textarea>
            </ptah-field>
            <div class="flex flex-wrap gap-2">
              <button
                ptahButton
                variant="primary"
                type="button"
                (click)="addFact()"
              >
                Add fact
              </button>
              <button
                ptahButton
                variant="ghost"
                type="button"
                (click)="closeFact()"
              >
                Cancel
              </button>
            </div>
          </div>
        } @else {
          <button
            ptahButton
            size="sm"
            type="button"
            class="mt-2"
            (click)="addingFact.set(true)"
          >
            <lucide-angular
              [img]="icons.add"
              class="size-4"
              aria-hidden="true"
            />
            Add a fact
          </button>
        }
      </section>

      @if (error(); as message) {
        <ptah-alert tone="error" live="assertive" data-testid="facts-error">{{
          message
        }}</ptah-alert>
      }

      <div class="flex flex-wrap items-center gap-2">
        <button
          ptahButton
          variant="primary"
          type="button"
          [busy]="starting()"
          [disabled]="startDisabled()"
          (click)="confirm.emit()"
        >
          {{ starting() ? 'Starting…' : 'Looks right, start' }}
        </button>
        <button
          ptahButton
          variant="ghost"
          type="button"
          [disabled]="starting()"
          (click)="back.emit()"
        >
          Back to my text
        </button>
      </div>
    </section>
  `,
})
export class UnderstoodFactsComponent {
  protected readonly icons = { add: Plus, remove: X };
  protected readonly factMax = FACT_TEXT_MAX_CHARS;

  readonly rows = model.required<FactRow[]>();
  readonly groups = model.required<ProjectGroup[]>();
  /** Shown above the facts, for example when the facts could not be read. */
  readonly notice = input<string | null>(null);
  readonly starting = input(false);
  /** True while the folder check or an attachment read blocks the start. */
  readonly blocked = input(false);
  readonly error = input<string | null>(null);
  readonly confirm = output<void>();
  readonly back = output<void>();

  protected readonly addingFact = signal(false);
  protected readonly addingGroup = signal(false);
  protected readonly factNameDraft = signal('');
  protected readonly factValueDraft = signal('');
  protected readonly groupDraft = signal('');
  protected readonly factError = signal<string | null>(null);
  protected readonly groupError = signal<string | null>(null);

  protected readonly startDisabled = computed(
    () => this.starting() || this.blocked(),
  );

  protected readonly unknownSummary = computed(() => {
    const count = unknownRowCount(this.rows());
    if (count === 0) return 'Every fact has a value.';
    return count === 1 ? '1 fact is unknown.' : `${count} facts are unknown.`;
  });

  protected readonly groupsBadge = computed(() => {
    const groups = this.groups();
    if (groups.length === 0) return { label: 'Unknown', tone: 'warn' } as const;
    return groups.every((group) => group.source === 'user')
      ? ({ label: 'You added', tone: 'accent' } as const)
      : ({ label: 'From your text', tone: 'info' } as const);
  });

  protected stateOf = factRowState;
  protected badgeOf = factBadge;

  protected setValue(id: string, value: string): void {
    this.rows.update((rows) =>
      rows.map((row) => (row.id === id ? { ...row, value } : row)),
    );
  }

  protected removeGroup(id: string): void {
    this.groups.update((groups) => groups.filter((group) => group.id !== id));
  }

  protected addGroup(event?: Event): void {
    event?.preventDefault();
    const name = this.groupDraft().trim();
    if (!name) {
      this.groupError.set('Enter a group name.');
      return;
    }
    this.groups.update((groups) => [
      ...groups,
      newUserGroup(
        name,
        groups.map((group) => group.id),
      ),
    ]);
    this.closeGroup();
  }

  protected closeGroup(): void {
    this.groupDraft.set('');
    this.groupError.set(null);
    this.addingGroup.set(false);
  }

  protected addFact(): void {
    const name = this.factNameDraft().trim();
    if (!name) {
      this.factError.set('Enter a name for the fact.');
      return;
    }
    this.rows.update((rows) => [
      ...rows,
      newUserRow(
        name,
        this.factValueDraft(),
        rows.map((row) => row.id),
      ),
    ]);
    this.closeFact();
  }

  protected closeFact(): void {
    this.factNameDraft.set('');
    this.factValueDraft.set('');
    this.factError.set(null);
    this.addingFact.set(false);
  }
}
