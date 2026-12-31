import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { PtahButtonDirective, PtahCheckboxDirective } from '@ptah-extension/ui';
import type { KnowledgeBaseEntry } from '@ptah-extension/shared';
import { KnowledgeStateService } from '../services/knowledge-state.service';
import { documentsLabel, sourcesLabel } from './knowledge-labels';

/** The totals of the selected base, its export button and the memory consent. */
@Component({
  selector: 'ptah-knowledge-export-actions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PtahButtonDirective, PtahCheckboxDirective],
  template: `
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p
        class="text-xs text-base-content-muted"
        data-testid="knowledge-base-counts"
      >
        {{ sourcesLabel(base()) }} · {{ documentsLabel(base()) }} ·
        {{ base().chunkCount }} passages · {{ base().conceptCount }} topics
      </p>
      <button
        type="button"
        ptahButton
        variant="outline"
        size="xs"
        [disabled]="exchangeBusy() || !hasStoredSource()"
        [busy]="state.exportBusy()"
        [attr.aria-describedby]="
          showExportHint() ? 'knowledge-export-hint' : null
        "
        data-testid="knowledge-export-base"
        (click)="state.exportBase()"
      >
        Export base
      </button>
      @if (showExportHint()) {
        <span
          id="knowledge-export-hint"
          class="text-xs text-base-content-muted"
          data-testid="knowledge-export-hint"
          >Store at least one source to export this base.</span
        >
      }
    </div>
    <div class="space-y-1">
      <label class="flex w-fit cursor-pointer items-center gap-2">
        <input
          ptahCheckbox
          type="checkbox"
          [checked]="state.includeMemories()"
          [disabled]="exchangeBusy()"
          aria-describedby="knowledge-export-memories-hint"
          data-testid="knowledge-export-include-memories"
          (change)="onIncludeMemories($event)"
        />
        <span class="text-sm">Include my memories from this workspace</span>
      </label>
      <p
        id="knowledge-export-memories-hint"
        class="text-xs text-base-content-muted"
        data-testid="knowledge-export-memories-hint"
      >
        Memories can hold private notes. Whoever imports the file reviews each
        one before it is used.
        @if (!state.hasWorkspace()) {
          No workspace is open, so this adds the memories that belong to none.
        }
      </p>
    </div>
  `,
})
export class KnowledgeExportActionsComponent {
  public readonly base = input.required<KnowledgeBaseEntry>();
  /** An export or import dialog is open; the pane blocks its button on it too. */
  public readonly exchangeBusy = input.required<boolean>();

  protected readonly state = inject(KnowledgeStateService);
  protected readonly documentsLabel = documentsLabel;
  protected readonly sourcesLabel = sourcesLabel;

  /** An export holds stored sources only, so without one there is no file. */
  protected readonly hasStoredSource = computed(() =>
    this.state.sources().some((source) => source.syncState === 'ready'),
  );

  /** Silent until the sources are read: before that the reason is not known. */
  protected readonly showExportHint = computed(
    () =>
      !this.hasStoredSource() &&
      (this.state.sources().length > 0 ||
        this.state.sourcesState() === 'ready'),
  );

  protected onIncludeMemories(event: Event): void {
    this.state.setIncludeMemories((event.target as HTMLInputElement).checked);
  }
}
