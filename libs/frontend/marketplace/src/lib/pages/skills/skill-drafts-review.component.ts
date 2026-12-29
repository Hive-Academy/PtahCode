import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  output,
  signal,
} from '@angular/core';
import { VSCodeService, WorkspaceScopeService } from '@ptah-extension/core';
import {
  revealHiddenCharacters,
  type HarnessSkillDraftView,
} from '@ptah-extension/shared';
import { PtahBadgeDirective, PtahButtonDirective } from '@ptah-extension/ui';
import { MarketplaceInventoryStore } from '../../data/marketplace-inventory.store';
import { SkillDraftsStore } from './skill-drafts.store';

interface PresentedDraft {
  readonly name: string;
  readonly description: string;
  readonly destinationPath: string;
  readonly workspaceName: string;
  readonly allowedTools: readonly string[];
  readonly text: string;
  readonly hiddenCount: number;
}

function contentReviewKey(
  draft: Pick<HarnessSkillDraftView, 'draftId' | 'contentHash'>,
): string {
  return `${draft.draftId}:${draft.contentHash}`;
}

function totalHiddenCount(
  draftHidden: HarnessSkillDraftView['hiddenCharacters'],
  revealedHidden: readonly { readonly count: number }[],
): number {
  if (draftHidden.length > 0) {
    return draftHidden.reduce((sum, entry) => sum + entry.count, 0);
  }
  return revealedHidden.reduce((sum, entry) => sum + entry.count, 0);
}

/**
 * Review panel for agent-proposed skill drafts on the Installed Skills page.
 *
 * Security invariants:
 * - Renders `revealHiddenCharacters(draft.content).text` as plain text inside
 *   a `<pre>` (never markdown, never `[innerHTML]`, no links) isolated from
 *   trusted Ptah labels and action buttons.
 * - "Accept skill" stays disabled until the user explicitly opens the full
 *   content for that exact `draftId` + `contentHash`, and when
 *   `conflict !== 'none'`.
 * - Remote clients (`VSCodeService.isRemoteClient`) load nothing and show no
 *   drafts section: the host keeps drafts on the desktop.
 * - Neither action button is autofocused or styled as a primary default.
 */
@Component({
  selector: 'ptah-skill-drafts-review',
  standalone: true,
  imports: [NgTemplateOutlet, PtahBadgeDirective, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (drafts().length > 0) {
      <section
        class="min-w-0 space-y-3 rounded-xl border border-warning/40 bg-base-100 p-3"
        data-glass-surface="content"
        aria-labelledby="skill-drafts-review-heading"
        data-testid="skill-drafts-review"
      >
        <div class="flex flex-wrap items-center gap-2">
          <h2
            id="skill-drafts-review-heading"
            class="text-sm font-semibold text-base-content"
          >
            Waiting for your review
          </h2>
          <span
            ptahBadge
            tone="warn"
            size="sm"
            count
            class="tabular-nums"
            data-testid="skill-drafts-count"
          >
            <span class="ptah-badge-text">{{ drafts().length }}</span>
          </span>
        </div>

        @if (successMessage(); as message) {
          <p
            role="status"
            class="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-xs text-base-content"
            data-testid="skill-draft-success"
          >
            {{ message }}
          </p>
        }

        @if (sectionError(); as message) {
          <p
            role="alert"
            class="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-xs text-base-content"
            data-testid="skill-drafts-section-error"
          >
            {{ message }}
          </p>
        }

        @if (displayedLoadError(); as error) {
          <ng-container
            [ngTemplateOutlet]="loadErrorAlert"
            [ngTemplateOutletContext]="{ $implicit: error }"
          />
        }

        <ul class="space-y-3" aria-label="Skill drafts waiting for your review">
          @for (draft of drafts(); track draft.draftId) {
            <li
              class="min-w-0 space-y-2.5 rounded-lg border bg-base-100 p-3"
              [class.border-warning/50]="draft.scope === 'user'"
              [class.border-base-300]="draft.scope !== 'user'"
              data-testid="skill-draft-card"
              [attr.data-draft-id]="draft.draftId"
              [attr.data-scope]="draft.scope"
            >
              <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                <h3
                  class="min-w-0 break-words text-sm font-semibold text-base-content"
                  data-testid="skill-draft-name"
                >
                  {{ revealedName(draft) }}
                </h3>
                <span
                  ptahBadge
                  tone="neutral"
                  appearance="soft"
                  size="sm"
                  data-testid="skill-draft-status-tag"
                >
                  <span class="ptah-badge-text">Draft, not installed</span>
                </span>
                <span
                  ptahBadge
                  [tone]="draft.scope === 'user' ? 'warn' : 'neutral'"
                  [appearance]="draft.scope === 'user' ? 'soft' : 'outline'"
                  size="sm"
                  [attr.title]="whereLabel(draft)"
                  data-testid="skill-draft-scope"
                >
                  <span class="ptah-badge-text">{{ whereLabel(draft) }}</span>
                </span>
              </div>

              @if (revealedDescription(draft); as description) {
                <p
                  class="break-words text-xs text-base-content"
                  data-testid="skill-draft-description"
                >
                  {{ description }}
                </p>
              }

              <div
                class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-base-content-muted"
              >
                <span data-testid="skill-draft-proposer">{{
                  proposerLabel(draft)
                }}</span>
                <span aria-hidden="true">·</span>
                <time
                  [attr.datetime]="draft.createdAt"
                  data-testid="skill-draft-created-at"
                >
                  {{ formatCreatedAt(draft.createdAt) }}
                </time>
              </div>

              <dl class="space-y-1.5 text-xs">
                <div>
                  <dt
                    class="text-[11px] font-medium uppercase tracking-wide text-base-content-muted"
                  >
                    Destination path
                  </dt>
                  <dd class="mt-0.5">
                    <code
                      class="block break-all rounded bg-base-200/60 px-2 py-1 font-mono text-[11px] text-base-content"
                      data-testid="skill-draft-destination-path"
                      >{{ revealedDestinationPath(draft) }}</code
                    >
                  </dd>
                </div>

                <div>
                  <dt
                    class="text-[11px] font-medium uppercase tracking-wide text-base-content-muted"
                  >
                    Allowed tools
                  </dt>
                  <dd class="mt-1">
                    @if (draft.allowedTools.length > 0) {
                      <ul
                        class="flex flex-wrap gap-1.5"
                        aria-label="Allowed tools"
                        data-testid="skill-draft-allowed-tools"
                      >
                        @for (
                          tool of revealedAllowedTools(draft);
                          track $index
                        ) {
                          <li>
                            <span
                              ptahBadge
                              tone="neutral"
                              appearance="outline"
                              size="xs"
                              data-testid="skill-draft-tool-badge"
                            >
                              <span class="ptah-badge-text font-mono">{{
                                tool
                              }}</span>
                            </span>
                          </li>
                        }
                      </ul>
                    } @else {
                      <span
                        class="text-xs text-base-content-muted"
                        data-testid="skill-draft-no-tools"
                      >
                        No extra tools requested
                      </span>
                    }
                  </dd>
                </div>
              </dl>

              @if (draft.conflict !== 'none') {
                <p
                  role="alert"
                  class="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-xs text-base-content"
                  data-testid="skill-draft-conflict"
                >
                  A skill with this name already exists. Accept is not possible;
                  discard this draft.
                </p>
              }

              <div class="space-y-1.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span
                    class="text-[11px] font-medium uppercase tracking-wide text-base-content-muted"
                    [id]="'skill-draft-content-label-' + draft.draftId"
                  >
                    Written by an agent. Read it before you accept.
                  </span>
                  <button
                    type="button"
                    ptahButton
                    variant="outline"
                    size="xs"
                    data-testid="skill-draft-toggle-content"
                    [attr.aria-expanded]="isExpanded(draft.draftId)"
                    [attr.aria-controls]="
                      'skill-draft-content-region-' + draft.draftId
                    "
                    (click)="toggleContent(draft)"
                  >
                    {{
                      isExpanded(draft.draftId)
                        ? 'Hide full content'
                        : 'Show full content'
                    }}
                  </button>
                </div>

                @if (hiddenCount(draft.draftId); as count) {
                  <p
                    role="note"
                    class="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-base-content"
                    data-testid="skill-draft-hidden-warning"
                  >
                    {{ hiddenCharactersWarning(count) }}
                  </p>
                }

                @if (isExpanded(draft.draftId)) {
                  <div
                    [id]="'skill-draft-content-region-' + draft.draftId"
                    role="region"
                    [attr.aria-labelledby]="
                      'skill-draft-content-label-' + draft.draftId
                    "
                    class="rounded-md border border-base-300 bg-base-200/60 p-2.5"
                    data-testid="skill-draft-content-box"
                  >
                    <pre
                      class="max-h-80 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs text-base-content"
                      data-testid="skill-draft-content"
                      >{{ revealedText(draft.draftId) }}</pre>
                  </div>
                }
              </div>

              @if (cardErrors().get(draft.draftId); as message) {
                <p
                  role="alert"
                  class="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-xs text-base-content"
                  data-testid="skill-draft-error"
                >
                  {{ message }}
                </p>
              }

              <div class="space-y-1.5 pt-1">
                <div class="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    ptahButton
                    variant="ghost"
                    tone="danger"
                    size="xs"
                    data-testid="skill-draft-discard"
                    [disabled]="isBusy(draft.draftId)"
                    [attr.aria-label]="'Discard draft ' + revealedName(draft)"
                    (click)="discard(draft)"
                  >
                    @if (busyAction().get(draft.draftId) === 'discard') {
                      <span
                        class="loading loading-spinner loading-xs"
                        aria-hidden="true"
                      ></span>
                      Discarding…
                    } @else {
                      Discard
                    }
                  </button>

                  <button
                    type="button"
                    ptahButton
                    variant="secondary"
                    size="xs"
                    data-testid="skill-draft-accept"
                    [disabled]="!canAccept(draft)"
                    [attr.aria-label]="'Accept skill ' + revealedName(draft)"
                    [attr.aria-describedby]="acceptHelpId(draft)"
                    (click)="accept(draft)"
                  >
                    @if (busyAction().get(draft.draftId) === 'accept') {
                      <span
                        class="loading loading-spinner loading-xs"
                        aria-hidden="true"
                      ></span>
                      Accepting…
                    } @else {
                      Accept skill
                    }
                  </button>
                </div>

                @if (draft.conflict === 'none' && !hasOpenedContent(draft)) {
                  <p
                    [id]="'skill-draft-accept-help-' + draft.draftId"
                    class="text-xs text-base-content-muted"
                    data-testid="skill-draft-review-hint"
                  >
                    Open the full content above to enable Accept skill.
                  </p>
                }
              </div>
            </li>
          }
        </ul>
      </section>
    } @else {
      @if (successMessage(); as message) {
        <p
          role="status"
          class="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-xs text-base-content"
          data-testid="skill-draft-success"
        >
          {{ message }}
        </p>
      }
      @if (sectionError(); as message) {
        <p
          role="alert"
          class="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-xs text-base-content"
          data-testid="skill-drafts-section-error"
        >
          {{ message }}
        </p>
      }
      @if (displayedLoadError(); as error) {
        <ng-container
          [ngTemplateOutlet]="loadErrorAlert"
          [ngTemplateOutletContext]="{ $implicit: error }"
        />
      }
    }

    <ng-template #loadErrorAlert let-error>
      <div
        role="alert"
        class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-error/40 bg-error/10 px-3 py-2 text-xs text-base-content"
        data-testid="skill-drafts-load-error"
      >
        <p class="min-w-0 flex-1 break-words">
          {{ loadErrorMessage(error) }}
        </p>
        <button
          type="button"
          ptahButton
          variant="ghost"
          size="xs"
          data-testid="skill-drafts-retry"
          [disabled]="loading()"
          aria-label="Retry loading skill drafts"
          (click)="retryLoad()"
        >
          @if (loading()) {
            <span
              class="loading loading-spinner loading-xs"
              aria-hidden="true"
            ></span>
            Retrying…
          } @else {
            Retry
          }
        </button>
      </div>
    </ng-template>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      :host:empty {
        display: none;
      }
    `,
  ],
})
export class SkillDraftsReviewComponent {
  private readonly store = inject(SkillDraftsStore);
  private readonly vscode = inject(VSCodeService);
  private readonly scope = inject(WorkspaceScopeService, { optional: true });
  private readonly inventory = inject(MarketplaceInventoryStore, {
    optional: true,
  });

  /** Emitted after a skill draft is accepted and installed. */
  public readonly draftAccepted = output<void>();

  protected readonly drafts = this.store.drafts;
  protected readonly loading = this.store.loading;
  protected readonly loadError = this.store.loadError;
  protected readonly isRemoteClient = computed(
    () => this.vscode.isRemoteClient === true,
  );

  private readonly retryingLoadError = signal<string | null>(null);
  protected readonly displayedLoadError = computed(
    () =>
      this.loadError() ?? (this.loading() ? this.retryingLoadError() : null),
  );

  private readonly expandedIds = signal<ReadonlySet<string>>(new Set());
  private readonly openedContentKeys = signal<ReadonlySet<string>>(new Set());
  protected readonly busyAction = signal<
    ReadonlyMap<string, 'accept' | 'discard'>
  >(new Map());
  protected readonly cardErrors = signal<ReadonlyMap<string, string>>(
    new Map(),
  );
  protected readonly sectionError = signal<string | null>(null);
  protected readonly successMessage = signal<string | null>(null);

  private readonly presentedByDraftId = computed(() => {
    const map = new Map<string, PresentedDraft>();
    for (const draft of this.drafts()) {
      const revealed = revealHiddenCharacters(draft.content);
      const revealedWorkspace = revealHiddenCharacters(
        draft.workspaceName ?? '',
      ).text.trim();
      map.set(draft.draftId, {
        name: revealHiddenCharacters(draft.name).text,
        description: revealHiddenCharacters(draft.description).text,
        destinationPath: revealHiddenCharacters(draft.destinationPath).text,
        workspaceName: revealedWorkspace || 'Current workspace',
        allowedTools: draft.allowedTools.map(
          (tool) => revealHiddenCharacters(tool).text,
        ),
        text: revealed.text,
        hiddenCount: totalHiddenCount(draft.hiddenCharacters, revealed.hidden),
      });
    }
    return map;
  });

  private seenWorkspaceGeneration = this.scope?.generation() ?? 0;
  private seenDraftHashes = new Map<string, string>();
  private destroyed = false;

  public constructor() {
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => {
      this.destroyed = true;
    });
    // A remote device cannot read, discard or accept drafts: the host refuses
    // those methods for it, so the section stays hidden and nothing is loaded.
    if (!this.isRemoteClient()) {
      this.store.mount(destroyRef);
    }

    effect(() => {
      if (!this.loading()) {
        this.retryingLoadError.set(null);
      }
    });

    // Prune review state whenever drafts disappear or their contentHash
    // changes so Accept stays disabled until the user actively opens the
    // current draft content again.
    effect(() => {
      const current = this.drafts();
      const activeIds = new Set<string>();
      const activeKeys = new Set<string>();
      const changedIds = new Set<string>();
      const nextHashes = new Map<string, string>();
      for (const draft of current) {
        activeIds.add(draft.draftId);
        activeKeys.add(contentReviewKey(draft));
        nextHashes.set(draft.draftId, draft.contentHash);
        const prevHash = this.seenDraftHashes.get(draft.draftId);
        if (prevHash !== undefined && prevHash !== draft.contentHash) {
          changedIds.add(draft.draftId);
        }
      }
      this.seenDraftHashes = nextHashes;
      this.expandedIds.update((set) => {
        let mutated = false;
        const next = new Set<string>();
        for (const id of set) {
          if (activeIds.has(id) && !changedIds.has(id)) {
            next.add(id);
          } else {
            mutated = true;
          }
        }
        return mutated ? next : set;
      });
      this.openedContentKeys.update((set) => {
        let mutated = false;
        const next = new Set<string>();
        for (const key of set) {
          if (activeKeys.has(key)) {
            next.add(key);
          } else {
            mutated = true;
          }
        }
        return mutated ? next : set;
      });
    });

    if (this.scope !== null) {
      effect(() => {
        const generation = this.scope?.generation() ?? 0;
        if (generation === this.seenWorkspaceGeneration) return;
        this.seenWorkspaceGeneration = generation;
        this.expandedIds.set(new Set());
        this.openedContentKeys.set(new Set());
        this.cardErrors.set(new Map());
        this.sectionError.set(null);
        this.successMessage.set(null);
        this.retryingLoadError.set(null);
        if (!this.isRemoteClient()) {
          void this.store.load();
        }
      });
    }
  }

  protected loadErrorMessage(error: string): string {
    const detail = error.trim();
    return detail
      ? `Could not load skill drafts for review. ${detail}`
      : 'Could not load skill drafts for review.';
  }

  protected retryLoad(): void {
    if (this.loading()) return;
    this.retryingLoadError.set(this.loadError());
    void this.store.load();
  }

  protected whereLabel(draft: HarnessSkillDraftView): string {
    if (draft.scope === 'user') {
      return 'Where: All projects on this computer';
    }
    const workspaceName =
      this.presentedByDraftId().get(draft.draftId)?.workspaceName ??
      (revealHiddenCharacters(draft.workspaceName ?? '').text.trim() ||
        'Current workspace');
    return `Where: This workspace · ${workspaceName}`;
  }

  protected revealedName(draft: HarnessSkillDraftView): string {
    return (
      this.presentedByDraftId().get(draft.draftId)?.name ??
      revealHiddenCharacters(draft.name).text
    );
  }

  protected revealedDescription(draft: HarnessSkillDraftView): string {
    return (
      this.presentedByDraftId().get(draft.draftId)?.description ??
      revealHiddenCharacters(draft.description).text
    );
  }

  protected revealedDestinationPath(draft: HarnessSkillDraftView): string {
    return (
      this.presentedByDraftId().get(draft.draftId)?.destinationPath ??
      revealHiddenCharacters(draft.destinationPath).text
    );
  }

  protected revealedAllowedTools(
    draft: HarnessSkillDraftView,
  ): readonly string[] {
    return (
      this.presentedByDraftId().get(draft.draftId)?.allowedTools ??
      draft.allowedTools.map((tool) => revealHiddenCharacters(tool).text)
    );
  }

  protected proposerLabel(draft: HarnessSkillDraftView): string {
    const sessionId = draft.proposedBy?.sessionId?.trim();
    if (!sessionId) return 'Proposed by an agent (Unknown session)';
    return `Proposed by an agent (session ${sessionId.slice(0, 8)})`;
  }

  protected formatCreatedAt(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  }

  protected revealedText(draftId: string): string {
    return this.presentedByDraftId().get(draftId)?.text ?? '';
  }

  protected hiddenCount(draftId: string): number {
    return this.presentedByDraftId().get(draftId)?.hiddenCount ?? 0;
  }

  protected hiddenCharactersWarning(count: number): string {
    const noun = count === 1 ? 'character' : 'characters';
    return `This text contains ${count} hidden ${noun}. They are shown as ⟦U+XXXX⟧.`;
  }

  protected isExpanded(draftId: string): boolean {
    return this.expandedIds().has(draftId);
  }

  protected hasOpenedContent(draft: HarnessSkillDraftView): boolean {
    return this.openedContentKeys().has(contentReviewKey(draft));
  }

  protected isBusy(draftId: string): boolean {
    return this.store.busyIds().has(draftId) || this.busyAction().has(draftId);
  }

  protected canAccept(draft: HarnessSkillDraftView): boolean {
    return (
      !this.isRemoteClient() &&
      draft.conflict === 'none' &&
      this.hasOpenedContent(draft) &&
      !this.isBusy(draft.draftId)
    );
  }

  protected acceptHelpId(draft: HarnessSkillDraftView): string | null {
    if (draft.conflict === 'none' && !this.hasOpenedContent(draft)) {
      return `skill-draft-accept-help-${draft.draftId}`;
    }
    return null;
  }

  protected toggleContent(draft: HarnessSkillDraftView): void {
    const expanding = !this.expandedIds().has(draft.draftId);
    this.expandedIds.update((current) => {
      const next = new Set(current);
      if (expanding) next.add(draft.draftId);
      else next.delete(draft.draftId);
      return next;
    });
    if (expanding) {
      this.openedContentKeys.update((current) => {
        const next = new Set(current);
        next.add(contentReviewKey(draft));
        return next;
      });
    }
  }

  protected async accept(draft: HarnessSkillDraftView): Promise<void> {
    if (!this.canAccept(draft)) return;
    this.setCardError(draft.draftId, null);
    this.sectionError.set(null);
    this.successMessage.set(null);
    this.setBusyAction(draft.draftId, 'accept');
    const generation = this.scope?.generation() ?? 0;
    try {
      const outcome = await this.store.accept({
        draftId: draft.draftId,
        contentHash: draft.contentHash,
      });
      if (this.destroyed) return;
      if ((this.scope?.generation() ?? 0) !== generation) {
        // The workspace changed while the host worked. A banner or card error
        // would describe this draft in the wrong workspace.
        if (outcome.status === 'accepted') {
          this.inventory?.notifyContentChanged();
        }
        return;
      }
      if (outcome.status === 'accepted') {
        this.clearReviewStateForDraft(draft.draftId);
        if (outcome.projection && !outcome.projection.ok) {
          const detail = outcome.projection.message?.trim();
          this.sectionError.set(
            detail
              ? `Skill installed. Ptah could not copy it to every CLI yet: ${detail}`
              : 'Skill installed. Ptah could not copy it to every CLI yet.',
          );
        } else {
          this.successMessage.set(
            `Accepted skill "${this.revealedName(draft)}".`,
          );
        }
        this.inventory?.notifyContentChanged();
        this.draftAccepted.emit();
        return;
      }
      if (outcome.status === 'changed' || outcome.status === 'not-found') {
        this.clearReviewStateForDraft(draft.draftId);
      }
      if (this.drafts().some((entry) => entry.draftId === draft.draftId)) {
        this.setCardError(draft.draftId, outcome.message);
      } else {
        this.sectionError.set(outcome.message);
      }
    } finally {
      if (!this.destroyed) {
        this.setBusyAction(draft.draftId, null);
      }
    }
  }

  protected async discard(draft: HarnessSkillDraftView): Promise<void> {
    if (this.isBusy(draft.draftId)) return;
    this.setCardError(draft.draftId, null);
    this.sectionError.set(null);
    this.successMessage.set(null);
    this.setBusyAction(draft.draftId, 'discard');
    try {
      const outcome = await this.store.discard(draft.draftId);
      if (this.destroyed) return;
      if (outcome.status === 'failed') {
        this.setCardError(draft.draftId, outcome.message);
      }
    } finally {
      if (!this.destroyed) {
        this.setBusyAction(draft.draftId, null);
      }
    }
  }

  private clearReviewStateForDraft(draftId: string): void {
    this.expandedIds.update((current) => {
      if (!current.has(draftId)) return current;
      const next = new Set(current);
      next.delete(draftId);
      return next;
    });
    const prefix = `${draftId}:`;
    this.openedContentKeys.update((current) => {
      const next = new Set<string>();
      for (const key of current) {
        if (!key.startsWith(prefix)) next.add(key);
      }
      return next;
    });
  }

  private setBusyAction(
    draftId: string,
    action: 'accept' | 'discard' | null,
  ): void {
    this.busyAction.update((current) => {
      const next = new Map(current);
      if (action === null) next.delete(draftId);
      else next.set(draftId, action);
      return next;
    });
  }

  private setCardError(draftId: string, message: string | null): void {
    this.cardErrors.update((current) => {
      const next = new Map(current);
      if (message === null) next.delete(draftId);
      else next.set(draftId, message);
      return next;
    });
  }
}
