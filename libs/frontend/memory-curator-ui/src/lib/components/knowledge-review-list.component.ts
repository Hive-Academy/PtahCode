import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import type {
  KnowledgeQualityStatusWire,
  KnowledgeReviewDecisionWire,
  KnowledgeReviewDocument,
} from '@ptah-extension/shared';

/** One document's verdict, emitted when the user keeps or excludes it. */
export interface KnowledgeReviewVerdict {
  readonly documentId: string;
  readonly decision: KnowledgeReviewDecisionWire;
}

/**
 * The prepared documents of one source, with a keep/exclude verdict per row.
 *
 * Presentational: it reads inputs and emits verdicts. Nothing here calls an
 * RPC, so the pane above it owns every failure and the optimistic rollback.
 *
 * The row says WHY a document is flagged in plain words, because "exclude
 * everything derived from a source" is only a real choice if the user can see
 * what each document is before they make it.
 */
@Component({
  selector: 'ptah-knowledge-review-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PtahBadgeDirective, PtahButtonDirective, PtahStatePanelComponent],
  template: `
    @if (loading()) {
      <ptah-state-panel
        state="loading"
        title="Reading the prepared documents"
        density="compact"
      />
    } @else if (documents().length === 0) {
      <ptah-state-panel
        state="empty"
        title="Nothing to review"
        body="This source produced no documents Ptah could read. Check the folder and prepare it again."
        density="compact"
      />
    } @else {
      <div class="space-y-3" data-testid="knowledge-review-list">
        <p
          class="text-xs text-base-content-muted"
          data-testid="knowledge-review-summary"
        >
          {{ summary() }}
        </p>
        <ul class="divide-y divide-base-300">
          @for (doc of documents(); track doc.id) {
            <li
              class="flex items-start justify-between gap-4 py-3"
              [attr.data-testid]="'knowledge-review-row-' + doc.id"
              [attr.data-decision]="doc.decision ?? 'undecided'"
            >
              <div class="min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="truncate text-sm font-medium">{{
                    doc.title
                  }}</span>
                  <span
                    ptahBadge
                    size="xs"
                    [tone]="qualityTone(doc.qualityStatus)"
                    >{{ qualityLabel(doc.qualityStatus) }}</span
                  >
                  @if (doc.decision === 'exclude') {
                    <span ptahBadge size="xs" tone="err">Excluded</span>
                  }
                  @if (doc.redactedSecretCount > 0) {
                    <span ptahBadge size="xs" tone="warn"
                      >{{ doc.redactedSecretCount }} redacted</span
                    >
                  }
                  @if (doc.hiddenCharacterCount > 0) {
                    <span
                      ptahBadge
                      size="xs"
                      tone="warn"
                      [attr.title]="hiddenCharactersHint"
                      [attr.data-testid]="'knowledge-review-hidden-' + doc.id"
                      >{{ doc.hiddenCharacterCount }} hidden
                      {{
                        doc.hiddenCharacterCount === 1
                          ? 'character'
                          : 'characters'
                      }}<span class="sr-only"
                        >. {{ hiddenCharactersHint }}</span
                      ></span
                    >
                  }
                  @if (doc.duplicateOfDocumentId !== null) {
                    <span ptahBadge size="xs" tone="info">Duplicate</span>
                  }
                </div>
                <p class="truncate text-xs text-base-content-muted">
                  {{ doc.relativePath }} · {{ doc.chunkCount }}
                  {{ doc.chunkCount === 1 ? 'passage' : 'passages' }} ·
                  {{ originLabel(doc.origin) }}
                </p>
                @if (doc.qualityReason) {
                  <p class="text-xs text-warning">{{ doc.qualityReason }}</p>
                }
                <p class="line-clamp-2 text-xs text-base-content-muted">
                  {{ doc.preview }}
                </p>
              </div>
              <div class="flex shrink-0 gap-2">
                <button
                  type="button"
                  ptahButton
                  size="xs"
                  [variant]="doc.decision === 'exclude' ? 'ghost' : 'outline'"
                  [attr.aria-pressed]="doc.decision !== 'exclude'"
                  [attr.data-testid]="'knowledge-review-keep-' + doc.id"
                  (click)="
                    verdict.emit({ documentId: doc.id, decision: 'keep' })
                  "
                >
                  Keep
                </button>
                <button
                  type="button"
                  ptahButton
                  size="xs"
                  [variant]="doc.decision === 'exclude' ? 'danger' : 'outline'"
                  [attr.aria-pressed]="doc.decision === 'exclude'"
                  [attr.data-testid]="'knowledge-review-exclude-' + doc.id"
                  (click)="
                    verdict.emit({ documentId: doc.id, decision: 'exclude' })
                  "
                >
                  Exclude
                </button>
              </div>
            </li>
          }
        </ul>
      </div>
    }
  `,
})
export class KnowledgeReviewListComponent {
  protected readonly hiddenCharactersHint =
    'Invisible characters were shown as codes. Read the preview before you store this source.';

  public readonly documents =
    input.required<readonly KnowledgeReviewDocument[]>();
  public readonly loading = input(false);
  /** Documents the pipeline rejected outright, so they never reach the list. */
  public readonly rejectedCount = input(0);
  public readonly flaggedCount = input(0);
  public readonly pendingChunkCount = input(0);

  public readonly verdict = output<KnowledgeReviewVerdict>();

  protected readonly summary = computed(() => {
    const total = this.documents().length;
    const excluded = this.documents().filter(
      (doc) => doc.decision === 'exclude',
    ).length;
    const parts = [
      `${total} ${total === 1 ? 'document' : 'documents'} ready`,
      `${excluded} excluded`,
    ];
    if (this.flaggedCount() > 0) parts.push(`${this.flaggedCount()} flagged`);
    if (this.rejectedCount() > 0) {
      parts.push(`${this.rejectedCount()} rejected by Ptah`);
    }
    if (this.pendingChunkCount() > 0) {
      parts.push(`${this.pendingChunkCount()} passages still queued`);
    }
    return parts.join(' · ');
  });

  protected qualityLabel(status: KnowledgeQualityStatusWire): string {
    if (status === 'pass') return 'Ready';
    if (status === 'flagged') return 'Needs a look';
    return 'Rejected';
  }

  protected qualityTone(
    status: KnowledgeQualityStatusWire,
  ): 'ok' | 'warn' | 'err' {
    if (status === 'pass') return 'ok';
    if (status === 'flagged') return 'warn';
    return 'err';
  }

  protected originLabel(origin: string): string {
    switch (origin) {
      case 'user-authored':
        return 'written by you';
      case 'third-party':
        return 'third party';
      case 'ai-generated':
        return 'AI generated';
      default:
        return 'origin unknown';
    }
  }
}
