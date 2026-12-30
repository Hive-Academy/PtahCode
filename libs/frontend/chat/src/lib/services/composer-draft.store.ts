import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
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

  constructor() {
    const unsubscribe = this.tabManager.onTabClosed(({ tabId }) => {
      this.clear(tabId);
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

  save(tabId: string, draft: ComposerDraft): void {
    this.drafts.update((current) => {
      const next = new Map(current);
      next.set(tabId, draft);
      return next;
    });
  }

  clear(tabId: string): void {
    this.drafts.update((current) => {
      const next = new Map(current);
      next.delete(tabId);
      return next;
    });
  }
}
