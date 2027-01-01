import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import type { DraftRef } from '@ptah-extension/chat-types';
import type { ChatFile } from './file-picker.service';

export interface ComposerDraftImage {
  id: string;
  data: string;
  mediaType: string;
  dataUrl: string;
  name: string;
  /** Set for an image a remote client uploaded (RT-06); `data` and `dataUrl` are then empty. */
  uploadId?: string;
}

export interface ComposerDraft {
  text: string;
  files: ChatFile[];
  images: ComposerDraftImage[];
}

/** One key for each draft, so a keystroke never writes another tab's text. */
const PROTECTED_DRAFT_PREFIX = 'ptah.remote-draft.';

interface ProtectedDraft {
  readonly tabId: string;
  readonly text: string;
  readonly revision: number;
}

function parseProtectedDraft(
  key: string,
  stored: string | null,
): ProtectedDraft | null {
  if (stored === null) return null;
  const value: unknown = JSON.parse(stored);
  if (typeof value !== 'object' || value === null) return null;
  const { version, text, revision } = value as Record<string, unknown>;
  if (
    version !== 1 ||
    typeof text !== 'string' ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  ) {
    return null;
  }
  return { tabId: key.slice(PROTECTED_DRAFT_PREFIX.length), text, revision };
}

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((v, i) => v === b[i]));
}

/**
 * Unsent composer content for each tab.
 *
 * A local draft lives in memory only. The text of a tab that is not a local
 * chat is protected: it is written to `localStorage` on each change and read
 * back at startup, before its tab is restored. Files and images are not: such a
 * chat cannot send them.
 *
 * Every change of a draft gives it a new revision, so a late confirmation of an
 * older text can never clear a newer one.
 */
@Injectable({ providedIn: 'root' })
export class ComposerDraftStore {
  private readonly tabManager = inject(TabManagerService);
  private readonly drafts = signal<ReadonlyMap<string, ComposerDraft>>(
    new Map(),
  );
  /**
   * Mounted composers that can report their live value on demand. Several
   * composers can mount at once (the main view and one per canvas tile), so
   * this is a set of callbacks, not one entry per tab: each callback decides
   * from its current context whether it shows the requested tab.
   */
  private readonly liveComposers = new Set<
    (tabId: string) => ComposerDraft | null
  >();

  private readonly revisions = new Map<string, number>();
  /** Tabs with a stored copy. */
  private readonly stored = new Set<string>();

  constructor() {
    this.recover();
    const unsubscribe = this.tabManager.onTabClosed(({ tabId, kind }) => {
      this.clear(tabId);
      if (kind === 'reset') return;
      this.discardStored(tabId);
      this.revisions.delete(tabId);
    });
    inject(DestroyRef).onDestroy(unsubscribe);
  }

  get(tabId: string): ComposerDraft | undefined {
    return this.drafts().get(tabId);
  }

  /**
   * A mounted composer offers its live value: the draft it shows for `tabId`,
   * or `null` when it shows another tab. Returns the release, which the
   * composer calls when it is destroyed.
   */
  registerLiveComposer(
    read: (tabId: string) => ComposerDraft | null,
  ): () => void {
    this.liveComposers.add(read);
    return () => this.liveComposers.delete(read);
  }

  /**
   * The draft a close check must see for `tabId`: the mounted composer's
   * current value when one shows the tab, else the stored draft.
   *
   * A pure read on purpose. The save effect runs on change detection, so a
   * close handled in the same frame as the last keystroke would otherwise see
   * no draft. Writing the live value into this store first (a `flushDraft`)
   * is not an option: the canvas rail also calls the close blocker inside a
   * `computed` (`clearFinishedCounts`), where writing a signal throws NG0600.
   */
  draftForClose(tabId: string): ComposerDraft | undefined {
    let draft = this.drafts().get(tabId);
    for (const read of this.liveComposers) {
      const live = read(tabId);
      if (live !== null) draft = live;
    }
    return draft;
  }

  /** The draft as an exit or a send refers to it. */
  draftRef(tabId: string): DraftRef {
    const draft = this.drafts().get(tabId);
    return {
      tabId,
      revision: this.revisions.get(tabId) ?? 0,
      dirty:
        draft !== undefined &&
        (draft.text !== '' ||
          draft.files.length > 0 ||
          draft.images.length > 0),
    };
  }

  /**
   * Make the current draft survive a restart if the tab needs that. Call it
   * after a tab gets a target that is not local, and before an exit. False means
   * that the text is only in memory.
   */
  protect(tabId: string): boolean {
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    // A tab of a workspace that is not open yet keeps what is stored.
    if (!tab) return this.stored.has(tabId) || !this.draftRef(tabId).dirty;
    const kind = tab.target?.kind;
    if (kind === undefined || kind === 'local') {
      // An old copy must not come back into a local chat.
      this.discardStored(tabId);
      return true;
    }
    try {
      // An empty text is stored too: it keeps the revision across a restart.
      localStorage.setItem(
        PROTECTED_DRAFT_PREFIX + tabId,
        JSON.stringify({
          version: 1,
          text: this.drafts().get(tabId)?.text ?? '',
          revision: this.revisions.get(tabId) ?? 0,
        }),
      );
      this.stored.add(tabId);
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn and returned as false; the
      // text stays in memory and the next change tries again.
      console.warn('[ComposerDraftStore] Failed to protect a draft', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return false;
    }
  }

  /**
   * Clear a draft that was submitted. False, and no change, when the draft
   * changed after `submitted` was read.
   */
  clearSubmitted(submitted: Pick<DraftRef, 'tabId' | 'revision'>): boolean {
    const { tabId, revision } = submitted;
    if (!this.drafts().has(tabId)) return false;
    if (this.revisions.get(tabId) !== revision) return false;
    this.clear(tabId);
    return true;
  }

  save(tabId: string, draft: ComposerDraft): void {
    const previous = this.drafts().get(tabId);
    const changed =
      previous?.text !== draft.text ||
      !sameItems(previous.files, draft.files) ||
      !sameItems(previous.images, draft.images);
    this.drafts.update((current) => {
      const next = new Map(current);
      next.set(tabId, draft);
      return next;
    });
    if (changed) this.advance(tabId);
  }

  clear(tabId: string): void {
    const existed = this.drafts().has(tabId);
    this.drafts.update((current) => {
      const next = new Map(current);
      next.delete(tabId);
      return next;
    });
    if (existed) this.advance(tabId);
  }

  private advance(tabId: string): void {
    this.revisions.set(tabId, (this.revisions.get(tabId) ?? 0) + 1);
    this.protect(tabId);
  }

  private discardStored(tabId: string): void {
    if (!this.stored.has(tabId)) return;
    try {
      localStorage.removeItem(PROTECTED_DRAFT_PREFIX + tabId);
      this.stored.delete(tabId);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the tab stays tracked, so
      // the next discard tries again.
      console.warn('[ComposerDraftStore] Failed to discard a protected draft', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  private recover(): void {
    const recovered = new Map<string, ComposerDraft>();
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        if (key?.startsWith(PROTECTED_DRAFT_PREFIX)) {
          this.recoverDraft(key, recovered);
        }
      }
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; drafts read before the
      // failure are kept and the composer continues in memory.
      console.warn('[ComposerDraftStore] Failed to list protected drafts', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
    if (recovered.size > 0) this.drafts.set(recovered);
  }

  private recoverDraft(
    key: string,
    recovered: Map<string, ComposerDraft>,
  ): void {
    try {
      const draft = parseProtectedDraft(key, localStorage.getItem(key));
      if (!draft) return;
      this.stored.add(draft.tabId);
      this.revisions.set(draft.tabId, draft.revision);
      if (draft.text) {
        recovered.set(draft.tabId, { text: draft.text, files: [], images: [] });
      }
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the unreadable record
      // stays in storage and the other drafts still load.
      console.warn('[ComposerDraftStore] Failed to read a protected draft', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  }
}
