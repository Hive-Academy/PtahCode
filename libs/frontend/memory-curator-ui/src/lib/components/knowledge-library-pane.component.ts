import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import {
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahInputDirective,
  PtahMeterComponent,
  PtahSectionHeaderComponent,
  PtahSelectDirective,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import type {
  KnowledgeImportedMemoryWire,
  KnowledgeSourceEntry,
  KnowledgeSourceKindWire,
} from '@ptah-extension/shared';
import { KnowledgeStateService } from '../services/knowledge-state.service';
import {
  KnowledgeReviewListComponent,
  type KnowledgeReviewVerdict,
} from './knowledge-review-list.component';

/** The three source kinds version 1 can prepare, in the words of the UI (U4). */
const SOURCE_KINDS: readonly {
  readonly id: KnowledgeSourceKindWire;
  readonly label: string;
}[] = [
  { id: 'markdown-folder', label: 'Markdown folder' },
  { id: 'html-folder', label: 'HTML folder' },
  { id: 'local-repo', label: 'Local repository' },
];

/**
 * The Knowledge library pane of the Memory tab.
 *
 * Covers the version 1 journey end to end: make a base, add a documents folder
 * or a local repository, prepare it, review and exclude documents, store what
 * is kept, and delete everything derived from a source.
 *
 * Two things it says out loud rather than hiding:
 *   - Preparation and the index are LOCAL. No source text is sent to a hosted
 *     embedding provider (U8).
 *   - English Markdown, HTML and code only in version 1 (U3).
 *
 * An imported file can also carry memories. They are held for review and shown
 * here with their full text, because accepting is what makes them active.
 *
 * Turning a base ON for a project lives in the Setup Hub, not here: that
 * control carries the U8 disclosure about retrieved passages reaching the chat
 * model. This pane only reports whether one is on.
 */
@Component({
  selector: 'ptah-knowledge-library-pane',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahCheckboxDirective,
    PtahInputDirective,
    PtahMeterComponent,
    PtahSectionHeaderComponent,
    PtahSelectDirective,
    PtahStatePanelComponent,
    KnowledgeReviewListComponent,
  ],
  template: `
    <div class="space-y-6" data-testid="knowledge-library-pane">
      <ptah-section-header
        heading="Knowledge library"
        description="Your own documents and repositories, prepared on this machine. Preparation and the search index never leave it."
      />

      @if (state.error(); as message) {
        <ptah-alert tone="error" live="assertive">
          <div class="flex items-start justify-between gap-3">
            <span data-testid="knowledge-error">{{ message }}</span>
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="xs"
              (click)="state.dismissError()"
            >
              Dismiss
            </button>
          </div>
        </ptah-alert>
      }

      @if (state.commitReceipt(); as receipt) {
        <ptah-alert tone="success" live="polite">
          <span data-testid="knowledge-commit-receipt">
            Stored {{ receipt.storedDocumentCount }}
            {{ receipt.storedDocumentCount === 1 ? 'document' : 'documents' }}
            and
            {{ receipt.storedChunkCount }}
            {{ receipt.storedChunkCount === 1 ? 'passage' : 'passages' }} from
            {{ receipt.sourceTitle }}, with
            {{ receipt.excludedDocumentCount }} excluded.
          </span>
        </ptah-alert>
      }

      @if (state.deletionReceipt(); as receipt) {
        <ptah-alert tone="info" live="polite">
          <span data-testid="knowledge-deletion-receipt">
            Deleted everything from {{ receipt.sourceTitle }}:
            {{ receipt.documentCount }} documents,
            {{ receipt.chunkCount }} passages,
            {{ receipt.conceptCount }} topics, {{ receipt.linkCount }} links and
            {{ receipt.vectorCount }} index rows.
          </span>
        </ptah-alert>
      }

      @if (state.exportReceipt(); as receipt) {
        <ptah-alert tone="success" live="polite">
          <span data-testid="knowledge-export-receipt">
            Exported {{ sourcesLabel(receipt) }} and
            {{ documentsLabel(receipt) }}
            @if (receipt.memoryCount > 0) {
              and {{ memoriesLabel(receipt.memoryCount) }}
            }
            to {{ receipt.fileName }}.
          </span>
        </ptah-alert>
      }

      @if (state.importReceipt(); as receipt) {
        <ptah-alert tone="success" live="polite">
          <span data-testid="knowledge-import-receipt">
            Imported {{ receipt.baseName }}: {{ sourcesLabel(receipt) }},
            {{ documentsLabel(receipt) }}. Review each source, then store it.
            Nothing is searchable until you do.
            @if (receipt.renamed) {
              The name was already in use, so this base has a new one.
            }
            @if (receipt.droppedLinkCount > 0) {
              {{ receipt.droppedLinkCount }}
              {{ receipt.droppedLinkCount === 1 ? 'link' : 'links' }} did not
              match any passage and
              {{ receipt.droppedLinkCount === 1 ? 'was' : 'were' }} left out.
            }
            @if (receipt.memoriesImported === 1) {
              1 memory is held for review and is not active until you accept it.
            } @else if (receipt.memoriesImported > 1) {
              {{ receipt.memoriesImported }} memories are held for review and
              are not active until you accept them.
            }
            @if (receipt.memoryDuplicateCount > 0) {
              {{ receipt.memoryDuplicateCount }} already existed.
            }
          </span>
        </ptah-alert>
      }

      @if (state.memoryReviewReceipt(); as receipt) {
        <ptah-alert
          [tone]="receipt.kind === 'accept' ? 'success' : 'info'"
          live="polite"
        >
          <span data-testid="knowledge-memory-review-receipt">
            {{ receipt.kind === 'accept' ? 'Accepted' : 'Discarded' }}
            {{ memoriesLabel(receipt.count) }}.
          </span>
        </ptah-alert>
      }

      <!-- Bases ------------------------------------------------------- -->
      <section class="space-y-3">
        @if (state.basesState() === 'loading' && state.bases().length === 0) {
          <ptah-state-panel
            state="loading"
            title="Reading your knowledge bases"
            density="compact"
          />
        } @else if (state.bases().length === 0) {
          <ptah-state-panel
            state="empty"
            title="No knowledge base yet"
            body="A base holds the documents and repositories you want Ptah to know about. Name one to start."
            density="compact"
          />
        } @else {
          <div
            class="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Knowledge bases"
          >
            @for (base of state.bases(); track base.id) {
              <button
                type="button"
                ptahButton
                size="xs"
                [variant]="
                  base.id === state.selectedBaseId() ? 'primary' : 'outline'
                "
                [attr.aria-pressed]="base.id === state.selectedBaseId()"
                [attr.data-testid]="'knowledge-base-chip-' + base.id"
                (click)="onSelectBase(base.id)"
              >
                {{ base.name }}
                @if (
                  base.id === state.boundBaseId() && state.bindingEnabled()
                ) {
                  <span ptahBadge size="xs" tone="ok" class="ml-2"
                    >On for this project</span
                  >
                }
              </button>
            }
          </div>
          @if (state.selectedBase(); as base) {
            <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
              <p
                class="text-xs text-base-content-muted"
                data-testid="knowledge-base-counts"
              >
                {{ sourcesLabel(base) }} · {{ documentsLabel(base) }} ·
                {{ base.chunkCount }} passages · {{ base.conceptCount }} topics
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
                <span class="text-sm"
                  >Include my memories from this workspace</span
                >
              </label>
              <p
                id="knowledge-export-memories-hint"
                class="text-xs text-base-content-muted"
                data-testid="knowledge-export-memories-hint"
              >
                Memories can hold private notes. Whoever imports the file
                reviews each one before it is used.
                @if (!state.hasWorkspace()) {
                  No workspace is open, so this adds the memories that belong to
                  none.
                }
              </p>
            </div>
          }
        }

        <form
          class="flex flex-wrap items-end gap-2"
          (submit)="onCreateBase($event)"
        >
          <label class="flex flex-col gap-1 text-xs">
            <span class="text-base-content-muted">New base</span>
            <input
              ptahInput
              size="sm"
              class="w-56"
              name="baseName"
              placeholder="Product handbook"
              [value]="newBaseName()"
              (input)="newBaseName.set(asValue($event))"
              data-testid="knowledge-new-base-name"
            />
          </label>
          <button
            type="submit"
            ptahButton
            variant="secondary"
            size="sm"
            [disabled]="newBaseName().trim() === ''"
            data-testid="knowledge-create-base"
          >
            Create base
          </button>
          <button
            type="button"
            ptahButton
            variant="outline"
            size="sm"
            [disabled]="exchangeBusy()"
            [busy]="state.importBusy()"
            aria-describedby="knowledge-exchange-note"
            data-testid="knowledge-import-base"
            (click)="state.importBase()"
          >
            Import base
          </button>
        </form>
        <p
          id="knowledge-exchange-note"
          class="text-xs text-base-content-muted"
          data-testid="knowledge-exchange-note"
        >
          An export file holds the document text, not the search vectors.
          Vectors are rebuilt on this machine when you store an imported source.
        </p>
      </section>

      <!-- Imported memories ------------------------------------------- -->
      @if (state.importedMemoriesTotal() > 0) {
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
          @if (
            state.importedMemoriesTotal() > state.importedMemories().length
          ) {
            <p
              class="text-xs text-base-content-muted"
              data-testid="knowledge-imported-memories-truncated"
            >
              Showing the first {{ state.importedMemories().length }} of
              {{ state.importedMemoriesTotal() }}. Accept all and Discard all
              act only on the ones shown.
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
                    <span ptahBadge size="xs" tone="info">{{
                      memory.tier
                    }}</span>
                    <span ptahBadge size="xs" class="ml-1">{{
                      memory.kind
                    }}</span>
                    <span class="ml-2 break-words font-medium">{{
                      memoryTitle(memory)
                    }}</span>
                  </summary>
                  <div class="mt-2 space-y-2 text-sm">
                    <p
                      class="whitespace-pre-wrap break-words"
                      [attr.data-testid]="
                        'knowledge-memory-content-' + memory.id
                      "
                      [textContent]="memory.content"
                    ></p>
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
      }

      <!-- Sources ----------------------------------------------------- -->
      @if (state.selectedBaseId() !== null) {
        <section class="space-y-3">
          <ptah-section-header
            heading="Sources"
            size="group"
            description="English Markdown, HTML and local code in version 1. Ptah reads the folder; nothing is copied anywhere else."
          />

          @if (state.progressLabel(); as label) {
            <div class="space-y-1" data-testid="knowledge-progress">
              <ptah-meter
                [value]="state.progress()?.done ?? 0"
                [max]="state.progress()?.total ?? 0"
                [label]="label"
                [indeterminate]="state.progress()?.total === null"
                size="sm"
              />
              @if (state.progress()?.current; as current) {
                <p class="truncate text-xs text-base-content-muted">
                  {{ current }}
                </p>
              }
            </div>
          }

          @if (
            state.sourcesState() === 'loading' && state.sources().length === 0
          ) {
            <ptah-state-panel
              state="loading"
              title="Reading the sources"
              density="compact"
            />
          } @else if (state.sources().length === 0) {
            <ptah-state-panel
              state="empty"
              title="No source in this base"
              body="Add a documents folder or a local repository below."
              density="compact"
            />
          } @else {
            <ul
              class="divide-y divide-base-300"
              data-testid="knowledge-source-list"
            >
              @for (source of state.sources(); track source.id) {
                <li
                  class="flex items-start justify-between gap-4 py-3"
                  [attr.data-testid]="'knowledge-source-row-' + source.id"
                >
                  <div class="min-w-0 space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="truncate text-sm font-medium">{{
                        source.title
                      }}</span>
                      <span ptahBadge size="xs" [tone]="syncTone(source)">{{
                        syncLabel(source)
                      }}</span>
                      <span ptahBadge size="xs" tone="neutral">{{
                        kindLabel(source.kind)
                      }}</span>
                    </div>
                    <p class="truncate text-xs text-base-content-muted">
                      {{ source.rootPath }}
                    </p>
                    <p class="text-xs text-base-content-muted">
                      {{ documentsLabel(source) }} ·
                      {{ source.chunkCount }} passages · captured
                      {{ source.capturedDate }}
                      @if (source.revision) {
                        · {{ source.revision.slice(0, 8) }}
                      }
                    </p>
                    @if (source.lastError) {
                      <p class="text-xs text-error">{{ source.lastError }}</p>
                    }
                  </div>
                  <div class="flex shrink-0 flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      ptahButton
                      variant="secondary"
                      size="xs"
                      [disabled]="state.busySourceId() === source.id"
                      [busy]="state.busySourceId() === source.id"
                      [attr.data-testid]="'knowledge-prepare-' + source.id"
                      (click)="
                        state.prepareSource(source.id, wasPrepared(source))
                      "
                    >
                      {{ wasPrepared(source) ? 'Prepare again' : 'Prepare' }}
                    </button>
                    @if (source.syncState === 'running') {
                      <button
                        type="button"
                        ptahButton
                        variant="ghost"
                        size="xs"
                        [attr.data-testid]="'knowledge-cancel-' + source.id"
                        (click)="state.cancelPrepare(source.id)"
                      >
                        Stop
                      </button>
                    }
                    @if (source.syncState === 'review') {
                      <button
                        type="button"
                        ptahButton
                        variant="primary"
                        size="xs"
                        [attr.data-testid]="'knowledge-review-' + source.id"
                        (click)="state.openReview(source.id)"
                      >
                        Review
                      </button>
                    }
                    <button
                      type="button"
                      ptahButton
                      variant="ghost"
                      size="xs"
                      tone="danger"
                      [disabled]="state.busySourceId() === source.id"
                      [attr.data-testid]="'knowledge-delete-' + source.id"
                      (click)="onDeleteSource(source)"
                    >
                      Delete
                    </button>
                  </div>
                </li>
              }
            </ul>
          }

          <form
            class="flex flex-wrap items-end gap-2"
            (submit)="onAddSource($event)"
            data-testid="knowledge-add-source-form"
          >
            <label class="flex flex-col gap-1 text-xs">
              <span class="text-base-content-muted">Kind</span>
              <select
                ptahSelect
                size="sm"
                class="w-44"
                name="kind"
                [value]="newKind()"
                (change)="onKindChange($event)"
                data-testid="knowledge-new-source-kind"
              >
                @for (kind of sourceKinds; track kind.id) {
                  <option [value]="kind.id">{{ kind.label }}</option>
                }
              </select>
            </label>
            <label class="flex flex-col gap-1 text-xs">
              <span class="text-base-content-muted">Name</span>
              <input
                ptahInput
                size="sm"
                class="w-44"
                name="title"
                placeholder="Handbook"
                [value]="newTitle()"
                (input)="newTitle.set(asValue($event))"
                data-testid="knowledge-new-source-title"
              />
            </label>
            <label class="flex flex-col gap-1 text-xs">
              <span class="text-base-content-muted"
                >Full path to the folder</span
              >
              <input
                ptahInput
                size="sm"
                class="w-80"
                name="rootPath"
                placeholder="/path/to/the/folder"
                [value]="newRootPath()"
                (input)="newRootPath.set(asValue($event))"
                data-testid="knowledge-new-source-path"
              />
            </label>
            <label class="flex flex-col gap-1 text-xs">
              <span class="text-base-content-muted">Captured on</span>
              <input
                ptahInput
                size="sm"
                type="date"
                class="w-40"
                name="capturedDate"
                [value]="newCapturedDate()"
                (input)="newCapturedDate.set(asValue($event))"
                data-testid="knowledge-new-source-date"
              />
            </label>
            <button
              type="submit"
              ptahButton
              variant="secondary"
              size="sm"
              [disabled]="!canAddSource()"
              data-testid="knowledge-add-source"
            >
              Add source
            </button>
          </form>
        </section>
      }

      <!-- Review ------------------------------------------------------ -->
      @if (state.reviewSourceId(); as sourceId) {
        <section class="space-y-3" data-testid="knowledge-review-section">
          <ptah-section-header
            heading="Review before storing"
            size="group"
            [description]="reviewDescription()"
          />
          <ptah-knowledge-review-list
            [documents]="state.reviewDocuments()"
            [loading]="state.reviewState() === 'loading'"
            [rejectedCount]="state.reviewRejectedCount()"
            [flaggedCount]="state.reviewFlaggedCount()"
            [pendingChunkCount]="state.reviewPendingChunkCount()"
            (verdict)="onVerdict($event)"
          />
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              ptahButton
              variant="primary"
              size="sm"
              [disabled]="
                state.busySourceId() === sourceId || state.keptCount() === 0
              "
              [busy]="state.busySourceId() === sourceId"
              data-testid="knowledge-commit"
              (click)="state.commitSource()"
            >
              Store {{ state.keptCount() }} kept
              {{ state.keptCount() === 1 ? 'document' : 'documents' }}
            </button>
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="sm"
              data-testid="knowledge-close-review"
              (click)="state.closeReview()"
            >
              Close
            </button>
          </div>
        </section>
      }
    </div>
  `,
})
export class KnowledgeLibraryPaneComponent implements OnInit, OnDestroy {
  protected readonly state = inject(KnowledgeStateService);
  protected readonly sourceKinds = SOURCE_KINDS;

  protected readonly newBaseName = signal('');
  protected readonly newKind =
    signal<KnowledgeSourceKindWire>('markdown-folder');
  protected readonly newTitle = signal('');
  protected readonly newRootPath = signal('');
  protected readonly newCapturedDate = signal(today());

  protected readonly canAddSource = computed(
    () => this.newTitle().trim() !== '' && this.newRootPath().trim() !== '',
  );

  /** One host dialog at a time, so either one blocks both buttons. */
  protected readonly exchangeBusy = computed(
    () => this.state.exportBusy() || this.state.importBusy(),
  );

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

  protected readonly reviewDescription = computed(() => {
    const excluded = this.state.excludedCount();
    const base = 'Nothing is stored or indexed until you store it.';
    if (excluded === 0) return base;
    return `${base} ${excluded} excluded so far.`;
  });

  public ngOnInit(): void {
    // Before the first read, so that read can arm the watch.
    this.state.startWatching();
    void this.state.refreshBases();
    void this.state.refreshBinding();
    void this.state.refreshImportedMemories();
  }

  public ngOnDestroy(): void {
    this.state.stopWatching();
  }

  protected asValue(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected onKindChange(event: Event): void {
    this.newKind.set(
      (event.target as HTMLSelectElement).value as KnowledgeSourceKindWire,
    );
  }

  protected onSelectBase(baseId: string): void {
    void this.state.selectBase(baseId);
  }

  protected onCreateBase(event: Event): void {
    event.preventDefault();
    const name = this.newBaseName();
    if (name.trim() === '') return;
    this.newBaseName.set('');
    void this.state.createBase(name);
  }

  protected onAddSource(event: Event): void {
    event.preventDefault();
    if (!this.canAddSource()) return;
    const input = {
      kind: this.newKind(),
      title: this.newTitle(),
      rootPath: this.newRootPath(),
      capturedDate: this.newCapturedDate(),
    };
    this.newTitle.set('');
    this.newRootPath.set('');
    void this.state.addSource(input);
  }

  protected onIncludeMemories(event: Event): void {
    this.state.setIncludeMemories((event.target as HTMLInputElement).checked);
  }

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

  protected memoriesLabel(count: number): string {
    return `${count} ${count === 1 ? 'memory' : 'memories'}`;
  }

  protected onVerdict(verdict: KnowledgeReviewVerdict): void {
    void this.state.setDecision(verdict.documentId, verdict.decision);
  }

  /**
   * Deleting a source removes every document, passage, topic, link and index
   * row derived from it. It cannot be undone, so it is confirmed first.
   */
  protected onDeleteSource(source: KnowledgeSourceEntry): void {
    const confirmed = window.confirm(
      `Delete "${source.title}" and everything Ptah derived from it? The folder on disk is untouched. This cannot be undone.`,
    );
    if (!confirmed) return;
    void this.state.deleteSource(source.id);
  }

  protected kindLabel(kind: KnowledgeSourceKindWire): string {
    return SOURCE_KINDS.find((entry) => entry.id === kind)?.label ?? kind;
  }

  /**
   * Whether an earlier run got far enough that this one must start over.
   *
   * The host skips every stage an earlier run finished, so without a restart
   * changed and new files are never read. `review` and `error` count too: a
   * failed or stopped re-run leaves the finished stages of the run before it.
   */
  protected wasPrepared(source: KnowledgeSourceEntry): boolean {
    return (
      source.syncState === 'ready' ||
      source.syncState === 'review' ||
      source.syncState === 'error'
    );
  }

  /**
   * "40 documents (1 excluded)": the count is every document found, so it says
   * how many of them the commit leaves out. The commit receipt names the
   * stored number, and the two then add up.
   */
  protected documentsLabel(entry: {
    readonly documentCount: number;
    readonly excludedDocumentCount?: number;
  }): string {
    const noun = entry.documentCount === 1 ? 'document' : 'documents';
    const excluded = entry.excludedDocumentCount ?? 0;
    return excluded > 0
      ? `${entry.documentCount} ${noun} (${excluded} excluded)`
      : `${entry.documentCount} ${noun}`;
  }

  protected sourcesLabel(entry: { readonly sourceCount: number }): string {
    return `${entry.sourceCount} ${entry.sourceCount === 1 ? 'source' : 'sources'}`;
  }

  protected syncLabel(source: KnowledgeSourceEntry): string {
    switch (source.syncState) {
      case 'running':
        return 'Preparing';
      case 'review':
        return 'Waiting for your review';
      case 'ready':
        return 'Stored';
      case 'error':
        return 'Failed';
      default:
        return 'Not prepared';
    }
  }

  protected syncTone(
    source: KnowledgeSourceEntry,
  ): 'neutral' | 'info' | 'warn' | 'ok' | 'err' {
    switch (source.syncState) {
      case 'running':
        return 'info';
      case 'review':
        return 'warn';
      case 'ready':
        return 'ok';
      case 'error':
        return 'err';
      default:
        return 'neutral';
    }
  }
}

/** `YYYY-MM-DD` for today, the default capture date of a new source. */
function today(): string {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}
