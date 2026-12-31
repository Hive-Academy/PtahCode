import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  linkedSignal,
} from '@angular/core';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahSectionHeaderComponent,
} from '@ptah-extension/ui';
import type { KnowledgeImportedMemoryWire } from '@ptah-extension/shared';
import { KnowledgeStateService } from '../services/knowledge-state.service';
import { memoriesLabel } from './knowledge-labels';

interface MemoryField {
  readonly name: string;
  readonly label: string;
  readonly values: readonly string[];
}

/** The stored text besides the content and passages; blank fields are left out. */
function memoryFields(
  memory: KnowledgeImportedMemoryWire,
): readonly MemoryField[] {
  const fields: readonly MemoryField[] = [
    { name: 'request', label: 'Request', values: [memory.request ?? ''] },
    {
      name: 'investigated',
      label: 'Investigated',
      values: [memory.investigated ?? ''],
    },
    { name: 'learned', label: 'Learned', values: [memory.learned ?? ''] },
    { name: 'completed', label: 'Completed', values: [memory.completed ?? ''] },
    {
      name: 'nextSteps',
      label: 'Next steps',
      values: [memory.nextSteps ?? ''],
    },
    { name: 'concepts', label: 'Concepts', values: memory.concepts },
    { name: 'files', label: 'Files', values: memory.files },
  ];
  return fields
    .map((field) => ({
      ...field,
      values: field.values.filter((value) => value.trim() !== ''),
    }))
    .filter((field) => field.values.length > 0);
}

/**
 * The memories an import left held for review, with their full text, because
 * accepting one is what makes it active.
 *
 * The pane renders it only while at least one memory is held.
 */
@Component({
  selector: 'ptah-knowledge-imported-memories-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahSectionHeaderComponent,
  ],
  template: `
    <section
      class="space-y-3"
      aria-labelledby="knowledge-imported-memories-heading"
      data-testid="knowledge-imported-memories"
    >
      <ptah-section-header
        heading="Imported memories — held for review"
        headingId="knowledge-imported-memories-heading"
        size="group"
        description="Open each one and read it. A memory is not used until you accept it."
      >
        <div actions class="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            ptahButton
            variant="secondary"
            size="xs"
            [disabled]="memoryActionsBlocked()"
            [busy]="isMemoryBusy('accept', null)"
            data-testid="knowledge-accept-all-memories"
            (click)="state.acceptAllImportedMemories()"
          >
            Accept all
          </button>
          <button
            type="button"
            ptahButton
            variant="outline"
            size="xs"
            [disabled]="memoryActionsBlocked()"
            [busy]="isMemoryBusy('discard', null)"
            data-testid="knowledge-discard-all-memories"
            (click)="onDiscardAll($event)"
          >
            {{
              confirmingDiscardAll()
                ? 'Confirm: discard ' +
                  memoriesLabel(state.importedMemories().length)
                : 'Discard all'
            }}
          </button>
          @if (confirmingDiscardAll()) {
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="xs"
              data-testid="knowledge-discard-all-cancel"
              (click)="confirmingDiscardAll.set(false)"
            >
              Cancel
            </button>
          }
        </div>
      </ptah-section-header>
      <p
        class="text-xs text-base-content-muted"
        aria-live="polite"
        data-testid="knowledge-discard-all-prompt"
      >
        @if (confirmingDiscardAll()) {
          This cannot be undone. Press the button again to confirm.
        }
      </p>
      @if (state.importedMemoriesTotal() > state.importedMemories().length) {
        <p
          class="text-xs text-base-content-muted"
          data-testid="knowledge-imported-memories-truncated"
        >
          Showing the first {{ state.importedMemories().length }} of
          {{ state.importedMemoriesTotal() }}. Accept all and Discard all act
          only on the ones shown.
        </p>
      }
      <ul class="divide-y divide-base-300">
        @for (memory of state.importedMemories(); track memory.id) {
          <li
            class="flex items-start justify-between gap-4 py-3"
            [attr.data-testid]="'knowledge-imported-memory-' + memory.id"
          >
            <details class="min-w-0 flex-1">
              <summary class="cursor-pointer text-sm">
                <span ptahBadge size="xs" tone="info">{{ memory.tier }}</span>
                <span ptahBadge size="xs" class="ml-1">{{ memory.kind }}</span>
                <span class="ml-2 break-words font-medium">{{
                  memoryTitle(memory)
                }}</span>
              </summary>
              <div class="mt-2 space-y-2 text-sm">
                <p
                  class="whitespace-pre-wrap break-words"
                  [attr.data-testid]="'knowledge-memory-content-' + memory.id"
                  [textContent]="memory.content"
                ></p>
                @let fields = memoryFields(memory);
                @if (fields.length > 0) {
                  <dl class="space-y-2">
                    @for (field of fields; track field.name) {
                      <div
                        [attr.data-testid]="
                          'knowledge-memory-field-' +
                          field.name +
                          '-' +
                          memory.id
                        "
                      >
                        <dt class="text-xs text-base-content-muted">
                          {{ field.label }}
                        </dt>
                        @for (value of field.values; track $index) {
                          <dd
                            class="whitespace-pre-wrap break-words"
                            [textContent]="value"
                          ></dd>
                        }
                      </div>
                    }
                  </dl>
                }
                @if (memory.passages.length > 0) {
                  <p class="text-xs text-base-content-muted">
                    Passages used in search
                  </p>
                  <ol
                    class="list-decimal space-y-1 pl-5 text-xs"
                    [attr.data-testid]="
                      'knowledge-memory-passages-' + memory.id
                    "
                  >
                    @for (passage of memory.passages; track $index) {
                      <li
                        class="whitespace-pre-wrap break-words"
                        [textContent]="passage"
                      ></li>
                    }
                  </ol>
                }
              </div>
            </details>
            <div class="flex shrink-0 flex-wrap justify-end gap-2">
              <button
                type="button"
                ptahButton
                variant="secondary"
                size="xs"
                [disabled]="memoryActionsBlocked()"
                [busy]="isMemoryBusy('accept', memory.id)"
                [attr.aria-label]="'Accept: ' + memoryTitle(memory)"
                [attr.data-testid]="'knowledge-accept-memory-' + memory.id"
                (click)="state.acceptImportedMemories([memory.id])"
              >
                Accept
              </button>
              <button
                type="button"
                ptahButton
                variant="ghost"
                size="xs"
                [disabled]="memoryActionsBlocked()"
                [busy]="isMemoryBusy('discard', memory.id)"
                [attr.aria-label]="'Discard: ' + memoryTitle(memory)"
                [attr.data-testid]="'knowledge-discard-memory-' + memory.id"
                (click)="state.discardImportedMemory(memory.id)"
              >
                Discard
              </button>
            </div>
          </li>
        }
      </ul>
    </section>
  `,
})
export class KnowledgeImportedMemoriesPanelComponent {
  protected readonly state = inject(KnowledgeStateService);
  protected readonly memoriesLabel = memoriesLabel;
  protected readonly memoryFields = memoryFields;

  /** One review action at a time, and nothing to act on in an empty list. */
  protected readonly memoryActionsBlocked = computed(
    () =>
      this.state.memoryAction() !== null ||
      this.state.importedMemories().length === 0,
  );

  /** Armed by the first click. A list that changed must be confirmed anew. */
  protected readonly confirmingDiscardAll = linkedSignal({
    source: this.state.importedMemories,
    computation: () => false,
  });

  protected onDiscardAll(event: MouseEvent): void {
    // The second half of a double-click is not a confirmation.
    if (event.detail > 1) return;
    if (!this.confirmingDiscardAll()) {
      this.confirmingDiscardAll.set(true);
      return;
    }
    this.confirmingDiscardAll.set(false);
    void this.state.discardAllImportedMemories();
  }

  protected isMemoryBusy(
    kind: 'accept' | 'discard',
    memoryId: string | null,
  ): boolean {
    const action = this.state.memoryAction();
    return action?.kind === kind && action.memoryId === memoryId;
  }

  protected memoryTitle(memory: KnowledgeImportedMemoryWire): string {
    const subject = memory.subject?.trim();
    if (subject) return subject;
    const start = memory.content.trim().slice(0, 60);
    return `No subject: ${start}${memory.content.trim().length > 60 ? '…' : ''}`;
  }
}
